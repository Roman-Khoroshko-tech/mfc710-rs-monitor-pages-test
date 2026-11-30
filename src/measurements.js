'use strict';

class RecentBuffer {
  constructor(limit) {
    this.limit=limit;
    this.items=[];
    this.total=0;
  }
  push(value) {
    this.items[this.total++ % this.limit]=value;
  }
  values() {
    const start=this.total>this.limit ? this.total%this.limit : 0;
    return this.items.slice(start).concat(this.items.slice(0,start));
  }
  get dropped() { return this.total-this.items.length; }
}

function durationStats(values) {
  if (!values.length) return null;
  const sorted=values.slice().sort((a,b)=>a-b);
  return {count:sorted.length,min:sorted[0],mean:sorted.reduce((a,b)=>a+b,0)/sorted.length,
    max:sorted.at(-1),p95:sorted[Math.ceil(sorted.length*.95)-1]};
}

class SessionDiagnostics {
  constructor(id,serial,now=()=>performance.now(),utc=()=>Date.now()) {
    this.id=id;
    this.serial=serial;
    this.now=now;
    this.utc=utc;
    this.origin=now();
    this.utcOrigin=utc();
    this.events=new RecentBuffer(2048);
    this.controlEvents=new RecentBuffer(128);
    this.frames=new RecentBuffer(128);
    this.transactions=new RecentBuffer(256);
    this.durations=new RecentBuffer(256);
    this.counters={ok:0,timeout:0,crc:0,exception:0,format:0,incomplete:0,unavailable:0,
      disconnect:0,partial:0,empty:0,complete:0,unsolicited:0,ambiguous:0,invalid:0};
    this.cycle=0;
    this.seq=0;
    this.tx=0;
    this.phase='idle';
    this.clockOffset=0;
    this.generation=0;
    this.isolation=new RegisterIsolation();
  }
  at(mono) { return this.utcOrigin+mono-this.origin; }
  event(type,fields={}) {
    const event={seq:++this.seq,cycle:this.cycle,mono:this.now(),type,...fields};
    this.events.push(event);
    return event;
  }
  controlEvent(type,fields) {
    const event=this.event(type,fields);
    this.controlEvents.push(event);
    return event;
  }
  checkClock() {
    const now=this.now(),wall=this.utc();
    const offset=wall-this.at(now);
    if (Math.abs(offset-this.clockOffset)>1000) {
      this.generation++;
      this.event('clock-discontinuity',{wallUtc:wall,offset});
    }
    this.clockOffset=offset;
  }
  visibilityChanged(state) {
    this.hidden=state==='hidden';
    if (this.hidden) this.hiddenSincePoll=true;
    this.event('visibility',{state});
  }
  begin(period) {
    this.checkClock();
    this.cycle++;
    this.phase='poll';
    const start=this.now();
    const interval=this.previousStart===undefined ? null : start-this.previousStart;
    this.previousStart=start;
    if (cadenceGap(interval,period)) {
      this.event('poll-gap',{interval,period,activity:this.activity || 'undetermined',tabWasHidden:Boolean(this.hiddenSincePoll)});
    }
    this.hiddenSincePoll=this.hidden;
    this.activity=null;
    return {cycle:this.cycle,start,period,interval,generation:this.generation,blocks:[]};
  }
  startTx(unit,fn,first,count) {
    return {tx:++this.tx,cycle:this.cycle,phase:this.phase,unit,fn,first,count,start:this.now()};
  }
  endTx(tx,error) {
    const end=this.now(),result=error?.code || (error ? 'io' : 'ok');
    this.counters[result]=(this.counters[result] || 0)+1;
    this.transactions.push(end-tx.start);
    this.lastTransaction=this.event('transaction',{...tx,end,duration:end-tx.start,result,exceptionCode:error?.exceptionCode,
      association:tx.fn===6 ? 'echo-compatible' : 'request-context'});
    if (tx.phase==='service' || tx.phase==='command') this.activity=tx.phase;
    if (!error) this.lastSuccess=end;
    return this.lastTransaction;
  }
  frame(direction,bytes,tx) {
    if (this.detail) this.frames.push({mono:this.now(),direction,pendingTx:tx,length:bytes.length,bytes:Array.from(bytes.slice(0,256))});
  }
  finish(cycle,valid,scheduled) {
    cycle.end=this.now();
    cycle.valid=valid;
    cycle.scheduled=scheduled;
    const result=!scheduled ? 'not-scheduled' : !valid ? 'empty' : valid<scheduled ? 'partial' : 'complete';
    this.counters[result]=(this.counters[result]||0)+1;
    this.durations.push(cycle.end-cycle.start);
    this.summary={cycle:cycle.cycle,valid,scheduled,result,period:cycle.period,interval:cycle.interval,
      answered:cycle.blocks.some(b=>b.result==='ok' || b.result==='exception')};
    this.event('cycle',{...this.summary,start:cycle.start,end:cycle.end});
  }
}

class RegisterIsolation {
  constructor() { this.reset(); }
  reset() {
    this.unavailable=new Set();
    this.pending=[];
    this.cuts=new Set();
  }
  fail(first,count) {
    if (count===1) {this.unavailable.add(first);return;}
    const half=Math.floor(count/2);
    this.cuts.add(first+half);
    this.pending.push({first,count:half},{first:first+half,count:count-half});
  }
  plan(blocks) {
    if (!this.pending.length && !this.unavailable.size && !this.cuts.size) return blocks;
    const plan=[];
    for (const {first,count} of blocks) {
      let segment;
      for (let a=first;a<first+count;a++) {
        if (this.unavailable.has(a) || this.pending.some(b=>a>=b.first && a<b.first+b.count)) {segment=null;continue;}
        if (!segment || this.cuts.has(a)) {segment={first:a,count:0};plan.push(segment);}
        segment.count++;
      }
    }
    return plan;
  }
}

// Спершу всі штатні блоки. Розбір винятку 02 продовжується з наступного циклу.
async function collectPoll(log,cycle,transport,makePlan,signals,active,priorityPending=()=>false,
  onBlock=()=>{},deferPending=()=>false) {
  const isolation=log.isolation, words=new Map();
  log.inFlight={cycle,signals,words};
  const queued=isolation.pending.length;
  let misses=0, stopped, ioError;
  const read=async (range,phase,timeout,deadline)=>{
    const {first,count}=range;
    log.phase=phase;
    const real=transport.diagnostics===log;
    const before=log.tx;
    const tx=real ? null : log.startTx(log.serial.unit,3,first,count);
    const block={first,count,phase,start:log.now(),result:'in-flight'};
    cycle.blocks.push(block);
    let error,values;
    try { values=await transport.read(first,count,timeout,deadline); }
    catch (caught) {error=caught;}
    const event=real ? log.lastTransaction : log.endTx(tx,error);
    const linked=event?.tx>before ? event : null;
    Object.assign(block,{start:linked?.start ?? block.start,end:linked?.end ?? log.now(),tx:linked?.tx,
      result:error?.code || (error?'io':'ok'),exceptionCode:error?.exceptionCode});
    if (phase==='probe' && !log.initialProbe) {
      log.initialProbe={first,count,unit:log.serial.unit,result:block.result,tx:block.tx,
        exceptionCode:block.exceptionCode,errorName:error?.name,errorMessage:error?.message};
      log.event('connection-stage',{stage:'probe',fn:3,...log.initialProbe});
    }
    if (!active()) {block.result='disconnect';return;}
    if (error) {
      if (error.code==='io' || error.code==='closed') ioError=error;
      if (error.exceptionCode===2) {
        if(count===1 && !isolation.unavailable.has(first)) log.counters.unavailable++;
        isolation.fail(first,count);
      } else if (phase==='isolate') isolation.pending.push(range);
      // Отримано кадр з коректним CRC. Його слова неоднозначні, але це не другий тайм-аут.
      misses=error.code==='exception' || error.code==='ambiguous' ? 0 : misses+1;
    } else {
      misses=0;
      block.words=Array.from(values).slice(0,count);
      for (let i=0;i<count;i++) {
        const word=block.words[i];
        if (Number.isInteger(word) && word>=0 && word<=65535) words.set(first+i,word);
        else log.counters.invalid++;
      }
    }
    onBlock(block,words);
    return block;
  };
  let planned=[];
  if (log.probe!==false) {
    const probe=await read({first:2006,count:1},'probe');
    log.probe=!(probe?.result==='ok' || probe?.result==='exception');
  }
  if (!log.probe && active() && !ioError) {
    planned=makePlan([...words.keys()]);
    for (const range of isolation.plan(planned)) {
      if(priorityPending()){stopped='priority-command';break;}
      if (!active() || ioError || misses>=2) break;
      if (deferPending(range)) continue;
      await read(range,'poll');
    }
    if (misses>=2) stopped='consecutive-errors';
    const allowance=Math.min(120,Math.max(30,cycle.period*.2));
    const deadline=Math.min(cycle.start+cycle.period,log.now()+allowance);
    for (let i=0;i<Math.min(2,queued) && !priorityPending() && !deferPending() && active() && !ioError && misses===0;i++) {
      const left=Math.floor(deadline-log.now());
      if (left<15) break;
      const range=isolation.pending.shift();
      if (!range) break;
      await read(range,'isolate',left,deadline);
    }
  } else stopped='probe-pending';
  if (!active()) return {words,ioError};
  cycle.reason=ioError?.code || stopped;
  const absent=new Set(signals.map(s=>s.address));
  if (stopped || isolation.pending.length || isolation.unavailable.size) {
    for (const {first,count} of planned) for(let a=first;a<first+count;a++) absent.add(a);
  }
  for (const address of absent) {
    if (sampleBlock(cycle,address)) continue;
    let result;
    if (isolation.unavailable.has(address)) result='unavailable';
    else if (isolation.pending.some(b=>address>=b.first && address<b.first+b.count)) result='isolation-pending';
    else result=cycle.reason || 'not-scheduled';
    cycle.blocks.push({first:address,count:1,result});
  }
  log.phase='idle';
  return {words,ioError};
}

function freshReading(reading,now,period,critical=false) {
  if (!reading?.fresh || !Number.isFinite(reading.mono)) return false;
  const age=now-reading.mono;
  const limit=critical ? Math.min(2500,Math.max(500,2*period)) : Math.max(500,3*period);
  return age>=0 && age<=limit;
}
function sampleBlock(point,address) {
  return point.blocks?.findLast(b=>address>=b.first && address<b.first+b.count);
}
function sampleQuality(point,address) {
  const block=sampleBlock(point,address);
  if (point.values.has(address)) return {quality:'valid',block};
  const reason=block?.result==='ok' ? (Number.isInteger(block.words?.[address-block.first]) &&
    block.words[address-block.first]>=0 && block.words[address-block.first]<=65535 ? 'decode' : 'invalid-word') :
    block?.result || point.reason || 'not-scheduled';
  let quality='missing';
  if (reason==='decode' || reason==='invalid-word') quality='invalid';
  else if (reason==='unavailable' || block?.exceptionCode===2 && block.count===1) quality='unavailable';
  else if (reason==='not-scheduled') quality='not-scheduled';
  else if (['timeout','crc','exception','ambiguous','format','incomplete','io','closed','disconnect'].includes(reason)) quality='communication-error';
  return {quality,reason,block};
}
function sampleTime(point,block) {
  return block?.end===undefined ? point.time : point.time+(block.end-point.end);
}
function cadenceGap(interval,period) {
  return Number.isFinite(period) && interval>Math.max(3*period,period+250);
}
function csvCadence(points,address) {
  const deltas=[];
  let previous;
  for (const point of points) if (point.values.has(address)) {
    if (previous!==undefined && point.time>previous) deltas.push(point.time-previous);
    previous=point.time;
  }
  if (deltas.length<3) return undefined;
  deltas.sort((a,b)=>a-b);
  return deltas[Math.floor((deltas.length-1)/2)];
}

if (typeof module!=='undefined') module.exports={RecentBuffer,SessionDiagnostics,RegisterIsolation,durationStats,
  collectPoll,freshReading,sampleQuality,sampleBlock,sampleTime,cadenceGap,csvCadence};

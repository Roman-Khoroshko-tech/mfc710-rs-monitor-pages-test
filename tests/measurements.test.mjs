import {test} from 'node:test';
import assert from 'node:assert/strict';
import model from '../src/measurements.js';
const {SessionDiagnostics,collectPoll,sampleQuality,sampleTime,freshReading,cadenceGap,csvCadence,durationStats}=model;

function fixture(handler,period=500) {
  let mono=0,utc=1_800_000_000_000;
  const log=new SessionDiagnostics('test',{unit:12},()=>mono,()=>utc);
  const calls=[];
  const signals=[10,11,12,20].map(address=>({address}));
  const plan=()=>[{first:10,count:3},{first:20,count:1}];
  const transport={read:async(first,count,timeout)=>{
    calls.push({first,count,timeout,phase:log.phase});
    mono+=5;utc+=5;
    return handler?.(first,count,log.phase) ?? Array(count).fill(0);
  }};
  async function run() {
    const point=log.begin(period);
    const {words}=await collectPoll(log,point,transport,plan,signals,()=>true);
    point.values=new Map(signals.filter(s=>words.has(s.address)).map(s=>[s.address,words.get(s.address)]));
    log.finish(point,point.values.size,signals.length);
    point.time=log.at(point.end);
    return point;
  }
  return {log,calls,run,advance:(ms,wall=ms)=>{mono+=ms;utc+=wall;}};
}
function fail(code,exceptionCode) {throw Object.assign(new Error(code),{code,exceptionCode});}

test('Тайм-аут AO й неоднозначний FC03 не скасовують незалежне читання струму',async()=>{
  const f=fixture();
  const signals=[40004,40005,40007,40008].map(address=>({address}));
  const cycle=f.log.begin(500);
  const plan=()=>[40043,40004,40007].map(first=>({first,count:2}));
  const transport={read:async(first,count)=>{
    if(first===40043 || first===40004) fail(first===40043 ? 'timeout' : 'ambiguous');
    return Array(count).fill(0);
  }};
  const {words}=await collectPoll(f.log,cycle,transport,plan,signals,()=>true);
  cycle.values=words;
  assert.equal(sampleQuality(cycle,40004).reason,'ambiguous');
  assert.equal(sampleQuality(cycle,40007).quality,'valid');
  assert.equal(words.get(40008),0);
});

test('Діагностика позначає паузу, яка охопила приховану вкладку, навіть після повернення',()=>{
  const f=fixture(),log=f.log;
  log.begin(500);
  log.visibilityChanged('hidden');
  f.advance(12000);
  log.visibilityChanged('visible');
  log.begin(500);
  f.advance(2000);
  log.begin(500);
  assert.deepEqual(log.events.values().filter(e=>e.type==='poll-gap').map(e=>e.tabWasHidden),[true,false]);
});

test('Цикл із нулями має окремі часи RX, сирі слова й номери транзакцій',async()=>{
  const {log,run}=fixture();
  const point=await run();
  assert.equal(log.summary.result,'complete');
  assert.equal(point.values.get(10),0);
  const {block,quality}=sampleQuality(point,10);
  assert.equal(quality,'valid');
  assert.deepEqual(block.words,[0,0,0]);
  assert.ok(sampleTime(point,block)<sampleTime(point,sampleQuality(point,20).block));
  assert.ok(log.events.values().some(e=>e.tx===block.tx && e.cycle===point.cycle && e.end===block.end));
});
test('02 ізолює одну адресу, відновлює сусідні та має бюджет на цикл і окремий кеш сеансу',async()=>{
  let denied=true;
  const f=fixture((a,n)=>{if(denied && a<=11 && a+n>11) fail('exception',2);});
  const first=await f.run();
  assert.equal(f.log.summary.result,'partial');
  assert.equal(f.calls.filter(c=>c.phase==='isolate').length,0);
  assert.equal(sampleQuality(first,10).quality,'communication-error');
  for (let i=0;i<5;i++) {
    f.calls.length=0;
    await f.run();
    assert.ok(f.calls.filter(c=>c.phase==='isolate').length<=2);
    assert.ok(f.calls.filter(c=>c.phase==='isolate').every(c=>c.timeout<=100));
  }
  const after=await f.run();
  assert.deepEqual([...f.log.isolation.unavailable],[11]);
  assert.deepEqual([...after.values.keys()],[10,12,20]);
  assert.equal(sampleQuality(after,11).quality,'unavailable');
  denied=false;
  const other=fixture();
  assert.equal((await other.run()).values.has(11),true);
  f.log.isolation.reset();
  assert.equal((await f.run()).values.has(11),true);
});
test('CRC і тайм-аут не ділять блоки. Після втрати можливий повний цикл',async()=>{
  let mode='timeout';
  const f=fixture((a)=>{if(mode && a!==2006) fail(mode);});
  for(mode of ['timeout','crc']) {
    const point=await f.run();
    assert.equal(point.values.size,0);
    assert.equal(sampleQuality(point,10).reason,mode);
    assert.equal(f.log.summary.result,'empty');
    assert.deepEqual(f.log.isolation.pending,[]);
  }
  mode=null;
  assert.equal((await f.run()).values.size,4);
  assert.equal(f.log.counters.empty,2);
});
test('Зміни календарного часу не переставляють RX. Довга пауза та невизначеність сну зафіксовані',async()=>{
  const f=fixture();
  const first=await f.run();
  f.advance(1000,-3600000);
  const second=await f.run();
  assert.equal(second.time-first.time,1010);
  assert.ok(second.generation>first.generation);
  f.advance(6500,3600000);
  const third=await f.run();
  assert.equal(third.time-second.time,6510);
  assert.equal(f.log.events.values().filter(e=>e.type==='clock-discontinuity').length,2);
  assert.ok(f.log.events.values().some(e=>e.type==='poll-gap'));
  const a=f.log.begin(500),b=f.log.begin(500);
  assert.equal(a.start,b.start);
  assert.ok(b.cycle>a.cycle);
});
test('Швидкі, повільні та критичні значення мають різний строк придатності',()=>{
  const reading={mono:100,fresh:true};
  assert.equal(freshReading(reading,2100,500),false);
  assert.equal(freshReading(reading,2100,3000),true);
  assert.equal(freshReading(reading,3000,10000,true),false);
  assert.equal(freshReading({fresh:true},100,500,true),false);
  assert.equal(cadenceGap(3500,3000),false);
  assert.equal(cadenceGap(3500,500),true);
});
test('Якість невалідного слова, декодування, пропуску та незапланованого виміру',async()=>{
  const f=fixture((a)=>a===10?[1,NaN,3]:undefined);
  const point=await f.run();
  assert.equal(sampleQuality(point,11).reason,'invalid-word');
  point.values.delete(10);
  assert.equal(sampleQuality(point,10).reason,'decode');
  assert.equal(sampleQuality(point,55).quality,'not-scheduled');
  point.reason='consecutive-errors';
  assert.equal(sampleQuality(point,55).quality,'missing');
});
test('Обмежені буфери, статистика та збереження лише перших 256 байтів фрагмента',()=>{
  const f=fixture(),log=f.log;
  const bytes=new Uint8Array(300);
  log.frame('RX',bytes);
  assert.equal(log.frames.total,0);
  log.detail=true;
  for(let i=0;i<2100;i++) {log.frame('RX',bytes);log.event('discard');}
  assert.equal(log.frames.values().length,128);
  assert.equal(log.frames.values()[0].bytes.length,256);
  assert.equal(log.frames.dropped,1972);
  assert.equal(log.events.values()[0].seq,53);
  assert.equal(log.events.dropped,52);
  assert.deepEqual(durationStats([4,1,3,2]),{count:4,min:1,mean:2.5,max:4,p95:4});
  for(let i=0;i<300;i++) log.endTx(log.startTx(12,3,20,1));
  assert.equal(log.transactions.values().length,256);
});
test('У старому CSV оцінка періоду потребує трьох інтервалів цього сигналу',()=>{
  const points=[0,0,100,200,300,5000].map(time=>({time,values:new Map([[2,0]])}));
  assert.equal(csvCadence(points.slice(0,3),2),undefined);
  assert.equal(csvCadence(points,2),100);
  assert.equal(csvCadence(points,1),undefined);
});

test('Коли штатний цикл вичерпав час, розбір 02 переходить у чергу наступного циклу',async()=>{
  let delayWork=false;
  const f=fixture((a,n)=>{
    if (delayWork) f.advance(75);
    if(a<=11 && a+n>11) fail('exception',2);
  },100);
  await f.run();
  delayWork=true;
  f.calls.length=0;
  // Два штатні читання поза підозрілим блоком займають решту доступного вікна.
  f.log.probe=true;
  await f.run();
  assert.deepEqual(f.calls.map(c=>c.phase),['probe','poll']);
  assert.ok(f.log.isolation.pending.length);
  delayWork=false;
  f.calls.length=0;
  await f.run();
  assert.ok(f.calls.some(c=>c.phase==='isolate'));
});

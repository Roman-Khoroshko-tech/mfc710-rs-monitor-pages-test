'use strict';

function crc16(bytes) {
  let crc = 0xffff;
  for (const value of bytes) {
    crc ^= value;
    for (let bit=0; bit<8; bit++) crc = crc & 1 ? (crc >>> 1) ^ 0xa001 : crc >>> 1;
  }
  return crc;
}
function fc03(unit,address,count) {
  if (![unit,address,count].every(Number.isInteger) || unit<1 || unit>247 || address<0 || count<1 || count>125 || address+count>65536) throw new RangeError('Некоректні параметри FC03');
  return rtuRequest(unit,3,address,count);
}
function rtuRequest(unit,fn,address,data) {
  const bytes = Uint8Array.of(unit,fn,address>>8,address&255,data>>8,data&255,0,0);
  const crc = crc16(bytes.subarray(0,6));
  bytes[6] = crc & 255;
  bytes[7] = crc >> 8;
  return bytes;
}
class RtuError extends Error {
  constructor(code,message) {
    super(message);
    this.code = code;
  }
}
function inspectResponse(bytes,request) {
  let sawCrc = false;
  let sawFormat = false;
  const functionCode = request.frame[1];
  for (let offset=0; offset+2<=bytes.length; offset++) {
    if (bytes[offset]!==request.unit) continue;
    const fn = bytes[offset+1];
    if (fn!==functionCode && fn!==(functionCode|0x80)) continue;
    const exception = fn===(functionCode|0x80);
    const writeReply = fn===6;
    const count = bytes[offset+2];
    if (!exception && !writeReply && count!==request.count*2) {
      if (count!==undefined) sawFormat = true;
      continue;
    }
    const length = exception ? 5 : writeReply ? 8 : 5+count;
    if (offset+length>bytes.length) continue;
    const frame = bytes.slice(offset,offset+length);
    const expected = frame[length-2] | (frame[length-1]<<8);
    if (crc16(frame.slice(0,-2))!==expected) {
      sawCrc = true;
      continue;
    }
    if (exception) {
      const descriptions = {1:'недопустима функція',2:'недопустима адреса',3:'недопустиме значення',4:'помилка пристрою'};
      const error = new RtuError('exception','Виняток Modbus '+frame[2]+(descriptions[frame[2]] ? ' – '+descriptions[frame[2]] : ''));
      error.exceptionCode = frame[2];
      return {error,offset,length,sawCrc,sawFormat};
    }
    if (writeReply) {
      if (request.frame.every((byte,index)=>frame[index]===byte)) return {words:[],offset,length,sawCrc,sawFormat};
      sawFormat = true;
      continue;
    }
    return {offset,length,sawCrc,sawFormat,words:Array.from({length:request.count}, (_,i) => (frame[3+2*i]<<8)|frame[4+2*i])};
  }
  return {sawCrc,sawFormat};
}
function pageTimer(callback,ms) {
  const id=setTimeout(callback,ms);
  return ()=>clearTimeout(id);
}
function rtuSilence(baud) {
  // У повторній серії при 9600 всі тайм-аути тренду виникли після паузи до 5 мс.
  return Math.max(baud===9600 ? 8 : 4,Math.ceil(3.5*11*1000/baud));
}
// Worker лише будить сторінку. Порт, перевірка тиші й усі транзакції залишаються в SerialRtu.
const serialTimerScript = `
const timers = new Map();
self.onmessage = ({data:[id,ms]}) => {
  clearTimeout(timers.get(id));
  timers.delete(id);
  if (ms!==undefined) timers.set(id,setTimeout(()=>{
    timers.delete(id);
    self.postMessage(id);
  },ms));
};`;
class SerialRtu {
  constructor(port,unit,baud,onLost,canWriteParameter=()=>false) {
    this.port = port;
    this.unit = unit;
    this.silence = rtuSilence(baud);
    this.onLost = onLost;
    this.canWriteParameter = canWriteParameter;
    this.lastRx = -Infinity;
    this.nextTx = 0;
    this.unresolvedReads = new Set();
    this.backgroundTimers = new Map();
    this.active = true;
    this.reader = port.readable.getReader();
    try {
      this.writer = port.writable.getWriter();
    } catch (error) {
      this.reader.releaseLock();
      throw error;
    }
    this.readTask = this.receive();
  }
  backgroundTimerWorker() {
    if (!globalThis.document?.hidden || typeof Worker==='undefined') return null;
    if (this.timerWorker!==undefined) return this.timerWorker;
    let url;
    try {
      url=URL.createObjectURL(new Blob([serialTimerScript],{type:'text/javascript'}));
      const worker=new Worker(url);
      worker.onmessage=({data:id})=>this.backgroundTimers.get(id)?.();
      worker.onerror=()=>{
        worker.terminate();
        this.timerWorker=null;
      };
      this.timerWorker=worker;
    } catch {
      this.timerWorker=null;
    } finally {
      if (url) URL.revokeObjectURL(url);
    }
    return this.timerWorker;
  }
  scheduleTimer(callback,ms) {
    const worker=this.backgroundTimerWorker();
    if (!worker) return pageTimer(callback,ms);
    // Таймер сторінки страхує відмову Worker. Обидва шляхи мають одне завершення.
    const finish=()=>{
      if (!this.backgroundTimers.has(id)) return;
      cancel();
      callback();
    };
    const id=setTimeout(finish,ms);
    const cancel=()=>{
      clearTimeout(id);
      if (this.backgroundTimers.delete(id) && this.timerWorker===worker) worker.postMessage([id]);
    };
    this.backgroundTimers.set(id,finish);
    worker.postMessage([id,ms]);
    return cancel;
  }
  async receive() {
    let reason = 'COM-порт від’єднано';
    try {
      while (this.active) {
        const {value,done} = await this.reader.read();
        if (done) break;
        this.lastRx = performance.now();
        const pending = this.pending;
        const log=this.diagnostics;
        log?.frame('RX',value,pending?.tx?.tx);
        if (!pending) {
          if (log) {
            log.counters.unsolicited++;
            log.event('discard',{reason:'no-pending-request',bytes:value.length});
          }
          continue;
        }
        const overflow=pending.bytes.length+value.length-1024;
        if(overflow>0) log?.event('discard',{reason:'rx-buffer-limit',bytes:overflow,tx:pending.tx?.tx});
        pending.bytes=pending.bytes.concat(Array.from(value.slice(-1024))).slice(-1024);
        // Деякі адаптери повертають локальне ехо запиту перед відповіддю.
        const echo = pending.frame;
        if (echo[1]===3 && pending.bytes.length>=echo.length && echo.every((byte,i) => pending.bytes[i]===byte)) {
          pending.bytes.splice(0,echo.length);
          log?.event('discard',{reason:'fc03-local-echo',tx:pending.tx?.tx,bytes:echo.length});
        }
        const result = inspectResponse(pending.bytes,pending);
        if (log && result.sawCrc && !pending.sawCrc) {
          log.event('discard',{tx:pending.tx?.tx,reason:'bad-crc'});
          log.counters.crcDuringRx=(log.counters.crcDuringRx || 0)+1;
        }
        pending.sawCrc ||= result.sawCrc;
        pending.sawFormat ||= result.sawFormat;
        if (result.words || result.error) {
          const discarded=pending.bytes.length-result.length;
          if (discarded) log?.event('discard',{reason:'outside-matched-frame',tx:pending.tx?.tx,bytes:discarded});
          if (echo[1]===3 && result.words && this.unresolvedReads.delete(pending.count)) {
            this.settle(new RtuError('ambiguous','Після тайм-ауту відповідь FC03 цієї довжини неоднозначна'));
          } else this.settle(result.error,result.words);
        }
      }
    } catch (error) {
      if (error.message) reason += ' – '+error.message;
    } finally {
      this.reader.releaseLock();
      if (this.active) this.onLost(reason);
    }
  }
  settle(error,words) {
    const pending = this.pending;
    if (!pending) return;
    this.pending = null;
    pending.cancelTimer();
    if (pending.tx) {
      this.diagnostics.endTx(pending.tx,error);
      const offset=40051-pending.tx.first;
      if (!error && pending.tx.fn===3 && offset>=0 && offset<words.length) this.diagnostics.firmware=words[offset];
    }
    if (error) pending.reject(error);
    else pending.resolve(words);
  }
  read(address,count,timeout=650,deadline=Infinity) {
    return this.exchange(fc03(this.unit,address,count),count,timeout,undefined,deadline);
  }
  async writeVerified(address,value,beforeSend) {
    if (!([2000,2001,2002,2003].includes(address) || address>=1384 && address<=1447 || this.canWriteParameter(address)) ||
        !Number.isInteger(address) || !Number.isInteger(value) || value<0 || value>65535) throw new RangeError('Некоректний запис FC06');
    try {
      await this.exchange(rtuRequest(this.unit,6,address,value),0,650,beforeSend);
    } catch (error) {
      // Тільки явна відмова у функції, адресі або значенні засвідчує відхилений запис.
      if (error.code==='exception' && [1,2,3].includes(error.exceptionCode)) error.writeRejected = true;
      throw error;
    }
    const [actual] = await this.read(address,1);
    if (actual!==value) {
      this.diagnostics?.event('readback-mismatch',{first:address,expected:value,actual});
      throw new RtuError('verify','Зворотне читання '+address+' не підтвердило запис');
    }
  }
  async exchange(frame,count,timeout,beforeSend,deadline=Infinity) {
    if (!this.active) throw new RtuError('closed','COM-порт закрито');
    if (this.busy) throw new RtuError('busy','Попередній запит ще виконується');
    this.busy = true;
    try {
      let wait = Math.max(this.nextTx,this.lastRx+this.silence)-performance.now();
      while (this.active && wait>0) {
        const remaining=deadline-performance.now();
        if (remaining<=0) throw new RtuError('budget','Вичерпано час діагностичного читання');
        await new Promise(resolve=>this.scheduleTimer(resolve,Math.min(wait,remaining)));
        wait = Math.max(this.nextTx,this.lastRx+this.silence)-performance.now();
      }
      if (!this.active) throw new RtuError('closed','COM-порт закрито');
      const remaining=deadline-performance.now();
      if (remaining<=0) throw new RtuError('budget','Вичерпано час діагностичного читання');
      timeout=Math.min(timeout,remaining);
      beforeSend?.();
      return await new Promise((resolve,reject) => {
        const pending = {unit:this.unit,count,frame,bytes:[],resolve,reject};
        const log=this.diagnostics;
        pending.tx=log?.startTx(this.unit,frame[1],frame[2]*256+frame[3],frame[1]===6 ? 1 : count);
        log?.frame('TX',frame,pending.tx?.tx);
        this.pending = pending;
        pending.cancelTimer = this.scheduleTimer(() => {
          // Відкинь пізні кадри перед наступним запитом, бо FC03 не повертає адресу регістра.
          this.nextTx = performance.now()+timeout;
          if (frame[1]===3) this.unresolvedReads.add(count);
          if (pending.bytes.length) log?.event('discard',{tx:pending.tx?.tx,reason:'unmatched-before-timeout',bytes:pending.bytes.length});
          const error = pending.sawCrc ? new RtuError('crc','Помилка CRC') :
            pending.sawFormat ? new RtuError('format','Некоректний формат відповіді') :
            pending.bytes.length ? new RtuError('incomplete','Неповний або незіставлений кадр') : new RtuError('timeout','Тайм-аут відповіді');
          this.settle(error);
        },timeout);
        this.writeTask = this.writer.write(frame).catch(error => {
          if (this.pending===pending) this.settle(new RtuError('io','Помилка COM-порту – '+error.message));
        });
      });
    } finally {
      this.busy = false;
    }
  }
  async close() {
    if (!this.active) return;
    this.active = false;
    this.settle(new RtuError('closed','COM-порт закрито'));
    this.timerWorker?.terminate();
    this.timerWorker=null;
    for (const wake of this.backgroundTimers.values()) wake();
    await this.reader.cancel().catch(() => {});
    await this.readTask;
    await this.writer.abort().catch(() => {});
    this.writer.releaseLock();
    await this.port.close();
  }
}

if (typeof module!=='undefined') module.exports = {crc16,fc03,rtuRequest,inspectResponse,RtuError,SerialRtu,rtuSilence};

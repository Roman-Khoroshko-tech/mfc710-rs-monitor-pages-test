import {test} from 'node:test';
import assert from 'node:assert/strict';
import rtu from '../src/rtu.js';
import measurements from '../src/measurements.js';

const {crc16,fc03,rtuRequest,inspectResponse,SerialRtu} = rtu;
function response(bytes) {
  const sum = crc16(bytes);
  return Uint8Array.from([...bytes,sum&255,sum>>8]);
}
function mockPort(onWrite) {
  let input;
  const sent = [];
  const port = {
    readable:new ReadableStream({start(controller) { input=controller; }}),
    writable:new WritableStream({write(frame) {
      sent.push(Array.from(frame));
      onWrite?.(frame,bytes=>input.enqueue(Uint8Array.from(bytes)));
    }}),
    async close() {}
  };
  return {port,sent};
}
function open(t,onWrite) {
  const {port,sent} = mockPort(onWrite);
  const transport = new SerialRtu(port,1,57600,()=>{},address=>address===41030);
  t.after(()=>transport.close());
  return {transport,sent};
}

test('Відмова створення потоку запису звільняє потік читання',()=>{
  const readable=new ReadableStream();
  const writable=new WritableStream();
  const held=writable.getWriter();
  try {
    assert.throws(()=>new SerialRtu({readable,writable},12,9600,()=>{}));
    assert.equal(readable.locked,false);
  } finally { held.releaseLock(); }
});

test('CRC-16/Modbus, еталонні FC03 та FC06, порядок байтів',()=>{
  assert.equal(crc16(Buffer.from('123456789')),0x4b37);
  assert.deepEqual([...fc03(1,0,10)],[1,3,0,0,0,10,0xc5,0xcd]);
  assert.deepEqual([...rtuRequest(1,6,1,3)],[1,6,0,1,0,3,0x98,0x0b]);
  assert.deepEqual([...fc03(12,40004,1)].slice(0,6),[12,3,0x9c,0x44,0,1]);
  for (const args of [[0,0,1],[248,0,1],[1,0,126],[1,65535,2]]) assert.throws(()=>fc03(...args),RangeError);
});
test('FC03 приймає лише потрібний вузол, функцію, довжину та CRC',()=>{
  const request={unit:1,count:1,frame:fc03(1,0,1)};
  const parse=bytes=>inspectResponse(Array.from(bytes),request);
  assert.deepEqual(parse(response([1,3,2,0xff,0x86])).words,[65414]);
  assert.equal(parse(response([2,3,2,0,0])).words,undefined);
  assert.equal(parse(response([1,4,2,0,0])).words,undefined);
  assert.ok(parse(response([1,3,4,0,1,0,2])).sawFormat);
  assert.ok(parse([1,3,2,1,2,0,0]).sawCrc);
  assert.equal(parse([1,3,2,0]).words,undefined);
  assert.equal(parse(response([1,0x83,2])).error.exceptionCode,2);
});
test('Потік збирає фрагменти після локального ехо, друга транзакція заблокована',async t=>{
  let reply;
  const {transport,sent}=open(t,(frame,emit)=>{ reply=emit; emit(frame); });
  const first=transport.read(1001,1);
  await assert.rejects(transport.read(1002,1),{code:'busy'});
  const bytes=response([1,3,2,0,7]);
  reply(bytes.slice(0,3));
  await new Promise(resolve=>setImmediate(resolve));
  reply(bytes.slice(3));
  assert.deepEqual(await first,[7]);
  assert.equal(sent.length,1);
});
test('9600 · після читання стану MFC710 наступний FC03 отримує щонайменше 8 мс паузи',async t=>{
  let mono=1000,lastResponse;
  const gaps=[];
  t.mock.method(performance,'now',()=>mono);
  const {port}=mockPort((frame,emit)=>{
    const address=frame[2]*256+frame[3],count=frame[4]*256+frame[5];
    if (lastResponse!==undefined) gaps.push(mono-lastResponse);
    if (address===40004 && mono-lastResponse<8) return;
    lastResponse=mono;
    emit(response([12,3,count*2,...Array(count*2).fill(0)]));
  });
  const transport=new SerialRtu(port,12,9600,()=>{});
  t.after(()=>transport.close());
  transport.scheduleTimer=(callback,ms)=>{
    const id=setImmediate(()=>{mono+=ms;callback();});
    return ()=>clearImmediate(id);
  };
  await transport.read(2000,7);
  assert.deepEqual(await transport.read(40004,2),[0,0]);
  assert.deepEqual(gaps,[8]);
});
test('Тайм-аут і поганий CRC мають окремі результати',async t=>{
  const {transport}=open(t,(frame,emit)=>{
    if (frame[3]===1) emit([1,3,2,0,7,0,0]);
  });
  await assert.rejects(transport.read(0,1,25),{code:'timeout'});
  await assert.rejects(transport.read(1,1,25),{code:'crc'});
});
test('FC06 вимагає точного ехо, зворотного FC03 і збігу значення',async t=>{
  let mismatch=false;
  const {transport,sent}=open(t,(frame,emit)=>{
    if (frame[1]===6) emit(frame);
    else emit(response([1,3,2,0,mismatch?13:14]));
  });
  await transport.writeVerified(41030,14);
  mismatch=true;
  await assert.rejects(transport.writeVerified(41030,14),{code:'verify'});
  assert.deepEqual(sent.map(frame=>frame[1]),[6,3,6,3]);
  const frame=rtuRequest(1,6,41030,14);
  assert.ok(inspectResponse([...rtuRequest(1,6,41030,15)],{unit:1,frame}).sawFormat);
  await assert.rejects(transport.writeVerified(40051,14),RangeError);
  await assert.rejects(transport.writeVerified(41030,-1),RangeError);
  assert.equal(sent.length,4);
});
test('Невизначене підтвердження FC06 не повторює запис',async t=>{
  const {transport,sent}=open(t,()=>{});
  await assert.rejects(transport.writeVerified(41030,14),{code:'timeout'});
  assert.deepEqual(sent.map(frame=>frame[1]),[6]);
});
test('Виняток FC06 відрізняється від винятку зворотного читання',async t=>{
  let rejectWrite=true;
  const {transport,sent}=open(t,(frame,emit)=>{
    if (frame[1]===6 && !rejectWrite) emit(frame);
    else emit(response([1,frame[1]|128,3]));
  });
  await assert.rejects(transport.writeVerified(41030,14),{writeRejected:true});
  rejectWrite=false;
  await assert.rejects(transport.writeVerified(41030,14),error=>error.code==='exception' && !error.writeRejected);
  assert.deepEqual(sent.map(f=>f[1]),[6,6,3]);
});
test('Помилка пристрою або неоднозначний виняток FC06 залишає результат невідомим',async t=>{
  let code=4;
  const {transport,sent}=open(t,(_frame,emit)=>emit(response([1,0x86,code])));
  for (code of [4,5,11]) {
    await assert.rejects(transport.writeVerified(41030,14),err=>err.exceptionCode===code && !err.writeRejected);
  }
  assert.deepEqual(sent.map(frame=>frame[1]),[6,6,6]);
});
test('Скасування в момент передачі не надсилає FC06',async t=>{
  const {transport,sent}=open(t);
  await assert.rejects(transport.writeVerified(41030,14,()=>{throw Error('cancel');}),/cancel/);
  assert.deepEqual(sent,[]);
});

test('Пізній RX без запиту відкидається, неоднозначна відповідь FC03 не стає виміром',async t=>{
  let deliver,respond=false;
  const {transport}=open(t,(frame,emit)=>{deliver=emit;if(respond)emit(response([1,3,2,0,42]));});
  const log=new measurements.SessionDiagnostics('rtu',{unit:1});
  log.detail=true;
  transport.diagnostics=log;
  await assert.rejects(transport.read(10,1,25),{code:'timeout'});
  deliver(response([1,3,2,0,21]));
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(log.counters.unsolicited,1);
  respond=true;
  await assert.rejects(transport.read(11,1,100),{code:'ambiguous'});
  assert.deepEqual(await transport.read(11,1,100),[42]);
  assert.deepEqual(log.events.values().filter(e=>e.type==='transaction').map(e=>e.result),['timeout','ambiguous','ok']);
  assert.equal(log.frames.values().filter(f=>f.direction==='TX').length,3);
});
test('Неповний кадр і вичерпання бюджету до TX реєструються окремо',async t=>{
  const {transport,sent}=open(t,(_frame,emit)=>emit([1,3,2,0]));
  const log=new measurements.SessionDiagnostics('rtu',{unit:1});
  transport.diagnostics=log;
  await assert.rejects(transport.read(10,1,25),{code:'incomplete'});
  await assert.rejects(transport.read(12,1,25,performance.now()-1),{code:'budget'});
  assert.equal(sent.length,1);
  assert.equal(log.counters.incomplete,1);
});

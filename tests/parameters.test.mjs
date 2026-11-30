import {test} from 'node:test';
import assert from 'node:assert/strict';
import parameters from '../src/parameters.js';
const {signed,physicalWord,minimumReferenceFrequency,plcPortContext,encodeParameter,
  restoreInput,planParameterWrites,executeParameterPlan,verifyWords,motorRatingFormat} = parameters;

const int=(min,max)=>({min,max,divisor:1});
function spec(address,format) {
  const group=Math.floor((address-40000)/1000), index=address%1000;
  return {address,group,index,id:group+'.'+index,format};
}
const catalog=new Map([
  spec(42011,minimumReferenceFrequency),spec(41030,{min:0,max:600,divisor:10}),
  spec(45144,{options:{0:'Ні',1:'Так'},divisor:1}),spec(40051),
  spec(46001,int(0,39)), ...[46002,46003,46004].map(address=>spec(address,int(0,511)))
].map(s=>[s.address,s]));
function makePlan(drafts,words) {
  return planParameterWrites(catalog,drafts.map(([address,input])=>({address,input,expected:words.get(address)})),a=>words.get(a));
}
const initial=()=>new Map([[45144,0],[46001,0],[46002,0],[46003,0],[46004,0],[41030,12]]);

test('Масштаб потужності та струму визначає звірена пара сире слово / показ OP‑11',()=>{
  assert.deepEqual(motorRatingFormat(27,'2,7','3','кВт'),{min:0,max:6,divisor:10,unit:'кВт'});
  assert.deepEqual(motorRatingFormat(78,'0.78','1','А'),{min:0,max:2,divisor:100,unit:'А'});
  assert.deepEqual(motorRatingFormat(78,'7.8','5','А'),{min:0,max:10,divisor:10,unit:'А'});
  assert.equal(motorRatingFormat(78,'0','5','А'),undefined);
  assert.equal(motorRatingFormat(78,'7.8','3','А'),undefined);
  assert.equal(motorRatingFormat(78,'78','50','А'),undefined);
  assert.equal(motorRatingFormat(0,'0','5','А'),undefined);
});

test('Знак, фізична одиниця, межі й двостороннє перетворення формату 2.11',()=>{
  assert.deepEqual([0,32767,32768,65535].map(signed),[0,32767,-32768,-1]);
  assert.equal(physicalWord(int(0,65535),65535),65535);
  assert.equal(minimumReferenceFrequency.unit,'Гц');
  const param=catalog.get(42011);
  for (let raw=-5500;raw<=5500;raw++) {
    const word=raw&65535;
    assert.equal(physicalWord(param.format,word),raw/10);
    assert.equal(encodeParameter(param,restoreInput(param,word)),word);
  }
  assert.equal(encodeParameter(param,'-12,2'),65414);
  for (const input of ['',' ','-550.1','550.1','1.23','NaN','Infinity','1e2','12 Гц','0x10']) assert.equal(encodeParameter(param,input),undefined);
  assert.equal(encodeParameter(catalog.get(40051),'1'),undefined);
});
test('Ролі A/B/C, невідома функція, константа та межі PCH',()=>{
  const a=catalog.get(46002), b=catalog.get(46003);
  assert.equal(plcPortContext(a,()=>0).role,'pch');
  assert.equal(plcPortContext(b,()=>0).role,'unused');
  assert.equal(plcPortContext(b,()=>8).role,'literal');
  for (const fn of [0,8,40,44,60,undefined]) assert.equal(encodeParameter(b,'12',()=>fn),undefined);
  for (const value of [0,511]) assert.equal(encodeParameter(a,String(value),()=>0),value);
  for (const value of [-1,512]) assert.equal(encodeParameter(a,String(value),()=>0),undefined);
  assert.equal(restoreInput(a,512,()=>0),undefined);
  assert.equal(encodeParameter(catalog.get(46001),'40'),undefined);
});
test('Спільний план конфігурації вимкненого ПЛК та майбутньої функції',()=>{
  const words=initial();
  const steps=makePlan([[45144,'1'],[46003,'11'],[46001,'1']],words);
  assert.deepEqual(steps.map(s=>s.address),[46001,46003,45144]);
  assert.deepEqual(steps[1].guards,[[45144,0],[46001,1]]);
  assert.deepEqual(steps[2].guards,[[46001,1],[46003,11]]);
  assert.deepEqual(makePlan([[46002,'511']],words).map(s=>s.address),[46002]);
  assert.throws(()=>makePlan([[46003,'11']],words),/не використовує/);
  words.set(46001,1);
  assert.throws(()=>makePlan([[46003,'11'],[46001,'0']],words),/не використовує/);
});
test('Активний або невідомий ПЛК вимагає явно погодженого вимкнення',()=>{
  const words=initial();
  words.set(45144,1);
  assert.throws(()=>makePlan([[46001,'1']],words),/5.144/);
  assert.deepEqual(makePlan([[46001,'1'],[45144,'0']],words).map(s=>s.address),[45144,46001]);
  words.delete(45144);
  assert.throws(()=>makePlan([[46001,'1']],words),/5.144/);
});
test('Зміна навіть останнього слова до початку плану зупиняє весь запис',async()=>{
  const words=initial();
  const steps=makePlan([[46001,'1'],[46003,'11'],[45144,'1']],words);
  words.set(46003,4);
  let count=0;
  const {results}=await executeParameterPlan(steps,{permitted:()=>true,read:a=>words.get(a),execute:()=>{count++;}});
  assert.equal(count,0);
  assert.deepEqual(results.map(r=>r.status),['pending','rejected','pending']);
});
for (const mode of ['успіх','відхилення','втрата зв’язку','скасування','зміна залежності']) {
  test('Виконання плану · '+mode,async()=>{
    const words=initial(), writes=[];
    const steps=makePlan([[45144,'1'],[46001,'1'],[46003,'11']],words);
    let allowed=true;
    const {results}=await executeParameterPlan(steps,{
      permitted:()=>allowed,read:a=>words.get(a),
      execute:async(step,onSend)=>{
        await verifyWords(step.guards,a=>words.get(a));
        await verifyWords([[step.address,step.expected]],a=>words.get(a));
        onSend();
        writes.push(step.address);
        if (writes.length===2 && mode==='відхилення') throw Object.assign(Error('03'),{writeRejected:true});
        if (writes.length===2 && mode==='втрата зв’язку') { allowed=false; throw Error('disconnect'); }
        words.set(step.address,step.word);
        if (writes.length===1 && mode==='скасування') allowed=false;
        if (writes.length===2 && mode==='зміна залежності') words.set(46001,0);
      }
    });
    const states={
      'успіх':['confirmed','confirmed','confirmed'], 'відхилення':['confirmed','rejected','pending'],
      'втрата зв’язку':['confirmed','unknown','pending'], 'скасування':['confirmed','pending','pending'],
      'зміна залежності':['confirmed','confirmed','rejected']
    };
    assert.deepEqual(results.map(row=>row.status),states[mode]);
    assert.deepEqual(writes,[46001,46003,45144].slice(0,mode==='успіх'?3:mode==='скасування'?1:2));
  });
}

const test = require('node:test');
const assert = require('node:assert/strict');
const {executeParameterPlan} = require('../src/parameters.js');

test('Скасування на межі підтвердженого кроку зберігає решту невиконаною',async ()=>{
  let active=true;
  const sent=[];
  const steps=[41001,41002].map(address=>({address,expected:1,guards:[]}));
  const result=await executeParameterPlan(steps,{
    read:async()=>1, permitted:()=>active,
    checkpoint:async()=>{if(sent.length) active=false;},
    execute:async(step,beforeSend)=>{beforeSend();sent.push(step.address);}
  });
  assert.deepEqual(sent,[41001]);
  assert.deepEqual(result.results.map(r=>r.status),['confirmed','pending']);
});

test('Копії сталих частот використовують той самий знаковий формат',()=>{
  const {parameterCatalog,catalog}=require('../src/catalog.js');
  assert.equal(parameterCatalog.size,668);
  assert.equal(catalog.length,512);
  for(let i=0;i<7;i++) assert.equal(catalog[168+i].format,parameterCatalog.get(42033+i).format);
  assert.equal(catalog[189].format,parameterCatalog.get(42012).format);
});

test('Сирий код поза відомим переліком не підтверджує семантичний збіг',()=>{
  const a=base([[44023,3]]);
  const [r]=M.compareMaps(a,a,specs);
  assert.equal(r.rawEqual,true);assert.equal(r.status,'format');
});
test('Копії констант 5.120–5.143 декодуються як знакові числа',()=>{
  const {catalog,parameterCatalog}=require('../src/catalog.js');
  for(let i=0;i<24;i++) assert.equal(catalog[320+i].format,parameterCatalog.get(45120+i).format);
});

const M=require('../src/maps.js');
const {parameterCatalog:specs,catalog:pch}=require('../src/catalog.js');
const spec=id=>specs.get(id);
const base=(rows=[])=>M.parseParameterMap(JSON.stringify({format:'mfc710-parameter-map',version:1,model:'MFC710',
  firmware:1263,variant:400,complete:false,parameters:rows.map(([address,word])=>({address,word}))}));
const previousMap={
  ...base([[42011,0],[41254,65535]]),version:2,origin:'offline',legacyCounts:true,
  readStates:[{address:42012,status:'unavailable'}],
  edits:[{address:42011,before:{status:'read',word:65414}},{address:42013,before:{status:'read',word:1}}]
};

test('Номери, групи й сторінки інструкції в єдиному каталозі параметрів',()=>{
  const groups=Array(7).fill(0);
  for(const [address,s] of specs){
    groups[s.group]++;
    assert.equal(address,40000+s.group*1000+s.index);
    assert.ok(s.source.page>=82 && s.source.page<=109);
  }
  assert.deepEqual(groups,[61,84,81,71,74,105,192]);
  assert.equal(new Set(pch.map(s=>s.address)).size,512);
  assert.equal([...specs.values()].filter(s=>s.format).length,252);
  assert.equal(spec(40004).source.page,82);
  assert.equal(spec(40079).source.page,83);
  assert.equal(spec(41067).source.page,87);
});

test('Раніше збережена v2 зберігає початкові слова, нуль, невідомі адреси та вилучення',()=>{
  const map=M.parseParameterMap(JSON.stringify(previousMap));
  assert.deepEqual(map.parameters,previousMap.parameters);
  assert.deepEqual(map.edits,previousMap.edits);
  assert.deepEqual(M.mapStates(map).get(42011),{status:'edited',word:0});
  assert.deepEqual(M.mapStates(map).get(42012),{status:'unavailable'});
  assert.deepEqual(M.mapStates(map).get(42013),{status:'removed'});
  assert.deepEqual(M.parseParameterMap(JSON.stringify({...map,parameters:[],edits:[]})).parameters,[]);
});

test('Порівняння за адресою, двосторонні пропуски, якість та CSV',()=>{
  const a=base([[42011,0],[41009,65535],[42012,10]]),b=base([[42033,0],[42011,1],[41009,65535]]);
  a.readStates=[{address:42013,status:'error'},{address:42014,status:'unavailable'},{address:42015,status:'unread'}];
  b.readStates=a.readStates;
  const r=M.compareMaps(a,b,specs),statuses=Object.fromEntries(r.map(r=>[r.address,r.status]));
  assert.deepEqual(statuses,{41009:'format',42011:'different',42012:'missingB',42013:'error',42014:'unavailable',42015:'unread',42033:'missingA'});
  assert.equal(r[0].rawEqual,true);
  assert.equal(M.compareMaps(a,{...a,parameters:[...a.parameters].reverse()},specs).find(r=>r.address===42011).status,'equal');
  assert.match(M.comparisonCsv(r.filter(r=>r.status==='different')),/"0";"1"/);
  for(const patch of [{firmware:1262},{variant:500},{variant:null},{firmware:null},{options:['AcR']}]){
    assert.equal(M.compareMaps(a,{...a,...patch},specs).find(r=>r.address===42011).status,'uncertain');
  }
});

test('1529 невизначених адрес дають окремі підсумки сирих слів і семантики',()=>{
  const words=[];
  for(let group=1;group<=6;group++) for(let index=1;index<=255;index++){
    if(group===4 && index===2) continue;
    words.push([40000+group*1000+index,0]);
  }
  const a={...base(words),variant:null},b={...base(words),variant:null};
  b.parameters.at(-1).word=65535;
  const rows=M.compareMaps(a,b,specs);
  assert.deepEqual(M.comparisonCounts(rows),{rawEqual:1528,rawDifferent:1,rawMissing:0,semanticEqual:0,semanticDifferent:0,semanticUnknown:1529});
  assert.equal(rows.at(-1).profileStatus,'unknown');
  assert.match(M.comparisonCsv([rows.at(-1)]),/"Слова різні";"Невизначені дані профілю"/);
});

test('v2 відхиляє перетин станів, некоректне слово, адресу доступу; офлайн ніколи не є повною копією',()=>{
  const model={...previousMap,parameters:[],readStates:[],edits:[]};
  for(const patch of [{parameters:[{address:44002,word:0}]},{parameters:[{address:42011,word:-1}]},
    {parameters:[{address:42011,word:0}],readStates:[{address:42011,status:'error'}]},
    {edits:[{address:42011,before:{status:'unread',word:0}}]}]){
    assert.throws(()=>M.parseParameterMap(JSON.stringify({...model,...patch})));
  }
  assert.equal(M.parseParameterMap(JSON.stringify({...model,complete:true})).complete,false);
});

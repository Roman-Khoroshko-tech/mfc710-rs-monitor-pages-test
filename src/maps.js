'use strict';
const parameterMapKind='mfc710-parameter-map';
const excludedParameterAddress=44002;
function mapAddressAllowed(address) {
  if (!Number.isInteger(address) || address===excludedParameterAddress) return false;
  const group = Math.floor((address-40000)/1000);
  return group>=1 && group<=6 && address%1000>=1 && address%1000<=255;
}
function registerWord(value) {
  return Number.isInteger(value) && value>=0 && value<=65535;
}
function parseParameterMap(json) {
  const map = JSON.parse(json);
  if (map?.format!==parameterMapKind || ![1,2].includes(map.version) || map.model!=='MFC710' ||
      !Array.isArray(map.parameters) || (!map.parameters.length && map.version===1) || map.parameters.length>1530 ||
      !(map.firmware===null || registerWord(map.firmware))) {
    throw new Error('Потрібна карта JSON, створена MFC710 RS Monitor.');
  }
  const seen = new Set();
  const parameters = map.parameters.map(entry=>{
    const {address,word} = entry || {};
    if (!mapAddressAllowed(address) || !registerWord(word) || seen.has(address)) {
      throw new Error('Карта містить недопустимі або повторні адреси чи значення.');
    }
    seen.add(address);
    return {address,word};
  }).sort((a,b)=>a.address-b.address);
  const created = typeof map.createdAt==='string' ? Date.parse(map.createdAt) : NaN;
  const result={
    format:parameterMapKind,version:map.version,model:'MFC710',firmware:map.firmware,
    createdAt:Number.isFinite(created) ? new Date(created).toISOString() : null,
    slave:Number.isInteger(map.slave) && map.slave>=1 && map.slave<=247 ? map.slave : null,
    variant:[400,500,690].includes(map.variant) ? map.variant : null,
    complete:map.complete===true,
    unavailable:Number.isInteger(map.unavailable) && map.unavailable>=0 && map.unavailable<=1530 ? map.unavailable : null,
    unread:Number.isInteger(map.unread) && map.unread>=0 && map.unread<=1530 ? map.unread : null,
    parameters
  };
  if(map.version===2) validateMapDetails(map,result,seen);
  else result.complete=result.complete && result.unread===0 && result.unavailable!==null &&
    result.parameters.length+result.unavailable===1529 && result.firmware!==null;
  return result;
}

// У v1 лічильники стосуються всієї карти. Відновити адреси пропусків із них неможливо.
const mapRules=typeof module==='undefined'?{plcPortContext,restoreInput}:require('./parameters.js');
const mapReadStatuses=['unavailable','unread','error'];
const stateLabels={read:'Зчитано',prepared:'Підготовлено офлайн',edited:'Змінено офлайн',removed:'Вилучено',absent:'Відсутній запис',
  unavailable:'Недоступний (02)',unread:'Не читався',error:'Помилка читання'};
function validateMapDetails(map,result,seen){
  const invalid=()=>{throw Error('Некоректні стани читання або походження карти v2.');};
  if(!['offline','device'].includes(map.origin) || !Array.isArray(map.readStates) || !Array.isArray(map.edits)) invalid();
  result.origin=map.origin;
  if(map.options!=null){
    if(!Array.isArray(map.options) || map.options.some(v=>typeof v!=='string' || !v.length || v.length>64)) invalid();
    result.options=[...new Set(map.options)].sort();
  }
  result.readStates=map.readStates.map(({address,status})=>{
    if(!mapAddressAllowed(address) || seen.has(address) || !mapReadStatuses.includes(status)) invalid();
    seen.add(address);
    return {address,status};
  }).sort((a,b)=>a.address-b.address);
  const modified=new Set();
  result.edits=map.edits.map(({address,before})=>{
    if(!mapAddressAllowed(address) || modified.has(address) || !before ||
       !['absent','read',...mapReadStatuses].includes(before.status) ||
       (before.status==='read' ? !registerWord(before.word) : before.word!==undefined)) invalid();
    modified.add(address);
    return {address,before:before.status==='read'?{status:'read',word:before.word}:{status:before.status}};
  });
  if(map.origin==='device' && result.edits.length) invalid();
  result.complete=map.origin==='device' && result.complete && result.firmware!==null && seen.size===1529 &&
    result.readStates.every(row=>row.status==='unavailable');
  result.legacyCounts=map.legacyCounts===true;
  if(!result.legacyCounts){
    result.unavailable=result.readStates.filter(r=>r.status==='unavailable').length;
    result.unread=result.readStates.length-result.unavailable;
  }
}
function mapStates(map){
  const states=new Map((map.readStates || []).map(({address,status})=>[address,{status}]));
  const edits=new Map((map.edits || []).map(e=>[e.address,e.before]));
  for(const {address,word} of map.parameters){
    const before=edits.get(address);
    states.set(address,{status:before?(before.status==='read'?'edited':'prepared'):'read',word});
  }
  for(const [address] of edits) if(!states.has(address)) states.set(address,{status:'removed'});
  return states;
}
function compatibilityProfile(map){
  return {model:map.model,firmware:map.firmware ?? null,variant:map.variant ?? null,options:map.options ?? null,
    get identified(){return registerWord(this.firmware) && [400,500,690].includes(this.variant);}};
}
function compareMapProfiles(a,b){
  if ((a.firmware!=null && b.firmware!=null && a.firmware!==b.firmware) ||
      (a.variant!=null && b.variant!=null && a.variant!==b.variant) ||
      (a.options!=null && b.options!=null && JSON.stringify(a.options)!==JSON.stringify(b.options))) return 'different';
  if (!compatibilityProfile(a).identified || !compatibilityProfile(b).identified ||
      (a.options==null)!==(b.options==null)) return 'unknown';
  return 'matching';
}
const comparisonLabels={equal:'Підтверджений збіг',different:'Підтверджена відмінність',missingA:'Відсутній у A',missingB:'Відсутній у B',
  missingBoth:'Відсутній в обох',unread:'Не читався',error:'Помилка читання',unavailable:'Недоступний',
  format:'Формат або контекст не підтверджено',uncertain:'Зіставність профілів не підтверджено'};
const rawComparisonLabels={equal:'Слова збігаються',different:'Слова різні',missing:'Бракує слова'};
const mapProfileLabels={matching:'Дані профілів збігаються',different:'Дані профілів різні',unknown:'Невизначені дані профілю'};
function compareMaps(a,b,specs,describe){
  const left=mapStates(a),right=mapStates(b);
  const profileStatus=compareMapProfiles(a,b);
  return [...new Set([...left.keys(),...right.keys()])].sort((x,y)=>x-y).map(address=>{
    const spec=specs.get(address),x=left.get(address),y=right.get(address);
    const rawEqual=x?.word!==undefined && y?.word!==undefined ? x.word===y.word : null;
    const rawStatus=rawEqual===null?'missing':rawEqual?'equal':'different';
    const form=spec?.displayFormat || spec?.format;
    const valueA=x?.word===undefined?'':describe?.(spec,x.word,id=>left.get(id)?.word,a.firmware);
    const valueB=y?.word===undefined?'':describe?.(spec,y.word,id=>right.get(id)?.word,b.firmware);
    const unit=form?.unit || '';
    let status;
    if(!x || x.status==='removed') status=!y || y.status==='removed'?'missingBoth':'missingA';
    else if(!y || y.status==='removed') status='missingB';
    else if(x.word===undefined || y.word===undefined) status=['error','unavailable','unread'].find(s=>x.status===s || y.status===s) || 'uncertain';
    else if(profileStatus!=='matching') status='uncertain';
    else {
      const port=mapRules.plcPortContext(spec,id=>left.get(id)?.word);
      const compatible=port?!port.reason && port.fn===right.get(port.base)?.word:spec?.confirmation==='confirmed';
      const valid=compatible && mapRules.restoreInput(spec,x.word,id=>left.get(id)?.word)!==undefined &&
        mapRules.restoreInput(spec,y.word,id=>right.get(id)?.word)!==undefined;
      status=valid?(rawEqual?'equal':'different'):'format';
    }
    return {address,id:spec?.id || Math.floor((address-40000)/1000)+'.'+address%1000,name:spec?.name || '',a:x,b:y,rawEqual,rawStatus,status,profileStatus,unit,valueA,valueB};
  });
}
function comparisonCounts(rows){
  const counts={rawEqual:0,rawDifferent:0,rawMissing:0,semanticEqual:0,semanticDifferent:0,semanticUnknown:0};
  for(const row of rows){
    if(row.rawEqual===null) counts.rawMissing++;
    else if(row.rawEqual) counts.rawEqual++;
    else counts.rawDifferent++;
    if(row.status==='equal') counts.semanticEqual++;
    else if(row.status==='different') counts.semanticDifferent++;
    else counts.semanticUnknown++;
  }
  return counts;
}
function csvRows(rows){
  return rows.map(row=>row.map(v=>'"'+String(v ?? '').replaceAll('"','""')+'"').join(';')).join('\r\n')+'\r\n';
}
function comparisonCsv(rows){
  return csvRows([['Параметр','Регістр','Назва','Слово A','Слово B','Стан A','Стан B','Збіг слів','Порівняння','Одиниця','Значення A','Значення B',
    'Сирі слова','Дані профілів'],
    ...rows.map(r=>[r.id,r.address,r.name,r.a?.word,r.b?.word,stateLabels[r.a?.status || 'absent'],stateLabels[r.b?.status || 'absent'],
      r.rawEqual===null?'':r.rawEqual?'Так':'Ні',comparisonLabels[r.status],r.unit,r.valueA,r.valueB,
      rawComparisonLabels[r.rawStatus],mapProfileLabels[r.profileStatus]])]);
}
if(typeof module!=='undefined') module.exports={parseParameterMap,mapStates,compareMaps,comparisonCounts,comparisonCsv,compatibilityProfile};

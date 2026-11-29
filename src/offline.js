'use strict';
(function initOfflineTools(){
  let copy=offlineCopy(),sourceName='',files={A:null,B:null},comparison=[],filtered=[];
  const revisions={offlineFile:0,compareFileA:0,compareFileB:0};
  function button(text,action){
    const element=document.createElement('button');
    element.type='button';element.textContent=text;element.onclick=action;
    return element;
  }
  function fillGroups(id){
    $(id).add(new Option('Усі групи',''));
    parameterGroupTitles.forEach((title,group)=>{if(group) $(id).add(new Option(group+' · '+title,String(group)));});
  }
  function matches(address,id,name,prefix){
    const group=$(prefix+'Group').value,search=$(prefix+'Query').value.trim().toLocaleLowerCase('uk');
    return (!group || id.split('.')[0]===group) && (id+' '+address+' '+name).toLocaleLowerCase('uk').includes(search);
  }
  function catalogList(value=$('offlineParam').value){
    const select=$('offlineParam');
    select.replaceChildren();
    for(const spec of parameterCatalog.values()){
      if(mapAddressAllowed(spec.address) && matches(spec.address,spec.id,spec.name,'offline'))
        select.add(new Option(spec.id+' · '+spec.name,String(spec.address)));
    }
    if([...select.options].some(o=>o.value===value)) select.value=value;
    editorRule();
  }
  function editorRule(){
    const spec=parameterCatalog.get(Number($('offlineParam').value));
    const lookup=id=>copy.states.get(id)?.word;
    const form=spec?.format,port=plcPortContext(spec,lookup);
    const reason=port?.reason || (!form?'Формат запису не підтверджено.':'');
    const options=form?.options || (spec?.group===6 && spec.address===plcFunctionAddress(spec)?spec.displayFormat?.options:null);
    const choice=$('offlineChoice'),field=$('offlineValue');
    choice.hidden=!options;field.hidden=Boolean(options);
    field.disabled=choice.disabled=$('offlineApply').disabled=Boolean(reason);
    const value=restoreInput(spec,lookup(spec?.address),lookup);
    choice.replaceChildren(new Option('Вибрати…',''));
    if(options) for(const [code,label] of Object.entries(options)){
      if(label && encodeParameter(spec,code,lookup)!==undefined) choice.add(new Option(code+' · '+label,code));
    }
    field.value=choice.value=value ?? '';
    $('offlineRules').textContent=spec?[reason || (options?'Допустимі значення у списку.':
      form.min+' … '+form.max+' '+(form.unit || '')+' · крок '+1/form.divisor),
      'TWERD '+spec.source.edition+' · с. '+spec.source.page,spec.revisionNote || ''].join(' '):'Параметрів за цим запитом немає.';
  }
  function editorRows(){
    const body=$('offlineRows');body.replaceChildren();
    const lookup=id=>copy.states.get(id)?.word,original=id=>copy.original.get(id)?.word;
    for(const [address,state] of [...copy.states].sort(([a],[b])=>a-b)){
      const spec=parameterCatalog.get(address),id=spec?.id || Math.floor((address-40000)/1000)+'.'+address%1000;
      const modified=['prepared','edited','removed'].includes(state.status);
      if(($('offlineChanged').checked && !modified) || !matches(address,id,spec?.name || '','offline')) continue;
      const row=body.insertRow(),before=copy.original.get(address);
      for(const v of [id,spec?.name || 'Регістр '+address,parameterText(spec,before?.word,original,copy.source.firmware),parameterText(spec,state.word,lookup,copy.source.firmware),stateLabels[state.status]])
        row.insertCell().textContent=v;
      const actions=row.insertCell();
      if(spec && mapAddressAllowed(address) && spec.format) actions.append(button('Редагувати',()=>{catalogList(String(address));$('offlineParam').focus();}));
      if(modified) actions.append(button('Скасувати',()=>{undoOffline(copy,address);renderEditor();}));
      if(state.status!=='removed') actions.append(button('Вилучити',()=>{removeOffline(copy,address);renderEditor();}));
    }
  }
  function renderEditor(){
    $('offlineSource').textContent=(sourceName?'Вихідний файл '+sourceName:'Нова карта MFC710')+' · робоча копія офлайн.';
    $('offlineVariant').value=copy.source.variant ?? '';
    $('offlineFirmware').value=copy.source.firmware ?? '';
    $('offlineVariant').disabled=$('offlineFirmware').disabled=Boolean(sourceName);
    catalogList();editorRows();
  }
  function setSource(map,name){
    copy=offlineCopy(map);sourceName=name;
    $('offlineFeedback').textContent='';
    $('offlineGroup').value=$('offlineQuery').value='';$('offlineChanged').checked=false;
    renderEditor();
  }
  function profileInput(){
    const field=$('offlineFirmware');
    if(!field.validity.valid){field.reportValidity();return false;}
    if(!sourceName){
      copy.source.firmware=field.value===''?null:field.valueAsNumber;
      copy.source.variant=Number($('offlineVariant').value) || null;
    }
    return true;
  }
  async function loadFile(id,onSuccess,errorId){
    const field=$(id),file=field.files[0],revision=++revisions[id];field.value='';
    if(!file) return;
    try{
      if(file.size>1024*1024) throw Error('Файл перевищує 1 МБ.');
      const map=parseParameterMap((await file.text()).replace(/^\uFEFF/,''));
      if(revision===revisions[id]) onSuccess(map,file.name);
    }catch(error){if(revision===revisions[id]) $(errorId).textContent='Файл не відкрито. '+error.message;}
  }
  function showComparison(){
    const a=files.A,b=files.B;
    const describe=file=>file?file.name+' (ПЗ '+(file.map.firmware ?? '—')+', '+(file.map.variant ?? '—')+' В)':'—';
    $('compareSources').textContent='A · '+describe(a)+' / B · '+describe(b);
    comparison=a && b?compareMaps(a.map,b.map,parameterCatalog,parameterText):[];
    const body=$('compareRows');body.replaceChildren();
    const status=$('compareStatus').value;
    filtered=comparison.filter(r=>matches(r.address,r.id,r.name,'compare') && (!status || (status==='changes'?r.status!=='equal':r.status===status)));
    for(const r of filtered){
      const row=body.insertRow();
      const cell=(state,value)=>state?.word===undefined?stateLabels[state?.status || 'absent']:value+' · WORD '+state.word+' · '+stateLabels[state.status];
      for(const v of [r.id,r.name,r.unit || '—',cell(r.a,r.valueA),cell(r.b,r.valueB),r.rawEqual===null?'—':r.rawEqual?'Так':'Ні',comparisonLabels[r.status]]) row.insertCell().textContent=v;
    }
    const eq=comparison.filter(r=>r.status==='equal').length,diff=comparison.filter(r=>r.status==='different').length;
    $('compareSummary').textContent=a && b?'Усього '+comparison.length+' · збіги '+eq+' · відмінності '+diff+
      ' · відсутні або непорівнювані '+(comparison.length-eq-diff)+' · у вибірці '+filtered.length:'Відкрий карти A та B.';
    $('compareCsv').disabled=$('compareSwap').disabled=!a || !b;
  }
  fillGroups('offlineGroup');fillGroups('compareGroup');
  for(const [k,v] of Object.entries(comparisonLabels)) $('compareStatus').add(new Option(v,k));
  $('offlineNew').onclick=()=>{++revisions.offlineFile;setSource(emptyOfflineMap(),'');};
  $('offlineFile').onchange=()=>loadFile('offlineFile',setSource,'offlineFeedback');
  $('offlineApply').onclick=()=>{
    try{
      if(!profileInput()) return;
      const field=$('offlineChoice').hidden?$('offlineValue'):$('offlineChoice');
      changeOffline(copy,parameterCatalog.get(Number($('offlineParam').value)),field.value);
      $('offlineFeedback').textContent='Значення збережено у робочій копії.';editorRows();editorRule();
    }catch(error){$('offlineFeedback').textContent=error.message;}
  };
  $('offlineParam').onchange=editorRule;
  $('offlineGroup').onchange=$('offlineQuery').oninput=()=>{catalogList();editorRows();};
  $('offlineChanged').onchange=editorRows;
  $('offlineFirmware').onchange=$('offlineVariant').onchange=profileInput;
  $('offlineReset').onclick=()=>{copy.states=new Map(copy.original);renderEditor();};
  for(const format of ['Json','Csv','Docx']) $('offline'+format).onclick=()=>{
    if(profileInput()) downloadParameterMap(format.toLowerCase(),exportOffline(copy));
  };
  for(const side of ['A','B']) $('compareFile'+side).onchange=()=>loadFile('compareFile'+side,(map,name)=>{
    files[side]={map,name};showComparison();
  },'compareSummary');
  $('compareSwap').onclick=()=>{++revisions.compareFileA;++revisions.compareFileB;[files.A,files.B]=[files.B,files.A];showComparison();};
  $('compareGroup').onchange=$('compareQuery').oninput=$('compareStatus').onchange=showComparison;
  $('compareCsv').onclick=()=>{
    const link=document.createElement('a'),url=URL.createObjectURL(new Blob(['\uFEFF',comparisonCsv(filtered)],{type:'text/csv;charset=utf-8'}));
    link.href=url;link.download='MFC710-comparison.csv';link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
  };
  renderEditor();showComparison();
})();

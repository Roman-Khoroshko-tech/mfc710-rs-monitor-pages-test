'use strict';
(function initMapComparison(){
  const files={A:null,B:null};
  const revisions={A:0,B:0};
  let comparison=[],filtered=[];

  function sourceText(side){
    const file=files[side];
    if (!file) return 'Карту '+side+' не завантажено.';
    const {name,map}=file;
    return name+' · ПЗ '+(map.firmware ?? 'невідоме')+' · '+(map.variant ? map.variant+' В' : 'виконання невідоме');
  }
  function showRows(){
    const group=$('compareGroup').value;
    const query=$('compareQuery').value.trim().toLocaleLowerCase('uk');
    const status=$('compareStatus').value;
    filtered=comparison.filter(row=>
      (!group || row.id.split('.')[0]===group) &&
      (row.id+' '+row.address+' '+row.name).toLocaleLowerCase('uk').includes(query) &&
      (!status || (status.startsWith('raw-') ? status==='raw-'+row.rawStatus : status===row.status)));
    const body=$('compareRows');
    body.replaceChildren();
    const cell=(state,value)=>state?.word===undefined ? stateLabels[state?.status || 'absent'] :
      value+' · WORD '+state.word+' · '+stateLabels[state.status];
    for(const item of filtered){
      const row=body.insertRow();
      if (item.rawStatus==='different') row.className='map-word-difference';
      for(const value of [item.id,item.name,item.unit || '—',cell(item.a,item.valueA),cell(item.b,item.valueB),
        rawComparisonLabels[item.rawStatus],comparisonLabels[item.status]]) row.insertCell().textContent=value;
    }
    if (!files.A || !files.B) {
      $('compareSummary').textContent='Відкрий карти A та B.';
      return;
    }
    const {rawEqual,rawDifferent,rawMissing,semanticEqual,semanticDifferent,semanticUnknown}=comparisonCounts(comparison);
    $('compareSummary').textContent='Сирі слова — збіги '+rawEqual+' · відмінності '+rawDifferent+' · бракує слова '+rawMissing+
      '. Семантика — збіги '+semanticEqual+' · відмінності '+semanticDifferent+' · без висновку '+semanticUnknown+
      '. У вибірці '+filtered.length+' із '+comparison.length+'.';
  }
  function refreshComparison(){
    const a=files.A?.map,b=files.B?.map;
    comparison=a && b ? compareMaps(a,b,parameterCatalog,parameterText) : [];
    $('compareSwap').disabled=$('compareCsv').disabled=!a || !b;
    $('compareCompatibility').textContent=a && b ?
      mapProfileLabels[compareMapProfiles(a,b)]+'. Фізичне перенесення потребує перевірки карти через «Порівняти з ПЧ».' : '';
    showRows();
  }
  async function loadFile(side){
    const field=$('compareFile'+side),file=field.files[0];
    if (!file) return;
    field.value='';
    const revision=++revisions[side],display=$('compareSource'+side);
    display.textContent='Завантаження '+file.name+'…';
    try{
      if (file.size>1024*1024) throw Error('Файл перевищує 1 МБ.');
      const map=parseParameterMap((await file.text()).replace(/^\uFEFF/,''));
      if (revision!==revisions[side]) return;
      files[side]={map,name:file.name};
      display.textContent=sourceText(side);
      refreshComparison();
    }catch(error){
      if (revision===revisions[side]) display.textContent=sourceText(side)+' Файл «'+file.name+'» не відкрито. '+error.message;
    }
  }
  $('compareGroup').add(new Option('Усі групи',''));
  parameterGroupTitles.forEach((title,group)=>{
    if (group) $('compareGroup').add(new Option(group+' · '+title,String(group)));
  });
  const filter=$('compareStatus');
  for(const [id,label] of Object.entries(rawComparisonLabels)) filter.add(new Option(label,'raw-'+id));
  for(const [id,label] of Object.entries(comparisonLabels)) filter.add(new Option(label,id));
  for(const side of ['A','B']){
    $('chooseCompare'+side).onclick=()=>$('compareFile'+side).click();
    $('compareFile'+side).onchange=()=>loadFile(side);
    $('compareSource'+side).textContent=sourceText(side);
  }
  $('compareSwap').onclick=()=>{
    ++revisions.A;
    ++revisions.B;
    [files.A,files.B]=[files.B,files.A];
    for(const side of ['A','B']) $('compareSource'+side).textContent=sourceText(side);
    refreshComparison();
  };
  $('compareGroup').onchange=$('compareQuery').oninput=filter.onchange=showRows;
  $('compareCsv').onclick=()=>{
    const link=document.createElement('a');
    const url=URL.createObjectURL(new Blob(['\uFEFF',comparisonCsv(filtered)],{type:'text/csv;charset=utf-8'}));
    link.href=url;
    link.download='MFC710-comparison.csv';
    link.click();
    setTimeout(()=>URL.revokeObjectURL(url),1000);
  };
  refreshComparison();
})();

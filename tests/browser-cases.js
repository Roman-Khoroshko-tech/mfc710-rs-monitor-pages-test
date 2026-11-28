(async () => {
  const results = [];
  async function test(name,body) {
    try { await body(); results.push({name}); }
    catch (error) { results.push({name,error:error.message}); }
  }
  function equal(actual,expected) {
    if (JSON.stringify(actual)!==JSON.stringify(expected)) throw new Error(JSON.stringify(actual)+' ≠ '+JSON.stringify(expected));
  }

  await test('D1 · PCH.188 та 2.11',()=>{
    for (const hz of [-550,-12.2,0,12.2,550]) {
      const word = Math.round(hz*10)&0xffff;
      equal(decode(catalog[188],word),hz);
      equal(parameterText(parameterCatalog.get(42011),word),numberText(hz)+' Гц');
    }
  });
  await test('D2 · невикористаний порт функції 0',()=>{
    const spec=parameterCatalog.get(46003);
    equal(encodeParameter(spec,'11',()=>0),undefined);
  });
  await test('D3 · ручний план спочатку конфігурує блок, потім вмикає ПЛК',()=>{
    const current=newSession('real');
    const word=address=>({1037:0,1040:1,1061:0,2000:0,2003:0,2006:0}[address]);
    for(const addr of [1037,1040,1061,2000,2003,2006]) latest.set(addr,{raw:word(addr),fresh:true,mono:performance.now()});
    $('arm').checked=true;
    parameterValues.set(45144,{word:0});
    parameterValues.set(46001,{word:0});
    parameterDrafts.set(45144,'1');
    parameterDrafts.set(46001,'1');
    writeAllParameters();
    try { equal([...$('parameterBatchReview').children].map(row=>row.textContent.split(' · ')[0]),['6.1','5.144']); }
    finally { if ($('parameterBatchDialog').open) $('parameterBatchDialog').close(); }
    equal(session===current,true);
  });

  function fakeDrive(initial=[],onRead) {
    const words=new Map([[1037,0],[1040,1],[1061,0],[1062,1],[1063,0],[2000,0],[2003,0],[2004,0],[2006,0],[40051,1263],...initial]);
    const writes=[];
    return {
      words,writes,
      async read(address,count) {
        onRead?.(address,count,words,writes);
        return Array.from({length:count},(_,i)=>words.get(address+i) ?? 0);
      },
      async writeVerified(address,word,beforeSend) {
        beforeSend();
        writes.push([address,word]);
        words.set(address,word);
        equal((await this.read(address,1))[0],word);
      }
    };
  }
  function armDrive(drive) {
    const current=newSession('real');
    for (const [address,word] of drive.words) {
      latest.set(address,{raw:word,value:word,fresh:true,mono:performance.now()});
      if (address>=40000) parameterValues.set(address,{word});
    }
    $('arm').checked=true;
    updateControls();
    return current;
  }
  function v1(parameters) {
    return parseParameterMap(JSON.stringify({
      format:'mfc710-parameter-map',version:1,model:'MFC710',firmware:1263,
      createdAt:'2026-01-01T00:00:00.000Z',variant:400,complete:false,parameters
    }));
  }
  async function compareDrive(current,drive,map) {
    parameterMap=map;
    $('parameterMapVariant').value='400';
    startParameterMapRead(true);
    while (parameterMapJob) await readParameterMapStep(current,drive);
    return parameterMapComparison;
  }
  await test('JSON v1 · невідомі, невикористані й літеральні слова зберігаються',()=>{
    const entries=[{address:41009,word:65535},{address:46001,word:8},{address:46003,word:65414},{address:46004,word:33}];
    const map=v1(entries);
    equal(parseParameterMap(JSON.stringify(map)).parameters,entries);
    const words=parameterWordIndex(map);
    equal(map.parameters.map(({address,word})=>mapRestoreInput(address,word,id=>words.get(id))),[undefined,'8',undefined,undefined]);
    equal(mapAddressAllowed(44002),false);
    equal(parameterCatalog.get(40051).format,undefined);
    equal(parameterText(parameterCatalog.get(40051),1263),'12.63');
  });
  await test('Читання 0.51 через FC03 і експорт звіту Word',async()=>{
    const drive=fakeDrive();
    const current=armDrive(drive);
    parameterValues.delete(40051);
    parameterReadQueue=[{first:40051,count:1}];
    await readParameterStep(current,drive);
    equal(parameterValues.get(40051).word,1263);
    equal(encodeParameter(parameterCatalog.get(40051),'12.63'),undefined);
    const report=parameterMapDocx(v1([{address:42011,word:65414}]));
    equal([...new Uint8Array(await report.slice(0,4).arrayBuffer())],[80,75,3,4]);
    equal(drive.writes,[]);
  });
  await test('JSON v1 · план вимикає ПЛК перед функцією і портом, підтвердження виконує цей самий план',async()=>{
    const drive=fakeDrive([[45144,1],[46001,0],[46003,0]]);
    const current=armDrive(drive);
    const map=v1([{address:45144,word:0},{address:46001,word:1},{address:46003,word:12}]);
    const comparison=await compareDrive(current,drive,map);
    equal(comparison.reasons,[]);
    equal(comparison.changes.map(e=>e.address),[45144,46001,46003]);
    reviewParameterMapRestore();
    equal($('parameterBatchDialog').open,true);
    equal($('parameterBatchReview').lastChild.textContent.includes('PCH.012'),true);
    equal(drive.writes,[]);
    $('confirmParameterBatch').click();
    await handleCommand(current,drive);
    equal(drive.writes,[[45144,0],[46001,1],[46003,12]]);
    equal([...$('parameterOutcome').children].every(row=>row.textContent.includes('Підтверджено')),true);
  });
  await test('Відновлення · повторна перевірка незміненої константи перед увімкненням',async()=>{
    const drive=fakeDrive([[45144,0],[46001,8],[46003,65414]]);
    const current=armDrive(drive);
    await compareDrive(current,drive,v1([{address:45144,word:1},{address:46001,word:8},{address:46003,word:65414}]));
    reviewParameterMapRestore();
    $('confirmParameterBatch').click();
    drive.words.set(46003,122);
    await handleCommand(current,drive);
    equal(drive.writes,[]);
    equal($('parameterOutcome').firstChild.textContent.includes('Відхилено'),true);
  });
  await test('Сумісність карти та одиночного запису · активний ПЛК, пропущений/невідомий контекст',async()=>{
    const drive=fakeDrive([[45144,1],[46001,0],[46002,0]]);
    const current=armDrive(drive);
    queueParameterWrite(parameterCatalog.get(46002),{value:'11'});
    equal(queuedCommand,null);
    const map=v1([{address:46001,word:0},{address:46002,word:11}]);
    const comparison=await compareDrive(current,drive,map);
    equal(comparison.reasons.some(reason=>reason.includes('5.144')),true);
    const partial=await compareDrive(current,drive,v1([{address:46003,word:512}]));
    equal(partial.changes.length,0);
    const unknown=await compareDrive(current,drive,v1([{address:46001,word:50},{address:46002,word:12}]));
    equal(unknown.changes.length,0);
    equal(drive.writes,[]);
  });
  await test('Заборонений порт · одиночний запис, пакет і карта не передають FC06',async()=>{
    for (const fn of [0,8,50]) {
      const drive=fakeDrive([[45144,0],[46001,fn],[46003,0]]);
      const current=armDrive(drive);
      const spec=parameterCatalog.get(46003);
      queueParameterWrite(spec,{value:'11'});
      equal(queuedCommand,null);
      parameterDrafts.set(46003,'11');
      writeAllParameters();
      equal($('parameterBatchDialog').open,false);
      const comparison=await compareDrive(current,drive,v1([{address:46001,word:fn},{address:46003,word:11}]));
      equal(comparison.changes,[]);
      reviewParameterMapRestore();
      equal($('parameterBatchDialog').open,false);
      equal(queuedCommand,null);
      equal(drive.writes,[]);
    }
  });
  for (const [description,address,value] of [
    ['дозвіл RS',1040,0],['активний пуск',1037,1],['команда пуску RS',2000,32768],['робота',1061,1],['примусові DI',2003,32768]
  ]) {
    await test('Між підтвердженням і виконанням змінився стан · '+description,async()=>{
      const drive=fakeDrive([[41030,12]]);
      const current=armDrive(drive);
      parameterDrafts.set(41030,'1.4');
      writeAllParameters();
      $('confirmParameterBatch').click();
      drive.words.set(address,value);
      await handleCommand(current,drive);
      equal(drive.writes,[]);
      equal($('parameterOutcome').firstChild.textContent.includes('Відхилено'),true);
    });
  }
  await test('Зміна функції іншим джерелом після попередньої перевірки',async()=>{
    let reads=0;
    const drive=fakeDrive([[45144,0],[46001,1],[46003,0]],(address,count,words)=>{
      if (address===46001 && ++reads===2) words.set(46001,0);
    });
    const current=armDrive(drive);
    parameterDrafts.set(46003,'11');
    writeAllParameters();
    $('confirmParameterBatch').click();
    await handleCommand(current,drive);
    equal(drive.writes,[]);
    equal($('parameterOutcome').firstChild.textContent.includes('Відхилено'),true);
  });
  await test('Одиночний запис · передача лише підтвердженого слова та скасування до передачі',async()=>{
    const drive=fakeDrive([[45144,0],[46001,0],[46002,3]]);
    const current=armDrive(drive);
    const confirm=window.confirm;
    try {
      window.confirm=()=>false;
      queueParameterWrite(parameterCatalog.get(46002),{value:'11'});
      equal(queuedCommand,null);
      window.confirm=()=>true;
      queueParameterWrite(parameterCatalog.get(46002),{value:'11'});
      equal(drive.writes,[]);
      await handleCommand(current,drive);
      equal(drive.writes,[[46002,11]]);
    } finally {window.confirm=confirm;}
  });
  await test('USB втрачено після передачі · непідтверджене слово і решта пакета',async()=>{
    const drive=fakeDrive([[45144,0],[46001,0],[46002,0]]);
    const current=armDrive(drive);
    parameterDrafts.set(46001,'1');
    parameterDrafts.set(46002,'10');
    parameterDrafts.set(45144,'1');
    writeAllParameters();
    $('confirmParameterBatch').click();
    drive.writeVerified=async (address,word,onSend)=>{
      onSend();
      drive.writes.push([address,word]);
      await stopSession('Тестове відключення');
      throw new RtuError('closed','Порт закрито до зворотного читання');
    };
    await handleCommand(current,drive);
    equal(drive.writes,[[46001,1]]);
    equal([...$('parameterOutcome').children].map(row=>row.textContent.split(' · ').at(-1)),['Результат невідомий','Не виконано','Не виконано']);
  });
  await test('Частковий FC03, повністю порожній ряд після двох тайм-аутів',async()=>{
    const wait=waitForPoll;
    try {
      waitForPoll=async()=>{await stopSession();};
      async function once(mode) {
        const current=newSession('real');
        source={close:async()=>{},read:async(first,count)=>{
          if (mode==='partial' && first===40004) throw Object.assign(new RtuError('exception','02'),{exceptionCode:2});
          if (mode==='timeout' && first!==2006) throw new RtuError('timeout','Тайм-аут');
          return Array(count).fill(0);
        }};
        await run(current);
        return [...history[0].values.keys()].sort();
      }
      equal(await once('partial'),[40007,40008]);
      equal(await once('timeout'),[]);
    } finally { waitForPoll=wait; source=null; }
  });
  await test('Каталог 668 параметрів і контроль інших знакових форматів',()=>{
    equal(range(0,6).map(group=>selectedParameterGroup(group).length),[61,84,81,71,74,105,192]);
    equal(catalog.length,512);
    equal([...parameterCatalog.values()].filter(spec=>spec.format).length,252);
    for (const n of [137,150,154,155,157,164,165,166,168,174,186]) equal(decode(catalog[n],65414),-12.2);
    for (const n of [134,149,151,167,189]) {
      equal(decode(catalog[n],122),12.2);
      equal(decode(catalog[n],65414),6541.4);
    }
    equal(decode(catalog[384],65535),65535);
    for (const spec of parameterCatalog.values()) {
      const f=spec.format;
      if (!f) continue;
      const roundTrip=raw=>{
        const word=encodeParameter(spec,String(raw/f.divisor),()=>1);
        equal(word,raw&65535);
        equal(encodeParameter(spec,restoreInput(spec,word,()=>1),()=>1),word);
      };
      if (f.options) Object.keys(f.options).map(Number).forEach(roundTrip);
      else for (let raw=Math.ceil(f.min*f.divisor);raw<=Math.floor(f.max*f.divisor);raw++) roundTrip(raw);
    }
  });
  await test('Демо · початок, 36-секундний сценарій, пауза і межа історії',async()=>{
    await stopSession();
    $('demo').click();
    equal(session?.mode,'demo');
    equal(history.length,1);
    const signals=[...selected.values()];
    equal(demoWords(0,signals).get(40004),0);
    for (const t of [17,19.9,53,55.9]) equal(demoWords(t,signals).size,0);
    equal(demoWords(20,signals).has(40004),true);
    $('pause').click();
    const frozen=frozenAt, t0=Date.now();
    for (let i=0;i<12005;i++) record(t0+i*100,demoWords(i/10,signals),signals);
    equal(frozenAt,frozen);
    equal(history.length,12000);
    equal(history[0].time,t0+500);
    await stopSession();
  });
  await test('Тренд · картка PCH.188, нуль, розрив Canvas та файловий CSV',async()=>{
    newSession('real');
    addSignal(catalog[188]); renderSignals();
    const signal=selected.get(1188), t0=Date.UTC(2026,0,1);
    for(const [i,word] of [65414,0,undefined,122].entries()) {
      record(t0+i*100,word===undefined ? new Map() : new Map([[1188,word]]),[signal]);
      if(i===0) equal(signal.output.textContent,numberText(-12.2)+' Гц');
    }
    const canvas=sharedPlot.canvas, ctx=canvas.getContext('2d'), actions=[];
    const move=ctx.moveTo, line=ctx.lineTo, color='#123456';
    ctx.moveTo=function(...args){ if(this.strokeStyle===color) actions.push('M'); return move.apply(this,args); };
    ctx.lineTo=function(...args){ if(this.strokeStyle===color) actions.push('L'); return line.apply(this,args); };
    try { paintPlot({...sharedPlot,signals:[{...signal,color}]},t0,t0+1000,history); }
    finally { ctx.moveTo=move; ctx.lineTo=line; }
    equal(actions,['M','L','M']);
    let blob;
    const create=URL.createObjectURL,click=HTMLAnchorElement.prototype.click;
    URL.createObjectURL=b=>{blob=b;return create.call(URL,b);};
    HTMLAnchorElement.prototype.click=function(){};
    try { $('csv').click(); } finally { URL.createObjectURL=create; HTMLAnchorElement.prototype.click=click; }
    const csv=await blob.text();
    const data=parseTrendCsv(csv);
    equal(data.points.map(p=>p.values.get(1188)),[-12.2,0,undefined,12.2]);
    equal(data.signals.find(s=>s.address===1188).csvUnit,'Гц');
    const dt=new DataTransfer();dt.items.add(new File([csv],'history.csv',{type:'text/csv'}));
    $('trendFileInput').files=dt.files; $('trendFileInput').dispatchEvent(new Event('change'));
    while ($('openTrendFile').disabled) await delay(5);
    equal($('trendFileDialog').open,true);
    equal(trendFile.points.length,4);
    $('trendFileDialog').close();
    const previousCsv='"Час (UTC)","Джерело","Вихідна частота [0.4, 40004, Гц]"\r\n"2026-01-01T00:00:00.000Z","RS-485",0\r\n';
    equal(parseTrendCsv(previousCsv).points[0].values.get(40004),0);
  });

  await test('D7 · застарілий дозвіл RS не приймається',()=>{
    newSession('real');
    latest.set(1040,{raw:1,fresh:true,mono:performance.now()-30000,time:Date.now()-30000,period:500});
    equal(currentWord(1040),undefined);
  });
  await test('D4/D8/D9 · час блоків, відновлення сусіда та зв’язок журналу з історією',async()=>{
    const wait=waitForPoll;
    const current=newSession('real');
    let cycles=0;
    source={close:async()=>{},read:async(first,count)=>{
      if(first<=40004 && first+count>40004) throw Object.assign(new RtuError('exception','02'),{exceptionCode:2});
      return Array(count).fill(0);
    }};
    try {
      waitForPoll=async()=>{if(++cycles===8) await stopSession();};
      await run(current);
      const file=diagnosticExport();
      const last=file.cycles.filter(row=>row.blocks?.length).at(-1);
      equal(last.samples.find(s=>s.address===40004).quality,'unavailable');
      equal(last.samples.find(s=>s.address===40005).value,0);
      const block=last.blocks.find(b=>b.first===40005);
      equal(file.events.some(e=>e.tx===block.tx && e.result==='ok'),true);
      equal(block.end>=block.start,true);
      equal(file.counters.partial>0,true);
      const parsed=diagnosticTrend(JSON.stringify(file));
      const index=last.csvRow-2;
      equal(parsed.points[index].values.get(40005),0);
      equal(parsed.points[index].values.has(40004),false);
      equal(sampleTime(parsed.points[index],sampleBlock(parsed.points[index],40005)),
        sampleTime(history[index],sampleBlock(history[index],40005)));
      const create=URL.createObjectURL,click=HTMLAnchorElement.prototype.click;
      let blob;
      URL.createObjectURL=value=>{blob=value;return create.call(URL,value);};
      HTMLAnchorElement.prototype.click=()=>{};
      try {$('diagnosticSave').click();} finally {URL.createObjectURL=create;HTMLAnchorElement.prototype.click=click;}
      const downloaded=JSON.parse(await blob.text());
      equal(downloaded.session,file.session);
      equal(downloaded.events.some(e=>e.tx===block.tx && e.cycle===last.cycle),true);
      equal(downloaded.cycles[index].samples.find(s=>s.address===40004).reason,'unavailable');
    } finally {waitForPoll=wait;source=null;}
  });
  await test('D5 · Canvas розриває лінію після тривалої часової паузи',()=>{
    const signal=selected.get(40004),t0=Date.UTC(2026,0,1);
    const ctx=sharedPlot.canvas.getContext('2d'),actions=[],color='#123456';
    const move=ctx.moveTo,line=ctx.lineTo;
    ctx.moveTo=function(...args){if(this.strokeStyle===color)actions.push('M');return move.apply(this,args);};
    ctx.lineTo=function(...args){if(this.strokeStyle===color)actions.push('L');return line.apply(this,args);};
    const points=[0,100,200,5000].map(ms=>({time:t0+ms,period:100,values:new Map([[40004,0]])}));
    try {paintPlot({...sharedPlot,signals:[{...signal,color}]},t0,t0+6000,points);}
    finally {ctx.moveTo=move;ctx.lineTo=line;}
    equal(actions,['M','L','L','M']);
  });
  await test('Canvas · штатний повільний канал переживає незапланований цикл, помилка розриває криву',()=>{
    const a=41020,color='#123456',t0=Date.UTC(2026,0,1);
    const signal={...selected.get(40004),address:a,color};
    const points=[0,500,3000,3500,6000].map((ms,i)=>({time:t0+ms,end:ms,period:500,
      blocks:[{first:a,count:1,result:['ok','not-scheduled','ok','timeout','ok'][i]}],
      values:i%2===0 ? new Map([[a,i===0?-1:0]]) : new Map()}));
    const ctx=sharedPlot.canvas.getContext('2d'),actions=[],move=ctx.moveTo,line=ctx.lineTo;
    ctx.moveTo=function(...args){if(this.strokeStyle===color)actions.push('M');return move.apply(this,args);};
    ctx.lineTo=function(...args){if(this.strokeStyle===color)actions.push('L');return line.apply(this,args);};
    try {paintPlot({...sharedPlot,signals:[signal]},t0,t0+7000,points);}
    finally {ctx.moveTo=move;ctx.lineTo=line;}
    equal(actions,['M','L','M']);
  });
  await test('Нуль до втрати зв’язку старіє на картці, новий сеанс очищає кеш 02',async()=>{
    const drive=fakeDrive([[41030,12]]);
    const current=armDrive(drive);
    current.diagnostics.isolation.fail(11,1);
    const a=40004;
    latest.set(a,{value:0,raw:0,time:Date.now(),mono:performance.now()-10000,fresh:true,period:500});
    latest.get(1040).mono=performance.now()-10000;
    ageReadings();
    equal(selected.get(a).output.dataset.stale,'true');
    equal(currentWord(1040),undefined);
    queueParameterWrite(parameterCatalog.get(41030),{value:'1.4'});
    equal(queuedCommand,null);
    equal(drive.writes,[]);
    equal(history.length,0);
    await stopSession('USB');
    equal(current.diagnostics.counters.disconnect,1);
    equal(newSession('real').diagnostics.isolation.unavailable.size,0);
    await stopSession();
  });
  await test('Затримка перед самим FC06 вичерпує давність перевірок стану',async()=>{
    const drive=fakeDrive([[41030,12]]);
    const current=armDrive(drive),log=current.diagnostics;
    let now=log.now();
    log.now=()=>now;
    const verified=drive.writeVerified.bind(drive);
    drive.writeVerified=async(...args)=>{now+=6000;return verified(...args);};
    parameterDrafts.set(41030,'1.4');
    writeAllParameters();
    $('confirmParameterBatch').click();
    await handleCommand(current,drive);
    equal(drive.writes,[]);
    equal($('parameterOutcome').firstChild.textContent.includes('Відхилено'),true);
  });
  const output=document.createElement('pre');
  output.id='test-result';
  output.textContent=encodeURIComponent(JSON.stringify(results));
  document.body.append(output);
})();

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
  await test('Група 1 · підтверджені параметри двигуна записуються через редактор і зворотне читання',async()=>{
    const drive=fakeDrive([[41002,1450],[41004,400],[41005,500],[41006,80]]);
    const current=armDrive(drive);
    const section=parameterGroupNodes.get(1);
    try {
      renderParameters(section);
      const row=parameterRowNodes.get(41005);
      equal(Boolean(row.input && !row.button.disabled),true);
      row.input.value='49,5';
      row.button.click();
      $('confirmParameterBatch').click();
      await handleCommand(current,drive);
      equal(drive.writes,[[41005,495]]);
      equal(parameterRowNodes.get(41005).value.textContent,numberText(49.5)+' Гц');
      equal([41002,41004,41006].map(a=>Boolean(parameterCatalog.get(a).format)),[true,true,true]);
    } finally {await stopSession();}
  });
  await test('Група 1 · звірений масштаб дозволяє запис лише в поточний двигун',async()=>{
    const drive=fakeDrive([[40060,0],[41001,27],[41003,78]]);
    const current=armDrive(drive);
    const section=parameterGroupNodes.get(1);
    const panel=$('driveParameters');
    try {
      panel.open=section.details.open=true;
      renderParameters(section);
      const button=parameterRowNodes.get(41001).formatButton;
      const caption=document.createRange();
      caption.selectNodeContents(button);
      const textBounds=caption.getBoundingClientRect(),buttonBounds=button.getBoundingClientRect();
      equal(textBounds.width>0 && textBounds.left>=buttonBounds.left && textBounds.right<=buttonBounds.right &&
        textBounds.top>=buttonBounds.top && textBounds.bottom<=buttonBounds.bottom,true);
      button.click();
      const dialog=$('motorFormatDialog');
      equal(dialog.open,true);
      const dialogBounds=dialog.getBoundingClientRect();
      const form=$('motorFormatForm');
      equal(dialogBounds.left>=0 && dialogBounds.right<=innerWidth && form.scrollWidth<=form.clientWidth,true);
      const [shown,rated]=[...form.querySelectorAll('label')].map(label=>label.getBoundingClientRect());
      equal(shown.bottom<rated.top,true);
      $('motorFormatShown').value='2,7';
      $('motorFormatRated').value='3';
      $('confirmMotorFormat').click();
      const row=parameterRowNodes.get(41001);
      row.input.value='3,2';
      row.button.click();
      $('confirmParameterBatch').click();
      await handleCommand(current,drive);
      equal(drive.writes,[[41001,32]]);
      row.input.value='7';
      row.button.click();
      equal(queuedCommand,null);
      row.input.value='3,3';
      row.button.click();
      $('confirmParameterBatch').click();
      drive.words.set(40060,1);
      await handleCommand(current,drive);
      equal(drive.writes,[[41001,32]]);
      equal(mapRestoreInput(41001,33,()=>0),undefined);
      await stopSession();
      armDrive(drive);
      renderParameters(section);
      equal(parameterRowNodes.get(41001).input,undefined);
    } finally {
      section.details.open=panel.open=false;
      await stopSession();
    }
  });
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
    queueParameterWrite(parameterCatalog.get(46002),{value:'11'});
    $('parameterBatchDialog').querySelector('button[value=cancel]').click();
    equal(queuedCommand,null);
    queueParameterWrite(parameterCatalog.get(46002),{value:'11'});
    equal(drive.writes,[]);
    $('confirmParameterBatch').click();
    await handleCommand(current,drive);
    equal(drive.writes,[[46002,11]]);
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
  await test('9600 · службовий тайм-аут AO не забирає весь тренд',async()=>{
    const current=newSession('real');
    let unresolved;
    const drive=fakeDrive([[40005,5]],(first,count)=>{
      if(first===40043){unresolved=count;throw new RtuError('timeout','AO');}
      if(count===unresolved){unresolved=undefined;throw new RtuError('ambiguous','FC03');}
    });
    try {
      await pollOnce(current,drive);
      const [row]=diagnosticExport().cycles;
      equal(row.blocks.find(b=>b.first===40043).result,'timeout');
      equal(row.samples.map(s=>s.csvValue),[0,0,0,.5]);
      await pollOnce(current,drive);
      equal(history[1].blocks.some(b=>b.first===40043 && b.tx!==undefined),false);
      equal(history[1].values.size>0,true);
      const fast=pollPlan([{address:40043}]);
      equal(fast.some(b=>40043>=b.first && 40043<b.first+b.count),true);
      equal(drive.writes,[]);
    } finally {await stopSession();}
  });
  await test('Фоновий FC03 використовує локальний Worker і закриває його разом із портом',async()=>{
    const NativeWorker=window.Worker;
    const hidden=Object.getOwnPropertyDescriptor(document,'hidden');
    let opened=0,closed=0,rx;
    const port={
      readable:new ReadableStream({start(controller){rx=controller;}}),
      writable:new WritableStream({write(frame){
        const bytes=[12,3,2,0,frame[3]],sum=crc16(bytes);
        rx.enqueue(Uint8Array.from([...bytes,sum&255,sum>>8]));
      }}),
      close:async()=>{}
    };
    window.Worker=class extends NativeWorker {
      constructor(...args){super(...args);opened++;}
      terminate(){closed++;super.terminate();}
    };
    Object.defineProperty(document,'hidden',{configurable:true,value:true});
    const rtu=new SerialRtu(port,12,9600,()=>{});
    try {
      equal(await rtu.read(1,1),[1]);
      equal(await rtu.read(2,1),[2]);
      equal(opened,1);
      let cancelledFired=false;
      const cancel=rtu.scheduleTimer(()=>{cancelledFired=true;},1);
      cancel();
      await new Promise(resolve=>rtu.scheduleTimer(resolve,10));
      equal(cancelledFired,false);
    } finally {
      await rtu.close();
      window.Worker=NativeWorker;
      if(hidden) Object.defineProperty(document,'hidden',hidden);else delete document.hidden;
    }
    equal(closed,1);
  });
  await test('Сусідній вибраний PCH не змінює блок читання дозволу керування',()=>{
    const plan=pollPlan([{address:1041}]);
    equal(plan.find(b=>b.first===1037),{first:1037,count:4});
    equal(plan.some(b=>b.first===1041 && b.count===1),true);
  });
  await test('Відкритий порт без відповіді показує результат початкового FC03',async()=>{
    const current=newSession('real');
    const calls=[];
    try {
      await pollOnce(current,{read:async(first,count)=>{
        calls.push([first,count]);throw new RtuError('timeout','Тайм-аут відповіді');
      }});
      equal(calls,[[2006,1]]);
      equal(session===current,true);
      equal(diagnosticExport().serial.minSilenceMs,8);
      const first=diagnosticExport().events.find(e=>e.type==='connection-stage' && e.stage==='probe');
      equal([first?.result,first?.first,first?.count],['timeout',2006,1]);
      equal(diagnosticExport().connection.initialProbe.result,'timeout');
      for (const part of ['FC03','2006','12','9600','timeout']) equal($('detail').textContent.includes(part),true);
    } finally {await stopSession();}
  });
  await test('Web Serial · JSON після відмови вибору порту, open() або створення потоків',async()=>{
    await stopSession();
    const original=Object.getOwnPropertyDescriptor(navigator,'serial');
    try {
      for(const [stage,name] of [['requestPort','NotFoundError'],['open','NetworkError'],['streams','TypeError']]){
        const failure=new DOMException('Макет відмови',name);
        let closed=0;
        const port={open:async()=>{if(stage==='open') throw failure;},get readable(){throw failure;},
          getInfo:()=>({usbVendorId:1027,usbProductId:24577}),close:async()=>{closed++;}};
        Object.defineProperty(navigator,'serial',{configurable:true,value:{
          requestPort:async()=>{if(stage==='requestPort') throw failure;return port;}
        }});
        await connect();
        const json=diagnosticExport(),last=json?.events.filter(e=>e.type==='connection-stage').at(-1);
        equal([last?.stage,last?.errorName,last?.errorMessage],[stage,name,'Макет відмови']);
        equal($('diagnosticSave').disabled,false);
        equal(json.cycles,[]);
        equal(session,null);
        equal(closed,Number(stage==='streams'));
      }
    } finally {
      if(original) Object.defineProperty(navigator,'serial',original);else delete navigator.serial;
    }
  });
  await test('Дозвіл оператора переживає старіння, команди чекають свіжих даних',async()=>{
    const drive=fakeDrive([[2004,0x3001],[1040,65535]]);
    const current=armDrive(drive);
    try {
      latest.get(1040).mono-=5000;
      ageReadings();
      equal($('arm').checked,true);
      equal($('startDrive').disabled,true);
      equal(canWriteParameters(),false);
      requestCommand('frequency',0.5);
      equal(queuedCommand,null);
      await pollOnce(current,drive);
      equal($('arm').checked,true);
      equal($('startDrive').disabled,false);
      drive.words.set(1040,0);
      await pollOnce(current,drive);
      equal($('arm').checked,false);
      drive.words.set(1040,65535);
      await pollOnce(current,drive);
      equal($('arm').checked,false);
      equal(drive.writes,[]);
      $('arm').checked=true;
    } finally {await stopSession();}
    equal($('arm').checked,false);
  });
  await test('Натискання під час прострочення між оновленнями екрана не ставить команду в чергу',async()=>{
    const drive=fakeDrive([[2004,0x3001],[41020,0],[1189,500]]);
    armDrive(drive);
    try {
      equal($('setFrequency').disabled,false);
      latest.get(1040).mono-=5000;
      requestCommand('frequency',0.5);
      equal(queuedCommand,null);
      equal($('setFrequency').disabled,true);
      equal(drive.writes,[]);
    } finally {await stopSession();}
  });
  await test('Локальне завдання зберігає фокус, текст і шкалу під час пропуску',async()=>{
    const drive=fakeDrive([[2004,0x3001],[41020,2],[2001,65414]]);
    armDrive(drive);
    const field=$('frequency');
    try {
      field.value='250';field.focus();
      equal($('rsReference').textContent,'Завдання RS (2001): '+numberText(-122)+' об/хв');
      for(const reading of latest.values()) reading.mono-=30000;
      ageReadings();
      equal([document.activeElement.id,field.value,field.step,$('driveUnit').textContent],['frequency','250','1','об/хв']);
      equal($('setFrequency').disabled,true);
      equal($('rsReference').textContent,'Завдання RS (2001): —');
      equal(drive.writes,[]);
    } finally {await stopSession();}
  });
  await test('Повторне відкриття панелі примусового керування зберігає локальний вибір',async()=>{
    const drive=fakeDrive([[2000,0x1000],[1073,1]]);
    armDrive(drive);
    const panel=$('forcePanel'),button=$('forceSpeed'),input=forcedInputNodes[0];
    try {
      panel.open=true;
      panel.dispatchEvent(new Event('toggle'));
      button.click();input.click();
      panel.open=false;panel.dispatchEvent(new Event('toggle'));
      panel.open=true;panel.dispatchEvent(new Event('toggle'));
      equal([button.checked,input.checked],[true,true]);
      equal(drive.writes,[]);
    } finally {
      panel.open=false;
      await stopSession();
    }
  });
  await test('Панель зберігає положення графіка й стану ПЧ під час пропуску',async()=>{
    const drive=fakeDrive([[2004,0x3001]]);
    const current=armDrive(drive);
    const positions=()=>['chartTitle','charts','stateTitle','faultRow','driveParameters'].map(id=>Math.round($(id).getBoundingClientRect().top));
    try {
      await pollOnce(current,drive);
      const before=positions();
      for(const reading of latest.values()) reading.mono-=30000;
      ageReadings();
      equal(positions(),before);
      await pollOnce(current,drive);
      equal(positions(),before);
    } finally {await stopSession();}
  });
  await test('RS · блокування і попередження стабільні під час короткої затримки опитування',async()=>{
    const current=newSession('real');
    const original=performance.now.bind(performance), start=original();
    const wall=Date.now();
    let now=start;
    performance.now=()=>now;
    current.diagnostics.utc=()=>wall+now-start;
    const signals=[...selected.values()];
    const block=statusNodes[flags.findIndex(flag=>flag.address===1073)];
    const publish=words=>{
      const cycle=current.diagnostics.begin(500);
      cycle.blocks=[...words].map(([first,word])=>({first,count:1,end:now,result:'ok',words:[word]}));
      record(Date.now(),words,signals,[],cycle);
    };
    try {
      const initial=new Map([[1062,1],[1065,0],[1073,0],[1207,0]]);
      publish(initial);
      now+=1100;
      ageReadings();
      equal([block.dataset.on,$('warningDescription').textContent],['false','Немає активної події']);
      equal(currentWord(1073),undefined);
      equal(statusNodes[flags.findIndex(flag=>flag.address===1062)].dataset.on,'unknown');
      now+=450;
      ageReadings();
      equal([block.dataset.on,$('warningDescription').textContent],['unknown','Немає даних']);
      publish(new Map([[1065,1],[1073,65535],[1207,23]]));
      equal(block.dataset.on,'true');
      equal($('warningDescription').textContent.startsWith('Код 23'),true);
      now+=1600;
      ageReadings();
      equal(currentWord(1207),undefined);
      equal(block.dataset.on,'true');
      equal($('warningDescription').textContent.startsWith('Код 23'),true);
      publish(initial);
      equal([block.dataset.on,$('warningDescription').textContent],['false','Немає активної події']);
    } finally {
      await stopSession();
      performance.now=original;
    }
    equal([block.dataset.on,$('warningDescription').textContent],['unknown','Немає даних']);
  });
  await test('UX-002 · геометрія під час аварії, пропуску, довгих повідомлень та зростання історії',async()=>{
    await stopSession();
    const current=newSession('demo'),signals=[...selected.values()],now=Date.now();
    const advanced=document.querySelector('.advanced-controls');
    const panels=[advanced,$('driveParameters'),$('forcePanel'),$('mapComparison')];
    panels.forEach(panel=>{panel.open=true;});
    const geometry=()=>{
      const controls=['disconnect','status','last','detail','diagnosticsPanel','chartTitle','pollActual',
        'manualPoll','liveTrendPosition','charts','frequency','setFrequency','startDrive','stopDrive','rsReference',
        'commandResult','stateTitle','faultRow','faultDescription','resetFault','warningRow','warningDescription','switchChannel',
        'inputsTitle','analogInputs','analogOutputs','retention','forcePanel','forceState','driveParameters','parameterScanStatus',
        'parameterProgress','parameterGroups','mapComparison','chooseCompareB','compareSummary'];
      const nodes=[...controls.map($),...document.querySelectorAll('.signal-reading'),document.querySelector('#charts canvas')];
      return Object.fromEntries(nodes.map((node,i)=>[node?.id || i,node ?
        [...['x','y','width','height'].map(key=>Math.round(node.getBoundingClientRect()[key]*10)/10)] : null]));
    };
    try {
      $('window').value='5';
      record(now,demoWords(0,signals),signals);
      paintPlots();
      const field=$('frequency');field.focus({preventScroll:true});field.value='23.7';
      const base=geometry();
      equal(document.body.scrollWidth<=document.documentElement.clientWidth,true);
      const connection=document.querySelector('.connection').getBoundingClientRect();
      equal(connection.width,document.querySelector('.rs-guide').getBoundingClientRect().width);
      const stacked=matchMedia('(max-width: 570px)').matches;
      equal(base.status[3]<=21 && base.detail[3]<=(stacked ? 38 : 19),true);
      equal(stacked ? base.last[0]===base.status[0] : base.last[0]>base.status[0]+base.status[2],true);
      for (const id of ['setFrequency','startDrive','stopDrive','resetFault','switchChannel']) {
        equal([id,Math.min(36,base[id][3])],[id,base[id][3]]);
      }
      for (const id of ['faultRow','warningRow']) equal([id,Math.min(46,base[id][3])],[id,base[id][3]]);
      equal(base.faultDescription[0],base.warningDescription[0]);
      for (const [row,description] of [['faultRow','faultDescription'],['warningRow','warningDescription']]) {
        const text=document.createRange();
        text.selectNodeContents($(description));
        const bounds=text.getBoundingClientRect();
        const textCenter=bounds.top+bounds.height/2;
        const rowCenter=base[row][1]+base[row][3]/2;
        equal([row,Math.abs(textCenter-rowCenter)<2],[row,true]);
      }
      const stopBottom=base.stopDrive[1]+base.stopDrive[3];
      const referenceGap=base.rsReference[1]-stopBottom,stateGap=base.stateTitle[1]-stopBottom;
      equal(['rsReference',Math.min(12,referenceGap)],['rsReference',referenceGap]);
      equal(['stateTitle',Math.min(130,stateGap)],['stateTitle',stateGap]);
      const words=demoWords(2,signals);
      for(const [address,word] of [[1063,1],[1065,1],[1206,5],[1207,23],[2004,0xfdff],[1134,65535],[40004,-10000]]) words.set(address,word);
      record(now+6000,words,signals);
      status('Перевірка підключення до послідовного порту','','Подробиці '.repeat(40));
      equal($('detail').scrollHeight>$('detail').clientHeight,true);
      commandFeedback('Непідтверджений результат. '.repeat(25),'bad');
      equal(['commandResult scroll',$('commandResult').scrollHeight>$('commandResult').clientHeight],['commandResult scroll',true]);
      parameterFeedback('Результат '.repeat(30),'bad');
      groupScanFeedback('Результат перевірки '.repeat(30),'bad');
      parameterMapFeedback('Результат зчитування '.repeat(30),'bad');
      paintPlots();
      const changed=geometry();
      for (const id of Object.keys(base)) equal([id,changed[id]],[id,base[id]]);
      record(now+7000,new Map(),signals);
      equal([document.activeElement.id,field.value],['frequency','23.7']);
      equal($('setFrequency').disabled,true);
      await stopSession();
      equal(geometry().disconnect.slice(0,3),base.disconnect.slice(0,3));
    } finally {
      panels.forEach(panel=>{panel.open=false;});
      $('window').value='60';
      if (current===session) await stopSession();
    }
  });
  await test('UX-002 · завершення сканування групи зберігає фокус, каретку й чернетку',async()=>{
    const drive=fakeDrive([[42011,10]]);
    armDrive(drive);
    const section=parameterGroupNodes.get(2),panel=$('driveParameters');
    const previousPage=section.page;
    try {
      panel.open=section.details.open=true;
      section.page=Math.floor(selectedParameterGroup(2).findIndex(spec=>spec.address===42011)/parameterPageSize);
      renderParameters(section);
      const {input}=parameterRowNodes.get(42011);
      input.value='12,3';
      input.dispatchEvent(new Event('input'));
      input.focus();input.setSelectionRange(2,2);
      finishParameterGroupScan({section,words:new Map([[42255,1],[42011,20]]),failed:new Map(),done:2,errors:0,unavailable:0},false);
      equal([document.activeElement===input,input.value,input.selectionStart,parameterDrafts.get(42011)],[true,'12,3',2,'12,3']);
      equal($('writeAllParameters').disabled,false);
      $('parameterNumber').focus({preventScroll:true});
      equal(section.pendingScanPage,undefined);
      equal(parameterRowNodes.get(42011).input.value,'12,3');
      const stop=$('stopParameterScan');
      equal(stop.hidden,true);
      startParameterGroupScan(section);
      equal([stop.hidden,$('parameterProgressBar').max],[false,255]);
      stop.click();
      equal(stop.hidden,true);
      equal(drive.writes,[]);
    } finally {
      discoveredParameters.delete(42255);
      section.page=previousPage;
      panel.open=section.details.open=false;
      await stopSession();
    }
  });
  await test('UX-002 · опитування залишає ручний інтервал у полі до підтвердження',async()=>{
    const drive=fakeDrive(),current=armDrive(drive);
    const mode=$('pollMode'),field=$('period'),previousPeriod=preferredManualPeriod;
    try {
      mode.value='manual';
      mode.dispatchEvent(new Event('change'));
      field.focus({preventScroll:true});
      const draft=Math.max(Number(field.min)+25,previousPeriod+25);
      field.value=draft;
      for(let i=0;i<3;i++){
        drive.words.set(1065,i%2);
        await pollOnce(current,drive);
        equal([document.activeElement===field,field.valueAsNumber,preferredManualPeriod],[true,draft,previousPeriod]);
      }
      field.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter'}));
      equal(preferredManualPeriod,draft);
      const before=field.getBoundingClientRect().toJSON();
      mode.value='auto';
      mode.dispatchEvent(new Event('change'));
      equal([field.hidden,$('autoPeriod').hidden,$('autoPeriod').value],[true,false,'Авто']);
      equal($('autoPeriod').getBoundingClientRect().toJSON(),before);
      mode.value='manual';
      mode.dispatchEvent(new Event('change'));
      equal([field.hidden,$('autoPeriod').hidden,field.valueAsNumber],[false,true,draft]);
      equal(drive.writes,[]);
    } finally {
      mode.value='auto';
      preferredManualPeriod=previousPeriod;
      await stopSession();
    }
  });
  await test('Параметрування · вкладки, прогрес і експорт часткової карти',async()=>{
    const drive=fakeDrive([[42011,10],[42012,20]]);
    const current=armDrive(drive);
    const panel=$('driveParameters'),mapTab=$('parameterMapTab'),transferTab=$('parameterTransferTab');
    const previousMap=parameterMap,previousPartial=partialParameterMap,variant=$('parameterMapVariant').value;
    const stop=$('stopParameterMap'),partial=$('savePartialMap'),bar=$('parameterProgressBar');
    try {
      parameterMap=partialParameterMap=null;
      updateParameterControls();
      panel.open=true;
      equal([stop.hidden,partial.hidden,$('parameterExport').disabled],[true,true,true]);
      $('parametersTab').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight'}));
      equal([document.activeElement===mapTab,$('parametersPane').hidden,$('parameterMapPane').hidden],[true,true,false]);
      const before=$('readParameterMap').getBoundingClientRect().toJSON();
      $('readParameterMap').click();
      equal([stop.hidden,bar.value,bar.max],[false,0,1529]);
      equal($('readParameterMap').getBoundingClientRect().toJSON(),before);
      await readParameterMapStep(current,drive);
      await readParameterMapStep(current,drive);
      equal(bar.value>0 && bar.value<bar.max,true);
      stop.click();
      equal([stop.hidden,partial.hidden,$('parameterExport').disabled],[true,false,false]);
      equal($('readParameterMap').getBoundingClientRect().toJSON(),before);
      $('parameterExport').click();
      equal($('parameterExports').matches(':popover-open'),true);
      const menu=$('parameterExports').getBoundingClientRect();
      equal(menu.width>0 && menu.left>=0 && menu.right<=innerWidth,true);
      $('parameterExports').hidePopover();
      parameterMap=v1([{address:42011,word:11},{address:42012,word:21}]);
      $('parameterMapVariant').value='400';
      updateParameterControls();
      transferTab.click();
      equal([$('parameterMapPane').hidden,$('parameterTransferPane').hidden,$('parameterMapVariant').closest('[role=tabpanel]').id],
        [true,false,'parameterTransferPane']);
      $('compareParameterMap').click();
      while (parameterMapJob) await readParameterMapStep(current,drive);
      equal([stop.hidden,bar.value,bar.max,$('parameterProgressText').textContent],[true,2,2,'Порівняння · 100% · 2 із 2 рег.']);
      equal($('parameterTransferStatus').textContent.length>0,true);
      equal(drive.writes,[]);
    } finally {
      $('parameterExports').hidePopover();
      $('parametersTab').click();
      panel.open=false;
      await stopSession();
      parameterMap=previousMap;
      partialParameterMap=previousPartial;
      $('parameterMapVariant').value=variant;
      updateParameterControls();
    }
  });
  await test('Діагностика RS-485 · однакові заголовки секцій і стабільний журнал',async()=>{
    const current=armDrive(fakeDrive());
    const panel=$('diagnosticsPanel'),summary=panel.querySelector('summary'),log=$('diagnosticLog');
    const panels=[$('driveParameters'),$('mapComparison'),$('forcePanel'),panel];
    try {
      panels.forEach(section=>{section.open=false;});
      equal(panel.previousElementSibling===$('forcePanel'),true);
      const bounds=panel.getBoundingClientRect();
      const guideFontSize=getComputedStyle(document.querySelector('.rs-guide > summary')).fontSize;
      for (const section of panels) {
        const rect=section.getBoundingClientRect();
        equal([section.id,rect.width,rect.height,getComputedStyle(section.querySelector('summary')).fontSize],
          [section.id,bounds.width,bounds.height,guideFontSize]);
      }
      summary.focus();
      const opened=new Promise(resolve=>panel.addEventListener('toggle',resolve,{once:true}));
      summary.click();
      await opened;
      equal([panel.open,$('diagnosticSave').disabled,$('diagnosticRetry').disabled],[true,false,false]);
      const version=$('appVersion').textContent.trim();
      equal(Boolean(version),true);
      equal([$('helpVersion').textContent,diagnosticExport().appVersion,diagnosticExport().version],[version,version,1]);
      equal(log.textContent.includes('session-open'),true);
      const before=log.getBoundingClientRect().toJSON();
      const checkbox=$('diagnosticFrames');
      checkbox.click();
      equal(current.diagnostics.detail,checkbox.checked);
      $('diagnosticRetry').click();
      equal(current.diagnostics.retry,true);
      log.textContent='TX @2006 '.repeat(150);
      $('diagnosticHealth').textContent='Стан зв’язку '.repeat(50);
      equal(log.getBoundingClientRect().toJSON(),before);
      equal(log.scrollHeight>log.clientHeight,true);
      summary.focus();
      summary.click();
      equal([panel.open,document.activeElement===summary],[false,true]);
      equal(panel.getBoundingClientRect().height,bounds.height);
    } finally {
      panel.open=false;
      $('diagnosticFrames').checked=false;
      await stopSession();
    }
  });
  await test('Каталог 668 параметрів і контроль інших знакових форматів',()=>{
    equal(range(0,6).map(group=>selectedParameterGroup(group).length),[61,84,81,71,74,105,192]);
    equal(catalog.length,512);
    equal([...parameterCatalog.values()].filter(spec=>spec.format).length,276);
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
    while ($('openTrendFile').disabled) await new Promise(resolve=>setTimeout(resolve,5));
    equal($('trendFileDialog').open,true);
    equal(trendFile.points.length,4);
    $('trendFileDialog').close();
    const previousCsv='"Час (UTC)","Джерело","Вихідна частота [0.4, 40004, Гц]"\r\n"2026-01-01T00:00:00.000Z","RS-485",0\r\n';
    equal(parseTrendCsv(previousCsv).points[0].values.get(40004),0);
  });

  await test('RS · дані керування оновлюються під час повільного читання',async()=>{
    const drive=fakeDrive([[2004,0x3001]]);
    const current=armDrive(drive);
    current.diagnostics.probe=false;
    const original=performance.now.bind(performance), start=original();
    let now=start;
    performance.now=()=>now;
    try {
      let duringSlowRead;
      for (const reading of latest.values()) Object.assign(reading,{mono:start-550,period:350,actualPeriod:450});
      const read=drive.read.bind(drive);
      drive.read=async(first,count)=>{
        now+=50;
        if(first===1001) {
          ageReadings();
          duringSlowRead=[$('startDrive').disabled,$('stopDrive').disabled,$('stopContext').textContent];
        }
        return read(first,count);
      };
      await pollOnce(current,drive);
      equal(duringSlowRead,[false,false,'']);
    } finally { performance.now=original; await stopSession(); }
  });

  await test('RS · свіжі дані, втрата передумови та журнал відновлення',async()=>{
    let failure;
    const drive=fakeDrive([[2004,0x3001]],first=>{if(first===failure) throw new RtuError('timeout','Макет');});
    const current=armDrive(drive);
    current.diagnostics.probe=false;
    try {
      await pollOnce(current,drive);
      failure=40004;
      await pollOnce(current,drive);
      equal([$('startDrive').disabled,$('stopDrive').disabled],[false,false]);
      failure=1037;
      await pollOnce(current,drive);
      equal([$('startDrive').disabled,$('stopDrive').disabled],[true,true]);
      failure=undefined;
      await pollOnce(current,drive);
      equal([$('startDrive').disabled,$('stopDrive').disabled],[false,false]);
      const transitions=diagnosticExport().control.events.filter(e=>e.type==='control-state');
      const lost=transitions.find(e=>e.reason==='control-data-missing');
      equal(Boolean(lost && lost.tx && lost.addresses.includes(1040)),true);
      equal(Boolean(transitions.at(-1).blockedMs>=0),true);
      equal($('diagnosticControl').textContent.includes('свіжих'),true);
    } finally { await stopSession(); }
  });

  await test('RS · після підключення збережені 50 Гц не дозволяють пуск із нульовим або порожнім полем',async()=>{
    const drive=fakeDrive([[2004,0x3001],[2001,500],[41020,0],[1189,500]]);
    const current=armDrive(drive);
    const field=$('frequency'),previous=field.value;
    try {
      for (const value of ['0','']) {
        field.value=value;
        $('startDrive').click();
        if ($('startConfirmDialog').open) $('confirmDriveStart').click();
        if (queuedCommand) await handleCommand(current,drive);
        equal([value,drive.writes,drive.words.get(2001)],[value,[],500]);
        equal($('commandResult').dataset.tone,'bad');
      }
    } finally {
      field.value=previous;
      await stopSession();
    }
  });

  await test('RS · пуск звіряє введене завдання, напрямок і режим після підтвердження',async()=>{
    const drive=fakeDrive([[2004,0x3001],[2001,500],[41020,0],[1189,500]]);
    const current=armDrive(drive);
    const field=$('frequency'),direction=$('direction'),previous=[field.value,direction.value];
    try {
      field.value='20';
      direction.value='-1';
      $('startDrive').click();
      equal($('startConfirmText').textContent.includes('20 Гц, вліво'),true);
      $('confirmDriveStart').click();
      await handleCommand(current,drive);
      equal(drive.writes,[]);
      equal($('commandResult').textContent.includes('відрізняються'),true);

      $('frequencyForm').requestSubmit($('setFrequency'));
      await handleCommand(current,drive);
      equal(drive.writes,[[2001,65336]]);

      for (const [address,changed,expected] of [[2001,200,65336],[41020,2,0],[2004,0x1001,0x3001]]) {
        $('startDrive').click();
        $('confirmDriveStart').click();
        drive.words.set(address,changed);
        await handleCommand(current,drive);
        equal(drive.writes,[[2001,65336]]);
        equal($('commandResult').dataset.tone,'bad');
        drive.words.set(address,expected);
      }
      $('startDrive').click();
      $('confirmDriveStart').click();
      await handleCommand(current,drive);
      equal(drive.writes,[[2001,65336],[2000,0x8000]]);
    } finally {
      [field.value,direction.value]=previous;
      await stopSession();
    }
  });

  await test('RS · підтвердження пуску залишає опитування активним',async()=>{
    const drive=fakeDrive([[2004,0x3001],[2001,200],[41020,0],[1189,500]]);
    const current=armDrive(drive);
    $('frequency').value='20';
    $('direction').value='1';
    current.diagnostics.probe=false;
    const confirm=window.confirm;
    let nativePrompts=0;
    window.confirm=()=>{nativePrompts++;return false;};
    try {
      $('startDrive').click();
      equal(nativePrompts,0);
      equal($('startConfirmDialog').open,true);
      equal(queuedCommand,null);
      await pollOnce(current,drive);
      equal(history.length,1);
      equal(drive.writes,[]);
      current.controlEpoch++;
      $('confirmDriveStart').click();
      equal(queuedCommand,null);
      equal($('commandResult').textContent.includes('умови керування змінилися'),true);
      $('startDrive').click();
      $('confirmDriveStart').click();
      await handleCommand(current,drive);
      equal(drive.writes,[[2000,0x8000]]);
    } finally { window.confirm=confirm; await stopSession(); }
  });

  await test('RS · після старіння кешу підтверджена команда проходить свіжу перевірку',async()=>{
    const reads=[];
    const drive=fakeDrive([[2004,0x3001],[41020,0],[1189,500]],first=>reads.push(first));
    const current=armDrive(drive);
    try {
      requestCommand('frequency',20);
      latest.get(1040).mono-=3000;
      equal(currentWord(1040),undefined);
      await handleCommand(current,drive);
      equal(reads.slice(0,2),[1037,2004]);
      equal(drive.writes,[[2001,200]]);
    } finally { await stopSession(); }
  });

  await test('RS · актуальна заборона ПЧ блокує пуск після підтвердження',async()=>{
    const drive=fakeDrive([[2004,0x3001],[2001,200],[41020,0],[1189,500]]);
    const current=armDrive(drive);
    $('frequency').value='20';
    $('direction').value='1';
    try {
      $('startDrive').click();
      $('confirmDriveStart').click();
      latest.get(1040).mono-=3000;
      drive.words.set(1040,0);
      await handleCommand(current,drive);
      equal(drive.writes,[]);
      equal($('arm').checked,false);
      equal($('commandResult').textContent.includes('ПЧ не дозволяє керування RS'),true);
    } finally { await stopSession(); }
  });

  await test('RS · завдання не блимає після отримання свіжої межі частоти',async()=>{
    const drive=fakeDrive([[2004,0x3001],[41020,0],[1189,500]]);
    const current=armDrive(drive);
    current.diagnostics.probe=false;
    const original=performance.now.bind(performance), start=original();
    let now=start, enabled;
    performance.now=()=>now;
    try {
      for (const reading of latest.values()) Object.assign(reading,{mono:start-650,period:350,actualPeriod:450});
      latest.get(41020).period=3000;
      const read=drive.read.bind(drive);
      drive.read=async(first,count)=>{
        now+=50;
        if(first===40004) {
          ageReadings();
          enabled=!$('setFrequency').disabled;
        }
        return read(first,count);
      };
      await pollOnce(current,drive);
      equal(enabled,true);
    } finally { performance.now=original; await stopSession(); }
  });

  await test('RS · команда частоти не запускає позачерговий повільний цикл',async()=>{
    const drive=fakeDrive([[2004,0x3001],[41020,0],[1189,500]]);
    const current=armDrive(drive);
    current.diagnostics.probe=false;
    current.nextSlowRead=performance.now()+3000;
    const wait=waitForPoll;
    source={...drive,close:async()=>{}};
    try {
      requestCommand('frequency',20);
      waitForPoll=()=>stopSession();
      await run(current);
      equal(drive.writes,[[2001,200]]);
      const reads=diagnosticExport().events.filter(e=>e.type==='transaction' && e.phase==='poll');
      equal(reads.some(e=>e.first===1001),false);
    } finally { waitForPoll=wait; await stopSession(); }
  });

  await test('RS · прострочений пуск відхиляється без запису та повтору',async()=>{
    const drive=fakeDrive([[2004,0x3001],[2001,200],[41020,0],[1189,500]]);
    const current=armDrive(drive);
    $('frequency').value='20';
    $('direction').value='1';
    try {
      requestCommand('start');
      $('confirmDriveStart').click();
      queuedCommand.queuedAt-=3000;
      await handleCommand(current,drive);
      equal(drive.writes,[]);
      equal(queuedCommand,null);
      equal($('commandResult').textContent.includes('прострочено'),true);
    } finally { await stopSession(); }
  });

  await test('RS · завдання під час FC03 має пріоритет над наступними повільними читаннями',async()=>{
    const originalBaud=$('baud').value;
    try {
      for (const baud of ['9600','19200','38400','57600']) {
        $('baud').value=baud;
        const reads=[];
        const drive=fakeDrive([[2004,0x3001],[41020,0],[1189,500]],(first)=>reads.push(first));
        const current=armDrive(drive);
        current.diagnostics.probe=false;
        const read=drive.read.bind(drive);
        let enabled;
        drive.read=async(first,count)=>{
          if (first===1001) {
            await Promise.resolve();
            enabled=!$('setFrequency').disabled;
            requestCommand('frequency',20);
          }
          return read(first,count);
        };
        try {
          await pollOnce(current,drive);
          equal(enabled,true);
          equal(reads.slice(-1),[1001]);
          await handleCommand(current,drive);
          equal(drive.writes,[[2001,200]]);
          const events=diagnosticExport().control.events;
          const queued=events.find(e=>e.type==='operator-queued');
          const sent=events.find(e=>e.type==='operator-send');
          const verified=events.find(e=>e.type==='operator-confirmed');
          equal([sent.requestId,verified.requestId],[queued.seq,queued.seq]);
          equal(verified.clickedMs>=sent.clickedMs,true);
        } finally { await stopSession(); }
      }
    } finally { $('baud').value=originalBaud; }
  });

  await test('RS · команда з черги скасовується після помилки, навіть якщо дані вже відновлено',async()=>{
    let failed=true;
    const drive=fakeDrive([[2004,0x3001],[2001,200],[41020,0],[1189,500]],first=>{
      if(failed && (first===1037 || first===1061)) throw new RtuError('timeout','Макет');
    });
    const current=armDrive(drive);
    $('frequency').value='20';
    $('direction').value='1';
    current.diagnostics.probe=false;
    try {
      requestCommand('start');
      $('confirmDriveStart').click();
      await pollOnce(current,drive);
      equal([$('startDrive').disabled,$('stopDrive').disabled],[true,true]);
      failed=false;
      await pollOnce(current,drive);
      await handleCommand(current,drive);
      equal(drive.writes,[]);
      equal(queuedCommand,null);
      equal([$('startDrive').disabled,$('stopDrive').disabled],[false,false]);
      equal($('commandResult').textContent.includes('втрачено актуальний стан'),true);
    } finally { await stopSession(); }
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
  await test('BUG-001/009 · повідомлення про 55 Гц зберігається до наступного повідомлення',async()=>{
    await stopSession();
    const current=newSession('demo'),signals=[...selected.values()];
    record(Date.now(),demoWords(0,signals),signals);
    $('arm').checked=true;
    updateControls();
    const field=$('frequency');
    field.value='55';
    equal(Number(field.max),50);
    equal(field.validity.rangeOverflow,true);
    $('setFrequency').click();
    const reason=$('commandResult').textContent;
    if (!reason.includes('50') || !reason.includes('Гц')) throw Error('Немає постійної причини відмови: '+field.validationMessage);
    for(let i=1;i<=5;i++) record(Date.now()+100*i,demoWords(i/10,signals),signals);
    equal($('commandResult').textContent,reason);
    $('arm').click();
    equal($('commandResult').textContent,reason);
    equal(queuedCommand,null);
    equal($('dismissCommandResult'),null);
    await stopSession();
    newSession('demo');
    equal($('commandResult').textContent,reason);
    commandFeedback('Нове повідомлення','good');
    equal($('commandResult').textContent,'Нове повідомлення');
    await stopSession();
  });
  await test('Демо зберігає від’ємну уставку RS, коли вихідна частота дорівнює нулю',async()=>{
    await stopSession();
    newSession('demo');
    try {
      demonstration.manual=true;
      demonstration.frequency=-12.2;
      const signals=[catalog[139],...group0.filter(s=>[40004,40005].includes(s.address))];
      record(Date.now(),demoWords(0,signals),signals);
      equal(currentWord(1139),65414);
      equal(latest.get(1139)?.value,-12.2);
      equal(latest.get(40005)?.value,-12.2);
      equal(latest.get(40004)?.value,0);
    } finally {await stopSession();}
  });
  await test('Профіль · невідомий регістр і масштаби не переходять на інший ПЧ',()=>{
    newSession('real');
    $('parameterNumber').value='1.254';
    $('parameterLookup').requestSubmit();
    settings.set(40004,{factor:3,signed:true});
    newSession('real');
    equal(selectedParameterGroup(1).some(s=>s.address===41254),false);
    equal(settings.has(40004),false);
  });
  await test('R1 · невідоме виконання блокує вибірковий запис',async()=>{
    const drive=fakeDrive([[42011,0]]);
    const current=armDrive(drive);
    const map=v1([{address:42011,word:10}]);
    map.variant=null;
    const result=await compareDrive(current,drive,map);
    equal(result.reasons.length>0,true);
    reviewParameterMapRestore();
    equal($('parameterBatchDialog').open,false);
    equal(drive.writes,[]);
  });
  async function openTestMap(id,map,name){
    const input=$(id),transfer=new DataTransfer();
    transfer.items.add(new File([JSON.stringify(map)],name,{type:'application/json'}));
    input.files=transfer.files;
    await input.onchange();
  }
  function legacyV2(word=0){
    return parseParameterMap(JSON.stringify({...v1([{address:42011,word}]),version:2,origin:'offline',
      readStates:[],edits:[{address:42011,before:{status:'read',word:1}}]}));
  }
  await test('Перегляд однієї карти v1/v2 показує сирі слова і стани без інструментів редагування',async()=>{
    await stopSession();
    const preview=$('parameterMapPreview');
    preview.open=true;
    try {
      await openTestMap('parameterMapFile',v1([{address:41254,word:65535}]),'Резервна.json');
      equal(preview.hidden,false);
      equal($('parameterMapPreviewRows').rows[0].cells[2].textContent,'65535');
      const map=legacyV2();
      map.readStates=[{address:42012,status:'unavailable'}];
      await openTestMap('parameterMapFile',map,'Збережена v2.json');
      const rows=$('parameterMapPreviewRows').rows;
      equal([rows.length,rows[0].cells[2].textContent,rows[0].cells[5].textContent], [2,'0','1']);
      equal(rows[1].cells[4].textContent,'Недоступний (02)');
      equal(preview.querySelector('input,select,button'),null);
      equal($('saveParameterMap').disabled,false);
    } finally { preview.open=false; }
  });
  await test('BUG-007/008 · назви карт, відмінності сирих слів, CSV та обмін A/B без звернення до ПЧ',async()=>{
    await stopSession();
    const original={...v1([{address:41254,word:65535},{address:42011,word:0}]),variant:null};
    const saved=legacyV2(65414);
    saved.variant=null;
    saved.parameters.push({address:41254,word:65535});
    const calls=[];
    const create=URL.createObjectURL,click=HTMLAnchorElement.prototype.click;
    let blob,download;
    source={read:()=>calls.push('FC03'),writeVerified:()=>calls.push('FC06')};
    try{
      await openTestMap('compareFileA',original,'Карта A.json');
      await openTestMap('compareFileB',saved,'Карта B.json');
      equal($('compareFileA').hidden,true);
      equal($('compareFileB').hidden,true);
      equal($('compareSourceA').textContent.includes('Карта A.json'),true);
      equal($('compareSourceB').textContent.includes('Карта B.json'),true);
      equal($('compareSummary').textContent.includes('Сирі слова — збіги 1 · відмінності 1'),true);
      equal($('compareSummary').textContent.includes('Семантика — збіги 0 · відмінності 0 · без висновку 2'),true);
      equal($('compareCompatibility').textContent.includes('Невизначені дані профілю'),true);
      equal($('compareRows').querySelectorAll('.map-word-difference').length,1);
      $('compareStatus').value='raw-different';$('compareStatus').onchange();
      equal($('compareRows').rows.length,1);
      const cells=$('compareRows').rows[0].cells;
      equal(cells[2].textContent,'Гц');equal(cells[3].textContent.includes('WORD 0'),true);
      URL.createObjectURL=data=>{blob=data;return 'blob:test';};
      HTMLAnchorElement.prototype.click=function(){download=this.download;};
      $('compareCsv').click();
      const csv=await blob.text();
      equal(download,'MFC710-comparison.csv');
      equal(csv.includes('"0";"65414"'),true);
      equal(csv.includes('"41254"'),false);
      equal(csv.includes('"Слова різні";"Невизначені дані профілю"'),true);
      await openTestMap('compareFileB',{},'Пошкоджена.json');
      equal($('compareSourceB').textContent.includes('Карта B.json'),true);
      equal($('compareSourceB').textContent.includes('не відкрито'),true);
      $('compareSwap').click();equal($('compareRows').rows[0].cells[3].textContent.includes('WORD 65414'),true);
      equal($('compareSourceA').textContent.includes('Карта B.json'),true);
      equal($('compareCsv').disabled,false);equal(calls,[]);equal(queuedCommand,null);equal($('arm').checked,false);
    }finally{source=null;URL.createObjectURL=create;HTMLAnchorElement.prototype.click=click;}
  });
  await test('JSON v2, CSV і Word зберігають стани, сирий нуль і початкове слово',async()=>{
    const map=legacyV2();
    map.readStates=[{address:42012,status:'error'},{address:42013,status:'unavailable'},{address:42014,status:'unread'}];
    const csv=parameterMapCsv(map),xml=await parameterMapDocx(map).text();
    for(const term of ['Помилка читання','Недоступний (02)','Не читався','Змінено офлайн','Офлайн-карта']){
      equal(csv.includes(term),true);equal(xml.includes(term),true);
    }
    equal(mapReportRows(map).map(r=>[r.word ?? null,r.original ?? null]),[[0,1],[null,null],[null,null],[null,null]]);
  });
  await test('R1 · підмножина містить лише вибрані регістри, пропущена функція блоку забороняє порт',async()=>{
    const drive=fakeDrive([[42011,0],[42012,0],[45144,0],[46001,0],[46003,0]]),current=armDrive(drive);
    const map=v1([{address:42011,word:10},{address:42012,word:20},{address:46001,word:1},{address:46003,word:2}]);
    await compareDrive(current,drive,map);
    const boxes=[...$('restoreSelection').querySelectorAll('input')];
    boxes.forEach(b=>b.checked=b.value==='46003');
    reviewParameterMapRestore();equal($('parameterBatchDialog').open,false);
    boxes.forEach(b=>b.checked=b.value==='42011');
    reviewParameterMapRestore();equal($('parameterBatchDialog').open,true);
    $('confirmParameterBatch').click();await handleCommand(current,drive);
    equal(drive.writes,[[42011,10]]);
  });
  await test('R1 · підготовлена карта не проходить повне відновлення',async()=>{
    const drive=fakeDrive([[42011,0]]),current=armDrive(drive);
    $('restoreMode').value='full';
    try{
      const cmp=await compareDrive(current,drive,legacyV2(20));
      equal(cmp.full,true);equal(cmp.reasons.length>0,true);
      reviewParameterMapRestore();equal($('parameterBatchDialog').open,false);equal(drive.writes,[]);
    }finally{$('restoreMode').value='selective';}
  });
  await test('R2 · Стоп під час FC06 чекає зворотного читання, решта пакета не передається',async()=>{
    const drive=fakeDrive([[2004,0x1000],[42011,0],[42012,0]]);
    const current=armDrive(drive);
    const steps=planParameterWrites(parameterCatalog,[{address:42011,input:'1',expected:0},{address:42012,input:'2',expected:0}],id=>drive.words.get(id));
    const trace=[];
    drive.writeVerified=async(address,word,beforeSend)=>{
      beforeSend();trace.push('tx '+address);drive.writes.push([address,word]);drive.words.set(address,word);
      if(address===42011){
        equal($('stopDrive').disabled,false);$('stopDrive').click();
        equal(queuedCommand,null);equal(stopRequested,true);
      }
      equal((await drive.read(address,1))[0],word);trace.push('rx '+address);
    };
    beginParameterWrites(steps,true);
    equal([$('cancelParameterBatch').hidden,$('parameterProgressBar').value],[false,0]);
    await handleCommand(current,drive);
    equal([$('cancelParameterBatch').hidden,$('parameterProgressText').textContent],[true,'Запис · 50% · 1 із 2 рег.']);
    equal(queuedCommand.kind,'stop');
    await handleCommand(current,drive);
    equal(trace,['tx 42011','rx 42011','tx 2000','rx 2000']);
    equal($('parameterOutcome').lastChild.textContent.includes('Не виконано'),true);
  });
  await test('R2 · основний цикл вставляє опитування між підтвердженими записами',async()=>{
    const drive=fakeDrive([[42011,0],[42012,0]]);
    let occupied=false,ended=false;
    const cycles=[];
    drive.close=async()=>{};
    source=drive;
    const current=armDrive(drive),originalRead=drive.read.bind(drive);
    drive.read=async(...args)=>{
      if(occupied) throw Error('Накладання транзакцій');
      if(ended || current.diagnostics.cycle>5) throw new RtuError('io','Завершення тесту');
      occupied=true;
      try{return await originalRead(...args);}finally{occupied=false;}
    };
    drive.writeVerified=async(address,word,beforeSend)=>{
      if(occupied) throw Error('Накладання FC06');
      occupied=true;
      try{
        beforeSend();drive.words.set(address,word);drive.writes.push([address,word]);
        equal((await originalRead(address,1))[0],word);
        cycles.push(current.diagnostics.cycle);
      }finally{occupied=false;}
      current.nextMonitor=0;
      if(address===42012) ended=true;
    };
    const steps=planParameterWrites(parameterCatalog,[{address:42011,input:'1',expected:0},{address:42012,input:'2',expected:0}],id=>drive.words.get(id));
    beginParameterWrites(steps,true);await run(current);
    equal(drive.writes,[[42011,10],[42012,20]]);equal(cycles[1]>cycles[0],true);
    equal(session,null);
  });
  await test('R1 · повна копія потребує однакового вузла, набору адрес і всіх п’яти слів двигуна',()=>{
    const values=[[41001,1],[41002,2],[41003,3],[41004,4],[41005,5],[42011,20]];
    const drive=fakeDrive(values),current=armDrive(drive);
    const map=v1(values.map(([address,word])=>({address,word})));
    Object.assign(map,{complete:true,unread:0,unavailable:1529-values.length,slave:1});
    const words=new Map(values);words.set(42011,0);
    const job={full:true,source:map,words,entries:map.parameters,variant:400,firmware:1263,slave:1,unread:0,unavailable:map.unavailable};
    finishParameterMapComparison(job);
    equal(parameterMapComparison.reasons,[]);
    for(const patch of [{slave:2},{firmware:1262},{variant:690},{words:new Map([...words,[41003,7]])},{unread:1}]){
      finishParameterMapComparison({...job,...patch});
      equal(parameterMapComparison.reasons.length>0,true);
      reviewParameterMapRestore();equal($('parameterBatchDialog').open,false);
    }
    equal(drive.writes,[]);equal(current===session,true);
  });
  await test('Захоплення v2 · недоступний, помилка та перерване читання мають різні адресні стани',async()=>{
    const drive=fakeDrive(),current=armDrive(drive);
    parameterMapJob={compare:false,source:null,entries:[42011,42012,42013,42014].map(address=>({address})),
      firmware:1263,words:new Map(),done:0,states:new Map(),unavailable:0,unread:0,variant:400,slave:1,
      createdAt:new Date().toISOString(),blocks:[42011,42012,42013,42014].map(first=>({first,count:1}))};
    drive.read=async(address)=>{
      if(address===42012) throw Object.assign(Error('02'),{exceptionCode:2});
      if(address===42013) throw new RtuError('timeout','Тайм-аут');
      return [0];
    };
    for(let i=0;i<3;i++) await readParameterMapStep(current,drive);
    finishParameterMapJob(parameterMapJob,true);
    const copy=parseParameterMap(JSON.stringify(partialParameterMap));
    equal(copy.parameters,[{address:42011,word:0}]);equal(copy.unread,2);equal(copy.unavailable,1);
    equal(copy.readStates.map(r=>r.status),['unavailable','error','unread']);equal(copy.complete,false);
  });
  await test('1.67 · звіт бере версію ПЗ з карти незалежно від відкритого сеансу',()=>{
    const m=v1([{address:41067,word:3200}]);
    equal(mapReportRows(m)[0].value.includes('безперервне'),true);
    m.firmware=1262;equal(mapReportRows(m)[0].value.includes('безперервне'),false);
    m.firmware=null;equal(mapReportRows(m)[0].value.includes('залежить від ПЗ'),true);
  });
  const output=document.createElement('pre');
  output.id='test-result';
  output.textContent=encodeURIComponent(JSON.stringify(results));
  document.body.append(output);
})();

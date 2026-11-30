'use strict';
const palette = ['#58dfc9','#ffbf74','#7daeff','#f69ddd','#c1df7c','#ff9990','#a9a0ff','#81d3ef','#f7dd7b','#9be0a9','#e1a5ff'];
const lightPalette = ['#007d71','#974b04','#235bb1','#a2266c','#526a02','#aa362e','#5540b5','#096887','#785703','#20783e','#88408e'];
const traceColor = color => document.documentElement.dataset.theme==='light' ? lightPalette[palette.indexOf(color)] || color : color;
const flags = [
  {address:1062,name:'Готовий'}, {address:1061,name:'Робота'},
  {address:1063,event:'fault',codeAddress:1206}, {address:1065,event:'warning',codeAddress:1207,displayGrace:true},
  {address:1073,name:'Блокування',alert:'warn',displayGrace:true}
];
// TWERD MFC710, редакція 7.4, таблиця 6.1.
const eventDescriptions = {
  1:'Висока температура радіатора',2:'Ненульова сума струмів фаз двигуна',
  3:'Напруга DC завелика',4:'Напруга DC замала',5:'Коротке замикання на виході або несправність силового модуля',
  6:'Струм двигуна перевищив допустимий',7:'Спрацював тепловий захист двигуна I²t',
  8:'Несправність аналогового входу',9:'Перевантаження гальмівного резистора',10:'Несправність кола заряду DC',
  11:'Датчик температури відсутній або несправний',12:'Коротке замикання датчика температури',13:'Низька температура радіатора',
  14:'Несправність модуля AcR',15:'Втрачено зв’язок із модулем AcR',19:'Завелике відхилення швидкості від завдання',
  20:'Несиметрія навантаження на виході',21:'Недовантаження',22:'Активний сигнал зовнішньої аварії 1',
  23:'Активний сигнал зовнішньої аварії 2',24:'Спрацювало термореле або несправний датчик температури двигуна',
  25:'Стопоріння двигуна',26:'Втрачено зв’язок із панеллю OP‑11',27:'Перевищено час очікування зв’язку RS',
  28:'Завеликі коливання напруги DC',29:'Вихідна частота вища за межу',30:'Несправність енкодера або його кола'
};
const signalGroups = [
  ['Основні вимірювання й уставки', [...group0,...[151,156,152,159,139,150,149,153,154,155,137,157,158,160].map(n=>catalog[n])]],
  ['Входи й виходи', [...[...range(1,6),134,135,136,...range(81,84),...range(20,22)].map(n=>catalog[n]),
    {param:'0.43',address:40043,name:'Аналоговий вихід AO1',unit:'%'},
    {param:'0.44',address:40044,name:'Аналоговий вихід AO2',unit:'%'}]],
  ['Стани й керування', [...range(61,75),...range(30,42),206,207,164,165,167,185].filter(n=>documentedNames[n] || n===73).map(n=>catalog[n])]
];
const featuredAddresses = new Set(signalGroups.flatMap(([,signals])=>signals.map(signal=>signal.address)));
const otherSignals = catalog.filter(signal=>!featuredAddresses.has(signal.address));
signalGroups.push(
  ['Інші PCH',otherSignals.filter(signal=>signal.alias)],
  ['Зарезервовані PCH',otherSignals.filter(signal=>!signal.alias)]
);
const scaledParameters = signalGroups.flatMap(([,signals])=>signals.filter(signal=>signal.param));
function range(first,last) {
  return Array.from({length:last-first+1}, (_,index) => first+index);
}
function registerBlocks(addresses) {
  const blocks = [];
  for (const address of [...new Set(addresses)].sort((a,b)=>a-b)) {
    const last = blocks.at(-1);
    if (last && last.first+last.count===address && last.count<125) last.count++;
    else blocks.push({first:address,count:1});
  }
  return blocks;
}
const blockMask = 0x7000;
const forceMask = 0x70;
const abPointer = pointer => Number.isInteger(pointer) && pointer>=384 && pointer<=447;
const abReady = (pointer,startA,startB) => abPointer(pointer) && startA===32 && startB===32;
const speedScale = operationMode => [0,1].includes(operationMode) ? 10 : [2,3].includes(operationMode) ? 1 : 0;
const $ = id => document.getElementById(id);
const selected = new Map();
const sessionSignals = new Map();
const latest = new Map();
const maxHistory = 12000;
const history = [];
const statusNodes = flags.map(flag => {
  if (flag.event) return null;
  const item = document.createElement('span');
  item.className = 'flag';
  item.dataset.alert = flag.alert || '';
  $('flags').append(item);
  return item;
});
const slowPollAddresses = [41020,42001,42004,42005];
const slowPollMaxAge = 3000;
const displayIoAddresses = [...range(1001,1006),...range(1081,1084),...range(1134,1136),40043,40044];
const auxiliary = [1037,1038,1039,1040,1073,1189,1206,1207,41020,42001,42004,42005,...range(2000,2006),
  ...displayIoAddresses];
function makeIoNodes(id,count) {
  return Array.from({length:count},() => {
  const item = document.createElement('span');
  item.className = 'flag';
  $(id).append(item);
  return item;
  });
}
const ioNodes = [
  {nodes:makeIoNodes('digitalInputs',6), first:1001,prefix:'DI',offset:1},
  {nodes:makeIoNodes('analogInputs',3), first:1134,prefix:'AI',offset:0,analog:true},
  {nodes:makeIoNodes('digitalOutputs',4), first:1081,prefix:'DO',offset:1},
  {nodes:makeIoNodes('analogOutputs',2), first:40043,prefix:'AO',offset:1,analog:true}
];
const forcedInputNodes = range(1,6).map(n => {
  const label = document.createElement('label');
  label.className = 'row';
  const checkbox = document.createElement('input');
  checkbox.type = 'checkbox';
  label.append(checkbox,'DI'+n);
  $('forceInputs').append(label);
  return checkbox;
});
let session = null;
let source = null;
let sessionMode = null;
let lastGood = null;
let diagnostics = null;
const appVersion=$('appVersion').textContent;
$('helpVersion').textContent=appVersion;
const fastControlWords = new Set([1040,1061,1062,1063,...range(2000,2006)]);
const frequencyControlWords = new Set([1189,41020]);
const commandMaxAge = 2500;
let displayProfile;
function readingPeriod(reading) {
  const planned=reading?.period ?? session?.period ?? 500;
  return Math.max(planned,Math.min(1.5*planned,reading?.actualPeriod || planned));
}
function readingIsFresh(address,reading) {
  return (!session?.diagnostics || reading?.generation===undefined || reading.generation===session.diagnostics.generation) &&
    freshReading(reading,performance.now(),readingPeriod(reading),!slowPollAddresses.includes(address) && !displayIoAddresses.includes(address) &&
      (auxiliary.includes(address) || flags.some(f=>f.address===address)));
}
function measurementProfile(signals) {
  if (displayProfile && displayProfile.refs.length===signals.length && signals.every((s,i)=>displayProfile.refs[i]===s)) return displayProfile.profile;
  const channels=signals.map(s=>({address:s.address,name:s.name,code:s.param || s.code,unit:chartUnit(s),
    format:s.param ? (settings.get(s.address) || {type:'uint16'}) : (s.format || {type:s.kind}),
    displayFactor:displaySettings.get(s.address)?.factor ?? defaultDisplayFactor(s)}));
  const profile={id:++diagnostics.profileSequence,channels};
  displayProfile={profile,refs:signals.slice()};
  return profile;
}
let frozenAt = null;
let liveWindowBeforePause;
let connecting = false;
let closing = false;
let trimmed = false;
let renderRequested = false;
let queuedCommand = null;
let startConfirmation = null;
let commandBusy = false;
let stopRequested = false;
let wakePoll = null;
let demonstration = null;
let settings = new Map();
const displaySettings = new Map();
const format = new Intl.NumberFormat('uk-UA',{maximumFractionDigits:6});
const timeFormat = new Intl.DateTimeFormat('uk-UA',{hour:'2-digit',minute:'2-digit',second:'2-digit'});
const numberText = value => format.format(value);
const preciseTimeFormat = new Intl.DateTimeFormat('uk-UA',{hour:'2-digit',minute:'2-digit',second:'2-digit',fractionalSecondDigits:3});
const clock = (value,precise=false) => (precise ? preciseTimeFormat : timeFormat).format(value);

function axisName(signal) {
  if (signal.param) return sessionMode==='demo' || settings.has(signal.address) ? signal.unit : 'Сире слово · uint16';
  if (signal.kind==='logic') return 'Дискретні · 0 / 1';
  if (signal.format) return signal.format.unit;
  return 'Сире слово · uint16';
}
function decode(signal,raw) {
  if (signal.param) {
    if (sessionMode==='demo') return signal.address===40043 || signal.address===40044 ? raw/10 : raw;
    const configured = settings.get(signal.address);
    return configured ? (configured.signed ? signed(raw) : raw)*configured.factor : raw;
  }
  if (signal.kind==='logic') return Number(raw!==0);
  if (signal.format) return physicalWord(signal.format,raw);
  return raw;
}
function status(message,tone='',detail='') {
  const label=$('status'),description=$('detail');
  if (label.textContent!==message) label.textContent=message;
  if (label.dataset.tone!==tone) label.dataset.tone=tone;
  if (description.textContent!==detail) description.textContent=detail;
}
function updateControls(refreshParameters=true) {
  $('connect').disabled = connecting || closing || Boolean(session);
  $('disconnect').disabled = !session || connecting || closing || commandBusy;
  $('disconnect').textContent = session?.mode==='demo' ? 'Зупинити демо' : 'Відключити';
  $('demo').disabled = Boolean(session) || connecting || closing;
  $('address').disabled = $('baud').disabled = connecting || closing || session?.mode==='real';
  $('csv').disabled = $('clear').disabled = history.length===0;
  $('scale').disabled = session?.mode==='demo';
  const mode = currentWord(2004);
  const rsPermission = currentWord(1040);
  const driveMode = currentWord(2006);
  const healthy = Boolean(session && rsPermission && mode!==undefined && driveMode!==undefined);
  const armed = healthy && $('arm').checked && !commandBusy;
  const rsStart = Boolean(mode & 0x1000);
  const rsFrequency = Boolean(mode & 0x2000);
  const operationMode = currentWord(41020);
  const scale = speedScale(operationMode);
  const control = currentWord(2000);
  const diForce = currentWord(2003);
  const running = currentWord(1061), ready = currentWord(1062), fault = currentWord(1063);
  const idle = running===0 && !(control&0x8000);
  $('arm').disabled = !session || commandBusy || (!healthy && !$('arm').checked);
  $('startDrive').disabled = !armed || !rsStart || running!==0 || !ready || fault!==0 ||
    diForce===undefined || Boolean(diForce&0x8000) || control===undefined || Boolean(control&blockMask);
  $('stopDrive').disabled = !healthy || !rsStart || (commandBusy && !parameterBatchActive) || stopRequested;
  const stopContext = $('stopContext');
  stopContext.textContent = !session || commandBusy ? '' :
    !healthy ? (rsPermission===0 ? 'Стоп через RS недоступний: PCH.040 = 0 (дозвіл RS).' : 'Стоп через RS очікує свіжих даних ПЧ.') :
    !rsStart ? 'Стоп через RS недоступний: зніми команду пуску з активного джерела, указаного нижче.' :
    control&blockMask ? 'Стоп знімає команду пуску. Для зняття RS-блокування відкрий «Додаткове керування».' : '';
  $('resetFault').disabled = !armed || !currentWord(1063) || currentWord(1061)!==0 || currentWord(2000)===undefined || Boolean(currentWord(2000)&0x8000);
  const limit = currentWord(1189);
  if (session && (scale===1 || (scale===10 && limit>0))) session.frequencyLimits={scale,limit};
  const displayedScale=session?.frequencyLimits?.scale;
  const displayedLimit=session?.frequencyLimits?.limit;
  const max = displayedScale===1 ? 5000 : displayedLimit>0 ? Math.min(500,displayedLimit/10) : 500;
  const unit=displayedScale===1 ? 'об/хв' : displayedScale===10 ? 'Гц' : '—';
  if ($('driveUnit').textContent!==unit) $('driveUnit').textContent=unit;
  if ($('frequency').max!==String(max)) $('frequency').max = max;
  const frequencyStep=displayedScale===1 ? '1' : '0.1';
  if ($('frequency').step!==frequencyStep) $('frequency').step=frequencyStep;
  $('frequency').disabled = $('direction').disabled = $('pid').disabled = !session;
  $('setFrequency').disabled = !armed || !rsFrequency || Boolean(mode&0xc000) || !scale || (scale===10 && !(limit>0));
  const log=diagnostics;
  if (log?.monitoring) {
    const addresses=[1040,2004,2006].filter(address=>currentWord(address)===undefined);
    const startMissing=[1061,1062,1063,2000,2003].filter(address=>currentWord(address)===undefined);
    const frequencyMissing=rsFrequency && !(mode&0xc000) ?
      (operationMode===undefined ? [41020] : scale===10 && limit===undefined ? [1189] : []) : [];
    const missing=[...addresses,...startMissing,...frequencyMissing];
    const failure=missing.map(address=>session?.controlFailures.get(address)).find(Boolean);
    const reason=!session ? 'disconnected' : commandBusy ? 'command-pending' : rsPermission===0 ? 'rs-denied' :
      addresses.length ? (failure ? 'control-data-missing' : 'control-data-stale') :
      !rsStart ? 'other-start-source' : !$('arm').checked ? 'operator-disarmed' :
      startMissing.length ? (failure ? 'control-data-missing' : 'control-data-stale') :
      frequencyMissing.length ? 'frequency-data-unavailable' : $('startDrive').disabled ? 'start-interlock' : 'ready';
    const state={start:!$('startDrive').disabled,stop:!$('stopDrive').disabled,frequency:!$('setFrequency').disabled,
      reason,addresses:missing};
    const previous=log.controlState;
    if (JSON.stringify(previous)!==JSON.stringify(state)) {
      log.controlState=state;
      log.controlTransitions=(log.controlTransitions || 0)+1;
      const blockedReasons=['control-data-missing','control-data-stale','frequency-data-unavailable'];
      const affected=blockedReasons.includes(reason);
      const wasAffected=blockedReasons.includes(previous?.reason);
      const blockedMs=!affected && wasAffected ? log.now()-log.controlBlockedAt : undefined;
      const message=reason==='frequency-data-unavailable' ? 'Передача завдання очікує свіжих даних про режим або межу частоти.' :
        affected ? (stopContext.textContent || 'Пуск через RS очікує свіжих даних ПЧ.') :
        reason==='disconnected' ? 'З’єднання з ПЧ закрито.' :
        reason==='command-pending' ? 'Команда очікує передачі або підтвердження.' : stopContext.textContent;
      const transaction=affected && failure || log.lastTransaction;
      const event=log.controlEvent('control-state',{previous,state,reason,addresses:state.addresses,message,blockedMs,
        tx:transaction?.tx,first:transaction?.first,result:transaction?.result});
      if (affected && !wasAffected) log.controlBlockedAt=event.mono;
      if ((affected && !wasAffected && (previous?.start || previous?.stop || previous?.frequency)) ||
          reason==='rs-denied') log.lastControlBlock=event;
      showLastControlBlock(log);
    }
  }
  $('setPid').disabled = !armed || !(currentWord(2005)&0x10);
  const targetChannel = {1:'B',2:'A'}[mode&3];
  $('switchChannel').textContent = targetChannel ? 'Перемкнути на '+targetChannel : 'Перемкнути A/B';
  $('switchChannel').disabled = !armed || !idle || !targetChannel || !abReady(currentWord(42001),currentWord(42004),currentWord(42005));
  $('switchChannel').title = 'Потрібні зупинка, 2.1 → PCH.384–447 і RS як джерело пуску в обох каналах';
  $('blockMode').disabled = $('setBlock').disabled = !armed || control===undefined;
  const unblockContext = $('unblockContext');
  const unblockReason = !session ? '' :
    control===undefined ? 'Немає свіжих даних про RS-блокування.' :
    !(control&blockMask) ? 'RS-блокування вимкнено.' :
    commandBusy ? 'Виконується команда. Дочекайся відповіді ПЧ.' :
    !healthy ? (rsPermission===0 ? 'Зняття недоступне: PCH.040 = 0 (дозвіл RS).' : 'Зняття очікує свіжих даних ПЧ.') :
    !armed ? 'Увімкни «Дозволити команди з браузера».' :
    currentWord(1061)===undefined || diForce===undefined ? 'Очікування свіжих даних про роботу ПЧ і стан DI.' :
    !idle || Boolean(driveMode&1) ? 'Зніми команду пуску й дочекайся повної зупинки ПЧ.' :
    diForce&0x8000 ? 'Спочатку натисни «Повернути фізичні DI».' : '';
  $('clearBlock').disabled = !session || Boolean(unblockReason);
  unblockContext.textContent = unblockReason;
  const canForce = armed && idle && control!==undefined;
  if (session && $('forcePanel').open) {
    if (!session.forceSelectionReady && control!==undefined) {
      showForceSelection(control);
      session.forceSelectionReady=true;
    }
    if (!session.inputSelectionReady && diForce!==undefined) {
      forcedInputNodes.forEach((node,index)=>{node.checked=Boolean(diForce&(1<<index));});
      session.inputSelectionReady=true;
    }
  }
  for (const id of ['forceStart','forceSpeed','forcePid']) $(id).disabled = !session?.forceSelectionReady || commandBusy;
  $('applyForce').disabled = !canForce || !session.forceSelectionReady;
  const canTestInputs = canForce && Boolean(control&blockMask) && Boolean(currentWord(1073)) && diForce!==undefined;
  forcedInputNodes.forEach(node=>{ node.disabled = !session?.inputSelectionReady || commandBusy; });
  $('applyInputs').disabled = !canTestInputs || !session.inputSelectionReady;
  $('restoreInputs').disabled = !canTestInputs || !(diForce&0x8000);
  $('demoFault').disabled = session?.mode!=='demo' || commandBusy;
  const reference = currentWord(2001);
  $('commandContext').textContent = !session ? 'Підключи ПЧ або запусти демо.' : !healthy ? (rsPermission===0 ? 'Керування RS заборонено ПЧ (PCH.040 = 0).' :
      $('arm').checked ? 'Команди призупинено до отримання свіжих даних ПЧ.' : 'Очікування свіжих даних і дозволу RS (PCH.040).') :
    '';
  $('rsReference').textContent='Завдання RS (2001): '+(reference===undefined || !scale ? '—' :
    numberText(signed(reference)/scale)+' '+(scale===1 ? 'об/хв' : 'Гц'));
  $('pidContext').textContent = 'Задатчик ПІД RS: '+(currentWord(2002)===undefined ? '—' : numberText(currentWord(2002)/10)+' %');
  if (refreshParameters) updateParameterControls();
}
function currentWord(address) {
  const reading = latest.get(address);
  return readingIsFresh(address,reading) ? (reading.raw ?? reading.value) : undefined;
}
function describeEvent(active,code) {
  if (active===undefined) return 'Немає даних';
  if (!active) return 'Немає активної події';
  if (code===undefined || code===0) return 'Активна подія · код недоступний';
  return 'Код '+code+' · '+(eventDescriptions[code] || 'Опис відсутній у таблиці 6.1');
}
function passiveIndicatorWord(address) {
  const current=currentWord(address);
  if (current!==undefined || session?.mode!=='real') return current;
  const reading=latest.get(address);
  if (!reading || reading.generation!==session.diagnostics.generation) return undefined;
  // Briefly retain the last confirmed value for display only. Command checks still use currentWord.
  if (freshReading({fresh:true,mono:reading.mono},performance.now(),Math.min(1000,readingPeriod(reading))))
    return reading.raw ?? reading.value;
}
function updateFlagReadout(flag,i) {
  const active=flag.displayGrace ? passiveIndicatorWord(flag.address) : currentWord(flag.address);
  if (flag.event) {
    const row=$(flag.event+'Row'), output=$(flag.event+'Description');
    const code=flag.displayGrace && latest.get(flag.codeAddress)?.mono>=latest.get(flag.address)?.mono ?
      passiveIndicatorWord(flag.codeAddress) : currentWord(flag.codeAddress);
    const text=describeEvent(active,code);
    if (row.dataset.active!==String(Boolean(active))) row.dataset.active=String(Boolean(active));
    if (output.textContent!==text) output.textContent=text;
    return;
  }
  const on=active===undefined ? 'unknown' : String(active!==0);
  const node=statusNodes[i];
  if (node.dataset.on===on) return;
  node.dataset.on=on;
  node.textContent=flag.name+' '+(on==='unknown' ? '?' : on==='true' ? '●' : '○');
  node.title=on==='unknown' ? 'Стан невідомий' : on==='true' ? 'Активний' : 'Неактивний';
}
function updateReadouts() {
  flags.forEach(updateFlagReadout);
  $('last').textContent = 'Останнє оновлення – '+(lastGood===null ? '—' : clock(lastGood));
  const mode = currentWord(2006);
  $('modeWord').textContent = mode===undefined ? '2006 · —' :
    '2006 · 0x'+mode.toString(16).toUpperCase().padStart(4,'0')+(mode&8 ? ' · готовність до рестарту' : '');
  const sources = currentWord(2004);
  const startSource = [[12,'RS'],[11,'PCH'],[10,'OP‑11'],[9,'дискретні входи']].filter(([bit])=>sources&(1<<bit)).map(([,name])=>name).join(' + ');
  const referenceSource = [[13,'RS'],[15,'аварійний'],[14,'постійна f'],[8,'PCH'],[7,'OP‑11'],[6,'ПІД'],[5,'мотопотенціометр'],[4,'AI2'],[3,'AI1'],[2,'AI0']].filter(([bit])=>sources&(1<<bit)).map(([,name])=>name).join(' + ');
  const channel = sources&3;
  $('controlSources').textContent = 'Канал '+({1:'A',2:'B'}[channel] || '—')+' · Пуск: '+(startSource || '—')+' · Частота: '+(referenceSource || '—');
  $('liveDirection').textContent = 'Напрямок: '+(mode===undefined ? '—' : mode&1 ? (mode&0x4000 ? 'вліво' : 'вправо') : 'привід зупинений');
  const word = currentWord(2000);
  const inputs = currentWord(2003);
  const force = [[0x40,'Пуск/стоп'],[0x20,'частота'],[0x10,'ПІД']].filter(([bit])=>word&bit).map(([,name])=>name);
  const blocks = [[0x1000,'за налаштуванням'],[0x2000,'RAMP'],[0x4000,'вибігом']].filter(([bit])=>word&bit).map(([,name])=>name);
  $('forceState').textContent = 'Примусово: '+(word===undefined ? '—' : force.join(', ') || 'вимкнено')+
    ' · RS-блокування: '+(word===undefined ? '—' : blocks.join(', ') || 'вимкнено')+
    ' · DI: '+(inputs===undefined ? '—' : inputs&0x8000 ? 'імітація' : 'фізичні');
  for (const {nodes,first,prefix,offset,analog} of ioNodes) nodes.forEach((node,index) => {
    const value = currentWord(first+index);
    node.dataset.on = value===undefined ? 'unknown' : String(!analog && value!==0);
    const display = value===undefined ? '—' : analog ? (value<=1000 ? numberText(value/10)+' %' : 'raw '+value) : Number(value!==0);
    node.textContent = prefix+(index+offset)+' · '+display;
  });
  for (const [address,signal] of selected) {
    const reading = latest.get(address);
    const unit = physicalDisplayUnit(signal);
    const value = displayValue(signal,reading?.value);
    const stale=Boolean(reading && !readingIsFresh(address,reading));
    const text=Number.isFinite(value) ? numberText(value)+(unit ? ' '+unit : '') : '—';
    signal.output.textContent = text;
    signal.output.dataset.stale = String(stale);
    signal.output.title = text+' · '+(stale ? 'Застарілі дані від '+clock(reading.time) : signal.meta.textContent);
  }
  $('retention').textContent = trimmed ? 'Збережено останні 12 000 циклів. CSV містить доступну історію сеансу.' :
    'Історія поточного сеансу зберігається в пам’яті вкладки.';
  updateControls();
}
function renderSignals() {
  $('signals').replaceChildren();
  for (const [address,signal] of selected) {
    const row = document.createElement('div');
    row.className = 'signal';
    const card = document.createElement('div');
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.checked = signal.visible;
    checkbox.setAttribute('aria-label','Графік: '+signal.name);
    checkbox.addEventListener('change',() => {
      signal.visible = checkbox.checked;
      syncPlots();
    });
    const chip = document.createElement('span');
    chip.className = 'chip';
    chip.style.background = traceColor(signal.color);
    const label = document.createElement('label');
    label.className = 'signal-name';
    label.append(signal.name);
    checkbox.id = 'show-'+address;
    label.htmlFor = checkbox.id;
    const meta = document.createElement('small');
    const sourceId = signal.param ? 'пар. '+signal.param : signal.code;
    meta.textContent = sourceId+' · '+address;
    label.append(meta);
    const output = document.createElement('output');
    const reading=document.createElement('div');
    reading.className='signal-reading';
    const quality=document.createElement('small');
    quality.textContent='застаріле';
    reading.append(output,quality);
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.textContent = '×';
    remove.setAttribute('aria-label','Прибрати '+signal.name);
    remove.addEventListener('click',() => {
      selected.delete(address);
      renderSignals();
      listResults();
    });
    row.append(checkbox,chip,label,reading,remove);
    card.append(row,createScaleInputs(signal));
    $('signals').append(card);
    Object.assign(signal,{output,meta});
  }
  updateReadouts();
  $('chosenCount').textContent = 'Вибрано: '+selected.size;
  syncPlots();
}
function createScaleInputs(signal) {
  const controls = document.createElement('div');
  controls.className = 'signal-scale';
  const error = document.createElement('p');
  error.className = 'signal-scale-error';
  error.setAttribute('role','status');
  error.hidden = true;
  const inputs = {};
  const config = displaySettings.get(signal.address);
  const options = {};
  for (const [key,title,checked] of [
    ['auto','Автомасштаб',config?.auto!==false],
    ['axis','Окрема вісь Y зліва',Boolean(config?.axis)]
  ]) {
    const label = document.createElement('label');
    label.className = 'axis-option';
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.checked = checked;
    checkbox.setAttribute('aria-label',title+' · '+signal.name);
    options[key] = checkbox;
    label.append(checkbox,title);
    controls.append(label);
  }
  for (const [key,title] of [['min','Нижня межа'],['max','Верхня межа'],['factor','Множник показів'],['unit','Одиниця']]) {
    const label = document.createElement('label');
    const input = document.createElement('input');
    label.textContent = title;
    input.setAttribute('aria-label',title+' · '+signal.name);
    input.value = config?.[key] ?? '';
    input.placeholder = key==='factor' ? numberText(defaultDisplayFactor(signal)) : key==='unit' ? physicalDisplayUnit(signal) || 'Авто' : 'Авто';
    if (key==='unit') input.maxLength = 16;
    else input.inputMode = 'decimal';
    inputs[key] = input;
    label.append(input);
    controls.append(label);
  }
  inputs.min.disabled = inputs.max.disabled = options.auto.checked;
  controls.addEventListener('input',event => {
    const auto = options.auto.checked;
    inputs.min.disabled = inputs.max.disabled = auto;
    if (event.target===options.auto && !auto) {
      const scale = sharedPlot?.scales?.get(scaleKey(signal));
      inputs.min.value ||= String(scale?.min ?? 0);
      inputs.max.value ||= String(scale?.max ?? 1);
    }
    const min = parseScaleLimit(inputs.min.value);
    const max = parseScaleLimit(inputs.max.value);
    const factor = parseScaleLimit(inputs.factor.value);
    const boundsValid = Number.isFinite(min) && Number.isFinite(max) && min<max;
    const factorValid = factor===undefined || Number.isFinite(factor) && factor>0;
    const previous = displaySettings.get(signal.address) || {};
    displayProfile=null;
    displaySettings.set(signal.address,{
      ...previous,
      auto:auto || (!boundsValid && previous.auto!==false),
      axis:options.axis.checked,
      ...(boundsValid ? {min,max} : {}),
      ...(factorValid ? {factor} : {}),
      unit:inputs.unit.value.trim()
    });
    const message = !auto && !boundsValid ? 'Введи обидві межі. Верхня має бути більшою за нижню.' :
      !factorValid ? 'Множник має бути додатним числом.' : '';
    error.textContent = message;
    error.hidden = !message;
    updateReadouts();
    requestPlots();
  });
  const container = document.createElement('details');
  container.className = 'signal-settings';
  const summary = document.createElement('summary');
  summary.textContent = 'Налаштування шкали';
  summary.setAttribute('aria-label','Налаштування шкали · '+signal.name);
  container.append(summary,controls,error);
  return container;
}
function parseScaleLimit(text) {
  const value = text.trim().replace(',','.');
  if (!value) return undefined;
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value)) return NaN;
  const number = Number(value);
  return Math.abs(number)<=Number.MAX_VALUE/4 ? number : NaN;
}
function addSignal(spec) {
  if (selected.has(spec.address)) return;
  const old = sessionSignals.get(spec.address);
  const index = [...Array(palette.length).keys()].find(i => ![...selected.values()].some(s => s.color===palette[i]));
  const signal = {...spec,visible:true,color:old?.color || palette[index ?? selected.size%palette.length]};
  selected.set(spec.address,signal);
  if (session) sessionSignals.set(spec.address,signal);
}
function pumpPreset() {
  [...group0.slice(0,4),...group0.slice(-2)].forEach(addSignal);
  catalog.slice(1,7).forEach(addSignal);
  renderSignals();
  listResults();
}
function listResults() {
  const query = $('search').value.trim().toLocaleLowerCase('uk');
  const results = $('results');
  results.replaceChildren();
  const match = /^(?:pch[.\s]*)?(\d{1,3})$/i.exec(query);
  const terms = query.split(/\s+/);
  for (const [title,signals] of signalGroups) {
    const matches = signals.filter(signal => match ? signal.n===Number(match[1]) :
      terms.every(term => [signal.code,signal.param,signal.name,signal.alias,signal.unit].join(' ').toLocaleLowerCase('uk').includes(term)));
    if (!matches.length) continue;
    const heading = document.createElement('h3');
    heading.className = 'signal-group';
    heading.textContent = title;
    results.append(heading);
    for (const signal of matches) {
      const item = document.createElement('button');
      item.type = 'button';
      const updateItem = () => {
        const chosen = selected.has(signal.address);
        item.setAttribute('aria-pressed',String(chosen));
        item.textContent = (chosen ? '✓ ' : '+ ')+(signal.param ? 'Пар. '+signal.param : signal.code)+' · '+signal.name;
      };
      updateItem();
      item.addEventListener('click',() => {
        if (selected.has(signal.address)) selected.delete(signal.address);
        else addSignal(signal);
        renderSignals();
        updateItem();
      });
      results.append(item);
    }
  }
  if (!results.childElementCount) results.textContent = 'Нічого не знайдено';
}
function openScales() {
  const rows = $('scaleRows');
  rows.replaceChildren();
  for (const signal of scaledParameters) {
    const row = rows.insertRow();
    row.insertCell().textContent = signal.name+' ('+signal.address+')';
    const factor = document.createElement('input');
    factor.className = 'factor';
    factor.type = 'number';
    factor.step = 'any';
    factor.setAttribute('aria-label','Множник: '+signal.name);
    factor.placeholder = 'Сире слово';
    factor.value = settings.get(signal.address)?.factor ?? '';
    const type = document.createElement('select');
    type.setAttribute('aria-label','Тип: '+signal.name);
    type.add(new Option('uint16','unsigned'));
    type.add(new Option('int16','signed'));
    type.value = settings.get(signal.address)?.signed ? 'signed' : 'unsigned';
    row.insertCell().append(factor);
    row.insertCell().append(type);
    row.address = signal.address;
  }
  $('scaleDialog').showModal();
}
function applyScales() {
  const newSettings = new Map();
  for (const row of $('scaleRows').rows) {
    const input = row.querySelector('input');
    const factor = input.valueAsNumber;
    input.setCustomValidity(input.value && (!Number.isFinite(factor) || factor<=0 || !Number.isFinite(factor*65535)) ? 'Введи додатний скінченний множник' : '');
    if (!input.reportValidity()) return;
    if (input.value) newSettings.set(row.address,{factor,signed:row.querySelector('select').value==='signed'});
  }
  if (JSON.stringify([...settings])!==JSON.stringify([...newSettings])) {
    for (const {address} of scaledParameters) latest.delete(address);
    settings.clear();
    newSettings.forEach((value,key)=>settings.set(key,value));
    clearHistory();
    renderSignals();
  }
  $('scaleDialog').close();
}
function clearHistory() {
  if (diagnostics?.monitoring && history.length) {
    diagnostics.cleared+=history.length;
    diagnostics.event('history-cleared',{count:history.length});
  }
  displayProfile=null;
  history.length = 0;
  sessionSignals.clear();
  selected.forEach((signal,address)=>sessionSignals.set(address,signal));
  trimmed = false;
  setPause(false);
  updateReadouts();
}
function setPause(on) {
  if (on) liveWindowBeforePause = $('window').value;
  else if ($('window').value==='custom') $('window').value = liveWindowBeforePause;
  frozenAt = on ? history.at(-1)?.time ?? Date.now() : null;
  liveNavigation?.reset();
  $('pause').setAttribute('aria-pressed',String(on));
  requestPlots();
}
function createSerialDiagnostics() {
  const baudRate=Number($('baud').value);
  const id=crypto.randomUUID?.() ?? Date.now()+'-'+performance.now().toFixed(3);
  const log=new SessionDiagnostics(id,{unit:$('address').valueAsNumber,
    baudRate,dataBits:8,stopBits:2,parity:'none',flowControl:'none',minSilenceMs:rtuSilence(baudRate)});
  log.profileSequence=0;
  log.cleared=0;
  log.detail=$('diagnosticFrames').checked;
  return log;
}
function newSession(mode,log=mode==='real' ? createSerialDiagnostics() : null) {
  diagnostics=log;
  if (diagnostics) {
    diagnostics.monitoring=true;
    diagnostics.event('session-open');
    diagnostics.visibilityChanged(document.visibilityState);
    if (source instanceof SerialRtu) source.diagnostics=diagnostics;
  }
  discoveredParameters=new Map();
  settings=new Map();
  session = {mode,start:Date.now(),diagnostics,controlFailures:new Map(),controlEpoch:0,device:compatibilityProfile({model:'MFC710'}),
    discovered:discoveredParameters,scales:settings,motorFormats:new Map()};
  displayProfile=null;
  sessionMode = mode;
  stopRequested=false;
  displaySettings.clear();
  for (const section of parameterGroupNodes.values()) {
    section.page=0;
    if(section.rendered) renderParameters(section);
  }
  resetPollTiming();
  resetParameterValues();
  demonstration = mode==='demo' ? {manual:false,running:false,fault:false,frequency:30,output:0,channel:1,pid:60,block:0,force:0,inputs:0} : null;
  $('arm').checked = false;
  lastGood = null;
  latest.clear();
  history.length=0;
  clearHistory();
  renderSignals();
  updateDiagnostics();
  return session;
}
function record(time,rawWords,signals,retained=[],cycle) {
  const mono=performance.now();
  const deferred=deferredPollAddresses(signals);
  const received=new Map();
  if (cycle) for (const block of cycle.blocks) if (block.words) {
    for(let i=0;i<block.words.length;i++) received.set(block.first+i,block.end);
  }
  const stamp=address=>{
    const arrival=received.get(address) ?? mono;
    return {mono:arrival,actualPeriod:cycle?.interval,time:cycle ? diagnostics.at(arrival) : time,generation:cycle?.generation,
      period:deferred.has(address) ? slowPollMaxAge : cycle?.period ?? session?.period ?? 500};
  };
  const values = new Map();
  const watched = new Map(signals.map(signal=>[signal.address,signal]));
  for (const flag of flags) watched.set(flag.address,{kind:'logic',...flag});
  for (const address of auxiliary) {
    if (rawWords.has(address)) latest.set(address,{value:rawWords.get(address),fresh:true,...stamp(address)});
    else if (!retained.includes(address) && latest.has(address)) latest.get(address).fresh = false;
  }
  for (const [address,signal] of watched) {
    if (rawWords.has(address)) {
      const value = decode(signal,rawWords.get(address));
      if (!Number.isFinite(value) || !Number.isFinite(displayValue(signal,value))) {
        if (latest.has(address)) latest.get(address).fresh=false;
        if(cycle) diagnostics.counters.invalid++;
        continue;
      }
      latest.set(address,{value,raw:rawWords.get(address),fresh:true,...stamp(address)});
      if (!flags.some(flag=>flag.address===address) || signals.some(signal=>signal.address===address)) values.set(address,value);
    } else if (!retained.includes(address) && latest.has(address)) latest.get(address).fresh = false;
  }
  if (rawWords.get(1040)===0 && $('arm').checked) {
    $('arm').checked = false;
    commandFeedback('Дозвіл команд скинуто: ПЧ вимкнув дозвіл RS (PCH.040 = 0).','bad');
  }
  if (rawWords.size) lastGood = cycle && diagnostics.lastSuccess!==undefined ? diagnostics.at(diagnostics.lastSuccess) : time;
  const point=cycle || {};
  if(cycle) {
    point.profile=measurementProfile(signals);
    point.values=values;
    const scheduled=signals.filter(s=>sampleQuality(point,s.address).quality!=='not-scheduled').length;
    diagnostics.finish(point,values.size,scheduled);
    time=diagnostics.at(point.end);
  }
  point.time=time;
  point.values=values;
  history.push(point);
  if (history.length>maxHistory) {
    if(diagnostics) diagnostics.evicted=(diagnostics.evicted || 0)+1;
    history.shift();
    trimmed = true;
  }
  updateReadouts();
  if (frozenAt===null || (trimmed && history[0].time>sharedPlot?.view?.left)) requestPlots();
}
const demoPeriod = 100;
const defaultManualPeriod = 500;
const manualPeriodLimit = 10000;
const replyMarginPerBlock = 10;
const periodRounding = 25;
let preferredManualPeriod = defaultManualPeriod;
let pollTiming = {};

function deferredPollAddresses(signals) {
  const selectedAddresses=new Set(signals.map(signal=>signal.address));
  return new Set([...slowPollAddresses,...displayIoAddresses.filter(address=>!selectedAddresses.has(address))]);
}
function pollPlan(signals,skip=[],includeSlow=false) {
  const deferred=deferredPollAddresses(signals);
  const available=address=>!skip.includes(address);
  const essential=[...auxiliary,...flags.map(flag=>flag.address)]
    .filter(address=>available(address) && !deferred.has(address));
  const known=new Set([...essential,...skip,...deferred]);
  const trend=signals.map(s=>s.address).filter(address=>!known.has(address));
  const plan=[...registerBlocks(essential),...registerBlocks(trend)];
  if (includeSlow) plan.push(...registerBlocks([...deferred].filter(available)));
  return plan;
}
function wirePeriod(blocks,baud) {
  // 8 bytes in FC03 request, 5 + 2n in the reply, 11 bits per byte in 8N2.
  return Math.ceil(blocks.reduce((ms,{count})=>ms+(13+2*count)*11*1000/baud+rtuSilence(baud),0));
}
function pollConfiguration(signals=[...selected.values()]) {
  if (session?.mode==='demo') return {key:'demo',floor:demoPeriod};
  const baud = Number($('baud').value) || 9600;
  const blocks = pollPlan(signals);
  const estimate = wirePeriod(blocks,baud)+blocks.length*replyMarginPerBlock;
  const floor = Math.max(100,Math.ceil(estimate/periodRounding)*periodRounding);
  return {key:JSON.stringify([baud,blocks]),floor};
}
function manualPollBounds(configuration=pollConfiguration()) {
  const min = configuration.floor;
  return {min,max:Math.max(manualPeriodLimit,min)};
}
function normalizeManualPeriod(value,{min,max}) {
  return Number.isFinite(value) ? Math.min(max,Math.max(min,Math.round(value))) : min;
}
function getPeriod(configuration=pollConfiguration()) {
  if ($('pollMode').value==='manual') return normalizeManualPeriod(preferredManualPeriod,manualPollBounds(configuration));
  return configuration.floor;
}
function updatePollUI() {
  const configuration = pollConfiguration();
  const manual = $('pollMode').value==='manual';
  const field = $('period');
  const {min,max} = manualPollBounds(configuration);
  field.disabled = !manual;
  field.hidden = !manual;
  $('autoPeriod').hidden = manual;
  $('manualPoll').querySelector('label').htmlFor = manual ? field.id : 'autoPeriod';
  field.min = min;
  field.max = max;
  if (manual && document.activeElement!==field) field.value = normalizeManualPeriod(preferredManualPeriod,{min,max});
  $('pollMinimum').textContent = manual ? 'Мінімум – '+min+' мс' : 'Задано – '+configuration.floor+' мс';
  const actual = configuration.key===pollTiming.key ? pollTiming.actual : undefined;
  $('pollActual').textContent = 'Фактичний інтервал – '+(actual===undefined ? '—' : Math.round(actual)+' мс');
}
function commitManualPeriod() {
  if ($('pollMode').value!=='manual') return;
  const field = $('period');
  preferredManualPeriod = normalizeManualPeriod(field.valueAsNumber,manualPollBounds());
  field.value = preferredManualPeriod;
  updatePollUI();
}
function resetPollTiming() {
  pollTiming = {};
  updatePollUI();
}
function trackPoll(configuration,ended) {
  if (configuration.key!==pollTiming.key) pollTiming = {key:configuration.key};
  pollTiming.actual = pollTiming.previous===undefined ? undefined : ended-pollTiming.previous;
  pollTiming.previous = ended;
  updatePollUI();
}
function serialAvailable() {
  return window.isSecureContext && typeof navigator.serial?.requestPort==='function';
}
const serialStages={
  availability:'Доступ до Web Serial',requestPort:'Вибір COM-порту',open:'Відкриття COM-порту (port.open())',
  streams:'Створення потоків читання й запису'
};
async function connect() {
  if (connecting || closing || session || !$('address').reportValidity()) return;
  const log=diagnostics=createSerialDiagnostics();
  const {unit,minSilenceMs,...options}=log.serial;
  log.portState='not-opened';
  log.event('connection-attempt',{secureContext:window.isSecureContext});
  connecting = true;
  updateControls();
  let port;
  let stage='availability';
  const begin=next=>{
    stage=next;
    log.event('connection-stage',{stage,result:'pending'});
    status(serialStages[stage]+'…');
    updateDiagnostics();
  };
  const complete=(fields={})=>log.event('connection-stage',{stage,result:'ok',...fields});
  try {
    begin('availability');
    if (!serialAvailable()) throw new DOMException('Відкрий файл у настільному Chrome або Edge чи відкрий сторінку через HTTPS. Перевір дозволи браузера.','NotSupportedError');
    complete();
    begin('requestPort');
    port = await navigator.serial.requestPort();
    const info=port.getInfo?.();
    complete({usbVendorId:info?.usbVendorId,usbProductId:info?.usbProductId});
    begin('open');
    await port.open(options);
    log.portState='open';
    complete();
    begin('streams');
    source = new SerialRtu(port,unit,options.baudRate,message => stopSession(message),address=>Boolean(parameterEditSpec(address)?.format));
    complete();
  } catch (error) {
    const cancelled=stage==='requestPort' && error.name==='NotFoundError';
    log.event('connection-stage',{stage,result:cancelled?'not-selected':'error',errorName:error.name,errorMessage:error.message});
    if (log.portState==='open') {
      try {
        await port.close();
        log.portState='closed';
      } catch (closeError) {
        log.portState='close-failed';
        log.event('port-close-error',{errorName:closeError.name,errorMessage:closeError.message});
      }
    }
    log.closed=true;
    status(cancelled ? 'Порт не вибрано' : serialStages[stage]+' · відмова','bad',
      cancelled ? 'Під’єднай адаптер і вибери його в діалозі браузера.' : error.name+' · '+error.message);
    updateDiagnostics();
    return;
  } finally {
    connecting = false;
    updateControls();
  }
  const current=newSession('real',log);
  status('COM-порт відкрито','','Пробне читання FC03 регістра 2006…');
  run(current);
}
async function stopSession(message) {
  if (!session) return;
  const previous = source;
  const log=session.diagnostics;
  if (log) {
    if(message) log.counters.disconnect++;
    log.event('session-close',{reason:message || 'operator'});
    log.closed=true;
    log.portState=previous ? 'closing' : 'closed';
    if (log.inFlight) {
      const {cycle,signals,words}=log.inFlight;
      cycle.reason=message ? 'disconnect' : 'session-ended';
      for (const block of cycle.blocks) if(block.result==='in-flight') block.result=cycle.reason;
      record(log.at(log.now()),words,signals,[],cycle);
      log.inFlight=null;
    }
  }
  const interrupted=queuedCommand?.requestId!==undefined ? queuedCommand : session.pendingStop || session.activeOperatorCommand;
  if (log && interrupted) log.controlEvent('operator-failed',{kind:interrupted.kind,requestId:interrupted.requestId,
    result:'disconnect',reason:message || 'Сеанс завершено оператором.',writeAttempted:Boolean(interrupted.writeAttempted),
    tx:log.lastTransaction?.tx});
  source = null;
  session = null;
  startConfirmation=null;
  if ($('startConfirmDialog').open) $('startConfirmDialog').close();
  const abandonedPlan = queuedCommand?.kind==='parameterPlan' ? queuedCommand : null;
  queuedCommand = null;
  commandBusy = false;
  wakePoll?.();
  $('arm').checked = false;
  if (message) commandFeedback('Зв’язок перервано. Звір фактичний стан ПЧ.','bad');
  closing = Boolean(previous);
  resetPollTiming();
  resetParameterValues();
  if (abandonedPlan) showPlanOutcome(abandonedPlan,abandonedPlan.value.map(({address})=>({address,status:'pending'})),new Error('Сеанс завершено до виконання плану.'));
  if (history.length) {
    if (log) {
      const end=log.now();
      history.push({cycle:log.cycle,time:log.at(end),end,reason:message?'disconnect':'session-ended',values:new Map(),profile:displayProfile?.profile});
      if (history.length>maxHistory) {history.shift();trimmed=true;log.evicted=(log.evicted || 0)+1;}
    } else record(Date.now(),new Map(),[...selected.values()]);
  }
  updateDiagnostics();
  latest.forEach(reading=>{ reading.fresh = false; });
  updateReadouts();
  status(message || (previous ? 'Відключено' : 'Демо зупинено'),message ? 'bad' : '');
  let closeError;
  try {
    if (previous) await previous.close();
    if (log) log.portState='closed';
  } catch (error) {
    closeError = error;
    if (log) {
      log.portState='close-failed';
      log.event('port-close-error',{errorName:error.name,errorMessage:error.message});
    }
  } finally {
    closing = false;
    updateControls();
    if (log) updateDiagnostics();
    if (closeError && !message) status('COM-порт закрито з помилкою','bad',closeError.message);
  }
}
function demoWords(elapsed,signals) {
  const t = elapsed%36;
  const words = new Map();
  const sim = demonstration;
  if (!sim?.manual && t>=17 && t<20) return words;
  const running = sim?.manual ? sim.running : t>=3 && t<31;
  const target = sim?.manual ? (running ? sim.frequency : 0) : running ? 43 : 0;
  const ramp = Math.max(0,Math.min(1,(t-3)/7,(34-t)/3));
  if (sim?.manual) sim.output += Math.max(-3,Math.min(3,target-sim.output));
  const frequency = sim?.manual ? sim.output : ramp*(43+Math.sin(t*.7)*1.8);
  const current = Math.abs(frequency)/3;
  const feedback = 60-Math.cos(t*.25)*11;
  const fault = Number(Boolean(sim?.fault));
  const digit = value => Math.round(value*10)/10;
  const block = sim?.block ?? 0;
  const pid = sim?.pid ?? 60;
  const voltage = digit(Math.abs(frequency)*8);
  const reference=sim?.manual ? sim.frequency : target;
  const rsReference=Math.round(reference*10)&0xffff;
  const known = new Map([[40005,reference],[40004,digit(frequency)],[40008,voltage],[40007,digit(current)],[40030,pid],[40031,digit(feedback)],
    [1001,Number(running)],[1002,Number(t>11 && t<27)],[1003,0],[1004,0],[1005,0],[1006,1],
    [1040,1],[1061,Number(running)],[1062,1-fault],[1063,fault],[1065,Number(t>26 && t<29)],
    [1073,Number(Boolean(block))],[1081,Number(running)],[1082,1-fault],[1083,fault],[1084,0],
    [1134,Math.round(feedback*10)],[1135,450],[1136,320],[40043,Math.round(Math.abs(frequency)*20)],[40044,Math.round(current*40)],
    [1189,500],[1206,fault?5:0],[1207,0],[2000,(running?0x8000:0)|block|(sim?.force ?? 0)],
    [1139,rsReference],[2001,rsReference],[2002,Math.round(pid*10)],[2003,sim?.inputs ?? 0],
    [2004,0x3000|(sim?.channel ?? 1)],[2005,0x10],[2006,Number(running)|(block?4:0)|(frequency<0?0x4000:0)],
    [41020,0],[42001,384],[42004,32],[42005,32],
    [1156,Math.round(voltage*2.5)],
    [1151,Math.round(Math.abs(frequency)*20)],[1152,Math.round(current*40)],[1158,Math.round(pid*10)],[1160,Math.round(feedback*10)]]);
  if (sim?.inputs&0x8000) for (let i=0;i<6;i++) known.set(1001+i,(sim.inputs>>i)&1);
  for (const address of [...signals.map(signal=>signal.address),...flags.map(flag=>flag.address),...auxiliary]) {
    if (known.has(address)) words.set(address,known.get(address));
  }
  return words;
}
function commandFeedback(message,tone='') {
  const result=$('commandResult');
  if (result.textContent!==message) {
    result.textContent=message;
    result.scrollTop=0;
  }
  result.dataset.tone=tone;
}
function waitForPoll(ms) {
  if (ms<=0 || queuedCommand) return Promise.resolve();
  return new Promise(resolve => {
    const finish = () => {
      cancel();
      wakePoll = null;
      resolve();
    };
    const cancel=source instanceof SerialRtu ? source.scheduleTimer(finish,ms) : pageTimer(finish,ms);
    wakePoll = finish;
  });
}
function requestCommand(kind,value) {
  const clickedAt=performance.now();
  updateControls();
  if(kind==='stop' && parameterBatchActive && !$('stopDrive').disabled){
    stopRequested=true;
    session.pendingStop=operatorCommand('stop',undefined,clickedAt);
    parameterBatchCancelled=true;
    commandFeedback('Стоп очікує завершення поточної транзакції.');
    updateControls();
    wakePoll?.();
    return;
  }
  if (!session || commandBusy) return;
  const button = {start:'startDrive',stop:'stopDrive',reset:'resetFault',frequency:'setFrequency',pid:'setPid',
    channel:'switchChannel',block:'setBlock',unblock:'clearBlock',force:'applyForce',inputs:'applyInputs',restore:'restoreInputs'}[kind];
  if ($(button).disabled) return;
  if (kind==='start') {
    const dialog=$('startConfirmDialog');
    if (dialog.open) return;
    session.diagnostics?.checkClock();
    const sourceWord=currentWord(2004);
    let value=null;
    let prompt=session.mode==='demo' ? 'Імітувати пуск насоса?' :
      'Подати ПУСК на MFC710 (адреса '+$('address').value+')? Переконайся, що механізм готовий до пуску.';
    if (session.mode==='real' && (sourceWord&0x2000)) {
      if (sourceWord&0xc000) return commandFeedback('Пуск скасовано: діє постійна частота або аварійне завдання.','bad');
      const scale=speedScale(currentWord(41020));
      if (!scale) return commandFeedback('Пуск очікує зчитування режиму ПЧ для визначення одиниць завдання.','bad');
      const field=$('frequency');
      if (!field.valueAsNumber) return commandFeedback('Перед пуском задай ненульове завдання RS і натисни «Передати завдання».','bad');
      if (!field.reportValidity()) return;
      const requested=field.valueAsNumber*Number($('direction').value);
      value={scale,word:Math.round(requested*scale)};
      prompt+=' Завдання RS: '+numberText(Math.abs(requested))+' '+(scale===10 ? 'Гц' : 'об/хв')+
        (requested<0 ? ', вліво.' : ', вправо.');
    }
    startConfirmation={session,clickedAt,value,generation:session.diagnostics?.generation,controlEpoch:session.controlEpoch};
    $('startConfirmText').textContent=prompt;
    dialog.showModal();
    return;
  }
  if (kind==='reset' && !window.confirm(session.mode==='demo' ? 'Скинути імітовану аварію?' :
    'Скинути аварію MFC710? Підтвердь, що причину усунено й команду пуску знято.')) return;
  const confirmation = {
    force:'Змінити джерела примусового керування RS? Перевір, що штатна команда пуску знята.',
    inputs:'Імітувати стани DI? Фізичні сигнали на входах будуть ігноруватися, доки не повернеш фізичні DI.',
    unblock:'Зняти RS-блокування? Підтвердь, що штатні команди пуску зняті.'
  }[kind];
  if (confirmation && !window.confirm(confirmation)) return;
  enqueueOperatorCommand(kind,value,clickedAt);
}
function enqueueOperatorCommand(kind,value,clickedAt) {
  queuedCommand = operatorCommand(kind,value,clickedAt);
  commandBusy = true;
  commandFeedback('Перевірка дозволів і стану…');
  updateControls();
  wakePoll?.();
}
function operatorCommand(kind,value,clickedAt) {
  const log=session.diagnostics;
  log?.checkClock();
  const event=log?.controlEvent('operator-queued',{kind,clickedAt});
  return {kind,value,clickedAt,queuedAt:event?.mono,requestId:event?.seq,generation:log?.generation,controlEpoch:session.controlEpoch};
}
async function executeDriveCommand(transport,{kind,value},stillPermitted,onWrite) {
  const log=session?.diagnostics;
  log?.checkClock();
  let checkedAt=log?.now(),checkedGeneration=log?.generation;
  const [startSignal,,,rsPermission] = await transport.read(1037,4);
  const [sourceWord,pidSource,modeWord] = await transport.read(2004,3);
  const [controlWord] = await transport.read(2000,2);
  const [running,ready,fault] = await transport.read(1061,3);
  const check = (condition,message) => {
    if (!condition) throw new RtuError('interlock',message);
  };
  const write = async (address,word) => {
    check(stillPermitted(),'Дозвіл із браузера знято або сеанс перервано');
    await transport.writeVerified(address,word,()=>{
      check(stillPermitted(),'Дозвіл із браузера знято або сеанс перервано');
      if (log) {
        log.checkClock();
        check(log.generation===checkedGeneration && log.now()-checkedAt<=commandMaxAge,
          'Перерва після перевірки стану ПЧ. Повтори зчитування перед командою.');
      }
      onWrite();
    });
  };
  if (!rsPermission) throw new RtuError('rs-denied','ПЧ не дозволяє керування RS (PCH.040)');
  const stopped = running===0 && !(modeWord&1);
  const noStart = stopped && startSignal===0 && !(controlWord&0x8000);
  if (kind==='parameter') {
    const spec = parameterEditSpec(value.address);
    check(spec?.format,'Параметр доступний лише для читання');
    check(noStart,'Зупини ПЧ та зніми всі команди пуску');
    const [overrides] = await transport.read(2003,1);
    check(overrides!==undefined && !(overrides&0x8000),'Спочатку поверни фізичні DI');
    const dependencies = new Map(value.guards);
    const word = encodeParameter(spec,value.input,address=>dependencies.get(address));
    check(word!==undefined,'Значення поза допустимим діапазоном або кроком');
    check(spec.group!==6 || dependencies.get(plcEnableAddress)===0,'Неповний план: потрібна перевірка вимкненого ПЛК.');
    await verifyWords(value.guards,async address=>{
      check(stillPermitted(),'Дозвіл із браузера знято або сеанс перервано');
      return (await transport.read(address,1))[0];
    });
    const [actual] = await transport.read(spec.address,1);
    if (actual!==value.expected) {
      parameterValues.set(spec.address,{word:actual});
      refreshParameterRows();
      throw new RtuError('interlock','Параметр '+spec.id+' вже змінився. Звір поточне значення та повтори дію.');
    }
    check(word===value.word,'Значення відрізняється від підтвердженого плану.');
    log?.checkClock();
    checkedAt=log?.now();
    checkedGeneration=log?.generation;
    const [startAgain,,,permissionAgain] = await transport.read(1037,4);
    const [modeAgain] = await transport.read(2006,1);
    if (!permissionAgain) throw new RtuError('rs-denied','ПЧ вимкнув дозвіл RS (PCH.040)');
    const [controlAgain,,,overridesAgain] = await transport.read(2000,4);
    const [runningAgain] = await transport.read(1061,1);
    check(runningAgain===0 && startAgain===0 && Number.isInteger(modeAgain) && !(modeAgain&1) &&
      Number.isInteger(controlAgain) && !(controlAgain&0x8000) && Number.isInteger(overridesAgain) && !(overridesAgain&0x8000),
      'Стан привода змінився. Зупини ПЧ, зніми команду пуску та поверни фізичні DI.');
    await write(spec.address,word);
    parameterValues.set(spec.address,{word});
    parameterDrafts.delete(spec.address);
    const row = parameterRowNodes.get(spec.address);
    if (row?.input) row.input.value = '';
    refreshParameterRows();
    return 'Параметр '+spec.id+' записано й підтверджено читанням.';
  }
  if (kind==='frequency') {
    const [operationMode] = await transport.read(41020,1);
    const scale = speedScale(operationMode);
    check(scale>0,'Режим ПЧ для завдання не визначено');
    check((sourceWord&0x2000) && !(sourceWord&0xc000),'RS має бути діючим джерелом частоти');
    const [limit] = scale===10 ? await transport.read(1189,1) : [5000];
    const ceiling = Math.min(5000,limit);
    const unit = scale===10 ? 'Гц' : 'об/хв';
    const raw = Math.round(value*scale);
    check(Number.isFinite(value) && Math.abs(value*scale-raw)<1e-7 && limit>0 && Math.abs(raw)<=ceiling,
      'Допустимий модуль завдання: до '+numberText(ceiling/scale)+' '+unit+'; крок '+numberText(1/scale));
    if (raw!==0 && !stopped) check((raw<0)===Boolean(modeWord&0x4000),'Зміна напрямку доступна після зупинки');
    await write(2001,raw&0xffff);
    return 'Завдання RS підтверджено читанням: '+numberText(raw/scale)+' '+unit+'.';
  }
  if (kind==='pid') {
    check(pidSource&0x10,'RS не є активним джерелом завдання ПІД (2.60)');
    const raw = Math.round(value*10);
    check(Number.isFinite(value) && Math.abs(value*10-raw)<1e-7 && raw>=0 && raw<=1000,'Введи 0–100 % із кроком 0,1 %');
    await write(2002,raw);
    return 'Задатчик ПІД підтверджено читанням: '+numberText(raw/10)+' %.';
  }
  if (kind==='channel') {
    check(noStart,'Перемикання A/B доступне після зупинки й зняття команди пуску');
    const [pointer] = await transport.read(42001,1);
    const [startA,startB] = await transport.read(42004,2);
    const [inputOverride] = await transport.read(2003,1);
    check(!(inputOverride&0x8000),'Поверни фізичні DI перед перемиканням A/B');
    check(abReady(pointer,startA,startB),'Потрібні 2.1 → PCH.384–447 та 2.4 = 2.5 = 032');
    check((sourceWord&3)===1 || (sourceWord&3)===2,'Активний канал A/B невідомий');
    const next = (sourceWord&3)===1 ? 1 : 0;
    await write(1000+pointer,next);
    const [actual] = await transport.read(2004,1);
    return (actual&3)===(next ? 2 : 1) ? 'Активний канал '+(next?'B':'A')+' підтверджено.' :
      'Канал задано. Перевір фактичний канал A/B у стані ПЧ.';
  }
  if (kind==='block') {
    check([0x1000,0x2000,0x4000].includes(value),'Невідомий спосіб блокування');
    await write(2000,(controlWord&~(blockMask|0x8000))|value);
    return 'RS-блокування підтверджено читанням.';
  }
  if (kind==='unblock') {
    check(stopped,'Перед зняттям RS-блокування дочекайся повної зупинки ПЧ');
    check(noStart,'Команда пуску ще активна (PCH.037 або RS START). Зніми її з активного джерела.');
    const [overrides] = await transport.read(2003,1);
    check(!(overrides&0x8000),'Спочатку поверни фізичні DI');
    await write(2000,controlWord&~blockMask);
    return 'RS-блокування знято.';
  }
  if (kind==='force') {
    check(noStart,'Примусове керування можна змінити після зупинки та зняття команди пуску');
    check(Number.isInteger(value) && value>=0 && value<=forceMask && !(value&~forceMask),'Некоректна маска примусового керування');
    if ((controlWord&0x40) && !(value&0x40) && !(controlWord&blockMask)) {
      const channel = sourceWord&3;
      check(channel===1 || channel===2,'Активний канал A/B невідомий');
      const [configuredStart] = await transport.read(channel===1 ? 42004 : 42005,1);
      check(configuredStart===32,'Спочатку заблокуй ПЧ через RS, перш ніж повертати зовнішнє джерело пуску');
    }
    await write(2000,(controlWord&~forceMask)|value);
    return 'Примусове керування підтверджено читанням.';
  }
  if (kind==='inputs' || kind==='restore') {
    const [blocked] = await transport.read(1073,1);
    check(stopped && !(controlWord&0x8000) && (controlWord&blockMask) && Boolean(blocked),
      'Спочатку заблокуй ПЧ через RS і дочекайся зупинки');
    check(kind==='restore' || Number.isInteger(value) && value>=0 && value<=63,'Некоректна маска DI');
    await write(2003,kind==='restore' ? 0 : 0x8000|value);
    return kind==='restore' ? 'Повернуто фізичні DI.' : 'Імітація DI активна.';
  }
  if (kind==='reset') {
    check(fault!==0,'ПЧ не сигналізує активну аварію');
    check(running===0 && !(modeWord&1) && startSignal===0 && !(controlWord&0x8000),
      'Зніми команду пуску й дочекайся зупинки ПЧ');
    const cleared = controlWord&~2;
    await write(2000,cleared);
    await write(2000,cleared|2);
    await write(2000,cleared);
    return 'Імпульс скидання підтверджено. Перевір стан «Аварія».';
  }
  check((sourceWord&0x1000)!==0,'RS не є активним джерелом Пуск/Стоп');
  if (kind==='stop') {
    await write(2000,controlWord&~0x8000);
    return controlWord&blockMask ?
      'RS-команду пуску знято. RS-блокування активне. Після зупинки натисни «Зняти RS-блокування».' :
      'RS-команду пуску знято. Фактичну зупинку перевір за станом «Робота».';
  }
  check(kind==='start','Невідома команда');
  check(running===0 && ready!==0 && fault===0 && !(modeWord&13),
    'ПЧ має бути зупинений, готовий і без активної аварії чи блокування');
  check(!(controlWord&0xf002),'На ПЧ є збережена команда Пуск, блокування або активний біт скидання');
  const [overrides] = await transport.read(2003,1);
  check(Number.isInteger(overrides) && !(overrides&0x8000),'Перед пуском поверни фізичні DI');
  const [blocked] = await transport.read(1073,1);
  check(blocked===0,'ПЧ сигналізує блокування або стан PCH.073 невідомий');
  check(Boolean(value)===Boolean(sourceWord&0x2000),'Пуск скасовано: джерело завдання змінилося. Підтвердь пуск повторно.');
  if (value) {
    check(!(sourceWord&0xc000),'Пуск скасовано: діє постійна частота або аварійне завдання.');
    const [operationMode] = await transport.read(41020,1);
    check(speedScale(operationMode)===value.scale,'Пуск скасовано: одиниці завдання ПЧ змінилися. Перевір завдання.');
    const [reference] = await transport.read(2001,1);
    check(registerWord(reference),'Пуск скасовано: не вдалося прочитати завдання RS.');
    check(signed(reference)!==0,'Перед пуском задай ненульове завдання RS і натисни «Передати завдання».');
    check(signed(reference)===value.word,'Пуск скасовано: завдання або напрямок у ПЧ відрізняються від введених. Натисни «Передати завдання» і повтори пуск.');
  }
  await write(2000,controlWord|0x8000);
  return 'Команду «Пуск» підтверджено читанням. Перевір стан «Робота».';
}
function showPlanOutcome(command,results,failure) {
  const label = {confirmed:'Підтверджено',rejected:'Відхилено',pending:'Не виконано',unknown:'Результат невідомий'};
  const list = $('parameterOutcome');
  list.replaceChildren(...results.map(({address,status},i)=>{
    const item = document.createElement('li');
    const step = command.value[i];
    item.textContent = parameterCatalog.get(address).id+' · '+step.expected+' → '+step.word+' · '+label[status];
    return item;
  }));
  const count = results.filter(row=>row.status==='confirmed').length;
  showParameterProgress('Запис',results.filter(row=>row.status!=='pending').length,results.length);
  parameterFeedback('Підтверджено '+count+' із '+results.length+'. '+(failure?.message || 'План виконано.'),failure ? 'bad' : 'good');
}
async function handleParameterPlan(current,transport,command,checkpoint) {
  const permitted = () => session===current && $('arm').checked && !parameterBatchCancelled;
  const checkedTransport={
    read:(...args)=>{
      if(!permitted()) throw new RtuError('interlock','Пакет зупинено.');
      return transport.read(...args);
    },
    writeVerified:(...args)=>transport.writeVerified(...args)
  };
  try {
    const {results,failure} = await executeParameterPlan(command.value,{
      permitted,checkpoint,
      read:async address=>(await checkedTransport.read(address,1))[0],
      verifyTarget:command.restore ? ()=>verifyRestoreTarget(checkedTransport,command.restore) : undefined,
      execute:(value,onSend)=>executeDriveCommand(checkedTransport,{kind:'parameter',value},permitted,onSend),
      onProgress:i=>{
        showParameterProgress('Запис',i,command.value.length);
        parameterFeedback('Крок '+(i+1)+' із '+command.value.length+' · '+parameterCatalog.get(command.value[i].address).id);
      }
    });
    if (session && session!==current) return;
    if (failure?.code==='rs-denied' || failure?.writeRejected || results.some(row=>row.status==='unknown')) $('arm').checked = false;
    for (const row of results) if (row.status==='unknown' || row.status==='rejected') parameterValues.delete(row.address);
    if (failure?.code==='io' && session===current) await stopSession(failure.message);
    if (session && session!==current) return;
    current.diagnostics?.event('parameter-plan',{counts:results.reduce((counts,row)=>{counts[row.status]=(counts[row.status] || 0)+1;return counts;},{}),reason:failure?.message});
    showPlanOutcome(command,results,failure);
    refreshParameterRows();
  } finally {
    if (session===current) {
      if(stopRequested) queuedCommand=current.pendingStop;
      current.pendingStop=null;
      commandBusy=stopRequested;
      stopRequested=false;
      parameterBatchActive = parameterBatchCancelled = false;
      updateControls();
    }
  }
}
async function handleCommand(current,transport,checkpoint) {
  const command = queuedCommand;
  queuedCommand = null;
  let writeAttempted = false;
  if (command.kind==='parameterPlan') return handleParameterPlan(current,transport,command,checkpoint);
  const log=current.diagnostics;
  const {kind,clickedAt,queuedAt,requestId,generation,controlEpoch}=command;
  current.activeOperatorCommand=command;
  const checkCommandAge=()=>{
    if (!log || queuedAt===undefined) return;
    log.checkClock();
    if (log.generation!==generation || log.now()-queuedAt>commandMaxAge)
      throw new RtuError('interlock','Команду прострочено. Перевір стан ПЧ і повтори дію.');
    if (current.controlEpoch!==controlEpoch)
      throw new RtuError('interlock','Команду скасовано: після натискання втрачено актуальний стан ПЧ. Повтори дію.');
  };
  const feedback = commandFeedback;
  try {
    const stillPermitted = () => session===current && (command.kind==='stop' || $('arm').checked);
    if (!stillPermitted()) throw new RtuError('interlock','Дозвіл із браузера знято або сеанс перервано.');
    checkCommandAge();
    let result;
    if (current.mode==='demo') {
      const sim = demonstration;
      sim.manual = true;
      if (command.kind==='start') sim.running = true;
      if (command.kind==='stop') sim.running = false;
      if (command.kind==='frequency') sim.frequency = command.value;
      if (command.kind==='reset') sim.fault = false;
      if (command.kind==='pid') sim.pid = command.value;
      if (command.kind==='channel') sim.channel = sim.channel===1 ? 2 : 1;
      if (command.kind==='block') Object.assign(sim,{running:false,block:command.value});
      if (command.kind==='unblock') sim.block = 0;
      if (command.kind==='force') sim.force = command.value;
      if (command.kind==='inputs') sim.inputs = 0x8000|command.value;
      if (command.kind==='restore') sim.inputs = 0;
      result = command.kind==='stop' && sim.block ? 'Демо: команду пуску знято, RS-блокування активне.' :
        command.kind==='unblock' ? 'Демо: RS-блокування знято.' : 'Команду виконано в деморежимі.';
    } else {
      // The serialized FC03 preflight is authoritative; the older UI snapshot can age while the command waits.
      result = await executeDriveCommand(transport,command,stillPermitted,()=>{
        checkCommandAge();
        writeAttempted = command.writeAttempted = true;
        if (log && requestId!==undefined) log.controlEvent('operator-send',{kind,requestId,
          clickedMs:log.now()-clickedAt,queuedMs:log.now()-queuedAt,tx:log.tx+1});
      });
      if (log && requestId!==undefined) log.controlEvent('operator-confirmed',{kind,requestId,
        clickedMs:log.now()-clickedAt,elapsedMs:log.now()-queuedAt,tx:log.lastTransaction?.tx});
    }
    if (session===current) {
      feedback(result,'good');
      if (command.kind==='force') showForceSelection(command.value);
    }
  } catch (error) {
    if (session!==current) return;
    const refused = error.code==='interlock' || error.code==='rs-denied';
    if (error.code==='rs-denied' || (!refused && writeAttempted)) $('arm').checked = false;
    const message = refused ? error.message : writeAttempted ?
      'Дозвіл команд скинуто: запис не підтверджено. '+error.message+'. Звір стан ПЧ перед повторенням.' :
      'Запис не виконувався: перевірка стану ПЧ не вдалася. '+error.message;
    log?.controlEvent('operator-failed',{kind,requestId,result:error.code,reason:error.message,writeAttempted,tx:log.lastTransaction?.tx});
    current.activeOperatorCommand=null;
    if (error.code==='io' || error.code==='closed') await stopSession(error.message);
    feedback(message,'bad');
  } finally {
    current.activeOperatorCommand=null;
    if (session===current) {
      commandBusy = false;
      updateControls();
    }
  }
}
async function pollOnce(current,transport) {
  const log=current.diagnostics;
  const start = performance.now();
  const signals = [...selected.values()];
  const configuration = pollConfiguration(signals);
  let words = new Map();
  let retained = [];
  let cycle;
  let ioError;
  if (current.mode==='demo') {
    words = demoWords((Date.now()-current.start)/1000,signals);
    status(words.size ? 'Демо · симуляція' : 'Демо · втрата зв’язку','demo',
      words.size ? 'Сценарій насоса, дані змодельовано.' : 'Симульований тайм-аут відповіді.');
  } else {
    current.period=getPeriod(configuration);
    if (log.retry) {log.isolation.reset();log.probe=true;log.retry=false;log.event('recheck-addresses');}
    cycle=log.begin(current.period);
    const slowDue=start>=(current.nextSlowRead ?? 0);
    if (slowDue) current.nextSlowRead=start+slowPollMaxAge;
    const deferred=deferredPollAddresses(signals);
    const result=await collectPoll(log,cycle,transport,skip=>pollPlan(signals,skip,slowDue),signals,()=>session===current,
      ()=>stopRequested,block=>{
        if (block.phase==='probe') return;
        let updated=false, failed=false;
        for (let address=block.first;address<block.first+block.count;address++) {
          const critical=fastControlWords.has(address);
          if (!critical && !frequencyControlWords.has(address)) continue;
          updated=true;
          const word=block.words?.[address-block.first];
          if (Number.isInteger(word) && word>=0 && word<=65535) {
            current.controlFailures.delete(address);
            latest.set(address,{raw:word,value:word,fresh:true,mono:block.end,time:log.at(block.end),
              period:deferred.has(address) ? slowPollMaxAge : cycle.period,
              actualPeriod:cycle.interval,generation:cycle.generation});
          } else {
            if (latest.has(address)) latest.get(address).fresh=false;
            current.controlFailures.set(address,block);
            failed ||= critical;
          }
        }
        if (failed) current.controlEpoch++;
        if (updated) updateControls(false);
      },range=>Boolean(queuedCommand && (!range || deferred.has(range.first))));
    if (session!==current) return;
    words=result.words;
    ioError=result.ioError;
    const controlRead=words.has(1040) && words.has(2006);
    retained=[...deferred].filter(address=>(controlRead || frequencyControlWords.has(address)) &&
      [undefined,'not-scheduled'].includes(sampleBlock(cycle,address)?.result));
    if (cycle.reason==='consecutive-errors' || ioError) current.controlEpoch++;
  }
  const ended = performance.now();
  record(log ? log.at(ended) : Date.now(),words,signals,retained,cycle);
  if (log) {
    log.inFlight=null;
    const {valid,scheduled,answered}=log.summary;
    const complete=valid>0 && valid===scheduled && cycle.blocks.every(b=>['ok','not-scheduled'].includes(b.result));
    const probe=log.probe && cycle.blocks.find(b=>b.phase==='probe');
    status(complete ? 'Обмін повний' :
      answered ? 'Вузол відповідає · неповні дані' : 'Немає підтвердженої відповіді',complete ? 'good' : 'bad',
      probe ? 'Порт відкритий · вузол '+log.serial.unit+' · '+log.serial.baudRate+' біт/с 8N2 · FC03 @'+probe.first+' · '+probe.result :
        'Канали '+valid+' із '+scheduled+' · відсутні '+(scheduled-valid));
    updateDiagnostics();
    if (ioError) return stopSession(ioError.message);
  }
  if (configuration.key===pollConfiguration().key) trackPoll(configuration,log ? start : ended);
  current.nextMonitor=start+getPeriod(configuration);
  return start;
}
async function run(current) {
  const transport = source;
  const log=current.diagnostics;
  while (session===current) {
    if (queuedCommand) {
      const kind=queuedCommand.kind;
      if(log) { log.phase='command'; log.event('command-start',{kind:queuedCommand.kind}); }
      try {
        await handleCommand(current,transport,async()=>{
          if(!stopRequested && performance.now()>=(current.nextMonitor ?? 0)){
            await pollOnce(current,transport);
            if(log) log.phase='command';
          }
        });
      }
      finally { if(log) { log.event('command-end');log.phase='idle'; } }
      if (kind==='parameterPlan') current.nextSlowRead = 0;
    }
    if (session!==current) return;
    if(queuedCommand) continue;
    const start=await pollOnce(current,transport);
    if(session!==current) return;
    const configuration=pollConfiguration();
    if (current.mode==='real' && !queuedCommand) {
      const deadline = start+getPeriod(configuration);
      for (let step=0;step<4 && session===current && !queuedCommand;step++) {
        log.phase='service';
        if (pendingParameterAddress!==undefined && parameterReadQueue.length) await readParameterStep(current,transport);
        else if (parameterMapJob) await readParameterMapStep(current,transport);
        else if (parameterReadQueue.length) await readParameterStep(current,transport);
        else if (parameterGroupScan) await readParameterGroupStep(current,transport);
        else break;
        if (performance.now()+20>=deadline) break;
      }
      if (session!==current) return;
    }
    if(log) log.phase='idle';
    await waitForPoll(Math.max(0,getPeriod()-(performance.now()-start)));
  }
}
let discoveredParameters = new Map();
function discoverParameter(address){
  if(parameterCatalog.has(address) || discoveredParameters.has(address)) return;
  const group=Math.floor((address-40000)/1000),index=address%1000;
  discoveredParameters.set(address,{group,index,address,id:group+'.'+index,name:'Регістр '+address,confirmation:'raw'});
}
const parameterValues = new Map();
const parameterRowNodes = new Map();
let parameterReadQueue = [];
let parameterReadGeneration = 0;
let pendingParameterAddress;
let parameterGroupScan = null;
const parameterDrafts = new Map();
const parameterGroupNodes = new Map();
const activeMotorAddress = 40060;
const motorFormatAddresses = new Set([41001,41003]);
let motorFormatReview = null;
let parameterBatchCancelled = false;
let parameterBatchActive = false;
let reviewedParameterPlan = null;
const parameterPageSize = 20;
function parameterPchText(word,label) {
  const source = catalog[word];
  return source ? source.code+' · '+(label || source.name) : word+' · код джерела';
}
function parameterWordIndex(map) {
  return new Map(map.parameters.map(({address,word})=>[address,word]));
}
function parameterText(spec,word,readWord=address=>parameterValues.get(address)?.word,firmware=readWord(firmwareAddress)) {
  if (word===undefined) return '—';
  if(spec?.address===41067 && word===3200){
    if(firmware>=1263) return '320 с · безперервне гальмування DC';
    if(firmware==null) return '320 с · значення залежить від ПЗ (1.67)';
  }
  const form = spec?.displayFormat || spec?.format;
  if (form?.options) return form.options[word] ? word+' · '+form.options[word] : word+' · нерозпізнаний код';
  const quantity = (value,unit='')=>numberText(value)+(unit ? ' '+unit : '');
  if (form?.divisor) return quantity(physicalWord(form,word),form.unit);
  switch (form?.kind) {
    case 'pch': return parameterPchText(word,spec.format?.options?.[word]);
    case 'group0': {
      const source = parameterCatalog.get(40000+word);
      return source ? source.id+' · '+source.name : word+' · код параметра групи 0';
    }
    case 'mask': {
      const active = Array.from({length:form.width},(_,i)=>i)
        .filter(i=>word&(1<<i)).map(i=>form.prefix+(i+1));
      return active.length ? active.join(', ') : 'Усі вимкнені';
    }
    case 'hex': return '0x'+word.toString(16).toUpperCase().padStart(4,'0')+' · слово керування';
    case 'version': return (word/100).toFixed(2);
    case 'fault': return word===0 ? '0 · немає аварії' : word+' · '+(eventDescriptions[word] || 'код аварії');
    case 'code': return word+' · код';
    case 'unknownScale': return word+' · сире слово (одиниця після перерахунку: '+form.unit+')';
    case 'panel': {
      const unit = parameterPanelUnits[readWord(form.unitIndex)];
      const precision = readWord(form.unitIndex+1);
      return unit!==undefined && precision>=0 && precision<=3 ? quantity(signed(word)/10**precision,unit)
        : word+' · відсутні налаштування одиниці або точності';
    }
    case 'rsReference': {
      const mode = readWord(41020);
      if (mode===0 || mode===1) return quantity(signed(word)/10,'Гц');
      if (mode===2 || mode===3) return quantity(signed(word),'об/хв');
      return word+' · потрібен режим керування 1.20';
    }
    case 'plcInput': {
      const port = plcPortContext(spec,readWord);
      if (port.role==='unknown') return word+' · '+port.reason;
      if (port.role==='pch') return parameterPchText(word);
      if (port.role==='literal') return word+' · числова константа '+port.letter;
      return word+' · вхід не використовується';
    }
  }
  if (spec?.group===0) {
    const signal = scaledParameters.find(item=>item.address===spec.address);
    const unit = signal && physicalDisplayUnit(signal);
    if (unit) return quantity(displayValue(signal,decode(signal,word)),unit);
    if (signal?.unit) return word+' · сире слово (одиниця після перерахунку: '+signal.unit+')';
  }
  return word+' · сире слово';
}
function parameterFeedback(message,tone='') {
  $('parameterStatus').textContent = message;
  $('parameterStatus').dataset.tone = tone;
}
function showParameterProgress(operation,done,total) {
  const bar = $('parameterProgressBar');
  bar.max = total;
  bar.value = done;
  $('parameterProgressText').textContent = operation+' · '+Math.floor(done*100/total)+'% · '+done+' із '+total+' рег.';
  $('parameterProgress').classList.add('has-progress');
}
function parameterEditSpec(address) {
  return session?.motorFormats.get(address)?.spec ?? parameterCatalog.get(address);
}
function reviewMotorFormat(spec) {
  if (session?.mode!=='real' || commandBusy) return;
  const word=cachedParameterWord(spec.address), motor=cachedParameterWord(activeMotorAddress);
  if (!Number.isInteger(word) || !Number.isInteger(motor))
    return parameterFeedback('Зчитай параметри сторінки й поточний номер двигуна перед звіркою масштабу.','bad');
  motorFormatReview={session,spec,word,motor};
  $('motorFormatTitle').textContent=spec.id+' · '+spec.name;
  $('motorFormatInfo').textContent='Активний двигун '+motor+' · сире слово '+word+' · '+spec.displayFormat.unit;
  $('motorFormatForm').reset();
  $('motorFormatError').textContent='';
  $('motorFormatDialog').showModal();
}
function confirmMotorFormat() {
  const review=motorFormatReview;
  if (!review || session!==review.session || commandBusy || cachedParameterWord(review.spec.address)!==review.word ||
      cachedParameterWord(activeMotorAddress)!==review.motor) {
    $('motorFormatError').textContent='Значення або сеанс змінилися. Закрий вікно та повтори зчитування.';
    return;
  }
  const {spec,word,motor}=review;
  const format=motorRatingFormat(word,$('motorFormatShown').value.trim(),$('motorFormatRated').value.trim(),spec.displayFormat.unit);
  if (!format) {
    $('motorFormatError').textContent='Потрібен ненульовий показ OP‑11, що відповідає сирому слову, і номінал самого перетворювача.';
    return;
  }
  parameterDrafts.delete(spec.address);
  session.motorFormats.set(spec.address,{spec:{...spec,format,displayFormat:undefined},motor});
  $('motorFormatDialog').close();
  renderParameters(parameterGroupNodes.get(spec.group));
  parameterRowNodes.get(spec.address)?.input?.focus();
  parameterFeedback('Масштаб '+spec.id+' звірено. Межа запису '+numberText(format.max)+' '+format.unit+'.','good');
}
function selectedParameterGroup(group) {
  return [...parameterCatalog.values(),...discoveredParameters.values()].filter(spec=>spec.group===group).sort((a,b)=>a.index-b.index);
}
function visibleParameters(section) {
  const {group,page} = section;
  return selectedParameterGroup(group).slice(page*parameterPageSize,(page+1)*parameterPageSize);
}
function parameterIdle() {
  const mode = currentWord(2006), control = currentWord(2000), overrides = currentWord(2003);
  return currentWord(1037)===0 && currentWord(1061)===0 && mode!==undefined && !(mode&1) &&
    control!==undefined && !(control&0x8000) && overrides!==undefined && !(overrides&0x8000);
}
function canWriteParameters() {
  return session?.mode==='real' && !commandBusy && !parameterMapJob && !parameterGroupScan &&
    $('arm').checked && Boolean(currentWord(1040)) && parameterIdle();
}
function updateParameterControls() {
  const canRead = session?.mode==='real' && !commandBusy;
  for (const {read,scan} of parameterGroupNodes.values()) {
    read.disabled = !canRead;
    scan.disabled = !canRead || Boolean(parameterGroupScan || parameterMapJob);
  }
  $('stopParameterScan').disabled = !parameterGroupScan;
  $('stopParameterScan').hidden = !parameterGroupScan;
  const writable = canWriteParameters();
  $('writeAllParameters').disabled = !writable || !parameterDrafts.size;
  updateParameterMapControls();
  $('cancelParameterBatch').disabled = !parameterBatchActive || parameterBatchCancelled;
  $('cancelParameterBatch').hidden = !parameterBatchActive;
  $('parameterDraftCount').textContent = parameterDrafts.size ? 'Змінено: '+parameterDrafts.size : '';
  for (const [address,{spec,input,button,note,formatButton}] of parameterRowNodes) {
    const motorContext=session?.motorFormats.get(address);
    if (formatButton) formatButton.disabled=!canRead || cachedParameterWord(address)===undefined ||
      cachedParameterWord(activeMotorAddress)===undefined;
    if (!input) continue;
    const enabled = writable && parameterValues.get(address)?.word!==undefined &&
      (!motorContext || cachedParameterWord(activeMotorAddress)===motorContext.motor);
    const draftPort = plcPortContext(spec,draftFunctionWord);
    const currentPort = plcPortContext(spec,cachedParameterWord);
    input.disabled = session?.mode!=='real' || commandBusy;
    button.disabled = !enabled || Boolean(currentPort?.reason) || (spec.group===6 && cachedParameterWord(plcEnableAddress)!==0);
    if (note) {
      const reason = draftPort?.reason || (currentPort?.reason && !draftPort?.reason ? 'Зміна доступна в пакеті з новою функцією.' : '');
      note.textContent = reason || (cachedParameterWord(plcEnableAddress)!==0 ? 'Для групи 6 потрібен вимкнений ПЛК або явне вимкнення 5.144 у пакеті.' : '');
    }
  }
}
function refreshParameterRows() {
  for (const [address,{spec,value}] of parameterRowNodes) {
    const data = parameterValues.get(address);
    value.textContent = data?.error || parameterText(spec,data?.word);
  }
  updateParameterControls();
}
function renderParameters(section) {
  const {body,group,page,previous,next,pageLabel} = section;
  section.pendingScanPage = undefined;
  section.rendered = true;
  body.replaceChildren();
  for (const [address,{spec}] of parameterRowNodes) if (spec.group===group) parameterRowNodes.delete(address);
  for (const catalogSpec of visibleParameters(section)) {
    const spec=parameterEditSpec(catalogSpec.address) ?? catalogSpec;
    const row = body.insertRow();
    row.insertCell().textContent = spec.id;
    row.insertCell().textContent = spec.name;
    const value = document.createElement('span');
    value.className='readout-slot parameter-value';
    row.insertCell().append(value);
    const edit = row.insertCell();
    const actions = row.insertCell();
    let input,button,note,formatButton;
    if (spec.format) {
      const {options,min,max,unit,divisor} = spec.format;
      input = document.createElement(options ? 'select' : 'input');
      input.setAttribute('aria-label','Нове значення '+spec.id+' · '+spec.name);
      if (options) {
        input.add(new Option('Вибрати…',''));
        Object.entries(options).forEach(([code,label])=>input.add(new Option(code+' · '+label,code)));
      } else {
        input.inputMode = 'decimal';
        input.placeholder = min+'…'+max+(unit ? ' '+unit : '');
        input.title = 'Крок '+numberText(1/divisor);
      }
      input.value = parameterDrafts.get(spec.address) ?? '';
      input.addEventListener('input',()=>{
        const draft = input.value.trim();
        const word = encodeParameter(spec,draft,draftFunctionWord);
        if (draft && (word===undefined || word!==parameterValues.get(spec.address)?.word)) parameterDrafts.set(spec.address,draft);
        else parameterDrafts.delete(spec.address);
        updateParameterControls();
      });
      edit.append(input);
      if (spec.group===6) {
        note = document.createElement('small');
        note.className='readout-slot parameter-note';
        edit.append(note);
      }
      button = document.createElement('button');
      button.type = 'button';
      button.textContent = 'Записати';
      button.setAttribute('aria-label','Записати параметр '+spec.id);
      button.addEventListener('click',()=>queueParameterWrite(spec,input));
      actions.append(button);
    } else edit.textContent = motorFormatAddresses.has(spec.address) ? 'Звір масштаб через OP‑11' : 'Лише читання';
    if (motorFormatAddresses.has(spec.address)) {
      formatButton=document.createElement('button');
      formatButton.type='button';
      formatButton.className='motor-format-button';
      formatButton.textContent='Звірити масштаб';
      formatButton.setAttribute('aria-label','Звірити масштаб '+spec.id);
      formatButton.addEventListener('click',()=>reviewMotorFormat(catalogSpec));
      actions.append(formatButton);
    }
    parameterRowNodes.set(spec.address,{spec,input,button,value,note,formatButton});
  }
  const pages = Math.max(1,Math.ceil(selectedParameterGroup(group).length/parameterPageSize));
  pageLabel.textContent = (page+1)+' із '+pages;
  previous.disabled = page===0;
  next.disabled = page+1>=pages;
  refreshParameterRows();
}
function cachedParameterWord(address) {
  return parameterValues.get(address)?.word;
}
function draftFunctionWord(address) {
  return parameterDrafts.has(address) ? encodeParameter(parameterCatalog.get(address),parameterDrafts.get(address)) : cachedParameterWord(address);
}
function planDrafts(drafts) {
  const requests = [...drafts].map(([address,input])=>({address,input,expected:cachedParameterWord(address)}));
  const changes=planParameterWrites({get:parameterEditSpec},requests,cachedParameterWord);
  for (const step of changes) {
    const context=session?.motorFormats.get(step.address);
    if (!context) continue;
    if (cachedParameterWord(activeMotorAddress)!==context.motor)
      throw new Error('Активний двигун змінився або не зчитаний. Повтори звірку масштабу.');
    step.guards.push([activeMotorAddress,context.motor]);
  }
  return changes;
}
function queueParameterWrite(spec,input) {
  if (!canWriteParameters()) return;
  try {
    const changes = planDrafts([[spec.address,input.value.trim()]]);
    if (!changes.length) return parameterFeedback('Параметр '+spec.id+' вже має це значення.');
    confirmParameterWrites(changes,false);
  } catch (error) { parameterFeedback(error.message,'bad'); }
}
function writeAllParameters() {
  if (!canWriteParameters()) return;
  try {
    const changes = planDrafts(parameterDrafts);
    if (!changes.length) return parameterFeedback('Немає змінених значень для запису.');
    confirmParameterWrites(changes,true);
  } catch (error) { parameterFeedback(error.message,'bad'); }
}
function confirmParameterWrites(changes,batch,summary='',restore=null) {
  const before = restore ? address=>restore.words.get(address) : cachedParameterWord;
  const target = new Map(changes.map(entry=>[entry.address,entry.word]));
  const after = address=>target.has(address) ? target.get(address) : before(address);
  const review = changes.map(({address,expected,word})=>{
    const spec = parameterEditSpec(address);
    return spec.id+' · '+spec.name+': '+parameterText(spec,expected,before)+' → '+parameterText(spec,word,after);
  });
  reviewedParameterPlan={changes,batch,restore};
  $('parameterBatchSummary').textContent = summary;
  const list = $('parameterBatchReview');
  list.replaceChildren();
  for (const line of review) {
    const item = document.createElement('li');
    item.textContent = line;
    list.append(item);
  }
  $('parameterBatchDialog').showModal();
}
function beginParameterWrites(changes,batch,restore=null) {
  if (!changes.length || !canWriteParameters() || (restore && restore!==parameterMapComparison)) {
    parameterFeedback('Запис недоступний. Перевір зупинку ПЧ і дозвіл команд.','bad');
    return;
  }
  parameterReadGeneration++;
  parameterReadQueue = [];
  clearParameterMapComparison();
  parameterBatchActive = batch;
  parameterBatchCancelled = false;
  queuedCommand = {kind:'parameterPlan',value:changes,restore,batch};
  commandBusy = true;
  showParameterProgress('Запис',0,changes.length);
  parameterFeedback('Перевірка стану перед записом…');
  updateControls();
  wakePoll?.();
}
function resetParameterValues() {
  motorFormatReview=null;
  if ($('motorFormatDialog').open) $('motorFormatDialog').close();
  if ($('parameterBatchDialog').open) $('parameterBatchDialog').close();
  reviewedParameterPlan=null;
  clearParameterMapComparison();
  $('parameterMapVariant').value = '';
  parameterReadGeneration++;
  parameterReadQueue = [];
  pendingParameterAddress = undefined;
  parameterGroupScan = null;
  $('parameterScanStatus').textContent = '';
  parameterValues.clear();
  parameterDrafts.clear();
  if (parameterMapJob) finishParameterMapJob(parameterMapJob,true);
  parameterBatchActive = parameterBatchCancelled = false;
  for (const row of parameterRowNodes.values()) if (row.input) row.input.value = '';
  refreshParameterRows();
  if ($('driveParameters').open) queueParameterRead();
}
function queueParameterRead(refresh=[]) {
  if (commandBusy) return;
  parameterReadGeneration++;
  parameterReadQueue = [];
  if (!$('driveParameters').open) return;
  if (session?.mode!=='real') return parameterFeedback('Для зчитування параметрів підключи ПЧ через RS‑485.');
  for (const address of refresh) {
    parameterValues.delete(address);
    const base = plcFunctionAddress(parameterCatalog.get(address));
    if (base!==undefined) {
      parameterValues.delete(base);
      parameterValues.delete(plcEnableAddress);
    }
  }
  const visible = [...parameterGroupNodes.values()].filter(section=>section.details.open)
    .flatMap(visibleParameters);
  const wanted = visible.flatMap(spec=>spec.group===6
    ? [plcEnableAddress,plcFunctionAddress(spec),spec.address] :
      motorFormatAddresses.has(spec.address) ? [activeMotorAddress,spec.address] : [spec.address])
    .filter(address=>address!==undefined && !parameterValues.has(address));
  const exact = pendingParameterAddress;
  parameterReadQueue = [
    ...(exact===undefined ? [] : [{first:exact,count:1}]),
    ...registerBlocks(wanted.filter(address=>address!==exact))
  ];
  if (parameterReadQueue.length) parameterFeedback('Зчитування параметрів…');
  refreshParameterRows();
  if (parameterReadQueue.length) wakePoll?.();
}
async function readParameterStep(current,transport) {
  const generation = parameterReadGeneration;
  const {first,count} = parameterReadQueue.shift();
  const exact = count===1 && pendingParameterAddress===first;
  try {
    const words = await transport.read(first,count);
    if (session!==current || generation!==parameterReadGeneration) return;
    words.forEach((word,i)=>parameterValues.set(first+i,{word}));
    if (current.diagnostics && first<=firmwareAddress && firmwareAddress<first+words.length)
      current.diagnostics.firmware=words[firmwareAddress-first];
  } catch (error) {
    if (session!==current || generation!==parameterReadGeneration) return;
    if (error.code==='io') return stopSession(error.message);
    if (error.exceptionCode===2 && count>1) {
      const half = Math.floor(count/2);
      parameterReadQueue.unshift({first,count:half},{first:first+half,count:count-half});
    } else {
      const message = error.exceptionCode===2 ? 'ПЧ не надає цей регістр (Modbus 02)' : error.message;
      for (let i=0;i<count;i++) parameterValues.set(first+i,{error:message});
    }
  }
  if (exact) pendingParameterAddress = undefined;
  refreshParameterRows();
  if (!parameterReadQueue.length) {
    const failures = [...parameterGroupNodes.values()].filter(section=>section.details.open)
      .flatMap(visibleParameters).filter(spec=>parameterValues.get(spec.address)?.error).length;
    parameterFeedback(failures ? 'Зчитування завершено. Є параметри без даних.' : 'Параметри зчитано.',failures ? 'bad' : 'good');
  }
}
function groupScanFeedback(message,tone='') {
  $('parameterScanStatus').textContent = message;
  $('parameterScanStatus').dataset.tone = tone;
}
function startParameterGroupScan(section) {
  if (session?.mode!=='real' || commandBusy || parameterGroupScan || parameterMapJob) return;
  const first = 40000+section.group*1000;
  const addresses = Array.from({length:255},(_,index)=>first+index+1);
  parameterGroupScan = {section,blocks:mapReadBlocks(addresses),words:new Map(),failed:new Map(),unavailable:0,errors:0,done:0};
  showParameterProgress('Група '+section.group,0,addresses.length);
  groupScanFeedback('Група '+section.group+' · перевірено 0 із 255 адрес…');
  updateParameterControls();
  wakePoll?.();
}
async function readParameterGroupStep(current,transport) {
  const scan = parameterGroupScan;
  const {first,count} = scan.blocks.shift();
  try {
    const words = await transport.read(first,count);
    if (session!==current || scan!==parameterGroupScan) return;
    for (let offset=0;offset<count;offset++) {
      if (registerWord(words[offset])) scan.words.set(first+offset,words[offset]);
      else {
        scan.errors++;
        scan.failed.set(first+offset,'Неповна відповідь ПЧ');
      }
    }
  } catch (error) {
    if (session!==current || scan!==parameterGroupScan) return;
    if (error.code==='io') return stopSession(error.message);
    if (error.exceptionCode===2 && count>1) {
      const half = Math.floor(count/2);
      scan.blocks.unshift({first,count:half},{first:first+half,count:count-half});
      return;
    }
    if (error.exceptionCode===2) scan.unavailable++;
    else scan.errors+=count;
    const message = error.exceptionCode===2 ? 'ПЧ не надає цей регістр (Modbus 02)' : error.message;
    for (let offset=0;offset<count;offset++) scan.failed.set(first+offset,message);
  }
  scan.done+=count;
  showParameterProgress('Група '+scan.section.group,scan.done,255);
  if (!scan.blocks.length) finishParameterGroupScan(scan,false);
  else groupScanFeedback('Група '+scan.section.group+' · перевірено '+scan.done+' із 255 адрес…');
}
function finishParameterGroupScan(scan,cancelled) {
  const {section,words,failed,done,errors,unavailable} = scan;
  parameterGroupScan = null;
  const anchor = visibleParameters(section)[0]?.address;
  let discovered = 0;
  for (const [address,word] of words) {
    if (!parameterCatalog.has(address) && !discoveredParameters.has(address)) {
      discoverParameter(address);
      discovered++;
    }
    parameterValues.set(address,{word});
  }
  for (const [address,error] of failed) {
    if (parameterCatalog.has(address)) parameterValues.set(address,{error});
  }
  if (discovered || !section.rendered) {
    const page=anchor===undefined ? section.page :
      Math.floor(selectedParameterGroup(section.group).findIndex(spec=>spec.address===anchor)/parameterPageSize);
    if (section.body.contains(document.activeElement)) {
      section.pendingScanPage=page;
      refreshParameterRows();
    } else {
      section.page=page;
      renderParameters(section);
    }
  } else {
    refreshParameterRows();
  }
  groupScanFeedback('Група '+section.group+' · '+(cancelled ? 'зупинено' : 'перевірку завершено')+
    ' · перевірено '+done+' із 255 · доступні '+words.size+' · додано '+discovered+
    ' · недоступні '+unavailable+' · помилки обміну '+errors+'.',errors ? 'bad' : 'good');
}
function createParameterGroup(group,title) {
  const details = document.createElement('details');
  details.className = 'parameter-group';
  const summary = document.createElement('summary');
  summary.textContent = group+' · '+title;
  details.append(summary);
  const contents = document.createElement('div');
  contents.innerHTML = '<div class="row parameter-tools"><button type="button">Зчитати сторінку</button>'+
    '<button type="button">Знайти всі доступні в групі</button></div>'+
    '<div class="parameter-table" tabindex="0"><table><thead><tr><th scope="col">Параметр</th><th scope="col">Назва</th>'+
    '<th scope="col">Зчитано</th><th scope="col">Нове значення</th><th scope="col">Дія</th></tr></thead><tbody></tbody></table></div>'+
    '<div class="row parameter-tools"><button type="button">Попередня</button><small></small><button type="button">Наступна</button></div>';
  contents.querySelector('.parameter-table').setAttribute('aria-label','Параметри групи '+group);
  const [read,scan,previous,next] = contents.querySelectorAll('button');
  const section = {group,details,read,scan,previous,next,body:contents.querySelector('tbody'),pageLabel:contents.querySelector('small'),page:0};
  section.body.addEventListener('focusout',event=>{
    if (section.pendingScanPage===undefined || section.body.contains(event.relatedTarget)) return;
    section.page=section.pendingScanPage;
    renderParameters(section);
  });
  parameterGroupNodes.set(group,section);
  details.append(contents);
  $('parameterGroups').append(details);
  details.addEventListener('toggle',()=>{
    if (details.open && !section.rendered) renderParameters(section);
    queueParameterRead();
  });
  read.addEventListener('click',()=>queueParameterRead(visibleParameters(section).map(spec=>spec.address)));
  scan.addEventListener('click',()=>startParameterGroupScan(section));
  for (const [button,offset] of [[previous,-1],[next,1]]) {
    button.addEventListener('click',()=>{
      section.page += offset;
      renderParameters(section);
      queueParameterRead();
    });
  }
  return section;
}
function initParameterPanel() {
  initParameterMap();
  initParameterTabs();
  $('motorFormatForm').addEventListener('submit',event=>{
    event.preventDefault();
    if (event.submitter===$('confirmMotorFormat')) confirmMotorFormat();
    else $('motorFormatDialog').close();
  });
  $('motorFormatDialog').addEventListener('close',()=>{
    if (!$('motorFormatDialog').open) motorFormatReview=null;
  });
  parameterGroupTitles.forEach((title,group)=>createParameterGroup(group,title));
  $('driveParameters').addEventListener('toggle',()=>queueParameterRead());
  $('stopParameterScan').addEventListener('click',()=>{
    if (parameterGroupScan) finishParameterGroupScan(parameterGroupScan,true);
  });
  $('writeAllParameters').addEventListener('click',writeAllParameters);
  $('confirmParameterBatch').addEventListener('click',()=>{
    const plan=reviewedParameterPlan;
    reviewedParameterPlan=null;
    $('parameterBatchDialog').close();
    if (plan) beginParameterWrites(plan.changes,plan.batch,plan.restore);
  });
  $('parameterBatchDialog').addEventListener('close',()=>{
    if (!$('parameterBatchDialog').open) reviewedParameterPlan=null;
  });
  $('cancelParameterBatch').addEventListener('click',()=>{
    parameterBatchCancelled = true;
    updateParameterControls();
  });
  $('parameterLookup').addEventListener('submit',event=>{
    event.preventDefault();
    if (commandBusy) return parameterFeedback('Дочекайся завершення запису.','bad');
    const match = /^([0-6])\.(\d{1,3})$/.exec($('parameterNumber').value.trim());
    if (!match || Number(match[2])===0 || Number(match[2])>255) return parameterFeedback('Введи номер параметра, наприклад 2.110.','bad');
    const group = Number(match[1]), index = Number(match[2]), address = 40000+group*1000+index;
    if (!parameterCatalog.has(address)) discoverParameter(address);
    const section = parameterGroupNodes.get(group);
    section.page = Math.floor(selectedParameterGroup(group).findIndex(spec=>spec.address===address)/parameterPageSize);
    section.details.open = true;
    renderParameters(section);
    if (session?.mode==='real') pendingParameterAddress = address;
    queueParameterRead([address]);
    const row = parameterRowNodes.get(address).value.closest('tr');
    row.tabIndex = -1;
    row.focus();
    row.scrollIntoView({block:'nearest'});
  });
  updateParameterControls();
}

const firmwareAddress = 40051;
const mapBlockSize = 32;
let parameterMap = null;
let parameterMapJob = null;
let describedParameterMap = null;
let partialParameterMap = null;
let parameterMapComparison = null;
// Read the motor nameplate settings as register words; compare without guessing their scale.
const motorNameplate = new Map([[41001,'Потужність'],[41002,'Швидкість'],[41003,'Струм'],[41004,'Напруга'],[41005,'Частота']]);

function mapRestoreInput(address,word,readWord) {
  return restoreInput(parameterCatalog.get(address),word,readWord);
}
function mapReadBlocks(addresses) {
  const result = [];
  for (const {first,count} of registerBlocks(addresses)) {
    for (let n=0;n<count;n+=mapBlockSize) {
      result.push({first:first+n,count:Math.min(count-n,mapBlockSize)});
    }
  }
  return result;
}
function parameterMapFeedback(message,tone='',compare=false) {
  const status = $(compare ? 'parameterTransferStatus' : 'parameterMapStatus');
  status.textContent = message;
  status.dataset.tone = tone;
}
function updateParameterMapControls() {
  const active = Boolean(parameterMapJob);
  const connected = session?.mode==='real';
  const available = Boolean(parameterMap);
  $('readParameterMap').disabled = !connected || active || commandBusy || Boolean(parameterGroupScan);
  $('stopParameterMap').disabled = !active;
  $('stopParameterMap').hidden = !active;
  $('importParameterMap').disabled = active || commandBusy;
  $('saveParameterMap').disabled = !available;
  $('saveReadableMap').disabled = $('saveWordMap').disabled = !available;
  $('compareParameterMap').disabled = !parameterMap?.parameters.length || !connected || active || commandBusy || Boolean(parameterGroupScan);
  $('restoreParameterMap').disabled = !parameterMapComparison?.changes.length || parameterMapComparison.reasons.length>0 ||
    parameterMapComparison.session!==session || !canWriteParameters();
  $('savePartialMap').disabled = !partialParameterMap;
  $('savePartialMap').hidden = !partialParameterMap;
  $('parameterExport').disabled = !available && !partialParameterMap;
  $('restoreMode').disabled = $('parameterMapVariant').disabled = active || commandBusy;
  if (parameterMap!==describedParameterMap) {
    describedParameterMap = parameterMap;
    renderParameterMapPreview();
    describeParameterMap();
  }
}
function startParameterMapRead(compare=false) {
  if (session?.mode!=='real' || parameterMapJob || parameterGroupScan || commandBusy || (compare && !parameterMap)) return;
  clearParameterMapComparison();
  session.device.variant=Number($('parameterMapVariant').value) || null;
  const full=compare && $('restoreMode').value==='full';
  const entries = compare && !full ? parameterMap.parameters :
    Array.from({length:1530},(_,i)=>({address:41001+Math.floor(i/255)*1000+i%255})).filter(({address})=>mapAddressAllowed(address));
  if (!entries.length) return parameterMapFeedback('У карті немає підтримуваних параметрів для відновлення.','bad',compare);
  const entryAddresses = new Set(entries.map(item=>item.address));
  const dependencies = new Set();
  if (compare) for (const {address} of entries) {
    const base = plcFunctionAddress(parameterCatalog.get(address));
    if (base!==undefined) {
      for (const id of [base,plcEnableAddress]) if (!entryAddresses.has(id)) dependencies.add(id);
    }
  }
  parameterMapJob = {
    compare,full,source:compare ? parameterMap : null,entries,firmware:null,words:new Map(),states:new Map(),done:0,unavailable:0,unread:0,
    blocks:[{first:firmwareAddress,count:1},...[...dependencies].map(first=>({first,count:1,context:true})),...mapReadBlocks([...entryAddresses])],
    slave:Number($('address').value),variant:Number($('parameterMapVariant').value) || null,createdAt:new Date().toISOString()
  };
  $('stopParameterMap').textContent = compare ? 'Зупинити порівняння' : 'Зупинити зчитування';
  showParameterProgress(compare ? 'Порівняння' : 'Зчитування',0,entries.length);
  parameterMapFeedback(compare ? 'Порівняння карти з ПЧ…' : 'Зчитування карти з ПЧ…','',compare);
  updateParameterMapControls();
  wakePoll?.();
}
async function readParameterMapStep(current,transport) {
  const job = parameterMapJob;
  const {first,count,context} = job.blocks.shift();
  const firmware = first===firmwareAddress;
  try {
    const words = await transport.read(first,count);
    if (session!==current || job!==parameterMapJob) return;
    if (context) {
      if (registerWord(words[0])) job.words.set(first,words[0]);
    } else if (firmware) {
      job.firmware = registerWord(words[0]) ? words[0] : null;
      current.device.firmware=job.firmware;
      if(current.diagnostics && job.firmware!==null) current.diagnostics.firmware=job.firmware;
    } else {
      for (let i=0;i<count;i++) {
        if (registerWord(words[i])) job.words.set(first+i,words[i]);
        else {job.unread++;job.states.set(first+i,'error');}
      }
      job.done+=count;
    }
  } catch (error) {
    if (session!==current || job!==parameterMapJob) return;
    if (!firmware && !context && !(error.exceptionCode===2 && count>1)) {
      for(let i=0;i<count;i++) job.states.set(first+i,error.exceptionCode===2?'unavailable':'error');
    }
    if (error.code==='io') {
      await stopSession(error.message);
      return;
    }
    if (!firmware && error.exceptionCode===2 && count>1) {
      const half = Math.floor(count/2);
      job.blocks.unshift({first,count:half},{first:first+half,count:count-half});
    } else if (!firmware && !context) {
      if (error.exceptionCode===2) job.unavailable+=count;
      else job.unread+=count;
      job.done+=count;
    }
  }
  showParameterProgress(job.compare ? 'Порівняння' : 'Зчитування',job.done,job.entries.length);
  if (!job.blocks.length) finishParameterMapJob(job,false);
}
function finishParameterMapJob(job,cancelled) {
  parameterMapJob = null;
  if (job.compare) {
    if (cancelled) {
      updateParameterMapControls();
      return parameterMapFeedback('Порівняння зупинено.','',true);
    }
    return finishParameterMapComparison(job);
  }
  if (job.entries.length) {
    const captured = {
      format:parameterMapKind,version:2,origin:'device',edits:[],readStates:job.entries.filter(({address})=>!job.words.has(address)).map(({address})=>({address,status:job.states?.get(address) || 'unread'})),model:'MFC710',firmware:job.firmware,createdAt:job.createdAt,slave:job.slave,variant:job.variant,
      complete:!cancelled && job.unread===0 && job.firmware!==null,
      unavailable:job.unavailable,unread:job.unread+(job.entries.length-job.done),
      parameters:[...job.words].sort(([a],[b])=>a-b).map(([address,word])=>({address,word}))
    };
    if (captured.complete) {
      parameterMap = captured;
      partialParameterMap = null;
    } else {
      partialParameterMap = captured;
    }
    parameterMapFeedback('Зчитано: '+job.words.size+' · відсутні регістри: '+job.unavailable+
      ' · не зчитано: '+captured.unread+(job.firmware===null ? ' · версію ПЗ не визначено' : '')+
      (captured.complete ? '.' : '. Часткова карта доступна в меню «Експорт».'),
      captured.complete && job.firmware!==null ? 'good' : 'bad');
  } else parameterMapFeedback('Карту не зчитано. Перевір зв’язок із ПЧ.','bad');
  updateParameterMapControls();
}
function clearParameterMapComparison() {
  parameterMapComparison = null;
  parameterMapFeedback('','',true);
  $('parameterCompatibility').textContent = '';
  $('parameterMapDiffList').replaceChildren();
  $('restoreSelection').replaceChildren();
}
function finishParameterMapComparison(job) {
  const requests = [], differences = [], matchingPlcWords = [];
  const full=Boolean(job.full);
  const currentVariant = job.variant;
  const sourceVariant = job.source.variant;
  const reasons = [];
  const warnings = [];
  const checkedRatings = [];
  const savedWords = parameterWordIndex(job.source);
  const firmwareMatches = job.firmware!==null && job.firmware===job.source.firmware;
  if(job.source.options!=null && JSON.stringify(job.source.options)!==JSON.stringify(session?.device.options ?? null))
    reasons.push('Набір опцій вихідної карти не підтверджено для підключеного ПЧ.');
  if (!firmwareMatches) reasons.push('Версія ПЗ відрізняється або не визначена');
  if (sourceVariant && currentVariant && sourceVariant!==currentVariant) reasons.push('Виконання ПЧ за напругою відрізняється');
  if (!sourceVariant || !currentVariant) reasons.push('Виконання ПЧ не вказане в карті або для підключеного пристрою');
  const enabling = savedWords.get(plcEnableAddress)===1 && job.words.get(plcEnableAddress)!==1;
  let unchanged = 0;
  for (const {address,word} of job.source.parameters) {
    const expected = job.words.get(address);
    const input = mapRestoreInput(address,word,id=>savedWords.get(id));
    const spec = parameterCatalog.get(address);
    const label = spec ? spec.id+' · '+spec.name : Math.floor((address-40000)/1000)+'.'+address%1000;
    if (motorNameplate.has(address) && expected!==undefined) checkedRatings.push({address,word:expected});
    const port = plcPortContext(spec,id=>savedWords.get(id));
    if (expected===word) {
      unchanged++;
      if (spec?.group===6 && port?.role!=='unused') matchingPlcWords.push([address,word]);
      continue;
    }
    const base = plcFunctionAddress(spec);
    const changingFunction = port && savedWords.has(base) && savedWords.get(base)!==job.words.get(base);
    if (base!==undefined && input===undefined && port?.role!=='unused' && (enabling || changingFunction)) {
      reasons.push(label+' · '+(port?.reason || 'Формат запису не підтверджено.')+' Конфігурацію неможливо відновити перед активацією.');
    }
    if (expected===undefined) continue;
    if(full && input===undefined) reasons.push(label+' · відмінність без підтвердженого запису');
    if (input!==undefined) requests.push({address,expected,input});
    const currentValue = parameterText(spec,expected,id=>job.words.get(id),job.firmware);
    const savedValue = parameterText(spec,word,id=>savedWords.get(id),job.source.firmware);
    differences.push(label+' · '+currentValue+' → '+savedValue+(input===undefined ? ' · лише перегляд: '+(port?.reason || 'немає підтримуваного формату запису') : ''));
  }
  for (const [address,name] of motorNameplate) {
    const saved = savedWords.get(address);
    const current = job.words.get(address);
    if (saved===undefined || current===undefined) (full?reasons:warnings).push(name+': бракує даних двигуна для звірки');
    else if (saved!==current) {
      const spec = parameterCatalog.get(address);
      reasons.push(name+' двигуна відрізняється (карта '+parameterText(spec,saved)+' / ПЧ '+parameterText(spec,current)+')');
    }
  }
  if(full){
    const source=job.source;
    if(!source.complete || source.origin==='offline' || source.parameters.length+source.unavailable!==1529 ||
       source.unread!==0 || !source.slave || source.slave!==job.slave)
      reasons.push('Потрібна повна зчитана копія того самого вузла Modbus.');
    if(job.unread || job.unavailable!==source.unavailable || savedWords.size!==job.words.size ||
       [...savedWords.keys()].some(address=>!job.words.has(address))) reasons.push('Набір доступних регістрів ПЧ відрізняється або перевірка неповна.');
  }
  if (job.source.parameters.some(({address,word})=>!job.words.has(address) && mapRestoreInput(address,word,id=>savedWords.get(id))!==undefined)) {
    reasons.push('Є доступні для запису параметри без поточного значення');
  }
  let changes = [];
  try {
    changes = planParameterWrites(parameterCatalog,requests,id=>job.words.get(id),matchingPlcWords);
    // Карта з непідтримуваним номером функції не повинна програмувати порти іншої функції.
    for (const step of changes) {
      const base = plcFunctionAddress(parameterCatalog.get(step.address));
      if (base!==undefined && step.address!==base && !step.guards.some(([id,fn])=>id===base && fn===savedWords.get(base))) {
        throw new Error('Цільова функція блока не відповідає карті для регістра '+step.address+'.');
      }
    }
  } catch (error) { reasons.push(error.message); }
  const detail = 'Відмінностей '+differences.length+' · для запису '+changes.length+' · однакових '+unchanged+
    ' · без поточного значення '+(job.unavailable+job.unread)+'.';
  const compare = {changes,full,variant:job.variant,slave:job.slave,requests,matchingPlcWords,savedWords,reasons,warnings,detail,session,words:job.words,firmware:job.firmware,checkedRatings};
  parameterMapComparison = compare;
  const select=$('restoreSelection');
  select.replaceChildren();
  if(!full && !reasons.length) for(const step of changes){
    const spec=parameterCatalog.get(step.address),label=document.createElement('label'),box=document.createElement('input');
    box.type='checkbox';box.checked=true;box.value=String(step.address);
    label.append(box,' '+spec.id+' · '+spec.name);
    select.append(label);
  }
  const list = $('parameterMapDiffList');
  list.replaceChildren();
  for (const line of differences) {
    const item = document.createElement('li');
    item.textContent = line;
    list.append(item);
  }
  $('parameterCompatibility').textContent = [...reasons,...warnings].join('. ');
  parameterMapFeedback(detail,reasons.length ? 'bad' : 'good',true);
  updateParameterMapControls();
}
function reviewParameterMapRestore() {
  const compare = parameterMapComparison;
  if (!compare?.changes.length || compare.reasons.length || compare.session!==session || !canWriteParameters()) return;
  let changes=compare.changes;
  if(!compare.full){
    const selected=new Set([...$('restoreSelection').querySelectorAll('input:checked')].map(box=>Number(box.value)));
    if(!selected.size) return parameterMapFeedback('Вибери параметри для перенесення.','bad',true);
    try {
      const omitted=changes.filter(s=>!selected.has(s.address));
      for(const step of changes.filter(s=>selected.has(s.address))){
        if(omitted.some(s=>step.guards.some(([id])=>id===s.address) ||
          (step.address===plcFunctionAddress(parameterCatalog.get(step.address)) && s.address>step.address && s.address<=step.address+3)))
          throw Error('Вибір пропускає залежний крок ПЛК. Переглянь функцію, порти та 5.144.');
      }
      changes=planParameterWrites(parameterCatalog,compare.requests.filter(r=>selected.has(r.address)),id=>compare.words.get(id),compare.matchingPlcWords);
      for(const step of changes){
        const port=plcPortContext(parameterCatalog.get(step.address),id=>compare.savedWords.get(id));
        if(port && !step.guards.some(([id,word])=>id===port.base && word===port.fn)) throw Error('Цільова функція ПЛК відрізняється.');
      }
    } catch(error){return parameterMapFeedback(error.message,'bad',true);}
  }
  const reminder = 'Звір шильдики ПЧ та двигуна перед підтвердженням запису.';
  confirmParameterWrites(changes,true,[compare.detail,...compare.warnings,reminder].join(' '),compare);
}
async function verifyRestoreTarget(transport,compare) {
  if(Number($('parameterMapVariant').value)!==compare.variant || Number($('address').value)!==compare.slave)
    throw new RtuError('interlock','Змінився профіль вузла. Порівняй карту повторно.');
  const [firmware] = await transport.read(firmwareAddress,1);
  if (firmware!==compare.firmware) throw new RtuError('interlock','Версія ПЗ змінилася. Порівняй карту повторно.');
  for (const {address,word} of compare.checkedRatings) {
    const [current] = await transport.read(address,1);
    if (current!==word) throw new RtuError('interlock','Дані двигуна змінилися після порівняння. Порівняй карту повторно.');
  }
}
function mapReportRows(map){
  const words=parameterWordIndex(map);
  const edits=new Map((map.edits || []).map(e=>[e.address,e.before]));
  const lookup=id=>words.get(id);
  return [...mapStates(map)].sort(([a],[b])=>a-b).map(([address,state])=>{
    const spec=parameterCatalog.get(address),word=state.word,group=Math.floor((address-40000)/1000);
    return {address,word,group,id:group+'.'+address%1000,name:spec?.name || '',status:stateLabels[state.status],
      original:edits.get(address)?.word,format:spec?.confirmation || 'raw',value:parameterText(spec,word,lookup,map.firmware),
      writable:word!==undefined && mapRestoreInput(address,word,lookup)!==undefined};
  });
}
function renderParameterMapPreview(){
  if (!$('parameterMapPreview').open || !parameterMap) return;
  const body=$('parameterMapPreviewRows');
  const items=mapReportRows(parameterMap);
  body.replaceChildren();
  if (!items.length) {
    const cell=body.insertRow().insertCell();
    cell.colSpan=6;
    cell.textContent='Карта не містить записів.';
    return;
  }
  for (const item of items) {
    const row=body.insertRow();
    for (const value of [item.id,item.name,item.word,item.value,item.status,item.original]) row.insertCell().textContent=value ?? '—';
  }
}
function parameterMapCsv(map) {
  return csvRows([
    ['Модель',map.model],['Дата зчитування (UTC)',map.createdAt],['Адреса Modbus',map.slave],
    ['Виконання ПЧ за шильдиком',map.variant ? map.variant+' В' : ''],['ПЗ (слово 0.51)',map.firmware],
    ['Результат зчитування',map.complete ? 'Завершено' : 'Неповне'],['Відсутні регістри',map.unavailable],['Не зчитано',map.unread],
    ['Походження',map.origin==='offline'?'Офлайн-карта':'Зчитування ПЧ'],[],
    ['Група','Параметр','Регістр','Назва','Значення','Слово Modbus','Відновлення з JSON','Стан','Початкове слово','Формат'],
    ...mapReportRows(map).map(r=>[r.group+' · '+parameterGroupTitles[r.group],r.id,r.address,r.name,r.value,r.word,
      r.writable?'Підтримується':'Лише резервна копія',r.status,r.original,r.format])
  ]);
}
function zipUncompressed(parts) {
  const encoder = new TextEncoder();
  const local = [];
  const central = [];
  let offset = 0;
  let centralSize = 0;
  for (const [path,text] of Object.entries(parts)) {
    const name = encoder.encode(path);
    const data = encoder.encode(text);
    let crc = 0xffffffff;
    for (const byte of data) {
      crc ^= byte;
      for (let bit=0;bit<8;bit++) crc = (crc>>>1) ^ ((crc&1) ? 0xedb88320 : 0);
    }
    crc = (crc^0xffffffff)>>>0;
    const header = new Uint8Array(30);
    const head = new DataView(header.buffer);
    head.setUint32(0,0x04034b50,true);
    head.setUint16(4,20,true);
    head.setUint16(6,0x0800,true);
    head.setUint16(12,0x21,true);
    head.setUint32(14,crc,true);
    head.setUint32(18,data.length,true);
    head.setUint32(22,data.length,true);
    head.setUint16(26,name.length,true);
    local.push(header,name,data);

    const directory = new Uint8Array(46);
    const dir = new DataView(directory.buffer);
    dir.setUint32(0,0x02014b50,true);
    dir.setUint16(4,20,true);
    dir.setUint16(6,20,true);
    dir.setUint16(8,0x0800,true);
    dir.setUint16(14,0x21,true);
    dir.setUint32(16,crc,true);
    dir.setUint32(20,data.length,true);
    dir.setUint32(24,data.length,true);
    dir.setUint16(28,name.length,true);
    dir.setUint32(42,offset,true);
    central.push(directory,name);
    offset += header.length+name.length+data.length;
    centralSize += directory.length+name.length;
  }
  const ending = new Uint8Array(22);
  const end = new DataView(ending.buffer);
  end.setUint32(0,0x06054b50,true);
  end.setUint16(8,central.length/2,true);
  end.setUint16(10,central.length/2,true);
  end.setUint32(12,centralSize,true);
  end.setUint32(16,offset,true);
  return [...local,...central,ending];
}
function parameterMapDocx(map) {
  const xml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
  const wordNs = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  const relationships = 'http://schemas.openxmlformats.org/package/2006/relationships';
  const relType = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const typeRoot = 'application/vnd.openxmlformats-officedocument.wordprocessingml.';
  const mime = typeRoot+'document';
  const escape = value=>String(value ?? '').replace(/[<>&"']/g,char=>({'<':'&lt;','>':'&gt;','&':'&amp;','"':'&quot;',"'":'&apos;'}[char]));
  const run = text=>'<w:r><w:t xml:space="preserve">'+escape(text)+'</w:t></w:r>';
  const paragraph = (text,style='Normal')=>'<w:p><w:pPr><w:pStyle w:val="'+style+'"/></w:pPr>'+run(text)+'</w:p>';
  const row = (values,widths,heading=false)=>{
    const props = '<w:trPr><w:cantSplit/>'+(heading ? '<w:tblHeader/>' : '')+'</w:trPr>';
    return '<w:tr>'+props+values.map((value,index)=>{
      const fill = heading ? '<w:shd w:fill="E7ECF0"/>' : '';
      const style = heading ? 'TableHead' : 'TableText';
      return '<w:tc><w:tcPr><w:tcW w:w="'+widths[index]+'" w:type="dxa"/>'+fill+'</w:tcPr>'+paragraph(value,style)+'</w:tc>';
    }).join('')+'</w:tr>';
  };
  const table = (head,values,widths)=>{
    const width = widths.reduce((sum,value)=>sum+value,0);
    const borders = ['top','left','bottom','right','insideH','insideV'].map(side=>
      '<w:'+side+' w:val="single" w:sz="4" w:color="D5DCE2"/>').join('');
    const grid = widths.map(value=>'<w:gridCol w:w="'+value+'"/>').join('');
    return '<w:tbl><w:tblPr><w:tblW w:w="'+width+'" w:type="dxa"/><w:tblBorders>'+borders+'</w:tblBorders>'+
      '<w:tblLayout w:type="fixed"/><w:tblCellMar><w:top w:w="52" w:type="dxa"/><w:left w:w="100" w:type="dxa"/>'+
      '<w:bottom w:w="52" w:type="dxa"/><w:right w:w="100" w:type="dxa"/></w:tblCellMar></w:tblPr>'+
      '<w:tblGrid>'+grid+'</w:tblGrid>'+row(head,widths,true)+values.map(values=>row(values,widths)).join('')+'</w:tbl>';
  };
  const groups = new Map();
  for(const row of mapReportRows(map)){
    if(!groups.has(row.group)) groups.set(row.group,[]);
    groups.get(row.group).push([row.id,row.name || '—',row.value,row.word ?? '—',row.status+(row.original===undefined?'':' · було '+row.original)]);
  }
  const timestamp = map.createdAt ? new Intl.DateTimeFormat('uk-UA',{
    timeZone:'UTC',dateStyle:'short',timeStyle:'medium'
  }).format(new Date(map.createdAt))+' UTC' : '—';
  const metadata = [
    ['Походження',map.origin==='offline'?'Офлайн-карта':'Зчитування ПЧ'],['Дата карти',timestamp],['Адреса Modbus',map.slave ?? '—'],
    ['Виконання ПЧ за шильдиком',map.variant ? map.variant+' В' : '—'],
    ['Версія ПЗ (слово 0.51)',map.firmware ?? '—'],
    ['Результат',map.complete ? 'Зчитування завершено' : 'Неповне зчитування'],
    ['Записи у карті',map.parameters.length],['Відсутні регістри',map.unavailable ?? '—'],
    ['Не зчитано',map.unread ?? '—']
  ];
  const body = [
    paragraph('Карта параметрування TWERD MFC710','Title'),
    table(['Дані зчитування','Значення'],metadata,[3650,5978]),
    paragraph('У таблицях наведено значення конфігурації та джерело кожного запису. Для параметрів без підтвердженого масштабу наведено сире слово.'),
    ...[...groups].sort(([a],[b])=>a-b).map(([group,values])=>
      paragraph('Група '+group+' '+parameterGroupTitles[group],'Heading1')+
      table(['Параметр','Найменування','Значення','Слово Modbus','Стан'],values,[950,2950,2260,1100,2368]))
  ].join('');
  const style = (id,name,properties,rules,base='Normal')=>
    '<w:style w:type="paragraph" w:styleId="'+id+'"'+(id==='Normal' ? ' w:default="1"' : '')+'>'+
    '<w:name w:val="'+name+'"/>'+(id==='Normal' ? '' : '<w:basedOn w:val="'+base+'"/>')+
    '<w:pPr>'+properties+'</w:pPr><w:rPr>'+rules+'</w:rPr></w:style>';
  const size = halfPoints=>'<w:sz w:val="'+halfPoints+'"/><w:szCs w:val="'+halfPoints+'"/>';
  const styles = xml+'<w:styles xmlns:w="'+wordNs+'">'+
    style('Normal','Normal','<w:spacing w:before="50" w:after="120"/>',
      '<w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:cs="Arial"/><w:color w:val="000000"/>'+size(21)+'<w:lang w:val="uk-UA"/>')+
    style('Title','Title','<w:keepNext/><w:spacing w:before="0" w:after="240"/>','<w:b/>'+size(34))+
    style('Heading1','heading 1','<w:keepNext/><w:spacing w:before="250" w:after="100"/><w:outlineLvl w:val="0"/>','<w:b/>'+size(25))+
    style('TableText','Table Text','<w:spacing w:before="0" w:after="0"/>',size(20))+
    style('TableHead','Table Header','<w:keepNext/><w:spacing w:before="0" w:after="0"/>','<w:b/>'+size(20))+
    '</w:styles>';
  const parts = {
    '[Content_Types].xml':xml+'<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'+
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>'+
      '<Override PartName="/word/document.xml" ContentType="'+mime+'.main+xml"/>'+
      '<Override PartName="/word/styles.xml" ContentType="'+typeRoot+'styles+xml"/>'+
      '<Override PartName="/word/footer1.xml" ContentType="'+typeRoot+'footer+xml"/></Types>',
    '_rels/.rels':xml+'<Relationships xmlns="'+relationships+'"><Relationship Id="rId1" Type="'+relType+'/officeDocument" Target="word/document.xml"/></Relationships>',
    'word/_rels/document.xml.rels':xml+'<Relationships xmlns="'+relationships+'">'+
      '<Relationship Id="rId1" Type="'+relType+'/styles" Target="styles.xml"/>'+
      '<Relationship Id="rId2" Type="'+relType+'/footer" Target="footer1.xml"/></Relationships>',
    'word/styles.xml':styles,
    'word/footer1.xml':xml+'<w:ftr xmlns:w="'+wordNs+'"><w:p><w:pPr><w:jc w:val="right"/></w:pPr>'+
      run('Сторінка ')+'<w:fldSimple w:instr="PAGE">'+run('1')+'</w:fldSimple></w:p></w:ftr>',
    'word/document.xml':xml+'<w:document xmlns:w="'+wordNs+'" xmlns:r="'+relType+'"><w:body>'+body+
      '<w:sectPr><w:footerReference w:type="default" r:id="rId2"/><w:pgSz w:w="11906" w:h="16838"/>'+
      '<w:pgMar w:top="1000" w:right="1139" w:bottom="1000" w:left="1139" w:header="450" w:footer="500" w:gutter="0"/>'+
      '</w:sectPr></w:body></w:document>'
  };
  return new Blob(zipUncompressed(parts),{type:'application/vnd.openxmlformats-officedocument.wordprocessingml.document'});
}

function downloadParameterMap(format,map=parameterMap) {
  if (!map) return;
  const time = (map.createdAt || new Date().toISOString()).slice(0,19).replaceAll(':','-');
  const blob = format==='docx' ? parameterMapDocx(map) :
    format==='csv' ? new Blob(['\ufeff',parameterMapCsv(map)],{type:'text/csv;charset=utf-8'}) :
    new Blob([JSON.stringify(map,null,2)+'\n'],{type:'application/json'});
  const link = document.createElement('a');
  const url = URL.createObjectURL(blob);
  link.href = url;
  link.download = 'MFC710-parameters-'+(map.origin==='offline'?'offline-':'')+time+(map.complete ? '' : '-partial')+'.'+format;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
}
function describeParameterMap() {
  if (parameterMap) {
    const words = parameterWordIndex(parameterMap);
    const writable = parameterMap.parameters.filter(({address,word})=>mapRestoreInput(address,word,id=>words.get(id))!==undefined).length;
    const description = (parameterMap.origin==='offline'?'Офлайн-карта · ':'Карта ПЧ · ')+'у карті: '+parameterMap.parameters.length+' · мають підтверджений формат запису: '+writable+
      ' · ПЗ (слово 0.51): '+(parameterMap.firmware ?? '—')+' · виконання: '+(parameterMap.variant ? parameterMap.variant+' В' : 'не вказано')+(parameterMap.complete ? '' : ' · неповне зчитування');
    $('parameterMapInfo').textContent = $('parameterTransferSource').textContent = description;
    return;
  }
  $('parameterMapInfo').textContent = 'Зчитай карту з ПЧ або відкрий збережений JSON.';
  $('parameterTransferSource').textContent = 'Спочатку відкрий або зчитай карту у вкладці «Карта параметрування».';
}
function initParameterMap() {
  describeParameterMap();
  $('restoreMode').addEventListener('change',()=>{clearParameterMapComparison();updateParameterMapControls();});
  $('readParameterMap').addEventListener('click',()=>startParameterMapRead());
  $('compareParameterMap').addEventListener('click',()=>startParameterMapRead(true));
  $('restoreParameterMap').addEventListener('click',reviewParameterMapRestore);
  $('parameterMapVariant').addEventListener('change',()=>{
    if(session) session.device.variant=Number($('parameterMapVariant').value) || null;
    clearParameterMapComparison();
    updateParameterMapControls();
  });
  $('stopParameterMap').addEventListener('click',()=>{
    if (parameterMapJob) finishParameterMapJob(parameterMapJob,true);
  });
  for (const [id,format] of [['saveParameterMap','json'],['saveWordMap','docx'],['saveReadableMap','csv'],['savePartialMap','json']]) {
    $(id).addEventListener('click',()=>{
      downloadParameterMap(format,id==='savePartialMap' ? partialParameterMap : parameterMap);
      $('parameterExports').hidePopover();
      $('parameterExport').focus();
    });
  }
  $('parameterMapPreview').addEventListener('toggle',renderParameterMapPreview);
  const fileInput = $('parameterMapFile');
  $('importParameterMap').addEventListener('click',()=>fileInput.click());
  fileInput.onchange=async ()=>{
    const file = fileInput.files[0];
    fileInput.value = '';
    if (!file) return;
    try {
      if (file.size>1024*1024) throw new Error('Файл перевищує 1 МБ.');
      const map = parseParameterMap((await file.text()).replace(/^\ufeff/,''));
      if (parameterMapJob || commandBusy) return parameterMapFeedback('Дочекайся завершення поточної операції.','bad');
      clearParameterMapComparison();
      parameterMap = map;
      parameterMapFeedback('Карту відкрито. Для відновлення порівняй її з підключеним ПЧ.','good');
      updateParameterMapControls();
    } catch (error) {
      parameterMapFeedback('Не вдалося відкрити карту. '+error.message,'bad');
    }
  };
}

function initParameterTabs() {
  const tabs = [...$('driveParameters').querySelectorAll('[role="tab"]')];
  const activate = active => {
    for (const tab of tabs) {
      const selected = tab===active;
      tab.setAttribute('aria-selected',String(selected));
      tab.tabIndex = selected ? 0 : -1;
      $(tab.getAttribute('aria-controls')).hidden = !selected;
    }
  };
  tabs.forEach((tab,index)=>{
    tab.addEventListener('click',()=>activate(tab));
    tab.addEventListener('keydown',event=>{
      const next = {ArrowLeft:(index+tabs.length-1)%tabs.length,ArrowRight:(index+1)%tabs.length,
        Home:0,End:tabs.length-1}[event.key];
      if (next===undefined) return;
      event.preventDefault();
      activate(tabs[next]);
      tabs[next].focus();
    });
  });
}

const resize = new ResizeObserver(() => requestPlots());
let sharedPlot;
let liveNavigation;
function syncPlots() {
  if (!sharedPlot) {
    sharedPlot = createPlot('Графік вибраних сигналів');
    liveNavigation = createTrendNavigation(sharedPlot,$('window'),$('liveTrendPosition'),
      () => frozenAt!==null && history.length && history[0].time<=frozenAt && {start:firstTrendTime(history[0]),end:frozenAt},paintPlots);
    $('charts').append(sharedPlot.box);
  }
  sharedPlot.signals = [...selected.values()].filter(signal=>signal.visible);
  updatePollUI();
  requestPlots();
}
function createPlot(label,observer=resize) {
  const box = document.createElement('section');
  box.className = 'plot';
  const title = document.createElement('h3');
  title.textContent = label;
  const key = document.createElement('div');
  key.className = 'trace-key row';
  const canvas = document.createElement('canvas');
  canvas.setAttribute('aria-label','Часовий графік – '+label);
  canvas.setAttribute('role','img');
  const tooltip = document.createElement('div');
  tooltip.className = 'popup';
  tooltip.hidden = true;
  const viewport = document.createElement('div');
  viewport.className = 'plot-viewport';
  viewport.append(canvas,tooltip);
  box.append(title,key,viewport);
  const panel = {box,viewport,canvas,tooltip,key};
  viewport.addEventListener('scroll',()=>{ tooltip.hidden = true; });
  canvas.addEventListener('pointermove',event => showPoint(panel,event));
  canvas.addEventListener('pointerleave',() => { tooltip.hidden = true; });
  observer.observe(canvas);
  return panel;
}
function requestPlots() {
  if (renderRequested) return;
  renderRequested = true;
  requestAnimationFrame(() => {
    renderRequested = false;
    paintPlots();
  });
}
function paintPlots() {
  if (!sharedPlot) return;
  const range = liveNavigation.range();
  const right = range?.right ?? frozenAt ?? history.at(-1)?.time ?? Date.now();
  const left = range?.left ?? right-(Number($('window').value) || Number(liveWindowBeforePause))*1000;
  paintPlot(sharedPlot,left,right,visibleTrendPoints(history,left,right));
}

function firstTrendTime(point) {
  let first=point.time;
  for(const block of point.blocks || []) if(block.result==='ok') first=Math.min(first,sampleTime(point,block));
  return first;
}
function visibleTrendPoints(points,left,right) {
  const first = points.findIndex(point=>point.time>=left);
  if (first<0) return [];
  const visible = [];
  for (let i=Math.max(0,first-1); i<points.length && firstTrendTime(points[i])<=right; i++) visible.push(points[i]);
  return visible;
}

function createTrendNavigation(panel,windowSize,position,getBounds,paint) {
  const {canvas,tooltip} = panel;
  const custom = windowSize.querySelector('[value="custom"]');
  let customDuration;
  let rightEdge;
  let drag;

  function range() {
    const bounds = getBounds();
    canvas.classList.toggle('trend-navigable',Boolean(bounds && bounds.end-bounds.start>1000));
    if (!bounds) {
      position.disabled = true;
      return;
    }
    const {start,end} = bounds;
    const span = Math.max(1000,end-start);
    const duration = Math.min(span,customDuration ?? (Number(windowSize.value)*1000 || span));
    const right = Math.min(end,Math.max(start+duration,rightEdge ?? end));
    const showPosition = duration<end-start;
    if (position.disabled===showPosition) position.disabled = !showPosition;
    if (showPosition) {
      if (Number(position.min)!==duration) position.min = duration;
      if (Number(position.max)!==end-start) position.max = end-start;
      const offset = Math.round(right-start);
      if (position.valueAsNumber!==offset) position.value = offset;
      position.setAttribute('aria-valuetext',trendFileDate.format(right));
    }
    return {left:right-duration,right,span,duration};
  }

  windowSize.addEventListener('change',() => {
    customDuration = undefined;
    tooltip.hidden = true;
    paint();
  });
  position.addEventListener('input',() => {
    const bounds = getBounds();
    if (!bounds) return;
    rightEdge = bounds.start+position.valueAsNumber;
    tooltip.hidden = true;
    paint();
  });
  canvas.addEventListener('wheel',event => {
    if (event.ctrlKey || event.metaKey) return;
    const current = range();
    const view = panel.view;
    if (!current || !view || current.span<=1000 || event.offsetX<view.origin || event.offsetX>view.end || !event.deltaY) return;
    event.preventDefault();
    const anchor = (event.offsetX-view.origin)/(view.end-view.origin);
    const duration = Math.round(Math.min(current.span,Math.max(1000,current.duration*(event.deltaY<0 ? .8 : 1.25))));
    if (duration===current.duration) return;
    rightEdge = current.left+anchor*current.duration+(1-anchor)*duration;
    customDuration = duration;
    custom.textContent = numberText(Math.round(duration/100)/10)+' с';
    windowSize.value = 'custom';
    tooltip.hidden = true;
    paint();
    rightEdge = panel.view.right;
  },{passive:false});
  canvas.addEventListener('pointerdown',event => {
    const current = range();
    const view = panel.view;
    if (event.button!==0 || !event.isPrimary || !current || !view || position.disabled ||
      event.offsetX<view.origin || event.offsetX>view.end) return;
    drag = {id:event.pointerId,x:event.clientX,right:current.right,msPerPixel:current.duration/(view.end-view.origin)};
    canvas.setPointerCapture(event.pointerId);
  });
  canvas.addEventListener('pointermove',event => {
    if (drag?.id!==event.pointerId || !getBounds()) return;
    rightEdge = drag.right-(event.clientX-drag.x)*drag.msPerPixel;
    tooltip.hidden = true;
    paint();
    rightEdge = panel.view.right;
  });
  canvas.addEventListener('lostpointercapture',() => { drag = undefined; });

  return {range,reset() {
    customDuration = undefined;
    rightEdge = undefined;
    drag = undefined;
    tooltip.hidden = true;
  }};
}

function isRawParameter(signal) {
  return Boolean(signal.param && sessionMode!=='demo' && !settings.has(signal.address));
}
function defaultDisplayFactor(signal) {
  return isRawParameter(signal) && (signal.address===40004 || signal.address===40005) ? .1 : 1;
}
function physicalDisplayUnit(signal) {
  const customUnit = displaySettings.get(signal.address)?.unit;
  if (customUnit) return customUnit;
  if (signal.param && (!isRawParameter(signal) || defaultDisplayFactor(signal)!==1 || displaySettings.get(signal.address)?.factor!==undefined)) return signal.unit;
  return signal.format?.unit || '';
}
function displayValue(signal,value) {
  if (value===undefined || signal.csvUnit!==undefined) return value;
  const converted = value*(displaySettings.get(signal.address)?.factor ?? defaultDisplayFactor(signal));
  return Number.isFinite(converted) ? converted : undefined;
}
function chartUnit(signal) {
  return signal.csvUnit ?? (physicalDisplayUnit(signal) || (signal.param ? 'uint16 ('+signal.unit+')' : axisName(signal)));
}
function scaleKey(signal) {
  const {auto,axis,min,max} = plotScaleConfig(signal) || {};
  if (axis) return signal.address;
  return JSON.stringify([chartUnit(signal),signal.kind==='logic',auto===false ? min : null,auto===false ? max : null]);
}
function plotScaleConfig(signal) {
  return signal.csvUnit===undefined ? displaySettings.get(signal.address) : undefined;
}
function traceScales(signals,points) {
  const result = new Map();
  for (const signal of signals) {
    const unit = chartUnit(signal);
    const key = scaleKey(signal);
    const config = plotScaleConfig(signal);
    const fixedMin = config?.auto===false ? config.min : undefined;
    const fixedMax = config?.auto===false ? config.max : undefined;
    const color = config?.axis ? signal.color : undefined;
    if (!result.has(key)) result.set(key,{unit,min:Infinity,max:-Infinity,discrete:signal.kind==='logic',fixedMin,fixedMax,color,names:[]});
    const scale = result.get(key);
    scale.names.push(signal.name);
    for (const {values} of points) {
      const value = displayValue(signal,values.get(signal.address));
      if (!Number.isFinite(value)) continue;
      scale.min = Math.min(scale.min,value);
      scale.max = Math.max(scale.max,value);
    }
  }
  for (const scale of result.values()) {
    scale.hasData = Number.isFinite(scale.min);
    if (!scale.hasData) [scale.min,scale.max] = [0,1];
    else if (scale.discrete) [scale.min,scale.max] = [0,Math.max(1,scale.max)];
    else if (scale.min===scale.max) {
      const pad = Math.max(1,Math.abs(scale.min)*.04);
      scale.min -= pad;
      scale.max += pad;
    } else {
      const pad = (scale.max-scale.min)*.08;
      scale.min -= pad;
      scale.max += pad;
    }
    const {fixedMin,fixedMax} = scale;
    scale.min = fixedMin ?? scale.min;
    scale.max = fixedMax ?? scale.max;
    if (scale.min>=scale.max) {
      if (fixedMin!==undefined) scale.max = fixedMin+Math.max(1,Math.abs(fixedMin)*.04);
      else scale.min = fixedMax-Math.max(1,Math.abs(fixedMax)*.04);
    }
  }
  return result;
}
function axisLabel(value) {
  return Math.abs(value)>=100000 ? value.toExponential(1) : numberText(Number(value.toPrecision(4)));
}
function paintPlot(panel,left,right,points) {
  const {canvas,signals} = panel;
  const scales = traceScales(signals,points);
  panel.scales = scales;
  const axes = [...scales.values()];
  const common = axes.filter(scale=>!scale.color);
  const primaryScale = common.find(scale=>scale.fixedMin!==undefined) || common[0];
  const dedicated = axes.filter(scale=>scale.color);
  const labeled = dedicated.length ? dedicated : primaryScale ? [primaryScale] : [];
  const columnWidth = 64;
  const origin = columnWidth*Math.max(1,labeled.length);
  canvas.style.minWidth = origin+210+'px';
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  if (width<120 || height<52) return;
  const dpi = Math.min(window.devicePixelRatio || 1,3);
  const pixelsWide = Math.round(width*dpi);
  const pixelsHigh = Math.round(height*dpi);
  if (canvas.width!==pixelsWide || canvas.height!==pixelsHigh) {
    canvas.width = pixelsWide;
    canvas.height = pixelsHigh;
  }
  const context = canvas.getContext('2d');
  context.setTransform(dpi,0,0,dpi,0,0);
  context.clearRect(0,0,width,height);
  const hasData = axes.some(scale=>scale.hasData);
  panel.key.replaceChildren();
  if (scales.size) {
    for (const scale of scales.values()) {
      const item = document.createElement('span');
      const customRange = scale.fixedMin!==undefined || scale.fixedMax!==undefined;
      const legend = scale.color || customRange ? scale.names.join(', ')+' · '+scale.unit : scale.unit;
      if (scale.color) item.style.color = traceColor(scale.color);
      item.textContent = (labeled.includes(scale) ? 'Вісь Y · ' : '')+legend+' · '+(scale.hasData || customRange ? axisLabel(scale.min)+'…'+axisLabel(scale.max) : '—');
      panel.key.append(item);
    }
  }
  const end = width-12;
  const top = 31;
  const bottom = height-25;
  const x = time => origin+(time-left)/(right-left)*(end-origin);
  const y = (value,scale) => bottom-(value-scale.min)/(scale.max-scale.min)*(bottom-top);
  context.font = '11px "Segoe UI",sans-serif';
  const chartColors = getComputedStyle(canvas);
  const labelColor = chartColors.getPropertyValue('--muted').trim();
  context.fillStyle = labelColor;
  context.strokeStyle = chartColors.getPropertyValue('--edge').trim();
  context.lineWidth = 1;
  context.textAlign = 'right';
  context.textBaseline = 'middle';
  const gridSteps = labeled.length && labeled.every(scale=>scale.discrete) ? 1 : 4;
  for (let i=0;i<=gridSteps;i++) {
    const row = bottom-(i/gridSteps)*(bottom-top);
    context.beginPath();
    context.moveTo(origin,row);
    context.lineTo(end,row);
    context.stroke();
  }
  labeled.forEach((scale,index) => {
    const axisX = columnWidth*(index+1);
    const color = scale.color ? traceColor(scale.color) : labelColor;
    context.fillStyle = context.strokeStyle = color;
    context.beginPath();
    context.moveTo(axisX,top);
    context.lineTo(axisX,bottom);
    context.stroke();
    context.fillText(scale.unit,axisX-7,12,columnWidth-11);
    const ticks = scale.discrete ? 1 : 4;
    for (let i=0;i<=ticks;i++) {
      const ratio = i/ticks;
      const row = bottom-ratio*(bottom-top);
      const value = i===ticks ? scale.max : scale.min+(scale.max-scale.min)*ratio;
      context.beginPath();
      context.moveTo(axisX-4,row);
      context.lineTo(axisX,row);
      context.stroke();
      context.fillText(axisLabel(value),axisX-7,row,columnWidth-11);
    }
  });
  context.fillStyle = labelColor;
  context.strokeStyle = chartColors.getPropertyValue('--edge').trim();
  const divisions = width<430 ? 2 : 4;
  for (let i=0;i<=divisions;i++) {
    const time = left+(right-left)*i/divisions;
    const column = x(time);
    context.beginPath();
    context.moveTo(column,top);
    context.lineTo(column,bottom);
    context.stroke();
    context.textAlign = i===0 ? 'left' : i===divisions ? 'right' : 'center';
    context.fillText(clock(time,right-left<10000),column,height-11);
  }
  context.save();
  context.beginPath();
  context.rect(origin,top-3,end-origin,bottom-top+6);
  context.clip();
  for (const signal of signals) {
    const scale = scales.get(scaleKey(signal));
    let previous,previousTime,previousGeneration;
    context.strokeStyle = context.fillStyle = traceColor(signal.color);
    context.lineWidth = 1.8;
    context.beginPath();
    for (const point of points) {
      const value = displayValue(signal,point.values.get(signal.address));
      const block=sampleBlock(point,signal.address);
      if (value===undefined) {
        if (block?.result!=='not-scheduled') previous=undefined;
        continue;
      }
      const time=sampleTime(point,block);
      const period=signal.legacyCsv ? signal.filePeriod : slowPollAddresses.includes(signal.address) ? slowPollMaxAge : point.period;
      if (cadenceGap(time-previousTime,period) || previousGeneration!==point.generation) previous=undefined;
      previousTime=time;
      previousGeneration=point.generation;
      const xx=x(time);
      const yy = y(value,scale);
      if (previous===undefined) {
        context.fillRect(xx-1,yy-1,3,3);
        context.moveTo(xx,yy);
      } else {
        if (scale.discrete) context.lineTo(xx,previous);
        context.lineTo(xx,yy);
      }
      previous = yy;
    }
    context.stroke();
  }
  context.restore();
  if (!hasData) {
    context.textAlign = 'center';
    context.fillStyle = labelColor;
    const message = !signals.length ? 'Вибери сигнали для відображення' : panel===sharedPlot && !history.length ?
      'Підключи ПЧ або запусти демо' : 'У цьому вікні немає вимірів';
    context.fillText(message,(origin+end)/2,(top+bottom)/2);
  }
  panel.view = {left,right,origin,end,points:points.filter(point=>point.time>=left)};
}
function showPoint(panel,event) {
  const view = panel.view;
  const tooltip = panel.tooltip;
  const x = event.offsetX;
  if (!view?.points.length || x<view.origin || x>view.end) {
    tooltip.hidden = true;
    return;
  }
  const time = view.left+(x-view.origin)/(view.end-view.origin)*(view.right-view.left);
  const point = view.points.reduce((best,row) => Math.abs(row.time-time)<Math.abs(best.time-time) ? row : best);
  const labels = panel.signals.map(signal => {
    const value = displayValue(signal,point.values.get(signal.address));
    const block=sampleBlock(point,signal.address);
    return signal.name+': '+(value===undefined ? '—' : numberText(value)+' '+chartUnit(signal))+
      (block?.end===undefined ? '' : ' · RX '+clock(sampleTime(point,block),true));
  });
  tooltip.textContent = [clock(point.time,view.right-view.left<10000),...labels].join('\n');
  tooltip.hidden = false;
  const {scrollLeft,clientWidth} = panel.viewport;
  tooltip.style.left = Math.max(scrollLeft+4,Math.min(x+8,scrollLeft+clientWidth-tooltip.offsetWidth-7))+'px';
  tooltip.style.top = '22px';
}
function diagnosticExport() {
  const log=diagnostics;
  if (!log) return null;
  const profiles=new Map();
  const cycles=(log.monitoring?history:[]).map((point,index)=>{
    const channels=point.profile?.channels || [];
    if (point.profile) profiles.set(point.profile.id,channels);
    return {cycle:point.cycle,profile:point.profile?.id,csvRow:index+2,trendUtc:new Date(point.time).toISOString(),
      start:point.start,end:point.end,period:point.period,interval:point.interval,generation:point.generation,
      reason:point.reason,blocks:point.blocks || [],samples:channels.map(channel=>{
        const {address}=channel,{quality,reason,block}=sampleQuality(point,address);
        const value=point.values.get(address);
        return {address,quality,reason,tx:block?.tx,value:value===undefined ? undefined : value*channel.displayFactor,
          csvValue:displayValue(sessionSignals.get(address) || channel,value)};
      })};
  });
  const events=log.events.values();
  return {format:'mfc710-rs-diagnostics',version:1,appVersion,session:log.id,
    serial:log.serial,connection:{portState:log.portState,initialProbe:log.initialProbe},device:{model:'MFC710',firmware:log.firmware ?? null},
    clock:{monoOrigin:log.origin,utcOrigin:new Date(log.utcOrigin).toISOString(),unit:'ms'},
    csvChannels:log.monitoring ? [...sessionSignals.values()].map(s=>({address:s.address,unit:chartUnit(s)})) : [],
    poll:{mode:$('pollMode').value,slowPeriod:slowPollMaxAge,last:log.summary},profiles:Object.fromEntries(profiles),
    limits:{cycles:maxHistory,evictedCycles:log.evicted || 0,clearedCycles:log.cleared,firstCycle:cycles[0]?.cycle,
      lastCycle:cycles.at(-1)?.cycle,events:log.events.limit,evictedEvents:log.events.dropped,
      firstEvent:events[0]?.seq,lastEvent:events.at(-1)?.seq,frames:log.frames.limit,evictedFrames:log.frames.dropped},
    counters:{...log.counters},statistics:{window:256,transactions:durationStats(log.transactions.values()),cycles:durationStats(log.durations.values())},
    control:{events:log.controlEvents.values(),evicted:log.controlEvents.dropped,lastBlock:log.lastControlBlock,
      transitions:log.controlTransitions || 0},
    unavailable:[...log.isolation.unavailable],events,frames:log.frames.values(),cycles};
}
function showLastControlBlock(log) {
  const event=log?.lastControlBlock;
  const text=event ? 'Останнє блокування керування · '+clock(log.at(event.mono),true)+' · '+event.message : '';
  if ($('diagnosticControl').textContent!==text) $('diagnosticControl').textContent=text;
}
function updateDiagnostics(force=false) {
  const log=diagnostics;
  showLastControlBlock(log);
  $('diagnosticSave').disabled=!log;
  $('diagnosticRetry').disabled=!session?.diagnostics || log.closed;
  if (!log) {
    $('diagnosticHealth').textContent='Очікування сеансу RS-485.';
    $('diagnosticStats').textContent=$('diagnosticLog').textContent='';
    return;
  }
  const summary=log.summary;
  const fresh=log.monitoring ? [...selected.keys()].filter(a=>currentWord(a)!==undefined).length : 0;
  const errors=Object.entries(log.counters).filter(([k])=>['timeout','crc','format','exception','incomplete','ambiguous','io','closed'].includes(k)).reduce((n,[,v])=>n+v,0);
  const stamp=log.lastSuccess===undefined ? '—' : clock(log.at(log.lastSuccess),true);
  const portLabels={'not-opened':'Порт ще не відкрито',open:'Порт відкритий',closing:'Закриття порту',
    closed:'Порт закритий','close-failed':'Помилка закриття порту'};
  $('diagnosticHealth').textContent=(portLabels[log.portState] ?? (log.closed ? 'Порт закритий' : 'Порт відкритий'))+
    ' · відповідь вузла у циклі '+(summary?.answered ? 'є' : '—')+' · актуальні '+fresh+'/'+selected.size+
    ' · отримано '+(summary?.valid ?? 0)+'/'+(summary?.scheduled ?? 0)+' · останній успішний обмін '+stamp+
    ' · транзакцій успішно '+log.counters.ok+' · помилок '+errors;
  if (!$('diagnosticsPanel').open) return;
  if (!force && log.nextDetailUpdate>log.now() && !log.closed) return;
  log.nextDetailUpdate=log.now()+500;
  const stats=durationStats(log.transactions.values());
  $('diagnosticStats').textContent=(stats ? 'Транзакції, мс · мін '+numberText(Math.round(stats.min))+' · сер '+Math.round(stats.mean)+
    ' · макс '+Math.round(stats.max)+' · p95 '+Math.round(stats.p95) : 'Очікування транзакцій')+
    ' · тайм-аути '+log.counters.timeout+' · CRC '+log.counters.crc+' · винятки '+log.counters.exception+
    ' · недоступні адреси '+log.isolation.unavailable.size+' · витіснено подій '+log.events.dropped;
  $('diagnosticLog').textContent=log.events.values().slice(-6).map(e=>
    '#'+e.seq+' '+clock(log.at(e.mono),true)+' · '+e.type+(e.stage ? ' · '+(serialStages[e.stage] ?? 'Початковий FC03 @2006') : '')+
    (e.tx ? ' #'+e.tx+' FC'+e.fn+' @'+e.first : '')+
    ' '+(e.result || e.reason || '')+(e.tabWasHidden ? ' · вкладку було приховано' : '')+
    (e.exceptionCode ? ' ('+e.exceptionCode+')' : '')).join('\n');
}
$('diagnosticsPanel').addEventListener('toggle',event=>{
  if (event.currentTarget.open) updateDiagnostics(true);
});
$('diagnosticFrames').addEventListener('change',()=>{if(diagnostics) diagnostics.detail=$('diagnosticFrames').checked;});
$('diagnosticRetry').addEventListener('click',()=>{
  if (!session?.diagnostics) return;
  // Застосувати між циклами, коли діагностичний запит уже завершився.
  diagnostics.retry=true;
  wakePoll?.();
});
$('diagnosticSave').addEventListener('click',()=>{
  const data=diagnosticExport();
  if (!data) return;
  const url=URL.createObjectURL(new Blob([JSON.stringify(data)],{type:'application/json'}));
  const link=document.createElement('a');
  link.href=url;link.download='mfc710-diagnostics-'+data.session+'.json';link.click();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
});
function ageReadings() {
  if (!session?.diagnostics) return;
  diagnostics.checkClock();
  let changed=false;
  for(const [address,reading] of latest) if(reading.fresh && !readingIsFresh(address,reading)) {
    reading.fresh=false;changed=true;
  }
  if(changed) {
    updateReadouts();
    if (![...selected.keys()].some(a=>currentWord(a)!==undefined)) status('Дані застаріли','bad','Очікування нового виміру.');
    updateDiagnostics();
  } else {
    flags.forEach((flag,i)=>{if (flag.displayGrace) updateFlagReadout(flag,i);});
  }
}
setInterval(ageReadings,500);
document.addEventListener('visibilitychange',()=>{
  session?.diagnostics?.visibilityChanged(document.visibilityState);
  ageReadings();
});
function exportCsv() {
  if (!history.length) return;
  const signals = [...sessionSignals.values()];
  const mode = sessionMode==='demo' ? 'Демо' : 'RS-485';
  const escape = value => '"'+String(value).replaceAll('"','""')+'"';
  const header = ['Час (UTC)','Джерело',...signals.map(signal =>
    signal.name+' ['+(signal.param ? signal.param : signal.code)+', '+signal.address+', '+chartUnit(signal)+']')];
  const lines = [header.map(escape).join(',')];
  for (const point of history) {
    const timestamp = new Date(point.time).toISOString();
    lines.push([escape(timestamp),escape(mode),...signals.map(signal=>displayValue(signal,point.values.get(signal.address)) ?? '')].join(','));
  }
  const blob = new Blob(['\ufeff',lines.join('\r\n'),'\r\n'],{type:'text/csv;charset=utf-8'});
  const link = document.createElement('a');
  const url = URL.createObjectURL(blob);
  link.href = url;
  link.download = 'mfc710-'+(sessionMode==='demo' ? 'demo-' : '')+new Date().toISOString().replaceAll(':','-').slice(0,19)+'.csv';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url),1000);
}

function* trendCsvRows(text) {
  const field = /(?:"((?:[^"]|"")*)"|([^",\r\n]*))(,|\r\n|\n|\r|$)/y;
  let row = [];
  while (field.lastIndex<text.length) {
    const match = field.exec(text);
    if (!match) throw new Error('Некоректний формат CSV.');
    row.push(match[1]===undefined ? match[2] : match[1].replaceAll('""','"'));
    if (match[3]!==',') {
      yield row;
      row = [];
    }
  }
  if (row.length) yield [...row,''];
}

function parseTrendCsv(text) {
  const rows = trendCsvRows(text.replace(/^\uFEFF/,''));
  const header = rows.next().value;
  if (header?.[0]!=='Час (UTC)' || header[1]!=='Джерело' || header.length<3) {
    throw new Error('Вибери CSV, збережений із розділу «Тренди» MFC710 RS Monitor.');
  }
  const addresses = new Set();
  const signals = header.slice(2).map((column,index) => {
    const match = /^(.+) \[([^,\]]+), (\d+), (.+)\]$/s.exec(column);
    if (!match) throw new Error('Некоректний заголовок сигналу.');
    const [,name,code,register,unit] = match;
    const address = Number(register);
    if (!Number.isSafeInteger(address) || address>65535 || addresses.has(address)) {
      throw new Error('Некоректна або повторна адреса сигналу.');
    }
    addresses.add(address);
    const spec = catalog[address-1000];
    return {address,name,code,csvUnit:unit,kind:spec?.code===code ? spec.kind : undefined,
      color:palette[index%palette.length],visible:true};
  });
  const points = [];
  const sources = new Set();
  let rowNumber = 1;
  let hasValues = false;
  for (const row of rows) {
    rowNumber++;
    if (row.length===1 && row[0]==='') continue;
    const [timestamp,source,...samples] = row;
    const time = Date.parse(timestamp);
    if (row.length!==header.length || !Number.isFinite(time) || new Date(time).toISOString()!==timestamp ||
        !['Демо','RS-485'].includes(source)) {
      throw new Error('Некоректні дані в рядку '+rowNumber+'.');
    }
    const values = new Map();
    samples.forEach((sample,index) => {
      if (sample==='') return;
      const value = Number(sample);
      if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(sample) || !Number.isFinite(value)) {
        throw new Error('Некоректне значення сигналу в рядку '+rowNumber+'.');
      }
      values.set(signals[index].address,value);
      hasValues = true;
    });
    points.push({time,values});
    sources.add(source);
  }
  if (!hasValues) throw new Error('У файлі немає вимірів для перегляду.');
  points.sort((a,b)=>a.time-b.time);
  for (const signal of signals) {signal.legacyCsv=true;signal.filePeriod=csvCadence(points,signal.address);}
  return {signals,points,sources:[...sources]};
}

function diagnosticTrend(text) {
  const file=JSON.parse(text);
  if (file?.format!=='mfc710-rs-diagnostics' || file.version!==1 || !Array.isArray(file.csvChannels) ||
      !Array.isArray(file.cycles) || !file.cycles.length || file.cycles.length>maxHistory) throw new Error('Потрібен файл діагностики MFC710 версії 1.');
  const names=new Map();
  for(const channels of Object.values(file.profiles)) for(const channel of channels) names.set(channel.address,channel);
  const signals=file.csvChannels.map(({address,unit},i)=>{
    if(!Number.isInteger(address) || typeof unit!=='string') throw new Error('Некоректний канал діагностики.');
    const channel=names.get(address);
    return {address,name:channel?.name ?? String(address),code:channel?.code ?? String(address),csvUnit:unit,
      kind:channel?.format?.type,color:palette[i%palette.length],visible:true};
  });
  let previous=-Infinity;
  const points=file.cycles.map(row=>{
    const time=Date.parse(file.clock.utcOrigin)+(row.end-file.clock.monoOrigin);
    if(!Number.isFinite(Date.parse(row.trendUtc)) || Math.abs(time-Date.parse(row.trendUtc))>=1.01 || !Number.isFinite(time) || time<previous || !Number.isFinite(row.end) ||
        !Array.isArray(row.blocks) || !Array.isArray(row.samples)) throw new Error('Некоректний цикл діагностики.');
    previous=time;
    const values=new Map(row.samples.filter(s=>s.quality==='valid' && Number.isFinite(s.csvValue)).map(s=>[s.address,s.csvValue]));
    const blocks=row.blocks.map(({first,count,end,result})=>{
      if(!Number.isInteger(first) || !Number.isInteger(count) || count<1 || count>125 ||
          end!==undefined && !Number.isFinite(end)) throw new Error('Некоректний блок діагностики.');
      return {first,count,end,result};
    });
    return {time,end:row.end,period:row.period,generation:row.generation,blocks,values};
  });
  return {signals,points,sources:['Діагностика RS-485']};
}

let trendFile;
let trendFilePlot;
let fileNavigation;
const trendFileResize = new ResizeObserver(paintTrendFile);
const trendFileDate = new Intl.DateTimeFormat('uk-UA',{dateStyle:'short',timeStyle:'medium'});

function paintTrendFile() {
  if (!trendFile || !$('trendFileDialog').open) return;
  const {points,signals} = trendFile;
  const {left,right} = fileNavigation.range();
  $('trendFileInterval').textContent = trendFileDate.format(left)+' – '+trendFileDate.format(right);
  trendFilePlot.signals = signals.filter(signal=>signal.visible);
  trendFilePlot.tooltip.hidden = true;
  paintPlot(trendFilePlot,left,right,visibleTrendPoints(points,left,right));
}

function showTrendFile(data,name) {
  trendFile = data;
  if (!trendFilePlot) {
    trendFilePlot = createPlot('Сигнали з файлу',trendFileResize);
    fileNavigation = createTrendNavigation(trendFilePlot,$('trendFileWindow'),$('trendFilePosition'),() => {
      const points = trendFile?.points;
      if (points) return {start:firstTrendTime(points[0]),end:points.at(-1).time};
    },paintTrendFile);
    $('trendFileChart').append(trendFilePlot.box);
  }
  $('trendFileInfo').textContent = name+' · '+data.sources.join(' / ')+' · Точок: '+data.points.length;
  $('trendFileSignals').replaceChildren(...data.signals.map(signal => {
    const label = document.createElement('label');
    label.className = 'row';
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.checked = signal.visible;
    checkbox.addEventListener('change',() => {
      signal.visible = checkbox.checked;
      paintTrendFile();
    });
    const chip = document.createElement('span');
    chip.className = 'chip';
    chip.style.background = traceColor(signal.color);
    label.append(checkbox,chip,signal.name+' ['+signal.code+']');
    return label;
  }));
  $('trendFileWindow').value = 'all';
  $('trendFileDialog').showModal();
  fileNavigation.reset();
  paintTrendFile();
}

const trendFileInput = $('trendFileInput');
$('openTrendFile').addEventListener('click',()=>trendFileInput.click());
trendFileInput.addEventListener('change',async () => {
  const file = trendFileInput.files[0];
  trendFileInput.value = '';
  if (!file) return;
  $('openTrendFile').disabled = true;
  $('trendFileError').textContent = '';
  try {
    const text=await file.text();
    showTrendFile(text.trimStart().startsWith('{') ? diagnosticTrend(text) : parseTrendCsv(text),file.name);
  } catch (error) {
    $('trendFileError').textContent = 'Не вдалося відкрити файл тренду. '+error.message;
  } finally {
    $('openTrendFile').disabled = false;
  }
});
$('trendFileDialog').addEventListener('close',() => {
  trendFile = undefined;
  trendFilePlot.signals = [];
  trendFilePlot.view = undefined;
  $('trendFileSignals').replaceChildren();
  $('openTrendFile').focus();
});

$('pollMode').addEventListener('change',()=>{
  updatePollUI();
  if ($('pollMode').value==='auto') wakePoll?.();
});
$('period').addEventListener('change',commitManualPeriod);
$('period').addEventListener('keydown',event=>{
  if (event.key!=='Enter') return;
  event.preventDefault();
  commitManualPeriod();
});
$('baud').addEventListener('change',resetPollTiming);
$('connect').addEventListener('click',connect);
$('disconnect').addEventListener('click',() => stopSession());
$('demo').addEventListener('click',() => {
  if (!selected.size) pumpPreset();
  run(newSession('demo'));
});
$('pause').addEventListener('click',() => setPause(frozenAt===null));
$('clear').addEventListener('click',() => {
  if (history.length && window.confirm('Очистити всі записані тренди поточного сеансу? Цю дію неможливо скасувати.')) clearHistory();
});
$('csv').addEventListener('click',exportCsv);
$('preset').addEventListener('click',pumpPreset);
$('search').addEventListener('input',listResults);
$('chooseSignals').addEventListener('click',() => {
  listResults();
  $('signalDialog').showModal();
  $('search').focus();
});
$('arm').addEventListener('change',() => {
  if (demonstration && $('arm').checked && !demonstration.manual) {
    demonstration.running = Boolean(currentWord(1061));
    demonstration.output = latest.get(40004)?.value ?? 0;
    demonstration.manual = true;
  }
  updateControls();
});
$('startDrive').addEventListener('click',() => requestCommand('start'));
$('startConfirmDialog').addEventListener('cancel',()=>{startConfirmation=null;});
$('startConfirmForm').addEventListener('submit',event=>{
  event.preventDefault();
  const confirmation=startConfirmation;
  startConfirmation=null;
  $('startConfirmDialog').close();
  if (event.submitter!==$('confirmDriveStart') || !confirmation) return;
  session?.diagnostics?.checkClock();
  if (session!==confirmation.session || commandBusy || !$('arm').checked ||
      session.diagnostics?.generation!==confirmation.generation || session.controlEpoch!==confirmation.controlEpoch) {
    commandFeedback('Пуск скасовано: умови керування змінилися. Перевір стан ПЧ і повтори дію.','bad');
    return;
  }
  enqueueOperatorCommand('start',confirmation.value,confirmation.clickedAt);
});
$('stopDrive').addEventListener('click',() => requestCommand('stop'));
$('resetFault').addEventListener('click',() => requestCommand('reset'));
$('frequency').addEventListener('invalid',event=>{
  event.preventDefault();
  const field=event.target;
  const reason=field.validity.rangeOverflow?'Максимум '+field.max+' '+$('driveUnit').textContent+'.':field.validationMessage;
  commandFeedback('Завдання '+(field.value || '—')+' відхилено. '+reason,'bad');
});
$('frequencyForm').addEventListener('submit',event => {
  event.preventDefault();
  if ($('frequency').reportValidity()) requestCommand('frequency',$('frequency').valueAsNumber*Number($('direction').value));
});
$('pidForm').addEventListener('submit',event => {
  event.preventDefault();
  if ($('pid').reportValidity()) requestCommand('pid',$('pid').valueAsNumber);
});
$('switchChannel').addEventListener('click',() => requestCommand('channel'));
$('setBlock').addEventListener('click',() => requestCommand('block',Number($('blockMode').value)));
$('clearBlock').addEventListener('click',() => requestCommand('unblock'));
const forceBoxes = [['forceStart',0x40],['forceSpeed',0x20],['forcePid',0x10]];
function showForceSelection(word) {
  forceBoxes.forEach(([id,bit])=>{ $(id).checked = Boolean(word&bit); });
}
$('forcePanel').addEventListener('toggle',updateControls);
$('applyForce').addEventListener('click',() => requestCommand('force',forceBoxes.reduce((mask,[id,bit]) => mask|($(id).checked ? bit : 0),0)));
$('applyInputs').addEventListener('click',() => requestCommand('inputs',forcedInputNodes.reduce((mask,node,index)=>mask|(node.checked ? 1<<index : 0),0)));
$('restoreInputs').addEventListener('click',() => requestCommand('restore'));
function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  const dark = theme==='dark';
  const label = dark ? 'Увімкнути світлу тему' : 'Увімкнути темну тему';
  $('theme').setAttribute('aria-pressed',String(dark));
  $('theme').setAttribute('aria-label',label);
  $('theme').title = label;
}
let preferredTheme;
try { preferredTheme = localStorage.getItem('rk-theme') || localStorage.getItem('mfc710-rs-theme'); } catch {}
applyTheme(['light','dark'].includes(preferredTheme) ? preferredTheme : (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'));
$('theme').addEventListener('click',() => {
  const theme = document.documentElement.dataset.theme==='dark' ? 'light' : 'dark';
  applyTheme(theme);
  try { localStorage.setItem('rk-theme',theme); } catch {}
  renderSignals();
});
$('demoFault').addEventListener('click',() => {
  if (!demonstration || session?.mode!=='demo') return;
  Object.assign(demonstration,{manual:true,running:false,fault:true});
  wakePoll?.();
});
$('help').addEventListener('click',() => $('helpDialog').showModal());
$('scale').addEventListener('click',openScales);
$('applyScale').addEventListener('click',applyScales);
if (serialAvailable()) {
  navigator.serial.addEventListener('disconnect',event => {
    if (source && (event.target===source.port || event.port===source.port)) stopSession('USB–RS‑485 адаптер від’єднано');
  });
} else {
  $('detail').textContent = 'Web Serial недоступний у цій вкладці. Для COM-порту відкрий файл у настільному Chrome або Edge. Демо доступне.';
}
initParameterPanel();
group0.slice(0,4).forEach(addSignal);
renderSignals();

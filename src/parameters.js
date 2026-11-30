'use strict';

function signed(raw) {
  return raw>=32768 ? raw-65536 : raw;
}
// Upper-case PLC ports take a literal; lower-case ports take a PCH source (Appendix B).
const plcFunctions = [
  ['Копіювання','a'], ['Сума','abc'], ['Множення / ділення','abc'], ['Інверсія суми','ab'],
  ['Модуль суми','ab'], ['Сума / різниця','abc'], ['Обмеження сигналами','abc'],
  ['Обмеження параметрами','aBC'], ['Зміщення','aB'], ['Перемикач 2 → 1','abc'],
  ['Пороговий перемикач','aBc'], ['Порівняння з добутком','abC'], ['Порівняння зі зміщенням','abC'],
  ['Вікно порівняння','abC'], ['Гістерезис','abC'], ['Масштабування 0–1000','aBC'],
  ['Нормування до 0–1000','aBC'], ['Вибірка / зберігання','ab'], ['АБО (OR)','abc'], ['І (AND)','abc'],
  ['Виключне АБО (XOR)','ab'], ['АБО-НІ (NOR)','abc'], ['І-НІ (NAND)','abc'], ['НІ (NOT)','a'],
  ['RS-тригер','ab'], ['D-тригер','abc'], ['Лічильник вгору/вниз','abc'], ['Лічильник вниз','abc'],
  ['Лічильник за модулем','abc'], ['Дільник частоти','abC'], ['Лічильник угору','abc'],
  ['Бінарний декодер','abc'], ['Одновібратор з параметрами','aBC'], ['Одновібратор з PCH','abc'],
  ['Генератор','aBC'], ['Затриманий імпульс','aBC'], ['Затримка вимкнення','abC'],
  ['Затримка увімкнення','abC'], ['Аналоговий фільтр','abC'], ['Швидкодіючий лічильник','aBc'],
  ['Секвенсор',''], ['Мультиплексор MUX1',''], ['Мультиплексор MUX2',''], ['Формувач кривої X → Y',''],
  null, ['Читання параметра','AB'], ['Читання Modbus','AB'], ['Запис Modbus','ABc'],
  ['Читання CAN','AB'], ['Запис CAN','ABc']
];
// TWERD MFC710, ред. 7.4, додатки A та C. PCH.188 є копією параметра 2.11.
const minimumReferenceFrequency = Object.freeze({min:-550,max:550,unit:'Гц',divisor:10,signed:true});
const plcEnableAddress = 45144;
const lastWritablePlcFunction = 39;

function physicalWord(format,word) {
  return (format.signed || format.min<0 ? signed(word) : word)/format.divisor;
}

function motorRatingFormat(word,shown,rated,unit) {
  const positiveDecimal=value=>typeof value==='string' && /^[0-9]+(?:[.,][0-9]+)?$/.test(value) ?
    Number(value.replace(',','.')) : NaN;
  const observed=positiveDecimal(shown), rating=positiveDecimal(rated);
  if (!Number.isInteger(word) || word<=0 || word>32767 || !(observed>0) || !(rating>0) || !Number.isFinite(rating)) return;
  const divisor=[10,100].find(candidate=>Math.abs(observed*candidate-word)<1e-7);
  if (!divisor || observed>2*rating) return;
  const max=Math.min(Math.floor(2*rating*divisor+1e-7),32767)/divisor;
  return {min:0,max,divisor,unit};
}

function plcFunctionAddress(spec) {
  if (spec?.group!==6 || spec.index<1 || spec.index>192) return undefined;
  return spec.address-(spec.index-1)%4;
}

function plcPortContext(spec,readWord) {
  const base = plcFunctionAddress(spec);
  if (base===undefined || spec.address===base) return undefined;
  const fn = readWord?.(base);
  const letter = 'ABC'[spec.address-base-1];
  const layout = plcFunctions[fn]?.[1];
  let role = 'unknown';
  if (layout!==undefined) {
    if (layout.includes(letter.toLowerCase())) role = 'pch';
    else if (layout.includes(letter)) role = 'literal';
    else role = 'unused';
  }
  let reason;
  if (!Number.isInteger(fn)) reason = 'Спочатку зчитай функцію блока '+spec.group+'.'+(base-46000)+'.';
  else if (role==='unknown' || fn>lastWritablePlcFunction) reason = 'Запис портів функції '+fn+' не підтверджено.';
  else if (role==='unused') reason = 'Функція '+fn+' не використовує вхід '+letter+'.';
  else if (role==='literal') reason = 'Вхід '+letter+' є числовою константою. Формат і межі запису не підтверджено.';
  return {base,fn,letter,role,reason};
}

function encodeParameter(spec,input,readWord) {
  if (!spec?.format || plcPortContext(spec,readWord)?.reason || typeof input!=='string' ||
      !/^[+-]?\d+(?:[.,]\d+)?$/.test(input)) return undefined;
  const {min,max,options,divisor} = spec.format;
  const value = Number(input.replace(',','.'));
  if (!Number.isFinite(value) || (options ? !Object.hasOwn(options,value) : value<min || value>max)) return undefined;
  const raw = Math.round(value*divisor);
  if (Math.abs(raw-value*divisor)>1e-7 || raw< -32768 || raw>65535) return undefined;
  return raw&0xffff;
}

function restoreInput(spec,word,readWord) {
  if (!spec?.format || !Number.isInteger(word) || word<0 || word>65535) return undefined;
  const input = String(physicalWord(spec.format,word));
  return encodeParameter(spec,input,readWord)===word ? input : undefined;
}

// План містить тільки явно вибрані оператором зміни. Залежності є умовами читання.
function planParameterWrites(catalog,requests,readWord,matchingPlcWords=[]) {
  const unchangedPlc = new Map(matchingPlcWords);
  const inputs = new Map(requests.map(change=>[change.address,change.input]));
  if (inputs.size!==requests.length) throw new Error('Повторна адреса у плані запису.');
  const targetFunction = address => inputs.has(address)
    ? encodeParameter(catalog.get(address),inputs.get(address)) : readWord(address);
  const entries = [];
  for (const {address,input,expected} of requests) {
    const spec = catalog.get(address);
    if (!spec?.format) throw new Error('Регістр '+address+' доступний лише для читання.');
    if (!Number.isInteger(expected) || expected!==readWord(address)) throw new Error('Зчитай актуальне значення '+spec.id+' і повтори перегляд.');
    const port = plcPortContext(spec,targetFunction);
    const word = encodeParameter(spec,input,targetFunction);
    if (word===undefined) throw new Error('Параметр '+spec.id+' · '+(port?.reason || 'Перевір діапазон і крок.'));
    if (word===expected) {
      if (spec.group===6) unchangedPlc.set(address,word);
      continue;
    }
    const guards = [];
    if (spec.group===6) {
      guards.push([plcEnableAddress,0]);
      if (port) guards.push([port.base,port.fn]);
    }
    entries.push({address,input,expected,word,guards});
  }
  const configuration = entries.filter(entry=>catalog.get(entry.address).group===6);
  const enable = entries.find(entry=>entry.address===plcEnableAddress);
  if (configuration.length && readWord(plcEnableAddress)!==0 && !(enable?.expected===1 && enable.word===0)) {
    throw new Error('Для зміни групи 6 зчитай 5.144. Якщо ПЛК активний, додай до плану явне вимкнення 5.144.');
  }
  for (const entry of configuration) {
    if (entry.address!==plcFunctionAddress(catalog.get(entry.address))) continue;
    for (let port=entry.address+1;port<=entry.address+3;port++) {
      if (unchangedPlc.has(port)) entry.guards.push([port,unchangedPlc.get(port)]);
    }
  }
  if (enable?.word===1) {
    const confirmed = new Map(unchangedPlc);
    for (const entry of configuration) {
      for (const [address,word] of entry.guards) if (address!==plcEnableAddress) confirmed.set(address,word);
      confirmed.set(entry.address,entry.word);
    }
    enable.guards = [...confirmed];
  }
  // У групі 6 номер функції завжди передує адресам трьох портів її блока.
  const phase = step => step.address!==plcEnableAddress ? 1 : step.word===0 ? 0 : 2;
  return entries.sort((a,b)=>phase(a)-phase(b) || a.address-b.address);
}

async function verifyWords(expectedWords,read) {
  for (const [address,expected] of expectedWords) {
    const actual = await read(address);
    if (actual!==expected) throw new Error('Регістр '+address+' змінився або недоступний. Повтори зчитування та перегляд плану.');
  }
}

async function executeParameterPlan(steps,{read,execute,permitted,verifyTarget,onProgress,checkpoint}) {
  const results = steps.map(step=>({address:step.address,status:'pending'}));
  let index = -1;
  let sent = false;
  let failure;
  const check = () => { if (!permitted()) throw new Error('Виконання зупинено або дозвіл скасовано.'); };
  const guardedRead = async address => { check(); await checkpoint?.(); check(); return read(address); };
  try {
    check();
    // Спочатку перевірити весь знімок. Заплановані нові значення з’являться між кроками.
    const planned = new Set(steps.map(step=>step.address));
    for (const [i,step] of steps.entries()) {
      index = i;
      await verifyWords([[step.address,step.expected],...step.guards.filter(([address])=>!planned.has(address))],guardedRead);
    }
    for (const [i,step] of steps.entries()) {
      index = i;
      sent = false;
      check();
      await checkpoint?.();
      check();
      if (verifyTarget) await verifyTarget();
      check();
      onProgress?.(i);
      await execute(step,()=>{ check(); sent=true; });
      results[i].status = 'confirmed';
    }
  } catch (error) {
    failure = error;
    if (index<0) return {results,failure};
    if (sent && !error.writeRejected) results[index].status = 'unknown';
    else if (permitted() || error.writeRejected) results[index].status = 'rejected';
  }
  return {results,failure};
}

if (typeof module!=='undefined') module.exports = {
  plcFunctions,lastWritablePlcFunction,signed,physicalWord,minimumReferenceFrequency,plcPortContext,encodeParameter,restoreInput,
  planParameterWrites,executeParameterPlan,verifyWords,motorRatingFormat
};

import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = new URL('../', import.meta.url);
const [mode,revision,...extra]=process.argv.slice(2);
const benchmark=mode==='--benchmark';
if (extra.length || mode && !benchmark || revision && !/^[a-f0-9]{7,40}$/i.test(revision)) {
  throw new Error('Використання: node scripts/browser-check.mjs [--benchmark [SHA]]');
}
const candidates = [
  process.env.CHROME_BIN,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
];
const browser = candidates.find(path => path && existsSync(path));
if (!browser) throw new Error('Для браузерних тестів укажіть шлях до Chrome/Edge у CHROME_BIN.');
const directory = mkdtempSync(join(tmpdir(), 'mfc710-browser-'));
function openFile(file,width) {
  return execFileSync(browser, [
    '--headless', '--disable-gpu', '--no-first-run', '--disable-background-networking',
    ...(width===undefined ? [] : ['--window-size='+width+',900']),
    '--user-data-dir='+join(directory,'profile'), ...(benchmark ? [] : ['--virtual-time-budget=12000']), '--dump-dom', pathToFileURL(file).href
  ], {encoding:'utf8', timeout:60000, maxBuffer:16*1024*1024, windowsHide:true, stdio:['ignore','pipe','pipe']});
}
try {
  const htmlPath = fileURLToPath(new URL('index.html', root));
  if (!openFile(htmlPath).includes('id="show-40004"')) throw new Error('Автономний HTML не створив початкових карток.');
  const html=revision ? execFileSync('git',['show',revision+':index.html'],{cwd:fileURLToPath(root),encoding:'utf8'}) :
    readFileSync(htmlPath,'utf8');
  const checks = readFileSync(new URL(benchmark ? 'tests/poll-benchmark.js' : 'tests/browser-cases.js',root),'utf8');
  const file = join(directory,'checks.html');
  writeFileSync(file,html.replace('</body>',()=>'<script>\n'+checks+'\n</script></body>'));
  for (const width of benchmark ? [undefined] : [1280,500]) {
    const result = openFile(file,width).match(/<pre id="test-result">([^<]+)<\/pre>/);
    if (!result) throw new Error('Браузерний сценарій не завершився'+(width===undefined ? '.' : ' за ширини '+width+' px.'));
    const results = JSON.parse(decodeURIComponent(result[1]));
    if (width!==undefined) console.log('Ширина вікна '+width+' px');
    for (const {name,error} of results) console.log((error?'FAIL ':'PASS ')+name+(error?' — '+error:''));
    if (!results.length || results.some(row=>row.error)) process.exitCode=1;
  }
} finally {
  rmSync(directory,{recursive:true,force:true,maxRetries:4,retryDelay:200});
}

import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = new URL('../', import.meta.url);
const output = new URL('index.html', root);
const normalizeNewlines = text => text.replaceAll('\r\n', '\n');
const readSource = path => normalizeNewlines(readFileSync(new URL(path, root), 'utf8'));

function buildHtml() {
  const sources = new Map([
    ['<!-- INLINE_CSS -->\n', 'src/styles.css'],
    ['<!-- INLINE_RTU -->\n', 'src/rtu.js'],
    ['<!-- INLINE_MEASUREMENTS -->\n', 'src/measurements.js'],
    ['<!-- INLINE_PARAMETERS -->\n', 'src/parameters.js'],
    ['<!-- INLINE_CATALOG -->\n', 'src/catalog.js'],
    ['<!-- INLINE_MAPS -->\n', 'src/maps.js'],
    ['<!-- INLINE_COMPARISON -->\n', 'src/comparison.js'],
    ['<!-- INLINE_JS -->\n', 'src/app.js'],
  ]);
  const template = readSource('src/index.html');
  for (const marker of sources.keys()) {
    if (template.split(marker).length !== 2) {
      throw new Error(`У src/index.html має бути рівно один маркер ${marker.trim()}.`);
    }
  }
  return template.replace(/<!-- INLINE_(?:CSS|RTU|MEASUREMENTS|PARAMETERS|CATALOG|MAPS|COMPARISON|JS) -->\n/g, marker => readSource(sources.get(marker)));
}

try {
  const [mode, ...extra] = process.argv.slice(2);
  if (extra.length || ![undefined, '--check', '--check-head'].includes(mode)) {
    throw new Error('Використання: node scripts/build.mjs [--check | --check-head]');
  }

  const html = buildHtml();
  if (mode === undefined) {
    writeFileSync(output, html, 'utf8');
    console.log('Зібрано index.html.');
  } else {
    const target = mode === '--check-head' ? 'HEAD:index.html' : 'index.html';
    const existing = mode === '--check-head'
      ? execFileSync('git', ['show', target], { cwd: fileURLToPath(root), encoding: 'utf8' })
      : readFileSync(output, 'utf8');
    if (normalizeNewlines(existing) !== html) {
      throw new Error(`${target} не відповідає джерелам. Виконайте node scripts/build.mjs.`);
    }
    console.log(`${target} відповідає джерелам.`);
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}

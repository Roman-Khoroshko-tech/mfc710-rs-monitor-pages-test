import {execFileSync} from 'node:child_process';
import {readdirSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

const cwd=fileURLToPath(new URL('../',import.meta.url));
const run=(...args)=>execFileSync(process.execPath,args,{cwd,stdio:'inherit'});
for (const directory of ['src','scripts','tests']) {
  for (const file of readdirSync(new URL('../'+directory+'/',import.meta.url)).sort()) {
    if (/\.m?js$/.test(file)) run('--check',directory+'/'+file);
  }
}
run('--test');
run('scripts/build.mjs','--check');

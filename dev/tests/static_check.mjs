import fs from 'node:fs';
import path from 'node:path';
import cp from 'node:child_process';
import {fileURLToPath} from 'node:url';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..');
const ext=path.join(root,'extension');
const errors=[], files=[];
function walk(p){for(const e of fs.readdirSync(p,{withFileTypes:true})){const f=path.join(p,e.name);if(e.isDirectory())walk(f);else files.push(f);}}
walk(path.join(ext,'src'));
const en=JSON.parse(fs.readFileSync(path.join(ext,'_locales/en/messages.json'),'utf8'));
const ru=JSON.parse(fs.readFileSync(path.join(ext,'_locales/ru/messages.json'),'utf8'));
for(const k of new Set([...Object.keys(en),...Object.keys(ru)]))if(!en[k]||!ru[k])errors.push('locale mismatch '+k);
let syntax=0;
for(const f of files){
 const text=fs.readFileSync(f,'utf8');
 if(f.endsWith('.js')){
   const r=cp.spawnSync(process.execPath,['--input-type=module','--check'],{input:text,encoding:'utf8'});
   if(r.status!==0)errors.push('syntax '+path.relative(root,f)+': '+r.stderr);else syntax++;
   for(const m of text.matchAll(/\bfrom\s+["'](\.[^"']+)["']/g))if(!fs.existsSync(path.resolve(path.dirname(f),m[1])))errors.push('missing import '+m[1]);
   for(const m of text.matchAll(/\bt\(["']([^"']+)["']/g))if(!en[m[1]])errors.push('missing message '+m[1]);
 }
 if(f.endsWith('.html')){
   for(const m of text.matchAll(/data-i18n(?:-html|-placeholder|-title)?="([^"]+)"/g))if(!en[m[1]])errors.push('missing HTML message '+m[1]);
   for(const m of text.matchAll(/(?:src|href)="([^"#]+)"/g))if(!/^[a-z]+:/i.test(m[1])&&!fs.existsSync(path.resolve(path.dirname(f),m[1])))errors.push('missing HTML reference '+m[1]);
 }
}
const manifest=JSON.parse(fs.readFileSync(path.join(ext,'manifest.json'),'utf8'));
for(const f of [manifest.background.service_worker,manifest.action.default_popup,manifest.options_ui.page,...Object.values(manifest.icons)])if(!fs.existsSync(path.join(ext,f)))errors.push('manifest reference '+f);
console.log(JSON.stringify({syntaxChecked:syntax,enKeys:Object.keys(en).length,ruKeys:Object.keys(ru).length,errors},null,2));
if(errors.length)process.exit(1);

const fs=require('fs'); const path=require('path');
const SRC=path.join(__dirname,'铁路工时管家_v6.3.0_source.html');
const OUT=path.join(__dirname,'铁路工时管家_v6.3.1_source.html');
let raw=fs.readFileSync(SRC,'utf8'); const hasCRLF=raw.indexOf('\r\n')>=0;
let c=hasCRLF?raw.replace(/\r\n/g,'\n'):raw;
const edits=[
 {n:'版本号',f:"var APP_VERSION = '6.3.0';",r:"var APP_VERSION = '6.3.1';"},
 {n:'页脚版本',f:'<span id="app-version">6.3.0</span>',r:'<span id="app-version">6.3.1</span>'},
 {n:'两站归并改为绝对差值判定',f:"if (sorted.length > 1 && sorted[0].km < 15 && sorted[1].km < 15 && sorted[0].km - sorted[1].km < 2) {",r:"if (sorted.length > 1 && sorted[0].km < 15 && sorted[1].km < 15 && Math.abs(sorted[0].km - sorted[1].km) < 2) {"}
];
let bad=false;
for(const e of edits){const i=c.indexOf(e.f); if(i<0){console.log('✗ '+e.n);bad=true;continue;}
 const j=c.indexOf(e.f,i+e.f.length); if(j>=0){console.log('✗ 重复 '+e.n);bad=true;continue;}
 c=c.slice(0,i)+e.r+c.slice(i+e.f.length); console.log('✓ '+e.n);}
if(bad){process.exit(1);}
if(hasCRLF)c=c.replace(/\n/g,'\r\n');
fs.writeFileSync(OUT,c,'utf8');
console.log('已生成 '+OUT+' 大小 '+Buffer.byteLength(c,'utf8'));

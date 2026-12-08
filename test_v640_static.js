// v6.2.0 静态检查：ID引用 / 函数引用 / 重复ID / 存储键
const fs = require('fs');
const path = require('path');

const file = path.join(__dirname, '铁路工时管家_v6.4.0_source.html');
const html = fs.readFileSync(file, 'utf8');

const scripts = [];
const re = /<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi;
let m;
while ((m = re.exec(html))) scripts.push(m[1]);
const js = scripts.join('\n');

// 1. HTML 中定义的 id
const htmlOnly = html.replace(/<script[\s\S]*?<\/script>/gi, '');
const definedIds = new Set();
for (const mm of htmlOnly.matchAll(/\sid="([^"]+)"/g)) definedIds.add(mm[1]);

// 2. JS 中通过 getElementById 引用的 id
const usedIds = new Set();
for (const mm of js.matchAll(/getElementById\(\s*'([^']+)'\s*\)/g)) usedIds.add(mm[1]);

// 动态生成或由旧版遗留的 id 白名单（页面渲染时才会出现）
const dynamicIds = new Set();
for (const mm of htmlOnly.matchAll(/id='([^']+)'/g)) dynamicIds.add(mm[1]);
for (const mm of js.matchAll(/id=\\?["']([A-Za-z0-9_-]+)\\?["']/g)) dynamicIds.add(mm[1]);

const missing = [...usedIds].filter(id => !definedIds.has(id) && !dynamicIds.has(id));

// 3. 重复 id
const idCount = {};
for (const mm of htmlOnly.matchAll(/\sid="([^"]+)"/g)) idCount[mm[1]] = (idCount[mm[1]] || 0) + 1;
const dupIds = Object.keys(idCount).filter(k => idCount[k] > 1);

// 4. 定义的内联函数名
const definedFns = new Set();
for (const mm of js.matchAll(/function\s+([A-Za-z_$][\w$]*)\s*\(/g)) definedFns.add(mm[1]);
for (const mm of js.matchAll(/(?:var|let|const)\s+([A-Za-z_$][\w$]*)\s*=\s*function/g)) definedFns.add(mm[1]);

// 5. onclick / onchange / oninput / onsubmit 里调用的函数
const handlerRe = /\bon(?:click|change|input|submit)="([^"]*)"/g;
const calledFns = new Set();
for (const mm of htmlOnly.matchAll(handlerRe)) {
  for (const f of mm[1].matchAll(/([A-Za-z_$][\w$]*)\s*\(/g)) calledFns.add(f[1]);
}
const builtin = new Set(['eval', 'return', 'if', 'switch', 'function']);
const undefinedFns = [...calledFns].filter(f => !definedFns.has(f) && !builtin.has(f));

// 6. localStorage 键清单
const storageKeys = new Set();
for (const mm of js.matchAll(/STORAGE_KEYS\s*=\s*\{([\s\S]*?)\}/g)) {
  for (const k of mm[1].matchAll(/(\w+)\s*:\s*'([^']+)'/g)) storageKeys.add(k[1] + '=' + k[2]);
}
for (const mm of js.matchAll(/(?:localStorage\.setItem|localStorage\.getItem)\(\s*'([^']+)'/g)) storageKeys.add('直接键: ' + mm[1]);

console.log('=== 静态检查结果 ===');
console.log('HTML 定义 id 数量: ' + definedIds.size);
console.log('JS 引用 id 数量: ' + usedIds.size);
console.log('缺失的 id 引用: ' + (missing.length ? missing.join(', ') : '无 ✓'));
console.log('重复 id: ' + (dupIds.length ? dupIds.join(', ') : '无 ✓'));
console.log('事件处理调用函数数: ' + calledFns.size + '，未定义: ' + (undefinedFns.length ? undefinedFns.join(', ') : '无 ✓'));

const expectFns = ['punchIn', 'punchOut', 'renderPunchCard', 'refreshLocation', 'updateLocationDisplay',
  'prefillLocationToForm', 'initStationPick', 'pickStation', 'calcDuration', 'formatDuration',
  'submitWorkHour', 'openWorkHourForm', 'renderDashboard', 'renderSettings', 'renderWorkHours', 'genId'];
const missingFns = expectFns.filter(f => !definedFns.has(f));
console.log('关键函数缺失: ' + (missingFns.length ? missingFns.join(', ') : '无 ✓'));

console.log('\n本地存储键:');
[...storageKeys].sort().forEach(k => console.log('  ' + k));

// 7. 结构完整性
const structChecks = [
  ['打卡卡片在首页', /<section id="page-dashboard"[\s\S]*?id="punch-status"/],
  ['出勤按钮绑定 punchIn', /onclick="punchIn\(\)"/],
  ['退勤按钮绑定 punchOut', /onclick="punchOut\(\)"/],
  ['工时表单含出勤地点', /name="wh_location"/],
  ['设置页含当前定位', /id="loc-current"/],
  ['启动调用自动定位', /refreshLocation\(true,\s*true\)/],
  ['版本号一致', /APP_VERSION = '6\.3\.1'[\s\S]*id="app-version">6\.3\.1</]
];
console.log('\n结构检查:');
structChecks.forEach(([name, rx]) => console.log('  ' + (rx.test(html) ? '✓ ' : '✗ ') + name));

// 8. 语法
let syntaxOk = true;
scripts.forEach((s, i) => { try { new Function(s); } catch (e) { syntaxOk = false; console.log('  脚本块' + (i + 1) + ' 语法错误: ' + e.message); } });
console.log('\nJS 语法: ' + (syntaxOk ? '全部通过 ✓' : '存在错误'));



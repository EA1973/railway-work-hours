// v6.2.2 修复：打卡工时改用真实时间戳结算，修复跨天漏退勤算错
const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, '铁路工时管家_v6.2.1_source.html');
const OUT = path.join(__dirname, '铁路工时管家_v6.2.2_source.html');

let raw = fs.readFileSync(SRC, 'utf8');
const hasCRLF = raw.indexOf('\r\n') >= 0;
let c = hasCRLF ? raw.replace(/\r\n/g, '\n') : raw;

const edits = [
  {
    name: '版本号 APP_VERSION',
    find: "var APP_VERSION = '6.2.1';",
    repl: "var APP_VERSION = '6.2.2';"
  },
  {
    name: '版本号 页脚',
    find: '<span id="app-version">6.2.1</span>',
    repl: '<span id="app-version">6.2.2</span>'
  },
  {
    name: '出勤记录写入时间戳',
    find: `  var rec = { date: nowDateStr(), time: nowHM(), location: loc, ts: Date.now() };`,
    repl: `  var rec = { date: nowDateStr(), time: nowHM(), location: loc, ts: Date.now() };`
  },
  {
    name: '退勤按真实时间戳结算',
    find: `  var off = { date: nowDateStr(), time: nowHM(), location: currentLocLabel() };
  var duration = calcDuration(p.onDuty.time, off.time);
  if (duration <= 0) { showToast('退勤时间需晚于出勤时间', 'error'); return; }
  if (duration > 20 * 60) { showToast('出勤已超过 20 小时，疑似漏退勤，请手动补录这条工时', 'error'); return; }`,
    repl: `  var off = { date: nowDateStr(), time: nowHM(), location: currentLocLabel() };
  // 优先用真实时间戳结算，避免跨天被按“时:分”算错
  var startTs = 0;
  if (p.onDuty.ts) {
    startTs = p.onDuty.ts;
  } else {
    var sdt = new Date((p.onDuty.date || nowDateStr()) + 'T' + (p.onDuty.time || '00:00'));
    startTs = isNaN(sdt.getTime()) ? 0 : sdt.getTime();
  }
  var duration = startTs ? Math.round((Date.now() - startTs) / 60000) : calcDuration(p.onDuty.time, off.time);
  if (duration <= 0) { showToast('退勤时间需晚于出勤时间', 'error'); return; }
  if (duration > 20 * 60) {
    showToast('出勤已 ' + Math.round(duration / 60) + ' 小时，疑似漏退勤，请手动补录这条工时', 'error');
    return;
  }`},
  {
    name: '跨天日期提示（记录日期=出勤日期）',
    find: `    date: p.onDuty.date,
    onDutyTime: p.onDuty.time,`,
    repl: `    date: p.onDuty.date,
    onDutyTime: p.onDuty.time,
    crossDay: off.date !== p.onDuty.date ? true : undefined,`
  }
];

// 出勤写入时间戳（punchIn 中的 rec 定义）
const recFind = `  var rec = { date: nowDateStr(), time: nowHM(), location: loc };
  if (c) { rec.lat = c.lat || null; rec.lng = c.lng || null; }`;
const recRepl = `  var rec = { date: nowDateStr(), time: nowHM(), location: loc, ts: Date.now() };
  if (c) { rec.lat = c.lat || null; rec.lng = c.lng || null; }`;
edits[2] = { name: '出勤记录写入时间戳', find: recFind, repl: recRepl };

let failed = false;
// 跳过重复的第 3 条（已被替换为真实锚点）
const realEdits = [edits[0], edits[1], edits[2], edits[3], edits[4]];
for (const e of realEdits) {
  const idx = c.indexOf(e.find);
  if (idx < 0) { console.log('✗ 未找到锚点: ' + e.name); failed = true; continue; }
  const second = c.indexOf(e.find, idx + e.find.length);
  if (second >= 0) { console.log('✗ 锚点重复: ' + e.name); failed = true; continue; }
  c = c.slice(0, idx) + e.repl + c.slice(idx + e.find.length);
  console.log('✓ ' + e.name);
}

if (failed) { console.log('\n存在失败项，未写出文件。'); process.exit(1); }

if (hasCRLF) c = c.replace(/\n/g, '\r\n');
fs.writeFileSync(OUT, c, 'utf8');
console.log('\n已生成: ' + OUT + '  大小 ' + Buffer.byteLength(c, 'utf8') + ' 字节');
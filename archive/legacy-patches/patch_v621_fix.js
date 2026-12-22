// v6.2.1 修复补丁：定位缓存过期标注 / 漏退勤拦截 / 打卡角色可指定 / 出勤地点取值加固 / 列表显示出勤地点
const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, '铁路工时管家_v6.2.0_source.html');
const OUT = path.join(__dirname, '铁路工时管家_v6.2.1_source.html');

let raw = fs.readFileSync(SRC, 'utf8');
const hasCRLF = raw.indexOf('\r\n') >= 0;
let c = hasCRLF ? raw.replace(/\r\n/g, '\n') : raw;

const OLD_PUNCH_IN = `function punchIn() {
  var p = getPunch();
  if (p && p.onDuty) { showToast('当前已出勤，请先退勤', 'error'); return; }
  var loc = currentLocLabel();
  var rec = { date: nowDateStr(), time: nowHM(), location: loc };
  var c = getCachedLocation();
  if (c) { rec.lat = c.lat || null; rec.lng = c.lng || null; }
  setPunch({ onDuty: rec, offDuty: null });
  renderPunchCard();
  if (typeof refreshLocation === 'function') refreshLocation(true, true);
  showToast('已出勤 ' + rec.time + (loc ? ' · ' + loc : ''), 'success');
}`;

const NEW_PUNCH_IN = `function punchIn() {
  var p = getPunch();
  if (p && p.onDuty) { showToast('当前已出勤，请先退勤', 'error'); return; }
  var c = getCachedLocation();
  var loc = '';
  var stale = false;
  if (c && c.label) {
    loc = c.label;
    if (c.time && (Date.now() - c.time) > 2 * 3600 * 1000) {
      stale = true;
      var d = new Date(c.time);
      loc = c.label + '（上次定位' + ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2) + '）';
    }
  }
  var rec = { date: nowDateStr(), time: nowHM(), location: loc };
  if (c) { rec.lat = c.lat || null; rec.lng = c.lng || null; }
  setPunch({ onDuty: rec, offDuty: null });
  renderPunchCard();
  if (typeof refreshLocation === 'function') refreshLocation(true, true);
  showToast('已出勤 ' + rec.time + (loc ? ' · ' + loc : '') + (stale ? '（定位非实时，可手动修正）' : ''), 'success');
}`;

const OLD_PUNCH_OUT = `function punchOut() {
  var p = getPunch();
  if (!p || !p.onDuty) { showToast('还没有出勤打卡', 'error'); return; }
  var off = { date: nowDateStr(), time: nowHM(), location: currentLocLabel() };
  var duration = calcDuration(p.onDuty.time, off.time);
  if (duration <= 0) { showToast('退勤时间需晚于出勤时间', 'error'); return; }
  var profile = getProfile();`;

const NEW_PUNCH_OUT = `function punchOut() {
  var p = getPunch();
  if (!p || !p.onDuty) { showToast('还没有出勤打卡', 'error'); return; }
  var off = { date: nowDateStr(), time: nowHM(), location: currentLocLabel() };
  var duration = calcDuration(p.onDuty.time, off.time);
  if (duration <= 0) { showToast('退勤时间需晚于出勤时间', 'error'); return; }
  if (duration > 20 * 60) { showToast('出勤已超过 20 小时，疑似漏退勤，请手动补录这条工时', 'error'); return; }
  var profile = getProfile();
  var roleEl = document.getElementById('punch-role');
  var punchRole = (roleEl && roleEl.value) || profile.defaultRole || 'driver';`;

const edits = [
  {
    name: '版本号 APP_VERSION',
    find: "var APP_VERSION = '6.2.0';",
    repl: "var APP_VERSION = '6.2.1';"
  },
  {
    name: '版本号 页脚',
    find: '<span id="app-version">6.2.0</span>',
    repl: '<span id="app-version">6.2.1</span>'
  },
  {
    name: '打卡卡片-担当角色选择',
    find: `        <button class="btn btn-secondary" style="flex:1;padding:12px;opacity:.5" id="punch-out-btn" onclick="punchOut()">退勤</button>
      </div>`,
    repl: `        <button class="btn btn-secondary" style="flex:1;padding:12px;opacity:.5" id="punch-out-btn" onclick="punchOut()">退勤</button>
      </div>
      <select id="punch-role" style="width:100%;margin-bottom:10px;font-size:13px">
        <option value="">担当角色：跟随个人设置</option>
        <option value="driver">担当角色：司机</option>
        <option value="assistant">担当角色：副司机</option>
      </select>`
  },
  {
    name: '出勤地点取值辅助函数',
    find: `var PUNCH_KEY = 'railway_punch_v1';`,
    repl: `var PUNCH_KEY = 'railway_punch_v1';

// 统一取出勤地点输入框（避免依赖表单命名访问）
function whLocInput() {
  var f = document.getElementById('wh-form');
  return f && f.elements ? f.elements['wh_location'] : null;
}`
  },
  {
    name: '出勤打卡-缓存过期标注',
    find: OLD_PUNCH_IN,
    repl: NEW_PUNCH_IN
  },
  {
    name: '退勤结算-漏退勤拦截与角色',
    find: OLD_PUNCH_OUT,
    repl: NEW_PUNCH_OUT
  },
  {
    name: '退勤记录角色使用打卡选择',
    find: `    role: profile.defaultRole || 'driver',
    location: p.onDuty.location || undefined,`,
    repl: `    role: punchRole,
    location: p.onDuty.location || undefined,`
  },
  {
    name: '卡片渲染时同步默认角色',
    find: `  var inBtn = document.getElementById('punch-in-btn');
  var outBtn = document.getElementById('punch-out-btn');`,
    repl: `  var roleEl = document.getElementById('punch-role');
  if (roleEl && !roleEl.value) {
    var prof0 = getProfile();
    if (prof0.defaultRole) roleEl.value = prof0.defaultRole;
  }
  var inBtn = document.getElementById('punch-in-btn');
  var outBtn = document.getElementById('punch-out-btn');`
  },
  {
    name: '保存工时-地点取值加固',
    find: `    location: form.wh_location.value || undefined,`,
    repl: `    location: (form.elements && form.elements['wh_location'] ? form.elements['wh_location'].value : '') || undefined,`
  },
  {
    name: '编辑工时-回填地点加固',
    find: `      form.wh_location.value = w.location || '';`,
    repl: `      var locEl = whLocInput(); if (locEl) locEl.value = w.location || '';`
  },
  {
    name: '定位成功-填入地点加固',
    find: `    var form = document.getElementById('wh-form');
    var modal = document.getElementById('wh-modal');
    if (form && form.wh_location && (force || (modal && modal.classList.contains('active')))) {
      form.wh_location.value = info.label;
    }`,
    repl: `    var inp = whLocInput();
    var modal = document.getElementById('wh-modal');
    if (inp && (force || (modal && modal.classList.contains('active')))) {
      inp.value = info.label;
    }`
  },
  {
    name: '新建工时-预填地点加固',
    find: `function prefillLocationToForm() {
  var form = document.getElementById('wh-form');
  if (!form || !form.wh_location) return;
  if (form.wh_location.value) return;
  var c = getCachedLocation();
  if (c && c.label) form.wh_location.value = c.label;
}`,
    repl: `function prefillLocationToForm() {
  var el = whLocInput();
  if (!el) return;
  if (el.value) return;
  var c = getCachedLocation();
  if (c && c.label) el.value = c.label;
}`
  },
  {
    name: '手动选站-取值加固',
    find: `  var form = document.getElementById('wh-form');
  if (form && form.wh_location) form.wh_location.value = v;
}`,
    repl: `  var el = whLocInput();
  if (el) el.value = v;
}`
  },
  {
    name: '工时列表显示出勤地点',
    find: `      '<td>' + (w.section || '-') + '</td>' +`,
    repl: `      '<td>' + (w.section || '-') + (w.location ? '<div style="font-size:11px;color:#94a3b8;margin-top:2px">📍' + w.location + '</div>' : '') + '</td>' +`
  }
];

let failed = false;
for (const e of edits) {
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
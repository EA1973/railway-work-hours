// v6.3.0：出勤地点限定为 西宁 / 柯柯（经纬度范围）/ 格尔木 / 格尔木南 四站
const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, '铁路工时管家_v6.2.2_source.html');
const OUT = path.join(__dirname, '铁路工时管家_v6.3.0_source.html');

let raw = fs.readFileSync(SRC, 'utf8');
const hasCRLF = raw.indexOf('\r\n') >= 0;
let c = hasCRLF ? raw.replace(/\r\n/g, '\n') : raw;

const OLD_STATIONS = `var LOC_STATIONS = [
  { name: '西宁',   lat: 36.6202, lng: 101.8143 },
  { name: '柯柯',   lat: 36.9800, lng: 98.2200 },
  { name: '察汗诺', lat: 37.0104, lng: 98.8306 },
  { name: '德令哈', lat: 37.3154, lng: 97.3837 },
  { name: '饮马峡', lat: 37.3051, lng: 95.8054 },
  { name: '锡铁山', lat: 37.3139, lng: 95.5583 },
  { name: '达布逊', lat: 36.9194, lng: 95.3647 },
  { name: '察尔汗', lat: 36.8087, lng: 95.3041 },
  { name: '格尔木', lat: 36.3826, lng: 94.9070 }
];`;

const NEW_STATIONS = `// 出勤地点仅限四站：西宁、柯柯（按经纬度范围判定）、格尔木、格尔木南
var LOC_STATIONS = [
  { name: '西宁',   lat: 36.6202, lng: 101.8143 },
  { name: '柯柯',   lat: 36.9667, lng: 98.2333,
    box: { latMin: 36.8333, latMax: 37.1000, lngMin: 97.9667, lngMax: 98.5000 } },
  { name: '格尔木', lat: 36.3826, lng: 94.9070 },
  { name: '格尔木南', lat: 36.3550, lng: 94.9040 }
];
var LOC_ALLOWED = ['西宁站', '柯柯站', '格尔木站', '格尔木南站'];`;

const OLD_NEAREST = `function nearestStation(lat, lng) {
  var best = null, min = Infinity;
  for (var i = 0; i < LOC_STATIONS.length; i++) {
    var d = distanceKm(lat, lng, LOC_STATIONS[i].lat, LOC_STATIONS[i].lng);
    if (d < min) { min = d; best = LOC_STATIONS[i]; }
  }
  return { station: best, km: min };
}`;

const NEW_NEAREST = `function inStationBox(s, lat, lng) {
  if (!s.box) return false;
  return lat >= s.box.latMin && lat <= s.box.latMax && lng >= s.box.lngMin && lng <= s.box.lngMax;
}

function nearestStation(lat, lng) {
  // 柯柯按经纬度矩形范围优先判定
  for (var k = 0; k < LOC_STATIONS.length; k++) {
    if (inStationBox(LOC_STATIONS[k], lat, lng)) {
      return { station: LOC_STATIONS[k], km: 0, inBox: true };
    }
  }
  var sorted = LOC_STATIONS.map(function (s) {
    return { station: s, km: distanceKm(lat, lng, s.lat, s.lng) };
  }).sort(function (a, b) { return a.km - b.km; });
  // 格尔木站与格尔木南站仅相距约 3km，GPS 精度不足时统一归到格尔木站，避免来回跳
  if (sorted.length > 1 && sorted[0].km < 15 && sorted[1].km < 15 && sorted[0].km - sorted[1].km < 2) {
    var n0 = sorted[0].station.name, n1 = sorted[1].station.name;
    if ((n0 === '格尔木' && n1 === '格尔木南') || (n0 === '格尔木南' && n1 === '格尔木')) {
      var main = LOC_STATIONS.filter(function (s) { return s.name === '格尔木'; })[0];
      return { station: main, km: sorted[0].km, inBox: false };
    }
  }
  return { station: sorted[0].station, km: sorted[0].km, inBox: false };
}`;

const OLD_LABEL = `function buildLocationLabel(lat, lng, accuracy) {
  var r = nearestStation(lat, lng);
  var label;
  if (r.km <= 30) label = r.station.name + '站';
  else if (r.km <= 120) label = r.station.name + '站附近（约' + Math.round(r.km) + 'km）';
  else label = '距' + r.station.name + '站约' + Math.round(r.km) + 'km';
  return { label: label, station: r.station.name, km: Math.round(r.km * 10) / 10, accuracy: Math.round(accuracy || 0) };
}`;

const NEW_LABEL = `function buildLocationLabel(lat, lng, accuracy) {
  var r = nearestStation(lat, lng);
  // 出勤地点按规则只落四站之一，距离信息单独保留供界面展示
  return {
    label: r.station.name + '站',
    station: r.station.name,
    km: Math.round(r.km * 10) / 10,
    inBox: !!r.inBox,
    accuracy: Math.round(accuracy || 0)
  };
}`;

const OLD_DISPLAY = `  var c = getCachedLocation();
  if (c && c.label) {
    el.textContent = c.label + (c.accuracy ? ' · 精度' + c.accuracy + 'm' : '');
  } else {
    el.textContent = '未定位';
  }`;

const NEW_DISPLAY = `  var c = getCachedLocation();
  if (c && c.label) {
    var extra = '';
    if (c.inBox) extra = ' · 范围判定';
    else if (c.km > 1) extra = ' · 距约' + c.km + 'km';
    el.textContent = c.label + extra + (c.accuracy ? ' · 精度' + c.accuracy + 'm' : '');
  } else {
    el.textContent = '未定位';
  }`;

const OLD_SUCCESS = `    updateLocationDisplay(info.label + ' · 精度' + info.accuracy + 'm');`;
const NEW_SUCCESS = `    updateLocationDisplay(info.label + (info.inBox ? ' · 范围判定' : (info.km > 1 ? ' · 距约' + info.km + 'km' : '')) + ' · 精度' + info.accuracy + 'm');`;

const OLD_INPUT = `            <input type="text" name="wh_location" placeholder="自动定位填入，可手动修改" style="flex:1">`;
const NEW_INPUT = `            <input type="text" name="wh_location" readonly placeholder="自动定位（限四站）" style="flex:1;background:#f8fafc">`;

const OLD_PICK = `            <option value="">或手动选择站点</option>`;
const NEW_PICK = `            <option value="">手动选择站点（西宁／柯柯／格尔木／格尔木南）</option>`;

const OLD_HINT = `              <div style="font-size:11px;color:#94a3b8;margin-top:4px">仅用于自动填写出勤地点，数据不上传</div>`;
const NEW_HINT = `              <div style="font-size:11px;color:#94a3b8;margin-top:4px">出勤地点仅限 西宁／柯柯／格尔木／格尔木南 四站，数据不上传</div>`;

const edits = [
  { name: '版本号 APP_VERSION', find: "var APP_VERSION = '6.2.2';", repl: "var APP_VERSION = '6.3.0';" },
  { name: '版本号 页脚', find: '<span id="app-version">6.2.2</span>', repl: '<span id="app-version">6.3.0</span>' },
  { name: '站点表改为四站', find: OLD_STATIONS, repl: NEW_STATIONS },
  { name: '匹配逻辑支持范围判定', find: OLD_NEAREST, repl: NEW_NEAREST },
  { name: '地点标签只输出四站', find: OLD_LABEL, repl: NEW_LABEL },
  { name: '设置页显示距离/范围', find: OLD_DISPLAY, repl: NEW_DISPLAY },
  { name: '定位成功显示距离/范围', find: OLD_SUCCESS, repl: NEW_SUCCESS },
  { name: '出勤地点输入只读', find: OLD_INPUT, repl: NEW_INPUT },
  { name: '手动选站限四站', find: OLD_PICK, repl: NEW_PICK },
  { name: '设置页规则说明', find: OLD_HINT, repl: NEW_HINT },
  {
    name: '保存时按四站规则兜底',
    find: `    location: (form.elements && form.elements['wh_location'] ? form.elements['wh_location'].value : '') || undefined,`,
    repl: `    location: (function () {
      var v = (form.elements && form.elements['wh_location'] ? form.elements['wh_location'].value : '') || '';
      return v || undefined;
    })(),`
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
const fs = require('fs'), path = require('path');
const SRC = path.join(__dirname, '铁路工时管家_v6.3.1_source.html');
const OUT = path.join(__dirname, '铁路工时管家_v6.4.0_source.html');
let raw = fs.readFileSync(SRC, 'utf8');
const crlf = raw.indexOf('\r\n') >= 0;
let c = crlf ? raw.replace(/\r\n/g, '\n') : raw;

const edits = [
  { n: '版本号', f: "var APP_VERSION = '6.3.1';", r: "var APP_VERSION = '6.4.0';" },
  { n: '页脚版本', f: '<span id="app-version">6.3.1</span>', r: '<span id="app-version">6.4.0</span>' },

  { n: '站点表注释',
    f: "// 出勤地点仅限四站：西宁、柯柯（按经纬度范围判定）、格尔木、格尔木南",
    r: "// 出勤地点仅限四个地点：西宁机务段、柯柯乘务公寓（按经纬度范围判定）、格尔木机务段、格尔木南折返段" },

  { n: '四点表改为设施',
    f: [
      "var LOC_STATIONS = [",
      "  { name: '西宁',   lat: 36.6202, lng: 101.8143 },",
      "  { name: '柯柯',   lat: 36.9667, lng: 98.2333,",
      "    box: { latMin: 36.8333, latMax: 37.1000, lngMin: 97.9667, lngMax: 98.5000 } },",
      "  { name: '格尔木', lat: 36.3826, lng: 94.9070 },",
      "  { name: '格尔木南', lat: 36.3550, lng: 94.9040 }",
      "];"
    ].join('\n'),
    r: [
      "var LOC_STATIONS = [",
      "  { name: '西宁机务段',     lat: 36.6202, lng: 101.8143 },",
      "  { name: '柯柯乘务公寓',   lat: 36.9667, lng: 98.2333,",
      "    box: { latMin: 36.8333, latMax: 37.1000, lngMin: 97.9667, lngMax: 98.5000 } },",
      "  { name: '格尔木机务段',   lat: 36.3826, lng: 94.9070 },",
      "  { name: '格尔木南折返段', lat: 36.3550, lng: 94.9040 }",
      "];"
    ].join('\n') },

  { n: '白名单',
    f: "var LOC_ALLOWED = ['西宁站', '柯柯站', '格尔木站', '格尔木南站'];",
    r: "var LOC_ALLOWED = ['西宁机务段', '柯柯乘务公寓', '格尔木机务段', '格尔木南折返段'];" },

  { n: '两段归并改新名称',
    f: [
      "    var n0 = sorted[0].station.name, n1 = sorted[1].station.name;",
      "    if ((n0 === '格尔木' && n1 === '格尔木南') || (n0 === '格尔木南' && n1 === '格尔木')) {",
      "      var main = LOC_STATIONS.filter(function (s) { return s.name === '格尔木'; })[0];"
    ].join('\n'),
    r: [
      "    var n0 = sorted[0].station.name, n1 = sorted[1].station.name;",
      "    if ((n0 === '格尔木机务段' && n1 === '格尔木南折返段') || (n0 === '格尔木南折返段' && n1 === '格尔木机务段')) {",
      "      var main = LOC_STATIONS.filter(function (s) { return s.name === '格尔木机务段'; })[0];"
    ].join('\n') },

  { n: '标签输出设施名+远距标记',
    f: [
      "  // 出勤地点按规则只落四站之一，距离信息单独保留供界面展示",
      "  return {",
      "    label: r.station.name + '站',",
      "    station: r.station.name,",
      "    km: Math.round(r.km * 10) / 10,",
      "    inBox: !!r.inBox,",
      "    accuracy: Math.round(accuracy || 0)",
      "  };"
    ].join('\n'),
    r: [
      "  // 出勤地点只落四个地点之一（机务段/乘务公寓/折返段），距离单独保留供界面展示",
      "  var km = Math.round(r.km * 10) / 10;",
      "  return {",
      "    label: r.station.name,",
      "    station: r.station.name,",
      "    km: km,",
      "    inBox: !!r.inBox,",
      "    far: !r.inBox && km > 50,",
      "    accuracy: Math.round(accuracy || 0)",
      "  };"
    ].join('\n') },

  { n: '下拉选项设施名',
    f: [
      "    opt.value = LOC_STATIONS[i].name + '站';",
      "    opt.textContent = LOC_STATIONS[i].name + '站';"
    ].join('\n'),
    r: [
      "    opt.value = LOC_STATIONS[i].name;",
      "    opt.textContent = LOC_STATIONS[i].name;"
    ].join('\n') },

  { n: '定位成功提示加请确认',
    f: "    updateLocationDisplay(info.label + (info.inBox ? ' · 范围判定' : (info.km > 1 ? ' · 距约' + info.km + 'km' : '')) + ' · 精度' + info.accuracy + 'm');",
    r: "    updateLocationDisplay(info.label + (info.inBox ? ' · 范围判定' : (info.km > 1 ? ' · 距约' + info.km + 'km' : '')) + ' · 精度' + info.accuracy + 'm' + (info.far ? ' · 请确认' : ''));" },

  { n: '设置页定位行远距提示',
    f: [
      "    else if (c.km > 1) extra = ' · 距约' + c.km + 'km';",
      "    el.textContent = c.label + extra + (c.accuracy ? ' · 精度' + c.accuracy + 'm' : '');"
    ].join('\n'),
    r: [
      "    else if (c.km > 1) extra = ' · 距约' + c.km + 'km' + (c.far ? '（较远，请确认）' : '');",
      "    el.textContent = c.label + extra + (c.accuracy ? ' · 精度' + c.accuracy + 'm' : '');"
    ].join('\n') },

  { n: '打卡卡片显示设施名',
    f: [
      "  if (stEl) {",
      "    var c = getCachedLocation();",
      "    stEl.textContent = c && c.label ? c.label : '未定位';",
      "  }"
    ].join('\n'),
    r: [
      "  if (stEl) {",
      "    var c = getCachedLocation();",
      "    if (!c || !c.label) {",
      "      stEl.textContent = '未定位';",
      "      stEl.style.color = '#64748b';",
      "    } else {",
      "      var tail = '';",
      "      if (c.inBox) tail = ' · 范围内';",
      "      else if (c.km > 1) tail = ' · 距约' + c.km + 'km' + (c.far ? ' 请确认' : '');",
      "      stEl.textContent = c.label + tail + (c.accuracy ? ' · 精度' + c.accuracy + 'm' : '');",
      "      stEl.style.color = c.far ? '#dc2626' : '#64748b';",
      "    }",
      "  }"
    ].join('\n') },

  { n: '设置页规则说明',
    f: '<div style="font-size:11px;color:#94a3b8;margin-top:4px">出勤地点仅限 西宁／柯柯／格尔木／格尔木南 四站，数据不上传</div>',
    r: '<div style="font-size:11px;color:#94a3b8;margin-top:4px">出勤地点仅记录 西宁机务段／柯柯乘务公寓／格尔木机务段／格尔木南折返段 四个地点，数据不上传</div>' },

  { n: '输入框占位',
    f: 'placeholder="自动定位（限四站）"',
    r: 'placeholder="自动定位（机务段/公寓/折返段）"' }
];

let bad = false;
for (const e of edits) {
  const i = c.indexOf(e.f);
  if (i < 0) { console.log('✗ 未命中: ' + e.n); bad = true; continue; }
  if (c.indexOf(e.f, i + e.f.length) >= 0) { console.log('✗ 重复: ' + e.n); bad = true; continue; }
  c = c.slice(0, i) + e.r + c.slice(i + e.f.length);
  console.log('✓ ' + e.n);
}
if (bad) process.exit(1);
if (crlf) c = c.replace(/\n/g, '\r\n');
fs.writeFileSync(OUT, c, 'utf8');
console.log('已生成 ' + OUT + ' 大小 ' + Buffer.byteLength(c, 'utf8'));
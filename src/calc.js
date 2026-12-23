// ========== calc.js —— 纯计算层（无 DOM、无存储依赖，可单元测试） ==========

var LOC_CACHE_KEY = 'railway_location_v1';
// 出勤地点：西宁机务段、柯柯乘务公寓（按经纬度范围判定）、格尔木机务段、格尔木南折返段，以及格敦铁路马海站、鱼卡站
var LOC_STATIONS = [
  { name: '西宁机务段',     lat: 36.607309, lng: 101.824648 },
  { name: '柯柯乘务公寓',   lat: 36.985816, lng: 98.259610,
    box: { latMin: 36.8333, latMax: 37.1000, lngMin: 97.9667, lngMax: 98.5000 } },
  { name: '格尔木机务段',   lat: 36.386530, lng: 94.889983 },
  { name: '格尔木南折返段', lat: 36.353873, lng: 94.886166 },
  { name: '马海站',         lat: 38.393440, lng: 94.361207 },
  { name: '鱼卡站',         lat: 38.073589, lng: 94.964302 }
];
var LOC_ALLOWED = ['西宁机务段', '柯柯乘务公寓', '格尔木机务段', '格尔木南折返段', '马海站', '鱼卡站'];

// 首装引导中的车间/线路选项；西一、西二暂无独立交路模板，沿用用户可维护的通用区段。
var WORKSHOP_OPTIONS = [
  { id: 'mhai-dunhuang', name: '马海/敦煌线', preset: 'mhai-dunhuang' },
  { id: 'xiyi-workshop', name: '西一车间', preset: '' },
  { id: 'xier-workshop', name: '西二车间', preset: '' }
];

var MAHAI_DUNHUANG_SECTIONS = [
  '柯柯-马海',
  '马海-柯柯',
  '马海-格尔木',
  '格尔木-马海',
  '柯柯-格尔木',
  '格尔木-柯柯'
];

function getWorkshopOption(id) {
  for (var i = 0; i < WORKSHOP_OPTIONS.length; i++) {
    if (WORKSHOP_OPTIONS[i].id === id) return WORKSHOP_OPTIONS[i];
  }
  return null;
}

function getSectionPresetByWorkshop(id) {
  var option = getWorkshopOption(id);
  if (option && option.preset === 'mhai-dunhuang') return MAHAI_DUNHUANG_SECTIONS.slice();
  return [];
}

function distanceKm(lat1, lng1, lat2, lng2) {
  var R = 6371;
  var dLat = (lat2 - lat1) * Math.PI / 180;
  var dLng = (lng2 - lng1) * Math.PI / 180;
  var a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
          Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
          Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function inStationBox(s, lat, lng) {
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
  if (sorted.length > 1 && sorted[0].km < 15 && sorted[1].km < 15 && Math.abs(sorted[0].km - sorted[1].km) < 2) {
    var n0 = sorted[0].station.name, n1 = sorted[1].station.name;
    if ((n0 === '格尔木机务段' && n1 === '格尔木南折返段') || (n0 === '格尔木南折返段' && n1 === '格尔木机务段')) {
      var main = LOC_STATIONS.filter(function (s) { return s.name === '格尔木机务段'; })[0];
      return { station: main, km: sorted[0].km, inBox: false };
    }
  }
  return { station: sorted[0].station, km: sorted[0].km, inBox: false };
}

function buildLocationLabel(lat, lng, accuracy) {
  var r = nearestStation(lat, lng);
  // 出勤地点只落配置站点之一，距离单独保留供界面展示
  var km = Math.round(r.km * 10) / 10;
  return {
    label: r.station.name,
    station: r.station.name,
    km: km,
    inBox: !!r.inBox,
    far: !r.inBox && km > 50,
    accuracy: Math.round(accuracy || 0)
  };
}

// 把定位地点归到大站：格尔木南折返段与格尔木机务段同属格尔木枢纽
function hubOfLocation(location) {
  var s = String(location || '');
  if (!s) return '';
  if (s.indexOf('西宁') >= 0) return '西宁';
  if (s.indexOf('柯柯') >= 0) return '柯柯';
  if (s.indexOf('格尔木') >= 0) return '格尔木';
  if (s.indexOf('马海') >= 0) return '马海';
  if (s.indexOf('鱼卡') >= 0) return '鱼卡';
  return '';
}

var HUB_CANONICAL_STATION = {
  '西宁': '西宁机务段',
  '柯柯': '柯柯乘务公寓',
  '格尔木': '格尔木机务段',
  '马海': '马海站',
  '鱼卡': '鱼卡站'
};

function canonicalStationLabel(hub) {
  return HUB_CANONICAL_STATION[hub] || '';
}

// 解析“柯柯-马海”这类两站交路；环形或多站点交路不强行推断端点。
function sectionEndpoints(sectionName) {
  var name = String(sectionName || '').trim();
  if (!name) return null;
  var parts = name.split('-');
  if (parts.length !== 2) return null;
  var startHub = hubOfLocation(parts[0]);
  var endHub = hubOfLocation(parts[1]);
  if (!startHub || !endHub || startHub === endHub) return null;
  return {
    startHub: startHub,
    endHub: endHub,
    startLabel: canonicalStationLabel(startHub),
    endLabel: canonicalStationLabel(endHub)
  };
}

function sectionLocationPlan(sectionName, startLocation, endLocation) {
  var endpoints = sectionEndpoints(sectionName);
  if (!endpoints) return null;
  var startHub = hubOfLocation(startLocation || '');
  var endHub = hubOfLocation(endLocation || '');
  return {
    startHub: endpoints.startHub,
    endHub: endpoints.endHub,
    startLabel: endpoints.startLabel,
    endLabel: endpoints.endLabel,
    startMatches: startHub ? startHub === endpoints.startHub : null,
    endMatches: endHub ? endHub === endpoints.endHub : null
  };
}

// 按起终点 GPS 归属大致判断值乘区段（仅覆盖默认长交路，同站折返返回空由用户手动选择）
var SECTION_BY_HUB_PAIR = {
  '西宁|柯柯': '西宁-柯柯',
  '柯柯|西宁': '柯柯-西宁',
  '柯柯|格尔木': '柯柯-格尔木',
  '格尔木|柯柯': '格尔木-柯柯',
  '柯柯|马海': '柯柯-马海',
  '马海|柯柯': '马海-柯柯',
  '马海|格尔木': '马海-格尔木',
  '格尔木|马海': '格尔木-马海',
  '西宁|格尔木': '西宁-格尔木',
  '格尔木|西宁': '格尔木-西宁'
};
function guessSectionFromStations(startLabel, endLabel) {
  var a = hubOfLocation(startLabel);
  var b = hubOfLocation(endLabel);
  if (!a || !b || a === b) return '';
  return SECTION_BY_HUB_PAIR[a + '|' + b] || '';
}

function calcDuration(onDuty, offDuty) {
  var a = onDuty.split(':').map(Number);
  var b = offDuty.split(':').map(Number);
  var start = a[0] * 60 + a[1];
  var end = b[0] * 60 + b[1];
  if (end < start) end += 24 * 60; // 跨天
  return end - start;
}
function formatDuration(min) {
  if (!min || min <= 0) return '0小时0分钟';
  return Math.floor(min / 60) + '小时' + (min % 60) + '分钟';
}
function fmtMoney(n) {
  return '¥' + Number(n).toFixed(2);
}
function roleLabel(r) {
  if (r === 'driver') return '司机';
  if (r === 'assistant') return '副司机';
  if (r === 'both') return '共同';
  return r || '';
}
function roleBadgeClass(r) {
  if (r === 'driver') return 'badge-driver';
  if (r === 'assistant') return 'badge-assistant';
  if (r === 'both') return 'badge-both';
  return 'badge-default';
}
function trainTypeLabel(t) {
  if (t === 'passenger') return '客车';
  if (t === 'freight') return '货车';
  return '';
}
function todayStr() {
  var d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth()+1).padStart(2,'0') + '-' + String(d.getDate()).padStart(2,'0');
}

// ---------- Toast ----------

function dateStr(d) {
  return d.getFullYear() + '-' + String(d.getMonth()+1).padStart(2,'0') + '-' + String(d.getDate()).padStart(2,'0');
}

function getDateRange(dimension) {
  var today = dateStr(new Date());
  if (dimension === 'day') return { start: today, end: today };
  var period = payPeriodOfDate(today);
  return { start: period.start, end: period.end };
}

function getPayPeriodRange() {
  var range = getDateRange('month');
  return {
    start: range.start,
    end: range.end,
    startDate: new Date(range.start + 'T00:00:00'),
    endDate: new Date(range.end + 'T00:00:00')
  };
}

function inRange(dateStrVal, range) {
  return dateStrVal >= range.start && dateStrVal <= range.end;
}

function getNextPayday() {
  return nextPaydayFrom(new Date());
}

// ---------- 计薪周期（26 日 ~ 次月 25 日）与计薪年 ----------
// 约定：周期以「结束月」命名。2025-12-26 ~ 2026-01-25 记为 2026 年 1 月周期，归 2026 计薪年。
var PAY_PERIOD_START_DAY = 26;
var PAY_PERIOD_END_DAY = 25;

function parseYMD(s) {
  var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(s || ''));
  if (!m) return null;
  return { y: +m[1], m: +m[2], d: +m[3] };
}

// 记录归属的计薪年（分键依据）：12-26 及以后归下一年
function payYearOfDate(s) {
  var p = parseYMD(s);
  if (!p) return new Date().getFullYear();
  return (p.m === 12 && p.d >= PAY_PERIOD_START_DAY) ? p.y + 1 : p.y;
}

// 某日期所属的计薪周期：{ start, end, payYear, label }
function payPeriodOfDate(s) {
  var p = parseYMD(s);
  if (!p) return null;
  var sy, sm, ey, em;
  if (p.d <= PAY_PERIOD_END_DAY) {
    sy = p.m === 1 ? p.y - 1 : p.y;
    sm = p.m === 1 ? 12 : p.m - 1;
    ey = p.y; em = p.m;
  } else {
    sy = p.y; sm = p.m;
    ey = p.m === 12 ? p.y + 1 : p.y;
    em = p.m === 12 ? 1 : p.m + 1;
  }
  var start = sy + '-' + String(sm).padStart(2, '0') + '-' + PAY_PERIOD_START_DAY;
  var end = ey + '-' + String(em).padStart(2, '0') + '-' + PAY_PERIOD_END_DAY;
  return { start: start, end: end, payYear: ey, payMonth: em, label: ey + '年' + em + '月周期' };
}

// 发薪日：每月 18 日，遇周六提前到 17 日、遇周日推后到 19 日
function paydayOfMonth(y, m) {
  var d = new Date(y, m - 1, 18);
  var w = d.getDay();
  if (w === 6) d.setDate(17);
  else if (w === 0) d.setDate(19);
  return d;
}

// 从指定日期起算的下一个发薪日（纯函数版本，便于测试）
function nextPaydayFrom(date) {
  var base = date || new Date();
  var y = base.getFullYear(), m = base.getMonth() + 1;
  var today = new Date(y, m - 1, base.getDate());
  var p = paydayOfMonth(y, m);
  if (today > p) p = m === 12 ? paydayOfMonth(y + 1, 1) : paydayOfMonth(y, m + 1);
  return p;
}

// 发薪倒计时文案：发薪日当天不显示“0 天”或“今天 天”
function paydayCountdownView(diffDays) {
  if ((diffDays || 0) <= 0) {
    return { count: '今天', unit: '', label: '今日发薪' };
  }
  return { count: String(diffDays), unit: '天', label: '距离发薪' };
}

// 超劳分钟数：超出月度阈值的部分
function overtimeMinutes(totalMinutes, thresholdHours) {
  var th = (thresholdHours || 176) * 60;
  return Math.max(0, (totalMinutes || 0) - th);
}

// 工时汇总（纯函数）：按职务拆分总时长与超劳
function summarizeWorkHours(list, thresholdHours) {
  var out = { total: 0, driver: 0, assistant: 0, driverOvertime: 0, assistantOvertime: 0 };
  (list || []).forEach(function (w) {
    var d = +w.duration || 0;
    out.total += d;
    if (w.role === 'driver') out.driver += d;
    else if (w.role === 'assistant') out.assistant += d;
  });
  out.driverOvertime = overtimeMinutes(out.driver, thresholdHours);
  out.assistantOvertime = overtimeMinutes(out.assistant, thresholdHours);
  return out;
}

// ---------- Node 单元测试出口（浏览器忽略） ----------
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    LOC_STATIONS: LOC_STATIONS,
    LOC_ALLOWED: LOC_ALLOWED,
    WORKSHOP_OPTIONS: WORKSHOP_OPTIONS,
    MAHAI_DUNHUANG_SECTIONS: MAHAI_DUNHUANG_SECTIONS,
    getWorkshopOption: getWorkshopOption,
    getSectionPresetByWorkshop: getSectionPresetByWorkshop,
    distanceKm: distanceKm,
    inStationBox: inStationBox,
    nearestStation: nearestStation,
    buildLocationLabel: buildLocationLabel,
    hubOfLocation: hubOfLocation,
    canonicalStationLabel: canonicalStationLabel,
    sectionEndpoints: sectionEndpoints,
    sectionLocationPlan: sectionLocationPlan,
    guessSectionFromStations: guessSectionFromStations,
    calcDuration: calcDuration,
    formatDuration: formatDuration,
    fmtMoney: fmtMoney,
    roleLabel: roleLabel,
    trainTypeLabel: trainTypeLabel,
    getDateRange: getDateRange,
    getPayPeriodRange: getPayPeriodRange,
    dateStr: dateStr,
    inRange: inRange,
    getNextPayday: getNextPayday,
    parseYMD: parseYMD,
    payYearOfDate: payYearOfDate,
    payPeriodOfDate: payPeriodOfDate,
    paydayOfMonth: paydayOfMonth,
    nextPaydayFrom: nextPaydayFrom,
    paydayCountdownView: paydayCountdownView,
    overtimeMinutes: overtimeMinutes,
    summarizeWorkHours: summarizeWorkHours
  };
}
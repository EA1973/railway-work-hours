// ========== storage.js —— 数据持久化层（localStorage / 计薪年分键 / 迁移 / 备份） ==========

var STORAGE_KEYS = {
  workHours: '__railway_work_hours',
  crewExpenses: '__railway_crew_expenses',
  overtimeConfig: '__railway_overtime_config',
  userProfile: '__railway_user_profile',
};

var DEFAULT_CONFIG = {
  standardHoursPerDay: 10,
  monthlyOvertimeThresholdHours: 176,
  driverOvertimeRate: 50,
  assistantOvertimeRate: 40,
};

var DEFAULT_PROFILE = {
  name: '',
  employeeId: '',
  defaultTrainType: '',
  defaultRole: '',
  workshopId: '',
  workshopName: ''
};

// ---------- 数据层 ----------
function loadData(key, fallback) {
  try {
    var raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw);
  } catch(e) { return fallback; }
}
function saveData(key, val) {
  try {
    localStorage.setItem(key, JSON.stringify(val));
    return true;
  } catch(e) {
    console.error('本地设置保存失败:', key, e);
    return false;
  }
}
function readJSONSetting(key, fallback) {
  return loadData(key, fallback);
}
function writeJSONSetting(key, val) {
  return saveData(key, val);
}
function removeSetting(key) {
  try { localStorage.removeItem(key); } catch (e) { console.error('本地设置删除失败:', key, e); }
}
function genId(prefix) {
  return prefix + '-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
}

// 初始化：首次启动做一次旧数据迁移（幂等），再补齐配置默认值
function initData() {
  migrateStorage();
  if (!localStorage.getItem(STORAGE_KEYS.overtimeConfig)) saveData(STORAGE_KEYS.overtimeConfig, DEFAULT_CONFIG);
  if (!localStorage.getItem(STORAGE_KEYS.userProfile)) saveData(STORAGE_KEYS.userProfile, DEFAULT_PROFILE);
}

function getConfig() { return loadData(STORAGE_KEYS.overtimeConfig, DEFAULT_CONFIG); }
function setConfig(obj) { saveData(STORAGE_KEYS.overtimeConfig, obj); }
function getProfile() { return loadData(STORAGE_KEYS.userProfile, DEFAULT_PROFILE); }
function setProfile(obj) { saveData(STORAGE_KEYS.userProfile, obj); }

function getPunch() {
  try { return JSON.parse(localStorage.getItem(PUNCH_KEY) || 'null'); } catch (e) { return null; }
}
function setPunch(p) {
  try {
    if (p) localStorage.setItem(PUNCH_KEY, JSON.stringify(p));
    else localStorage.removeItem(PUNCH_KEY);
    return true;
  } catch (e) {
    console.error('打卡状态保存失败:', e);
    return false;
  }
}

function cacheLocation(info) {
  try { localStorage.setItem(LOC_CACHE_KEY, JSON.stringify(info)); }
  catch (e) { console.warn('定位缓存写入失败:', e); }
}
function getCachedLocation() {
  try { return JSON.parse(localStorage.getItem(LOC_CACHE_KEY) || 'null'); } catch (e) { return null; }
}

// ---------- 计薪年分键存储（schema v2） ----------
// 旧版把全部记录塞在单个 key 里，读写都要整块 JSON.parse/stringify。
// v2 按「计薪年」分键：__railway_work_hours_y2026，读写只碰当年数据。
var SCHEMA_VERSION = 2;
var SCHEMA_KEY = 'railway_schema_version';
var SCHEMA_MIGRATED_AT = 'railway_schema_migrated_at';
var LEGACY_KEEP_MS = 30 * 24 * 60 * 60 * 1000; // 旧键保留 30 天，可回滚

var YEAR_PREFIX = {
  workHours: '__railway_work_hours_y',
  crewExpenses: '__railway_crew_expenses_y'
};
var LEGACY_KEY = {
  workHours: STORAGE_KEYS.workHours,
  crewExpenses: STORAGE_KEYS.crewExpenses
};

var __yearCache = { workHours: {}, crewExpenses: {} };

function yearKeyOf(kind, year) { return YEAR_PREFIX[kind] + year; }

// 写入失败不再静默：抛错由 UI 捕获并强提示（旧版正是静默吞掉 QuotaExceededError）
function saveDataSafe(key, val) {
  var json;
  try { json = JSON.stringify(val); }
  catch (e) { throw new Error('数据序列化失败：' + e.message); }
  try {
    localStorage.setItem(key, json);
    return true;
  } catch (e) {
    var quota = (e && (e.name === 'QuotaExceededError' || e.code === 22 || e.code === 1014));
    if (typeof showToast === 'function') {
      showToast(quota ? '存储空间已满，本次保存失败，请先导出备份' : '保存失败：' + (e && e.message), 'error');
    }
    throw e;
  }
}

function readYear(kind, year) {
  if (Object.prototype.hasOwnProperty.call(__yearCache[kind], year)) return __yearCache[kind][year];
  var arr = loadData(yearKeyOf(kind, year), []);
  if (!Array.isArray(arr)) arr = [];
  __yearCache[kind][year] = arr;
  return arr;
}

function writeYear(kind, year, arr) {
  saveDataSafe(yearKeyOf(kind, year), arr);
  __yearCache[kind][year] = arr;
  return true;
}

// 扫描已存在的年份键
function knownYears(kind) {
  var prefix = YEAR_PREFIX[kind], out = [];
  try {
    for (var i = 0; i < localStorage.length; i++) {
      var k = localStorage.key(i);
      if (k && k.indexOf(prefix) === 0) {
        var y = parseInt(k.slice(prefix.length), 10);
        if (!isNaN(y)) out.push(y);
      }
    }
  } catch (e) {
    console.warn('扫描计薪年键失败:', e);
  }
  return out.sort(function (a, b) { return a - b; });
}

function allRecords(kind) {
  var years = knownYears(kind);
  var cur = new Date().getFullYear();
  if (years.indexOf(cur) < 0) years.push(cur);
  if (years.indexOf(cur + 1) < 0) years.push(cur + 1);
  var out = [];
  years.sort(function (a, b) { return a - b; }).forEach(function (y) {
    out = out.concat(readYear(kind, y));
  });
  // 旧单键兜底：迁移未完成或迁移被中断时，旧数据依然可读
  var legacy = loadData(LEGACY_KEY[kind], null);
  if (Array.isArray(legacy) && legacy.length) {
    var seen = {};
    out.forEach(function (x) { if (x && x.id) seen[x.id] = true; });
    legacy.forEach(function (x) {
      if (!x || !x.id || seen[x.id]) return;
      seen[x.id] = true;
      out.push(x);
    });
  }
  return out;
}

function groupByPayYear(arr) {
  var map = {};
  (arr || []).forEach(function (rec) {
    var y = payYearOfDate(rec && rec.date);
    (map[y] = map[y] || []).push(rec);
  });
  return map;
}

// 单条写入（crash-safe）：先写新键成功，再从旧键剔除
function saveRecord(kind, rec, oldDate) {
  if (!rec || !rec.id) throw new Error('saveRecord: 记录缺少 id');
  var newYear = payYearOfDate(rec.date);
  var oldYear = oldDate ? payYearOfDate(oldDate) : null;

  var target = readYear(kind, newYear).filter(function (x) { return x.id !== rec.id; });
  target.unshift(rec);
  writeYear(kind, newYear, target); // 新数据先落地

  if (oldYear !== null && oldYear !== newYear) {
    var src = readYear(kind, oldYear).filter(function (x) { return x.id !== rec.id; });
    writeYear(kind, oldYear, src); // 旧键剔除；即便此处失败，读取时按 id 去重也不会重复
  }
  return true;
}

function deleteRecordById(kind, id, dateHint) {
  var years = knownYears(kind);
  var hy = dateHint ? payYearOfDate(dateHint) : null;
  if (hy !== null && years.indexOf(hy) < 0) years.push(hy);
  var removed = false;
  years.forEach(function (y) {
    var arr = readYear(kind, y);
    if (!arr.some(function (x) { return x.id === id; })) return;
    writeYear(kind, y, arr.filter(function (x) { return x.id !== id; }));
    removed = true;
  });
  return removed;
}

// 全量写入（导入备份时用）
function setAllRecords(kind, arr) {
  var grouped = groupByPayYear(arr);
  var years = knownYears(kind);
  Object.keys(grouped).forEach(function (y) {
    writeYear(kind, +y, grouped[y]);
    if (years.indexOf(+y) < 0) years.push(+y);
  });
  years.forEach(function (y) {
    if (!grouped[y]) writeYear(kind, y, []);
  });
  return true;
}

// ---------- 旧数据迁移（幂等：中断后重跑会按 id 去重合并） ----------
function migrateStorage() {
  var version = parseInt(localStorage.getItem(SCHEMA_KEY) || '0', 10);
  if (version >= SCHEMA_VERSION) { cleanupLegacyIfDue(); return { migrated: false }; }

  var moved = 0;
  ['workHours', 'crewExpenses'].forEach(function (kind) {
    var legacy = loadData(LEGACY_KEY[kind], null);
    if (!Array.isArray(legacy) || !legacy.length) return;
    var grouped = groupByPayYear(legacy);
    Object.keys(grouped).forEach(function (y) {
      var year = +y;
      var existing = readYear(kind, year);
      var seen = {};
      existing.forEach(function (x) { seen[x.id] = true; });
      var merged = existing.slice();
      grouped[y].forEach(function (x) {
        if (x && x.id && !seen[x.id]) { merged.push(x); seen[x.id] = true; moved++; }
      });
      writeYear(kind, year, merged);
    });
  });

  localStorage.setItem(SCHEMA_KEY, String(SCHEMA_VERSION));
  localStorage.setItem(SCHEMA_MIGRATED_AT, String(Date.now()));
  return { migrated: true, moved: moved };
}

// 旧键保留期结束后清理（失败不影响使用）
function cleanupLegacyIfDue() {
  var at = parseInt(localStorage.getItem(SCHEMA_MIGRATED_AT) || '0', 10);
  if (!at || Date.now() - at < LEGACY_KEEP_MS) return;
  ['workHours', 'crewExpenses'].forEach(function (kind) {
    if (localStorage.getItem(LEGACY_KEY[kind]) !== null) {
      try { localStorage.removeItem(LEGACY_KEY[kind]); }
      catch (e) { console.warn('旧存储键清理失败:', kind, e); }
    }
  });
}

// ---------- 工时/费用对外读写接口（计薪年分键，旧单键仅作迁移兜底） ----------
function getWorkHours() { return allRecords('workHours'); }
function getExpenses() { return allRecords('crewExpenses'); }
function setWorkHours(arr) { return setAllRecords('workHours', arr); }
function setExpenses(arr) { return setAllRecords('crewExpenses', arr); }

// ---------- Node 单元测试出口（浏览器忽略） ----------
if (typeof module !== 'undefined' && module.exports) {
  // Node 环境下把 calc.js 的函数挂到全局，模拟浏览器同一作用域的行为
  var __calc = require('./calc.js');
  Object.keys(__calc).forEach(function (k) { if (k !== 'default') global[k] = __calc[k]; });

  module.exports = {
    SCHEMA_VERSION: SCHEMA_VERSION,
    YEAR_PREFIX: YEAR_PREFIX,
    yearKeyOf: yearKeyOf,
    readYear: readYear,
    writeYear: writeYear,
    knownYears: knownYears,
    allRecords: allRecords,
    groupByPayYear: groupByPayYear,
    saveRecord: saveRecord,
    deleteRecordById: deleteRecordById,
    setAllRecords: setAllRecords,
    migrateStorage: migrateStorage,
    cleanupLegacyIfDue: cleanupLegacyIfDue,
    buildBackup: buildBackup,
    getConfig: getConfig,
    DEFAULT_CONFIG: DEFAULT_CONFIG,
    getProfile: getProfile,
    setProfile: setProfile,
    DEFAULT_PROFILE: DEFAULT_PROFILE,
    readJSONSetting: readJSONSetting,
    writeJSONSetting: writeJSONSetting,
    removeSetting: removeSetting,
    getWorkHours: function () { return allRecords('workHours'); },
    getExpenses: function () { return allRecords('crewExpenses'); }
  };
}

// ---------- 备份 ----------
function buildBackup() {
  return {
    schemaVersion: SCHEMA_VERSION,
    app: 'railway-work-hours',
    exportedAt: new Date().toISOString(),
    workHours: getWorkHours(),
    crewExpenses: getExpenses(),
    overtimeConfig: getConfig(),
    userProfile: getProfile(),
    punch: getPunch(),
    sectionList: readJSONSetting('sectionList', []),
    sectionRates: readJSONSetting('sectionRates', {})
  };
}
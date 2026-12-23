// storage.js 单元测试：分键、迁移、崩溃安全、配额错误、备份
const test = require('node:test');
const assert = require('node:assert');

// ---- 简易 localStorage 实现（含配额模拟） ----
function makeStorage() {
  const map = new Map();
  let quotaHit = false;
  return {
    get length() { return map.size; },
    key(i) { return Array.from(map.keys())[i] ?? null; },
    getItem(k) { return map.has(k) ? map.get(k) : null; },
    setItem(k, v) {
      if (quotaHit) {
        const e = new Error('quota exceeded');
        e.name = 'QuotaExceededError';
        throw e;
      }
      map.set(k, String(v));
    },
    removeItem(k) { map.delete(k); },
    clear() { map.clear(); },
    _dump() { return Object.fromEntries(map); },
    _setQuota(v) { quotaHit = v; },
    _seed(k, v) { map.set(k, typeof v === 'string' ? v : JSON.stringify(v)); }
  };
}

function freshStore(seed) {
  const ls = makeStorage();
  if (seed) Object.keys(seed).forEach(k => ls._seed(k, seed[k]));
  global.localStorage = ls;
  delete require.cache[require.resolve('../src/storage.js')];
  delete require.cache[require.resolve('../src/calc.js')];
  const storage = require('../src/storage.js');
  return { ls, storage };
}

const rec = (id, date, extra) => Object.assign({ id, date, duration: 600, role: 'driver', createdAt: 1 }, extra || {});

test('迁移：旧单键按计薪年拆到年键，旧键保留', () => {
  const { ls, storage } = freshStore({
    '__railway_work_hours': [
      rec('a1', '2025-12-25'),
      rec('a2', '2025-12-26'),
      rec('a3', '2026-03-10')
    ]
  });
  const r = storage.migrateStorage();
  assert.strictEqual(r.migrated, true);
  assert.strictEqual(r.moved, 3);

  const dump = ls._dump();
  assert.ok(dump['__railway_work_hours_y2025'], '2025 年键存在');
  assert.ok(dump['__railway_work_hours_y2026'], '2026 年键存在');
  assert.strictEqual(JSON.parse(dump['__railway_work_hours_y2025']).length, 1);
  assert.strictEqual(JSON.parse(dump['__railway_work_hours_y2026']).length, 2);
  assert.ok(dump['__railway_work_hours'], '旧键在保留期内不应删除');
  assert.strictEqual(dump['railway_schema_version'], '2');
});

test('迁移幂等：重复执行不产生重复记录', () => {
  const { storage } = freshStore({
    '__railway_work_hours': [rec('b1', '2026-02-01'), rec('b2', '2026-02-02')]
  });
  storage.migrateStorage();
  const second = storage.migrateStorage();
  assert.strictEqual(second.migrated, false);
  assert.strictEqual(storage.getWorkHours().length, 2);
});

test('迁移中断可恢复：只搬了一半也能收敛', () => {
  const { ls, storage } = freshStore({
    '__railway_work_hours': [rec('c1', '2026-02-01'), rec('c2', '2026-02-02')],
    '__railway_work_hours_y2026': [rec('c1', '2026-02-01')] // 模拟只写入了一条
  });
  storage.migrateStorage();
  const ids = storage.getWorkHours().map(x => x.id).sort();
  assert.deepStrictEqual(ids, ['c1', 'c2']);
});

test('旧键兜底：schema 已升级但旧键还有数据时仍可读', () => {
  const { ls, storage } = freshStore({
    'railway_schema_version': '2',
    '__railway_work_hours': [rec('d1', '2026-04-01')]
  });
  assert.strictEqual(storage.getWorkHours().length, 1);
});

test('新增记录写入对应计薪年键', () => {
  const { ls, storage } = freshStore();
  storage.saveRecord('workHours', rec('e1', '2025-12-28'));
  storage.saveRecord('workHours', rec('e2', '2026-01-03'));
  const dump = ls._dump();
  assert.strictEqual(JSON.parse(dump['__railway_work_hours_y2026']).length, 2);
  assert.strictEqual(storage.getWorkHours().length, 2);
});

test('跨年改期：先写新键，旧键不残留（不产生重复）', () => {
  const { storage } = freshStore();
  storage.saveRecord('workHours', rec('f1', '2025-12-25'));
  assert.strictEqual(storage.getWorkHours().length, 1);

  storage.saveRecord('workHours', Object.assign(rec('f1', '2025-12-26'), { duration: 300 }), '2025-12-25');
  const list = storage.getWorkHours();
  assert.strictEqual(list.length, 1, '不能出现两条同 id 记录');
  assert.strictEqual(list[0].duration, 300);
  assert.strictEqual(storage.readYear('workHours', 2025).length, 0, '2025 键应已剔除');
  assert.strictEqual(storage.readYear('workHours', 2026).length, 1);
});

test('删除记录：能从正确的年份键移除', () => {
  const { storage } = freshStore();
  storage.saveRecord('workHours', rec('g1', '2025-12-27'));
  storage.saveRecord('workHours', rec('g2', '2026-02-01'));
  const ok = storage.deleteRecordById('workHours', 'g1', '2025-12-27');
  assert.strictEqual(ok, true);
  assert.deepStrictEqual(storage.getWorkHours().map(x => x.id), ['g2']);
});

test('全量写入（导入）：按计薪年分组并清空未出现的年份', () => {
  const { ls, storage } = freshStore();
  storage.saveRecord('workHours', rec('h0', '2024-05-01'));
  storage.setAllRecords('workHours', [
    rec('h1', '2025-12-26'),
    rec('h2', '2026-05-05')
  ]);
  assert.strictEqual(storage.readYear('workHours', 2024).length, 0);
  assert.strictEqual(storage.readYear('workHours', 2026).length, 2);
  assert.strictEqual(storage.getWorkHours().length, 2);
});

test('配额超限：写入抛错而不是静默丢数据', () => {
  const { ls, storage } = freshStore();
  ls._setQuota(true);
  assert.throws(() => storage.saveRecord('workHours', rec('i1', '2026-03-03')), /quota|exceeded/i);
  ls._setQuota(false);
  assert.strictEqual(storage.getWorkHours().length, 0, '失败的写入不应污染读取结果');
});

test('备份结构：含 schemaVersion 与全部数据域', () => {
  const { storage } = freshStore();
  storage.saveRecord('workHours', rec('j1', '2026-06-06'));
  storage.saveRecord('crewExpenses', { id: 'k1', date: '2026-06-07', amount: 120, type: 'meal', role: 'driver', trainNumber: 'X1' });
  const b = storage.buildBackup();
  assert.strictEqual(b.schemaVersion, 2);
  assert.ok(b.exportedAt);
  assert.strictEqual(b.workHours.length, 1);
  assert.strictEqual(b.crewExpenses.length, 1);
  assert.ok(b.overtimeConfig && b.userProfile !== undefined);
});

test('工时与费用互不干扰', () => {
  const { storage } = freshStore();
  storage.saveRecord('workHours', rec('l1', '2026-07-01'));
  storage.saveRecord('crewExpenses', { id: 'm1', date: '2026-07-01', amount: 50, type: 'meal', role: 'driver', trainNumber: 'X2' });
  assert.strictEqual(storage.getWorkHours().length, 1);
  assert.strictEqual(storage.getExpenses().length, 1);
  storage.deleteRecordById('workHours', 'l1', '2026-07-01');
  assert.strictEqual(storage.getExpenses().length, 1);
});

test('默认加班费率只有一套且为当前配置', () => {
  const { storage } = freshStore();
  assert.deepStrictEqual(storage.getConfig(), {
    standardHoursPerDay: 10,
    monthlyOvertimeThresholdHours: 176,
    driverOvertimeRate: 50,
    assistantOvertimeRate: 40
  });
});

test('个人设置默认包含车间/线路字段', () => {
  const { storage } = freshStore();
  const profile = storage.getProfile();
  assert.strictEqual(profile.workshopId, '');
  assert.strictEqual(profile.workshopName, '');
});

test('通用设置读写保持 JSON 类型', () => {
  const { storage } = freshStore();
  storage.writeJSONSetting('sectionRates', { '西宁-柯柯': 60 });
  assert.deepStrictEqual(storage.readJSONSetting('sectionRates', {}), { '西宁-柯柯': 60 });
  storage.writeJSONSetting('setupCompleted', true);
  assert.strictEqual(storage.readJSONSetting('setupCompleted', false), true);
  storage.removeSetting('setupCompleted');
  assert.strictEqual(storage.readJSONSetting('setupCompleted', false), false);
});
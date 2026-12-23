// calc.js 纯函数单元测试（node --test）
const test = require('node:test');
const assert = require('node:assert');
const calc = require('../src/calc.js');

test('跨天工时：22:30 出勤 → 次日 06:00 退勤 = 450 分钟', () => {
  assert.strictEqual(calc.calcDuration('22:30', '06:00'), 450);
});

test('同日工时：08:00 → 18:00 = 600 分钟', () => {
  assert.strictEqual(calc.calcDuration('08:00', '18:00'), 600);
});

test('formatDuration 边界', () => {
  assert.strictEqual(calc.formatDuration(0), '0小时0分钟');
  assert.strictEqual(calc.formatDuration(65), '1小时5分钟');
  assert.strictEqual(calc.formatDuration(600), '10小时0分钟');
});

test('计薪年归属：12-25 属当年，12-26 起归下一年', () => {
  assert.strictEqual(calc.payYearOfDate('2025-12-25'), 2025);
  assert.strictEqual(calc.payYearOfDate('2025-12-26'), 2026);
  assert.strictEqual(calc.payYearOfDate('2025-12-31'), 2026);
  assert.strictEqual(calc.payYearOfDate('2026-01-01'), 2026);
  assert.strictEqual(calc.payYearOfDate('2026-01-25'), 2026);
  assert.strictEqual(calc.payYearOfDate('2026-06-26'), 2026);
});

test('计薪周期：12-26~01-25 归 2026 年 1 月周期', () => {
  const p = calc.payPeriodOfDate('2025-12-26');
  assert.strictEqual(p.start, '2025-12-26');
  assert.strictEqual(p.end, '2026-01-25');
  assert.strictEqual(p.payYear, 2026);
  assert.strictEqual(p.payMonth, 1);

  const p2 = calc.payPeriodOfDate('2026-01-25');
  assert.strictEqual(p2.start, '2025-12-26');
  assert.strictEqual(p2.end, '2026-01-25');

  const p3 = calc.payPeriodOfDate('2026-01-26');
  assert.strictEqual(p3.start, '2026-01-26');
  assert.strictEqual(p3.end, '2026-02-25');
  assert.strictEqual(p3.payMonth, 2);

  const p4 = calc.payPeriodOfDate('2025-12-25');
  assert.strictEqual(p4.start, '2025-11-26');
  assert.strictEqual(p4.end, '2025-12-25');
  assert.strictEqual(p4.payYear, 2025);
});

test('计薪周期连续性：相邻周期首尾相接无空隙', () => {
  let d = new Date(2024, 0, 1);
  let prev = null;
  for (let i = 0; i < 400; i++) {
    const s = calc.dateStr(d);
    const p = calc.payPeriodOfDate(s);
    assert.ok(s >= p.start && s <= p.end, s + ' 应落在 ' + p.start + '~' + p.end);
    if (prev && prev.start !== p.start) {
      const gapStart = new Date(prev.end + 'T00:00:00');
      gapStart.setDate(gapStart.getDate() + 1);
      assert.strictEqual(calc.dateStr(gapStart), p.start, '上一周期结束后一天应等于下一周期开始');
    }
    prev = p;
    d.setDate(d.getDate() + 1);
  }
});

test('闰年 2-29 与跨年 12-31→1-1 归属正确', () => {
  assert.strictEqual(calc.payYearOfDate('2024-02-29'), 2024);
  const p = calc.payPeriodOfDate('2024-02-29');
  assert.strictEqual(p.start, '2024-02-26');
  assert.strictEqual(p.end, '2024-03-25');
  assert.strictEqual(p.payMonth, 3);

  assert.strictEqual(calc.payYearOfDate('2025-12-31'), 2026);
  assert.strictEqual(calc.payYearOfDate('2026-01-01'), 2026);
});

test('发薪日：18 日，遇周六提前到 17、遇周日推后到 19', () => {
  for (let m = 1; m <= 12; m++) {
    const d = calc.paydayOfMonth(2026, m);
    const w = d.getDay();
    assert.ok(w >= 1 && w <= 5, '发薪日不应落在周末：' + calc.dateStr(d) + ' 星期' + w);
    assert.ok(Math.abs(d.getDate() - 18) <= 1, '发薪日应在 17~19 之间');
  }
});

test('下一个发薪日：跨月与跨年', () => {
  const a = calc.nextPaydayFrom(new Date(2026, 0, 10));
  assert.strictEqual(a.getMonth(), 0, '1 月中旬应结算本月发薪日');

  const b = calc.nextPaydayFrom(new Date(2026, 0, 25));
  assert.strictEqual(b.getMonth(), 1, '过了发薪日应指向下月');

  const c = calc.nextPaydayFrom(new Date(2026, 11, 30));
  assert.strictEqual(c.getFullYear(), 2027);
  assert.strictEqual(c.getMonth(), 0);
});

test('发薪倒计时：当天不拼接单位“天”', () => {
  assert.deepStrictEqual(calc.paydayCountdownView(0), {
    count: '今天', unit: '', label: '今日发薪'
  });
  assert.deepStrictEqual(calc.paydayCountdownView(5), {
    count: '5', unit: '天', label: '距离发薪'
  });
});

test('超劳：176 小时阈值', () => {
  assert.strictEqual(calc.overtimeMinutes(176 * 60, 176), 0);
  assert.strictEqual(calc.overtimeMinutes(180 * 60, 176), 240);
  assert.strictEqual(calc.overtimeMinutes(100 * 60, 176), 0);
});

test('工时汇总按职务拆分', () => {
  const s = calc.summarizeWorkHours([
    { duration: 600, role: 'driver' },
    { duration: 300, role: 'assistant' },
    { duration: 60, role: 'driver' }
  ], 1);
  assert.strictEqual(s.total, 960);
  assert.strictEqual(s.driver, 660);
  assert.strictEqual(s.assistant, 300);
  assert.strictEqual(s.driverOvertime, 600);
});

test('出勤地点：站点判定矩阵', () => {
  const cases = [
    [36.6202, 101.8143, '西宁机务段'],
    [36.9500, 98.2000, '柯柯乘务公寓'],
    [37.1000, 98.5000, '柯柯乘务公寓'],
    [36.8333, 97.9667, '柯柯乘务公寓'],
    [36.3826, 94.9070, '格尔木机务段'],
    [36.3550, 94.9040, '格尔木南折返段'],
    [36.3688, 94.9055, '格尔木机务段'],
    [38.39344, 94.361207, '马海站'],
    [38.073589, 94.964302, '鱼卡站']
  ];
  cases.forEach(([lat, lng, expect]) => {
    assert.strictEqual(calc.buildLocationLabel(lat, lng, 10).label, expect, lat + ',' + lng);
  });
});

test('出勤地点：沿线采样恒落已配置站点之内', () => {
  for (let lat = 35.8; lat <= 38.5; lat += 0.2) {
    for (let lng = 94.3; lng <= 102.2; lng += 0.35) {
      const label = calc.buildLocationLabel(lat, lng, 20).label;
      assert.ok(calc.LOC_ALLOWED.indexOf(label) >= 0, lat + ',' + lng + ' → ' + label);
    }
  }
});

test('远距标记：超过 50km 才标红', () => {
  assert.strictEqual(calc.buildLocationLabel(37.3154, 97.3837, 20).far, true);
  assert.strictEqual(calc.buildLocationLabel(36.3826, 94.9070, 20).far, false);
  assert.strictEqual(calc.buildLocationLabel(36.9500, 98.2000, 20).far, false);
});

test('GPS 区段：按起终点归属大致判断值乘区段', () => {
  assert.strictEqual(calc.hubOfLocation('西宁机务段'), '西宁');
  assert.strictEqual(calc.hubOfLocation('柯柯乘务公寓（上次定位08:00）'), '柯柯');
  assert.strictEqual(calc.hubOfLocation('格尔木南折返段'), '格尔木');
  assert.strictEqual(calc.hubOfLocation('马海站'), '马海');
  assert.strictEqual(calc.hubOfLocation('鱼卡站'), '鱼卡');
  assert.strictEqual(calc.guessSectionFromStations('西宁机务段', '柯柯乘务公寓'), '西宁-柯柯');
  assert.strictEqual(calc.guessSectionFromStations('柯柯乘务公寓', '格尔木机务段'), '柯柯-格尔木');
  assert.strictEqual(calc.guessSectionFromStations('格尔木南折返段', '西宁机务段'), '格尔木-西宁');
  assert.strictEqual(calc.guessSectionFromStations('西宁机务段', '格尔木南折返段'), '西宁-格尔木');
  assert.strictEqual(calc.guessSectionFromStations('柯柯乘务公寓', '马海站'), '柯柯-马海');
  assert.strictEqual(calc.guessSectionFromStations('马海站', '柯柯乘务公寓'), '马海-柯柯');
  assert.strictEqual(calc.guessSectionFromStations('马海站', '格尔木机务段'), '马海-格尔木');
  assert.strictEqual(calc.guessSectionFromStations('格尔木机务段', '马海站'), '格尔木-马海');
});

test('首装车间/线路：三个选项与马海敦煌线六个交路模板', () => {
  assert.deepStrictEqual(calc.WORKSHOP_OPTIONS.map(item => item.name), [
    '马海/敦煌线',
    '西一车间',
    '西二车间'
  ]);
  assert.deepStrictEqual(calc.getSectionPresetByWorkshop('mhai-dunhuang'), [
    '柯柯-马海',
    '马海-柯柯',
    '马海-格尔木',
    '格尔木-马海',
    '柯柯-格尔木',
    '格尔木-柯柯'
  ]);
  assert.deepStrictEqual(calc.getSectionPresetByWorkshop('xiyi-workshop'), []);
  assert.deepStrictEqual(calc.getSectionPresetByWorkshop('xier-workshop'), []);
  assert.strictEqual(calc.getWorkshopOption('mhai-dunhuang').name, '马海/敦煌线');
});

test('区段端点：马海/敦煌线交路可解析为规范出退勤地点，环形交路不强行解析', () => {
  assert.deepStrictEqual(calc.sectionEndpoints('柯柯-马海'), {
    startHub: '柯柯', endHub: '马海', startLabel: '柯柯乘务公寓', endLabel: '马海站'
  });
  assert.deepStrictEqual(calc.sectionEndpoints('马海-格尔木'), {
    startHub: '马海', endHub: '格尔木', startLabel: '马海站', endLabel: '格尔木机务段'
  });
  assert.deepStrictEqual(calc.sectionEndpoints('格尔木-柯柯'), {
    startHub: '格尔木', endHub: '柯柯', startLabel: '格尔木机务段', endLabel: '柯柯乘务公寓'
  });
  assert.strictEqual(calc.sectionEndpoints('格尔木-察尔汗-格尔木'), null);
  assert.strictEqual(calc.sectionEndpoints(''), null);

  const matched = calc.sectionLocationPlan('格尔木-马海', '格尔木南折返段', '马海站');
  assert.strictEqual(matched.startMatches, true);
  assert.strictEqual(matched.endMatches, true);

  const mismatched = calc.sectionLocationPlan('柯柯-马海', '马海站', '格尔木机务段');
  assert.strictEqual(mismatched.startMatches, false);
  assert.strictEqual(mismatched.endMatches, false);

  const unknown = calc.sectionLocationPlan('柯柯-马海', '', '');
  assert.strictEqual(unknown.startMatches, null);
  assert.strictEqual(unknown.endMatches, null);
});

test('GPS 区段：同站折返、新增站暂无区段映射或无定位时不猜测，留给手动选择', () => {
  assert.strictEqual(calc.guessSectionFromStations('柯柯乘务公寓', '柯柯乘务公寓'), '');
  assert.strictEqual(calc.guessSectionFromStations('格尔木机务段', '格尔木南折返段'), '');
  assert.strictEqual(calc.guessSectionFromStations('马海站', '鱼卡站'), '');
  assert.strictEqual(calc.guessSectionFromStations('鱼卡站', '鱼卡站'), '');
  assert.strictEqual(calc.guessSectionFromStations('', '西宁机务段'), '');
  assert.strictEqual(calc.guessSectionFromStations('未知地点', '西宁机务段'), '');
});
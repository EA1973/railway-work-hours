// ========== 铁路工时管家 · 离线版 ==========
// 纯原生 JS 实现，零依赖，localStorage 持久化

// ---------- 出勤/退勤打卡（自动结算工时） ----------
var PUNCH_KEY = 'railway_punch_v1';

// 统一取工时表单地点输入框（避免依赖表单命名访问）
function whLocationInput(target) {
  var f = document.getElementById('wh-form');
  var name = target === 'end' ? 'wh_off_location' : 'wh_location';
  return f && f.elements ? f.elements[name] : null;
}

function whLocInput() {
  return whLocationInput('start');
}

function currentLocLabel() {
  var c = getCachedLocation();
  return c && c.label ? c.label : '';
}
function escapeHtml(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, function(ch) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
  });
}
// 用于内联 onclick('id') 中的 ID：先做 JS 字符串转义，再做 HTML 属性转义。
function escapeHandlerId(value) {
  return escapeHtml(String(value == null ? '' : value)
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'")
    .replace(/"/g, '\\"')
    .replace(/\r/g, '\\r')
    .replace(/\n/g, '\\n'));
}

var pendingPunch = null;
var punchSectionTouched = false;
var punchLocSeq = 0;
var punchLocState = null;
var punchRecoveryPending = false;
var PUNCH_LOC_FRESH_MS = 30000;
var locBusy = false;

function pad2(n) { return ('0' + n).slice(-2); }
function nowHM(d) {
  d = d || new Date();
  return pad2(d.getHours()) + ':' + pad2(d.getMinutes());
}
function nowDateStr(d) {
  d = d || new Date();
  return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
}

function fillPunchSectionOptions(selected) {
  var sel = document.getElementById('punch-section');
  if (!sel) return;
  var names = getFormSectionNames();
  if (selected && names.indexOf(selected) < 0) names = [selected].concat(names);
  sel.innerHTML = '';
  var first = document.createElement('option');
  first.value = ''; first.textContent = '请选择区段';
  sel.appendChild(first);
  names.forEach(function(name) {
    var opt = document.createElement('option');
    opt.value = name; opt.textContent = name;
    sel.appendChild(opt);
  });
  sel.value = selected && names.indexOf(selected) >= 0 ? selected : '';
}

function onPunchSectionChange() {
  punchSectionTouched = true;
  updatePunchSectionSuggestion();
}

function updatePunchSectionSuggestion(freshLabel) {
  if (!pendingPunch || pendingPunch.type !== 'out') return;
  var p = getPunch();
  if (!p || !p.onDuty) return;
  if (freshLabel && pendingPunch.offDuty) pendingPunch.offDuty.location = freshLabel;
  var startLabel = p.onDuty.location || '';
  var endLabel = (pendingPunch.offDuty && pendingPunch.offDuty.location) || '';
  var startHub = hubOfLocation(startLabel);
  var endHub = hubOfLocation(endLabel);
  var guess = guessSectionFromStations(startLabel, endLabel);
  var hintEl = document.getElementById('punch-section-hint');
  var sel = document.getElementById('punch-section');
  var note = '';
  if (guess) {
    note = 'GPS：' + startHub + ' → ' + endHub + '，建议区段「' + guess + '」';
    if (!punchSectionTouched && sel) {
      if (getAllSectionNames().indexOf(guess) >= 0) sel.value = guess;
      else note += '（该区段未在列表中，请手动选择）';
    }
  } else if (startHub && endHub && startHub === endHub) {
    note = 'GPS：' + startHub + ' → ' + endHub + '（同站折返），请手动选择区段';
  } else if (!startHub || !endHub) {
    note = '未获取到完整起终点定位，请手动选择区段';
  } else {
    note = 'GPS：' + startHub + ' → ' + endHub + '，暂无对应区段，请手动选择';
  }
  var selectedSection = sel && sel.value ? sel.value : guess;
  var plan = sectionLocationPlan(selectedSection, startLabel, endLabel);
  if (plan) {
    note += '；区段端点：出勤 ' + plan.startLabel + '、退勤 ' + plan.endLabel;
    if (plan.startMatches === false) note += '；出勤地点与起点不一致，请确认';
    if (plan.endMatches === false) note += '；退勤地点与终点不一致，请确认';
  }
  if (hintEl) {
    hintEl.textContent = note;
    hintEl.style.color = (plan && (plan.startMatches === false || plan.endMatches === false)) ? '#b45309' : '';
  }
}

function populatePunchLocationPick() {
  var sel = document.getElementById('punch-location-pick');
  if (!sel || sel.options.length) return;
  var first = document.createElement('option');
  first.value = '';
  first.textContent = '定位失败时可手动选择地点';
  sel.appendChild(first);
  LOC_STATIONS.forEach(function(s) {
    var opt = document.createElement('option');
    opt.value = s.name;
    opt.textContent = s.name;
    sel.appendChild(opt);
  });
}

function setPunchLocationHint(text, color) {
  var hint = document.getElementById('punch-location-hint');
  if (!hint) return;
  hint.style.display = '';
  hint.style.color = color || '#64748b';
  hint.textContent = text;
}

function setPunchLocationFallback(show) {
  var box = document.getElementById('punch-location-fallback');
  if (box) box.style.display = show ? '' : 'none';
}

function punchStartTimestamp(onDuty) {
  if (!onDuty) return 0;
  if (onDuty.ts) return onDuty.ts;
  var sdt = new Date((onDuty.date || nowDateStr()) + 'T' + (onDuty.time || '00:00'));
  return isNaN(sdt.getTime()) ? 0 : sdt.getTime();
}

// 退勤定位失败时，缓存很可能仍是出勤瞬间写入的起点，不能作为“上次退勤定位”误用。
function isStaleStartLocationCache(c) {
  if (!c || !c.time || !pendingPunch || pendingPunch.type !== 'out') return false;
  var startTs = punchStartTimestamp(pendingPunch.onDuty);
  return !!startTs && c.time <= startTs + 60000;
}

function showPunchLocationError(err) {
  var msg = '定位失败，请重试或手动选择' + (pendingPunch && pendingPunch.type === 'out' ? '退勤' : '出勤') + '地点';
  if (err && err.message === 'UNSUPPORTED') msg = '当前环境不支持定位，请手动选择地点';
  else if (err && err.code === 1) msg = '定位权限被拒绝，请手动选择地点';
  else if (err && err.code === 2) msg = '无法获取位置，请移动到开阔处重试或手动选择';
  else if (err && err.code === 3) msg = '定位超时，请重试或手动选择';
  var c = getCachedLocation();
  var staleStartCache = isStaleStartLocationCache(c);
  if (staleStartCache) msg += '；上次缓存是出勤时的起点定位，建议手动选择退勤地点';
  setPunchLocationHint(msg, '#dc2626');
  setPunchLocationFallback(true);
  var cacheBtn = document.getElementById('punch-use-cache-location');
  if (cacheBtn) cacheBtn.style.display = (c && c.label && !staleStartCache) ? '' : 'none';
}

function applyPunchLocation(info) {
  if (!info || !info.label || !pendingPunch) return;
  setPunchLocationFallback(false);
  if (pendingPunch.type === 'in') {
    pendingPunch.location = info.label;
    var sourceText = info.manual ? '（手动选择）' : (info.locationSource === 'cache' ? '（上次定位）' : '');
    setPunchLocationHint('出勤地点：' + info.label + sourceText + (info.far ? '（距离较远，请确认）' : ''), info.far ? '#dc2626' : '#16a34a');
  } else if (pendingPunch.type === 'out' && pendingPunch.offDuty) {
    pendingPunch.offDuty.location = info.label;
    setPunchLocationHint('退勤地点：' + info.label + (info.far ? '（距离较远，请确认）' : ''), info.far ? '#dc2626' : '#16a34a');
    updatePunchSectionSuggestion(info.label);
  }
  renderPunchCard();
}

function startPunchLocation() {
  if (!pendingPunch) return Promise.reject(new Error('NO_PUNCH'));
  var seq = ++punchLocSeq;
  if (pendingPunch.type === 'in') {
    setPunchLocationHint('正在获取实时出勤定位，请稍候…', '#64748b');
  } else {
    setPunchLocationHint('正在获取实时退勤定位，请稍候…', '#64748b');
    var hintEl0 = document.getElementById('punch-section-hint');
    if (hintEl0) hintEl0.textContent = '正在获取退勤定位…';
  }
  setPunchLocationFallback(false);

  var req = requestFreshLocation({ timeout: 10000 }).then(function(info) {
    if (seq !== punchLocSeq || !pendingPunch) return info;
    punchLocState = { status: 'success', info: info, at: Date.now() };
    applyPunchLocation(info);
    return info;
  }).catch(function(err) {
    if (seq === punchLocSeq && pendingPunch) {
      punchLocState = { status: 'error', error: err, at: Date.now() };
      showPunchLocationError(err);
    }
    throw err;
  });
  punchLocState = { status: 'loading', promise: req, at: Date.now() };
  // 错误已由定位状态和弹窗提示处理，这里仅避免未处理 Promise 拒绝。
  req.catch(function() {});
  return req;
}

function ensurePunchLocation() {
  if (punchLocState && punchLocState.status === 'loading' && punchLocState.promise) {
    return punchLocState.promise;
  }
  if (punchLocState && punchLocState.info) {
    if (punchLocState.status === 'manual' || punchLocState.status === 'cache') {
      return Promise.resolve(punchLocState.info);
    }
    if (punchLocState.status === 'success' && Date.now() - punchLocState.at <= PUNCH_LOC_FRESH_MS) {
      return Promise.resolve(punchLocState.info);
    }
  }
  return startPunchLocation();
}

function useManualPunchLocation() {
  var sel = document.getElementById('punch-location-pick');
  var label = sel && sel.value;
  if (!label) { showToast('请先选择地点', 'error'); return; }
  var info = { label: label, manual: true, locationSource: 'manual', time: Date.now(), accuracy: null, lat: null, lng: null };
  cacheLocation(info);
  punchLocState = { status: 'manual', info: info, at: Date.now() };
  applyPunchLocation(info);
}

function useCachedPunchLocation() {
  var c = getCachedLocation();
  if (!c || !c.label) { showToast('暂无上次定位，请手动选择', 'error'); return; }
  if (isStaleStartLocationCache(c)) {
    showToast('该定位是出勤时的起点，请手动选择退勤地点', 'error');
    return;
  }
  var info = Object.assign({}, c, { locationSource: 'cache' });
  punchLocState = { status: 'cache', info: info, at: Date.now() };
  applyPunchLocation(info);
}

function openPunchDetails(kind) {
  var p = getPunch();
  var isOut = kind === 'out' && p && p.onDuty;
  var onDuty = isOut ? p.onDuty : null;
  var details = onDuty ? {
    trainNumber: onDuty.trainNumber || '',
    locomotive: onDuty.locomotive || '',
    section: onDuty.section || ''
  } : { trainNumber: '', locomotive: '', section: '' };
  var form = document.getElementById('punch-detail-form');
  if (form && form.reset) form.reset();
  populatePunchLocationPick();
  var sectionGroup = document.getElementById('punch-section-group');
  document.getElementById('punch-detail-title').textContent = isOut ? '填写退勤信息' : '填写出勤信息';
  document.getElementById('punch-detail-desc').textContent = isOut
    ? '已带出出勤时的车次、机车；确认时会等待最新退勤定位，值乘区段可手动修改。确认后自动结算并关联到本次工时记录'
    : '确认时会等待最新出勤定位；车次、机车将自动关联到本次工时记录';
  document.getElementById('punch-detail-submit').textContent = isOut ? '确认退勤并记工时' : '确认出勤';
  document.getElementById('punch-train-number').value = details.trainNumber;
  document.getElementById('punch-locomotive').value = details.locomotive;
  fillPunchSectionOptions(details.section);
  var hintEl = document.getElementById('punch-section-hint');
  if (isOut) {
    if (sectionGroup) sectionGroup.style.display = '';
    punchSectionTouched = !!details.section;
    if (hintEl) hintEl.textContent = '正在获取退勤定位…';
  } else {
    if (sectionGroup) sectionGroup.style.display = 'none';
    punchSectionTouched = false;
    if (hintEl) hintEl.textContent = '';
  }
  setPunchLocationFallback(false);
  openModal('punch-detail-modal');
  setTimeout(function() { document.getElementById('punch-train-number').focus(); }, 50);
  // 定位失败会展示手动选择入口，无需再向上抛出。
  startPunchLocation().catch(function() {});
}

function closePunchDetails() {
  punchLocSeq++;
  punchLocState = null;
  pendingPunch = null;
  setPunchLocationFallback(false);
  closeModal('punch-detail-modal');
}

function currentPunchRole() {
  var roleEl = document.getElementById('punch-role');
  var profile = getProfile();
  return (roleEl && roleEl.value) || profile.defaultRole || 'driver';
}

// 漏退勤、时间异常、定位始终失败时的安全出口：
// 先带数据打开手工补录，只有工时真正保存成功后才清除打卡状态。
function openPunchRecovery() {
  var p = getPunch();
  if (!p || !p.onDuty) { showToast('当前没有进行中的打卡', 'error'); return; }
  var onDuty = p.onDuty;
  var offTime = nowHM();
  var offLocation = '';
  var trainNumber = onDuty.trainNumber || '';
  var locomotive = onDuty.locomotive || '';
  var section = onDuty.section || '';

  if (pendingPunch && pendingPunch.type === 'out' && pendingPunch.onDuty) {
    if (pendingPunch.offDuty) {
      offTime = pendingPunch.offDuty.time || offTime;
      offLocation = pendingPunch.offDuty.location || offLocation;
    }
    var trainEl = document.getElementById('punch-train-number');
    var locoEl = document.getElementById('punch-locomotive');
    var sectionEl = document.getElementById('punch-section');
    if (trainEl && trainEl.value.trim()) trainNumber = trainEl.value.trim();
    if (locoEl && locoEl.value.trim()) locomotive = locoEl.value.trim();
    if (sectionEl && sectionEl.value) section = sectionEl.value;
  }

  if (!confirm('将打开手工工时补录，并带出车次、机车、区段和出勤时间。\n\n保存成功后才会结束并清除当前打卡；如果取消，打卡状态会保留。')) return;

  var remark = '打卡异常转手工补录';
  if (offLocation) remark += '；退勤地点：' + offLocation;
  punchRecoveryPending = true;
  closePunchDetails();
  openWorkHourForm(null, {
    date: onDuty.date,
    onDutyTime: onDuty.time,
    offDutyTime: offTime,
    role: currentPunchRole(),
    trainType: getProfile().defaultTrainType || '',
    trainNumber: trainNumber,
    locomotive: locomotive,
    section: section,
    location: onDuty.location || '',
    offDutyLocation: offLocation || '',
    remark: remark
  });
}

function cancelWorkHourForm() {
  punchRecoveryPending = false;
  closeModal('wh-modal');
}

function punchIn() {
  var p = getPunch();
  if (p && p.onDuty) { showToast('当前已出勤，请先退勤', 'error'); return; }
  var now = new Date();
  pendingPunch = {
    type: 'in',
    date: nowDateStr(now),
    time: nowHM(now),
    ts: now.getTime()
  };
  openPunchDetails('in');
}

function punchOut() {
  var p = getPunch();
  if (!p || !p.onDuty) { showToast('还没有出勤打卡', 'error'); return; }
  var now = new Date();
  var off = { date: nowDateStr(now), time: nowHM(now), location: '', ts: now.getTime() };
  // 点击退勤时即冻结时间，避免等待定位和填写车次、机车耽误结算
  var startTs = punchStartTimestamp(p.onDuty);
  var duration = startTs ? Math.round((off.ts - startTs) / 60000) : calcDuration(p.onDuty.time, off.time);
  if (!duration || duration <= 0) {
    showToast('退勤时间需晚于出勤时间；可使用“补录并结束”修正时间', 'error');
    return;
  }
  if (duration > 20 * 60) {
    var hours = Math.round(duration / 60);
    if (confirm('本次出勤已约 ' + hours + ' 小时，超过 20 小时，可能是漏退勤或时间有误。\n\n确定：打开手工补录，保存后结束当前打卡；\n取消：保留当前打卡状态。')) {
      openPunchRecovery();
    } else {
      showToast('可点击打卡卡片下方“补录并结束”处理', 'error');
    }
    return;
  }
  pendingPunch = { type: 'out', onDuty: p.onDuty, offDuty: off, duration: duration };
  openPunchDetails('out');
}

async function confirmPunchDetails(e) {
  e.preventDefault();
  if (!pendingPunch) { closePunchDetails(); return; }
  var pendingType = pendingPunch.type;
  var details = {
    trainNumber: document.getElementById('punch-train-number').value.trim(),
    locomotive: document.getElementById('punch-locomotive').value.trim(),
    section: pendingType === 'out' ? document.getElementById('punch-section').value : ''
  };
  if (!details.trainNumber || !details.locomotive) {
    showToast('请填写出勤车次和机车', 'error');
    return;
  }
  if (pendingType === 'out' && !details.section) {
    showToast('请选择值乘区段', 'error');
    return;
  }

  var btn = document.getElementById('punch-detail-submit');
  var originalText = btn ? btn.textContent : '';
  function resetSubmitButton() {
    if (btn) {
      btn.disabled = false;
      btn.textContent = originalText || (pendingType === 'out' ? '确认退勤并记工时' : '确认出勤');
    }
  }
  if (btn) { btn.disabled = true; btn.textContent = '定位中…'; }
  var info;
  try {
    info = await ensurePunchLocation();
  } catch (locErr) {
    if (pendingPunch && pendingPunch.type === pendingType) {
      showPunchLocationError(locErr);
      showToast('定位未完成，可重试或手动选择地点', 'error');
      resetSubmitButton();
    }
    return;
  }

  if (!pendingPunch || pendingPunch.type !== pendingType) {
    resetSubmitButton();
    return;
  }
  var pending = pendingPunch;
  try {
    if (pending.type === 'in') {
      completePunchIn(pending, details, info);
    } else {
      if (pending.offDuty) pending.offDuty.location = info.label;
      completePunchOut(pending, details, info);
    }
  } catch (saveErr) {
    console.error('打卡记录保存失败:', saveErr);
    var reason = saveErr && saveErr.message ? saveErr.message : '本地存储异常';
    showToast('定位已完成，但打卡记录保存失败：' + reason + '。请先导出备份并检查存储空间后重试。', 'error');
    resetSubmitButton();
    return;
  }

  punchLocSeq++;
  punchLocState = null;
  pendingPunch = null;
  closeModal('punch-detail-modal');
}

function completePunchIn(pending, details, locationInfo) {
  var info = locationInfo || {};
  var rec = {
    date: pending.date || nowDateStr(),
    time: pending.time || nowHM(),
    ts: pending.ts || Date.now(),
    location: info.label || '',
    locationSource: info.locationSource || (info.manual ? 'manual' : 'gps'),
    trainNumber: details.trainNumber,
    locomotive: details.locomotive,
    section: details.section || undefined
  };
  if (info.lat != null) { rec.lat = info.lat; rec.lng = info.lng; }
  setPunch({ onDuty: rec, offDuty: null });
  renderPunchCard();
  var fallbackText = rec.locationSource === 'manual' ? '（手动选择地点）' :
    (rec.locationSource === 'cache' ? '（沿用上次定位）' : '');
  showToast('已出勤 ' + rec.time + ' · ' + rec.trainNumber + ' / ' + rec.locomotive +
    (rec.section ? ' / ' + rec.section : '') + fallbackText, 'success');
}

function completePunchOut(pending, details, locationInfo) {
  var onDuty = pending.onDuty;
  var off = pending.offDuty;
  var info = locationInfo || {};
  var profile = getProfile();
  var roleEl = document.getElementById('punch-role');
  var punchRole = (roleEl && roleEl.value) || profile.defaultRole || 'driver';
  var item = {
    id: genId('wh'),
    createdAt: Date.now(),
    source: 'punch',
    date: onDuty.date,
    onDutyTime: onDuty.time,
    crossDay: off.date !== onDuty.date ? true : undefined,
    offDutyTime: off.time,
    duration: pending.duration,
    role: punchRole,
    trainType: profile.defaultTrainType || undefined,
    trainNumber: details.trainNumber,
    locomotive: details.locomotive,
    section: details.section || undefined,
    location: onDuty.location || undefined,
    offDutyLocation: off.location || info.label || undefined,
    offDutyLocationSource: info.locationSource || (info.manual ? 'manual' : 'gps'),
    remark: '出勤打卡自动生成'
  };
  saveRecord('workHours', item); // 只写当年键，不整块重写
  var synced = null;
  try {
    synced = (typeof syncAutoExpenses === 'function') ? syncAutoExpenses() : null;
  } catch (syncErr) {
    // 工时主记录已落盘，附加费用同步失败不应导致退勤流程重复写入工时。
    console.error('自动乘务费同步失败:', syncErr);
  }
  setPunch(null);
  try {
    renderPunchCard();
    if (currentPage === 'dashboard') renderDashboard();
    if (currentPage === 'work-hours') renderWorkHours();
    if (currentPage === 'crew-expense') renderExpenses();
    if (currentPage === 'overtime') renderOvertime();
  } catch (uiErr) {
    console.error('打卡后页面刷新失败:', uiErr);
  }
  var feeText = synced && synced.created > 0 ? '，已自动生成乘务费' : '';
  showToast('本次工时 ' + formatDuration(pending.duration) + '，车次、机车、区段已关联到工时记录' + feeText, 'success');
}

function renderPunchCard() {
  var statusEl = document.getElementById('punch-status');
  if (!statusEl) return;
  var stEl = document.getElementById('punch-station');
  if (stEl) {
    var c = getCachedLocation();
    if (!c || !c.label) {
      stEl.textContent = '未定位';
      stEl.style.color = '#64748b';
    } else {
      var tail = '';
      if (c.inBox) tail = ' · 范围内';
      else if (c.km > 1) tail = ' · 距约' + c.km + 'km' + (c.far ? ' 请确认' : '');
      stEl.textContent = c.label + tail + (c.accuracy ? ' · 精度' + c.accuracy + 'm' : '');
      stEl.style.color = c.far ? '#dc2626' : '#64748b';
    }
  }
  var roleEl = document.getElementById('punch-role');
  if (roleEl && !roleEl.value) {
    var prof0 = getProfile();
    if (prof0.defaultRole) roleEl.value = prof0.defaultRole;
  }
  var inBtn = document.getElementById('punch-in-btn');
  var outBtn = document.getElementById('punch-out-btn');
  var recoveryBtn = document.getElementById('punch-recovery-btn');
  var p = getPunch();
  if (recoveryBtn) recoveryBtn.style.display = (p && p.onDuty) ? '' : 'none';
  if (p && p.onDuty) {
    var mins = calcDuration(p.onDuty.time, nowHM());
    if (mins < 0) mins = 0;
    statusEl.innerHTML = '已出勤 <b>' + escapeHtml(p.onDuty.time) + '</b>' + (p.onDuty.location ? ' · ' + escapeHtml(p.onDuty.location) : '') +
      (p.onDuty.trainNumber || p.onDuty.locomotive || p.onDuty.section ? '<br>车次 <b>' + escapeHtml(p.onDuty.trainNumber || '-') + '</b> · 机车 <b>' + escapeHtml(p.onDuty.locomotive || '-') + '</b>' + (p.onDuty.section ? ' · 区段 <b>' + escapeHtml(p.onDuty.section) + '</b>' : '') : '') +
      '<br>已工作 <b>' + formatDuration(mins) + '</b>，点击「退勤」自动结算工时';
    if (inBtn) { inBtn.disabled = true; inBtn.style.opacity = '.5'; }
    if (outBtn) { outBtn.disabled = false; outBtn.style.opacity = '1'; }
  } else {
    statusEl.textContent = '未出勤，点击「出勤」记录开始时间';
    if (inBtn) { inBtn.disabled = false; inBtn.style.opacity = '1'; }
    if (outBtn) { outBtn.disabled = true; outBtn.style.opacity = '.5'; }
  }
}

// ---------- 定位功能（纯本地，不上传任何数据） ----------
function updateLocationDisplay(text) {
  var el = document.getElementById('loc-current');
  if (!el) return;
  if (text) { el.textContent = text; return; }
  var c = getCachedLocation();
  if (c && c.label) {
    var extra = '';
    if (c.inBox) extra = ' · 范围判定';
    else if (c.km > 1) extra = ' · 距约' + c.km + 'km' + (c.far ? '（较远，请确认）' : '');
    el.textContent = c.label + extra + (c.accuracy ? ' · 精度' + c.accuracy + 'm' : '');
  } else {
    el.textContent = '未定位';
  }
}

function prefillLocationToForm() {
  var el = whLocationInput('start');
  if (!el || el.value) return;
  var c = getCachedLocation();
  if (c && c.label) {
    el.value = c.label;
    el.dataset.auto = '0';
  }
}

function initStationPick() {
  ['wh_location_pick', 'wh_off_location_pick'].forEach(function(id) {
    var sel = document.getElementById(id);
    if (!sel || sel.options.length > 1) return;
    LOC_STATIONS.forEach(function(station) {
      var opt = document.createElement('option');
      opt.value = station.name;
      opt.textContent = station.name;
      sel.appendChild(opt);
    });
  });
}

function pickStation(v, target) {
  var pickId = target === 'end' ? 'wh_off_location_pick' : 'wh_location_pick';
  var sel = document.getElementById(pickId);
  if (sel) sel.value = '';
  if (!v) return;
  var el = whLocationInput(target);
  if (el) {
    el.value = v;
    el.dataset.manual = '1';
    el.dataset.auto = '0';
  }
  var form = document.getElementById('wh-form');
  if (form && form.wh_section && typeof renderWorkHourLocationHint === 'function') {
    renderWorkHourLocationHint(form.wh_section.value);
  }
}

function renderWorkHourLocationHint(sectionName) {
  var hint = document.getElementById('wh-location-hint');
  if (!hint) return;
  var startEl = whLocationInput('start');
  var endEl = whLocationInput('end');
  var start = startEl ? startEl.value : '';
  var end = endEl ? endEl.value : '';
  var plan = sectionLocationPlan(sectionName, start, end);
  if (!plan) {
    hint.style.display = 'none';
    hint.textContent = '';
    hint.style.color = '';
    return;
  }
  var warnings = [];
  if (start && plan.startMatches === false) warnings.push('出勤地点与「' + plan.startHub + '」不一致');
  if (end && plan.endMatches === false) warnings.push('退勤地点与「' + plan.endHub + '」不一致');
  hint.style.display = '';
  hint.style.color = warnings.length ? '#b45309' : '#64748b';
  hint.textContent = '按区段对应：出勤 ' + plan.startLabel + ' → 退勤 ' + plan.endLabel +
    '；实际 GPS 或手动选择优先。' + (warnings.length ? ' 请确认：' + warnings.join('；') + '。' : '');
}

// 选择区段后只补空值/此前由模板自动带出的值；GPS、历史记录和用户手选值不强制覆盖。
function applySectionLocationPlan() {
  var form = document.getElementById('wh-form');
  if (!form || !form.wh_section) return;
  var sectionName = form.wh_section.value || '';
  var endpoints = sectionEndpoints(sectionName);
  if (endpoints) {
    [
      { target: 'start', label: endpoints.startLabel },
      { target: 'end', label: endpoints.endLabel }
    ].forEach(function(item) {
      var el = whLocationInput(item.target);
      if (!el || el.dataset.manual === '1') return;
      if (!el.value || el.dataset.auto === '1') {
        el.value = item.label;
        el.dataset.auto = '1';
      }
    });
  }
  var startEl = whLocationInput('start');
  var endEl = whLocationInput('end');
  renderWorkHourLocationHint(sectionName, startEl ? startEl.value : '', endEl ? endEl.value : '');
}

function onWorkHourSectionChange() {
  updateSectionFeeDisplay();
  applySectionLocationPlan();
}

function requestFreshLocation(options) {
  options = options || {};
  return new Promise(function(resolve, reject) {
    if (!navigator.geolocation) {
      reject(new Error('UNSUPPORTED'));
      return;
    }
    navigator.geolocation.getCurrentPosition(function(pos) {
      var info = buildLocationLabel(pos.coords.latitude, pos.coords.longitude, pos.coords.accuracy);
      info.lat = pos.coords.latitude;
      info.lng = pos.coords.longitude;
      info.time = Date.now();
      info.locationSource = 'gps';
      cacheLocation(info);
      updateLocationDisplay();
      if (typeof renderPunchCard === 'function') renderPunchCard();
      var whModal = document.getElementById('wh-modal');
      var inp = whLocInput();
      if (inp && whModal && whModal.classList.contains('active')) inp.value = info.label;
      resolve(info);
    }, function(err) {
      reject(err || new Error('LOCATION_FAILED'));
    }, {
      enableHighAccuracy: true,
      timeout: options.timeout || 10000,
      maximumAge: 0
    });
  });
}

// 兼容旧调用/测试；正式业务只在出勤、退勤流程中调用 requestFreshLocation。
function refreshLocation(force, silent, cb) {
  var el = document.getElementById('loc-current');
  if (!navigator.geolocation) {
    if (el) el.textContent = '当前环境不支持定位';
    if (typeof cb === 'function') cb(null);
    return;
  }
  if (locBusy && !force) return;
  locBusy = true;
  if (force && !silent && el) el.textContent = '定位中…';
  requestFreshLocation({ timeout: 12000 }).then(function(info) {
    locBusy = false;
    if (force && !silent && typeof showToast === 'function') showToast('已定位：' + info.label, 'success');
    if (typeof cb === 'function') cb(info);
  }).catch(function(err) {
    locBusy = false;
    var msgs = { 1: '定位权限被拒绝', 2: '无法获取位置', 3: '定位超时' };
    var msg = (err && msgs[err.code]) || (err && err.message === 'UNSUPPORTED' ? '当前环境不支持定位' : '定位失败');
    if (force && !silent && el) el.textContent = msg;
    if (force && !silent && typeof showToast === 'function') showToast(msg, 'error');
    var c = getCachedLocation();
    if (c && c.label) updateLocationDisplay(c.label + '（上次定位）');
    if (typeof cb === 'function') cb(null);
  });
}

// ---------- 工具函数 ----------
function showToast(msg, type) {
  type = type || 'info';
  var container = document.getElementById('toast-container');
  var el = document.createElement('div');
  el.className = 'toast ' + type;
  el.textContent = msg;
  container.appendChild(el);
  setTimeout(function() { el.style.opacity = '0'; el.style.transition = 'opacity .3s'; }, 2500);
  setTimeout(function() { el.remove(); }, 2800);
}

// ---------- Modal ----------
function openModal(id) { document.getElementById(id).classList.add('active'); }
function closeModal(id) { document.getElementById(id).classList.remove('active'); }

// 返回键统一关闭栈：滚轮层级可能高于普通弹窗，按实际 z-index 和 DOM 顺序取最上层。
function getTopActiveOverlay() {
  var nodes = Array.prototype.slice.call(document.querySelectorAll('.modal-overlay.active'));
  var wheel = document.getElementById('wheel-picker-overlay');
  if (wheel && wheel.classList.contains('active')) nodes.push(wheel);
  if (!nodes.length) return null;

  return nodes.sort(function(a, b) {
    var za = parseInt(window.getComputedStyle(a).zIndex, 10) || 0;
    var zb = parseInt(window.getComputedStyle(b).zIndex, 10) || 0;
    if (za !== zb) return zb - za;
    return (b.compareDocumentPosition(a) & Node.DOCUMENT_POSITION_FOLLOWING) ? 1 : -1;
  })[0];
}

function dismissTopOverlay() {
  var top = getTopActiveOverlay();
  if (!top) return false;

  if (top.id === 'wheel-picker-overlay') {
    closeWheelPicker();
    return true;
  }

  var modalId = top.id;
  if (modalId === 'wh-modal' && typeof cancelWorkHourForm === 'function') {
    cancelWorkHourForm();
  } else if (modalId === 'qr-modal' && typeof closeQrScanner === 'function') {
    closeQrScanner();
  } else if (modalId === 'punch-detail-modal' && typeof closePunchDetails === 'function') {
    closePunchDetails();
  } else {
    top.classList.remove('active');
  }
  return true;
}

function handleAppBack() {
  return dismissTopOverlay();
}
window.__handleAndroidBack = handleAppBack;

document.addEventListener('keydown', function(e) {
  if (e.key === 'Escape' && dismissTopOverlay()) e.preventDefault();
});

// ---------- 移动端滚轮日期/时间选择器 ----------
var WHEEL_ITEM_H = 44;
var wheelPicker = { overlay: null, titleEl: null, columnsEl: null, clearBtn: null, target: null, kind: 'date', state: null };

function enhanceDateTimeInputs(root) {
  (root || document).querySelectorAll('input[type="date"], input[type="time"]').forEach(function(input) {
    if (input.dataset.wheelEnhanced === '1') return;
    input.dataset.wheelEnhanced = '1';
    input.dataset.picker = input.type;
    input.readOnly = true;
    input.setAttribute('inputmode', 'none');
    input.classList.add('wheel-picker-input');
    if (input.closest('.filter-row')) input.dataset.clearable = '1';
    input.addEventListener('click', function(e) {
      e.preventDefault();
      openWheelPickerForInput(input);
    });
    input.addEventListener('focus', function() {
      openWheelPickerForInput(input);
    });
  });
}

function parsePickerDate(value) {
  var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value || '');
  if (m) return { year: +m[1], month: +m[2], day: +m[3] };
  var d = new Date();
  return { year: d.getFullYear(), month: d.getMonth() + 1, day: d.getDate() };
}

function parsePickerTime(value) {
  var m = /^(\d{2}):(\d{2})$/.exec(value || '');
  if (m) return { hour: +m[1], minute: +m[2] };
  var d = new Date();
  return { hour: d.getHours(), minute: d.getMinutes() };
}

function daysInMonth(year, month) {
  return new Date(year, month, 0).getDate();
}

function wheelValues(start, end, pad) {
  var arr = [];
  for (var i = start; i <= end; i++) arr.push(pad ? pad2(i) : String(i));
  return arr;
}

function ensureWheelPickerDom() {
  if (wheelPicker.overlay) return wheelPicker;
  var overlay = document.createElement('div');
  overlay.id = 'wheel-picker-overlay';
  overlay.className = 'wheel-overlay';
  overlay.innerHTML =
    '<div class="wheel-sheet" role="dialog" aria-modal="true">' +
      '<div class="wheel-title" id="wheel-picker-title">选择</div>' +
      '<div class="wheel-columns" id="wheel-picker-columns"></div>' +
      '<div class="wheel-footer">' +
        '<div class="wheel-side">' +
          '<button type="button" class="wheel-btn clear" id="wheel-picker-clear">清除</button>' +
        '</div>' +
        '<div class="wheel-side wheel-right">' +
          '<button type="button" class="wheel-btn cancel" id="wheel-picker-cancel">取消</button>' +
          '<button type="button" class="wheel-btn confirm" id="wheel-picker-confirm">确认</button>' +
        '</div>' +
      '</div>' +
    '</div>';
  document.body.appendChild(overlay);
  wheelPicker.overlay = overlay;
  wheelPicker.titleEl = overlay.querySelector('#wheel-picker-title');
  wheelPicker.columnsEl = overlay.querySelector('#wheel-picker-columns');
  wheelPicker.clearBtn = overlay.querySelector('#wheel-picker-clear');

  overlay.addEventListener('click', function(e) {
    if (e.target === overlay) closeWheelPicker();
  });
  overlay.querySelector('#wheel-picker-cancel').addEventListener('click', closeWheelPicker);
  overlay.querySelector('#wheel-picker-confirm').addEventListener('click', confirmWheelPicker);
  wheelPicker.clearBtn.addEventListener('click', clearWheelPickerTarget);
  return wheelPicker;
}

function closeWheelPicker() {
  if (wheelPicker.overlay) wheelPicker.overlay.classList.remove('active');
  wheelPicker.target = null;
  wheelPicker.state = null;
}

function clearWheelPickerTarget() {
  var input = wheelPicker.target;
  if (!input) return closeWheelPicker();
  input.value = '';
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
  closeWheelPicker();
}

function createWheelColumn(values, selectedValue, onChange) {
  var col = document.createElement('div');
  col.className = 'wheel-col';
  var indicator = document.createElement('div');
  indicator.className = 'wheel-indicator';
  var ul = document.createElement('ul');
  var selectedIndex = Math.max(0, values.indexOf(selectedValue));
  if (selectedIndex < 0) selectedIndex = 0;
  var items = values.map(function(value, index) {
    var li = document.createElement('li');
    li.textContent = value;
    li.dataset.value = value;
    if (index === selectedIndex) li.classList.add('selected');
    li.addEventListener('click', function() {
      selectIndex(index, true);
    });
    ul.appendChild(li);
    return li;
  });
  var scrollTimer = null;
  function safeScrollTo(top, smooth) {
    try {
      if (typeof ul.scrollTo === 'function') {
        ul.scrollTo({ top: top, behavior: smooth ? 'smooth' : 'auto' });
      } else {
        ul.scrollTop = top;
      }
    } catch (e) {
      ul.scrollTop = top;
    }
  }
  function selectedIndexFromScroll() {
    return Math.max(0, Math.min(values.length - 1, Math.round(ul.scrollTop / WHEEL_ITEM_H)));
  }
  function paint(index) {
    items.forEach(function(li, i) { li.classList.toggle('selected', i === index); });
  }
  function selectIndex(index, smooth) {
    selectedIndex = Math.max(0, Math.min(values.length - 1, index));
    paint(selectedIndex);
    safeScrollTo(selectedIndex * WHEEL_ITEM_H, smooth);
    if (onChange) onChange(values[selectedIndex], selectedIndex);
  }
  ul.addEventListener('scroll', function() {
    window.clearTimeout(scrollTimer);
    paint(selectedIndexFromScroll());
    scrollTimer = window.setTimeout(function() {
      var idx = selectedIndexFromScroll();
      if (idx !== selectedIndex) selectIndex(idx, false);
      else safeScrollTo(idx * WHEEL_ITEM_H, true);
    }, 90);
  });
  col.appendChild(ul);
  col.appendChild(indicator);
  // 等元素挂载后再设置初始位置；jsdom 无布局时也保留正确 selected 状态。
  window.setTimeout(function() { ul.scrollTop = selectedIndex * WHEEL_ITEM_H; }, 0);
  return {
    el: col,
    getValue: function() { return values[selectedIndex]; },
    setValues: function(newValues, selectedValue) {
      values = newValues;
      selectedIndex = Math.max(0, values.indexOf(selectedValue));
      if (selectedIndex < 0) selectedIndex = 0;
      ul.innerHTML = '';
      items = values.map(function(value, index) {
        var li = document.createElement('li');
        li.textContent = value;
        li.dataset.value = value;
        if (index === selectedIndex) li.classList.add('selected');
        li.addEventListener('click', function() { selectIndex(index, true); });
        ul.appendChild(li);
        return li;
      });
      paint(selectedIndex);
      ul.scrollTop = selectedIndex * WHEEL_ITEM_H;
    },
    selectIndex: selectIndex
  };
}

function openWheelPickerForInput(input) {
  if (!input) return;
  if (wheelPicker.overlay && wheelPicker.overlay.classList.contains('active') && wheelPicker.target === input) return;
  var picker = ensureWheelPickerDom();
  picker.target = input;
  picker.kind = input.dataset.picker || (input.type === 'time' ? 'time' : 'date');
  picker.columnsEl.innerHTML = '';
  picker.clearBtn.style.display = input.dataset.clearable === '1' ? '' : 'none';

  if (picker.kind === 'time') {
    var t = parsePickerTime(input.value);
    picker.titleEl.textContent = '选择时间';
    var hourCol = createWheelColumn(wheelValues(0, 23, true), pad2(t.hour));
    var minuteCol = createWheelColumn(wheelValues(0, 59, true), pad2(t.minute));
    picker.columnsEl.appendChild(hourCol.el);
    picker.columnsEl.appendChild(minuteCol.el);
    picker.state = {
      hour: hourCol,
      minute: minuteCol,
      format: function() { return hourCol.getValue() + ':' + minuteCol.getValue(); }
    };
  } else {
    var d = parsePickerDate(input.value);
    var currentYear = new Date().getFullYear();
    var years = wheelValues(2000, currentYear + 10, false);
    var months = wheelValues(1, 12, true);
    picker.titleEl.textContent = '选择日期';
    var dayValues = wheelValues(1, daysInMonth(d.year, d.month), true);
    var yearCol, monthCol, dayCol;
    function rebuildDays() {
      var y = +yearCol.getValue();
      var m = +monthCol.getValue();
      var maxDay = daysInMonth(y, m);
      var currentDay = Math.min(+dayCol.getValue(), maxDay);
      dayCol.setValues(wheelValues(1, maxDay, true), pad2(currentDay));
    }
    yearCol = createWheelColumn(years, String(d.year), function() { window.setTimeout(rebuildDays, 0); });
    monthCol = createWheelColumn(months, pad2(d.month), function() { window.setTimeout(rebuildDays, 0); });
    dayCol = createWheelColumn(dayValues, pad2(d.day));
    picker.columnsEl.appendChild(yearCol.el);
    picker.columnsEl.appendChild(monthCol.el);
    picker.columnsEl.appendChild(dayCol.el);
    picker.state = {
      format: function() {
        return yearCol.getValue() + '-' + monthCol.getValue() + '-' + dayCol.getValue();
      }
    };
  }
  picker.overlay.classList.add('active');
}

function confirmWheelPicker() {
  var input = wheelPicker.target;
  if (!input || !wheelPicker.state) { closeWheelPicker(); return; }
  var value = wheelPicker.state.format();
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
  closeWheelPicker();
}

// ---------- 二维码扫码 ----------
var qrCurrentTab = 'upload';
var qrResultData = null;
var qrCameraStream = null;
var qrScanRaf = null;

function openQrScanner() {
  qrResultData = null;
  document.getElementById('qr-result').style.display = 'none';
  document.getElementById('qr-confirm-btn').disabled = true;
  document.getElementById('qr-upload-preview').style.display = 'none';
  document.getElementById('qr-camera-msg').textContent = '点击下方按钮开启摄像头';
  switchQrTab('upload');
  openModal('qr-modal');
}
function closeQrScanner() {
  stopQrCamera();
  closeModal('qr-modal');
}
function switchQrTab(tab) {
  qrCurrentTab = tab;
  document.getElementById('qr-tab-upload').classList.toggle('active', tab === 'upload');
  document.getElementById('qr-tab-camera').classList.toggle('active', tab === 'camera');
  document.getElementById('qr-upload-pane').style.display = tab === 'upload' ? 'block' : 'none';
  document.getElementById('qr-camera-pane').style.display = tab === 'camera' ? 'block' : 'none';
  if (tab !== 'camera') stopQrCamera();
}
function handleQrFile(e) {
  var file = e.target.files && e.target.files[0];
  if (!file) return;
  if (!window.jsQR) { showToast('二维码识别库未加载', 'error'); return; }
  var reader = new FileReader();
  reader.onerror = function() { showToast('读取图片失败，请重试', 'error'); };
  reader.onload = function(ev) {
    var img = new Image();
    img.onerror = function() { showToast('图片加载失败，格式可能不支持', 'error'); };
    img.onload = function() {
      var canvas = document.createElement('canvas');
      var ctx = canvas.getContext('2d');
      var max = 1200;
      var w = img.width, h = img.height;
      if (w > max || h > max) {
        var r = Math.min(max / w, max / h);
        w = Math.round(w * r); h = Math.round(h * r);
      }
      canvas.width = w; canvas.height = h;
      ctx.drawImage(img, 0, 0, w, h);
      var preview = document.getElementById('qr-upload-preview');
      var imgEl = document.getElementById('qr-upload-img');
      if (imgEl) imgEl.src = ev.target.result;
      if (preview) preview.style.display = 'block';
      try {
        var imageData = ctx.getImageData(0, 0, w, h);
        var code = window.jsQR(imageData.data, w, h, { inversionAttempts: 'attemptBoth' });
        if (code && code.data) {
          showQrResult(code.data);
          showToast('二维码识别成功', 'success');
        } else {
          showToast('未能识别二维码，请确保图片清晰', 'error');
        }
      } catch(err) {
        showToast('识别出错：' + (err.message || '未知错误'), 'error');
      }
    };
    img.src = ev.target.result;
  };
  reader.readAsDataURL(file);
  e.target.value = '';
}
function startQrCamera() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    showToast('当前浏览器不支持摄像头', 'error');
    return;
  }
  stopQrCamera();
  navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false })
    .then(function(stream) {
      qrCameraStream = stream;
      var video = document.getElementById('qr-video');
      video.srcObject = stream;
      video.play();
      document.getElementById('qr-camera-msg').textContent = '正在识别，请将二维码对准画面...';
      scanQrFrame();
    })
    .catch(function() {
      document.getElementById('qr-camera-msg').textContent = '无法访问摄像头，请检查权限设置';
      showToast('无法访问摄像头', 'error');
    });
}
function stopQrCamera() {
  if (qrScanRaf) { cancelAnimationFrame(qrScanRaf); qrScanRaf = null; }
  if (qrCameraStream) {
    qrCameraStream.getTracks().forEach(function(t) { t.stop(); });
    qrCameraStream = null;
  }
  var video = document.getElementById('qr-video');
  if (video) video.srcObject = null;
}
function scanQrFrame() {
  var video = document.getElementById('qr-video');
  var canvas = document.getElementById('qr-canvas');
  if (!video || !canvas || video.readyState < 2) {
    qrScanRaf = requestAnimationFrame(scanQrFrame);
    return;
  }
  var w = video.videoWidth, h = video.videoHeight;
  if (!w || !h) { qrScanRaf = requestAnimationFrame(scanQrFrame); return; }
  canvas.width = w; canvas.height = h;
  var ctx = canvas.getContext('2d');
  ctx.drawImage(video, 0, 0, w, h);
  var imageData = ctx.getImageData(0, 0, w, h);
  var code = window.jsQR && window.jsQR(imageData.data, w, h, { inversionAttempts: 'attemptBoth' });
  if (code && code.data) {
    showQrResult(code.data);
    showToast('二维码识别成功', 'success');
    stopQrCamera();
  } else {
    qrScanRaf = requestAnimationFrame(scanQrFrame);
  }
}
function showQrResult(text) {
  qrResultData = parseYunTong1Qr(text);
  var fields = '';
  if (qrResultData.trainNumber) fields += '<div class="qr-result-row"><span>车次</span><strong>' + escapeHtml(qrResultData.trainNumber) + '</strong></div>';
  if (qrResultData.onDutyTime) fields += '<div class="qr-result-row"><span>出勤时间</span><strong>' + escapeHtml(qrResultData.onDutyTime) + '</strong></div>';
  if (qrResultData.section) fields += '<div class="qr-result-row"><span>区段</span><strong>' + escapeHtml(qrResultData.section) + '</strong></div>';
  if (qrResultData.trainType) fields += '<div class="qr-result-row"><span>客货类型</span><strong>' + (qrResultData.trainType === 'freight' ? '货车' : '客车') + '</strong></div>';
  document.getElementById('qr-result-fields').innerHTML = fields;
  document.getElementById('qr-result-raw').textContent = text;
  document.getElementById('qr-result').style.display = 'block';
  document.getElementById('qr-confirm-btn').disabled = false;
}
function parseYunTong1Qr(text) {
  var result = { raw: text };
  if (!text || !text.trim()) return result;
  var trimmed = text.trim();
  // JSON
  try {
    if (trimmed.charAt(0) === '{' && trimmed.charAt(trimmed.length - 1) === '}') {
      var obj = JSON.parse(trimmed);
      mapQrFields(obj, result);
      return result;
    }
  } catch(e) { /* noop */ }
  // 行 key=value
  var lines = trimmed.split(/[\r\n;]+/);
  var kv = {}; var hasKv = false;
  for (var i = 0; i < lines.length; i++) {
    var m = lines[i].match(/^s*([^=:：s]+)s*[=:：]s*(.+?)s*$/);
    if (m) { kv[m[1].trim()] = m[2].trim(); hasKv = true; }
  }
  if (hasKv) { mapQrFields(kv, result); return result; }
  // 正则提取
  var tm = text.match(/([A-Z]d{1,5})/);
  if (tm) result.trainNumber = tm[1];
  var tim = text.match(/(d{1,2}):(d{2})/);
  if (tim) result.onDutyTime = (tim[1].length === 1 ? '0' + tim[1] : tim[1]) + ':' + tim[2];
  if (/(货)|【货】|货车|货运/.test(text)) result.trainType = 'freight';
  else if (/(客)|【客】|客车|客运/.test(text)) result.trainType = 'passenger';
  var sm = text.match(/([一-龥]+[-—][一-龥]+(?:[-—][一-龥]+)?)/);
  if (sm) result.section = sm[1].replace(/—/g, '-');
  result.date = new Date().toISOString().slice(0, 10);
  return result;
}
function mapQrFields(obj, result) {
  var keyMap = {
    '车次':'trainNumber','列车号':'trainNumber','trainNumber':'trainNumber','train_no':'trainNumber',
    '出勤':'onDutyTime','出勤时间':'onDutyTime','出乘时间':'onDutyTime','onDuty':'onDutyTime','onDutyTime':'onDutyTime',
    '司机':'driverName','司机姓名':'driverName','正司机':'driverName','司机工号':'driverId','工号':'driverId',
    '副司机':'assistantName','副司机姓名':'assistantName',
    '区段':'section','交路':'section','值乘区段':'section','计划交路':'section',
    '日期':'date','出勤日期':'date',
    '客货类型':'_type','客货':'_type','类型':'_type'
  };
  var allText = '';
  for (var k in obj) {
    if (!Object.prototype.hasOwnProperty.call(obj, k)) continue;
    allText += ' ' + obj[k];
    var field = keyMap[k];
    if (field && obj[k]) {
      if (field === '_type') {
        if (/货/.test(obj[k])) result.trainType = 'freight';
        else if (/客/.test(obj[k])) result.trainType = 'passenger';
      } else {
        result[field] = obj[k];
      }
    }
  }
  if (result.trainType == null) {
    if (/(货)|【货】|货车|货运/.test(allText)) result.trainType = 'freight';
    else if (/(客)|【客】|客车|客运/.test(allText)) result.trainType = 'passenger';
  }
  // 规范化时间
  if (result.onDutyTime) {
    var m = result.onDutyTime.match(/(d{1,2})[:：](d{2})/);
    if (m) result.onDutyTime = (m[1].length === 1 ? '0' + m[1] : m[1]) + ':' + m[2];
  }
  // 规范化日期
  if (result.date) {
    var dm = result.date.match(/(d{4})[-/年](d{1,2})[-/月](d{1,2})/);
    if (dm) result.date = dm[1] + '-' + (dm[2].length === 1 ? '0' + dm[2] : dm[2]) + '-' + (dm[3].length === 1 ? '0' + dm[3] : dm[3]);
    else if (/^d{8}$/.test(result.date)) result.date = result.date.slice(0,4) + '-' + result.date.slice(4,6) + '-' + result.date.slice(6,8);
  } else {
    result.date = new Date().toISOString().slice(0, 10);
  }
}
function confirmQrResult() {
  if (!qrResultData) return;
  var r = qrResultData;
  if (r.date) document.querySelector('[name=wh_date]').value = r.date;
  if (r.onDutyTime) document.querySelector('[name=wh_onDuty]').value = r.onDutyTime;
  if (r.trainNumber) { document.querySelector('[name=wh_trainNumber]').value = r.trainNumber; onTrainNumberInput(); }
  if (r.trainType) { document.querySelector('[name=wh_trainType]').value = r.trainType; updateSectionOptions(); }
  if (r.section) document.querySelector('[name=wh_section]').value = r.section;
  var remarkEl = document.querySelector('[name=wh_remark]');
  if (remarkEl && r.raw) {
    var old = remarkEl.value || '';
    remarkEl.value = old ? old + '\n【扫码内容】' + r.raw : '【扫码内容】' + r.raw;
  }
  closeQrScanner();
  showToast('已从二维码填入信息，请核对后保存', 'success');
}

// ---------- 路由 ----------
var currentPage = 'dashboard';
function navigate(hash) {
  window.location.hash = hash;
  handleRoute();
}
function handleRoute() {
  var hash = window.location.hash.slice(1) || 'dashboard';
  currentPage = hash;
  if (hash === 'monthly') renderMonthlyList();
  if (hash === 'yearly') renderYearlyList();
  document.querySelectorAll('.page').forEach(function(p) { p.classList.remove('active'); });
  var page = document.getElementById('page-' + hash);
  if (page) page.classList.add('active');
  document.querySelectorAll('.nav-item').forEach(function(n) {
    n.classList.toggle('active', n.getAttribute('data-page') === hash);
  });
  document.querySelectorAll('.bottom-nav-item').forEach(function(n) {
    n.classList.toggle('active', n.getAttribute('data-page') === hash);
  });
  // 渲染对应页面
  if (hash === 'dashboard') renderDashboard();
  else if (hash === 'work-hours') renderWorkHours();
  else if (hash === 'crew-expense') renderExpenses();
  else if (hash === 'overtime') renderOvertime();
  else if (hash === 'settings') renderSettings();
}
window.addEventListener('hashchange', handleRoute);

// ---------- 通用：日期范围/维度 ----------
var dashboardDimension = 'month'; // day / month
function renderPaydayCountdown() {
  var payday = getNextPayday();
  var now = new Date();
  var today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  var diff = Math.ceil((payday - today) / (1000 * 60 * 60 * 24));
  var view = paydayCountdownView(diff);
  var countEl = document.getElementById('payday-countdown');
  var unitEl = document.getElementById('payday-unit');
  var labelEl = document.getElementById('payday-label');
  var dateEl = document.getElementById('payday-date-text');
  if (countEl) countEl.textContent = view.count;
  if (unitEl) {
    unitEl.textContent = view.unit ? ' ' + view.unit : '';
    unitEl.style.display = view.unit ? '' : 'none';
  }
  if (labelEl) labelEl.textContent = view.label;
  if (dateEl) dateEl.textContent = payday.getFullYear() + '年' + (payday.getMonth()+1) + '月' + payday.getDate() + '日发薪（遇周末调整）';
}

// ---------- 概览页 ----------
function renderDashboard() {
  renderPaydayCountdown();
  renderPunchCard();
  var range = getDateRange(dashboardDimension);
  var profile = getProfile();
  var userRole = profile.defaultRole || '';
  var wh = getWorkHours().filter(function(w) { return inRange(w.date, range) && (!userRole || w.role === userRole); });
  var ex = getExpenses().filter(function(e) { return inRange(e.date, range) && (!userRole || e.role === userRole); });
  var cfg = getConfig();

  var totalMin = wh.reduce(function(s, w) { return s + w.duration; }, 0);
  var totalExpense = ex.reduce(function(s, e) { return s + e.amount; }, 0);
  var driverMin = wh.filter(function(w) { return w.role === 'driver'; }).reduce(function(s, w) { return s + w.duration; }, 0);
  var assistantMin = wh.filter(function(w) { return w.role === 'assistant'; }).reduce(function(s, w) { return s + w.duration; }, 0);

  var overtimeThresholdMin = 176 * 60; // 超劳起算176小时
  var driverMonthMin = wh.filter(function(w) { return w.role === 'driver'; }).reduce(function(s, w) { return s + w.duration; }, 0);
  var assistantMonthMin = wh.filter(function(w) { return w.role === 'assistant'; }).reduce(function(s, w) { return s + w.duration; }, 0);
  var driverOvertime = Math.max(0, driverMonthMin - overtimeThresholdMin);
  var assistantOvertime = Math.max(0, assistantMonthMin - overtimeThresholdMin);

  // KPI
  document.getElementById('kpi-total').textContent = (totalMin / 60).toFixed(1) + 'h';
  document.getElementById('kpi-expense').textContent = '¥' + totalExpense.toFixed(0);
  document.getElementById('kpi-driver').textContent = (driverOvertime / 60).toFixed(1) + 'h';
  document.getElementById('kpi-assistant').textContent = (assistantOvertime / 60).toFixed(1) + 'h';
  // 根据设置的职务隐藏另一职务的超劳卡片
  var kpiCards = document.querySelectorAll('.kpi-card');
  if (userRole === 'driver') { if (kpiCards[3]) kpiCards[3].style.display = 'none'; if (kpiCards[2]) kpiCards[2].style.display = ''; }
  else if (userRole === 'assistant') { if (kpiCards[2]) kpiCards[2].style.display = 'none'; if (kpiCards[3]) kpiCards[3].style.display = ''; }
  else { if (kpiCards[2]) kpiCards[2].style.display = ''; if (kpiCards[3]) kpiCards[3].style.display = ''; }

  // 本月工时进度
  var monthStandard = 166;
  var payPeriod = getPayPeriodRange();
  var monthHours = getWorkHours().filter(function(w) { return inRange(w.date, payPeriod) && (!userRole || w.role === userRole); })
    .reduce(function(s, w) { return s + w.duration; }, 0) / 60;
  var remain = Math.max(0, monthStandard - monthHours);
  var pct = Math.min(100, (monthHours / monthStandard) * 100);
  var stdEl = document.getElementById('month-standard-hours');
  if (stdEl) stdEl.textContent = monthStandard;
  var doneEl = document.getElementById('month-done-hours');
  if (doneEl) doneEl.textContent = monthHours.toFixed(1);
  var remainEl = document.getElementById('month-remain-text');
  if (remainEl) remainEl.textContent = remain > 0 ? ('还差 ' + remain.toFixed(1) + ' 小时够') : '已达成月度目标';
  var barEl = document.getElementById('month-progress-bar');
  if (barEl) barEl.style.width = pct + '%';
  var descEl = document.getElementById('month-progress-desc');
  if (descEl) descEl.textContent = remain > 0 ? ('距离月度目标还需 ' + remain.toFixed(1) + ' 小时') : '本月工时已达标，继续保持';

  // 图表数据：最近7天
  renderTrendChart();

  // 最近记录
  var recentWh = getWorkHours().filter(function(w) { return !userRole || w.role === userRole; }).sort(function(a,b) { return b.createdAt - a.createdAt; }).slice(0, 5);
  var recentEx = getExpenses().filter(function(e) { return !userRole || e.role === userRole; }).sort(function(a,b) { return b.createdAt - a.createdAt; }).slice(0, 5);

  var whTable = document.getElementById('recent-wh');
  whTable.innerHTML = recentWh.length ? recentWh.map(function(w) {
    return '<tr><td>' + escapeHtml(w.date) + '</td><td><span class="badge ' + roleBadgeClass(w.role) + '">' + escapeHtml(roleLabel(w.role)) + '</span></td>' +
      '<td>' + escapeHtml(w.trainNumber || '-') + (w.locomotive ? '<div style="font-size:11px;color:#94a3b8;margin-top:2px">机车 ' + escapeHtml(w.locomotive) + '</div>' : '') + '</td><td class="mono">' + escapeHtml(w.onDutyTime) + ' - ' + escapeHtml(w.offDutyTime) + '</td>' +
      '<td class="mono">' + formatDuration(w.duration) + '</td></tr>';
  }).join('') : '<tr><td colspan="5" class="empty-state"><div class="text">暂无工时记录</div></td></tr>';

  var exTable = document.getElementById('recent-ex');
  exTable.innerHTML = recentEx.length ? recentEx.map(function(e) {
    return '<tr><td>' + escapeHtml(e.date) + '</td><td>' + escapeHtml(e.trainNumber || '-') + '</td><td>' + escapeHtml(e.type || '-') + '</td>' +
      '<td><span class="badge ' + roleBadgeClass(e.role) + '">' + escapeHtml(roleLabel(e.role)) + '</span></td>' +
      '<td class="mono text-right">¥' + e.amount.toFixed(2) + '</td></tr>';
  }).join('') : '<tr><td colspan="5" class="empty-state"><div class="text">暂无费用记录</div></td></tr>';
}

// ---------- 值乘区段联动（动态可增删） ----------
var DEFAULT_SECTIONS = [
  {name:'西宁-柯柯',cat:'down'},{name:'柯柯-格尔木',cat:'down'},{name:'西宁-格尔木',cat:'down'},
  {name:'格尔木-柯柯',cat:'up'},{name:'柯柯-西宁',cat:'up'},{name:'格尔木-西宁',cat:'up'},
  {name:'格尔木-察尔汗-格尔木',cat:'short'},{name:'格尔木-达布逊-格尔木',cat:'short'},
  {name:'格尔木-锡铁山-格尔木',cat:'short'},{name:'格尔木-饮马峡-格尔木',cat:'short'},
  {name:'柯柯-德令哈-柯柯',cat:'short'},{name:'柯柯-察汗诺-柯柯',cat:'short'},
  {name:'柯柯-饮马峡-柯柯',cat:'short'},{name:'柯柯-锡铁山-柯柯',cat:'short'}
];
var PASSENGER_SECTIONS = ['西宁-格尔木','格尔木-西宁'];
function getSections(){var s=readJSONSetting('sectionList',[]);if(Array.isArray(s)&&s.length)return s;return JSON.parse(JSON.stringify(DEFAULT_SECTIONS));}
function saveSections(l){writeJSONSetting('sectionList',l);}
function getAllSectionNames(){return getSections().map(function(s){return s.name;});}
function getSectionsByCat(c){return getSections().filter(function(s){return s.cat===c;}).map(function(s){return s.name;});}
function getCurrentWorkshopId(){
  try { return (getProfile() && getProfile().workshopId) || ''; }
  catch (e) { console.warn('读取车间/线路失败:', e); return ''; }
}
// 表单优先使用车间模板；西一、西二没有独立模板时沿用可维护的完整区段列表。
function getFormSectionNames(){
  var preset = getSectionPresetByWorkshop(getCurrentWorkshopId());
  return preset.length ? preset : getAllSectionNames();
}
// 老用户在设置中切换到马海/敦煌线时，只补齐缺失交路，不删除已有自定义区段和费用配置。
function mergeSectionPreset(id){
  var names = getSectionPresetByWorkshop(id);
  if (!names.length) return false;
  var list = getSections();
  var changed = false;
  names.forEach(function(name) {
    if (!list.some(function(s){return s.name === name;})) {
      list.push({ name: name, cat: 'route' });
      changed = true;
    }
  });
  if (changed) saveSections(list);
  return changed;
}
function addSection(name,cat){var l=getSections();if(l.find(function(s){return s.name===name;}))return false;l.push({name:name,cat:cat||'short'});saveSections(l);return true;}
function deleteSection(name){saveSections(getSections().filter(function(s){return s.name!==name;}));}

function onTrainNumberInput() {
  var train = document.querySelector('[name=wh_trainNumber]').value.trim();
  if (!train) return;
  var lastChar = train.slice(-1);
  if (!/^\d$/.test(lastChar)) return;
  var num = parseInt(lastChar, 10);
  var dirSelect = document.querySelector('[name=wh_direction]');
  if (num % 2 === 1) dirSelect.value = 'down';
  else dirSelect.value = 'up';
  updateSectionOptions();
}

function updateSectionOptions() {
  var trainType = document.querySelector('[name=wh_trainType]').value;
  var direction = document.querySelector('[name=wh_direction]').value;
  var sectionSelect = document.querySelector('[name=wh_section]');
  var current = sectionSelect.value;
  var workshopPreset = getSectionPresetByWorkshop(getCurrentWorkshopId());
  var list;
  if (workshopPreset.length) {
    list = workshopPreset.slice();
  } else if (trainType === 'passenger') {
    list = PASSENGER_SECTIONS;
  } else if (direction === 'down') {
    list = getSectionsByCat("down");
  } else if (direction === 'up') {
    list = getSectionsByCat("up");
  } else if (direction === 'short') {
    list = getSectionsByCat("short");
  } else {
    list = getAllSectionNames();
  }
  // 编辑历史记录时，若旧区段不在当前车间模板内，仍保留该值避免下拉被清空。
  if (current && list.indexOf(current) < 0) list = [current].concat(list);
  sectionSelect.innerHTML = '<option value="">请选择区段</option>';
  list.forEach(function(s) {
    var opt = document.createElement('option');
    opt.value = s; opt.textContent = s;
    sectionSelect.appendChild(opt);
  });
  if (list.indexOf(current) >= 0) sectionSelect.value = current;
  updateSectionFeeDisplay();
}

function updateSectionFeeDisplay() {
  var section = document.querySelector('[name=wh_section]').value;
  var feeEl = document.getElementById('wh-section-fee');
  if (!feeEl) return;
  if (section) { feeEl.textContent = '标准乘务费：¥' + getSectionRate(section); feeEl.style.display = 'block'; }
  else { feeEl.style.display = 'none'; }
}

function switchDimension(dim) {
  dashboardDimension = dim;
  document.querySelectorAll('.dim-tab').forEach(function(t) {
    t.classList.toggle('active', t.getAttribute('data-dim') === dim);
  });
  renderDashboard();
}

// ---------- 趋势图（Canvas 原生绘制）----------
function renderTrendChart() {
  var canvas = document.getElementById('trend-chart');
  if (!canvas) return;
  var ctx = canvas.getContext('2d');
  var w = canvas.parentElement.clientWidth;
  var h = 240;
  canvas.width = w * 2;
  canvas.height = h * 2;
  canvas.style.width = w + 'px';
  canvas.style.height = h + 'px';
  ctx.scale(2, 2);

  var days = 7;
  var labels = [];
  var driverData = [];
  var assistantData = [];
  var wh = getWorkHours();
  var std = getConfig().standardHoursPerDay * 60;

  for (var i = days - 1; i >= 0; i--) {
    var d = new Date();
    d.setDate(d.getDate() - i);
    var ds = dateStr(d);
    labels.push((d.getMonth()+1) + '/' + d.getDate());
    var dayWh = wh.filter(function(w) { return w.date === ds; });
    driverData.push(dayWh.filter(function(w){return w.role==='driver'}).reduce(function(s,w){return s+w.duration},0)/60);
    assistantData.push(dayWh.filter(function(w){return w.role==='assistant'}).reduce(function(s,w){return s+w.duration},0)/60);
  }

  var maxVal = Math.max(std / 60, ...driverData.map(function(d,i){return d+assistantData[i]})) * 1.15 || 10;
  var padL = 40, padR = 16, padT = 20, padB = 28;
  var chartW = w - padL - padR;
  var chartH = h - padT - padB;
  var barW = chartW / days * 0.6;
  var gap = chartW / days * 0.4;

  // 网格线
  ctx.strokeStyle = '#e2e8f0';
  ctx.lineWidth = 1;
  ctx.font = '11px -apple-system, "PingFang SC", sans-serif';
  ctx.fillStyle = '#94a3b8';
  ctx.textAlign = 'right';
  var gridLines = 4;
  for (var g = 0; g <= gridLines; g++) {
    var y = padT + chartH - (chartH * g / gridLines);
    var val = (maxVal * g / gridLines).toFixed(0);
    ctx.beginPath();
    ctx.moveTo(padL, y);
    ctx.lineTo(w - padR, y);
    ctx.stroke();
    ctx.fillText(val + 'h', padL - 6, y + 3);
  }

  // 标准线
  var stdY = padT + chartH - (chartH * (std / 60) / maxVal);
  if (stdY >= padT && stdY <= padT + chartH) {
    ctx.strokeStyle = '#dc2626';
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(padL, stdY);
    ctx.lineTo(w - padR, stdY);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = '#dc2626';
    ctx.textAlign = 'left';
    ctx.fillText('标准 ' + (std/60) + 'h', padL + 4, stdY - 4);
  }

  // 柱状图（堆叠）
  ctx.textAlign = 'center';
  for (var j = 0; j < days; j++) {
    var x = padL + gap / 2 + j * (barW + gap);
    var totalH = (driverData[j] + assistantData[j]) / maxVal * chartH;
    var driverH = driverData[j] / maxVal * chartH;
    var asstH = assistantData[j] / maxVal * chartH;

    // 副司机（底部）
    ctx.fillStyle = '#0891b2';
    ctx.fillRect(x, padT + chartH - asstH, barW, asstH);
    // 司机（上部）
    ctx.fillStyle = '#1e3a8a';
    ctx.fillRect(x, padT + chartH - totalH, barW, driverH);

    // x 轴标签
    ctx.fillStyle = '#64748b';
    ctx.fillText(labels[j], x + barW / 2, padT + chartH + 18);
  }
}

// ---------- 工时记录页 ----------
var whFilter = { dateFrom: '', dateTo: '', role: 'all', keyword: '' };

// ---------- 月份切换功能 ----------
var whCurrentYear = new Date().getFullYear();
var whCurrentMonth = new Date().getMonth() + 1;
var exCurrentYear = new Date().getFullYear();
var exCurrentMonth = new Date().getMonth() + 1;

function updateWhMonthLabel() {
  var label = document.getElementById('wh-month-label');
  if (label) label.textContent = whCurrentYear + '年' + whCurrentMonth + '月';
}

function updateExMonthLabel() {
  var label = document.getElementById('ex-month-label');
  if (label) label.textContent = exCurrentYear + '年' + exCurrentMonth + '月';
}

function changeWhMonth(delta) {
  whCurrentMonth += delta;
  if (whCurrentMonth < 1) { whCurrentMonth = 12; whCurrentYear--; }
  if (whCurrentMonth > 12) { whCurrentMonth = 1; whCurrentYear++; }
  updateWhMonthLabel();
  var year = whCurrentYear;
  var month = String(whCurrentMonth).padStart(2, '0');
  var daysInMonth = new Date(year, whCurrentMonth, 0).getDate();
  whFilter.dateFrom = year + '-' + month + '-01';
  whFilter.dateTo = year + '-' + month + '-' + String(daysInMonth).padStart(2, '0');
  var dateInputs = document.querySelectorAll('#page-work-hours [data-picker="date"]');
  if (dateInputs[0]) dateInputs[0].value = whFilter.dateFrom;
  if (dateInputs[1]) dateInputs[1].value = whFilter.dateTo;
  renderWorkHours();
}

function changeExMonth(delta) {
  exCurrentMonth += delta;
  if (exCurrentMonth < 1) { exCurrentMonth = 12; exCurrentYear--; }
  if (exCurrentMonth > 12) { exCurrentMonth = 1; exCurrentYear++; }
  updateExMonthLabel();
  var year = exCurrentYear;
  var month = String(exCurrentMonth).padStart(2, '0');
  var daysInMonth = new Date(year, exCurrentMonth, 0).getDate();
  exFilter.dateFrom = year + '-' + month + '-01';
  exFilter.dateTo = year + '-' + month + '-' + String(daysInMonth).padStart(2, '0');
  var dateInputs = document.querySelectorAll('#page-crew-expense [data-picker="date"]');
  if (dateInputs[0]) dateInputs[0].value = exFilter.dateFrom;
  if (dateInputs[1]) dateInputs[1].value = exFilter.dateTo;
  renderExpenses();
}

// ---------- 月度汇总 ----------
function renderMonthlyList() {
  var container = document.getElementById('monthly-list');
  if (!container) return;
  var workHours = getWorkHours();
  var expenses = getExpenses();
  var monthMap = {};
  workHours.forEach(function(w) {
    var ym = w.date.substring(0, 7);
    if (!monthMap[ym]) monthMap[ym] = { hours: 0, count: 0, expenses: 0 };
    monthMap[ym].hours += w.duration;
    monthMap[ym].count++;
  });
  expenses.forEach(function(e) {
    var ym = e.date.substring(0, 7);
    if (!monthMap[ym]) monthMap[ym] = { hours: 0, count: 0, expenses: 0 };
    monthMap[ym].expenses += e.amount;
  });
  var months = Object.keys(monthMap).sort().reverse();
  if (months.length === 0) {
    container.innerHTML = '<div class="card"><div class="card-body" style="text-align:center;padding:40px;color:#64748b"><div style="font-size:48px;margin-bottom:12px">📊</div>暂无数据，先添加工时记录吧</div></div>';
    return;
  }
  container.innerHTML = months.map(function(ym) {
    var data = monthMap[ym];
    var parts = ym.split('-');
    var hours = Math.floor(data.hours / 60);
    var minutes = data.hours % 60;
    var hourStr = hours + '小时' + (minutes > 0 ? minutes + '分' : '');
    return '<div class="card" style="margin-bottom:12px">' +
      '<div class="card-body" style="padding:14px 16px">' +
        '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px">' +
          '<div style="font-weight:600;font-size:16px">' + escapeHtml(parts[0]) + '年' + parseInt(parts[1], 10) + '月</div>' +
          '<div style="font-size:12px;color:#64748b">' + data.count + ' 趟</div>' +
        '</div>' +
        '<div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-top:8px">' +
          '<div><div style="font-size:11px;color:#64748b;margin-bottom:2px">总工时</div>' +
          '<div style="font-weight:600;color:#1e3a8a">' + hourStr + '</div></div>' +
          '<div><div style="font-size:11px;color:#64748b;margin-bottom:2px">总费用</div>' +
          '<div style="font-weight:600;color:#059669">¥' + data.expenses.toFixed(2) + '</div></div>' +
        '</div>' +
      '</div>' +
    '</div>';
  }).join('');
}

// ---------- 年度统计 ----------
function renderYearlyList() {
  var container = document.getElementById('yearly-list');
  if (!container) return;
  var workHours = getWorkHours();
  var expenses = getExpenses();
  var yearMap = {};
  workHours.forEach(function(w) {
    var y = w.date.substring(0, 4);
    if (!yearMap[y]) yearMap[y] = { hours: 0, count: 0, expenses: 0 };
    yearMap[y].hours += w.duration;
    yearMap[y].count++;
  });
  expenses.forEach(function(e) {
    var y = e.date.substring(0, 4);
    if (!yearMap[y]) yearMap[y] = { hours: 0, count: 0, expenses: 0 };
    yearMap[y].expenses += e.amount;
  });
  var years = Object.keys(yearMap).sort().reverse();
  if (years.length === 0) {
    container.innerHTML = '<div class="card"><div class="card-body" style="text-align:center;padding:40px;color:#64748b"><div style="font-size:48px;margin-bottom:12px">📅</div>暂无数据</div></div>';
    return;
  }
  container.innerHTML = years.map(function(y) {
    var data = yearMap[y];
    var hours = Math.floor(data.hours / 60);
    var minutes = data.hours % 60;
    var hourStr = hours + '小时' + (minutes > 0 ? minutes + '分' : '');
    var avgHours = data.count > 0 ? Math.floor(data.hours / data.count) : 0;
    return '<div class="card" style="margin-bottom:12px">' +
      '<div class="card-body" style="padding:16px">' +
        '<div style="font-weight:700;font-size:18px;margin-bottom:12px;color:#1e3a8a">' + escapeHtml(y) + '年</div>' +
        '<div style="display:grid;grid-template-columns:1fr 1fr;gap:12px">' +
          '<div><div style="font-size:11px;color:#64748b;margin-bottom:2px">总工时</div>' +
          '<div style="font-weight:600;font-size:16px">' + hourStr + '</div></div>' +
          '<div><div style="font-size:11px;color:#64748b;margin-bottom:2px">总费用</div>' +
          '<div style="font-weight:600;font-size:16px;color:#059669">¥' + data.expenses.toFixed(2) + '</div></div>' +
          '<div><div style="font-size:11px;color:#64748b;margin-bottom:2px">出勤趟数</div>' +
          '<div style="font-weight:600">' + data.count + ' 趟</div></div>' +
          '<div><div style="font-size:11px;color:#64748b;margin-bottom:2px">平均工时/趟</div>' +
          '<div style="font-weight:600">' + Math.floor(avgHours/60) + '小时' + (avgHours%60) + '分</div></div>' +
        '</div>' +
      '</div>' +
    '</div>';
  }).join('');
}

// ---------- 列表分页 ----------
var WH_PAGE_SIZE = 50;
var whPage = 1;
var filteredWorkHours = [];

var EX_PAGE_SIZE = 50;
var exPage = 1;
var filteredExpenses = [];

function loadMoreWorkHours() {
  whPage++;
  var start = (whPage - 1) * WH_PAGE_SIZE;
  var end = whPage * WH_PAGE_SIZE;
  var pageData = filteredWorkHours.slice(0, end);
  appendWorkHourRows(pageData);
  updateLoadMoreBtn('wh', filteredWorkHours.length, end);
}

function loadMoreExpenses() {
  exPage++;
  var start = (exPage - 1) * EX_PAGE_SIZE;
  var end = exPage * EX_PAGE_SIZE;
  var pageData = filteredExpenses.slice(0, end);
  appendExpenseRows(pageData);
  updateLoadMoreBtn('ex', filteredExpenses.length, end);
}

function updateLoadMoreBtn(type, total, loaded) {
  var btn = document.getElementById(type + '-load-more');
  if (!btn) return;
  if (loaded >= total) {
    btn.style.display = 'none';
  } else {
    btn.style.display = 'block';
  }
}

function appendWorkHourRows(list) {
  var tbody = document.getElementById('wh-table-body');
  tbody.innerHTML = list.map(function(w) {
    return '<tr>' +
      '<td>' + escapeHtml(w.date) + '</td>' +
      '<td><span class="badge ' + roleBadgeClass(w.role) + '">' + escapeHtml(roleLabel(w.role)) + '</span></td>' +
      '<td>' + escapeHtml(w.trainType ? trainTypeLabel(w.trainType) : '-') + '</td>' +
      '<td>' + escapeHtml(w.trainNumber || '-') + '</td>' +
      '<td>' + escapeHtml(w.locomotive || '-') + '</td>' +
      '<td>' + escapeHtml(w.section || '-') +
        ((w.location || w.offDutyLocation) ? '<div style="font-size:11px;color:#94a3b8;margin-top:2px">📍' +
          escapeHtml(w.location || '-') + (w.offDutyLocation ? ' → ' + escapeHtml(w.offDutyLocation) : '') +
        '</div>' : '') +
      '</td>' +
      '<td class="mono">' + escapeHtml(w.onDutyTime) + ' - ' + escapeHtml(w.offDutyTime) + '</td>' +
      '<td class="mono">' + formatDuration(w.duration) + '</td>' +
      '<td class="text-right">' +
        '<button class="btn btn-sm btn-ghost" onclick="editWorkHour(\'' + escapeHandlerId(w.id) + '\')">编辑</button>' +
        '<button class="btn btn-sm btn-ghost" style="color:#dc2626" onclick="deleteWorkHour(\'' + escapeHandlerId(w.id) + '\')">删除</button>' +
      '</td></tr>';
  }).join('');
}

function appendExpenseRows(list) {
  var tbody = document.getElementById('ex-table-body');
  tbody.innerHTML = list.map(function(e) {
    var trainCell = escapeHtml(e.trainNumber || '-') +
      (e.locomotive ? '<div style="font-size:11px;color:#94a3b8;margin-top:2px">机车 ' + escapeHtml(e.locomotive) + '</div>' : '');
    var typeCell = escapeHtml(e.type || '-') +
      (e.autoGenerated ? ' <span style="font-size:10px;color:#0369a1;background:#e0f2fe;padding:1px 5px;border-radius:3px">自动</span>' : '');
    return '<tr>' +
      '<td>' + escapeHtml(e.date) + '</td>' +
      '<td>' + trainCell + '</td>' +
      '<td>' + escapeHtml(e.section || '-') + '</td>' +
      '<td class="mono">' + (e.duration ? formatDuration(e.duration) : '-') + '</td>' +
      '<td>' + typeCell + '</td>' +
      '<td><span class="badge ' + roleBadgeClass(e.role) + '">' + escapeHtml(roleLabel(e.role)) + '</span></td>' +
      '<td class="mono text-right">¥' + Number(e.amount || 0).toFixed(2) + '</td>' +
      '<td>' + escapeHtml(e.remark || '-') + '</td>' +
      '<td class="text-right">' +
        '<button class="btn btn-sm btn-ghost" onclick="editExpense(\'' + escapeHandlerId(e.id) + '\')">编辑</button>' +
        '<button class="btn btn-sm btn-ghost" style="color:#dc2626" onclick="deleteExpense(\'' + escapeHandlerId(e.id) + '\')">删除</button>' +
      '</td></tr>';
  }).join('');
}

function renderWorkHours() {
  whPage = 1;
  var list = getWorkHours().sort(function(a,b) { return b.date.localeCompare(a.date) || b.createdAt - a.createdAt; });

  if (whFilter.dateFrom) list = list.filter(function(w) { return w.date >= whFilter.dateFrom; });
  if (whFilter.dateTo) list = list.filter(function(w) { return w.date <= whFilter.dateTo; });
  if (whFilter.role !== 'all') list = list.filter(function(w) { return w.role === whFilter.role; });
  if (whFilter.keyword) {
    var kw = whFilter.keyword.toLowerCase();
    list = list.filter(function(w) {
      return (w.trainNumber || '').toLowerCase().indexOf(kw) >= 0 ||
             (w.locomotive || '').toLowerCase().indexOf(kw) >= 0 ||
             (w.remark || '').toLowerCase().indexOf(kw) >= 0 ||
             (w.section || '').toLowerCase().indexOf(kw) >= 0;
    });
  }

  filteredWorkHours = list;
  var tbody = document.getElementById('wh-table-body');
  if (list.length === 0) {
    tbody.innerHTML = '<tr><td colspan="9" class="empty-state"><div class="icon">📋</div><div class="text">暂无工时记录，点击「添加记录」开始录入</div></td></tr>';
    updateLoadMoreBtn('wh', 0, 0);
    return;
  }
  var firstPage = list.slice(0, WH_PAGE_SIZE);
  appendWorkHourRows(firstPage);
  updateLoadMoreBtn('wh', list.length, firstPage.length);
}

function openWorkHourForm(editId, prefill) {
  var title = document.getElementById('wh-modal-title');
  var form = document.getElementById('wh-form');
  form.reset();
  form.dataset.editId = editId || '';
  ['wh_location', 'wh_off_location'].forEach(function(name) {
    var el = form.elements && form.elements[name];
    if (el) {
      el.value = '';
      delete el.dataset.manual;
      delete el.dataset.auto;
    }
  });

  if (editId) {
    title.textContent = '编辑工时记录';
    var w = getWorkHours().find(function(x) { return x.id === editId; });
    if (w) {
      form.wh_date.value = w.date;
      form.wh_onDuty.value = w.onDutyTime;
      form.wh_offDuty.value = w.offDutyTime;
      form.wh_role.value = w.role;
      form.wh_trainNumber.value = w.trainNumber || '';
      form.wh_locomotive.value = w.locomotive || '';
      form.wh_trainType.value = w.trainType || '';
      form.wh_direction.value = w.direction || '';
      updateSectionOptions();
      form.wh_section.value = w.section || '';
      form.wh_remark.value = w.remark || '';
      var locEl = whLocationInput('start');
      var offLocEl = whLocationInput('end');
      if (locEl) locEl.value = w.location || '';
      if (offLocEl) offLocEl.value = w.offDutyLocation || '';
    }
  } else {
    title.textContent = '添加工时记录';
    form.wh_date.value = todayStr();
    form.wh_onDuty.value = '08:00';
    form.wh_offDuty.value = '18:00';
    // 预填个人偏好
    var p = getProfile();
    if (p.defaultRole) form.wh_role.value = p.defaultRole;
    if (p.defaultTrainType) form.wh_trainType.value = p.defaultTrainType;
    updateSectionOptions();
    prefillLocationToForm();
  }

  if (!editId && prefill) {
    form.wh_date.value = prefill.date || todayStr();
    form.wh_onDuty.value = prefill.onDutyTime || '08:00';
    form.wh_offDuty.value = prefill.offDutyTime || '18:00';
    form.wh_role.value = prefill.role || getProfile().defaultRole || 'driver';
    form.wh_trainType.value = prefill.trainType || getProfile().defaultTrainType || '';
    form.wh_trainNumber.value = prefill.trainNumber || '';
    form.wh_locomotive.value = prefill.locomotive || '';
    form.wh_remark.value = prefill.remark || '';
    if (prefill.trainNumber && typeof onTrainNumberInput === 'function') onTrainNumberInput();
    if (prefill.direction) form.wh_direction.value = prefill.direction;
    updateSectionOptions();
    if (prefill.section) {
      var sectionSelect = form.wh_section;
      var exists = Array.prototype.some.call(sectionSelect.options, function(o) { return o.value === prefill.section; });
      if (!exists) {
        var opt = document.createElement('option');
        opt.value = prefill.section;
        opt.textContent = prefill.section;
        sectionSelect.appendChild(opt);
      }
      sectionSelect.value = prefill.section;
      if (typeof updateSectionFeeDisplay === 'function') updateSectionFeeDisplay();
    }
    var locEl = whLocationInput('start');
    var offLocEl = whLocationInput('end');
    if (locEl && prefill.location) locEl.value = prefill.location;
    if (offLocEl && prefill.offDutyLocation) offLocEl.value = prefill.offDutyLocation;
  }

  applySectionLocationPlan();
  openModal('wh-modal');
}

function submitWorkHour(e) {
  e.preventDefault();
  var form = document.getElementById('wh-form');
  var editId = form.dataset.editId;
  var date = form.wh_date.value;
  var onDuty = form.wh_onDuty.value;
  var offDuty = form.wh_offDuty.value;
  var role = form.wh_role.value;
  if (!date || !onDuty || !offDuty || !role) {
    showToast('请填写必填项', 'error');
    return;
  }
  var duration = calcDuration(onDuty, offDuty);
  if (!duration || duration <= 0) {
    showToast('退勤时间需晚于出勤时间；如为跨天或漏退勤，请修正时间后保存', 'error');
    return;
  }

  var item = {
    date: date,
    onDutyTime: onDuty,
    offDutyTime: offDuty,
    duration: duration,
    role: role,
    trainNumber: form.wh_trainNumber.value || undefined,
    locomotive: form.wh_locomotive.value || undefined,
    trainType: form.wh_trainType.value || undefined,
    direction: form.wh_direction.value || undefined,
    section: form.wh_section.value || undefined,
    remark: form.wh_remark.value || undefined,
    location: (function () {
      var v = (form.elements && form.elements['wh_location'] ? form.elements['wh_location'].value : '') || '';
      return v || undefined;
    })(),
    offDutyLocation: (function () {
      var v = (form.elements && form.elements['wh_off_location'] ? form.elements['wh_off_location'].value : '') || '';
      return v || undefined;
    })(),
  };

  var oldDate = null;
  var isPunchRecovery = !editId && punchRecoveryPending;
  if (editId) {
    var prev = getWorkHours().find(function(x) { return x.id === editId; });
    if (prev) oldDate = prev.date;
    item.id = editId;
  } else {
    item.id = genId('wh');
    item.createdAt = Date.now();
    item.source = 'user';
    if (isPunchRecovery) item.recoveredFromPunch = true;
  }

  try {
    saveRecord('workHours', item, oldDate); // 改日期跨计薪年时，先写新键再清旧键
  } catch (saveErr) {
    console.error('手工工时保存失败:', saveErr);
    var reason = saveErr && saveErr.message ? saveErr.message : '本地存储异常';
    showToast('工时保存失败：' + reason + '。请先导出备份并检查存储空间。', 'error');
    return;
  }

  try {
    syncAutoExpenses(); // 新增/修改工时后，同步自动生成乘务费
  } catch (syncErr) {
    console.error('保存工时后同步乘务费失败:', syncErr);
  }

  punchRecoveryPending = false;
  closeModal('wh-modal');

  if (isPunchRecovery) {
    var cleared = setPunch(null);
    if (cleared === false) {
      showToast('工时已保存，但打卡状态清除失败，请在设置中导出备份后重试', 'error');
    } else {
      showToast('补录成功，当前打卡已结束', 'success');
    }
  } else {
    showToast(editId ? '记录已更新' : '工时记录已添加', 'success');
  }

  renderWorkHours();
  if (typeof renderPunchCard === 'function') renderPunchCard();
  if (currentPage === 'dashboard') renderDashboard();
  if (currentPage === 'crew-expense') renderExpenses();
  if (currentPage === 'overtime') renderOvertime();
}

function editWorkHour(id) { openWorkHourForm(id); }
function deleteWorkHour(id) {
  if (!confirm('确定要删除这条工时记录吗？此操作不可撤销。')) return;
  var target = getWorkHours().find(function(w) { return w.id === id; });
  deleteRecordById('workHours', id, target && target.date);
  removeAutoExpenseForWorkHour(id);
  showToast('记录已删除', 'success');
  renderWorkHours();
  if (currentPage === 'dashboard') renderDashboard();
  if (currentPage === 'crew-expense') renderExpenses();
  if (currentPage === 'overtime') renderOvertime();
}

// ---------- 乘务费用页 ----------
var exFilter = { dateFrom: '', dateTo: '', type: 'all', keyword: '' };
var AUTO_EXPENSE_TYPE = '出乘费';
var AUTO_EXPENSE_SUPPRESSED_KEY = 'railway_auto_expense_suppressed_v1';

function getAutoExpenseSuppressed() {
  var arr = readJSONSetting(AUTO_EXPENSE_SUPPRESSED_KEY, []);
  return Array.isArray(arr) ? arr : [];
}
function setAutoExpenseSuppressed(arr) {
  writeJSONSetting(AUTO_EXPENSE_SUPPRESSED_KEY, arr);
}
function suppressAutoExpense(workHourId) {
  if (!workHourId) return;
  var arr = getAutoExpenseSuppressed();
  if (arr.indexOf(workHourId) < 0) { arr.push(workHourId); setAutoExpenseSuppressed(arr); }
}
function unsuppressAutoExpense(workHourId) {
  if (!workHourId) return;
  var arr = getAutoExpenseSuppressed();
  if (arr.indexOf(workHourId) >= 0) setAutoExpenseSuppressed(arr.filter(function(id) { return id !== workHourId; }));
}

// 根据工时记录构建自动乘务费：取日期、车次、机车、值乘区段、工时、角色，金额取区段标准
function buildAutoExpenseRecord(w, existing) {
  if (!w || !w.id || !w.trainNumber || !w.section) return null;
  var amount;
  if (existing && existing.autoGenerated && existing.section === w.section && existing.amount > 0) {
    amount = existing.amount; // 标准费用调整不追溯已生成的记录
  } else {
    amount = getSectionRate(w.section);
  }
  if (!(amount > 0)) return null;
  return {
    id: existing ? existing.id : genId('ce'),
    createdAt: existing && existing.createdAt ? existing.createdAt : Date.now(),
    updatedAt: Date.now(),
    source: 'workhour',
    autoGenerated: true,
    workHourId: w.id,
    date: w.date,
    trainNumber: w.trainNumber,
    locomotive: w.locomotive || undefined,
    section: w.section,
    duration: w.duration,
    role: w.role,
    type: AUTO_EXPENSE_TYPE,
    amount: amount,
    remark: '自动生成'
  };
}

function autoExpenseChanged(existing, built) {
  var keys = ['date', 'trainNumber', 'locomotive', 'section', 'duration', 'role', 'type', 'amount', 'remark'];
  for (var i = 0; i < keys.length; i++) {
    if ((existing[keys[i]] || '') !== (built[keys[i]] || '')) return true;
  }
  return false;
}

// 全量同步：为每条含车次、区段的工时自动生成/更新一条出乘费；用户删除过的不再生成
function syncAutoExpenses() {
  var workHours = getWorkHours();
  var expenses = getExpenses();
  var suppressed = getAutoExpenseSuppressed();
  var linked = {};
  expenses.forEach(function(e) { if (e && e.workHourId) linked[e.workHourId] = e; });
  var ids = {};
  var created = 0, updated = 0, removed = 0;

  workHours.forEach(function(w) {
    if (!w || !w.id) return;
    ids[w.id] = true;
    if (suppressed.indexOf(w.id) >= 0) return;
    var ex = linked[w.id];
    var built = buildAutoExpenseRecord(w, ex);
    if (ex) {
      if (!ex.autoGenerated) return; // 用户手动改过，保留人工内容
      if (!built) {
        deleteRecordById('crewExpenses', ex.id, ex.date);
        removed++;
      } else if (autoExpenseChanged(ex, built)) {
        saveRecord('crewExpenses', built, ex.date);
        updated++;
      }
      return;
    }
    if (!built) return;
    // 兼容旧版手工费用：同日期、同车次的出乘费已有记录则不重复生成
    var covered = expenses.some(function(o) {
      return o && !o.workHourId && o.date === w.date && o.trainNumber === w.trainNumber && o.type === AUTO_EXPENSE_TYPE;
    });
    if (covered) return;
    saveRecord('crewExpenses', built);
    expenses.push(built);
    linked[w.id] = built;
    created++;
  });

  expenses.forEach(function(e) {
    if (e && e.autoGenerated && e.workHourId && !ids[e.workHourId]) {
      deleteRecordById('crewExpenses', e.id, e.date);
      removed++;
    }
  });
  return { created: created, updated: updated, removed: removed };
}

function removeAutoExpenseForWorkHour(workHourId) {
  if (!workHourId) return;
  getExpenses().forEach(function(e) {
    if (e && e.autoGenerated && e.workHourId === workHourId) {
      deleteRecordById('crewExpenses', e.id, e.date);
    }
  });
  unsuppressAutoExpense(workHourId);
}

function renderExpenses() {
  try { syncAutoExpenses(); } catch (e) { console.error('自动生成乘务费失败:', e); }
  exPage = 1;
  var list = getExpenses().sort(function(a,b) { return b.date.localeCompare(a.date) || b.createdAt - a.createdAt; });

  if (exFilter.dateFrom) list = list.filter(function(e) { return e.date >= exFilter.dateFrom; });
  if (exFilter.dateTo) list = list.filter(function(e) { return e.date <= exFilter.dateTo; });
  if (exFilter.type !== 'all') list = list.filter(function(e) { return e.type === exFilter.type; });
  if (exFilter.keyword) {
    var kw = exFilter.keyword.toLowerCase();
    list = list.filter(function(e) {
      return (e.trainNumber || '').toLowerCase().indexOf(kw) >= 0 ||
             (e.locomotive || '').toLowerCase().indexOf(kw) >= 0 ||
             (e.section || '').toLowerCase().indexOf(kw) >= 0 ||
             (e.remark || '').toLowerCase().indexOf(kw) >= 0;
    });
  }

  filteredExpenses = list;
  var tbody = document.getElementById('ex-table-body');
  if (list.length === 0) {
    tbody.innerHTML = '<tr><td colspan="9" class="empty-state"><div class="icon">💳</div><div class="text">暂无费用记录</div></td></tr>';
    updateLoadMoreBtn('ex', 0, 0);
    return;
  }
  var firstPage = list.slice(0, EX_PAGE_SIZE);
  appendExpenseRows(firstPage);
  updateLoadMoreBtn('ex', list.length, firstPage.length);
}

function updateExpenseTrainOptions() {
  var select = document.querySelector('[name=ex_trainNumber]');
  var trains = [];
  var seen = {};
  getWorkHours().forEach(function(w) {
    if (w.trainNumber && !seen[w.trainNumber]) { seen[w.trainNumber] = true; trains.push(w.trainNumber); }
  });
  trains.sort();
  select.innerHTML = '<option value="">请选择车次</option>';
  trains.forEach(function(t) {
    var opt = document.createElement('option');
    opt.value = t; opt.textContent = t;
    select.appendChild(opt);
  });
}

function openExpenseForm(editId) {
  var form = document.getElementById('ex-form');
  form.reset();
  form.dataset.editId = editId || '';
  document.getElementById('ex-modal-title').textContent = editId ? '编辑费用记录' : '添加费用记录';
  updateExpenseTrainOptions();
  if (editId) {
    var e = getExpenses().find(function(x) { return x.id === editId; });
    if (e) {
      form.ex_date.value = e.date;
      form.ex_trainNumber.value = e.trainNumber;
      form.ex_amount.value = e.amount;
      form.ex_type.value = e.type;
      form.ex_role.value = e.role;
      form.ex_remark.value = e.remark || '';
    }
  } else {
    form.ex_date.value = todayStr();
    var p = getProfile();
    if (p.defaultRole) form.ex_role.value = p.defaultRole;
  }
  openModal('ex-modal');
}

function submitExpense(e) {
  e.preventDefault();
  var form = document.getElementById('ex-form');
  var editId = form.dataset.editId;
  var amount = Number(form.ex_amount.value);
  if (!form.ex_date.value || !form.ex_trainNumber.value || !form.ex_type.value || !form.ex_role.value || isNaN(amount) || amount <= 0) {
    showToast('请填写完整有效信息', 'error');
    return;
  }
  var item = {
    date: form.ex_date.value,
    trainNumber: form.ex_trainNumber.value.trim(),
    amount: amount,
    type: form.ex_type.value,
    role: form.ex_role.value,
    remark: form.ex_remark.value || undefined,
  };
  var oldDate = null;
  if (editId) {
    var prev = getExpenses().find(function(x) { return x.id === editId; });
    if (prev) {
      oldDate = prev.date;
      if (prev.createdAt) item.createdAt = prev.createdAt;
      if (prev.workHourId) item.workHourId = prev.workHourId;
      if (prev.section) item.section = prev.section;
      if (prev.duration) item.duration = prev.duration;
      if (prev.locomotive) item.locomotive = prev.locomotive;
      if (prev.autoGenerated) { item.autoGenerated = false; item.manuallyEdited = true; }
      else if (prev.autoGenerated === false) item.autoGenerated = false;
    }
    item.id = editId;
    item.updatedAt = Date.now();
    showToast('记录已更新', 'success');
  } else {
    item.id = genId('ce');
    item.createdAt = Date.now();
    item.source = 'user';
    showToast('费用记录已添加', 'success');
  }
  saveRecord('crewExpenses', item, oldDate); // 跨年自动从旧键剔除
  closeModal('ex-modal');
  renderExpenses();
  if (currentPage === 'dashboard') renderDashboard();
}

function editExpense(id) { openExpenseForm(id); }
function deleteExpense(id) {
  if (!confirm('确定要删除这条费用记录吗？此操作不可撤销。')) return;
  var target = getExpenses().find(function(e) { return e.id === id; });
  if (target && target.autoGenerated && target.workHourId) suppressAutoExpense(target.workHourId);
  deleteRecordById('crewExpenses', id, target && target.date);
  showToast('记录已删除', 'success');
  renderExpenses();
  if (currentPage === 'dashboard') renderDashboard();
}

// ---------- 超劳统计页 ----------
var overtimeDimension = 'month';

function switchOvertimeDim(dim) {
  overtimeDimension = dim;
  document.querySelectorAll('.ot-dim-tab').forEach(function(t) {
    t.classList.toggle('active', t.getAttribute('data-dim') === dim);
  });
  renderOvertime();
}

function renderOvertime() {
  var range = getDateRange(overtimeDimension);
  var cfg = getConfig();
  var overtimeThresholdMin = 176 * 60; // 超劳起算176小时
  var all = getWorkHours().filter(function(w) { return inRange(w.date, range); });

  var driverAll = all.filter(function(w) { return w.role === 'driver'; });
  var asstAll = all.filter(function(w) { return w.role === 'assistant'; });

  var driverTotal = driverAll.reduce(function(s,w){return s+w.duration},0);
  var asstTotal = asstAll.reduce(function(s,w){return s+w.duration},0);

  // 超劳 = 月总工时超过176小时的部分
  var driverOvertimeMin = Math.max(0, driverTotal - overtimeThresholdMin);
  var asstOvertimeMin = Math.max(0, asstTotal - overtimeThresholdMin);
  var driverOvertimeDays = driverAll.length;
  var asstOvertimeDays = asstAll.length;

  var driverPay = (driverOvertimeMin / 60 * cfg.driverOvertimeRate).toFixed(2);
  var asstPay = (asstOvertimeMin / 60 * cfg.assistantOvertimeRate).toFixed(2);

  document.getElementById('ot-driver-total').textContent = (driverTotal / 60).toFixed(1) + 'h';
  document.getElementById('ot-driver-ot').textContent = (driverOvertimeMin / 60).toFixed(1) + 'h';
  document.getElementById('ot-driver-days').textContent = driverOvertimeDays + ' 天';
  document.getElementById('ot-driver-pay').textContent = '¥' + driverPay;

  document.getElementById('ot-asst-total').textContent = (asstTotal / 60).toFixed(1) + 'h';
  document.getElementById('ot-asst-ot').textContent = (asstOvertimeMin / 60).toFixed(1) + 'h';
  document.getElementById('ot-asst-days').textContent = asstOvertimeDays + ' 天';
  document.getElementById('ot-asst-pay').textContent = '¥' + asstPay;

  // 明细（显示所有记录，超劳按月汇总，单条不单独计算工资）
  var driverOtList = driverAll.sort(function(a,b){return b.date.localeCompare(a.date)});
  var asstOtList = asstAll.sort(function(a,b){return b.date.localeCompare(a.date)});

  var dBody = document.getElementById('ot-driver-list');
  dBody.innerHTML = driverOtList.length ? driverOtList.map(function(w) {
    return '<tr><td>' + escapeHtml(w.date) + '</td><td>' + escapeHtml(w.trainNumber || '-') + '</td>' +
      '<td class="mono">' + formatDuration(w.duration) + '</td>' +
      '<td class="mono" style="color:#64748b">按月汇总</td>' +
      '<td class="mono" style="color:#64748b">-</td></tr>';
  }).join('') : '<tr><td colspan="5" class="empty-state"><div class="text">暂无工时记录</div></td></tr>';

  var aBody = document.getElementById('ot-asst-list');
  aBody.innerHTML = asstOtList.length ? asstOtList.map(function(w) {
    return '<tr><td>' + escapeHtml(w.date) + '</td><td>' + escapeHtml(w.trainNumber || '-') + '</td>' +
      '<td class="mono">' + formatDuration(w.duration) + '</td>' +
      '<td class="mono" style="color:#64748b">按月汇总</td>' +
      '<td class="mono" style="color:#64748b">-</td></tr>';
  }).join('') : '<tr><td colspan="5" class="empty-state"><div class="text">暂无超劳记录</div></td></tr>';
}

// ---------- 设置页 ----------
function renderSettings() {
  var p = getProfile();
  var c = getConfig();
  renderBackupHint();
  var f = document.getElementById('settings-form');
  f.name.value = p.name || '';
  f.employeeId.value = p.employeeId || '';
  f.defaultTrainType.value = p.defaultTrainType || '';
  f.defaultRole.value = p.defaultRole || '';
  if (f.workshopId) f.workshopId.value = p.workshopId || '';
  f.driverRate.value = c.driverOvertimeRate;
  f.assistantRate.value = c.assistantOvertimeRate;
  f.standardHours.value = c.standardHoursPerDay;
  f.monthlyThreshold.value = c.monthlyOvertimeThresholdHours;

  // 渲染超劳概览
  var descEl = document.getElementById('settings-ovt-desc');
  if (descEl) {
    descEl.textContent = '月标准166h · 超劳起算176h/月';
  }
  var all = getWorkHours();
  var payPeriod = getPayPeriodRange();
  var overtimeThresholdMin = 176 * 60;

  ['driver', 'assistant'].forEach(function(role) {
    var list = all.filter(function(wh){ return wh.role === role && inRange(wh.date, payPeriod); });
    var totalMin = list.reduce(function(s, wh) { return s + wh.duration; }, 0);
    var overtime = Math.max(0, totalMin - overtimeThresholdMin);
    var rate = role === 'driver' ? c.driverOvertimeRate : c.assistantOvertimeRate;
    var pay = (overtime / 60) * rate;
    var timeEl = document.getElementById('ovt-' + role + '-time');
    var payEl = document.getElementById('ovt-' + role + '-pay');
    if (timeEl) timeEl.textContent = formatDuration(overtime);
    if (payEl) payEl.textContent = '¥' + pay.toFixed(2);
  });
  var profile = getProfile();
  var userRole = profile.defaultRole || '';
  var driverCard = document.getElementById('ovt-driver-card');
  var assistantCard = document.getElementById('ovt-assistant-card');
  if (userRole === 'driver') { if (assistantCard) assistantCard.style.display = 'none'; if (driverCard) driverCard.style.display = ''; }
  else if (userRole === 'assistant') { if (driverCard) driverCard.style.display = 'none'; if (assistantCard) assistantCard.style.display = ''; }
  else { if (driverCard) driverCard.style.display = ''; if (assistantCard) assistantCard.style.display = ''; }
  updateLocationDisplay();
  renderSectionExpenses();
  renderSectionRatesForm();
}

function renderSectionExpenses() {
  var tbody = document.getElementById('section-expense-body');
  if (!tbody) return;
  var expenses = getExpenses();
  var workHours = getWorkHours();
  // 建立车次->区段的映射（取最新一条）
  var trainToSection = {};
  workHours.forEach(function(w) {
    if (w.trainNumber && w.section) trainToSection[w.trainNumber] = w.section;
  });
  // 按区段汇总
  var map = {};
  expenses.forEach(function(e) {
    var section = e.section || trainToSection[e.trainNumber] || '未关联区段';
    if (!map[section]) map[section] = { count: 0, total: 0 };
    map[section].count++;
    map[section].total += e.amount;
  });
  var sections = Object.keys(map).sort(function(a, b) { return map[b].total - map[a].total; });
  if (sections.length === 0) {
    tbody.innerHTML = '<tr><td colspan="3" class="empty-state"><div class="text">暂无费用记录</div></td></tr>';
    return;
  }
  tbody.innerHTML = sections.map(function(s) {
    return '<tr><td>' + escapeHtml(s) + '</td><td>' + map[s].count + ' 条</td>' +
      '<td class="mono" style="text-align:right">¥' + Number(map[s].total || 0).toFixed(2) + '</td></tr>';
  }).join('');
}

// ---------- 区段费用标准 ----------
var DEFAULT_SECTION_RATES = {
  '西宁-柯柯': 60, '柯柯-格尔木': 80, '格尔木-柯柯': 80, '柯柯-西宁': 60,
  '西宁-格尔木': 120, '格尔木-西宁': 120,
  '格尔木-察尔汗-格尔木': 40, '格尔木-达布逊-格尔木': 45,
  '格尔木-锡铁山-格尔木': 55, '格尔木-饮马峡-格尔木': 65,
  '柯柯-德令哈-柯柯': 50, '柯柯-察汗诺-柯柯': 45,
  '柯柯-饮马峡-柯柯': 70, '柯柯-锡铁山-柯柯': 60
};
function getSectionRates() {
  var rates = readJSONSetting('sectionRates', {});
  return rates && typeof rates === 'object' && !Array.isArray(rates) ? rates : {};
}
function setSectionRates(rates) { writeJSONSetting('sectionRates', rates); }
function getSectionRate(section) {
  var rates = getSectionRates();
  return rates[section] != null ? rates[section] : (DEFAULT_SECTION_RATES[section] || 0);
}
function renderSectionRatesForm() {
  var container = document.getElementById('section-rates-list');
  if (!container) return;
  var rates = getSectionRates();
  container.innerHTML = '';
  getAllSectionNames().forEach(function(s) {
    var val = rates[s] != null ? rates[s] : (DEFAULT_SECTION_RATES[s] || 0);
    var row = document.createElement('div');
    row.style.cssText = 'display:flex;align-items:center;gap:10px;padding:6px 0;border-bottom:1px solid #f1f5f9';

    var name = document.createElement('span');
    name.style.cssText = 'font-size:13px;color:#334155;flex:1;min-width:0;word-break:break-all';
    name.textContent = s;

    var input = document.createElement('input');
    input.type = 'number';
    input.min = '0';
    input.step = '0.01';
    input.dataset.section = s;
    input.value = String(val);
    input.style.cssText = 'width:80px;padding:6px 8px;border:1px solid #cbd5e1;border-radius:4px;font-size:13px;text-align:right';

    var unit = document.createElement('span');
    unit.style.cssText = 'font-size:13px;color:#64748b;width:20px';
    unit.textContent = '元';

    var del = document.createElement('button');
    del.type = 'button';
    del.textContent = '删';
    del.style.cssText = 'border:none;background:#fef2f2;color:#dc2626;padding:4px 8px;border-radius:4px;font-size:12px;cursor:pointer';
    del.addEventListener('click', function() { removeSection(s); });

    row.appendChild(name);
    row.appendChild(input);
    row.appendChild(unit);
    row.appendChild(del);
    container.appendChild(row);
  });
}
function saveSectionRates() {
  var rates = {};
  document.querySelectorAll('#section-rates-list input[data-section]').forEach(function(inp) {
    rates[inp.dataset.section] = Number(inp.value) || 0;
  });
  setSectionRates(rates);
  showToast('区段费用标准已保存', 'success');
}
function showAddSection() {
  document.getElementById('new-section-name').value = '';
  document.getElementById('new-section-cat').value = 'short';
  openModal('add-section-modal');
}
function confirmAddSection() {
  var name = document.getElementById('new-section-name').value.trim();
  var cat = document.getElementById('new-section-cat').value;
  if (!name) { showToast('请输入区段名称', 'error'); return; }
  if (addSection(name, cat)) {
    var rates = getSectionRates();
    if (rates[name] == null) rates[name] = 0;
    setSectionRates(rates);
    renderSectionRatesForm();
    closeModal('add-section-modal');
    showToast('区段已添加：' + name, 'success');
  } else {
    showToast('该区段已存在', 'error');
  }
}
function removeSection(name) {
  if (!confirm('确定删除区段「' + name + '」？')) return;
  deleteSection(name);
  renderSectionRatesForm();
  showToast('区段已删除', 'success');
}

function saveSettings(e) {
  e.preventDefault();
  var f = document.getElementById('settings-form');
  var workshopId = f.workshopId ? (f.workshopId.value || '') : '';
  var workshopOption = getWorkshopOption(workshopId);
  var p = Object.assign({}, getProfile(), {
    name: f.name.value.trim(),
    employeeId: f.employeeId.value.trim(),
    defaultTrainType: f.defaultTrainType.value || '',
    defaultRole: f.defaultRole.value || '',
    workshopId: workshopId,
    workshopName: workshopOption ? workshopOption.name : ''
  });
  var c = {
    standardHoursPerDay: Number(f.standardHours.value) || 10,
    monthlyOvertimeThresholdHours: Number(f.monthlyThreshold.value) || 176,
    driverOvertimeRate: Number(f.driverRate.value) || 50,
    assistantOvertimeRate: Number(f.assistantRate.value) || 40,
  };
  var sectionPresetChanged = workshopId === 'mhai-dunhuang' ? mergeSectionPreset(workshopId) : false;
  setProfile(p);
  setConfig(c);
  if (sectionPresetChanged) renderSectionRatesForm();
  if (typeof updateSectionOptions === 'function' && document.querySelector('[name=wh_section]')) updateSectionOptions();
  showToast(sectionPresetChanged ? '保存成功，已补齐马海/敦煌线交路' : '保存成功', 'success');
  if (currentPage === 'overtime') renderOvertime();
  if (currentPage === 'dashboard') renderDashboard();
}

// 数据导出（优先写入手机「下载」目录，浏览器降级为下载）
var LAST_BACKUP_KEY = 'railway_last_backup_at';

function backupFileName() {
  var now = new Date();
  var y = now.getFullYear();
  var m = String(now.getMonth() + 1).padStart(2, '0');
  var d = String(now.getDate()).padStart(2, '0');
  return '铁路工时管家_备份_' + y + m + d + '.json';
}

function exportAllData() {
  var payload = buildBackup();
  var json = JSON.stringify(payload, null, 2);
  var savedToDisk = false;

  // Cordova：走 MainActivity 的 JS 桥写入系统「下载」目录（免权限）
  try {
    if (window.AndroidBridge && typeof window.AndroidBridge.saveBackup === 'function') {
      var r = window.AndroidBridge.saveBackup(json, backupFileName());
      savedToDisk = !!(r && r.indexOf('OK') === 0);
      if (!savedToDisk && r) showToast('备份写入失败：' + r, 'error');
    }
  } catch (e) {
    savedToDisk = false;
  }

  if (!savedToDisk) {
    try {
      var blob = new Blob([json], { type: 'application/json' });
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url;
      a.download = backupFileName();
      a.click();
      URL.revokeObjectURL(url);
      savedToDisk = true;
    } catch (e) {
      showToast('当前环境不支持导出，请复制备份 JSON 手动保存', 'error');
    }
  }

  if (savedToDisk) {
    writeJSONSetting(LAST_BACKUP_KEY, Date.now());
    renderBackupHint();
    showToast('备份已导出：' + backupFileName(), 'success');
  }
}

function renderBackupHint() {
  var el = document.getElementById('backup-hint');
  if (!el) return;
  var at = Number(readJSONSetting(LAST_BACKUP_KEY, 0)) || 0;
  var wh = getWorkHours().length, ex = getExpenses().length;
  var countText = '当前 ' + wh + ' 条工时、' + ex + ' 条费用';
  if (!at) {
    el.textContent = countText + ' · 还没有备份过，建议每周导出一次';
    el.style.color = '#dc2626';
    return;
  }
  var days = Math.floor((Date.now() - at) / 86400000);
  el.textContent = countText + ' · 上次备份：' + (days <= 0 ? '今天' : days + ' 天前');
  el.style.color = days >= 14 ? '#dc2626' : (days >= 7 ? '#d97706' : '#64748b');
}

// 数据导入（兼容 v1 的 {data:{...}} 与 v2 的扁平结构）
var importFileInput = null;
function normalizeImport(parsed) {
  if (!parsed) throw new Error('文件内容为空');
  if (parsed.data && (Array.isArray(parsed.data.workHours) || Array.isArray(parsed.data.crewExpenses))) {
    return {
      workHours: parsed.data.workHours || [],
      crewExpenses: parsed.data.crewExpenses || [],
      userProfile: parsed.data.userProfile,
      overtimeConfig: parsed.data.overtimeConfig
    };
  }
  if (Array.isArray(parsed.workHours) || Array.isArray(parsed.crewExpenses)) {
    return {
      workHours: parsed.workHours || [],
      crewExpenses: parsed.crewExpenses || [],
      userProfile: parsed.userProfile,
      overtimeConfig: parsed.overtimeConfig
    };
  }
  throw new Error('不是本应用的备份文件');
}

function importDataClick() {
  if (!importFileInput) {
    importFileInput = document.createElement('input');
    importFileInput.type = 'file';
    importFileInput.accept = '.json,application/json';
    importFileInput.onchange = function(e) {
      var file = e.target.files[0];
      if (!file) return;
      var reader = new FileReader();
      reader.onload = function() {
        try {
          var d = normalizeImport(JSON.parse(reader.result));
          if (!Array.isArray(d.workHours) || !Array.isArray(d.crewExpenses)) {
            throw new Error('工时或费用数据格式无效');
          }
          var msg = '即将导入 ' + d.workHours.length + ' 条工时记录、' + d.crewExpenses.length + ' 条费用记录。\n导入将覆盖当前所有数据，确定继续吗？';
          if (!confirm(msg)) return;
          setWorkHours(d.workHours);
          setExpenses(d.crewExpenses);
          if (d.userProfile) setProfile(d.userProfile);
          if (d.overtimeConfig) setConfig(d.overtimeConfig);
          showToast('数据导入成功', 'success');
          renderBackupHint();
          handleRoute();
        } catch(err) {
          showToast('导入失败：' + (err.message || '文件格式不正确'), 'error');
        }
      };
      reader.readAsText(file);
      e.target.value = '';
    };
  }
  importFileInput.click();
}

// ---------- 初始化 ----------
// 全局点击事件委托：兼容 Cordova WebView 内联 onclick 不生效的问题
document.addEventListener('click', function(e) {
  var el = e.target.closest('[onclick]');
  if (el && el.getAttribute('onclick')) {
    e.preventDefault();
    var code = el.getAttribute('onclick');
    try { (function(){ eval(code); }).call(el); } catch(err) { console.error('点击事件执行失败:', err, code); }
  }
});

document.addEventListener('DOMContentLoaded', function() {
  initData();
  enhanceDateTimeInputs();
  initStationPick();
  renderPunchCard();
  setInterval(renderPunchCard, 60000);
updateWhMonthLabel();
updateExMonthLabel();

  checkFirstSetup();
  handleRoute();
  window.addEventListener('resize', function() {
    if (currentPage === 'dashboard') renderTrendChart();
  });
});

// ---------- 安卓返回键处理（Cordova 事件；原生 OnBackPressed 还会直接调用 __handleAndroidBack） ----------
var cordovaBackBound = false;
function bindCordovaBackButton() {
  if (cordovaBackBound) return;
  cordovaBackBound = true;
  document.addEventListener('backbutton', function(e) {
    e.preventDefault();
    if (handleAppBack()) return;
    if (navigator.app && navigator.app.exitApp) navigator.app.exitApp();
  }, false);
}
document.addEventListener('deviceready', bindCordovaBackButton, false);
if (window.cordova) bindCordovaBackButton();

// ---------- 首次设置引导 ----------
function checkFirstSetup() {
  // 先确保引导弹窗关闭
  var setupModal = document.getElementById('setup-modal');
  if (setupModal) setupModal.classList.remove('active');
  // 已完成首次设置则跳过
  if (readJSONSetting('setupCompleted', false) === true) return;
  // 兼容旧版本：从错误的 'profile' key 迁移数据
  var oldProfile = readJSONSetting('profile', null);
  if (oldProfile && oldProfile.name) {
    setProfile(oldProfile);
    removeSetting('profile');
  }
  // 已填写个人信息则标记完成并跳过（覆盖更新场景）
  try {
    var p = getProfile();
    if (p && p.name && p.employeeId && p.defaultRole) {
      writeJSONSetting('setupCompleted', true);
      return;
    }
  } catch(e) {
    console.error('检查个人信息完成状态失败:', e);
  }
  // 已有任何工时记录或费用记录，也认为不是首次安装（覆盖更新场景）
  try {
    var wh = getWorkHours();
    var ex = getExpenses();
    if ((wh && wh.length > 0) || (ex && ex.length > 0)) {
      writeJSONSetting('setupCompleted', true);
      return;
    }
  } catch(e) {
    console.error('检查历史记录完成状态失败:', e);
  }
  // 显示引导弹窗
  var modal = document.getElementById('setup-modal');
  if (modal) modal.classList.add('active');
}
function onSetupWorkshopChange() {
  var select = document.getElementById('setup-workshop');
  var box = document.getElementById('setup-mhai-box');
  if (!select || !box) return;
  box.style.display = select.value === 'mhai-dunhuang' ? '' : 'none';
}

function completeSetup() {
  var name = document.getElementById('setup-name').value.trim();
  var employeeId = document.getElementById('setup-employeeId').value.trim();
  var trainType = document.getElementById('setup-trainType').value;
  var role = document.getElementById('setup-role').value;
  var workshopId = document.getElementById('setup-workshop').value;
  if (!name) { showToast('请输入姓名', 'error'); return; }
  if (!employeeId) { showToast('请输入工号', 'error'); return; }
  if (!role) { showToast('请选择担当职务', 'error'); return; }
  if (!workshopId) { showToast('请选择车间/线路', 'error'); return; }
  var workshop = getWorkshopOption(workshopId);
  // 保存个人设置；马海/敦煌线首装直接初始化为指定的 6 个交路。
  var profile = Object.assign({}, getProfile(), {
    name: name,
    employeeId: employeeId,
    defaultRole: role,
    defaultTrainType: trainType,
    workshopId: workshopId,
    workshopName: workshop ? workshop.name : ''
  });
  setProfile(profile);
  var presetSections = getSectionPresetByWorkshop(workshopId);
  if (presetSections.length) {
    saveSections(presetSections.map(function(sectionName) {
      return { name: sectionName, cat: 'route' };
    }));
  }
  writeJSONSetting('setupCompleted', true);
  // 关闭弹窗
  document.getElementById('setup-modal').classList.remove('active');
  showToast('设置完成，欢迎使用！', 'success');
  // 刷新页面数据
  if (typeof renderHome === 'function') renderHome();
  if (typeof loadSettings === 'function') loadSettings();
}
// 页面加载完成后检查
// checkFirstSetup 在 DOMContentLoaded 的 initData 之后调用（见上方初始化函数）

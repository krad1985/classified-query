/**
 * 分類查詢 - 管理後台邏輯
 * 負責：登入驗證（總管理員/單位管理員）、活動 CRUD、分類欄位、顯示欄位、
 *       分類密碼生成、密碼變更、單位管理
 */

// 狀態
let adminPassword = '';
let adminRole = 'admin';     // 'admin' | 'unit'
let adminUnit = null;        // 單位管理員的單位 { id, name }
let adminUnits = [];         // 總管理員可見的單位清單
let activities = [];
let availableFields = [];   // 從試算表讀取的欄位
let categoryValues = [];    // 分類欄位的所有唯一值
let editingActivityId = null;
let pendingProtected = {};  // 目前編輯中活動的分類密碼 { 分類: 密碼 }
let pendingCategoryGroups = []; // 目前編輯中活動的分類組合 [{ name, members[] }]
let selectedFields = [];    // 全部欄位的排列順序（含未勾選）
let activeFields = new Set(); // 勾選要顯示的欄位集合
let defaultSortField = '';  // 預設排序欄位（需為勾選的顯示欄位之一）
let defaultSortDir = 'asc'; // 預設排序方向：asc / desc

// CSS.escape fallback（用於 selector 建構）
const cssEsc = typeof CSS !== 'undefined' && CSS.escape ? s => CSS.escape(s) : s => String(s).replace(/[^a-zA-Z0-9_-]/g, c => '\\' + c);

// 回傳「勾選且排序後」的顯示欄位清單（供儲存用）
function buildSelectedFields() {
  return selectedFields.filter(f => activeFields.has(f));
}

// DOM
const loginSection = document.getElementById('loginSection');
const adminPanel = document.getElementById('adminPanel');
const loginRoleSelect = document.getElementById('loginRole');
const loginUnitGroup = document.getElementById('loginUnitGroup');
const loginUnitSelect = document.getElementById('loginUnit');
const adminPwdInput = document.getElementById('adminPwd');
const btnLogin = document.getElementById('btnLogin');
const loginHint = document.getElementById('loginHint');

const activityListEl = document.getElementById('activityList');
const btnAddActivity = document.getElementById('btnAddActivity');
const panelTitleEl = document.getElementById('panelTitle');
const loginRoleHintEl = document.getElementById('loginRoleHint');
const modal = document.getElementById('activityModal');
const modalTitle = document.getElementById('modalTitle');
const editActivityIdInput = document.getElementById('editActivityId');
const actNameInput = document.getElementById('actName');
const actUnitGroup = document.getElementById('actUnitGroup');
const actUnitSelect = document.getElementById('actUnit');
const actAccessKeyInput = document.getElementById('actAccessKey');
const actSheetUrlInput = document.getElementById('actSheetUrl');
const actSheetNameInput = document.getElementById('actSheetName');
const actCategoryField = document.getElementById('actCategoryField');
const fieldSortListEl = document.getElementById('fieldSortList');
const fieldSortHintEl = document.getElementById('fieldSortHint');
const actDefaultSortField = document.getElementById('actDefaultSortField');
const actDefaultSortDir = document.getElementById('actDefaultSortDir');
const categoryPwdListEl = document.getElementById('categoryPwdList');
const catPwdHintEl = document.getElementById('catPwdHint');
const catGroupListEl = document.getElementById('catGroupList');
const catGroupNameInput = document.getElementById('catGroupName');
const catGroupMembersEl = document.getElementById('catGroupMembers');
const btnAddCatGroup = document.getElementById('btnAddCatGroup');
const catGroupHintEl = document.getElementById('catGroupHint');
const btnTestConnection = document.getElementById('btnTestConnection');
const connectionHint = document.getElementById('connectionHint');
const btnSaveActivity = document.getElementById('btnSaveActivity');
const modalCloseBtn = modal.querySelector('.modal-close');

const oldPwdInput = document.getElementById('oldPwd');
const newPwdInput = document.getElementById('newPwd');
const btnChangePwd = document.getElementById('btnChangePwd');
const pwdHint = document.getElementById('pwdHint');

const unitAdminCard = document.getElementById('unitAdminCard');
const newUnitName = document.getElementById('newUnitName');
const newUnitPwd = document.getElementById('newUnitPwd');
const btnCreateUnit = document.getElementById('btnCreateUnit');
const unitListEl = document.getElementById('unitList');
const unitHintEl = document.getElementById('unitHint');
const changePwdCard = document.getElementById('changePwdCard');

// 初始化
function init() {
  btnLogin.addEventListener('click', handleLogin);
  adminPwdInput.addEventListener('keydown', e => e.key === 'Enter' && handleLogin());
  loginRoleSelect.addEventListener('change', handleLoginRoleChange);

  btnAddActivity.addEventListener('click', () => openModal());
  modalCloseBtn.addEventListener('click', () => closeModal());
  modal.addEventListener('click', e => e.target === modal && closeModal());
  btnTestConnection.addEventListener('click', handleTestConnection);
  actCategoryField.addEventListener('change', handleCategoryFieldChange);
  btnSaveActivity.addEventListener('click', handleSaveActivity);
  document.getElementById('btnDeleteActivity')?.addEventListener('click', () => { if (editingActivityId) handleDelete(editingActivityId); });
  btnAddCatGroup.addEventListener('click', addCategoryGroup);

  btnChangePwd.addEventListener('click', handleChangePassword);
  btnCreateUnit.addEventListener('click', handleCreateUnit);
  document.getElementById('btnSelectAllFields').addEventListener('click', selectAllFields);
  document.getElementById('btnClearFields').addEventListener('click', clearFields);
}

// 一鍵全選顯示欄位
function selectAllFields() {
  activeFields = new Set(selectedFields);
  renderFieldSortList();
}

// 一鍵清除顯示欄位
function clearFields() {
  activeFields = new Set();
  renderFieldSortList();
}

// 登入角色切換
function handleLoginRoleChange() {
  const isUnit = loginRoleSelect.value === 'unit';
  loginUnitGroup.style.display = isUnit ? 'block' : 'none';
  adminPwdInput.placeholder = isUnit ? '單位管理密碼' : '總管理員密碼';
  if (isUnit) loadUnitsForLogin();
}

// 載入單位清單供登入下拉選單（公開端點，不需密碼）
async function loadUnitsForLogin() {
  try {
    const res = await api('listUnitsPublic');
    if (!res.ok || !res.units) throw new Error(res.error || '載入單位失敗');
    loginUnitSelect.innerHTML = res.units.length
      ? res.units.map(u => `<option value="${escapeHtml(u.id)}">${escapeHtml(u.name)}</option>`).join('')
      : '<option value="">（尚無單位，請先請總管理員建立）</option>';
  } catch (err) {
    loginUnitSelect.innerHTML = '<option value="">（載入失敗，請稍後再試）</option>';
  }
}

// 登入
async function handleLogin() {
  const pwd = adminPwdInput.value.trim();
  if (!pwd) { showHint(loginHint, '請輸入密碼', true); return; }

  const role = loginRoleSelect.value;
  const unitId = role === 'unit' ? loginUnitSelect.value : '';
  if (role === 'unit' && !unitId) { showHint(loginHint, '請選擇單位', true); return; }

  btnLogin.disabled = true; btnLogin.textContent = '驗證中…';
  try {
    let res;
    if (role === 'unit') {
      res = await api('unit_login', { unit: unitId, pwd });
    } else {
      res = await api('admin_login', { pwd });
    }
    if (!res.ok) throw new Error(res.error || '密碼錯誤');
    adminPassword = pwd;
    adminRole = role;
    adminUnit = role === 'unit' ? res.unit : null;
    adminUnits = role === 'unit' && res.unit ? [res.unit] : [];
    showHint(loginHint, res.firstTime ? '首次登入，密碼已設定' : '登入成功', false);
    loginSection.style.display = 'none';
    adminPanel.style.display = 'block';
    applyRoleUI();
    await loadActivities();
  } catch (err) {
    showHint(loginHint, err.message, true);
  } finally {
    btnLogin.disabled = false; btnLogin.textContent = '登入';
  }
}

// 依登入角色調整 UI
function applyRoleUI() {
  const isAdmin = adminRole === 'admin';
  panelTitleEl.textContent = isAdmin ? '活動管理' : `活動管理（${adminUnit ? adminUnit.name : ''}）`;
  loginRoleHintEl.textContent = isAdmin
    ? '總管理員：可管理所有活動與單位'
    : `單位管理員：僅能管理「${adminUnit ? adminUnit.name : ''}」的活動`;
  unitAdminCard.style.display = isAdmin ? 'block' : 'none';
  actUnitGroup.style.display = isAdmin ? 'block' : 'none';
  // 單位管理員無法自行變更密碼（由總管理員重設），隱藏變更卡片
  changePwdCard.style.display = isAdmin ? 'block' : 'none';
  if (!isAdmin) {
    actUnitSelect.innerHTML = `<option value="${escapeHtml(adminUnit.id)}">${escapeHtml(adminUnit.name)}</option>`;
  } else if (adminUnits.length > 0) {
    actUnitSelect.innerHTML = '<option value="">（公開，所有訪客可見）</option>' +
      adminUnits.map(u => `<option value="${escapeHtml(u.id)}">${escapeHtml(u.name)}</option>`).join('');
  }
}

// 載入活動列表
async function loadActivities() {
  try {
    const params = { pwd: adminPassword };
    if (adminRole === 'unit') {
      params.unit = adminUnit.id;
      params.unitPwd = adminPassword;
    }
    const res = await api('getConfig', params);
    if (!res.ok) throw new Error(res.error || '載入失敗');
    activities = res.config?.activities || [];
    if (res.config?.units) adminUnits = res.config.units;
    renderActivityList();
    if (adminRole === 'admin') renderUnitList();
  } catch (err) {
    console.error('載入活動失敗:', err);
    activityListEl.innerHTML = `<li class="hint error">載入失敗：${err.message}</li>`;
  }
}

// 建立單位
async function handleCreateUnit() {
  const name = newUnitName.value.trim();
  const unitPwd = newUnitPwd.value.trim();
  if (!name) { showHint(unitHintEl, '請輸入單位名稱', true); return; }
  if (unitPwd.length < 6) { showHint(unitHintEl, '單位管理密碼至少 6 碼', true); return; }
  btnCreateUnit.disabled = true; btnCreateUnit.textContent = '建立中…';
  try {
    const res = await api('createUnit', { pwd: adminPassword, name, unitAdminPwd: unitPwd });
    if (!res.ok) throw new Error(res.error);
    newUnitName.value = ''; newUnitPwd.value = '';
    showHint(unitHintEl, `單位「${res.name}」已建立，單位 Token：${res.token}`, false);
    await loadActivities();
  } catch (err) {
    showHint(unitHintEl, err.message, true);
  } finally {
    btnCreateUnit.disabled = false; btnCreateUnit.textContent = '建立單位';
  }
}

// 渲染單位清單
function renderUnitList() {
  if (!adminUnits || adminUnits.length === 0) {
    unitListEl.innerHTML = '<li class="hint">尚無單位。</li>';
    return;
  }
  unitListEl.innerHTML = adminUnits.map(u => `
    <li class="activity-item">
      <div class="activity-item-info">
        <span class="activity-item-name">${escapeHtml(u.name)}</span>
        <span class="activity-item-meta">
          單位 ID：<code style="word-break:break-all;">${escapeHtml(u.id)}</code>
          · 活動數: ${u.activityCount ?? 0}
          ${u.token ? ` · Token: <code style="word-break:break-all;">${escapeHtml(u.token)}</code>` : ''}
        </span>
      </div>
      <div class="activity-item-actions">
        <button class="btn btn-secondary btn-sm" data-unit-pwd="${escapeHtml(u.id)}">重設密碼</button>
        <button class="btn btn-danger btn-sm" data-unit-del="${escapeHtml(u.id)}">刪除</button>
      </div>
    </li>
  `).join('');

  unitListEl.querySelectorAll('[data-unit-pwd]').forEach(btn =>
    btn.addEventListener('click', () => resetUnitPassword(btn.dataset.unitPwd))
  );
  unitListEl.querySelectorAll('[data-unit-del]').forEach(btn =>
    btn.addEventListener('click', () => deleteUnit(btn.dataset.unitDel))
  );
}

// 重設單位密碼
async function resetUnitPassword(unitId) {
  const newPwd = prompt('請輸入新的單位管理密碼（至少 6 碼）：');
  if (!newPwd) return;
  if (newPwd.length < 6) { alert('密碼至少 6 碼'); return; }
  try {
    const res = await api('setUnitPassword', { pwd: adminPassword, id: unitId, newPwd });
    if (!res.ok) throw new Error(res.error);
    alert('單位密碼已更新');
  } catch (err) {
    alert('重設失敗：' + err.message);
  }
}

// 刪除單位
async function deleteUnit(unitId) {
  if (!confirm('確定要刪除這個單位嗎？僅能刪除無活動的單位。')) return;
  try {
    const res = await api('deleteUnit', { pwd: adminPassword, id: unitId });
    if (!res.ok) throw new Error(res.error);
    await loadActivities();
  } catch (err) {
    alert('刪除失敗：' + err.message);
  }
}

// 渲染活動列表
function renderActivityList() {
  if (activities.length === 0) {
    activityListEl.innerHTML = '<li class="hint">尚無活動，點擊「＋ 新增活動」開始</li>';
    return;
  }
  activityListEl.innerHTML = activities.map(act => {
    const lockedCount = Object.keys(act.protectedCategories || {}).length;
    const unitName = (adminUnits.find(u => u.id === act.unit)?.name) || (adminRole === 'unit' && act.unit === adminUnit.id ? adminUnit.name : '');
    const unitTag = act.unit
      ? `<span class="tag">${escapeHtml(unitName || act.unit)}</span>`
      : '<span class="tag tag-ghost">公開</span>';
    const keyTag = act.accessKey
      ? '<span class="tag">金鑰保護</span>'
      : '';
    const hiddenTag = act.hidden ? '<span class="tag tag-hidden">已隱藏</span>' : '';
    return `
    <li class="activity-item${act.hidden ? ' is-hidden' : ''}">
      <div class="activity-item-info">
        <span class="activity-item-name">${escapeHtml(act.name)} ${unitTag} ${keyTag} ${hiddenTag}</span>
        <span class="activity-item-meta">
          分類欄位: ${escapeHtml(act.categoryField || '（無）')} · 顯示欄位 ${(act.displayFields || []).length} 個 · 鎖定分類 ${lockedCount} 個
        </span>
      </div>
      <div class="activity-item-actions">
        <button class="btn btn-secondary btn-sm" data-view="${act.id}">檢視</button>
        <button class="btn btn-secondary btn-sm" data-copylink="${act.id}">複製連結</button>
        <button class="btn btn-secondary btn-sm" data-edit="${act.id}">編輯</button>
        <button class="btn btn-secondary btn-sm" data-toggle-hidden="${act.id}">${act.hidden ? '顯示' : '隱藏'}</button>
      </div>
    </li>
  `;
  }).join('');

  activityListEl.querySelectorAll('[data-edit]').forEach(btn =>
    btn.addEventListener('click', () => openModal(btn.dataset.edit))
  );
  activityListEl.querySelectorAll('[data-copylink]').forEach(btn =>
    btn.addEventListener('click', () => copyActivityLink(btn.dataset.copylink))
  );
  activityListEl.querySelectorAll('[data-view]').forEach(btn =>
    btn.addEventListener('click', () => viewActivity(btn.dataset.view))
  );
  activityListEl.querySelectorAll('[data-toggle-hidden]').forEach(btn =>
    btn.addEventListener('click', () => handleToggleHidden(btn.dataset.toggleHidden))
  );
}

// 在新分頁開啟活動檢視頁
function viewActivity(actId) {
  const act = activities.find(a => a.id === actId);
  if (!act) return;
  window.open(buildActivityLink(act), '_blank');
}

// 分享連結：秘密參數（key / unitToken）放 fragment（# 之後），不送到伺服器、不進 log。
// 帶 act 的連結本身就是通行證（後端免 unitToken 只回該活動），
// unitToken 仍帶上，讓開啟後能看到該單位的活動列表。
function shareUrl(path, query, secrets) {
  const q = new URLSearchParams();
  Object.entries(query || {}).forEach(([k, v]) => { if (v) q.set(k, v); });
  const h = new URLSearchParams();
  Object.entries(secrets || {}).forEach(([k, v]) => { if (v) h.set(k, v); });
  return path + '?' + q.toString() + (h.toString() ? '#' + h.toString() : '');
}

// 產生檢視頁活動連結（單位活動帶 unit + unitToken，有存取金鑰一併帶上）
function buildActivityLink(act, cat) {
  const base = location.origin + location.pathname.replace(/admin\.html$/, 'index.html');
  const unit = act.unit ? adminUnits.find(u => u.id === act.unit) : null;
  return shareUrl(base,
    { act: act.id, cat: cat || '', unit: act.unit || '' },
    { unitToken: unit?.token || '', key: act.accessKey || '' });
}

// 複製活動連結到剪貼簿
async function copyActivityLink(actId) {
  const act = activities.find(a => a.id === actId);
  if (!act) return;
  const link = buildActivityLink(act);
  try {
    await navigator.clipboard.writeText(link);
    const btn = activityListEl.querySelector(`[data-copylink="${cssEsc(actId)}"]`);
    if (btn) {
      const orig = btn.textContent;
      btn.textContent = '已複製 ✓';
      setTimeout(() => { btn.textContent = orig; }, 1500);
    }
  } catch (err) {
    // clipboard API 不可用時退回 prompt（舊瀏覽器）
    window.prompt('請複製此活動連結', link);
  }
}

// Modal 開啟/關閉
function openModal(actId = null) {
  editingActivityId = actId;
  modalTitle.textContent = actId ? '編輯活動' : '新增活動';
  const delBtn = document.getElementById('btnDeleteActivity');
  if (delBtn) delBtn.style.display = actId ? 'inline-flex' : 'none';
  resetModalForm();
  if (actId) {
    const act = activities.find(a => a.id === actId);
    if (act) {
      editActivityIdInput.value = act.id;
      actNameInput.value = act.name;
      if (adminRole === 'admin') {
        if (act.unit) actUnitSelect.value = act.unit;
        else actUnitSelect.value = '';
      }
      actAccessKeyInput.value = act.accessKey || '';
      actSheetUrlInput.value = act.sheetUrl || '';
      actSheetNameInput.value = act.sheetName || '';
      pendingProtected = { ...(act.protectedCategories || {}) };
      pendingCategoryGroups = (act.categoryGroups || []).map(g => ({ name: g.name, members: [...(g.members || [])] }));
      defaultSortField = act.defaultSortField || '';
      defaultSortDir = act.defaultSortDir || 'asc';
      // 顯示欄位：依活動既有的 displayFields 順序建立排序清單與勾選集合
      const existing = act.displayFields || [];
      selectedFields = existing.length ? [...existing] : [];
      activeFields = new Set(existing);
      handleTestConnection(true).then(() => {
        actCategoryField.value = act.categoryField || '';
        // 若活動無顯示欄位，預設全選；否則保留既有選取
        if (existing.length === 0) {
          selectedFields = [...availableFields];
          activeFields = new Set(availableFields);
        }
        renderFieldSortList();
        updateCategoryValues();
        renderCategoryPwdList();
      });
    }
  }
  modal.showModal();
}

function closeModal() {
  modal.close();
  resetModalForm();
  editingActivityId = null;
  pendingProtected = {};
}

function resetModalForm() {
  editActivityIdInput.value = '';
  actNameInput.value = '';
  if (adminRole === 'admin') actUnitSelect.value = '';
  actAccessKeyInput.value = '';
  actSheetUrlInput.value = '';
  actSheetNameInput.value = '';
  actCategoryField.innerHTML = '<option value="">（請先測試連線取得欄位）</option>';
  fieldSortListEl.innerHTML = '';
  fieldSortHintEl.textContent = '';
  categoryPwdListEl.innerHTML = '';
  catPwdHintEl.textContent = '';
  availableFields = [];
  categoryValues = [];
  pendingProtected = {};
  pendingCategoryGroups = [];
  selectedFields = [];
  activeFields = new Set();
  defaultSortField = '';
  defaultSortDir = 'asc';
  connectionHint.textContent = '';
  connectionHint.className = 'hint';
}

// 測試連線並取得欄位
async function handleTestConnection(silent = false) {
  const url = actSheetUrlInput.value.trim();
  if (!url) { showHint(connectionHint, '請先輸入試算表網址', true); return; }
  if (!silent) { btnTestConnection.disabled = true; btnTestConnection.textContent = '測試中…'; }
  try {
    const res = await api('testConnection', { url, sheetName: actSheetNameInput.value.trim(), ...authParams() });
    if (!res.ok) throw new Error(res.error);
    availableFields = res.fields || [];
    renderFieldOptions();
    if (!silent) showHint(connectionHint, `連線成功！取得 ${availableFields.length} 個欄位（工作表：${res.sheetName}）`, false);
  } catch (err) {
    if (!silent) showHint(connectionHint, err.message, true);
    availableFields = [];
    renderFieldOptions();
  } finally {
    if (!silent) { btnTestConnection.disabled = false; btnTestConnection.textContent = '測試連線並取得欄位'; }
  }
}

function renderFieldOptions() {
  // 分類欄位下拉
  actCategoryField.innerHTML = availableFields.length
    ? `<option value="">（請選擇分類欄位）</option>` + availableFields.map(f => `<option value="${escapeHtml(f)}">${escapeHtml(f)}</option>`).join('')
    : '<option value="">（請先測試連線取得欄位）</option>';

  // 顯示欄位排序清單
  renderFieldSortList();
}

// 渲染顯示欄位排序清單（勾選 + 上移/下移）
function renderFieldSortList() {
  if (availableFields.length === 0) {
    fieldSortListEl.innerHTML = '<li class="hint">請先測試連線以取得欄位清單</li>';
    return;
  }

  // 確保 selectedFields 包含所有可用欄位（保留既有順序，新欄位追加到末尾）
  const availSet = new Set(availableFields);
  selectedFields = selectedFields.filter(f => availSet.has(f));
  availableFields.forEach(f => { if (!selectedFields.includes(f)) selectedFields.push(f); });

  fieldSortListEl.innerHTML = selectedFields.map((f, i) => `
    <li class="field-sort-item ${activeFields.has(f) ? 'active' : 'inactive'}" data-field="${escapeHtml(f)}">
      <label>
        <input type="checkbox" data-check="${escapeHtml(f)}" ${activeFields.has(f) ? 'checked' : ''}>
        ${escapeHtml(f)}
      </label>
      <div class="sort-btns">
        <button type="button" class="btn btn-secondary btn-icon" data-up="${escapeHtml(f)}" aria-label="上移 ${escapeHtml(f)}" ${i === 0 ? 'disabled' : ''}>▲</button>
        <button type="button" class="btn btn-secondary btn-icon" data-down="${escapeHtml(f)}" aria-label="下移 ${escapeHtml(f)}" ${i === selectedFields.length - 1 ? 'disabled' : ''}>▼</button>
      </div>
    </li>
  `).join('');

  // 勾選切換：僅更新 activeFields（不動 selectedFields 順序）
  fieldSortListEl.querySelectorAll('[data-check]').forEach(cb =>
    cb.addEventListener('change', () => {
      const f = cb.dataset.check;
      if (cb.checked) {
        activeFields.add(f);
      } else {
        activeFields.delete(f);
      }
      updateFieldSortHint();
      renderSortFieldOptions();
    })
  );

  // 上移 / 下移（所有欄位皆可調整順序，不受勾選影響）
  fieldSortListEl.querySelectorAll('[data-up]').forEach(btn =>
    btn.addEventListener('click', () => moveField(btn.dataset.up, -1))
  );
  fieldSortListEl.querySelectorAll('[data-down]').forEach(btn =>
    btn.addEventListener('click', () => moveField(btn.dataset.down, 1))
  );

  updateFieldSortHint();
  renderSortFieldOptions();
}

// 渲染「預設排序欄位」下拉（僅列出勾選的顯示欄位）
function renderSortFieldOptions() {
  if (!actDefaultSortField) return;
  const checked = selectedFields.filter(f => activeFields.has(f));

  const dir = actDefaultSortDir.value === 'desc' ? 'desc' : 'asc';
  actDefaultSortDir.value = defaultSortDir === 'desc' ? 'desc' : 'asc';

  // 若目前的預設排序欄位不在勾選清單中，重設為空
  if (defaultSortField && !checked.includes(defaultSortField)) {
    defaultSortField = '';
  }

  actDefaultSortField.innerHTML =
    '<option value="">（不排序，依原始順序）</option>' +
    checked.map(f => `<option value="${escapeHtml(f)}" ${f === defaultSortField ? 'selected' : ''}>${escapeHtml(f)}</option>`).join('');
}

// 調整欄位順序
function moveField(field, dir) {
  const idx = selectedFields.indexOf(field);
  if (idx < 0) return;
  const target = idx + dir;
  if (target < 0 || target >= selectedFields.length) return;
  const tmp = selectedFields[idx];
  selectedFields[idx] = selectedFields[target];
  selectedFields[target] = tmp;
  renderFieldSortList();
}

// 更新排序提示
function updateFieldSortHint() {
  const checked = selectedFields.filter(f => activeFields.has(f));
  fieldSortHintEl.textContent = checked.length
    ? `已選 ${checked.length} / 共 ${availableFields.length} 個欄位：${checked.join(' → ')}`
    : '尚未勾選任何欄位';
}

// 分類欄位變更
function handleCategoryFieldChange() {
  updateCategoryValues();
  renderCategoryPwdList();
  renderCategoryGroups();
}

// 依試算表資料取得分類欄位的唯一值
async function updateCategoryValues() {
  const field = actCategoryField.value;
  categoryValues = [];
  if (!field) { renderCategoryPwdList(); renderCategoryGroups(); return; }
  const url = actSheetUrlInput.value.trim();
  const sheetId = url ? extractSheetId(url) : null;
  if (!sheetId) return;
  try {
    const res = await api('getCategoryValues', { url, field, sheetName: actSheetNameInput.value.trim(), ...authParams() });
    if (res.ok) categoryValues = res.values || [];
  } catch (err) {
    // 若 action 未實作或失敗，改用分類密碼既有值 + 無清單
    console.error('取得分類值失敗:', err);
  }
  renderCategoryPwdList();
  renderCategoryGroups();
}

// 渲染分類密碼鎖清單
function renderCategoryPwdList() {
  const field = actCategoryField.value;
  if (!field) {
    categoryPwdListEl.innerHTML = '<p class="hint">請先選擇分類欄位。</p>';
    return;
  }

  // 合併：資料中的分類值 + 已鎖定的分類
  const names = new Set(categoryValues);
  Object.keys(pendingProtected).forEach(k => names.add(k));
  const sorted = [...names].sort((a, b) => a.localeCompare(b, 'zh-TW'));

  if (sorted.length === 0) {
    categoryPwdListEl.innerHTML = '<p class="hint">此欄位尚無分類值。</p>';
    return;
  }

  categoryPwdListEl.innerHTML = sorted.map(name => {
    const hasPwd = pendingProtected[name] != null;
    return `
    <div class="cat-pwd-row ${hasPwd ? 'locked' : ''}">
      <span class="cat-pwd-name">${escapeHtml(name)}</span>
      <div class="cat-pwd-controls">
        <span class="cat-pwd-value">${hasPwd ? escapeHtml(pendingProtected[name]) : '未鎖定'}</span>
        <button type="button" class="btn btn-secondary btn-sm" data-gen="${escapeHtml(name)}">${hasPwd ? '重新生成' : '生成密碼'}</button>
        ${hasPwd ? `<button type="button" class="btn btn-danger btn-sm" data-clear="${escapeHtml(name)}">解除</button>` : ''}
        <button type="button" class="btn btn-secondary btn-sm" data-link="${escapeHtml(name)}">複製連結</button>
      </div>
    </div>
  `;
  }).join('');

  categoryPwdListEl.querySelectorAll('[data-gen]').forEach(btn =>
    btn.addEventListener('click', () => generatePasswordFor(btn.dataset.gen))
  );
  categoryPwdListEl.querySelectorAll('[data-clear]').forEach(btn =>
    btn.addEventListener('click', () => {
      delete pendingProtected[btn.dataset.clear];
      showHint(catPwdHintEl, '已解除鎖定，按「儲存」後生效', false);
      renderCategoryPwdList();
    })
  );
  categoryPwdListEl.querySelectorAll('[data-link]').forEach(btn =>
    btn.addEventListener('click', () => copyCategoryLink(btn.dataset.link))
  );
}

// 複製單一分類的專屬查詢網址（含 unit 與存取金鑰，秘密參數放 fragment；
// 分類密碼不放進連結，另行給對方輸入）
function copyCategoryLink(cat) {
  const actId = editActivityIdInput.value || '';
  const act = activities.find(a => a.id === actId);
  if (!act) { showHint(catPwdHintEl, '請先儲存活動後再複製分類連結', true); return; }
  const url = buildActivityLink(act, cat);
  navigator.clipboard.writeText(url).then(() => {
    showHint(catPwdHintEl, `已複製「${cat}」專屬網址`, false);
  }).catch(() => {
    showHint(catPwdHintEl, '複製失敗，請手動複製：' + url, true);
  });
}

// ── 分類組合 ──
// 渲染：已存組合清單 + 可選成員（排除已用於其他組合、已鎖定的分類）
function renderCategoryGroups() {
  if (!categoryValues.length) {
    catGroupListEl.innerHTML = '';
    catGroupMembersEl.innerHTML = '<p class="hint">請先選擇分類欄位並取得分類值。</p>';
    return;
  }

  // 已存組合
  if (pendingCategoryGroups.length === 0) {
    catGroupListEl.innerHTML = '<p class="hint">尚未建立任何組合。</p>';
  } else {
    catGroupListEl.innerHTML = pendingCategoryGroups.map(g => `
      <div class="cat-pwd-row">
        <span class="cat-pwd-name">${escapeHtml(g.name)}</span>
        <div class="cat-pwd-controls">
          <span class="group-members">${g.members.map(m => `<span class="tag">${escapeHtml(m)}</span>`).join('')}</span>
          <button type="button" class="btn btn-danger btn-sm" data-del-group="${escapeHtml(g.name)}">刪除</button>
        </div>
      </div>
    `).join('');
    catGroupListEl.querySelectorAll('[data-del-group]').forEach(btn =>
      btn.addEventListener('click', () => removeCategoryGroup(btn.dataset.delGroup))
    );
  }

  // 候選成員：未被其他組合使用、未鎖定
  const used = new Set(pendingCategoryGroups.flatMap(g => g.members));
  const locked = new Set(Object.keys(pendingProtected));
  const candidates = categoryValues.filter(v => !used.has(v) && !locked.has(v));

  if (candidates.length === 0) {
    catGroupMembersEl.innerHTML = '<p class="hint">沒有可加入的分類（全部分類已被使用或鎖定）。</p>';
  } else {
    catGroupMembersEl.innerHTML = candidates.map(v => `
      <label class="cat-group-candidate">
        <input type="checkbox" data-member="${escapeHtml(v)}">
        ${escapeHtml(v)}
      </label>
    `).join('');
  }
}

function addCategoryGroup() {
  const name = catGroupNameInput.value.trim();
  if (!name) { showHint(catGroupHintEl, '請輸入組合名稱', true); return; }
  if (pendingCategoryGroups.some(g => g.name === name)) {
    showHint(catGroupHintEl, '組合名稱重複，請換一個', true);
    return;
  }
  if (name === '全部' || name === '（未分類）') {
    showHint(catGroupHintEl, '組合名稱不可用「全部」或「（未分類）」', true);
    return;
  }
  if (categoryValues.includes(name)) {
    showHint(catGroupHintEl, '組合名稱不可與既有分類相同', true);
    return;
  }
  const members = [...catGroupMembersEl.querySelectorAll('[data-member]:checked')].map(cb => cb.dataset.member);
  if (members.length === 0) { showHint(catGroupHintEl, '請至少勾選一個要合併的分類', true); return; }
  pendingCategoryGroups.push({ name, members });
  catGroupNameInput.value = '';
  showHint(catGroupHintEl, `已建立組合「${name}」（${members.length} 個分類），記得按「儲存」`, false);
  renderCategoryGroups();
}

function removeCategoryGroup(name) {
  pendingCategoryGroups = pendingCategoryGroups.filter(g => g.name !== name);
  renderCategoryGroups();
}

// 依登入角色回傳後端權限參數
function authParams() {
  if (adminRole === 'unit') return { unit: adminUnit.id, unitPwd: adminPassword };
  return { pwd: adminPassword };
}

// 生成分類密碼：只在前端產生、記在編輯狀態，按「儲存」時隨整包設定一次寫入。
// 與「解除」一致都是儲存後生效，取消編輯不會動到現行密碼，也減少寫入次數。
function generatePasswordFor(cat) {
  pendingProtected[cat] = genLocalPassword();
  showHint(catPwdHintEl, `已生成「${cat}」的新密碼，按「儲存」後生效（儲存前舊密碼仍可用）`, false);
  renderCategoryPwdList();
}

function genLocalPassword() {
  const chars = 'ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
  let pwd = '';
  for (let i = 0; i < 6; i++) pwd += chars.charAt(Math.floor(Math.random() * chars.length));
  return pwd;
}

// 儲存活動
async function handleSaveActivity() {
  const name = actNameInput.value.trim();
  const sheetUrl = actSheetUrlInput.value.trim();
  const sheetName = actSheetNameInput.value.trim();
  const categoryField = actCategoryField.value;
  const displayFields = buildSelectedFields();

  if (!name) { alert('請輸入活動名稱'); return; }
  if (!sheetUrl) { alert('請輸入試算表網址'); return; }
  if (!categoryField) { alert('請選擇分類欄位'); return; }
  if (displayFields.length === 0) { alert('請至少勾選一個顯示欄位'); return; }

  const sheetId = extractSheetId(sheetUrl);
  if (!sheetId) { alert('無法解析試算表 ID，請確認網址格式'); return; }

  btnSaveActivity.disabled = true; btnSaveActivity.textContent = '儲存中…';
  try {
    const data = {
      id: editingActivityId || undefined,
      name,
      sheetId,
      sheetName: sheetName || undefined,
      sheetUrl,
      categoryField,
      displayFields,
      protectedCategories: pendingProtected,
      categoryGroups: pendingCategoryGroups,
      defaultSortField: actDefaultSortField.value || '',
      defaultSortDir: actDefaultSortDir.value === 'desc' ? 'desc' : 'asc',
      accessKey: actAccessKeyInput.value.trim() || ''
    };
    // 總管理員可指定所屬單位
    if (adminRole === 'admin') data.unit = actUnitSelect.value;
    const res = await api('saveActivity', { ...authParams(), data: JSON.stringify(data) });
    if (!res.ok) throw new Error(res.error);
    closeModal();
    await loadActivities();
  } catch (err) {
    alert('儲存失敗：' + err.message);
  } finally {
    btnSaveActivity.disabled = false; btnSaveActivity.textContent = '儲存';
  }
}

// 隱藏／顯示活動：過期場次隱藏後只從查詢頁列表消失，舊連結仍可開；設定保留，可隨時恢復
async function handleToggleHidden(id) {
  const act = activities.find(a => a.id === id);
  if (!act) return;
  if (!act.hidden && !confirm(`確定要隱藏「${act.name}」嗎？隱藏後查詢頁列表看不到它，但舊連結仍可開啟；之後可隨時恢復顯示。`)) return;
  try {
    const res = await api('saveActivity', {
      ...authParams(),
      data: JSON.stringify({ ...act, hidden: !act.hidden })
    });
    if (!res.ok) throw new Error(res.error);
    await loadActivities();
  } catch (err) {
    alert('操作失敗：' + err.message);
  }
}

// 刪除活動（在編輯表單底部，不與列表的隱藏鈕並排，避免誤觸）
async function handleDelete(id) {
  const act = activities.find(a => a.id === id);
  if (!confirm(`確定要刪除「${act ? act.name : '這個活動'}」嗎？此操作無法復原。過期場次建議用「隱藏」保留設定。`)) return;
  try {
    const res = await api('deleteActivity', { ...authParams(), id });
    if (!res.ok) throw new Error(res.error);
    closeModal();
    await loadActivities();
  } catch (err) {
    alert('刪除失敗：' + err.message);
  }
}

// 變更密碼
async function handleChangePassword() {
  const oldPwd = oldPwdInput.value;
  const newPwd = newPwdInput.value;
  if (!oldPwd || !newPwd) { showHint(pwdHint, '請填寫舊密碼與新密碼', true); return; }
  if (newPwd.length < 6) { showHint(pwdHint, '新密碼至少 6 碼', true); return; }
  btnChangePwd.disabled = true; btnChangePwd.textContent = '更新中…';
  try {
    const res = await api('changePassword', { pwd: adminPassword, oldPwd, newPwd });
    if (!res.ok) throw new Error(res.error);
    adminPassword = newPwd;
    oldPwdInput.value = ''; newPwdInput.value = '';
    showHint(pwdHint, '密碼已更新', false);
  } catch (err) {
    showHint(pwdHint, err.message, true);
  } finally {
    btnChangePwd.disabled = false; btnChangePwd.textContent = '更新密碼';
  }
}

// API 統一呼叫：一律 POST，管理密碼等秘密放 body，不進 URL，
// 大型資料（活動設定）也不受 GET URL 長度限制
async function api(action, params = {}) {
  const body = new URLSearchParams();
  body.set('action', action);
  Object.entries(params).forEach(([k, v]) => {
    if (v !== undefined && v !== null && v !== '') body.set(k, v);
  });
  const resp = await fetch(CONFIG.GAS_URL, { method: 'POST', body });
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  return resp.json();
}

// 工具
function extractSheetId(url) {
  const m = url.match(/\/d\/([a-zA-Z0-9-_]+)/);
  return m ? m[1] : null;
}

function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}

function showHint(el, msg, isError) {
  el.textContent = msg;
  el.className = 'hint' + (isError ? ' error' : ' success');
}

// 啟動
document.addEventListener('DOMContentLoaded', init);

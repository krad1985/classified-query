/**
 * 分類查詢 - 前端主程式
 * 負責：活動分頁、分類過濾、密碼鎖解鎖、表格渲染、關鍵字篩選、網址參數分享
 */

// 狀態
let activities = [];            // [{id, name}]
let currentActivityId = null;
let activityInfo = null;        // { name, categoryField, displayFields }
let categories = [];            // [{name, count, locked}]
let currentCategory = null;     // null=尚未選擇分類（提示選擇）；''=全部（僅未鎖定）
let currentData = { fields: [], rows: [] };
let publicToken = null;

// 單位隔離參數（來自 URL ?unit=&unitToken= 或 config.js UNIT）
let activeUnit = '';
let activeUnitToken = '';
// 活動金鑰解鎖狀態（session）：activityId -> key
const unlockedActivityKeys = new Map();

// 已解鎖的分類密碼（session）
const unlockedCats = new Map(); // name -> password

// 後端依實際內容計算的推薦欄寬（field -> px），使用者自訂寬度優先
let recommendedColWidths = {};

// DOM
const tabsEl = document.getElementById('activityTabs');
const categoryBarEl = document.getElementById('categoryBar');
const categoryLabelEl = document.getElementById('categoryLabel');
const categoryTabsEl = document.getElementById('categoryTabs');
const categorySelectEl = document.getElementById('categorySelect');
const btnCopyLink = document.getElementById('btnCopyLink');
const categorySearchInput = document.getElementById('categorySearch');
const searchBarEl = document.getElementById('searchBar');
const searchInput = document.getElementById('searchInput');
const resultCountEl = document.getElementById('resultCount');
const btnExportCsv = document.getElementById('btnExportCsv');
const btnPrintRoster = document.getElementById('btnPrintRoster');
const tableEl = document.getElementById('dataTable');
const tableHeadEl = document.getElementById('tableHead');
const tableBodyEl = document.getElementById('tableBody');
const emptyStateEl = document.getElementById('emptyState');
const tableWrapperEl = document.getElementById('tableWrapper');
const tablePane1El = document.getElementById('tablePane1');
const tablePane2El = document.getElementById('tablePane2');
const table2El = document.getElementById('dataTable2');
const tableHead2El = document.getElementById('tableHead2');
const tableBody2El = document.getElementById('tableBody2');
const tableHscrollEl = document.getElementById('tableHscroll');
const tableHscrollTrackEl = document.getElementById('tableHscrollTrack');
const lastUpdatedEl = document.getElementById('lastUpdated');
const pwdModal = document.getElementById('pwdModal');
const pwdModalTitle = document.getElementById('pwdModalTitle');
const pwdModalDesc = document.getElementById('pwdModalDesc');
const pwdModalHint = document.getElementById('pwdModalHint');
const categoryPwdInput = document.getElementById('categoryPwdInput');
const keyModal = document.getElementById('keyModal');
const keyModalTitle = document.getElementById('keyModalTitle');
const keyModalDesc = document.getElementById('keyModalDesc');
const keyModalHint = document.getElementById('keyModalHint');
const activityKeyInput = document.getElementById('activityKeyInput');

// 分類搜尋關鍵字（本地過濾，不影響後端）
let categoryFilter = '';

// 排序狀態：{ field, dir }；field 為 '' 表示不排序（依原始順序）
// userTouched 為 true 表示訪客已手動排序，之後載入資料不再覆蓋
let sortState = { field: '', dir: 'asc', userTouched: false };
let currentFields = []; // 目前表格的欄位清單（供欄寬調整）

// 目標分類（等待解鎖）
let pendingCategory = null;

// 初始化
async function init() {
  try {
    const params = new URLSearchParams(location.search);
    const urlAct = params.get('act');
    const urlCat = params.get('cat');
    // 秘密參數（unitToken / key / pwd）放 fragment；舊版 query 連結仍相容，
    // 讀完立刻從網址列清掉，避免留在瀏覽紀錄或被複製轉貼
    const secrets = readLinkSecrets(location.search, location.hash);
    scrubSecretsFromUrl();

    // 單位參數：URL 優先，其次 config.js
    activeUnit = params.get('unit') || (typeof CONFIG !== 'undefined' && CONFIG.UNIT) || '';
    activeUnitToken = secrets.unitToken || (typeof CONFIG !== 'undefined' && CONFIG.UNIT_TOKEN) || '';

    // 若網址指定活動金鑰／分類密碼，先記住
    if (secrets.key && urlAct) unlockedActivityKeys.set(urlAct, secrets.key);
    if (secrets.pwd && urlCat) unlockedCats.set(urlCat, secrets.pwd);

    // 活動列表載入失敗（如單位連結缺 unitToken）不直接中止；
    // 若網址有指定 act，仍嘗試載入該活動
    let listError = null;
    try {
      await loadActivities(urlAct);
    } catch (err) {
      listError = err;
    }

    // 活動選擇：網址指定了 act 就只開那個活動，找不到就明講，
    // 不要默默打開別的活動讓人以為連結的分類沒資料
    if (urlAct) {
      if (activities.some(a => a.id === urlAct) || listError) {
        currentActivityId = urlAct;
      } else {
        renderTabs();
        showError('找不到連結指定的活動，可能已刪除或連結不完整');
        setupSearch();
        setupModalEvents();
        setupHscroll();
        setupCellTips();
        return;
      }
    } else {
      currentActivityId = activities[0]?.id || null;
    }

    if (currentActivityId) {
      const infoOk = await loadActivityInfo(currentActivityId);
      currentCategory = (urlCat && categories.some(c => c.name === urlCat)) ? urlCat : null;
      if (!infoOk) {
        renderTabs();
        renderCategoryTabs();
        renderTableEmpty('此活動需輸入存取金鑰');
      } else if (urlCat && currentCategory === urlCat) {
        await switchCategory(currentCategory);
        // 若網址指定了鎖定分類，自動彈出密碼框
        const catObj = categories.find(c => c.name === urlCat);
        if (catObj && catObj.locked) requestPassword(urlCat);
      } else {
        renderTabs();
        renderCategoryTabs();
        renderTableEmpty('請先選擇上方分類，再翻閱名冊');
      }
    } else {
      renderTabs();
    }
    setupSearch();
    setupModalEvents();
    setupHscroll();
    setupCellTips();
  } catch (err) {
    console.error('初始化失敗:', err);
    const code = err && err.cause && err.cause.code;
    const hint = code === 'NEED_UNIT_TOKEN' || code === 'BAD_TOKEN'
      ? '此活動為單位專屬，請使用管理後台「複製連結」取得的完整連結開啟'
      : '無法載入資料，請稍後再試';
    showError(hint);
  }
}

// 載入活動列表
async function loadActivities(urlAct) {
  const params = {};
  // 帶 act 的連結本身就是通行證（後端只回該活動），沒帶 unitToken 也能開
  if (urlAct) params.act = urlAct;
  if (activeUnit) { params.unit = activeUnit; params.unitToken = activeUnitToken; }
  const res = await fetchJSON('listActivities', params);
  if (!res.ok) throw new Error(res.error || '載入活動失敗', { cause: { code: res.code } });
  activities = res.activities || [];
  publicToken = res.publicToken || null;
  if (publicToken) sessionStorage.setItem('publicToken', publicToken);
}

// 載入活動資訊與分類清單
// 回傳 true 成功；false 表示活動需金鑰（已彈出輸入框）
async function loadActivityInfo(actId) {
  const token = sessionStorage.getItem('publicToken') || publicToken || '';
  const params = { act: actId, token };
  // 活動有金鑰且已解鎖 → 帶上 key
  const key = unlockedActivityKeys.get(actId);
  if (key) params.key = key;
  const res = await fetchJSON('getActivityInfo', params);
  if (!res.ok) {
    // 活動需金鑰 → 彈出金鑰解鎖框，回傳 false
    if (res.code === 'NEED_KEY') {
      requestActivityKey(actId);
      activityInfo = null;
      categories = [];
      return false;
    }
    throw new Error(res.error || '載入活動資訊失敗', { cause: { code: res.code } });
  }
  activityInfo = res.activity;
  recommendedColWidths = res.activity.recColWidths || {};
  categories = res.categories || [];
  return true;
}

// 切換活動
async function switchActivity(actId) {
  currentActivityId = actId;
  currentCategory = null;
  sortState = { field: '', dir: 'asc', userTouched: false };
  searchInput.value = '';
  const ok = await loadActivityInfo(actId);
  renderTabs();
  if (!ok) { renderTableEmpty('此活動需輸入存取金鑰'); return; }
  renderCategoryTabs();
  renderTableEmpty('請先選擇上方分類，再翻閱名冊');
}

// 切換分類
async function switchCategory(cat) {
  currentCategory = cat;
  renderTabs();
  renderCategoryTabs();

  if (!cat) {
    // 全部：只顯示未鎖定分類
    await loadData();
    return;
  }

  const catObj = categories.find(c => c.name === cat);
  if (catObj && catObj.locked) {
    const pwd = unlockedCats.get(cat);
    if (!pwd) {
      // 尚未解鎖 → 顯示空狀態並彈出密碼框
      renderTableEmpty('此分類已鎖定，請輸入密碼查看');
      requestPassword(cat);
      return;
    }
    await loadData(cat, pwd);
  } else {
    await loadData(cat);
  }
}

// 載入資料
async function loadData(cat = '', pwd = '') {
  const token = sessionStorage.getItem('publicToken') || publicToken || '';
  showLoading(true);
  try {
    const params = { act: currentActivityId, token, cat, pwd };
    const key = unlockedActivityKeys.get(currentActivityId);
    if (key) params.key = key;
    const res = await fetchJSON('getList', params);
    if (!res.ok) {
      if (res.code === 'NEED_PWD') {
        renderTableEmpty('此分類已鎖定，請輸入密碼查看');
        requestPassword(cat);
        return;
      }
      if (res.code === 'NEED_KEY') {
        renderTableEmpty('此活動需輸入存取金鑰');
        requestActivityKey(currentActivityId);
        return;
      }
      throw new Error(res.error || '載入資料失敗');
    }
    currentData = { fields: res.fields || [], rows: res.rows || [] };
    applyDefaultSortIfNeeded();
    restoreSearchMemory();
    renderTable();
    updateLastUpdated(res.updatedAt);
    searchBarEl.style.display = 'flex';
    btnCopyLink.style.display = currentCategory ? 'inline-flex' : 'none';
    btnExportCsv.style.display = 'inline-flex';
    btnPrintRoster.style.display = 'inline-flex';
    renderCategoryTabs(); // 更新鎖定圖示
  } catch (err) {
    console.error('載入資料失敗:', err);
    showError(err.message);
  } finally {
    showLoading(false);
  }
}

// 密碼解鎖
function requestPassword(cat) {
  pendingCategory = cat;
  const catObj = categories.find(c => c.name === cat);
  pwdModalTitle.textContent = `解鎖「${cat}」`;
  pwdModalDesc.textContent = catObj ? `此分類共 ${catObj.count} 筆，需輸入系統提供的密碼才能檢視。` : '請輸入系統提供的密碼。';
  pwdModalHint.textContent = '';
  pwdModalHint.className = 'hint';
  categoryPwdInput.value = '';
  pwdModal.showModal();
  setTimeout(() => categoryPwdInput.focus(), 100);
}

// 活動金鑰解鎖
function requestActivityKey(actId) {
  const act = activities.find(a => a.id === actId);
  keyModalTitle.textContent = `開啟「${act ? act.name : '活動'}」`;
  keyModalDesc.textContent = '此活動已設定存取金鑰，請輸入系統提供的金鑰才能檢視。';
  keyModalHint.textContent = '';
  keyModalHint.className = 'hint';
  activityKeyInput.value = '';
  keyModal.showModal();
  setTimeout(() => activityKeyInput.focus(), 100);
}

async function confirmActivityKey() {
  const key = activityKeyInput.value.trim();
  if (!key) { showHint(keyModalHint, '請輸入金鑰', true); return; }
  const actId = currentActivityId;
  if (!actId) return;
  const btn = document.getElementById('keyModalConfirm');
  btn.disabled = true; btn.textContent = '驗證中…';
  try {
    const token = sessionStorage.getItem('publicToken') || publicToken || '';
    const res = await fetchJSON('getActivityInfo', { act: actId, token, key });
    if (!res.ok) {
      showHint(keyModalHint, res.code === 'NEED_KEY' ? '金鑰錯誤，請再試一次' : (res.error || '驗證失敗'), true);
      return;
    }
    // 金鑰正確：記住並載入活動
    unlockedActivityKeys.set(actId, key);
    keyModal.close();
    activityInfo = res.activity;
    categories = res.categories || [];
    currentCategory = null;
    renderTabs();
    renderCategoryTabs();
    renderTableEmpty('請先選擇上方分類，再翻閱名冊');
  } catch (err) {
    showHint(keyModalHint, err.message, true);
  } finally {
    btn.disabled = false; btn.textContent = '開啟活動';
  }
}

async function confirmUnlock() {
  const pwd = categoryPwdInput.value.trim();
  if (!pwd) { showHint(pwdModalHint, '請輸入密碼', true); return; }
  const cat = pendingCategory;
  if (!cat) return;
  const btn = document.getElementById('pwdModalConfirm');
  btn.disabled = true; btn.textContent = '驗證中…';
  try {
    const token = sessionStorage.getItem('publicToken') || publicToken || '';
    const params = { act: currentActivityId, token, cat, pwd };
    const key = unlockedActivityKeys.get(currentActivityId);
    if (key) params.key = key;
    const res = await fetchJSON('getList', params);
    if (!res.ok) {
      showHint(pwdModalHint, res.code === 'NEED_PWD' ? '密碼錯誤，請再試一次' : (res.error || '驗證失敗'), true);
      return;
    }
    // 解鎖成功
    unlockedCats.set(cat, pwd);
    pwdModal.close();
    currentData = { fields: res.fields || [], rows: res.rows || [] };
    applyDefaultSortIfNeeded();
    renderTable();
    updateLastUpdated(res.updatedAt);
    searchBarEl.style.display = 'flex';
    btnCopyLink.style.display = currentCategory ? 'inline-flex' : 'none';
    btnExportCsv.style.display = 'inline-flex';
    btnPrintRoster.style.display = 'inline-flex';
    renderCategoryTabs(); // 更新鎖定圖示
  } catch (err) {
    showHint(pwdModalHint, err.message, true);
  } finally {
    btn.disabled = false; btn.textContent = '解鎖查看';
  }
}

// 複製分類連結
function copyCategoryLink() {
  const text = shareUrl(location.origin + location.pathname,
    { act: currentActivityId, cat: currentCategory, unit: activeUnit },
    { unitToken: activeUnitToken, key: unlockedActivityKeys.get(currentActivityId) || '' });
  navigator.clipboard.writeText(text).then(() => {
    const old = btnCopyLink.textContent;
    btnCopyLink.textContent = '已複製';
    setTimeout(() => { btnCopyLink.textContent = old; }, 1500);
  });
}

// 渲染分頁籤
function updateTabsOverflow() {
  const el = tabsEl;
  const overflow = el.scrollWidth > el.clientWidth + 1 &&
    el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
  el.classList.toggle('has-overflow', overflow);
}

function renderTabs() {
  tabsEl.innerHTML = '';
  activities.forEach(act => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'activity-tab' + (act.id === currentActivityId ? ' active' : '');
    btn.textContent = act.name;
    btn.dataset.id = act.id;
    btn.setAttribute('role', 'tab');
    btn.setAttribute('aria-selected', act.id === currentActivityId ? 'true' : 'false');
    btn.addEventListener('click', () => switchActivity(act.id));
    tabsEl.appendChild(btn);
  });
  requestAnimationFrame(updateTabsOverflow);
}

// 分類籤內容：名稱＋灰色人數（等寬數字）
function categoryTabLabel(c) {
  const frag = document.createDocumentFragment();
  frag.appendChild(document.createTextNode(c.name));
  const count = document.createElement('span');
  count.className = 'cat-count';
  count.textContent = c.count;
  frag.appendChild(count);
  return frag;
}

// 鎖定圖示：線條 SVG，跟 accent 同色（不用 emoji）
function lockBadge(unlocked) {
  const lock = document.createElement('span');
  lock.className = 'lock-badge';
  lock.title = unlocked ? '已解鎖' : '需密碼';
  lock.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">'
    + '<rect x="5" y="11" width="14" height="9" rx="2"/>'
    + (unlocked
      ? '<path d="M8 11V8a4 4 0 0 1 7.7-1.5"/>'
      : '<path d="M8 11V8a4 4 0 0 1 8 0v3"/>')
    + '</svg>';
  return lock;
}

// 渲染分類籤
function renderCategoryTabs() {
  categoryBarEl.style.display = activityInfo ? 'flex' : 'none';
  if (!activityInfo) return;
  categoryLabelEl.textContent = activityInfo.categoryField || '分類';
  // 分類多時桌面也改下拉，避免 chip 牆佔半屏（門檻用數量，不綁特定資料）
  categoryBarEl.classList.toggle('many-cats', categories.length > 8);
  categoryTabsEl.innerHTML = '';

  // 手機版下拉選單（與分類籤同一份資料，CSS 決定顯示哪個）
  categorySelectEl.innerHTML = '';
  const noneOpt = document.createElement('option');
  noneOpt.value = '__none';
  noneOpt.textContent = '請選擇分類';
  noneOpt.disabled = true;
  categorySelectEl.appendChild(noneOpt);
  const allOpt = document.createElement('option');
  allOpt.value = '';
  allOpt.textContent = '全部';
  categorySelectEl.appendChild(allOpt);
  categories.forEach(c => {
    const opt = document.createElement('option');
    opt.value = c.name;
    opt.textContent = `${c.name} (${c.count})` + (c.locked && !unlockedCats.has(c.name) ? '・需密碼' : '');
    categorySelectEl.appendChild(opt);
  });
  categorySelectEl.value = currentCategory === null ? '__none' : currentCategory;

  // 「全部」籤（不受分類搜尋影響）
  const allBtn = document.createElement('button');
  allBtn.type = 'button';
  allBtn.className = 'category-tab' + (currentCategory === '' ? ' active' : '');
  allBtn.textContent = '全部';
  allBtn.dataset.cat = '';
  allBtn.addEventListener('click', () => switchCategory(''));
  categoryTabsEl.appendChild(allBtn);

  const kw = categoryFilter.trim().toLowerCase();
  categories
    .filter(c => !kw || c.name.toLowerCase().includes(kw))
    .forEach(c => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'category-tab' + (c.name === currentCategory ? ' active' : '');
      btn.dataset.cat = c.name;
      btn.appendChild(categoryTabLabel(c));
      if (c.isGroup) btn.title = `由 ${c.members.length} 個分類合併顯示`;
      if (c.locked) {
        btn.classList.add('locked');
        btn.appendChild(lockBadge(unlockedCats.has(c.name)));
      }
      btn.addEventListener('click', () => switchCategory(c.name));
      categoryTabsEl.appendChild(btn);
    });

  // 若目前分類被搜尋過濾掉，仍保留它的籤（避免畫面遺失選取）
  if (currentCategory && kw && !categories.find(c => c.name === currentCategory)?.name.toLowerCase().includes(kw)) {
    const cur = categories.find(c => c.name === currentCategory);
    if (cur) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'category-tab active';
      btn.dataset.cat = cur.name;
      btn.appendChild(categoryTabLabel(cur));
      if (cur.locked) {
        btn.classList.add('locked');
        btn.appendChild(lockBadge(unlockedCats.has(cur.name)));
      }
      btn.addEventListener('click', () => switchCategory(cur.name));
      categoryTabsEl.appendChild(btn);
    }
  }
}

// 渲染表格
function renderTable() {
  const { fields, rows } = currentData;
  const filteredRows = getFilteredRows();

  tableWrapperEl.style.display = 'none';

  if (filteredRows.length === 0) {
    renderTableEmpty('此分類尚無資料');
    return;
  }
  emptyStateEl.style.display = 'none';
  resultCountEl.textContent = `共 ${filteredRows.length} 筆`;

  // 已選單一分類時，分類欄每列都是同一個值，畫面上隱藏省寬度；
  // 看「全部」時保留。匯出／列印用 currentData 完整欄位，不受影響。
  let viewFields = fields;
  let viewRows = filteredRows;
  const catIdx = currentCategory && activityInfo ? fields.indexOf(activityInfo.categoryField) : -1;
  if (catIdx >= 0 && fields.length > 1) {
    viewFields = fields.filter((_, i) => i !== catIdx);
    viewRows = filteredRows.map(row => row.filter((_, i) => i !== catIdx));
  }

  // 一律表格呈現：有標題列、欄位對齊，欄位少時也一樣
  renderDataTable(viewFields, viewRows);
}

// 雙欄表格狀態（欄位少且螢幕夠寬時，名單分左右兩張表並排）
let dualTableOn = false;
const DUAL_MIN_WIDTH = 900;
const DUAL_GAP = 16;

// 全寬表格（標題列可點擊排序、欄寬可拖曳）
// 欄位少（<5）且寬度足夠時改雙欄：兩張分開的表格、中間留間隔，
// 左表放前半名單、右表放後半，標題與欄位對齊都保留，一屏看兩倍人數
function renderDataTable(fields, filteredRows) {
  tableWrapperEl.style.display = 'block'; // 先顯示才量得到容器寬度
  const dual = fields.length > 0 && fields.length < 5 && filteredRows.length > 1 &&
    tableWrapperEl.clientWidth >= DUAL_MIN_WIDTH;
  dualTableOn = dual;
  tableWrapperEl.style.display = dual ? 'flex' : 'block';
  tableWrapperEl.classList.toggle('dual-tables', dual);
  tablePane2El.style.display = dual ? 'block' : 'none';

  currentFields = dual ? fields.concat(fields) : fields;
  activeCols = [];
  if (dual) {
    const half = Math.ceil(filteredRows.length / 2);
    const paneWidth = Math.floor((tableWrapperEl.clientWidth - DUAL_GAP) / 2);
    buildColgroup(tableEl, fields, paneWidth);
    buildColgroup(table2El, fields, paneWidth);
    fillTable(tableHeadEl, tableBodyEl, fields, filteredRows.slice(0, half), 0);
    fillTable(tableHead2El, tableBody2El, fields, filteredRows.slice(half), fields.length);
    markClampedCells(tableBodyEl, 'td');
    markClampedCells(tableBody2El, 'td');
  } else {
    buildColgroup(tableEl, fields, 0);
    fillTable(tableHeadEl, tableBodyEl, fields, filteredRows, 0);
    markClampedCells(tableBodyEl, 'td');
  }
  syncHscroll();
}

// 填一張表的標題與內容；colOffset 供雙欄時欄寬拖曳對應 activeCols
function fillTable(headEl, bodyEl, fields, rows, colOffset) {
  headEl.innerHTML = '';
  const tr = document.createElement('tr');
  fields.forEach((f, i) => {
    const th = document.createElement('th');
    th.scope = 'col';
    th.className = 'sortable';
    th.title = f + '（點擊排序）';
    const inner = document.createElement('span');
    inner.className = 'th-inner';
    const label = document.createElement('span');
    label.className = 'th-label';
    label.textContent = f;
    inner.appendChild(label);
    if (sortState.field === f) {
      th.classList.add('sorted', sortState.dir);
      const arrow = document.createElement('span');
      arrow.className = 'sort-arrow';
      arrow.textContent = sortState.dir === 'asc' ? ' ▲' : ' ▼';
      inner.appendChild(arrow);
    }
    th.appendChild(inner);
    th.addEventListener('click', () => handleSort(f));
    tr.appendChild(th);

    // 欄寬拖曳把手
    const grip = document.createElement('span');
    grip.className = 'col-grip';
    grip.title = '拖曳調整欄寬';
    grip.addEventListener('pointerdown', e => startColResize(e, colOffset + i));
    grip.addEventListener('click', e => e.stopPropagation());
    th.appendChild(grip);
  });
  headEl.appendChild(tr);

  bodyEl.innerHTML = '';
  rows.forEach(row => {
    const tr = document.createElement('tr');
    row.forEach(cell => {
      const td = document.createElement('td');
      const span = document.createElement('span');
      const text = String(cell ?? '');
      span.className = 'cell-text';
      span.textContent = text;
      // 15 字內維持單行，超過才自動換行（最多 3 行）
      if (text.length <= 15) span.classList.add('cell-nowrap');
      td.appendChild(span);
      tr.appendChild(td);
    });
    bodyEl.appendChild(tr);
  });
}

// 獨立水平捲軸：與表格捲動雙向同步
function setupHscroll() {
  tablePane1El.addEventListener('scroll', () => {
    if (tableHscrollEl.style.display !== 'none') {
      tableHscrollEl.scrollLeft = tablePane1El.scrollLeft;
    }
  });
  tableHscrollEl.addEventListener('scroll', () => {
    tablePane1El.scrollLeft = tableHscrollEl.scrollLeft;
  });
  tabsEl.addEventListener('scroll', updateTabsOverflow);
  window.addEventListener('resize', () => {
    updateTabsOverflow();
    syncTableWidth(); syncHscroll();
    // 跨過雙欄寬度門檻時重繪（單欄 <-> 雙欄）
    const shouldDual = currentData.fields.length > 0 && currentData.fields.length < 5 &&
      tableWrapperEl.clientWidth >= DUAL_MIN_WIDTH;
    if (shouldDual !== dualTableOn && searchBarEl.style.display !== 'none') renderTable();
  });
}

function syncHscroll() {
  const wrapper = tablePane1El;
  if (!dualTableOn && wrapper.scrollWidth > wrapper.clientWidth + 1) {
    tableHscrollTrackEl.style.width = wrapper.scrollWidth + 'px';
    tableHscrollEl.style.display = 'block';
  } else {
    tableHscrollEl.style.display = 'none';
  }
}

// ── 可調欄寬（colgroup 方案，拖曳只改 <col> 寬度，rAF 節流）──
const COL_MIN = 76;    // 最小欄寬 px（與後端 MIN_W 一致；長標題短值欄位可窄至 76）
const COL_MAX = 640;   // 最大欄寬 px
const COLW_KEY_PREFIX = 'cq_colw_';
let activeCols = [];   // 目前表格各欄的 <col> 元素（對應 fields）
let customColsOn = false; // 是否已啟用固定欄寬（使用者調整過）
let resizeSession = null; // 進行中的拖曳 { index, startX, startW }

function colwKey() { return COLW_KEY_PREFIX + (currentActivityId || 'default'); }
function loadColWidths() {
  try {
    const raw = localStorage.getItem(colwKey());
    return raw ? JSON.parse(raw) : {};
  } catch (e) { return {}; }
}
function saveColWidths(map) {
  try { localStorage.setItem(colwKey(), JSON.stringify(map)); } catch (e) {}
}
function clampColW(w) { return Math.max(COL_MIN, Math.min(COL_MAX, Math.round(w))); }

// 建立 colgroup；優先套用使用者自訂欄寬，其次後端依內容計算的推薦欄寬
// fitWidth（雙欄時為單張表寬度）：欄寬總和超過就等比縮小，一屏看完不橫捲
function buildColgroup(table, fields, fitWidth) {
  let cg = table.querySelector('colgroup');
  if (!cg) { cg = document.createElement('colgroup'); table.insertBefore(cg, table.firstChild); }
  cg.innerHTML = '';
  const saved = loadColWidths();
  const rec = recommendedColWidths || {};
  const widths = {};
  fields.forEach(f => {
    if (saved[f]) widths[f] = saved[f];
    else if (rec[f]) widths[f] = clampColW(rec[f]);
  });
  if (fitWidth) {
    const avail = fitWidth;
    const total = fields.reduce((sum, f) => sum + (widths[f] || COL_MIN), 0);
    if (avail && total > avail) {
      // 窄欄（姓名等）維持原寬不截斷，縮減只由寬欄吸收
      const fixed = fields.reduce((sum, f) => sum + ((widths[f] || COL_MIN) <= 110 ? (widths[f] || COL_MIN) : 0), 0);
      const flexible = total - fixed;
      const scale = flexible > 0 ? Math.max(0, (avail - fixed) / flexible) : 1;
      fields.forEach(f => {
        if (widths[f] && widths[f] > 110) widths[f] = Math.max(96, Math.floor(widths[f] * scale));
      });
    }
  }
  customColsOn = fields.some(f => widths[f]);
  table.classList.toggle('fixed-cols', customColsOn);
  fields.forEach(f => {
    const col = document.createElement('col');
    if (widths[f]) col.style.width = widths[f] + 'px';
    cg.appendChild(col);
    activeCols.push(col);
  });
  if (customColsOn) syncTableWidth();
}

// 首次拖曳：把所有欄目前的實際寬度快照進 colgroup，切換 fixed 排版
function enableFixedCols(fields) {
  const ths = [...tableHeadEl.querySelectorAll('th'), ...tableHead2El.querySelectorAll('th')];
  const saved = loadColWidths();
  fields.forEach((f, i) => {
    if (!saved[f]) saved[f] = Math.round(ths[i].getBoundingClientRect().width);
  });
  saveColWidths(saved);
  customColsOn = true;
  tableEl.classList.add('fixed-cols');
  table2El.classList.add('fixed-cols');
  activeCols.forEach((col, i) => {
    if (!col.style.width && saved[fields[i]]) col.style.width = saved[fields[i]] + 'px';
  });
  syncTableWidth();
}

// 表格寬度 = 各欄寬度總和，但至少填滿容器（欄位少時欄寬等比展開、標題對齊，
// 不只佔左半邊）；總和超過容器時維持總和，靠橫向捲動看完整欄位
function syncTableWidth() {
  const perTable = dualTableOn ? currentFields.length / 2 : currentFields.length;
  [[tableEl, tablePane1El, 0], [table2El, tablePane2El, perTable]].forEach(([table, pane, offset]) => {
    if (table === table2El && !dualTableOn) { table.style.width = ''; return; }
    const cols = activeCols.slice(offset, offset + perTable);
    const total = cols.reduce((sum, col) => sum + (parseFloat(col.style.width) || 0), 0);
    if (!total) { table.style.width = ''; return; }
    const avail = pane.clientWidth || 0;
    table.style.width = Math.max(total, avail) + 'px';
  });
}

function startColResize(e, i) {
  e.preventDefault();
  e.stopPropagation();
  if (e.button !== 0) return;
  if (!customColsOn) enableFixedCols(currentFields);
  resizeSession = { index: i, startX: e.clientX, startW: parseFloat(activeCols[i].style.width) };
  tableEl.classList.add('col-resizing');
  table2El.classList.add('col-resizing');
  document.body.style.cursor = 'col-resize';
  document.body.style.userSelect = 'none';
  window.addEventListener('pointermove', onColResizeMove);
  window.addEventListener('pointerup', endColResize);
  window.addEventListener('pointercancel', endColResize);
}

let resizeRaf = null;
function onColResizeMove(e) {
  const session = resizeSession;
  if (!session) return;
  if (resizeRaf) return;
  resizeRaf = requestAnimationFrame(() => {
    resizeRaf = null;
    const w = clampColW(session.startW + (e.clientX - session.startX));
    activeCols[session.index].style.width = w + 'px';
    // 雙欄時同名欄位（左右兩組）同步寬度
    activeCols.forEach((col, i) => {
      if (currentFields[i] === currentFields[session.index]) col.style.width = w + 'px';
    });
    const saved = loadColWidths();
    saved[currentFields[session.index]] = w;
    saveColWidths(saved);
    syncTableWidth();
    syncHscroll();
  });
}
function endColResize() {
  if (resizeRaf) { cancelAnimationFrame(resizeRaf); resizeRaf = null; }
  resizeSession = null;
  tableEl.classList.remove('col-resizing');
  table2El.classList.remove('col-resizing');
  document.body.style.cursor = '';
  document.body.style.userSelect = '';
  window.removeEventListener('pointermove', onColResizeMove);
  window.removeEventListener('pointerup', endColResize);
  window.removeEventListener('pointercancel', endColResize);
}


// ── 資料過長處理：行數上限截斷 + 氣泡提示完整內容 ──
// 渲染後偵測內容被截斷的儲存格，標記 is-clamped（供 hover／點擊提示）
function markClampedCells(container, selector) {
  requestAnimationFrame(() => {
    container.querySelectorAll(selector).forEach(el => {
      const inner = el.firstElementChild;
      if (inner && inner.scrollHeight > inner.clientHeight + 1) {
        el.classList.add('is-clamped');
      }
    });
  });
}

let cellTipEl = null;
let cellTipCur = null;   // 目前提示對應的元素
let cellTipPin = false;  // 點擊釘選（滑鼠移開不關閉）

function ensureCellTip() {
  if (!cellTipEl) {
    cellTipEl = document.createElement('div');
    cellTipEl.className = 'cell-tip';
    cellTipEl.setAttribute('role', 'tooltip');
    document.body.appendChild(cellTipEl);
  }
  return cellTipEl;
}

function showCellTip(el, pin) {
  const tip = ensureCellTip();
  cellTipCur = el;
  cellTipPin = !!pin;
  tip.textContent = el.textContent;
  tip.classList.add('show');
  tip.classList.toggle('pin', cellTipPin);
  const r = el.getBoundingClientRect();
  const maxW = Math.min(360, window.innerWidth - 24);
  tip.style.maxWidth = maxW + 'px';
  const tw = tip.offsetWidth;
  const th = tip.offsetHeight;
  let x = r.left + r.width / 2 - tw / 2;
  x = Math.max(8, Math.min(x, window.innerWidth - tw - 8));
  let y = r.bottom + 8;
  if (y + th > window.innerHeight - 8) y = r.top - th - 8;
  if (y < 8) y = 8;
  tip.style.left = x + 'px';
  tip.style.top = y + 'px';
}

function hideCellTip(force) {
  if (!cellTipEl) return;
  if (cellTipPin && !force) return;
  cellTipEl.classList.remove('show', 'pin');
  cellTipCur = null;
  cellTipPin = false;
}

function setupCellTips() {
  [tableBodyEl].forEach(root => {
    root.addEventListener('mouseover', e => {
      if (cellTipPin) return;
      const t = e.target.closest('.is-clamped');
      if (t) showCellTip(t, false);
      else hideCellTip();
    });
    root.addEventListener('mouseleave', () => hideCellTip());
  });
  // 觸控／點擊：釘選顯示；再點同格或點其他處、Esc 關閉
  document.addEventListener('click', e => {
    const t = e.target.closest('.is-clamped');
    if (t && cellTipPin && cellTipCur === t) hideCellTip(true);
    else if (t) showCellTip(t, true);
    else hideCellTip(true);
  });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') hideCellTip(true);
  });
  tableWrapperEl.addEventListener('scroll', () => hideCellTip(true), { passive: true });
  window.addEventListener('resize', () => hideCellTip(true));
}

// 訪客點標題排序：依欄位切換升/降，再點同欄反轉方向
function handleSort(field) {
  if (sortState.field === field) {
    sortState.dir = sortState.dir === 'asc' ? 'desc' : 'asc';
  } else {
    sortState.field = field;
    sortState.dir = 'asc';
  }
  sortState.userTouched = true;
  saveSortMemory();
  renderTable();
}

// C：記住訪客最後的排序（localStorage，依活動區分）
function saveSortMemory() {
  if (!currentActivityId) return;
  const key = 'sort_mem_' + currentActivityId;
  try {
    localStorage.setItem(key, JSON.stringify({ field: sortState.field, dir: sortState.dir }));
  } catch (e) { /* localStorage 不可用時略過 */ }
}

function loadSortMemory() {
  if (!currentActivityId) return null;
  try {
    const raw = localStorage.getItem('sort_mem_' + currentActivityId);
    return raw ? JSON.parse(raw) : null;
  } catch (e) { return null; }
}

// 若訪客尚未手動排序：優先套用記憶的排序，其次後台設定的預設排序
function applyDefaultSortIfNeeded() {
  if (sortState.userTouched) return;
  const fields = currentData.fields || [];

  // C：記憶優先（訪客上次的選擇）
  const mem = loadSortMemory();
  if (mem && mem.field && fields.includes(mem.field)) {
    sortState = { field: mem.field, dir: mem.dir === 'desc' ? 'desc' : 'asc', userTouched: false };
    return;
  }

  const df = activityInfo?.defaultSortField || '';
  const dir = activityInfo?.defaultSortDir === 'desc' ? 'desc' : 'asc';
  if (df && fields.includes(df)) {
    sortState = { field: df, dir, userTouched: false };
  } else {
    sortState = { field: '', dir: 'asc', userTouched: false };
  }
}

function renderTableEmpty(msg) {
  emptyStateEl.textContent = msg;
  emptyStateEl.style.display = 'block';
  tableWrapperEl.style.display = 'none';
  tableHscrollEl.style.display = 'none';
  resultCountEl.textContent = '';
  currentData = { fields: [], rows: [] };
  btnExportCsv.style.display = 'none';
  btnPrintRoster.style.display = 'none';
  searchBarEl.style.display = 'none';
}

// 匯出目前分類（含關鍵字過濾）為 CSV，首列為標題（活動名稱＋分類名稱＋時間）
function exportCsv() {
  const { fields, rows } = currentData;
  const filteredRows = getFilteredRows();
  if (filteredRows.length === 0) {
    alert('目前沒有可匯出的資料');
    return;
  }
  const esc = v => {
    const s = v == null ? '' : String(v);
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  const actName = activityInfo?.name || '名冊';
  const catName = currentCategory || '全部';
  const now = new Date().toLocaleString('zh-TW', { hour12: false });
  const lines = [];
  // 標題列（活動名稱｜分類｜匯出時間）
  lines.push([esc(actName), esc(catName), esc(now)].join(','));
  lines.push('');
  lines.push(fields.map(esc).join(','));
  filteredRows.forEach(r => lines.push(r.map(esc).join(',')));
  const csv = '\uFEFF' + lines.join('\r\n'); // BOM 讓 Excel 正確辨識 UTF-8

  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const catPart = currentCategory ? `_${currentCategory}` : '_全部';
  a.href = url;
  a.download = `${actName}${catPart}.csv`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

// 列印名冊：開啟乾淨的列印視窗（有格線、標題），管理者可分批印各分類紙本或存 PDF
function printRoster() {
  const { fields, rows } = currentData;
  const filteredRows = getFilteredRows();
  if (filteredRows.length === 0) {
    alert('目前沒有可列印的資料');
    return;
  }
  const escHtml = v => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const actName = activityInfo?.name || '名冊';
  const catName = currentCategory || '全部';
  const now = new Date().toLocaleString('zh-TW', { hour12: false });

  const thead = '<thead><tr>' + fields.map(f => `<th>${escHtml(f)}</th>`).join('') + '</tr></thead>';
  const tbody = '<tbody>' + filteredRows.map(r =>
    '<tr>' + r.map(c => `<td>${escHtml(c)}</td>`).join('') + '</tr>'
  ).join('') + '</tbody>';

  // 不用 noopener：它會讓 window.open 回傳 null，導致無法寫入與列印
  const win = window.open('', '_blank');
  if (!win) { alert('請允許彈出視窗以列印名冊'); return; }
  win.document.write(`<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8">
<title>${escHtml(actName)} ${escHtml(catName)} 名冊</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { font-family: "Noto Sans TC", "Microsoft JhengHei", "PingFang TC", sans-serif; color: #222; padding: 24px; }
  @page { size: A4 landscape; margin: 12mm; }
  .print-head { margin-bottom: 12px; }
  .print-head h1 { font-size: 22px; margin-bottom: 4px; }
  .print-head .sub { font-size: 13px; color: #444; margin-bottom: 6px; }
  table { width: 100%; border-collapse: collapse; font-size: 11px; }
  th, td { border: 1px solid #444; padding: 4px 6px; text-align: left; vertical-align: top; word-break: break-all; }
  thead th { background: #f0efe9; position: sticky; top: 0; }
  thead { display: table-header-group; } /* 跨頁重複表頭 */
  tr { break-inside: avoid; }
  @media print {
    .no-print { display: none; }
    body { padding: 0; }
  }
</style></head><body>
  <div class="print-head">
    <h1>${escHtml(actName)}　${escHtml(catName)}名冊</h1>
    <div class="sub">匯出時間：${escHtml(now)}　｜　共 ${filteredRows.length} 筆</div>
  </div>
  <table>${thead}${tbody}</table>
  <div class="no-print" style="margin-top:14px; font-size:12px; color:#888;">
    提示：請在列印對話框選擇「另存為 PDF」即可輸出 PDF 檔；紙張建議選 A4 橫向。
  </div>
</body></html>`);
  win.document.close();
  win.focus();
  // 等字型/渲染穩定後再呼叫列印
  setTimeout(() => { try { win.print(); } catch (e) {} }, 250);
}

// 關鍵字篩選
function setupSearch() {
  let debounceTimer;
  searchInput.addEventListener('input', () => {
    clearTimeout(debounceTimer);
    // C：記憶搜尋字詞
    if (currentActivityId) {
      try { localStorage.setItem('search_mem_' + currentActivityId, searchInput.value); } catch (e) {}
    }
    debounceTimer = setTimeout(() => renderTable(), 120);
  });

  // 分類搜尋：只影響分類籤的本地顯示
  categorySelectEl.addEventListener('change', () => switchCategory(categorySelectEl.value));

  categorySearchInput.addEventListener('input', () => {
    categoryFilter = categorySearchInput.value;
    renderCategoryTabs();
  });
}

// C：還原訪客上次的搜尋字詞
function restoreSearchMemory() {
  if (!currentActivityId) return;
  try {
    const mem = localStorage.getItem('search_mem_' + currentActivityId);
    searchInput.value = mem || '';
  } catch (e) {}
}

// 關鍵字篩選 + 排序（renderTable 與 exportCsv 共用，確保 CSV 跟隨排序）
function getFilteredRows() {
  const keyword = searchInput.value.trim().toLowerCase();
  let rows = currentData.rows;
  if (keyword) {
    rows = rows.filter(row =>
      row.some(cell => String(cell).toLowerCase().includes(keyword))
    );
  }
  return sortRows(rows);
}

// 依目前排序狀態排序（使用自然排序：數字優先、中文依 locale 比較）
function sortRows(rows) {
  const { field, dir } = sortState;
  if (!field) return rows;
  const fields = currentData.fields || [];
  const idx = fields.indexOf(field);
  if (idx < 0) return rows;
  const factor = dir === 'desc' ? -1 : 1;
  const sorted = [...rows];
  sorted.sort((a, b) => {
    const va = a[idx];
    const vb = b[idx];
    const sa = va == null ? '' : String(va).trim();
    const sb = vb == null ? '' : String(vb).trim();
    // 兩者皆為數字字串 → 數值比較（避免 10 < 2）
    if (sa !== '' && sb !== '' && !isNaN(sa) && !isNaN(sb)) {
      return (Number(sa) - Number(sb)) * factor;
    }
    return sa.localeCompare(sb, 'zh-TW', { numeric: true }) * factor;
  });
  return sorted;
}

function updateLastUpdated(iso) {
  if (!iso) { lastUpdatedEl.textContent = ''; return; }
  const d = new Date(iso);
  lastUpdatedEl.textContent = `更新時間：${d.toLocaleString('zh-TW', { hour12: false })}`;
}

function showLoading(on) {
  tabsEl.style.opacity = on ? '0.6' : '1';
  tabsEl.style.pointerEvents = on ? 'none' : 'auto';
  searchInput.disabled = on;
}

function showError(msg) {
  emptyStateEl.textContent = msg;
  emptyStateEl.style.display = 'block';
  tableWrapperEl.style.display = 'none';
  tableHscrollEl.style.display = 'none';
  searchBarEl.style.display = 'none';
}

// Modal 事件
function setupModalEvents() {
  document.getElementById('pwdModalConfirm').addEventListener('click', confirmUnlock);
  document.getElementById('pwdModalCancel').addEventListener('click', () => pwdModal.close());
  document.getElementById('pwdModalClose').addEventListener('click', () => pwdModal.close());
  categoryPwdInput.addEventListener('keydown', e => e.key === 'Enter' && confirmUnlock());
  document.getElementById('keyModalConfirm').addEventListener('click', confirmActivityKey);
  document.getElementById('keyModalCancel').addEventListener('click', () => keyModal.close());
  document.getElementById('keyModalClose').addEventListener('click', () => keyModal.close());
  document.getElementById('activityKeyInput').addEventListener('keydown', e => e.key === 'Enter' && confirmActivityKey());
  btnCopyLink.addEventListener('click', copyCategoryLink);
  btnExportCsv.addEventListener('click', exportCsv);
btnPrintRoster.addEventListener('click', printRoster);
}

/* ===== 分享連結的秘密參數 =====
 * unitToken / key / pwd 放 URL fragment（# 之後）：fragment 不送到伺服器、
 * 不進 log，點連結免輸入的便利保留。舊版 ?key= 連結仍相容，讀到後立刻清掉。 */
function readLinkSecrets(search, hash) {
  const q = new URLSearchParams(search || '');
  const h = new URLSearchParams(String(hash || '').replace(/^#/, ''));
  const pick = k => h.get(k) || q.get(k) || '';
  return { pwd: pick('pwd'), key: pick('key'), unitToken: pick('unitToken') };
}
function shareUrl(path, query, secrets) {
  const q = new URLSearchParams();
  Object.entries(query || {}).forEach(([k, v]) => { if (v) q.set(k, v); });
  const h = new URLSearchParams();
  Object.entries(secrets || {}).forEach(([k, v]) => { if (v) h.set(k, v); });
  return path + '?' + q.toString() + (h.toString() ? '#' + h.toString() : '');
}
function scrubSecretsFromUrl() {
  const url = new URL(location.href);
  let changed = false;
  ['pwd', 'key', 'unitToken'].forEach(k => {
    if (url.searchParams.has(k)) { url.searchParams.delete(k); changed = true; }
  });
  if (url.hash) { url.hash = ''; changed = true; }
  if (changed) history.replaceState(null, '', url.toString());
}

// 統一 fetch 包裝：一律 POST，密碼與 token 放 body，不進 URL
async function fetchJSON(action, params = {}) {
  const body = new URLSearchParams();
  body.set('action', action);
  Object.entries(params).forEach(([k, v]) => {
    if (v !== undefined && v !== null && v !== '') body.set(k, v);
  });
  const resp = await fetch(CONFIG.GAS_URL, { method: 'POST', body });
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  return resp.json();
}

function showHint(el, msg, isError) {
  el.textContent = msg;
  el.className = 'hint' + (isError ? ' error' : ' success');
}

function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}

// 啟動
document.addEventListener('DOMContentLoaded', init);

/**
 * 分類查詢系統 - GAS 後端
 * 提供：活動列表、分類（區域/教室）過濾、分類密碼鎖、管理設定
 * 部署：Web App -> 執行身分「我」，存取權「任何人」
 *
 * 每個活動可設定：
 *  - categoryField：分類欄位（例如「區域」「教室」）
 *  - displayFields：顯示欄位（白名單）
 *  - protectedCategories：{ 分類名稱: 密碼 }，鎖住的分類需密碼才能查看
 */

const PROP_ACTIVITIES = 'ACTIVITIES_CONFIG';
const PROP_ADMIN_HASH = 'ADMIN_PWD_HASH';
const PROP_ADMIN_SALT = 'ADMIN_PWD_SALT';
const CACHE_PREFIX = 'CLASSIFIED_V2_DATA_';
const CACHE_TTL = 60; // 秒
const UNCLASSIFIED = '（未分類）'; // 分類欄位空白的列歸入此籤，人數才對得起來

/**
 * 主進入點（前端一律 POST：密碼與 token 放 body，不進 URL；
 * doGet 保留相容舊版前端）
 */
function doPost(e) {
  return doGet(e);
}
function doGet(e) {
  const action = e?.parameter?.action || 'listActivities';
  const token = e?.parameter?.token || '';

  let result;
  try {
    switch (action) {
      case 'listActivities':
        result = handleListActivities(e.parameter);
        break;
      case 'getActivityInfo':
        result = handleGetActivityInfo(e.parameter);
        break;
      case 'getList':
        result = handleGetList(e.parameter);
        break;
      case 'testConnection':
        result = handleTestConnection(e.parameter);
        break;
      case 'getCategoryValues':
        result = handleGetCategoryValues(e.parameter);
        break;
      case 'admin_login':
        result = handleAdminLogin(e.parameter);
        break;
      case 'unit_login':
        result = handleUnitLogin(e.parameter);
        break;
      case 'listUnitsPublic':
        result = handleListUnitsPublic(e.parameter);
        break;
      case 'getConfig':
        result = handleGetConfig(e.parameter);
        break;
      case 'saveActivity':
        result = handleSaveActivity(e.parameter);
        break;
      case 'deleteActivity':
        result = handleDeleteActivity(e.parameter);
        break;
      case 'changePassword':
        result = handleChangePassword(e.parameter);
        break;
      case 'createUnit':
        result = handleCreateUnit(e.parameter);
        break;
      case 'listUnits':
        result = handleListUnits(e.parameter);
        break;
      case 'deleteUnit':
        result = handleDeleteUnit(e.parameter);
        break;
      case 'setUnitPassword':
        result = handleSetUnitPassword(e.parameter);
        break;
      default:
        result = { ok: false, error: '未知的 action: ' + action };
    }
  } catch (err) {
    result = { ok: false, error: err.toString() };
  }

  return ContentService.createTextOutput(JSON.stringify(result))
    .setMimeType(ContentService.MimeType.JSON);
}

/**
 * 取得活動列表
 * - 無 unit 參數：只回傳「公開」活動（unit 為空），token 為全域 publicToken
 * - 有 unit 參數：需驗證 unitToken（單位專屬），回傳該單位活動
 */
function handleListActivities(params) {
  const index = getConfigIndex();
  const unitId = params.unit || '';
  const unitToken = params.unitToken || '';

  // 帶 act 的活動連結本身就是通行證：沒帶 unitToken 也能開該活動
  // （比照 volunteer-query；分類密碼與活動金鑰仍各自把關）。
  // 單位活動「列表」仍需 unitToken，只回傳連結指定的那一個活動；
  // 帶錯 unitToken 不放行。
  const actOnly = () => {
    if (!params.act) return null;
    const act = getActivityById(params.act);
    if (!act || !act.unit || act.hidden) return null;
    if (unitId && act.unit !== unitId) return null;
    const unit = getUnitById(act.unit);
    if (!unit) return null;
    return { ok: true, activities: [{ id: act.id, name: act.name }], publicToken: unit.token || '' };
  };

  if (!unitId) {
    const single = actOnly();
    if (single) return single;
    // 公開活動
    const activities = index.activityIds
      .map(id => getActivityById(id))
      .filter(a => a && !a.unit && !a.hidden)
      .map(a => ({ id: a.id, name: a.name }));
    return { ok: true, activities, publicToken: index.publicToken || '' };
  }

  // 單位活動：驗證單位專屬 token
  const unit = getUnitById(unitId);
  if (!unit) return { ok: false, error: '找不到該單位' };
  if (!unit.token || unit.token !== unitToken) {
    if (!unitToken) { const single = actOnly(); if (single) return single; }
    return { ok: false, code: 'NEED_UNIT_TOKEN', error: '單位 Token 驗證失敗' };
  }
  const activities = index.activityIds
    .map(id => getActivityById(id))
    .filter(a => a && a.unit === unitId && !a.hidden)
    .map(a => ({ id: a.id, name: a.name }));
  return { ok: true, activities, publicToken: unit.token || '' };
}

/**
 * 取得單一活動的資訊：顯示欄位、分類清單（含鎖定標記，但不含密碼）
 */
/**
 * 活動存取驗證：
 * 1. token 必須匹配（全域公開 token 或單位 token）
 * 2. 活動 accessKey 非空白時，key 必須相符（否則回傳 NEED_KEY）
 * 回傳 { ok, error, code, activity } 或拋出
 */
function authorizeActivity(params, activity) {
  // 已隱藏（過期場次）：舊連結也不能開，後台恢復顯示後才行
  if (activity.hidden) {
    return { ok: false, code: 'HIDDEN', error: '此活動已隱藏' };
  }
  const index = getConfigIndex();
  const token = params.token || '';
  const key = params.key || '';

  // token 驗證：全域 or 該單位 token
  const unitToken = activity.unit ? (getUnitById(activity.unit)?.token || '') : '';
  const validToken = activity.unit ? unitToken : (index.publicToken || '');
  if (validToken && token !== validToken) {
    return { ok: false, code: 'BAD_TOKEN', error: 'Token 驗證失敗' };
  }

  // 活動金鑰：accessKey 非空白時需 key 相符；空白則僅顯示隔離
  const accessKey = activity.accessKey || '';
  if (accessKey && key !== accessKey) {
    return { ok: false, code: 'NEED_KEY', error: '此活動需輸入存取金鑰' };
  }
  return { ok: true, activity };
}

function handleGetActivityInfo(params) {
  const actId = params.act;
  if (!actId) return { ok: false, error: '缺少活動 ID' };

  const activity = getActivityById(actId);
  if (!activity) return { ok: false, error: '找不到該活動' };

  const auth = authorizeActivity(params, activity);
  if (!auth.ok) return { ok: false, code: auth.code || undefined, error: auth.error };

  // 讀取試算表取得分類清單
  const data = readSpreadsheetData(activity);
  if (!data.ok) return data;

  const rawCategories = collectCategories(data.rawRows, activity.categoryField);
  const protectedSet = normalizeProtectedSet(activity);
  const categories = buildDisplayCategories(rawCategories, protectedSet, activity.categoryGroups || []);

  return {
    ok: true,
    activity: {
      id: activity.id,
      name: activity.name,
      categoryField: activity.categoryField || '',
      displayFields: activity.displayFields || [],
      defaultSortField: activity.defaultSortField || '',
      defaultSortDir: activity.defaultSortDir || 'asc',
      unit: activity.unit || '',
      recColWidths: computeRecColWidths(data.headers, data.rawRows, activity.displayFields || [])
    },
    categories: categories.map(c => ({
      name: c.name,
      count: c.count,
      locked: !!c.locked,
      isGroup: !!c.isGroup,
      members: c.members || []
    }))
  };
}

/**
 * 組合顯示用分類清單：
 * - 有 categoryGroups 時，成員分類隱藏，改以組合呈現
 *   （count 只計未鎖定成員，與點進去實際看到的筆數一致）
 * - 組合一律視為未鎖定（成員中的鎖定分類會在 getList 時排除，不洩漏資料）
 * - 組合名稱不得與任何原始分類相同：同名時該組合略過（避免查詢歧義）
 */
function buildDisplayCategories(rawCategories, protectedSet, groups) {
  const countByName = {};
  rawCategories.forEach(c => { countByName[c.name] = c.count; });
  const rawNames = new Set(rawCategories.map(c => c.name));

  const usedMembers = new Set();
  const validGroups = [];
  (Array.isArray(groups) ? groups : []).forEach(g => {
    if (!g || !g.name) return;
    const name = String(g.name).trim();
    if (!name || name === '全部' || name === UNCLASSIFIED || rawNames.has(name)) return;
    const members = (Array.isArray(g.members) ? g.members : [])
      .map(m => String(m).trim())
      .filter((m, i, arr) => m && arr.indexOf(m) === i && rawNames.has(m));
    if (!members.length) return;
    validGroups.push({ name, members });
    members.forEach(m => usedMembers.add(m));
  });

  const out = validGroups.map(g => ({
    name: g.name,
    count: g.members.reduce((sum, m) => sum + (protectedSet[m] ? 0 : (countByName[m] || 0)), 0),
    locked: false,
    isGroup: true,
    members: g.members
  }));

  rawCategories.forEach(c => {
    if (!usedMembers.has(c.name) && !validGroups.some(g => g.name === c.name)) {
      out.push({ name: c.name, count: c.count, locked: !!protectedSet[c.name], isGroup: false });
    }
  });

  out.sort((a, b) => a.name.localeCompare(b.name, 'zh-TW'));
  return out;
}

/**
 * 依實際填寫內容估算各顯示欄位的建議欄寬（px）
 * - 字寬估算：CJK/全形字元記 2 單位、其餘記 1 單位，1 單位 ≈ 7.5px
 * - 基準取「平均值」與「第 85 百分位」較大者：
 *   多數（85%）內容可單行顯示，少數離峰超長資料不影響推算，
 *   超出部分交由前端換行（上限 3 行）＋氣泡提示處理
 * - 同時考慮欄位標題長度：標題最多折兩行（ceil(標題單位/2)，標題上限 20 單位），
 *   避免「標題長、值很短」的欄位（如「11/15午餐」只有 1/0）被標題撐大佔版面；
 *   表頭 CSS 允許折行，折行後的標題需求以兩行估算
 * - 夾在 76–640px（與前端 COL_MIN/COL_MAX 一致）
 */
function estimateTextUnits(text) {
  let u = 0;
  for (const ch of String(text)) {
    u += ch.codePointAt(0) > 0x2E7F ? 2 : 1;
  }
  return u;
}

function computeRecColWidths(headers, rawRows, fields) {
  const UNIT_PX = 7.5;
  const PADDING_PX = 40;
  const MIN_W = 76;
  const MAX_W = 640;
  const rec = {};
  if (!fields || !fields.length) return rec;
  fields.forEach(f => {
    if (headers.indexOf(f) < 0) return;
    const lens = [];
    rawRows.forEach(row => {
      const v = row[f];
      if (v === null || v === undefined) return;
      const s = String(v).trim();
      if (s === '') return;
      lens.push(estimateTextUnits(s));
    });
    let base = 0;
    if (lens.length) {
      const sum = lens.reduce(function(acc, v) { return acc + v; }, 0);
      const avg = sum / lens.length;
      const sorted = lens.slice().sort(function(a, b) { return a - b; });
      const idx = Math.min(sorted.length - 1, Math.floor(sorted.length * 0.85));
      base = Math.max(avg, sorted[idx]);
    }
    const headerUnits = Math.min(estimateTextUnits(f), 20);
    const units = Math.max(base, Math.ceil(headerUnits / 2));
    rec[f] = Math.max(MIN_W, Math.min(MAX_W, Math.round(units * UNIT_PX + PADDING_PX)));
  });
  return rec;
}

/**
 * 分類值正規化：前後空白一律 trim（表單回應常見），空白歸入「（未分類）」。
 * 分類清單、單一分類查詢、「全部」排除鎖定列都用同一個判斷，
 * 避免清單看得到、點進去 0 筆，或鎖定列因空白對不上而漏出。
 */
function categoryValue(row, field) {
  const v = String(row[field] ?? '').trim();
  return v || UNCLASSIFIED;
}

/** 鎖定分類設定正規化：key trim、密碼轉字串、空密碼視同未鎖定 */
function normalizeProtectedSet(activity) {
  const out = {};
  const src = (activity && activity.protectedCategories) || {};
  Object.keys(src).forEach(k => {
    const name = String(k).trim();
    const pwd = src[k] == null ? '' : String(src[k]);
    if (name && pwd) out[name] = pwd;
  });
  return out;
}

/**
 * 依分類過濾列（純函式，供測試）：
 * - cat 為空（全部）：僅回傳未鎖定分類的列
 * - cat 命中組合且不是原始分類名：展開成員，鎖定成員一律排除
 * - cat 與原始分類同名時以原始分類為準（組合建立後試算表才新增同名分類，
 *   不可藉組合繞過該分類的密碼或查到別人的資料）
 * - cat 為鎖定分類且密碼不符：回 { needPwd: true }
 */
function filterCategoryRows(rows, activity, cat, pwd) {
  const field = activity.categoryField;
  const protectedSet = normalizeProtectedSet(activity);
  const name = String(cat || '').trim();

  if (!name) {
    return { rows: rows.filter(r => !protectedSet[categoryValue(r, field)]) };
  }

  const rawNames = new Set(rows.map(r => categoryValue(r, field)));
  const group = (activity.categoryGroups || []).find(g =>
    g && String(g.name || '').trim() === name);
  if (group && name !== '全部' && name !== UNCLASSIFIED && !rawNames.has(name)) {
    const memberSet = {};
    (group.members || []).forEach(m => {
      const member = String(m).trim();
      if (member && !protectedSet[member]) memberSet[member] = true;
    });
    return { rows: rows.filter(r => memberSet[categoryValue(r, field)]) };
  }

  if (protectedSet[name] && protectedSet[name] !== pwd) {
    return { needPwd: true, rows: [] };
  }
  return { rows: rows.filter(r => categoryValue(r, field) === name) };
}

/**
 * 取得指定活動的報名名單（依分類過濾 + 密碼驗證）
 * params: act, token, cat, pwd
 */
function handleGetList(params) {
  const actId = params.act;
  const cat = String(params.cat || '').trim();
  const pwd = params.pwd || '';

  if (!actId) return { ok: false, error: '缺少活動 ID' };

  const activity = getActivityById(actId);
  if (!activity) return { ok: false, error: '找不到該活動' };

  const auth = authorizeActivity(params, activity);
  if (!auth.ok) return { ok: false, code: auth.code, error: auth.error };

  const protectedSet = normalizeProtectedSet(activity);
  const isGroupName = (activity.categoryGroups || []).some(g =>
    g && String(g.name || '').trim() === cat);

  // 快取（key 含 cacheVersion，變更設定後世代遞增使舊快取失效）。
  // 組合名稱需先讀資料確認沒有同名原始分類，不走快取捷徑；
  // 鎖定分類先驗密碼才准讀快取，未解鎖者拿不到已解鎖的結果。
  const cacheKey = CACHE_PREFIX + actId + '_v' + (activity.cacheVersion || 0) + '_' + cat;
  const cache = CacheService.getScriptCache();
  if (!isGroupName) {
    if (cat && protectedSet[cat] && protectedSet[cat] !== pwd) {
      return { ok: false, code: 'NEED_PWD', error: '此分類已鎖定，需輸入正確密碼' };
    }
    const cached = cache.get(cacheKey);
    if (cached) return JSON.parse(cached);
  }

  const data = readSpreadsheetData(activity);
  if (!data.ok) return data;

  const filtered = filterCategoryRows(data.rawRows, activity, cat, pwd);
  if (filtered.needPwd) {
    return { ok: false, code: 'NEED_PWD', error: '此分類已鎖定，需輸入正確密碼' };
  }
  const rows = filtered.rows;

  // 只取白名單欄位（rawRows 為以欄位名為 key 的物件）
  const projected = rows.map(row => {
    return (activity.displayFields || []).map(f => {
      const i = data.headers.indexOf(f);
      return i >= 0 ? row[data.headers[i]] : null;
    });
  });

  const result = {
    ok: true,
    name: activity.name,
    fields: activity.displayFields || [],
    rows: projected,
    updatedAt: new Date().toISOString()
  };

  try {
    cache.put(cacheKey, JSON.stringify(result), CACHE_TTL);
  } catch (e) {
    // 資料過大（>100KB）無法寫入 CacheService 時略過，功能不受影響
  }
  return result;
}

/**
 * 後台權限驗證：回傳 { role: 'admin' } 或 { role: 'unit', unit }
 * 優先判別單位管理員（unit + unitPwd），其次總管理員（pwd）
 */
function resolveAdminAuth(params) {
  if (params.unit && params.unitPwd) {
    const unit = getUnitById(params.unit);
    if (unit && verifyUnitAdminPassword(unit, params.unitPwd)) {
      return { role: 'unit', unit };
    }
    return null;
  }
  if (verifyAdminPassword(params.pwd)) return { role: 'admin' };
  return null;
}

/**
 * 依指定工作表名稱取工作表：留空取第一個（預設），
 * 有指定就取指定的，找不到回 null（讓呼叫端報錯，不要默默讀錯表）
 */
function pickSheet(ss, sheetName) {
  const name = String(sheetName || '').trim();
  if (!name) return ss.getSheets()[0];
  return ss.getSheetByName(name);
}

/**
 * 測試試算表連線並回傳欄位清單（含分類欄位建議用下拉）
 */
function handleTestConnection(params) {
  const url = params.url;
  if (!resolveAdminAuth(params)) {
    return { ok: false, error: '管理密碼錯誤' };
  }
  if (!url) return { ok: false, error: '缺少試算表網址' };

  const sheetId = extractSheetId(url);
  if (!sheetId) return { ok: false, error: '無法從網址解析試算表 ID' };

  try {
    const ss = SpreadsheetApp.openById(sheetId);
    const sheet = pickSheet(ss, params.sheetName);
    if (!sheet) return { ok: false, error: '找不到指定工作表：' + String(params.sheetName).trim() };
    // 欄位名 trim 後回傳，與讀資料時的 headers 一致，選的欄位才對得上
    const headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0]
      .map(h => String(h).trim()).filter(h => h);
    // 同名表頭只列一次（讀資料時會合併同名欄，第一個有值者為準）
    const fields = headers.filter((h, i) => headers.indexOf(h) === i);
    return { ok: true, fields, sheetName: sheet.getName() };
  } catch (err) {
    const msg = err.toString();
    if (msg.includes('permission') || msg.includes('權限') || msg.includes('找不到')) {
      return { ok: false, error: '無法存取試算表，請確認已分享給 krad1985@gmail.com（編輯者或檢視者皆可）' };
    }
    return { ok: false, error: msg };
  }
}

/**
 * 取得分類欄位的唯一值（需管理權限）
 */
function handleGetCategoryValues(params) {
  if (!resolveAdminAuth(params)) {
    return { ok: false, error: '管理密碼錯誤' };
  }
  const url = params.url;
  const field = params.field;
  if (!url) return { ok: false, error: '缺少試算表網址' };
  if (!field) return { ok: false, error: '缺少分類欄位' };

  const sheetId = extractSheetId(url);
  if (!sheetId) return { ok: false, error: '無法從網址解析試算表 ID' };

  try {
    const ss = SpreadsheetApp.openById(sheetId);
    const sheet = pickSheet(ss, params.sheetName);
    if (!sheet) return { ok: false, error: '找不到指定工作表：' + String(params.sheetName).trim() };
    const lastRow = sheet.getLastRow();
    const lastCol = sheet.getLastColumn();
    if (lastRow < 2) return { ok: true, values: [] };

    const headers = sheet.getRange(1, 1, 1, lastCol).getValues()[0].map(h => String(h).trim());
    const target = String(field).trim();
    const cols = headers.map((h, i) => h === target ? i : -1).filter(i => i >= 0);
    if (!cols.length) return { ok: true, values: [] };

    // 同名欄位合併取值（與讀資料的 mergeRowValues 一致）
    const all = sheet.getRange(2, 1, lastRow - 1, lastCol).getValues();
    const data = all.map(row => {
      for (const i of cols) {
        if (String(row[i] ?? '').trim() !== '') return row[i];
      }
      return '';
    });
    const set = {};
    data.forEach(v => {
      const s = String(v).trim();
      set[s || UNCLASSIFIED] = true; // 空白也列出，後台才能鎖定／組合「（未分類）」
    });
    const values = Object.keys(set).sort((a, b) => a.localeCompare(b, 'zh-TW'));
    return { ok: true, values };
  } catch (err) {
    return { ok: false, error: err.toString() };
  }
}

/**
 * 管理員登入驗證（首次登入自動設定密碼）
 */
function handleAdminLogin(params) {
  const pwd = params.pwd || '';
  const storedHash = PropertiesService.getScriptProperties().getProperty(PROP_ADMIN_HASH);
  const storedSalt = PropertiesService.getScriptProperties().getProperty(PROP_ADMIN_SALT);

  if (!storedHash || !storedSalt) {
    const salt = generateSalt();
    const hash = hashPassword(pwd, salt);
    const props = PropertiesService.getScriptProperties();
    props.setProperty(PROP_ADMIN_HASH, hash);
    props.setProperty(PROP_ADMIN_SALT, salt);
    return { ok: true, firstTime: true, message: '首次登入，管理密碼已設定' };
  }

  const valid = verifyPassword(pwd, storedHash, storedSalt);
  return { ok: valid, firstTime: false };
}

/**
 * 單位管理員登入驗證
 */
function handleUnitLogin(params) {
  const unitId = params.unit || '';
  const pwd = params.pwd || '';
  if (!unitId) return { ok: false, error: '缺少單位 ID' };
  const unit = getUnitById(unitId);
  if (!unit) return { ok: false, error: '找不到該單位' };
  if (!verifyUnitAdminPassword(unit, pwd)) return { ok: false, error: '單位管理密碼錯誤' };
  return { ok: true, unit: { id: unit.id, name: unit.name, token: unit.token || '' } };
}

/**
 * 驗證單位管理員密碼
 */
function verifyUnitAdminPassword(unit, pwd) {
  if (!unit || !unit.adminHash || !unit.adminSalt) return false;
  return verifyPassword(pwd || '', unit.adminHash, unit.adminSalt);
}

/**
 * 取得設定（依權限）
 * - 總管理員：所有活動 + 所有單位 + 全域 publicToken
 * - 單位管理員：該單位活動（不洩漏其他單位）
 */
function handleGetConfig(params) {
  // 單位管理員優先（unitPwd 需配對 unit）
  if (params.unit && params.unitPwd) {
    const unit = getUnitById(params.unit);
    if (!unit) return { ok: false, error: '找不到該單位' };
    if (!verifyUnitAdminPassword(unit, params.unitPwd)) return { ok: false, error: '單位管理密碼錯誤' };
    const activities = getAllActivities().filter(a => a.unit === unit.id);
    return {
      ok: true,
      role: 'unit',
      unit: { id: unit.id, name: unit.name, token: unit.token || '' },
      config: { activities, units: [{ id: unit.id, name: unit.name, token: unit.token || '' }] }
    };
  }

  if (!verifyAdminPassword(params.pwd)) return { ok: false, error: '管理密碼錯誤' };

  const index = getConfigIndex();
  const units = index.units.map(id => getUnitById(id)).filter(u => u);
  const allActivities = getAllActivities();
  return {
    ok: true,
    role: 'admin',
    config: {
      activities: allActivities,
      units: units.map(u => ({
        id: u.id,
        name: u.name,
        token: u.token || '',
        activityCount: allActivities.filter(a => a.unit === u.id).length
      })),
      publicToken: index.publicToken || ''
    }
  };
}

/**
 * 建立單位（總管理員限定）
 * 單位管理員密碼由總管理員設定；產生單位專屬 token 供查詢頁隔離驗證
 */
function handleCreateUnit(params) {
  if (!verifyAdminPassword(params.pwd)) return { ok: false, error: '管理密碼錯誤' };
  const name = (params.name || '').trim();
  const unitAdminPwd = params.unitAdminPwd || '';
  if (!name) return { ok: false, error: '請輸入單位名稱' };
  if (unitAdminPwd.length < 6) return { ok: false, error: '單位管理密碼至少 6 碼' };

  const unitId = 'unit_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
  const salt = generateSalt();
  const unit = {
    id: unitId,
    name,
    adminHash: hashPassword(unitAdminPwd, salt),
    adminSalt: salt,
    token: generatePublicToken()
  };
  saveUnitRecord(unit);

  const index = getConfigIndex();
  index.units.push(unitId);
  saveConfigIndex(index);

  return { ok: true, id: unitId, name, token: unit.token };
}

/**
 * 公開列出單位（不需密碼）：供後台登入頁的下拉選單使用
 * 僅回傳 id/name，不含 token 等敏感資訊
 */
function handleListUnitsPublic(params) {
  const index = getConfigIndex();
  const units = index.units.map(id => getUnitById(id)).filter(u => u);
  return {
    ok: true,
    units: units.map(u => ({ id: u.id, name: u.name }))
  };
}

/**
 * 列出單位（總管理員限定）
 */
function handleListUnits(params) {
  if (!verifyAdminPassword(params.pwd)) return { ok: false, error: '管理密碼錯誤' };
  const index = getConfigIndex();
  const units = index.units.map(id => getUnitById(id)).filter(u => u);
  return {
    ok: true,
    units: units.map(u => ({ id: u.id, name: u.name, token: u.token || '', activityCount: getAllActivities().filter(a => a.unit === u.id).length }))
  };
}

/**
 * 刪除單位（總管理員限定）——僅允許刪除無活動的單位
 */
function handleDeleteUnit(params) {
  if (!verifyAdminPassword(params.pwd)) return { ok: false, error: '管理密碼錯誤' };
  const unitId = params.id;
  if (!unitId) return { ok: false, error: '缺少單位 ID' };
  const unit = getUnitById(unitId);
  if (!unit) return { ok: false, error: '找不到該單位' };

  const hasActivities = getAllActivities().some(a => a.unit === unitId);
  if (hasActivities) return { ok: false, error: '該單位尚有活動，請先刪除或移轉活動' };

  deleteUnitRecord(unitId);
  const index = getConfigIndex();
  index.units = index.units.filter(u => u !== unitId);
  saveConfigIndex(index);
  return { ok: true };
}

/**
 * 重設單位管理密碼（總管理員限定）
 */
function handleSetUnitPassword(params) {
  if (!verifyAdminPassword(params.pwd)) return { ok: false, error: '管理密碼錯誤' };
  const unitId = params.id;
  const newPwd = params.newPwd || '';
  if (!unitId) return { ok: false, error: '缺少單位 ID' };
  if (newPwd.length < 6) return { ok: false, error: '新密碼至少 6 碼' };

  const unit = getUnitById(unitId);
  if (!unit) return { ok: false, error: '找不到該單位' };

  const salt = generateSalt();
  unit.adminHash = hashPassword(newPwd, salt);
  unit.adminSalt = salt;
  saveUnitRecord(unit);
  return { ok: true };
}

/**
 * 清理分類組合設定：僅保留 {name, members[]} 結構，去空、去重、去無成員的組合。
 * - 組合名不可用保留字「全部」「（未分類）」
 * - 同一分類只能屬於一個組合（先出現的組合優先），避免同一人出現在兩個組合
 */
function sanitizeCategoryGroups(data) {
  const groups = Array.isArray(data.categoryGroups) ? data.categoryGroups : [];
  const out = [];
  const seen = {};
  const usedMembers = {};
  groups.forEach(g => {
    if (!g || typeof g.name !== 'string') return;
    const name = g.name.trim();
    if (!name || name === '全部' || name === UNCLASSIFIED || seen[name]) return;
    const members = (Array.isArray(g.members) ? g.members : [])
      .map(m => String(m).trim())
      .filter(m => m && !usedMembers[m]);
    // 去重（同一組合內重複列的成員）
    const uniq = members.filter((m, i, arr) => arr.indexOf(m) === i);
    if (!uniq.length) return;
    uniq.forEach(m => { usedMembers[m] = true; });
    out.push({ name, members: uniq });
    seen[name] = true;
  });
  data.categoryGroups = out;
}

/** 下一個快取世代：由後端依既有紀錄遞增，不信任前端傳來的值 */
function nextCacheVersion(existing) {
  return ((existing && existing.cacheVersion) || 0) + 1;
}

/**
 * 寫入活動設定（新增或更新）。
 * 分類密碼的生成與解除都只是前端編輯狀態，按儲存時隨整包設定一次寫入，
 * 不再有「生成立即生效、解除等儲存」的不一致，也減少寫入次數。
 */
function persistActivity(activityData, existing) {
  // 隱藏狀態：編輯表單沒帶 hidden 時保留原狀態，避免編輯一次就被取消隱藏
  activityData.hidden = activityData.hidden === undefined
    ? !!(existing && existing.hidden)
    : !!activityData.hidden;
  activityData.protectedCategories = normalizeProtectedSet(activityData);
  sanitizeCategoryGroups(activityData);
  activityData.cacheVersion = nextCacheVersion(existing);
  if (!activityData.id) {
    activityData.id = 'act_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
    saveActivityRecord(activityData);
    const index = getConfigIndex();
    index.activityIds.push(activityData.id);
    saveConfigIndex(index);
  } else {
    saveActivityRecord(activityData);
  }
  return { ok: true, id: activityData.id };
}

/**
 * 儲存/更新活動設定
 * - 總管理員：可設任意 unit / 金鑰
 * - 單位管理員：僅能存取自己單位的活動；unit 鎖定為自己的單位
 */
function handleSaveActivity(params) {
  // 單位管理員優先
  if (params.unit && params.unitPwd) {
    const unit = getUnitById(params.unit);
    if (!unit) return { ok: false, error: '找不到該單位' };
    if (!verifyUnitAdminPassword(unit, params.unitPwd)) return { ok: false, error: '單位管理密碼錯誤' };

    const activityData = JSON.parse(params.data || '{}');
    // 鎖定 unit 為自己的單位
    activityData.unit = unit.id;
    if (!activityData.id) return persistActivity(activityData, null);
    // 更新：確保編輯的是自己單位的活動
    const existing = getActivityById(activityData.id);
    if (!existing) return { ok: false, error: '找不到該活動' };
    if (existing.unit !== unit.id) return { ok: false, error: '不可編輯其他單位的活動' };
    return persistActivity(activityData, existing);
  }

  if (!verifyAdminPassword(params.pwd)) return { ok: false, error: '管理密碼錯誤' };

  const activityData = JSON.parse(params.data || '{}');
  const existing = activityData.id ? getActivityById(activityData.id) : null;
  return persistActivity(activityData, existing);
}

/**
 * 刪除活動
 * - 總管理員：可刪任何
 * - 單位管理員：僅能刪自己單位的活動
 */
function handleDeleteActivity(params) {
  if (params.unit && params.unitPwd) {
    const unit = getUnitById(params.unit);
    if (!unit) return { ok: false, error: '找不到該單位' };
    if (!verifyUnitAdminPassword(unit, params.unitPwd)) return { ok: false, error: '單位管理密碼錯誤' };

    const id = params.id;
    if (!id) return { ok: false, error: '缺少活動 ID' };
    const existing = getActivityById(id);
    if (!existing) return { ok: false, error: '找不到該活動' };
    if (existing.unit !== unit.id) return { ok: false, error: '不可刪除其他單位的活動' };

    deleteActivityRecord(id);
    const index = getConfigIndex();
    index.activityIds = index.activityIds.filter(a => a !== id);
    saveConfigIndex(index);
    return { ok: true };
  }

  if (!verifyAdminPassword(params.pwd)) return { ok: false, error: '管理密碼錯誤' };

  const id = params.id;
  if (!id) return { ok: false, error: '缺少活動 ID' };

  deleteActivityRecord(id);
  const index = getConfigIndex();
  index.activityIds = index.activityIds.filter(a => a !== id);
  saveConfigIndex(index);
  return { ok: true };
}

/**
 * 變更管理密碼（需舊密碼）
 */
function handleChangePassword(params) {
  if (!verifyAdminPassword(params.oldPwd)) return { ok: false, error: '舊密碼錯誤' };

  const newPwd = params.newPwd || '';
  if (newPwd.length < 6) return { ok: false, error: '新密碼至少 6 碼' };

  const salt = generateSalt();
  const hash = hashPassword(newPwd, salt);
  const props = PropertiesService.getScriptProperties();
  props.setProperty(PROP_ADMIN_HASH, hash);
  props.setProperty(PROP_ADMIN_SALT, salt);
  return { ok: true };
}

/* ===== 內部工具函式 ===== */

// 分 key 儲存架構：
//   ACTIVITIES_INDEX  → { publicToken, units: [unitId], activityIds: [actId] }   (索引，很小)
//   ACT_<id>          → 單一活動完整設定（欄位/分類鎖/金鑰/unit）
//   UNIT_<id>         → 單一單位：{ id, name, adminHash, adminSalt }
// 避免單一 Script Property 超過 9KB / 總量 500KB，且讀寫只動到單一活動

function getConfigIndex() {
  const props = PropertiesService.getScriptProperties();
  const json = props.getProperty(PROP_ACTIVITIES);
  if (json) {
    // 舊格式（單一 property 存整個 config）→ 遷移為分 key 儲存
    try {
      const legacy = JSON.parse(json);
      if (legacy.activities || legacy.publicToken) {
        const index = { publicToken: legacy.publicToken || '', units: [], activityIds: [] };
        (legacy.activities || []).forEach(a => {
          if (a.id) {
            props.setProperty('ACT_' + a.id, JSON.stringify(a));
            index.activityIds.push(a.id);
          }
        });
        // 移除舊 property，避免重複遷移
        props.deleteProperty(PROP_ACTIVITIES);
        props.setProperty('ACTIVITIES_INDEX', JSON.stringify(index));
        return index;
      }
    } catch (e) {
      // 忽略解析錯誤，走新結構
    }
  }
  const idxJson = props.getProperty('ACTIVITIES_INDEX');
  if (idxJson) {
    try { return JSON.parse(idxJson); } catch (e) { /* 破損則重建 */ }
  }
  return { publicToken: generatePublicToken(), units: [], activityIds: [] };
}

function saveConfigIndex(index) {
  const props = PropertiesService.getScriptProperties();
  props.setProperty('ACTIVITIES_INDEX', JSON.stringify(index));
}

function getActivityById(actId) {
  const props = PropertiesService.getScriptProperties();
  const json = props.getProperty('ACT_' + actId);
  if (!json) return null;
  try { return JSON.parse(json); } catch (e) { return null; }
}

function saveActivityRecord(act) {
  const props = PropertiesService.getScriptProperties();
  props.setProperty('ACT_' + act.id, JSON.stringify(act));
}

function deleteActivityRecord(actId) {
  const props = PropertiesService.getScriptProperties();
  props.deleteProperty('ACT_' + actId);
}

function getUnitById(unitId) {
  const props = PropertiesService.getScriptProperties();
  const json = props.getProperty('UNIT_' + unitId);
  if (!json) return null;
  try { return JSON.parse(json); } catch (e) { return null; }
}

function saveUnitRecord(unit) {
  const props = PropertiesService.getScriptProperties();
  props.setProperty('UNIT_' + unit.id, JSON.stringify(unit));
}

function deleteUnitRecord(unitId) {
  const props = PropertiesService.getScriptProperties();
  props.deleteProperty('UNIT_' + unitId);
}

// 取得所有活動（依索引）
function getAllActivities() {
  const index = getConfigIndex();
  return index.activityIds
    .map(id => getActivityById(id))
    .filter(a => a);
}

// 向後相容：listActivities 需回傳 { ok, activities, publicToken }
function getActivitiesConfig() {
  const index = getConfigIndex();
  return {
    activities: getAllActivities(),
    publicToken: index.publicToken,
    units: index.units.map(id => getUnitById(id)).filter(u => u)
  };
}

function saveActivitiesConfig(config) {
  // 向後相容寫入：拆解為分 key 儲存
  const index = getConfigIndex();
  const newIds = [];
  (config.activities || []).forEach(a => {
    if (!a.id) return;
    saveActivityRecord(a);
    newIds.push(a.id);
  });
  index.activityIds = newIds;
  if (config.publicToken) index.publicToken = config.publicToken;
  // units
  const unitIds = [];
  (config.units || []).forEach(u => {
    if (!u.id) return;
    saveUnitRecord(u);
    unitIds.push(u.id);
  });
  index.units = unitIds;
  saveConfigIndex(index);
}

function generatePublicToken() {
  return 'pub_' + Math.random().toString(36).slice(2) + Date.now().toString(36);
}

function verifyAdminPassword(pwd) {
  const props = PropertiesService.getScriptProperties();
  const hash = props.getProperty(PROP_ADMIN_HASH);
  const salt = props.getProperty(PROP_ADMIN_SALT);
  if (!hash || !salt) return false;
  return verifyPassword(pwd, hash, salt);
}

function hashPassword(pwd, salt) {
  const input = pwd + ':' + salt;
  const digest = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, input);
  return bytesToHex(digest);
}

function verifyPassword(pwd, hash, salt) {
  return hashPassword(pwd, salt) === hash;
}

function generateSalt() {
  const bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, Math.random().toString(36) + Date.now());
  return bytesToHex(bytes).slice(0, 16);
}

function bytesToHex(bytes) {
  return bytes.map(b => ('0' + (b & 0xFF).toString(16)).slice(-2)).join('');
}

function extractSheetId(url) {
  const m = url.match(/\/d\/([a-zA-Z0-9-_]+)/);
  return m ? m[1] : null;
}

/** 暫時函式：預設管理密碼為 cyccadmin */
function setDefaultAdminPassword() {
  const pwd = 'cyccadmin';
  const salt = generateSalt();
  const hash = hashPassword(pwd, salt);
  const props = PropertiesService.getScriptProperties();
  props.setProperty(PROP_ADMIN_HASH, hash);
  props.setProperty(PROP_ADMIN_SALT, salt);
  return '管理密碼已設定為 cyccadmin';
}

/**
 * 把一列資料依表頭組成物件。同名表頭（試算表常見兩個「姓名」欄，
 * 一欄有資料、一欄是空的範本欄）以第一個有值者為準，
 * 不要讓後面的空欄把前面的資料蓋掉，導致姓名整欄空白。
 */
function mergeRowValues(headers, row) {
  const obj = {};
  headers.forEach((h, i) => {
    if (!h) return;
    const v = row[i];
    const cur = obj[h];
    const curEmpty = cur === undefined || cur === null || String(cur).trim() === '';
    const vEmpty = v === null || v === undefined || String(v).trim() === '';
    if (curEmpty && !vEmpty) obj[h] = v;
    else if (cur === undefined) obj[h] = v;
  });
  return obj;
}

/**
 * 讀取試算表，回傳 headers 與 rawRows（所有列、原始欄位）
 */
function readSpreadsheetData(activity) {
  try {
    const ss = SpreadsheetApp.openById(activity.sheetId);
    let sheet;
    if (activity.sheetName) {
      sheet = ss.getSheetByName(activity.sheetName);
      if (!sheet) return { ok: false, error: '找不到指定工作表：' + activity.sheetName };
    } else {
      sheet = ss.getSheets()[0];
    }

    const lastRow = sheet.getLastRow();
    if (lastRow < 2) return { ok: true, headers: [], rawRows: [] };

    const lastCol = sheet.getLastColumn();
    const headers = sheet.getRange(1, 1, 1, lastCol).getValues()[0].map(h => String(h).trim());
    const data = sheet.getRange(2, 1, lastRow - 1, lastCol).getValues();

    const rawRows = data
      .filter(row => row.some(cell => String(cell).trim() !== '')) // 略過全空白列
      .map(row => mergeRowValues(headers, row));

    return { ok: true, headers, rawRows };
  } catch (err) {
    return { ok: false, error: err.toString() };
  }
}

/**
 * 收集某欄位的所有唯一值與數量
 */
function collectCategories(rows, field) {
  const map = {};
  rows.forEach(r => {
    const v = categoryValue(r, field);
    map[v] = (map[v] || 0) + 1;
  });
  return Object.entries(map).map(([name, count]) => ({ name, count }))
    .sort((a, b) => a.name.localeCompare(b.name, 'zh-TW'));
}

// 分類鎖定／組合／連結的單元測試：node --test tests/protection.test.js
// 直接載入 gas/Code.js 與 js/app.js（頂層只有常數與函式定義，不會呼叫 GAS 服務）
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const code = fs.readFileSync(path.join(__dirname, '..', 'gas', 'Code.js'), 'utf8');

const gasProps = {
  ACTIVITIES_INDEX: JSON.stringify({ publicToken: 'pub-tok', units: ['u1'], activityIds: ['a1', 'a2', 'a3', 'a4'] }),
  ACT_a1: JSON.stringify({ id: 'a1', name: '單位活動', unit: 'u1' }),
  ACT_a2: JSON.stringify({ id: 'a2', name: '一般活動' }),
  ACT_a3: JSON.stringify({ id: 'a3', name: '已隱藏單位活動', unit: 'u1', hidden: true }),
  ACT_a4: JSON.stringify({ id: 'a4', name: '已隱藏公開活動', hidden: true }),
  UNIT_u1: JSON.stringify({ id: 'u1', name: '嘉義分苑', token: 'unit-tok' }),
};
const sandbox = {
  PropertiesService: { getScriptProperties: () => ({ getProperty: k => gasProps[k] || null }) },
};
vm.createContext(sandbox);
vm.runInContext(code + '\n;globalThis.__exports = { handleListActivities, authorizeActivity, collectCategories, buildDisplayCategories, filterCategoryRows, sanitizeCategoryGroups, nextCacheVersion, mergeRowValues, UNCLASSIFIED };', sandbox);
const { handleListActivities, authorizeActivity, collectCategories, buildDisplayCategories, filterCategoryRows, sanitizeCategoryGroups, nextCacheVersion, mergeRowValues } = sandbox.__exports;

/* ===== act 連結免 unitToken（比照 volunteer-query） ===== */

test('act＋unit 連結沒帶 unitToken：只回該活動', () => {
  const r = handleListActivities({ act: 'a1', unit: 'u1' });
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual(Array.from(r.activities, a => a.id), ['a1']);
  assert.strictEqual(r.publicToken, 'unit-tok');
});

test('只有 act 連結（單位活動）：也能開', () => {
  const r = handleListActivities({ act: 'a1' });
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual(Array.from(r.activities, a => a.id), ['a1']);
});

test('單位列表沒帶 token 仍擋下', () => {
  const r = handleListActivities({ unit: 'u1' });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.code, 'NEED_UNIT_TOKEN');
});

test('帶錯誤 unitToken 不放行（不走 act 後門）', () => {
  const r = handleListActivities({ act: 'a1', unit: 'u1', unitToken: 'wrong' });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.code, 'NEED_UNIT_TOKEN');
});

test('act 不屬於該單位時不放行', () => {
  const r = handleListActivities({ act: 'a1', unit: 'other' });
  assert.strictEqual(r.ok, false);
});

test('一般活動列表不含單位活動', () => {
  const r = handleListActivities({});
  assert.deepStrictEqual(Array.from(r.activities, a => a.id), ['a2']);
});

/* ===== 隱藏活動（過期場次）：列表不出現、舊連結仍可開 ===== */

test('公開列表不含已隱藏活動', () => {
  const r = handleListActivities({});
  assert.ok(!Array.from(r.activities, a => a.id).includes('a4'));
});

test('單位列表不含已隱藏活動', () => {
  const r = handleListActivities({ unit: 'u1', unitToken: 'unit-tok' });
  assert.deepStrictEqual(Array.from(r.activities, a => a.id), ['a1']);
});

test('已隱藏活動的 act 連結仍可開（只從列表隱藏）', () => {
  const r = handleListActivities({ act: 'a3', unit: 'u1' });
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual(Array.from(r.activities, a => a.id), ['a3']);
});

test('authorizeActivity 放行已隱藏活動（舊連結帶正確 token 可開）', () => {
  const r = authorizeActivity({ token: 'unit-tok' }, { id: 'a3', unit: 'u1', hidden: true });
  assert.strictEqual(r.ok, true);
});

/* ===== 分類 trim 與未分類 ===== */

const rows = [
  { 教室: '嘉義教室', 姓名: '甲' },
  { 教室: ' 嘉義教室 ', 姓名: '乙' }, // 表單回應帶前後空白
  { 教室: '民雄教室', 姓名: '丙' },
  { 教室: '', 姓名: '丁' },
  { 教室: '   ', 姓名: '戊' },
];
const activity = {
  categoryField: '教室',
  protectedCategories: { 民雄教室: 'pwd1' },
  categoryGroups: [],
};
const names = r => Array.from(r.rows, x => x.姓名);

test('分類清單 trim 後合併，空白歸入未分類', () => {
  const cats = collectCategories(rows, '教室');
  const byName = Object.fromEntries(Array.from(cats, c => [c.name, c.count]));
  assert.deepStrictEqual(byName, { 嘉義教室: 2, 民雄教室: 1, '（未分類）': 2 });
});

test('查單一分類：帶空白的列也查得到', () => {
  assert.deepStrictEqual(names(filterCategoryRows(rows, activity, '嘉義教室', '')), ['甲', '乙']);
});

test('查全部：鎖定分類的列被排除（含帶空白的鎖定列）', () => {
  const r = filterCategoryRows(rows, activity, '', '');
  assert.deepStrictEqual(names(r), ['甲', '乙', '丁', '戊']);
});

test('查未分類：空白列都進來', () => {
  assert.deepStrictEqual(names(filterCategoryRows(rows, activity, '（未分類）', '')), ['丁', '戊']);
});

test('鎖定分類密碼錯誤：needPwd；正確：看得到', () => {
  assert.strictEqual(filterCategoryRows(rows, activity, '民雄教室', 'wrong').needPwd, true);
  assert.deepStrictEqual(names(filterCategoryRows(rows, activity, '民雄教室', 'pwd1')), ['丙']);
});

/* ===== 分類組合 ===== */

const groupActivity = {
  categoryField: '教室',
  protectedCategories: { 民雄教室: 'pwd1' },
  categoryGroups: [{ name: '其他教室', members: ['民雄教室', '（未分類）'] }],
};

test('組合展開時鎖定成員被排除', () => {
  assert.deepStrictEqual(names(filterCategoryRows(rows, groupActivity, '其他教室', '')), ['丁', '戊']);
});

test('組合顯示人數只計未鎖定成員', () => {
  const cats = buildDisplayCategories(collectCategories(rows, '教室'),
    { 民雄教室: 'pwd1' }, groupActivity.categoryGroups);
  const group = Array.from(cats).find(c => c.name === '其他教室');
  assert.strictEqual(group.count, 2); // 未分類 2 人，鎖定的民雄 1 人不計
});

test('組合名與原始分類同名時以原始分類為準（不繞過密碼）', () => {
  const clash = {
    categoryField: '教室',
    protectedCategories: { 民雄教室: 'pwd1' },
    categoryGroups: [{ name: '民雄教室', members: ['嘉義教室'] }],
  };
  assert.strictEqual(filterCategoryRows(rows, clash, '民雄教室', '').needPwd, true);
  assert.deepStrictEqual(names(filterCategoryRows(rows, clash, '民雄教室', 'pwd1')), ['丙']);
});

test('sanitize：保留字組合名剔除、成員跨組合去重', () => {
  const data = {
    categoryGroups: [
      { name: '全部', members: ['嘉義教室'] },
      { name: '（未分類）', members: ['嘉義教室'] },
      { name: '組合甲', members: ['嘉義教室', '民雄教室'] },
      { name: '組合乙', members: ['民雄教室', '大林教室'] },
    ],
  };
  sanitizeCategoryGroups(data);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(data.categoryGroups)), [
    { name: '組合甲', members: ['嘉義教室', '民雄教室'] },
    { name: '組合乙', members: ['大林教室'] },
  ]);
});

/* ===== cacheVersion ===== */

test('cacheVersion 由既有紀錄遞增', () => {
  assert.strictEqual(nextCacheVersion(null), 1);
  assert.strictEqual(nextCacheVersion({}), 1);
  assert.strictEqual(nextCacheVersion({ cacheVersion: 7 }), 8);
});

/* ===== 分享連結秘密參數（fragment） ===== */

const appCode = fs.readFileSync(path.join(__dirname, '..', 'js', 'app.js'), 'utf8');
const stubEl = () => ({ style: {}, addEventListener: () => {}, classList: { add() {}, remove() {}, toggle() {} } });
const appSandbox = {
  document: { getElementById: stubEl, addEventListener: () => {} },
  window: { matchMedia: () => ({ matches: false, addEventListener: () => {} }) },
  localStorage: { getItem: () => null, setItem: () => {} },
  URLSearchParams,
  URL,
};
vm.createContext(appSandbox);
vm.runInContext(appCode + '\n;globalThis.__app = { readLinkSecrets, shareUrl };', appSandbox);
const { readLinkSecrets, shareUrl } = appSandbox.__app;

test('秘密參數優先讀 fragment', () => {
  const s = readLinkSecrets('?act=a1&key=old', '#key=new&unitToken=t1');
  assert.strictEqual(s.key, 'new');
  assert.strictEqual(s.unitToken, 't1');
});

test('舊版 ?key= 連結仍相容', () => {
  const s = readLinkSecrets('?act=a1&key=legacy&unitToken=t0', '');
  assert.strictEqual(s.key, 'legacy');
  assert.strictEqual(s.unitToken, 't0');
});

test('shareUrl 把秘密放 fragment、一般參數放 query', () => {
  const url = shareUrl('index.html', { act: 'a1', cat: '嘉義教室', unit: 'u1' }, { unitToken: 't 1', key: '' });
  assert.ok(url.startsWith('index.html?'));
  const [beforeHash, hash] = url.split('#');
  assert.ok(!beforeHash.includes('unitToken'));
  assert.strictEqual(new URLSearchParams(hash).get('unitToken'), 't 1');
  assert.strictEqual(new URLSearchParams(beforeHash.split('?')[1]).get('cat'), '嘉義教室');
});

/* ===== 同名表頭合併（姓名欄被空欄覆蓋的修正） ===== */

test('同名表頭：後面的空欄不覆蓋前面的資料', () => {
  const obj = mergeRowValues(['姓名', '母班', '姓名'], ['王小明', '嘉23宗001', '']);
  assert.strictEqual(obj['姓名'], '王小明');
});

test('同名表頭：前面空、後面有值時取後面', () => {
  const obj = mergeRowValues(['姓名', '母班', '姓名'], ['', '嘉23宗001', '王小明']);
  assert.strictEqual(obj['姓名'], '王小明');
});

test('同名表頭：兩欄都有值時取第一個', () => {
  const obj = mergeRowValues(['姓名', '姓名'], ['王小明', '陳小華']);
  assert.strictEqual(obj['姓名'], '王小明');
});

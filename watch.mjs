#!/usr/bin/env node
/**
 * رجّعه — مراقبة الإعلانات
 * بيشتغل من GitHub Actions كل ٣ ساعات.
 * من غير أي حساب مستخدم، ومن غير أي كوكيز، ومن غير أي API مدفوع.
 *
 * المصادر:
 *  - opensooq (السوق المفتوح): بحث في قسم الموبايلات داخل المحافظة، بيانات JSON-LD من الصفحة.
 *  - dubizzle (أوليكس مصر بقت دوبيزل): محاولة قراءة صفحة البحث — بتتحجب بـ Cloudflare غالبًا.
 *  - facebook marketplace: محاولة قراءة صفحة بحث الزائر — بتطلب تسجيل دخول.
 *
 * لو مصدر رجّع حجب أو صفحة تحقق، بنسجّله في اللوج وبنكمّل. مفيش أي محاولة لفّ على الحجب.
 */

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
const OUT = 'ads.json';
const CONFIG = 'watch.json';

const GOV = {
  cairo: 'القاهرة',
  giza: 'الجيزة',
  alexandria: 'الإسكندرية',
  qalyubia: 'القليوبية',
  dakahlia: 'الدقهلية',
  sharqia: 'الشرقية',
  gharbia: 'الغربية',
  monufia: 'المنوفية',
  beheira: 'البحيرة',
  minya: 'المنيا',
  asyut: 'أسيوط',
  sohag: 'سوهاج',
  qena: 'قنا',
  luxor: 'الأقصر',
  aswan: 'أسوان',
  redsea: 'البحر الأحمر',
  portsaid: 'بورسعيد',
  suez: 'السويس',
  ismailia: 'الإسماعيلية',
  faiyum: 'الفيوم',
  benisuef: 'بني سويف',
  damietta: 'دمياط',
  kafrelsheikh: 'كفر الشيخ',
  matrouh: 'مطروح',
  northsinai: 'شمال سيناء',
  southsinai: 'جنوب سيناء',
  newvalley: 'الوادي الجديد'
};

const BLOCK_MARKERS = [
  'just a moment', 'security check', 'attention required', 'cf-challenge',
  'checking your browser', 'captcha', 'unusual traffic', 'access denied',
  'log in to facebook', 'login to facebook', 'تسجيل الدخول إلى فيسبوك'
];

const now = new Date();
const iso = now.toISOString();

function log(...a) { console.log('[watch]', ...a); }

async function get(url, { timeout = 25000 } = {}) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeout);
  try {
    const res = await fetch(url, {
      redirect: 'follow',
      signal: ctrl.signal,
      headers: {
        'user-agent': UA,
        'accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'accept-language': 'ar-EG,ar;q=0.9,en;q=0.8',
        'cache-control': 'no-cache'
      }
    });
    const body = await res.text();
    return { status: res.status, url: res.url, body };
  } finally {
    clearTimeout(t);
  }
}

function looksBlocked(status, body, finalUrl) {
  if (status === 403 || status === 429 || status === 503) return `HTTP ${status}`;
  const low = body.slice(0, 200000).toLowerCase();
  for (const m of BLOCK_MARKERS) if (low.includes(m)) return `صفحة تحقق/حجب (${m})`;
  if (/\/login\b|\/checkpoint\b/.test(finalUrl) && /facebook/.test(finalUrl)) return 'تحويل لتسجيل الدخول';
  return null;
}

function findItemLists(node, acc = []) {
  if (!node || typeof node !== 'object') return acc;
  if (Array.isArray(node)) { for (const n of node) findItemLists(n, acc); return acc; }
  if (node['@type'] === 'ItemList' && Array.isArray(node.itemListElement)) acc.push(node);
  for (const k of Object.keys(node)) findItemLists(node[k], acc);
  return acc;
}

function clean(s) {
  return String(s || '').replace(/\*+/g, '').replace(/\s+/g, ' ').trim();
}

function parseLdJson(html) {
  const out = [];
  const re = /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(html))) {
    try {
      const data = JSON.parse(m[1].trim());
      out.push(...findItemLists(data));
    } catch { /* تجاهل أي بلوك مش JSON صالح */ }
  }
  return out;
}

/* ---------------- sources ---------------- */

async function sourceOpenSooq(query, govSlug) {
  const city = GOV[govSlug] || '';
  const path = city
    ? `/ar/${encodeURIComponent(city)}/${encodeURIComponent('موبايل-تابلت')}`
    : `/ar/${encodeURIComponent('موبايل-تابلت')}`;

  const ads = [];
  const seen = new Set();
  let blockedNote = null;
  let pagesRead = 0;

  for (let page = 1; page <= 3; page++) {
    const url = `https://eg.opensooq.com${path}?searchTerm=${encodeURIComponent(query)}&search=true${page > 1 ? '&page=' + page : ''}`;
    let r;
    try { r = await get(url); } catch (e) { break; }
    const blocked = looksBlocked(r.status, r.body, r.url);
    if (blocked) { blockedNote = blocked; break; }
    if (r.status !== 200) break;
    pagesRead++;
    const lists = parseLdJson(r.body);
    let added = 0;
    for (const list of lists) {
      for (const el of list.itemListElement) {
        const it = el && (el.item || el);
        if (!it || !it.url || !it.name) continue;
        const idMatch = String(it.url).match(/(\d{5,})/);
        if (!idMatch || seen.has(idMatch[1])) continue;
        seen.add(idMatch[1]);
        added++;
        ads.push({
          id: `opensooq:${idMatch[1]}`,
          source: 'opensooq',
          sourceName: 'السوق المفتوح',
          title: clean(it.name),
          price: it.offers && it.offers.price ? Number(it.offers.price) : null,
          currency: (it.offers && it.offers.priceCurrency) || 'EGP',
          url: it.url,
          image: (it.image && it.image.url) || '',
          query
        });
      }
    }
    if (!added) break; // مفيش صفحة تانية
  }

  if (blockedNote) return { status: 'blocked', note: blockedNote, ads: [], scanned: ads.length };
  const matched = ads.filter(a => modelMatch(a.title, query));
  const note = matched.length
    ? ''
    : `اتقرأ ${ads.length} إعلان في قسم الموبايلات ومفيش تطابق للموديل ده (التغطية جزئية)`;
  return { status: matched.length ? 'ok' : 'empty', note, ads: matched, scanned: ads.length };
}

async function sourceDubizzle(query) {
  const url = `https://www.dubizzle.com.eg/en/items/q-${encodeURIComponent(query)}`;
  const r = await get(url);
  const blocked = looksBlocked(r.status, r.body, r.url);
  if (blocked) return { status: 'blocked', note: blocked, ads: [] };
  if (r.status !== 200) return { status: 'error', note: `HTTP ${r.status}`, ads: [] };
  // لو الصفحة اتقرأت فعلًا، بنحاول نطلّع الإعلانات من روابطها
  const ads = [];
  const re = /href="(\/en\/[^"]*?-(\d{6,})[^"]*)"/g;
  let m;
  while ((m = re.exec(r.body))) {
    ads.push({ id: `dubizzle:${m[2]}`, source: 'dubizzle', sourceName: 'دوبيزل / أوليكس', title: '', price: null, currency: 'EGP', url: 'https://www.dubizzle.com.eg' + m[1], image: '', query });
  }
  return { status: ads.length ? 'ok' : 'empty', note: ads.length ? '' : 'الصفحة اتقرأت بس مفيهاش إعلانات', ads };
}

async function sourceFacebook(query, govSlug) {
  const city = govSlug === 'alexandria' ? 'alexandria' : (govSlug === 'giza' ? 'giza' : 'cairo');
  const url = `https://www.facebook.com/marketplace/${city}/search/?query=${encodeURIComponent(query)}`;
  const r = await get(url);
  const blocked = looksBlocked(r.status, r.body, r.url);
  if (blocked) return { status: 'blocked', note: blocked, ads: [] };
  if (r.status !== 200) return { status: 'error', note: `HTTP ${r.status}`, ads: [] };
  return { status: 'blocked', note: 'ماركت بيعرض نتائج محدودة للزوار', ads: [] };
}

/* ---------------- merge ---------------- */

async function loadPrev() {
  try {
    if (!existsSync(OUT)) return { ads: [] };
    return JSON.parse(await readFile(OUT, 'utf8'));
  } catch { return { ads: [] }; }
}

function norm(s) {
  return String(s || '').toLowerCase().replace(/[\u064B-\u065F\u0640]/g, '').replace(/[^a-z0-9\u0621-\u064A]+/g, ' ').trim();
}

const BRAND_GROUPS = [
  ['iphone','apple','ايفون','أيفون'],
  ['samsung','galaxy','سامسونج','جالكسي','جلاكسى'],
  ['redmi','ريدمي'],
  ['xiaomi','شاومي'],
  ['oppo','اوبو','أوبو'],
  ['realme','ريلمي'],
  ['huawei','هواوي'],
  ['honor','هونر'],
  ['infinix','انفينكس'],
  ['tecno','تكنو'],
  ['nokia','نوكيا'],
  ['vivo','فيفو'],
  ['oneplus','ون']
];
const SUFFIXES = ['pro','max','plus','ultra','mini','lite','se','fe','note','prime','neo'];

function normTxt(s) {
  return String(s || '').toLowerCase().replace(/[\u064B-\u065F\u0640]/g, '').replace(/[^a-z0-9\u0621-\u064A]+/g, ' ').trim();
}

function brandGroupOf(tokens) {
  for (const g of BRAND_GROUPS) if (tokens.some(t => g.includes(t))) return g;
  return null;
}

// مطابقة دقيقة: نفس البراند + نفس كود/رقم الموديل + نفس اللواحق.
// iPhone 13 لا يطابق iPhone 13 Pro Max، و iPhone 13 لا يطابق Redmi 13C.
function modelMatch(title, query) {
  const t = normTxt(title).split(' ').filter(Boolean);
  const q = normTxt(query).split(' ').filter(w => w.length > 1);
  if (!q.length || !t.length) return false;

  const group = brandGroupOf(q);
  if (group && !t.some(tok => group.includes(tok))) return false;

  const qSuffix = q.filter(w => SUFFIXES.includes(w));
  const tSuffix = t.filter(w => SUFFIXES.includes(w));
  if (tSuffix.some(s => !qSuffix.includes(s))) return false;

  const modelTokens = q.filter(w => !SUFFIXES.includes(w) && !(group || []).includes(w));
  if (!modelTokens.length) return true;
  return modelTokens.every(m => t.includes(m));
}

async function main() {
  const cfg = JSON.parse(await readFile(CONFIG, 'utf8'));
  const queries = cfg.queries || [];
  const prev = await loadPrev();
  const prevById = new Map((prev.ads || []).map(a => [a.id, a]));

  const sources = [];
  const sourceAgg = new Map();
  const collected = [];

  for (const q of queries) {
    const model = q.model;
    const gov = q.governorate || 'cairo';
    log(`query: ${model} / ${gov}`);

    for (const [id, fn] of [['opensooq', () => sourceOpenSooq(model, gov)], ['dubizzle', () => sourceDubizzle(model)], ['facebook', () => sourceFacebook(model, gov)]]) {
      try {
        const res = await fn();
        log(`  ${id}: ${res.status} ${res.note || ''} (${res.ads.length})`);
        {
          const name = id === 'opensooq' ? 'السوق المفتوح' : id === 'dubizzle' ? 'دوبيزل / أوليكس' : 'فيسبوك ماركت';
          const prevAgg = sourceAgg.get(id) || { id, name, status: null, note: '', count: 0, scanned: 0, checkedAt: iso };
          const order = ['ok', 'blocked', 'error', 'empty'];
          const rank = s => { const i = order.indexOf(s); return i === -1 ? -1 : order.length - i; };
          const status = rank(res.status) > rank(prevAgg.status) ? res.status : prevAgg.status;
          const notes = new Set([prevAgg.note, res.note || ''].filter(Boolean));
          sourceAgg.set(id, {
            ...prevAgg,
            status,
            note: [...notes].join(' · ').slice(0, 160),
            count: prevAgg.count + res.ads.length,
            scanned: Math.max(prevAgg.scanned, res.scanned || 0),
            checkedAt: iso
          });
        }
        for (const ad of res.ads) {
          if (!modelMatch(ad.title || '', model)) continue;
          collected.push({ ...ad, model, governorate: gov });
        }
      } catch (e) {
        log(`  ${id}: error ${e.message}`);
        sources.push({ id, name: id, status: 'error', note: String(e.message).slice(0, 120), count: 0, checkedAt: iso });
      }
    }
  }

  // دمج: نحافظ على أول ظهور
  const ads = [];
  const seen = new Set();
  for (const ad of collected) {
    if (seen.has(ad.id)) continue;
    seen.add(ad.id);
    const old = prevById.get(ad.id);
    ads.push({
      ...ad,
      firstSeen: old && old.firstSeen ? old.firstSeen : iso,
      lastSeen: iso
    });
  }
  // إعلانات قديمة لسه في آخر ٣٠ يوم ومش ظهرت المرة دي
  const cutoff = Date.now() - 30 * 24 * 3600 * 1000;
  for (const old of prev.ads || []) {
    if (seen.has(old.id)) continue;
    if (new Date(old.lastSeen || old.firstSeen || 0).getTime() < cutoff) continue;
    ads.push(old);
  }
  ads.sort((a, b) => new Date(b.firstSeen) - new Date(a.firstSeen));

  const out = {
    updatedAt: iso,
    queries: queries.map(q => ({ model: q.model, governorate: q.governorate || 'cairo' })),
    sources: [...sourceAgg.values()],
    totalAds: ads.length,
    ads: ads.slice(0, 300)
  };

  
  await writeFile(OUT, JSON.stringify(out, null, 1) + '\n', 'utf8');
  log(`wrote ${OUT}: ${out.ads.length} ads, sources=${sources.map(s => s.id + ':' + s.status).join(', ')}`);
}

main().catch(e => { console.error('[watch] fatal', e); process.exit(1); });

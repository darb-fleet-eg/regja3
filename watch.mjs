#!/usr/bin/env node
/**
 * رجّعه — مراقبة الإعلانات
 * بيشتغل من GitHub Actions كل ٣ ساعات.
 * من غير أي حساب مستخدم، ومن غير أي كوكيز، ومن غير أي API مدفوع.
 *
 * المصادر:
 *  - opensooq (السوق المفتوح): بنقرا قسم الموبايلات في كل محافظة على حدة (JSON-LD من الصفحة)،
 *    وبنحفظ كل إعلان مع اسم محافظته. المطابقة مع الموديل بتحصل بعدين في التطبيق،
 *    عشان أي موديل يكتبه المستخدم يتطابق مع اللي اتقرا فعلًا.
 *  - dubizzle (أوليكس مصر بقت دوبيزل): محاولة قراءة صفحة البحث — بتتحجب بـ Cloudflare غالبًا.
 *  - facebook marketplace: محاولة قراءة صفحة بحث الزائر — بتطلب تسجيل دخول.
 *
 * لو مصدر رجّع حجب أو صفحة تحقق، بنسجّله في اللوج وبنكمّل. مفيش أي محاولة لفّ على الحجب.
 */

import { readFile, writeFile } from 'node:fs/promises';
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
  portsaid: 'بورسعيد',
  suez: 'السويس',
  ismailia: 'الإسماعيلية',
  damietta: 'دمياط',
  kafrelsheikh: 'كفر الشيخ',
  faiyum: 'الفيوم',
  benisuef: 'بني سويف',
  minya: 'المنيا',
  asyut: 'أسيوط',
  sohag: 'سوهاج',
  qena: 'قنا',
  luxor: 'الأقصر',
  aswan: 'أسوان',
  redsea: 'البحر الأحمر',
  matrouh: 'مطروح',
  northsinai: 'شمال سيناء',
  southsinai: 'جنوب سيناء',
  newvalley: 'الوادي الجديد'
};

// المحافظات اللي المراقبة بتغطيها فعليًا. الباقي التطبيق بيقول للمستخدم صريح إنه مش متغطي.
const DEFAULT_COVERAGE = [
  'cairo', 'giza', 'alexandria', 'qalyubia', 'dakahlia', 'sharqia',
  'gharbia', 'monufia', 'beheira', 'portsaid', 'suez', 'ismailia',
  'minya', 'asyut', 'sohag'
];

const BLOCK_MARKERS = [
  'just a moment', 'security check', 'attention required', 'cf-challenge',
  'checking your browser', 'captcha', 'unusual traffic', 'access denied',
  'log in to facebook', 'login to facebook', 'تسجيل الدخول إلى فيسبوك'
];

const iso = new Date().toISOString();
const sleep = ms => new Promise(r => setTimeout(r, ms));

function log(...a) { console.log('[watch]', ...a); }

async function get(url, { timeout = 20000 } = {}) {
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

function shortImage(u) {
  if (!u) return '';
  // بنشيل معاملات الحجم لو موجودة، الصورة بتتظبط بالـCSS
  return String(u).split('?')[0];
}

/* ---------------- sources ---------------- */

// قراءة قسم الموبايلات في محافظة واحدة: كل الإعلانات، مش بس المطابقة.
async function sweepGovernorate(govSlug, pages) {
  const city = GOV[govSlug];
  if (!city) return { status: 'error', note: 'محافظة غير معروفة', ads: [], scanned: 0 };
  const base = `/ar/${encodeURIComponent(city)}/${encodeURIComponent('موبايل-تابلت')}`;

  const ads = [];
  const seen = new Set();
  let blockedNote = null;
  let pagesRead = 0;

  for (let page = 1; page <= pages; page++) {
    const url = `https://eg.opensooq.com${base}${page > 1 ? '?page=' + page : ''}`;
    let r;
    try { r = await get(url); } catch (e) { blockedNote = blockedNote || `تعذّر الاتصال (${e.message.slice(0, 60)})`; break; }
    const blocked = looksBlocked(r.status, r.body, r.url);
    if (blocked) { blockedNote = blocked; break; }
    if (r.status === 404 || r.status === 410) {
      return { status: 'unsupported', note: 'قسم الموبايلات مش موجود للمحافظة دي في المصدر', ads, scanned: ads.length };
    }
    if (r.status !== 200) { blockedNote = blockedNote || `HTTP ${r.status}`; break; }
    pagesRead++;

    let added = 0;
    for (const list of parseLdJson(r.body)) {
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
          title: clean(it.name).slice(0, 140),
          price: it.offers && it.offers.price ? Number(it.offers.price) : null,
          currency: (it.offers && it.offers.priceCurrency) || 'EGP',
          url: it.url,
          image: shortImage(it.image && (it.image.url || it.image)),
          gov: govSlug
        });
      }
    }
    if (!added) break; // مفيش صفحة تانية
    await sleep(700);
  }

  if (blockedNote) return { status: 'blocked', note: blockedNote, ads, scanned: ads.length };
  if (!ads.length) return { status: 'empty', note: 'الصفحة اتقرأت بس مفيهاش إعلانات', ads: [], scanned: 0 };
  return { status: 'ok', note: '', ads, scanned: ads.length, pagesRead };
}

async function sourceDubizzle() {
  const url = 'https://www.dubizzle.com.eg/en/items/q-iphone';
  const r = await get(url);
  const blocked = looksBlocked(r.status, r.body, r.url);
  if (blocked) return { status: 'blocked', note: blocked };
  if (r.status !== 200) return { status: 'error', note: `HTTP ${r.status}` };
  return { status: 'blocked', note: 'الصفحة بترجّع حجب للقراءة الآلية' };
}

async function sourceFacebook() {
  const url = 'https://www.facebook.com/marketplace/cairo/search/?query=iphone';
  const r = await get(url);
  const blocked = looksBlocked(r.status, r.body, r.url);
  if (blocked) return { status: 'blocked', note: blocked };
  if (r.status !== 200) return { status: 'error', note: `HTTP ${r.status}` };
  return { status: 'blocked', note: 'ماركت بيعرض نتائج محدودة للزوار' };
}

/* ---------------- merge ---------------- */

async function loadPrev() {
  try {
    if (!existsSync(OUT)) return { ads: [] };
    return JSON.parse(await readFile(OUT, 'utf8'));
  } catch { return { ads: [] }; }
}

function prevGovOf(ad) {
  return ad.gov || ad.governorate || '';
}

async function main() {
  const cfg = existsSync(CONFIG) ? JSON.parse(await readFile(CONFIG, 'utf8')) : {};
  const coverage = (cfg.governorates && cfg.governorates.length) ? cfg.governorates : DEFAULT_COVERAGE;
  const pages = Number(cfg.pagesPerGov) > 0 ? Number(cfg.pagesPerGov) : 2;

  const prev = await loadPrev();
  const prevById = new Map((prev.ads || []).map(a => [a.id + '@' + prevGovOf(a), a]));
  const prevByIdOnly = new Map((prev.ads || []).map(a => [a.id, a]));

  const govs = {};
  const collected = [];
  let okGovs = 0, blockedGovs = 0, scannedTotal = 0;

  for (const slug of coverage) {
    log(`sweep ${slug} (${GOV[slug] || '?'})`);
    let res;
    try {
      res = await sweepGovernorate(slug, pages);
    } catch (e) {
      res = { status: 'error', note: String(e.message).slice(0, 100), ads: [], scanned: 0 };
    }
    log(`  -> ${res.status} ${res.note || ''} (${res.ads.length})`);
    govs[slug] = {
      name: GOV[slug] || slug,
      status: res.status,
      note: res.note || '',
      scanned: res.scanned || 0,
      checkedAt: iso
    };
    if (res.status === 'ok') okGovs++;
    if (res.status === 'blocked') blockedGovs++;
    scannedTotal += res.scanned || 0;
    for (const ad of res.ads) collected.push(ad);
    await sleep(700);
  }

  // المصادر المحجوبة/الاحتياطية — محاولة واحدة عشان نسجّل حالتها
  const extra = [];
  for (const [id, name, fn] of [
    ['dubizzle', 'دوبيزل / أوليكس', sourceDubizzle],
    ['facebook', 'فيسبوك ماركت', sourceFacebook]
  ]) {
    try {
      const r = await fn();
      extra.push({ id, name, status: r.status, note: r.note || '', count: 0, scanned: 0, checkedAt: iso });
      log(`  ${id}: ${r.status} ${r.note || ''}`);
    } catch (e) {
      extra.push({ id, name, status: 'error', note: String(e.message).slice(0, 100), count: 0, scanned: 0, checkedAt: iso });
    }
  }

  // دمج: نحافظ على أول ظهور
  const ads = [];
  const seen = new Set();
  for (const ad of collected) {
    const key = ad.id + '@' + ad.gov;
    if (seen.has(key)) continue;
    seen.add(key);
    const old = prevById.get(key) || prevByIdOnly.get(ad.id);
    ads.push({ ...ad, firstSeen: old && old.firstSeen ? old.firstSeen : iso, lastSeen: iso });
  }
  // إعلانات قديمة لسه في آخر ٣٠ يوم ومش ظهرت المرة دي (بنحتفظ بيها عشان نقدر نعرض تاريخ)
  const cutoff = Date.now() - 30 * 24 * 3600 * 1000;
  for (const old of prev.ads || []) {
    const key = old.id + '@' + prevGovOf(old);
    if (seen.has(key)) continue;
    if (new Date(old.lastSeen || old.firstSeen || 0).getTime() < cutoff) continue;
    ads.push({ ...old, gov: prevGovOf(old) });
  }
  ads.sort((a, b) => new Date(b.firstSeen) - new Date(a.firstSeen));

  const opensooqNote = blockedGovs
    ? `${blockedGovs} محافظة رجّعت حجب`
    : '';
  const sources = [{
    id: 'opensooq',
    name: 'السوق المفتوح',
    status: okGovs ? 'ok' : (blockedGovs ? 'blocked' : 'empty'),
    note: opensooqNote,
    count: ads.length,
    scanned: scannedTotal,
    checkedAt: iso
  }, ...extra];

  const out = {
    version: 2,
    updatedAt: iso,
    coverage,
    coverageNames: coverage.reduce((m, s) => { m[s] = GOV[s] || s; return m; }, {}),
    pagesPerGov: pages,
    govs,
    sources,
    totalAds: ads.length,
    ads: ads.slice(0, 1500)
  };

  await writeFile(OUT, JSON.stringify(out, null, 1) + '\n', 'utf8');
  log(`wrote ${OUT}: ${out.ads.length} ads from ${okGovs} govs (${scannedTotal} scanned)`);
}

main().catch(e => { console.error('[watch] fatal', e); process.exit(1); });

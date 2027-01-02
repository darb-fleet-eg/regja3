#!/usr/bin/env node
/**
 * رجّعه — كتالوج أسعار المستعمل
 *
 * بيقرا قسم الموبايلات في السوق المفتوح لكل محافظة، بيطلّع الموديلات من عناوين
 * الإعلانات نفسها (مش من قايمة جاهزة)، وبيكتب لكل موديل ملف فيه أرقام حقيقية:
 * أقل سعر، الوسيط، أعلى سعر، عدد الإعلانات اللي الرقم مبني عليها + عيّنة بروابطها.
 *
 * قواعد ثابتة:
 *  - مفيش رقم تقديري. أي رقم مبني على إعلانات موجودة، وعددها مكتوب معاه.
 *  - كل إعلان بيتصنّف جديد أو مستعمل من كلمات العنوان (جديد/زيرو/كسر زيرو/متفتحش → جديد،
 *    مستعمل/استعمال/بحال → مستعمل)، واللي مش واضح بيتحسب مستعمل (الغالب في القسم).
 *    الأرقام بتتحسب لكل نوع لوحده: byCond.used و byCond.new.
 *  - الأسعار الشاذة بتتستبعد من الإحصاء وبتتعد لوحدها (dropped).
 *  - الإعلانات اللي مش موبايلات (ساعات، تابلت، سماعات، قطع غيار) بتتستبعد.
 *  - الموديل لازم يكون ليه MIN_ADS إعلان على الأقل عشان يظهر في الكتالوج.
 *
 * التشغيل:
 *   node prices.mjs                    # لفة كاملة
 *   node prices.mjs --pages=5 --govs=cairo,giza
 *   node prices.mjs --enrich=0         # من غير قراءة صفحة البائع
 */

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
const OUT_FILE = process.env.PRICES_OUT || 'prices.json';
const VERSION = 2;
const SAMPLE_PER_GOV = 3;
const MIN_PRICE = 300;
const MAX_PRICE = 400000;
const MIN_ADS = 2;
const MAX_MODELS = 220;

const GOVS = [
  ['cairo', 'القاهرة'],
  ['giza', 'الجيزة'],
  ['alexandria', 'الإسكندرية'],
  ['qalyubia', 'القليوبية'],
  ['dakahlia', 'الدقهلية'],
  ['sharqia', 'الشرقية'],
  ['gharbia', 'الغربية'],
  ['monufia', 'المنوفية'],
  ['beheira', 'البحيرة'],
  ['portsaid', 'بور-سعيد'],
  ['suez', 'السويس'],
  ['ismailia', 'الإسماعيلية'],
  ['minya', 'المنيا'],
  ['asyut', 'أسيوط'],
  ['sohag', 'سوهاج'],
  ['damietta', 'دمياط'],
  ['kafrelsheikh', 'كفر-الشيخ'],
  ['faiyum', 'الفيوم'],
  ['benisuef', 'بني-سويف'],
  ['qena', 'قنا'],
  ['luxor', 'الأقصر'],
  ['aswan', 'أسوان'],
  ['redsea', 'البحر-الأحمر'],
  ['matrouh', 'مطروح'],
  ['northsinai', 'شمال-سيناء'],
  ['southsinai', 'جنوب-سيناء'],
  ['newvalley', 'الوادي-الجديد']
];

const args = {};
for (const a of process.argv.slice(2)) {
  const m = a.match(/^--([^=]+)=(.*)$/);
  if (m) args[m[1]] = m[2];
}
const PAGES = Math.max(1, Number(args.pages || 40));
const ENRICH = args.enrich === '0' ? 0 : Number(args.enrich || 80);
const CONC = Math.max(1, Number(args.conc || 5));
const onlyGovs = args.govs ? args.govs.split(',').map(s => s.trim()).filter(Boolean) : null;

const iso = () => new Date().toISOString();
const sleep = ms => new Promise(r => setTimeout(r, ms));
const log = (...a) => console.log('[prices]', ...a);
const enc = s => encodeURIComponent(s);

async function get(url, { timeout = 25000, tries = 3 } = {}) {
  let lastErr = null;
  for (let i = 0; i < tries; i++) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeout);
    try {
      const res = await fetch(url, {
        redirect: 'follow',
        signal: ctrl.signal,
        headers: {
          'user-agent': UA,
          'accept': 'text/html,application/xhtml+xml',
          'accept-language': 'ar-EG,ar;q=0.9,en;q=0.8',
          'cache-control': 'no-cache'
        }
      });
      return { status: res.status, body: await res.text() };
    } catch (e) {
      lastErr = e;
      await sleep(700 + i * 1000);
    } finally {
      clearTimeout(t);
    }
  }
  throw lastErr || new Error('fetch failed');
}

async function pool(items, n, fn) {
  const list = [...items];
  const size = Math.max(1, Math.min(n, list.length));
  await Promise.all(Array.from({ length: size }, async () => {
    while (list.length) {
      const item = list.shift();
      try { await fn(item); } catch (e) { log('خطأ', e && e.message); }
    }
  }));
}

/* ---------- نصوص ---------- */

const SYN = {
  'نوت': 'note', 'برو': 'pro', 'ماكس': 'max', 'بلس': 'plus', 'بلاس': 'plus',
  'الترا': 'ultra', 'ألترا': 'ultra', 'لايت': 'lite', 'ميني': 'mini',
  'سامسونج': 'samsung', 'جالاكسي': 'galaxy', 'جالكسي': 'galaxy', 'جلاكسى': 'galaxy', 'جالاسكي': 'galaxy',
  'ايفون': 'iphone', 'أيفون': 'iphone', 'ابل': 'apple', 'أبل': 'apple',
  'شاومي': 'xiaomi', 'ريدمي': 'redmi', 'اوبو': 'oppo', 'أوبو': 'oppo',
  'ريلمي': 'realme', 'هواوي': 'huawei', 'هونر': 'honor', 'هونور': 'honor',
  'انفينيكس': 'infinix', 'إنفينيكس': 'infinix', 'تكنو': 'tecno',
  'فيفو': 'vivo', 'نوكيا': 'nokia', 'ون': 'oneplus', 'رينو': 'reno', 'نوفا': 'nova', 'برايم': 'prime', 'ايدج': 'edge', 'ايدج': 'edge'
};

function tokens(s) {
  return String(s || '')
    .replace(/[\u0660-\u0669]/g, d => String(d.charCodeAt(0) - 0x0660))
    .replace(/[\u06F0-\u06F9]/g, d => String(d.charCodeAt(0) - 0x06F0))
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0640]/g, '')
    .replace(/[^a-z0-9\u0621-\u064A]+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean)
    .map(t => SYN[t] || t);
}

const BRANDS = [
  ['iphone', ['iphone', 'apple'], 'iPhone'],
  ['samsung', ['samsung', 'galaxy'], 'Samsung'],
  ['xiaomi', ['redmi'], 'Redmi'],
  ['xiaomi', ['xiaomi', 'poco'], 'Xiaomi'],
  ['oppo', ['oppo'], 'Oppo'],
  ['realme', ['realme'], 'Realme'],
  ['huawei', ['huawei'], 'Huawei'],
  ['honor', ['honor'], 'Honor'],
  ['infinix', ['infinix'], 'Infinix'],
  ['tecno', ['tecno'], 'Tecno'],
  ['nokia', ['nokia'], 'Nokia'],
  ['vivo', ['vivo'], 'Vivo'],
  ['oneplus', ['oneplus'], 'OnePlus']
];

const ID_SUFFIX = ['pro', 'max', 'plus', 'ultra', 'mini', 'lite', 'se', 'fe', 'prime', 'neo', 's', 'e', 'core', 'fan', 'edition', '5g', '4g', 'lte'];
const STORAGE = ['16', '32', '64', '128', '256', '512', '1024'];
const NOT_PHONE = /ساعه|ساعة|watch|تابلت|tablet|تاب|tab|ipad|ايباد|matepad|مات باد|سماعه|سماعة|هيدفون|هيدسيت|شاحن|كابل|كفر|جراب|باور بانك|power bank|قطع غيار|اكسسوار|اسكرينه|سكرينه/;
const BAIT = /عرض|عروض|خصم|تخفيض|تصفيه|تصفيات|وفر|استمتع|نفاذ الكمية|اول درجه|أول درجه|كوبي|كوبى|هاي كوبي|مقلد|تقليد|درجه تانيه|درجه اولي|افضل سعر|اقوي مواصفات|اصدار صيني|فيتنامي|جمله|بالجمله|طبق الاصل|نسخه طبق|قواعد اللعبه|بلا حدود|معاينه قبل|لفتره محدوده|الكميه محدوده|اطلب الان|تقسيط|تمويل|استبدل|بسعر جمله|سعر الجمله|تخفيضات|اوفر|ارخص سعر|بأرخص|ارخص/;

// «عرووووووووض» و«سااااامسونج»: بنوحّد الحروف المكررة قبل أي فلتر أو مطابقة
function collapse(s) {
  return String(s || '').replace(/(.)\1{1,}/g, '$1');
}
const SERIES_SKIP = ['للبيع','بحاله','بحالة','حاله','حالة','مستعمل','مستعمله','الجهاز','جهاز','سعر','جنيه','الف','موبايل','موبايلات','هاتف','تليفون','الاصلي','اصلي','جديد','جديده','جديدة','كسر','خط','ضمان','وارد','على','في','مع','من','بعد','قبل','شهر','شهور','سنه','سنين','يوم','ايام','كام','فقط','نهائي','بدون','معاه','معاها','لون','اللون','سعه','مساحة','مساحه','ذاكرة','ذاكره','كاميرا','كاميره','شاشه','شاشة','بطارية','بطاريه','رام','جيجا','جيجابايت','تيرابايت','بروسيسور','معالج','نظام','اندرويد','ios','اف','f','اف4g'];
const NOT_MODEL = ['gb', 'جيجا', 'جيجابايت', 'تيرابايت', 'ram', 'رام', 'بطاريه', 'بطارية', 'كاميرا', 'شاشه', 'شاشة', 'ضمان', 'وارد', 'خط', 'جيل', 'الجيل', 'بحاله', 'حاله', 'سعر', 'جنيه', 'الف', 'بسعر'];

function brandOf(toks) {
  for (const [key, words, label] of BRANDS) {
    if (toks.some(t => words.includes(t))) return { key, words, label };
  }
  return null;
}

function modelKey(title) {
  const toks = tokens(title);
  if (!toks.length) return null;
  if (NOT_PHONE.test(toks.join(' '))) return null;
  const brand = brandOf(toks);
  if (!brand) return null;

  // أول توكن فيه رقم (ومش مساحة تخزين ولا نسبة بطارية) هو كود الموديل
  let idx = -1;
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (!/[0-9]/.test(t)) continue;
    if (NOT_MODEL.indexOf(t) !== -1) continue;
    if (STORAGE.includes(t) && Number(t) >= 32) continue;
    if (/^[0-9]{1,3}%?$/.test(t) && Number(t) > 30 && Number(t) < 130 && !/^[0-9]{2}$/.test(t)) continue;
    idx = i;
    break;
  }
  // آيفون X / XR / XS / SE ملهاش رقم
  if (idx === -1 && brand.key === 'iphone') {
    idx = toks.findIndex(t => ['x', 'xr', 'xs', 'se'].includes(t));
  }
  if (idx === -1) return null;

  let need = [toks[idx]];
  // سامسونج بتتكتب أحيانًا بالرقم بس («Samsung 25 Ultra») — بنرجّع الحرف
  if (brand.key === 'samsung' && /^[0-9]{1,2}$/.test(need[0])) need = ['s' + need[0]];
  const series = [];
  const prevTok = idx > 0 ? toks[idx - 1] : '';
  if (prevTok && !brand.words.includes(prevTok) && !/[0-9]/.test(prevTok) &&
      NOT_MODEL.indexOf(prevTok) === -1 && SERIES_SKIP.indexOf(prevTok) === -1) {
    series.push(prevTok);
  }
  const suffix = [];
  for (let i = idx + 1; i < Math.min(toks.length, idx + 5); i++) {
    const t = toks[i];
    if (ID_SUFFIX.includes(t)) suffix.push(t);
    else if (/[0-9]/.test(t) || NOT_MODEL.indexOf(t) !== -1) continue;
    else break;
  }
  return {
    key: [brand.key, ...series, ...need, ...suffix].join('-'),
    brand: brand.key,
    brandLabel: brand.label,
    series,
    need,
    suffix
  };
}

function displayName(mk) {
  const word = t => t.charAt(0).toUpperCase() + t.slice(1);
  const code = t => {
    if (/^[0-9]+$/.test(t)) return t;
    if (/^[a-z]{1,2}[0-9]/.test(t) || /^[0-9]+[a-z]{1,2}$/.test(t)) return t.toUpperCase();   // a15 → A15, 9x → 9X
    if (t === '5g' || t === '4g' || t === 'lte') return t.toUpperCase();
    if (t === 'se' || t === 'xr' || t === 'xs' || t === 'x') return t.toUpperCase();
    return word(t);
  };
  return [mk.brandLabel, ...(mk.series || []).map(word), ...mk.need.map(code), ...mk.suffix.map(word)].join(' ');
}

/* ---------- قراءة الإعلانات ---------- */

function decodeEnt(s) {
  return String(s || '')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ');
}
function clean(s) {
  return decodeEnt(String(s || '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
}
function collectItemLists(node, acc) {
  if (!node || typeof node !== 'object') return acc;
  if (Array.isArray(node)) { for (const n of node) collectItemLists(n, acc); return acc; }
  if (node['@type'] === 'ItemList' && Array.isArray(node.itemListElement)) acc.push(node);
  for (const k of Object.keys(node)) collectItemLists(node[k], acc);
  return acc;
}

const USED_WORDS = /مستعمل|استعمال|بحال|بطاري|خدش|خدوش|مخربش/;
const NEW_WORDS = /زيرو|متفتحش|متفتح|لم يفتح|لم يستخدم|لسه متغلف|sealed|brand new|new sealed|\bnew\b|جديد|جديده|جديدة|جديد\.|بالكرتونة|بالكرتونه/;
const LIKE_NEW = /بحال(ه|ة) الجديد|زي الجديد|كانه جديد|كأنه جديد|شبه جديد/;

function condition(title, desc, itemCondition) {
  const t = ' ' + tokens(title + ' ' + desc).join(' ') + ' ';
  const cond = String(itemCondition || '');
  if (LIKE_NEW.test(t)) return 'used';
  if (NEW_WORDS.test(t)) return 'new';
  if (USED_WORDS.test(t)) return 'used';
  if (/NewCondition/i.test(cond)) return 'new';
  if (/UsedCondition/i.test(cond)) return 'used';
  return 'unknown';
}

function parsePage(html) {
  const out = [];
  const seen = new Set();
  const re = /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(html))) {
    let data;
    try { data = JSON.parse(m[1].trim()); } catch { continue; }
    for (const list of collectItemLists(data, [])) {
      for (const el of list.itemListElement) {
        const it = (el && (el.item || el)) || null;
        if (!it || !it.url || !it.name) continue;
        const idm = String(it.url).match(/(\d{5,})/);
        if (!idm || seen.has(idm[1])) continue;
        seen.add(idm[1]);
        const rawPrice = it.offers && it.offers.price != null ? Number(it.offers.price) : null;
        const image = it.image && (it.image.url || it.image);
        const title = clean(it.name).slice(0, 140);
        out.push({
          id: idm[1],
          title,
          price: Number.isFinite(rawPrice) ? rawPrice : null,
          url: it.url,
          image: image ? String(image).split('?')[0] : '',
          cond: condition(title, clean(it.description).slice(0, 300), it.offers && it.offers.itemCondition)
        });
      }
    }
  }
  return out;
}

async function sweepGov(govUrl, pages) {
  const ads = [];
  const seen = new Set();
  let pagesRead = 0;
  let blocked = '';
  const base = 'https://eg.opensooq.com/ar/' + enc(govUrl) + '/' + enc('موبايل-تابلت');
  for (let p = 1; p <= pages; p++) {
    let res;
    try { res = await get(base + (p > 1 ? '?page=' + p : '')); }
    catch { blocked = 'تعذّر الاتصال'; break; }
    if (res.status === 403 || res.status === 429 || res.status === 503) { blocked = 'HTTP ' + res.status; break; }
    if (res.status !== 200) { blocked = 'HTTP ' + res.status; break; }
    pagesRead++;
    const items = parsePage(res.body);
    let added = 0;
    for (const a of items) {
      if (seen.has(a.id)) continue;
      seen.add(a.id);
      added++;
      ads.push(a);
    }
    if (!added) break;
    await sleep(150);
  }
  return { ads, pagesRead, blocked };
}

/* ---------- إحصاء ---------- */

function quantile(sorted, q) {
  if (!sorted.length) return null;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos), hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo];
  return Math.round(sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo));
}

function statsBase(prices) {
  const vals = prices.filter(p => Number.isFinite(p) && p >= MIN_PRICE && p <= MAX_PRICE).sort((a, b) => a - b);
  if (!vals.length) return { n: 0, min: null, p25: null, med: null, p75: null, max: null, dropped: 0 };
  let kept = vals, dropped = 0;
  if (vals.length >= 6) {
    const p25 = quantile(vals, 0.25), p75 = quantile(vals, 0.75), iqr = p75 - p25;
    if (iqr > 0) {
      const lo = p25 - 1.5 * iqr, hi = p75 + 1.5 * iqr;
      const f = vals.filter(p => p >= lo && p <= hi);
      if (f.length) { kept = f; dropped = vals.length - f.length; }
    }
  }
  return {
    n: kept.length, min: kept[0], p25: quantile(kept, 0.25), med: quantile(kept, 0.5),
    p75: quantile(kept, 0.75), max: kept[kept.length - 1], dropped
  };
}

// لو الأسعار مكوّنة من عنقودين (إعلانات تقليد/عروض رخيصة جانب أسعار حقيقية)،
// بنلاقي أكبر فجوة نسبية في الأسعار المرتبة وبنحسب على العنقود الغالي.
// لو العنقود الغالي أقل من ٣ إعلانات، الموديل بيتشال خالص.
function stats(prices) {
  let vals = prices.filter(p => Number.isFinite(p) && p >= MIN_PRICE && p <= MAX_PRICE).sort((a, b) => a - b);
  // إعلانات التقليد بتبقى رخيصة جدًا مقارنة بالسوق — بنشيلها من كل البراندات
  if (vals.length >= 6) {
    const q25 = quantile(vals, 0.25);
    const trimmed = vals.filter(p => p >= q25 * 0.45);
    if (trimmed.length >= 4 && trimmed.length < vals.length) vals = trimmed;
  }
  if (vals.length < 4) return statsBase(prices);
  let gapAt = -1, gapRatio = 0;
  for (let i = 0; i < vals.length - 1; i++) {
    const ratio = vals[i + 1] / vals[i];
    if (ratio > gapRatio) { gapRatio = ratio; gapAt = i; }
  }
  if (gapRatio >= 2.5 && gapAt >= 1 && (vals.length - gapAt - 1) >= 3) {
    const upper = vals.slice(gapAt + 1);
    const alt = statsBase(upper);
    if (alt.n >= 3) {
      alt.dropped = (alt.dropped || 0) + (vals.length - upper.length);
      alt.split = true;
      return alt;
    }
  }
  const base = statsBase(prices);
  // لو الوسيط واقع تحت ربع الـp75، يعني في عنقود رخيص (تقليد/بait) مسيطر على النص
  // والأسعار الحقيقية قليلة: بنشيل الرخيص، ولو فضل أقل من ٣ إعلانات الموديل بيتشال.
  if (base.n >= 4 && base.med && base.p75 && base.med < base.p75 * 0.4) {
    const cut = base.p75 * 0.4;
    const kept = vals.filter(p => p >= cut);
    if (kept.length >= 3) {
      const alt = statsBase(kept);
      alt.dropped = (alt.dropped || 0) + (vals.length - kept.length);
      alt.split = true;
      return alt;
    }
    return { n: 0, min: null, p25: null, med: null, p75: null, max: null, dropped: vals.length };
  }
  return base;
}

function condBlock(st) {
  return { n: st.n || 0, min: st.min, p25: st.p25, med: st.med, p75: st.p75, max: st.max, dropped: st.dropped || 0 };
}

function pickSamples(ads, st) {
  const lo = st.p25 ? st.p25 * 0.6 : MIN_PRICE;
  const hi = st.p75 ? st.p75 * 1.6 : MAX_PRICE;
  const priced = ads.filter(a => Number.isFinite(a.price) && a.price >= Math.max(MIN_PRICE, lo) && a.price <= Math.min(MAX_PRICE, hi));
  if (!priced.length) return [];
  const byPrice = [...priced].sort((a, b) => a.price - b.price);
  const chosen = new Map();
  const push = a => { if (a && !chosen.has(a.id)) chosen.set(a.id, a); };
  push(byPrice[0]);
  push(byPrice[byPrice.length - 1]);
  const med = st.med == null ? byPrice[0].price : st.med;
  [...priced].sort((a, b) => Math.abs(a.price - med) - Math.abs(b.price - med)).slice(0, SAMPLE_PER_GOV - 2).forEach(push);
  return [...chosen.values()].slice(0, SAMPLE_PER_GOV).map(a => ({
    id: a.id, title: a.title, price: a.price, url: a.url, image: a.image
  }));
}

/* ---------- البائع ---------- */

function parseSeller(html) {
  const m = html.match(/"ownerData":\{([\s\S]{0,1500}?)\},"askSeller"/);
  if (!m) return null;
  const seg = m[1];
  const val = k => {
    const r = seg.match(new RegExp('"' + k + '":\\s*(true|false|\\d+)'));
    return r ? r[1] : null;
  };
  const shop = val('isShop'), auth = val('authorisedSeller'), listings = val('numberOfListings');
  return { shop: shop === 'true' || auth === 'true', listings: listings != null ? Number(listings) : null };
}

async function enrich(ads, budget) {
  let used = 0;
  for (const ad of ads) {
    if (used >= budget) break;
    if (ad.shop !== undefined) continue;
    try {
      const r = await get('https://eg.opensooq.com/ar/search/' + ad.id, { tries: 1 });
      if (r.status === 200) {
        const s = parseSeller(r.body);
        if (s) { ad.shop = s.shop; ad.listings = s.listings; used++; }
      }
      await sleep(350);
    } catch { /* المرة الجاية */ }
  }
  return used;
}

/* ---------- الملفات ---------- */

async function readJson(p, fallback) {
  try {
    if (!existsSync(p)) return fallback;
    return JSON.parse(await readFile(p, 'utf8'));
  } catch { return fallback; }
}

async function main() {
    const govs = GOVS.filter(g => !onlyGovs || onlyGovs.includes(g[0]));
  log(`لفة ${govs.length} محافظة × ${PAGES} صفحة`);

  const byGov = {};
  await pool(govs, CONC, async ([slug, name]) => {
    const r = await sweepGov(name, PAGES);
    byGov[slug] = { name, ...r };
    log(`  ${slug}: ${r.ads.length} إعلان من ${r.pagesRead} صفحة ${r.blocked ? '(' + r.blocked + ')' : ''}`);
  });

  const allAds = [];
  const rejectStats = {};
  const rejectSamples = {};
  for (const slug of Object.keys(byGov)) {
    for (const a of byGov[slug].ads) {
      if (BAIT.test(collapse(tokens(a.title).join(' ')))) continue;
      const mk = modelKey(a.title);
      if (!mk) {
        if (args.debug) {
          const tk = tokens(a.title);
          const b = brandOf(tk);
          const k = b ? b.key : 'nobrand';
          rejectStats[k] = (rejectStats[k] || 0) + 1;
          if (b && (b.key === 'xiaomi' || b.key === 'infinix') && (rejectSamples[k] || []).length < 6) {
            (rejectSamples[k] = rejectSamples[k] || []).push(a.title.slice(0, 60));
          }
        }
        continue;
      }
      allAds.push({ ...a, gov: slug, mk });
    }
  }
  log(`إعلانات مستعملة بموديل واضح: ${allAds.length}`);
  if (args.debug) { log('rejects by brand: ' + JSON.stringify(rejectStats)); log('xiaomi rejects: ' + JSON.stringify(rejectSamples.xiaomi || [])); log('infinix rejects: ' + JSON.stringify(rejectSamples.infinix || [])); const bc = {}; for (const a of allAds) bc[a.mk.brand] = (bc[a.mk.brand] || 0) + 1; log('accepted by brand: ' + JSON.stringify(bc)); const keys = {}; for (const a of allAds) keys[a.mk.key] = (keys[a.mk.key] || 0) + 1; log('xiaomi keys: ' + JSON.stringify(Object.entries(keys).filter(([k]) => k.startsWith('xiaomi')).sort((a,b)=>b[1]-a[1]).slice(0,15))); log('infinix keys: ' + JSON.stringify(Object.entries(keys).filter(([k]) => k.startsWith('infinix')).sort((a,b)=>b[1]-a[1]).slice(0,10))); }

  // كتالوج الموديلات من البيانات نفسها
  const counts = new Map();
  for (const a of allAds) counts.set(a.mk.key, (counts.get(a.mk.key) || 0) + 1);

  const prevFile = await readJson(OUT_FILE, { models: [] });
  const prevByKey = new Map((prevFile.models || []).map(m => [m.key, m]));
  const prevKeys = new Set(prevByKey.keys());

  const catalog = [...counts.entries()]
    .filter(([key, n]) => n >= MIN_ADS || prevKeys.has(key))
    .sort((a, b) => b[1] - a[1])
    .slice(0, MAX_MODELS)
    .map(([key, n]) => {
      const sample = allAds.find(a => a.mk.key === key).mk;
      return { key, name: displayName(sample), brand: sample.brand, seen: n };
    });

  log(`موديلات في الكتالوج: ${catalog.length}`);

  const out = {
    v: VERSION, updatedAt: iso(),
    govs: GOVS.map(([slug, name]) => ({ slug, name })),
    pagesPerGov: PAGES,
    models: []
  };

  let enrichedTotal = 0;
  const enrichBudget = ENRICH ? Math.max(1, Math.round(ENRICH / Math.max(1, catalog.length))) : 0;

  const catalogFinal = [];
  for (const model of catalog) {
    const prev = prevByKey.get(model.key) || null;
    const prevAd = new Map();
    if (prev && prev.govs) {
      for (const g of Object.keys(prev.govs)) for (const a of (prev.govs[g].ads || [])) prevAd.set(a.id, a);
    }

    const mine = allAds.filter(a => a.mk.key === model.key);
    const govBlock = {};
    const allPrices = [];
    const allNewPrices = [];
    const samplePool = [];

    for (const [slug, name] of GOVS) {
      const g = byGov[slug];
      if (!g) {
        if (prev && prev.govs && prev.govs[slug]) govBlock[slug] = prev.govs[slug];
        continue;
      }
      const inGov = mine.filter(a => a.gov === slug);
      const usedInGov = inGov.filter(a => a.cond !== 'new');
      const newInGov = inGov.filter(a => a.cond === 'new');
      const stU = stats(usedInGov.map(a => a.price));
      const stN = stats(newInGov.map(a => a.price));
      const st = stU;
      if (!stU.n && !stN.n) {
        govBlock[slug] = { name, status: g.blocked && !g.pagesRead ? 'error' : 'none', n: 0, checkedAt: iso(), ads: [] };
        continue;
      }
      allPrices.push(...usedInGov.map(a => a.price).filter(Number.isFinite));
      allNewPrices.push(...newInGov.map(a => a.price).filter(Number.isFinite));
      const samples = pickSamples(inGov, st).map(a => {
        const old = prevAd.get(a.id);
        const out = { id: a.id, title: a.title, price: a.price, url: a.url, image: a.image };
        if (old && old.shop !== undefined) { out.shop = old.shop; out.listings = old.listings; }
        return out;
      });
      samplePool.push(...samples);
      govBlock[slug] = {
        name, status: 'ok', n: stU.n, min: stU.min, p25: stU.p25, med: stU.med, p75: stU.p75,
        max: stU.max, dropped: stU.dropped, checkedAt: iso(), ads: samples,
        byCond: { used: condBlock(stU), new: condBlock(stN) }
      };
    }

    if (enrichBudget && samplePool.length) {
      enrichedTotal += await enrich(samplePool, enrichBudget);
    }

    const all = stats(allPrices);
    const allNew = stats(allNewPrices);
    const file = {
      v: VERSION, key: model.key, name: model.name, brand: model.brand, updatedAt: iso(),
      all: { n: all.n, min: all.min, p25: all.p25, med: all.med, p75: all.p75, max: all.max, dropped: all.dropped },
      byCond: { used: condBlock(all), new: condBlock(allNew) },
      govsWithData: Object.keys(govBlock).filter(k => govBlock[k].status === 'ok').length,
      govs: govBlock
    };
    if ((file.all.n || 0) < 2 && (file.byCond.new.n || 0) < 2) { log(`  ${model.key}: اتشال (إعلان واحد بعد التنضيف)`); continue; }
    if (/ultra|pro max|برو ماكس|الترا/i.test(model.name) && (file.all.p75 || 0) < 15000 && (file.all.med || 0) < 15000) {
      log(`  ${model.key}: اتشال (سعر غير منطقي لموديل فلاجشيب)`); continue;
    }
    out.models.push({
      key: model.key, name: model.name, brand: model.brand,
      all: file.all, byCond: file.byCond, govs: file.govs, govsWithData: file.govsWithData, updatedAt: file.updatedAt
    });
  }

  if (enrichedTotal) log(`بيانات بائع: ${enrichedTotal} إعلان`);
  out.models.sort((a, b) => (b.all.n || 0) - (a.all.n || 0));
  await writeFile(OUT_FILE, JSON.stringify(out));
  log(`خلصت: ${out.models.filter(m => m.all.n > 0).length} موديل فيهم بيانات من ${out.models.length} · حجم ${Math.round(JSON.stringify(out).length / 1024)} كيلو`);
}

main().catch(e => { console.error(e); process.exit(1); });

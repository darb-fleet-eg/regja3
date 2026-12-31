#!/usr/bin/env node
/**
 * رجّعه — مراقبة الإعلانات
 * بيشتغل من GitHub Actions كل ٣ ساعات.
 * من غير أي حساب مستخدم، ومن غير أي كوكيز، ومن غير أي API مدفوع.
 *
 * المصادر:
 *  - opensooq (السوق المفتوح): بنقرا قسم الموبايلات في كل محافظة على حدة (JSON-LD من الصفحة)،
 *    وبنحفظ كل إعلان مع اسم محافظته وحالته. المطابقة مع الموديل بتحصل بعدين في التطبيق.
 *  - dubizzle (أوليكس مصر بقت دوبيزل): محاولة قراءة صفحة البحث — بتتحجب بـ Cloudflare غالبًا.
 *  - facebook marketplace: محاولة قراءة صفحة بحث الزائر — بتطلب تسجيل دخول.
 *
 * الحالة:
 *  - جديد (جديد / زيرو / لم يستخدم / new / sealed) → بيتستبعد خالص، مش بندوّره.
 *  - مستعمل (مستعمل / استعمال / بحالة / بطارية بنسبة / خدوش…) → cond = used.
 *  - مش مكتوب → cond = unknown (بيتعرض بس مع توضيح إن حالته مش مكتوبة).
 *
 * لو مصدر رجّع حجب أو صفحة تحقق، بنسجّله في اللوج وبنكمّل. مفيش أي محاولة لفّ على الحجب.
 */

import { readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
const OUT = 'ads.json';
const CONFIG = 'watch.json';
const VERSION = 3;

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

function normAr(s) {
  return String(s || '').toLowerCase().replace(/[\u064B-\u065F\u0640]/g, '').replace(/[^a-z0-9\u0621-\u064A]+/g, ' ').trim();
}

const USED_WORDS = /مستعمل|مستعمله|استعمال|استخدام|بحاله|بحالة|حاله|حالة|بطاري|بطاريه|كسر|خدش|خدوش|مخربش|مرمم|مغير شاشه/;
const NEW_WORDS = /(^|\s)(ال)?جديد(\s|$)|جديده|زيرو|لم يستخدم|لم يتم استخدام|ما تفتحش|مفتوحش|مغلق|sealed|brand new|new sealed/;
const LIKE_NEW = /بحاله الجديد|بحالة الجديد|حاله الجديد|حالة الجديد|زي الجديد|كانه جديد|كأنه جديد|شبه جديد|بحاله جديده|بحالة جديدة|حالة جديدة|الكرتونه زيرو|كرتونة زيرو/;

// الحالة من نص الإعلان نفسه (العنوان + الوصف). حقل itemCondition في المصدر مش موثوق.
function classifyCondition(title, description, itemCondition) {
  const t = ' ' + normAr((title || '') + ' ' + (description || '')) + ' ';
  const cond = String(itemCondition || '');
  const likeNew = LIKE_NEW.test(t);
  const saysNew = !likeNew && NEW_WORDS.test(t);
  const saysUsed = USED_WORDS.test(t) || likeNew;
  if (cond.includes('NewCondition') && !saysUsed) return 'new';
  if (saysNew) return 'new';
  if (saysUsed) return 'used';
  return 'unknown'; // مفيش حالة مكتوبة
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
  return String(u).split('?')[0];
}

/* ---------------- sources ---------------- */

async function sweepGovernorate(govSlug, pages) {
  const city = GOV[govSlug];
  if (!city) return { status: 'error', note: 'محافظة غير معروفة', ads: [], counts: { scanned: 0, used: 0, unknown: 0, new: 0 }, pagesRead: 0 };
  const base = `/ar/${encodeURIComponent(city)}/${encodeURIComponent('موبايل-تابلت')}`;

  const ads = [];
  const seen = new Set();
  const counts = { scanned: 0, used: 0, unknown: 0, new: 0 };
  let blockedNote = null;
  let pagesRead = 0;

  for (let page = 1; page <= pages; page++) {
    const url = `https://eg.opensooq.com${base}${page > 1 ? '?page=' + page : ''}`;
    let r;
    try { r = await get(url); } catch (e) { blockedNote = blockedNote || `تعذّر الاتصال (${e.message.slice(0, 60)})`; break; }
    const blocked = looksBlocked(r.status, r.body, r.url);
    if (blocked) { blockedNote = blocked; break; }
    if (r.status === 404 || r.status === 410) {
      return { status: 'unsupported', note: 'قسم الموبايلات مش موجود للمحافظة دي في المصدر', ads, counts, pagesRead };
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
        counts.scanned++;

        const cond = classifyCondition(it.name, it.description, it.itemCondition);
        if (cond === 'new') { counts.new++; continue; } // الجديد مش هدفنا
        if (cond === 'used') counts.used++; else counts.unknown++;

        ads.push({
          id: `opensooq:${idMatch[1]}`,
          source: 'opensooq',
          title: clean(it.name).slice(0, 130),
          price: it.offers && it.offers.price ? Number(it.offers.price) : null,
          url: it.url,
          image: shortImage(it.image && (it.image.url || it.image)),
          gov: govSlug,
          cond
        });
      }
    }
    if (!added) break;
    await sleep(700);
  }

  if (blockedNote) return { status: 'blocked', note: blockedNote, ads, counts, pagesRead };
  if (!counts.scanned) return { status: 'empty', note: 'الصفحة اتقرأت بس مفيهاش إعلانات', ads: [], counts, pagesRead };
  return { status: 'ok', note: '', ads, counts, pagesRead };
}

async function sourceDubizzle() {
  const r = await get('https://www.dubizzle.com.eg/en/items/q-iphone');
  const blocked = looksBlocked(r.status, r.body, r.url);
  if (blocked) return { status: 'blocked', note: blocked };
  if (r.status !== 200) return { status: 'error', note: `HTTP ${r.status}` };
  return { status: 'blocked', note: 'الصفحة بترجّع حجب للقراءة الآلية' };
}

async function sourceFacebook() {
  const r = await get('https://www.facebook.com/marketplace/cairo/search/?query=iphone');
  const blocked = looksBlocked(r.status, r.body, r.url);
  if (blocked) return { status: 'blocked', note: blocked };
  if (r.status !== 200) return { status: 'error', note: `HTTP ${r.status}` };
  return { status: 'blocked', note: 'ماركت بيعرض نتائج محدودة للزوار' };
}


/* ---------------- 4sw.app (فورسواب) ---------------- */

// أسماء المدن في 4sw → مفتاح المحافظة عندنا
const CITY_GOV = [
  [/القاهره الجديده|القاهرة الجديدة|مدينه نصر|مدينة نصر|المعادي|مصر الجديده|مصر الجديدة|حلوان|شبرا|الزمالك|وسط البلد|العبور|الشروق|بدر|التجمع|مدينتي|الرحاب|المقطم|عين شمس|المرج|السلام|الخصوص|الشرابية|السيدة زينب|المعصرة|دار السلام|طرة|المنيل|جاردن سيتي|حدائق القبة|الوايلي|الزيتون|روض الفرج|بولاق|عابدين|موسكي|الجمالية|الحسين|الأزبكية|باب الشعرية|شبرا الخيمة/, 'cairo'],
  [/اكتوبر|أكتوبر|الشيخ زايد|الهرم|فيصل|الدقي|المهندسين|الجيزه|الجيزة|العجوزة|امبابة|إمبابة|بولاق الدكرور|الحوامدية|البدرشين|الصف|اطفيح|أطفيح|الواحات|6 اكتوبر/, 'giza'],
  [/الاسكندريه|الإسكندرية|سموحه|سموحة|سيدي بشر|سيدى بشر|العجمي|المندره|المنتزه|العصافرة|العصافره|محرم بك|الابراهيمية|الابراهيميه|كرموز|الدخيلة|الدخيله|ابو قير|أبو قير|برج العرب|العامرية|العامريه/, 'alexandria'],
  [/القليوبيه|القليوبية|بنها|قليوب|القناطر|كفر شكر|طوخ|شبين القناطر/, 'qalyubia'],
  [/الدقهليه|الدقهلية|المنصوره|المنصورة|طلخا|ميت غمر|دكرنس|بلقاس|منيه النصر|منية النصر|السنبلاوين|شربين|المنزله|المنزلة|اجا|أجا|بني عبيد/, 'dakahlia'],
  [/الشرقيه|الشرقية|الزقازيق|بلبيس|العاشر من رمضان|ابو حماد|أبو حماد|ديرب نجم|ههيا|ابو كبير|أبو كبير|كفر صقر|منيا القمح|فاقوس|الابراهيمية الشرقية/, 'sharqia'],
  [/الغربيه|الغربية|طنطا|المحله|المحلة|كفر الزيات|زفتى|زفتي|بسيون|قطور|السنطه|السنطة|سمنود/, 'gharbia'],
  [/المنوفيه|المنوفية|شبين الكوم|منوف|قويسنا|بركه السبع|بركة السبع|تلا|الشهداء|الباجور|اشمون|أشمون|سرس الليان/, 'monufia'],
  [/البحيره|البحيرة|دمنهور|كفر الدوار|كفرالدوار|رشيد|ايتاي البارود|إيتاي البارود|ابو المطامير|أبو المطامير|حوش عيسى|الدلنجات|المحمودية|ايدكو|إدكو|كوم حماده|كوم حمادة/, 'beheira'],
  [/بورسعيد|بور سعيد/, 'portsaid'],
  [/السويس/, 'suez'],
  [/الاسماعيليه|الإسماعيلية|فايد|القنطره|القنطرة/, 'ismailia'],
  [/دمياط/, 'damietta'],
  [/كفر الشيخ|كفرالشيخ|دسوق|فوه|مطوبس/, 'kafrelsheikh'],
  [/الفيوم|الفيوم|سنورس|اطسا|أطسا/, 'faiyum'],
  [/بني سويف|بنى سويف|الواسطى|ناصر|ببا|الفشن/, 'benisuef'],
  [/المنيا|المنيا|ملوي|ملوى|بني مزار|سمالوط|مغاغه|مغاغة|ابو قرقاص|أبو قرقاص/, 'minya'],
  [/اسيوط|أسيوط|ديروط|القوصيه|القوصية|ابنوب|أبنوب|منفلوط|ابوتيج|أبوتيج|صدفا/, 'asyut'],
  [/سوهاج|سوهاج|طهطا|جرجا|البلينا|اخميم|أخميم|المنشاه|المنشأة|ساقلته|ساقلتة/, 'sohag'],
  [/قنا|قنا|نجع حمادي|دشنا|قفط|ابو تشت|أبو تشت/, 'qena'],
  [/الاقصر|الأقصر|ارمنت|أرمنت|اسنا|إسنا|الطود/, 'luxor'],
  [/اسوان|أسوان|كوم امبو|كوم أمبو|ادفو|إدفو|دراو/, 'aswan'],
  [/البحر الاحمر|البحر الأحمر|الغردقه|الغردقة|سفاجا|مرسي علم|مرسى علم/, 'redsea'],
  [/مرسي مطروح|مرسى مطروح|مطروح|سيوه|سيوة|الضبعه|الضبعة/, 'matrouh'],
];

function cityToGov(city) {
  const c = String(city || '').replace(/[\u064B-\u065F]/g, '').trim();
  if (!c) return 'other';
  for (const [re, slug] of CITY_GOV) if (re.test(c)) return slug;
  return 'other';
}

function decodeEnt(s) {
  return String(s || '')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ');
}

async function source4sw() {
  const counts = { scanned: 0, used: 0, unknown: 0, new: 0 };
  const r = await get('https://4sw.app/category/3/23/mobile-phones', { timeout: 25000 });
  const blocked = looksBlocked(r.status, r.body, r.url);
  if (blocked) return { status: 'blocked', note: blocked, ads: [], counts };
  if (r.status !== 200) return { status: 'error', note: `HTTP ${r.status}`, ads: [], counts };

  const ads = [];
  const seen = new Set();
  const chunks = r.body.split(/<app-item-card-row/).slice(1);
  for (const c of chunks) {
    const link = c.match(/class="innerLink text-reset"[^>]*title="([^"]*)"[^>]*href="([^"]*)"/);
    if (!link) continue;
    const idm = link[2].match(/advertisement\/(\d+)/);
    if (!idm || seen.has(idm[1])) continue;
    seen.add(idm[1]);
    counts.scanned++;

    const title = decodeEnt(link[1]).trim();
    const desc = decodeEnt((c.match(/class="item_description"[^>]*>([\s\S]*?)<\/span>/) || [])[1] || '').trim();
    const priceRaw = (c.match(/class="item_price"[\s\S]*?<b>([\d,]+)<\/b>/) || [])[1] || '';
    const price = priceRaw ? Number(priceRaw.replace(/,/g, '')) : null;
    const city = decodeEnt((c.match(/name="map-marker"[\s\S]{0,500}?<\/app-svg-icon>\s*([^<]{2,40})</) || [])[1] || '').trim();
    const img = (c.match(/<img[^>]+src="(https:\/\/images\.4sw\.app[^"]+)"/) || [])[1] || '';

    const cond = classifyCondition(title, desc, '');
    if (cond === 'new') { counts.new++; continue; }
    if (cond === 'used') counts.used++; else counts.unknown++;

    ads.push({
      id: `4sw:${idm[1]}`,
      source: '4sw',
      sourceName: 'فورسواب',
      title: title.slice(0, 130),
      price,
      url: 'https://4sw.app' + link[2],
      image: img,
      gov: cityToGov(city),
      city: city.slice(0, 30),
      cond
    });
  }

  if (!counts.scanned) return { status: 'empty', note: 'الصفحة اتقرأت بس مفيهاش إعلانات', ads: [], counts };
  return { status: 'ok', note: '', ads, counts };
}

/* ---------------- merge ---------------- */

async function loadPrev() {
  try {
    if (!existsSync(OUT)) return { ads: [] };
    return JSON.parse(await readFile(OUT, 'utf8'));
  } catch { return { ads: [] }; }
}

async function main() {
  const cfg = existsSync(CONFIG) ? JSON.parse(await readFile(CONFIG, 'utf8')) : {};
  const coverage = (cfg.governorates && cfg.governorates.length) ? cfg.governorates : DEFAULT_COVERAGE;
  const pagesCfg = cfg.pagesPerGov;
  const pagesFor = (slug) => {
    if (pagesCfg && typeof pagesCfg === 'object') {
      const v = Number(pagesCfg[slug] || pagesCfg.default);
      return v > 0 ? v : 2;
    }
    const v = Number(pagesCfg);
    return v > 0 ? v : 2;
  };

  const prevRaw = await loadPrev();
  const prev = (prevRaw.version === VERSION && Array.isArray(prevRaw.ads)) ? prevRaw : { ads: [] };
  const prevById = new Map((prev.ads || []).map(a => [a.id + '@' + a.gov, a]));

  const govs = {};
  const collected = [];
  let okGovs = 0, blockedGovs = 0, scannedTotal = 0, usedTotal = 0, newTotal = 0, unknownTotal = 0;

  for (const slug of coverage) {
    log(`sweep ${slug} (${GOV[slug] || '?'})`);
    let res;
    try {
      res = await sweepGovernorate(slug, pagesFor(slug));
    } catch (e) {
      res = { status: 'error', note: String(e.message).slice(0, 100), ads: [], counts: { scanned: 0, used: 0, unknown: 0, new: 0 } };
    }
    const c = res.counts || { scanned: 0, used: 0, unknown: 0, new: 0 };
    log(`  -> ${res.status} ${res.note || ''} scanned=${c.scanned} used=${c.used} unknown=${c.unknown} new=${c.new}`);
    govs[slug] = {
      name: GOV[slug] || slug,
      status: res.status,
      note: res.note || '',
      scanned: c.scanned,
      used: c.used,
      unknown: c.unknown,
      new: c.new,
      checkedAt: iso
    };
    if (res.status === 'ok') okGovs++;
    if (res.status === 'blocked') blockedGovs++;
    scannedTotal += c.scanned;
    usedTotal += c.used;
    newTotal += c.new;
    unknownTotal += c.unknown;
    for (const ad of res.ads) collected.push(ad);
    await sleep(700);
  }

  // المصدر التاني: 4sw.app
  let s4 = { status: 'error', note: '', ads: [], counts: { scanned: 0, used: 0, unknown: 0, new: 0 } };
  try {
    s4 = await source4sw();
    log(`  4sw: ${s4.status} ${s4.note || ''} scanned=${s4.counts.scanned} used=${s4.counts.used} unknown=${s4.counts.unknown} new=${s4.counts.new}`);
  } catch (e) {
    s4 = { status: 'error', note: String(e.message).slice(0, 100), ads: [], counts: { scanned: 0, used: 0, unknown: 0, new: 0 } };
  }
  for (const ad of s4.ads) collected.push(ad);
  scannedTotal += s4.counts.scanned; usedTotal += s4.counts.used; unknownTotal += s4.counts.unknown; newTotal += s4.counts.new;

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

  const ads = [];
  const seen = new Set();
  for (const ad of collected) {
    const key = ad.id + '@' + ad.gov;
    if (seen.has(key)) continue;
    seen.add(key);
    const old = prevById.get(key);
    ads.push({ ...ad, firstSeen: old && old.firstSeen ? old.firstSeen : iso, lastSeen: iso });
  }
  // إعلانات قديمة (مستعمل/غير مكتوب) لسه في آخر ٣٠ يوم ومش ظهرت المرة دي
  const cutoff = Date.now() - 30 * 24 * 3600 * 1000;
  for (const old of prev.ads || []) {
    if (old.cond === 'new') continue;
    const key = old.id + '@' + old.gov;
    if (seen.has(key)) continue;
    if (new Date(old.lastSeen || old.firstSeen || 0).getTime() < cutoff) continue;
    ads.push(old);
  }
  // المستعمل المكتوب الأول
  ads.sort((a, b) => {
    if (a.cond !== b.cond) return a.cond === 'used' ? -1 : 1;
    return new Date(b.firstSeen) - new Date(a.firstSeen);
  });

  const sources = [{
    id: 'opensooq',
    name: 'السوق المفتوح',
    status: okGovs ? 'ok' : (blockedGovs ? 'blocked' : 'empty'),
    note: blockedGovs ? `${blockedGovs} محافظة رجّعت حجب` : '',
    count: ads.length - s4.ads.length,
    scanned: scannedTotal - s4.counts.scanned,
    used: usedTotal - s4.counts.used,
    unknown: unknownTotal - s4.counts.unknown,
    newExcluded: newTotal - s4.counts.new,
    checkedAt: iso
  }, {
    id: '4sw',
    name: 'فورسواب',
    status: s4.status,
    note: s4.note || '',
    count: s4.ads.length,
    scanned: s4.counts.scanned,
    used: s4.counts.used,
    unknown: s4.counts.unknown,
    newExcluded: s4.counts.new,
    checkedAt: iso
  }, ...extra];

  const out = {
    version: VERSION,
    updatedAt: iso,
    coverage,
    coverageNames: coverage.reduce((m, s) => { m[s] = GOV[s] || s; return m; }, {}),
    pagesPerGov: pagesCfg || 2,
    conditionRule: 'جديد بيتستبعد. مستعمل = الحالة مكتوبة في الإعلان. غير مكتوب = بيتعرض مع توضيح.',
    govs,
    sources,
    totalAds: ads.length,
    ads: ads.slice(0, 1600)
  };

  await writeFile(OUT, JSON.stringify(out, null, 1) + '\n', 'utf8');
  log(`wrote ${OUT}: ${out.ads.length} ads | scanned=${scannedTotal} used=${usedTotal} unknown=${unknownTotal} newExcluded=${newTotal}`);
}

main().catch(e => { console.error('[watch] fatal', e); process.exit(1); });

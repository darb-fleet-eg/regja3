#!/usr/bin/env node
/**
 * رجّعه — صفحات الأسعار العامة (بتتقرا من جوجل)
 *
 * بيقرا prices.json اللي prices.mjs بيكتبه، وبيكتب صفحات HTML جاهزة (مش JavaScript)
 * لكل موديل عنده إعلانات مستعملة كفاية، + صفحة فهرس + sitemap.xml + robots.txt.
 *
 * قواعد ثابتة:
 *  - مفيش صفحة لموديل أقل من MIN_ADS إعلان مستعمل.
 *  - مفيش رقم مش موجود في prices.json. الصفحة بتعرض وسيط ونطاق وعدد الإعلانات بس.
 *  - مفيش أي إعلان أو لينك إعلان في الصفحات — أرقام مجمّعة بس.
 *  - المخرَج ثابت: نفس prices.json = نفس الملفات بالحرف (مفيش تواريخ تشغيل).
 *
 * التشغيل:
 *   node price-pages.mjs                  # prices.json → ./price + sitemap + robots
 *   node price-pages.mjs --prices=prices.json --out=.
 */

import { readFile, writeFile, mkdir, rm, readdir } from 'node:fs/promises';
import path from 'node:path';

const args = {};
for (const a of process.argv.slice(2)) {
  const m = a.match(/^--([^=]+)=(.*)$/);
  if (m) args[m[1]] = m[2];
}

const PRICES = args.prices || 'prices.json';
const OUT = path.resolve(args.out || '.');
const SITE = 'https://regja3.web.app';
const MIN_ADS = 6;           // نفس حد شاشة الأسعار في التطبيق: ٦ إعلانات أو أكتر
const MIN_GOV_ADS = 3;       // نفس حد المحافظة في التطبيق

const BRAND_AR = {
  iphone: 'ايفون', samsung: 'سامسونج', xiaomi: 'شاومي', redmi: 'ريدمي', oppo: 'أوبو',
  realme: 'ريلمي', huawei: 'هواوي', honor: 'هونر', infinix: 'إنفينكس', tecno: 'تكنو',
  vivo: 'فيفو', nokia: 'نوكيا', oneplus: 'ون بلس', apple: 'أبل'
};
const WORD_AR = {
  pro: 'برو', max: 'ماكس', plus: 'بلس', ultra: 'ألترا', mini: 'ميني', lite: 'لايت',
  note: 'نوت', prime: 'برايم', neo: 'نيو', edge: 'إيدج', fe: 'إف إي', se: 'إس إي',
  reno: 'رينو', nova: 'نوفا', spark: 'سبارك', hot: 'هوت', smart: 'سمارت', poco: 'بوكو'
};
const MONTHS_AR = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];

const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const nf = new Intl.NumberFormat('en-US');
const money = n => (n == null || isNaN(n)) ? '—' : nf.format(Math.round(n)) + ' جنيه';
const plain = n => (n == null || isNaN(n)) ? '—' : nf.format(Math.round(n));

function modelNameAr(m) {
  const brand = BRAND_AR[m.brand] || '';
  const rest = String(m.name || '').split(' ').slice(1).map(w => WORD_AR[w.toLowerCase()] || w).join(' ');
  return (brand + ' ' + rest).trim();
}

function arDate(iso) {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  return d.getUTCDate() + ' ' + MONTHS_AR[d.getUTCMonth()] + ' ' + d.getUTCFullYear();
}
function isoDay(iso) {
  const d = new Date(iso);
  return isNaN(d.getTime()) ? '' : d.toISOString().slice(0, 10);
}

const usedOf = m => (m.byCond && m.byCond.used) || m.all || { n: 0 };

/* ---------------- الستايل المشترك ---------------- */
const CSS = `
:root{--bg:#F4F6F7;--card:#fff;--ink:#0F1F29;--ink2:#2C3E49;--muted:#5C6B75;--line:#E2E8EB;
--primary:#0D5C52;--soft:#E7F1EF;--amber:#7A5200;--amber-soft:#FBF3E2;--r:18px}
*{box-sizing:border-box}
html,body{margin:0;padding:0}
body{background:var(--bg);color:var(--ink);font-family:'IBM Plex Sans Arabic',system-ui,-apple-system,'Segoe UI',Tahoma,sans-serif;
font-size:16px;line-height:1.75;-webkit-font-smoothing:antialiased}
a{color:var(--primary);text-decoration:none}
a:hover{text-decoration:underline}
.wrap{max-width:720px;margin:0 auto;padding:0 16px 48px}
header.top{border-bottom:1px solid var(--line);background:#fff}
header.top .wrap{padding:12px 16px;display:flex;align-items:center;justify-content:space-between;gap:12px}
.brand{display:flex;align-items:center;gap:8px;font-weight:700;font-size:17px;color:var(--ink)}
.brand .mark{width:30px;height:30px;border-radius:9px;background:var(--primary);color:#fff;display:grid;place-items:center;font-size:15px}
header.top nav a{font-size:13.5px;color:var(--muted)}
main{padding-top:20px}
h1{font-size:26px;line-height:1.4;margin:6px 0 4px;letter-spacing:-.2px}
h2{font-size:19px;margin:30px 0 8px}
p{margin:10px 0}
.sub{color:var(--muted);font-size:14px;margin:0}
.crumbs{font-size:12.5px;color:var(--muted);margin-bottom:6px}
.crumbs a{color:var(--muted)}
.card{background:var(--card);border:1px solid var(--line);border-radius:var(--r);padding:20px;margin:16px 0;box-shadow:0 1px 2px rgba(15,31,41,.04)}
.big{text-align:center}
.big .k{font-size:13px;color:var(--muted)}
.big .num{font-size:38px;font-weight:700;color:var(--primary);letter-spacing:-1px;margin:2px 0}
.big .range{font-size:15px;color:var(--ink2)}
.stats{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-top:16px;border-top:1px solid var(--line);padding-top:14px}
.stats div{text-align:center}
.stats b{display:block;font-size:16px}
.stats span{font-size:12px;color:var(--muted)}
.cta{display:block;background:var(--primary);color:#fff;text-align:center;padding:15px 18px;border-radius:14px;font-weight:600;margin:18px 0 6px}
.cta:hover{background:#0A4A42;text-decoration:none;color:#fff}
.cta small{display:block;font-weight:400;font-size:12.5px;opacity:.85;margin-top:2px}
.ghost{display:block;text-align:center;border:1px solid var(--line);background:#fff;border-radius:14px;padding:12px;font-size:14.5px}
.note{background:var(--amber-soft);color:var(--amber);border-radius:14px;padding:14px 16px;font-size:13.5px;margin:16px 0}
.src{font-size:13px;color:var(--muted);margin-top:10px}
table{width:100%;border-collapse:collapse;font-size:14px;background:#fff;border:1px solid var(--line);border-radius:var(--r);overflow:hidden}
th,td{padding:9px 12px;text-align:start;border-bottom:1px solid var(--line)}
th{font-size:12.5px;color:var(--muted);font-weight:600;background:#FAFCFC}
tr:last-child td{border-bottom:0}
.faq dt{font-weight:600;margin-top:14px}
.faq dd{margin:2px 0 0;color:var(--ink2);font-size:14.5px}
.related{display:flex;flex-wrap:wrap;gap:8px;margin-top:10px}
.related a{border:1px solid var(--line);background:#fff;border-radius:999px;padding:7px 13px;font-size:13.5px}
.related a b{font-weight:600}
footer{border-top:1px solid var(--line);margin-top:36px;padding-top:18px;font-size:13px;color:var(--muted)}
footer a{color:var(--muted);text-decoration:underline}
ul.models{list-style:none;padding:0;margin:10px 0 0}
ul.models li{border-bottom:1px solid var(--line);padding:11px 2px;display:flex;justify-content:space-between;align-items:baseline;gap:10px}
ul.models li:last-child{border-bottom:0}
ul.models .nm{font-weight:600}
ul.models .nm small{display:block;font-weight:400;color:var(--muted);font-size:12px}
ul.models .pr{white-space:nowrap;color:var(--primary);font-weight:600}
ul.models .pr small{display:block;color:var(--muted);font-weight:400;font-size:12px;text-align:end}
h3{font-size:15px;margin:18px 0 6px;color:var(--ink2)}
`;

const HEAD_FONTS = '<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin><link href="https://fonts.googleapis.com/css2?family=IBM+Plex+Sans+Arabic:wght@400;500;600;700&display=swap" rel="stylesheet">';

function shell({ title, desc, canonical, jsonld, body }) {
  return `<!doctype html>
<html lang="ar" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(desc)}">
<meta name="robots" content="index,follow,max-image-preview:large">
<link rel="canonical" href="${esc(canonical)}">
<meta property="og:type" content="article">
<meta property="og:site_name" content="رجعه">
<meta property="og:locale" content="ar_EG">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(desc)}">
<meta property="og:url" content="${esc(canonical)}">
<meta property="og:image" content="${SITE}/icon-512.png">
<meta name="twitter:card" content="summary">
<meta name="theme-color" content="#0D5C52">
<link rel="icon" href="/icon.svg" type="image/svg+xml">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
${HEAD_FONTS}
<style>${CSS}</style>
${jsonld ? `<script type="application/ld+json">${JSON.stringify(jsonld)}</script>` : ''}
</head>
<body>
<header class="top"><div class="wrap">
  <a class="brand" href="${SITE}/"><span class="mark">ر</span> رجعه</a>
  <nav><a href="${SITE}/price/">كل الأسعار</a></nav>
</div></header>
<div class="wrap">
${body}
<footer>
  <p><b>رجعه</b> تطبيق مجاني بيساعدك تلاقي موبايلك لو اتسرق، ويوريك سعر المستعمل من إعلانات حقيقية.</p>
  <p><a href="${SITE}/">افتح رجعه</a> · <a href="${SITE}/price/">كل أسعار الموبايلات المستعملة</a></p>
</footer>
</div>
</body>
</html>
`;
}

/* ---------------- صفحة موديل ---------------- */
function modelPage(m, pub, updatedIso) {
  const st = usedOf(m);
  const ar = modelNameAr(m);
  const url = `${SITE}/price/${m.key}/`;
  const date = arDate(updatedIso);
  const year = new Date(updatedIso).getUTCFullYear();
  const title = `سعر ${m.name} المستعمل في مصر ${year} — ${plain(st.med)} جنيه | رجعه`;
  const desc = `سعر ${m.name} المستعمل في مصر حوالي ${plain(st.med)} جنيه، والغالب بين ${plain(st.p25)} و${plain(st.p75)} جنيه. الرقم محسوب من ${st.n} إعلان مستعمل حقيقي معروض للبيع. آخر تحديث ${date}.`;

  const govRows = Object.entries(m.govs || {})
    .map(([slug, g]) => ({ slug, g, s: (g.byCond && g.byCond.used) || g }))
    .filter(x => x.g && x.g.status === 'ok' && (x.s.n || 0) >= MIN_GOV_ADS)
    .sort((a, b) => (b.s.n || 0) - (a.s.n || 0))
    .slice(0, 10);

  const related = pub.filter(x => x.key !== m.key)
    .sort((a, b) => (a.brand === m.brand ? -1 : 0) - (b.brand === m.brand ? -1 : 0) || usedOf(b).n - usedOf(a).n)
    .slice(0, 8);

  const body = `
<div class="crumbs"><a href="${SITE}/">رجعه</a> · <a href="${SITE}/price/">أسعار الموبايلات المستعملة</a> · ${esc(m.name)}</div>
<main>
  <h1>سعر ${esc(m.name)} المستعمل في مصر</h1>
  <p class="sub">${esc(ar)} · آخر تحديث ${esc(date)}</p>

  <div class="card big">
    <div class="k">السعر السائد (الوسيط)</div>
    <div class="num">${money(st.med)}</div>
    <div class="stats">
      <div><b>${plain(st.n)}</b><span>إعلان اتحسب</span></div>
      <div><b>${money(st.p25)}</b><span>الغالب من</span></div>
      <div><b>${money(st.p75)}</b><span>الغالب لـ</span></div>
    </div>
  </div>

  <p class="src">الأرقام دي محسوبة من <b>${plain(st.n)} إعلان مستعمل حقيقي</b> معروض للبيع في مصر، اتقرت من إعلانات السوق المفتوح في المحافظات. الصفحة بتتحدث لوحدها كل ما نوصل بأرقام جديدة.</p>

  <a class="cta" href="${SITE}/?m=${encodeURIComponent(m.key)}#/price">شوف سعر موبايلك على رجعه<small>مجاني، من غير تسجيل دخول</small></a>

  <div class="note"><b>اقرا الرقم صح:</b> دي <b>أسعار مطلوبة</b> في إعلانات معروضة للبيع، مش أسعار بيع مؤكدة — يعني فيه مكان للتفاوض. الأرقام الشاذة (سعر أقل أو أعلى بكتير من الباقي) بنستبعدها من الحساب.</div>

  <h2>إزاي طلعنا الرقم ده؟</h2>
  <p>بنقرا إعلانات المستعمل في قسم الموبايلات، وبنعرف الموديل من عنوان الإعلان نفسه، وبنستبعد الإعلانات اللي مش موبايلات (ساعات، سماعات، قطع غيار) والأسعار الشاذة. بعدين بنحسب <b>الوسيط</b>: السعر اللي في النص — نص الإعلانات أقل منه ونصها أغلى، عشان إعلان واحد غالي أو رخيص ميفسدش الرقم. عدد الإعلانات اللي الرقم مبني عليها مكتوب فوق، ومفيش رقم من غير إعلانات حقيقية وراه.</p>

  <h2>سعر ${esc(m.name)} المستعمل في المحافظات</h2>
  ${govRows.length ? `<table>
    <tr><th>المحافظة</th><th>الوسيط</th><th>عدد الإعلانات</th></tr>
    ${govRows.map(x => `<tr><td>${esc(x.g.name)}</td><td>${money(x.s.med)}</td><td>${plain(x.s.n)}</td></tr>`).join('\n    ')}
  </table>
  <p class="src">المحافظات اللي عندنا فيها ${MIN_GOV_ADS} إعلانات مستعمل أو أكتر للموديل ده. المحافظات التانية عدد الإعلانات فيها أقل، فمش بنطلع منها رقم.</p>`
  : `<p>عدد إعلانات ${esc(m.name)} المستعمل في محافظة واحدة لسه أقل من ${MIN_GOV_ADS}، فمش بنطلع رقم لكل محافظة — الرقم فوق على مستوى مصر كلها.</p>`}

  <h2>أسئلة شائعة</h2>
  <dl class="faq">
    <dt>الأسعار دي نهائية؟</dt>
    <dd>لأ. دي أسعار مطلوبة في الإعلانات، والتفاوض وحالة الجهاز بيغيّروا السعر النهائي.</dd>
    <dt>ليه الرقم بيختلف عن آخر مرة؟</dt>
    <dd>عشان بيتبني من الإعلانات المعروضة دلوقتي. كل ما إعلانات جديدة تظهر أو قديمة تتشال، الوسيط بيتحرك.</dd>
    <dt>أعرف سعر موبايلي أنا بكام؟</dt>
    <dd>افتح رجعه واختار موديلك من شاشة «موبايلك بيساوي كام؟» — نفس الأرقام دي، وتقدر تشوفها لمحافظتك.</dd>
  </dl>

  <h2>موديلات تانية</h2>
  <div class="related">
    ${related.map(x => `<a href="/price/${esc(x.key)}/"><b>${esc(x.name)}</b> · ${plain(usedOf(x).med)}</a>`).join('\n    ')}
    <a href="/price/">كل الموديلات</a>
  </div>
</main>`;

  const jsonld = {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'WebPage',
        name: title,
        description: desc,
        url,
        inLanguage: 'ar',
        dateModified: updatedIso,
        isPartOf: { '@type': 'WebSite', name: 'رجعه', url: `${SITE}/` }
      },
      {
        '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: 'رجعه', item: `${SITE}/` },
          { '@type': 'ListItem', position: 2, name: 'أسعار الموبايلات المستعملة', item: `${SITE}/price/` },
          { '@type': 'ListItem', position: 3, name: m.name, item: url }
        ]
      }
    ]
  };

  return shell({ title, desc, canonical: url, jsonld, body });
}

/* ---------------- صفحة الفهرس ---------------- */
function indexPage(pub, updatedIso) {
  const date = arDate(updatedIso);
  const url = `${SITE}/price/`;
  const title = `أسعار الموبايلات المستعملة في مصر — ${pub.length} موديل بأرقام من إعلانات حقيقية | رجعه`;
  const desc = `أسعار الموبايلات المستعملة في مصر محدَّثة ${date}: ${pub.slice(0, 4).map(m => m.name + ' ' + plain(usedOf(m).med) + ' جنيه').join('، ')} وغيرها. كل رقم محسوب من إعلانات مستعمل حقيقية، وعدد الإعلانات مكتوب معاه.`;

  const brands = {};
  pub.forEach(m => { (brands[m.brand || 'other'] = brands[m.brand || 'other'] || []).push(m); });
  const order = Object.keys(brands).sort((a, b) => brands[b].length - brands[a].length);

  const body = `
<div class="crumbs"><a href="${SITE}/">رجعه</a> · أسعار الموبايلات المستعملة</div>
<main>
  <h1>أسعار الموبايلات المستعملة في مصر</h1>
  <p class="sub">أرقام من إعلانات مستعمل حقيقية · آخر تحديث ${esc(date)}</p>

  <p>الصفحة دي بتجمع سعر كل موديل مستعمل عندنا فيه ستة إعلانات أو أكتر. الرقم اللي بتشوفه هو <b>الوسيط</b> — السعر اللي في نص الإعلانات — وجنبه عدد الإعلانات اللي اتحسب منها، عشان تعرف الرقم مبني على كام إعلان فعلاً.</p>

  <a class="cta" href="${SITE}/">افتح رجعه — شوف سعر موبايلك<small>مجاني، من غير تسجيل دخول</small></a>

  ${order.map(b => `
  <h2>${esc(BRAND_AR[b] || b)}</h2>
  <ul class="models">
    ${brands[b].sort((x, y) => usedOf(y).n - usedOf(x).n).map(m => `<li>
      <span class="nm"><a href="/price/${esc(m.key)}/">${esc(m.name)}</a><small>${esc(modelNameAr(m))}</small></span>
      <span class="pr">${money(usedOf(m).med)}<small>${plain(usedOf(m).n)} إعلان</small></span>
    </li>`).join('\n    ')}
  </ul>`).join('\n')}

  <div class="note"><b>ملاحظة مهمة:</b> الأرقام دي أسعار مطلوبة في إعلانات معروضة للبيع، مش أسعار بيع مؤكدة. الموديلات اللي إعلاناتها أقل من ${MIN_ADS} مش بنطلعها هنا، ومش بنطلع رقم من غير إعلانات حقيقية وراه.</div>
</main>`;

  const jsonld = {
    '@context': 'https://schema.org',
    '@type': 'CollectionPage',
    name: title,
    description: desc,
    url,
    inLanguage: 'ar',
    dateModified: updatedIso,
    isPartOf: { '@type': 'WebSite', name: 'رجعه', url: `${SITE}/` }
  };

  return shell({ title, desc, canonical: url, jsonld, body });
}

/* ---------------- التنفيذ ---------------- */
async function main() {
  const raw = JSON.parse(await readFile(PRICES, 'utf8'));
  const updatedIso = raw.updatedAt || new Date().toISOString();
  const models = Array.isArray(raw.models) ? raw.models : [];
  const pub = models
    .filter(m => /^[a-z0-9-]+$/.test(m.key || '') && (usedOf(m).n || 0) >= MIN_ADS && usedOf(m).med > 0)
    .sort((a, b) => usedOf(b).n - usedOf(a).n);

  const priceDir = path.join(OUT, 'price');
  await rm(priceDir, { recursive: true, force: true });
  await mkdir(priceDir, { recursive: true });

  for (const m of pub) {
    const dir = path.join(priceDir, m.key);
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, 'index.html'), modelPage(m, pub, updatedIso));
  }
  await writeFile(path.join(priceDir, 'index.html'), indexPage(pub, updatedIso));

  const day = isoDay(updatedIso);
  const urls = [
    { loc: `${SITE}/`, pri: '1.0', freq: 'weekly' },
    { loc: `${SITE}/price/`, pri: '0.8', freq: 'daily' },
    ...pub.map(m => ({ loc: `${SITE}/price/${m.key}/`, pri: '0.7', freq: 'daily' }))
  ];
  const sitemap = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.map(u => `  <url>
    <loc>${u.loc}</loc>
    <lastmod>${day}</lastmod>
    <changefreq>${u.freq}</changefreq>
    <priority>${u.pri}</priority>
  </url>`).join('\n')}
</urlset>
`;
  await writeFile(path.join(OUT, 'sitemap.xml'), sitemap);
  await writeFile(path.join(OUT, 'robots.txt'), `User-agent: *\nAllow: /\n\nSitemap: ${SITE}/sitemap.xml\n`);

  console.log(`[price-pages] ${pub.length} صفحة موديل + صفحة فهرس + sitemap + robots → ${priceDir}`);
  console.log('[price-pages] ' + pub.map(m => `${m.key}(${usedOf(m).n})`).join(' '));
}

main().catch(e => { console.error(e); process.exit(1); });

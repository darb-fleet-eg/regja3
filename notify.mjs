#!/usr/bin/env node
/**
 * رجّعه — إرسال إشعارات Web Push للإعلانات المطابقة للاشتراكات المحفوظة.
 * بيشتغل بعد watch.mjs في GitHub Actions.
 * الأسرار: FIREBASE_SERVICE_ACCOUNT (JSON)، VAPID_PUBLIC، VAPID_PRIVATE.
 */
import { readFile } from 'node:fs/promises';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const webpush = require('web-push');

const PROJECT = 'regja3';
const SA = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT || '{}');
const VAPID_PUBLIC = process.env.VAPID_PUBLIC || '';
const VAPID_PRIVATE = process.env.VAPID_PRIVATE || '';
const VAPID_SUBJECT = process.env.VAPID_SUBJECT || 'mailto:noreply@regja3.web.app';

if (!SA.client_email || !VAPID_PUBLIC || !VAPID_PRIVATE) {
  console.log('[notify] الأسرار ناقصة — تخطي');
  process.exit(0);
}
webpush.setVapidDetails(VAPID_SUBJECT, VAPID_PUBLIC, VAPID_PRIVATE);

function b64u(buf) { return Buffer.from(buf).toString('base64url'); }

async function accessToken() {
  const now = Math.floor(Date.now() / 1000);
  const header = b64u(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claim = b64u(JSON.stringify({
    iss: SA.client_email,
    scope: 'https://www.googleapis.com/auth/datastore',
    aud: 'https://oauth2.googleapis.com/token',
    iat: now,
    exp: now + 3600
  }));
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(header + '.' + claim);
  const sig = b64u(signer.sign(SA.private_key));
  const body = new URLSearchParams({
    grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
    assertion: header + '.' + claim + '.' + sig
  });
  const r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body });
  const j = await r.json();
  if (!j.access_token) throw new Error('token failed: ' + JSON.stringify(j).slice(0, 200));
  return j.access_token;
}

async function listWatches(token) {
  const out = [];
  let pageToken = '';
  do {
    const url = `https://firestore.googleapis.com/v1/projects/${PROJECT}/databases/(default)/documents/watches?pageSize=200${pageToken ? '&pageToken=' + pageToken : ''}`;
    const r = await fetch(url, { headers: { authorization: 'Bearer ' + token } });
    const j = await r.json();
    for (const d of j.documents || []) out.push({ name: d.name, id: d.name.split('/').pop(), fields: d.fields || {} });
    pageToken = j.nextPageToken || '';
  } while (pageToken);
  return out;
}

function val(f, k) { return f[k] ? (f[k].stringValue || f[k].booleanValue || f[k].timestampValue || '') : ''; }

async function patch(token, doc, fields) {
  const url = `https://firestore.googleapis.com/v1/${doc}?updateMask.fieldPaths=sent&updateMask.fieldPaths=lastNotifiedAt`;
  await fetch(url, {
    method: 'PATCH',
    headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    body: JSON.stringify({ fields })
  });
}

/* نفس منطق المطابقة في التطبيق */
const BG = [
  ['iphone','apple','ايفون','أيفون'], ['samsung','galaxy','سامسونج','جالكسي','جلاكسى'],
  ['redmi','ريدمي'], ['xiaomi','شاومي'], ['oppo','اوبو','أوبو'], ['realme','ريلمي'],
  ['huawei','هواوي'], ['honor','هونر'], ['infinix','انفينكس'], ['tecno','تكنو'],
  ['nokia','نوكيا'], ['vivo','فيفو'], ['oneplus','ون']
];
const SUF = ['pro','max','plus','ultra','mini','lite','se','fe','prime','neo','s','e','core','fan','edition','5g','4g','lte','برو','ماكس','بلس','الترا','لايت','ميني','نوت','برايم','بريم'];
const STOP = ['mobile','phone','موبايل','هاتف','جوال','للبيع','مستعمل','استعمال'];

function toks(t) {
  return String(t || '').replace(/[\u0660-\u0669]/g, d => String(d.charCodeAt(0) - 0x0660)).toLowerCase()
    .replace(/[\u064B-\u065F\u0640]/g, '').replace(/[^a-z0-9\u0621-\u064A]+/g, ' ').trim().split(' ').filter(Boolean);
}
function matchInfo(title, query) {
  const t = toks(title); const q = toks(query);
  if (!t.length || !q.length) return false;
  const group = BG.find(g => q.some(x => g.includes(x))) || null;
  if (group && !t.some(x => group.includes(x))) return false;
  const model = q.filter(x => !(group || []).includes(x) && STOP.indexOf(x) === -1);
  if (!model.length) return t.some(x => /[0-9]/.test(x));
  const qS = model.filter(x => SUF.includes(x)); const tS = t.filter(x => SUF.includes(x));
  if (tS.some(x => !qS.includes(x))) return false;
  const need = model.filter(x => !SUF.includes(x));
  return need.every(x => t.includes(x));
}

async function main() {
  const data = JSON.parse(await readFile('ads.json', 'utf8'));
  const ads = data.ads || [];
  const token = await accessToken();

  // إعلانات ماركت محفوظة في Firestore (مجموعة fbads) — بنضمها عشان التنبيهات تشملها
  try {
    const r = await fetch(`https://firestore.googleapis.com/v1/projects/${PROJECT}/databases/(default)/documents/fbads?pageSize=300`, { headers: { authorization: 'Bearer ' + token } });
    const j = await r.json();
    for (const d of j.documents || []) {
      const f = d.fields || {};
      const gs = k => (f[k] && f[k].stringValue) || '';
      let pr = null;
      if (f.price) { if (f.price.integerValue != null) pr = Number(f.price.integerValue); else if (f.price.doubleValue != null) pr = Number(f.price.doubleValue); }
      ads.push({ id: gs('id') || d.name.split('/').pop(), title: gs('title'), price: pr, gov: gs('gov'), url: gs('url'), source: 'facebook', firstSeen: gs('ts') });
    }
    console.log('[notify] marketplace ads:', ads.filter(a => a.source === 'facebook').length);
  } catch (e) {
    console.log('[notify] fbads fetch failed:', e.message);
  }
  const watches = await listWatches(token);
  console.log('[notify] watches:', watches.length);

  let sentCount = 0;
  for (const w of watches) {
    if (val(w.fields, 'active') === false) continue;
    const model = val(w.fields, 'model');
    const gov = val(w.fields, 'gov') || 'cairo';
    const endpoint = val(w.fields, 'endpoint');
    const p256dh = val(w.fields, 'p256dh');
    const auth = val(w.fields, 'auth');
    const sent = (w.fields.sent && w.fields.sent.arrayValue && w.fields.sent.arrayValue.values || []).map(v => v.stringValue);
    if (!model || !endpoint || !p256dh || !auth) continue;

    const matches = ads.filter(a => (gov === 'all' || (a.gov || a.governorate) === gov) && matchInfo(a.title, model) && sent.indexOf(a.id) === -1);
    if (!matches.length) continue;

    const ad = matches[0];
    const body = `${ad.title.slice(0, 70)} — ${ad.price ? ad.price.toLocaleString('en-US') + ' جنيه' : 'السعر مش مكتوب'}`;
    try {
      await webpush.sendNotification({ endpoint, keys: { p256dh, auth } }, JSON.stringify({
        title: 'رجّعه — إعلان مطابق لموديلك',
        body,
        url: ad.url,
        tag: ad.id
      }));
      sentCount++;
      const newSent = sent.concat(matches.map(m => m.id)).slice(-200);
      await patch(token, w.name, {
        sent: { arrayValue: { values: newSent.map(id => ({ stringValue: id })) } },
        lastNotifiedAt: { timestampValue: new Date().toISOString() }
      });
      console.log('[notify] sent to', model, gov, ad.id);
    } catch (e) {
      const code = e && e.statusCode;
      console.log('[notify] push failed', code, model);
      if (code === 404 || code === 410) {
        await patch(token, w.name, { active: { booleanValue: false }, sent: { arrayValue: { values: sent.map(id => ({ stringValue: id })) } } });
      }
    }
  }
  console.log('[notify] done, sent', sentCount);
}

main().catch(e => { console.error('[notify] fatal', e.message); process.exit(1); });

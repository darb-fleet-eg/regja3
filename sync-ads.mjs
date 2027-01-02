#!/usr/bin/env node
/**
 * رجّعه — يزامن إعلانات ماركت من marketplace-ads.enc (المشفّر) أو marketplace-ads.json إلى fbads في Firestore.
 * ملف مستقل تمامًا عن ads.json (اللي watch.mjs بيعيد كتابته). لو الملف مش موجود بيخرج 0.
 * idempotent: نفس الإدخال = نفس المستندات (PATCH على نفس الـid).
 * الأسرار: FIREBASE_SERVICE_ACCOUNT (JSON) — بييجي من GitHub Secrets.
 */
import { readFile } from 'node:fs/promises';
import crypto from 'node:crypto';

const PROJECT = 'regja3';
const SA = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT || '{}');
if (!SA.client_email || !SA.private_key) {
  console.log('[sync] مفيش service account — تخطي');
  process.exit(0);
}

let data;
try {
  data = JSON.parse(await readFile('marketplace-ads.json', 'utf8'));
} catch (e) {
  // المسار المشفّر: الملف العلني اتشال 2027-01-02، والحالة بقت بتوصل مشفّرة
  try {
    const enc = JSON.parse(await readFile('marketplace-ads.enc', 'utf8'));
    const key = Buffer.from(process.env.CRAWL_KEY || '', 'hex');
    if (key.length !== 32) {
      console.log('[sync] CRAWL_KEY مش موجود أو غلط — مفيش حاجة تتزامن');
      process.exit(0);
    }
    const buf = Buffer.from(enc.data, 'base64');
    const tag = buf.subarray(buf.length - 16);
    const ct = buf.subarray(0, buf.length - 16);
    const d = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(enc.iv, 'base64'));
    d.setAuthTag(tag);
    data = JSON.parse(Buffer.concat([d.update(ct), d.final()]).toString('utf8'));
    console.log('[sync] فك تشفير marketplace-ads.enc');
  } catch (e2) {
    console.log('[sync] مفيش marketplace-ads.json ولا .enc صالح — مفيش حاجة تتزامن');
    process.exit(0);
  }
}

const ads = (data.ads || []).filter(a => a && a.source === 'facebook' && a.id && a.title);
if (!ads.length) {
  console.log('[sync] مفيش إعلانات في marketplace-ads.json');
  process.exit(0);
}

const b64u = b => Buffer.from(b).toString('base64url');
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
const assertion = header + '.' + claim + '.' + b64u(signer.sign(SA.private_key));
const tr = await fetch('https://oauth2.googleapis.com/token', {
  method: 'POST',
  headers: { 'content-type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion })
});
const tj = await tr.json();
if (!tj.access_token) {
  console.log('[sync] فشل الحصول على توكن:', JSON.stringify(tj).slice(0, 200));
  process.exit(1);
}
const token = tj.access_token;

const stamp = data.updatedAt || new Date().toISOString();
let ok = 0, fail = 0;
for (const a of ads) {
  const id = String(a.id).replace(/[^A-Za-z0-9_-]/g, '');
  if (!id) { fail++; continue; }
  const fields = {
    id: { stringValue: id },
    title: { stringValue: String(a.title).slice(0, 200) },
    gov: { stringValue: String(a.gov || a.governorate || '') },
    url: { stringValue: String(a.url || ('https://www.facebook.com/marketplace/item/' + id + '/')) },
    model: { stringValue: String(a.model || '') },
    ts: { stringValue: String(a.firstSeen || a.ts || stamp) },
    price: (a.price == null || a.price === '' || isNaN(Number(a.price)))
      ? { nullValue: null }
      : { integerValue: String(Math.round(Number(a.price))) }
  };
  const mask = Object.keys(fields).map(k => 'updateMask.fieldPaths=' + k).join('&');
  const url = `https://firestore.googleapis.com/v1/projects/${PROJECT}/databases/(default)/documents/fbads/${id}?${mask}`;
  const r = await fetch(url, {
    method: 'PATCH',
    headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    body: JSON.stringify({ fields })
  });
  if (r.ok) ok++;
  else { fail++; if (fail <= 3) console.log('[sync] fail', r.status, (await r.text()).slice(0, 150)); }
}
console.log('[sync] synced', ok, 'failed', fail, 'of', ads.length);
if (fail) process.exit(1);

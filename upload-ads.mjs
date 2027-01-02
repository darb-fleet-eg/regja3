#!/usr/bin/env node
/**
 * رجّعه — يرفع الإعلانات (ads.json) إلى Firestore كمستند واحد محمي.
 * المستند: ads/latest { payload: <نص JSON>, updatedAt, totalAds }
 * القراءة مقفولة بقواعد Firestore على الأجهزة المفعّلة بس.
 * الأسرار: FIREBASE_SERVICE_ACCOUNT (JSON) — من GitHub Secrets.
 */
import { readFile } from 'node:fs/promises';
import crypto from 'node:crypto';

const PROJECT = 'regja3';
const SA = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT || '{}');
if (!SA.client_email || !SA.private_key) {
  console.log('[upload] مفيش service account — تخطي');
  process.exit(0);
}

let raw;
try {
  raw = await readFile('ads.json', 'utf8');
} catch (e) {
  console.log('[upload] ads.json مش موجود — مفيش حاجة تترفع');
  process.exit(0);
}
JSON.parse(raw); // تأكيد إنه JSON سليم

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
const tokRes = await fetch('https://oauth2.googleapis.com/token', {
  method: 'POST',
  headers: { 'content-type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion })
});
const tokJson = await tokRes.json();
if (!tokJson.access_token) {
  console.error('[upload] فشل التوكن:', JSON.stringify(tokJson).slice(0, 200));
  process.exit(1);
}

const data = JSON.parse(raw);
const body = { fields: {
  payload: { stringValue: raw },
  updatedAt: { timestampValue: new Date().toISOString() },
  totalAds: { integerValue: String((data.ads || []).length) },
  version: { integerValue: String(data.version || 0) }
}};
const url = `https://firestore.googleapis.com/v1/projects/${PROJECT}/databases/(default)/documents/ads/latest`;
const res = await fetch(url, {
  method: 'PATCH',
  headers: { authorization: 'Bearer ' + tokJson.access_token, 'content-type': 'application/json' },
  body: JSON.stringify(body)
});
const txt = await res.text();
console.log('[upload] ads/latest', res.status, txt.slice(0, 160));
if (!res.ok) process.exit(1);

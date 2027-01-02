#!/usr/bin/env node
// مؤقت للاختبار: seed أو delete لتفعيل تجريبي. بيتشال بعد الاختبار.
import crypto from 'node:crypto';
const PROJECT = 'regja3';
const SA = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT || '{}');
const MODE = process.env.MODE || 'seed';
const UID = process.env.TEST_UID || '';
const CODE = process.env.TEST_CODE || 'TST-101';
const b64u = b => Buffer.from(b).toString('base64url');
const now = Math.floor(Date.now() / 1000);
const header = b64u(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
const claim = b64u(JSON.stringify({ iss: SA.client_email, scope: 'https://www.googleapis.com/auth/datastore', aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 }));
const signer = crypto.createSign('RSA-SHA256');
signer.update(header + '.' + claim);
const assertion = header + '.' + claim + '.' + b64u(signer.sign(SA.private_key));
const tr = await fetch('https://oauth2.googleapis.com/token', { method:'POST', headers:{'content-type':'application/x-www-form-urlencoded'}, body: new URLSearchParams({ grant_type:'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }) });
const tok = (await tr.json()).access_token;
if(!tok){ console.error('no token'); process.exit(1); }
const B = `https://firestore.googleapis.com/v1/projects/${PROJECT}/databases/(default)/documents`;
const H = { authorization:'Bearer '+tok, 'content-type':'application/json' };

if(MODE === 'seed'){
  const exp = new Date(Date.now() + 10*864e5).toISOString();
  const created = new Date().toISOString();
  const a = await fetch(`${B}/activations/${UID}`, { method:'PATCH', headers:H, body: JSON.stringify({ fields:{
    code:{stringValue:CODE}, uid:{stringValue:UID}, model:{stringValue:'Samsung A20s'}, gov:{stringValue:'cairo'},
    status:{stringValue:'active'}, createdAt:{timestampValue:created}, expiresAt:{timestampValue:exp},
    price:{integerValue:'30'}, plan:{stringValue:'30d'}, approvedBy:{stringValue:'test@test'}
  }})});
  console.log('activation', a.status, (await a.text()).slice(0,100));
  const c = await fetch(`${B}/codes/${CODE}`, { method:'PATCH', headers:H, body: JSON.stringify({ fields:{
    uid:{stringValue:UID}, status:{stringValue:'active'}, createdAt:{timestampValue:created},
    expiresAt:{timestampValue:exp}, model:{stringValue:'Samsung A20s'}, gov:{stringValue:'cairo'}
  }})});
  console.log('code', c.status, (await c.text()).slice(0,100));
}else{
  for(const p of [`activations/${UID}`, `codes/${CODE}`]){
    const r = await fetch(`${B}/${p}`, { method:'DELETE', headers:H });
    console.log(p, r.status);
  }
}

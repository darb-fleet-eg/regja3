#!/usr/bin/env node
// ملف مؤقت لاختبار «استعادة التفعيل» — بيتشال بعد الاختبار.
import crypto from 'node:crypto';
const PROJECT = 'regja3';
const SA = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT || '{}');
function b64u(b){ return Buffer.from(b).toString('base64url'); }
async function accessToken(){
  const now = Math.floor(Date.now()/1000);
  const header = b64u(JSON.stringify({alg:'RS256',typ:'JWT'}));
  const claim = b64u(JSON.stringify({iss:SA.client_email,scope:'https://www.googleapis.com/auth/datastore',aud:'https://oauth2.googleapis.com/token',iat:now,exp:now+3600}));
  const signer = crypto.createSign('RSA-SHA256'); signer.update(header+'.'+claim);
  const sig = b64u(signer.sign(SA.private_key));
  const body = new URLSearchParams({grant_type:'urn:ietf:params:oauth:grant-type:jwt-bearer',assertion:header+'.'+claim+'.'+sig});
  const r = await fetch('https://oauth2.googleapis.com/token',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body});
  const j = await r.json();
  if(!j.access_token) throw new Error('token failed '+JSON.stringify(j).slice(0,200));
  return j.access_token;
}
const B = `https://firestore.googleapis.com/v1/projects/${PROJECT}/databases/(default)/documents`;
const tok = await accessToken();
for(const path of ['activations/testactive00000000000000000001','activations/testexpired00000000000000000002','codes/TST-001','codes/TST-002']){
  const r = await fetch(`${B}/${path}`, {method:'DELETE', headers:{authorization:'Bearer '+tok}});
  console.log(path, r.status);
}

// page_verify.test.mjs — 页面验证器签名规范化回归（node vm 载入 assets/core.js 页面段）
// 覆盖：verifyResponse 拒绝非规范 base64url 签名（尾随非零位），规范签名仍通过验签。
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import assert from 'node:assert/strict';

const here = dirname(fileURLToPath(import.meta.url));
const full = readFileSync(join(here, 'assets/core.js'), 'utf8');
const marker = '/* ===== gm/gmcore.js ===== */';
const pageSrc = full.slice(0, full.indexOf(marker));

function makeEl() {
  const el = {
    value: '', textContent: '', hidden: false, className: '', disabled: false,
    style: {}, dataset: {}, options: [], children: [], lastChild: null,
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    appendChild(c) { el.children.push(c); el.lastChild = c; el.textContent += c.textContent || ''; return c; },
    append(...cs) { for (const c of cs) el.appendChild(c); },
    addEventListener() {},
    querySelectorAll() { return []; },
  };
  Object.defineProperty(el, 'innerHTML', {
    get() { return ''; },
    set(v) { if (v === '') { el.children = []; el.textContent = ''; } },
  });
  return el;
}

function loadPage() {
  const els = new Map();
  const document = {
    getElementById(id) { if (!els.has(id)) els.set(id, makeEl()); return els.get(id); },
    querySelectorAll() { return []; },
    createElement() { return makeEl(); },
  };
  const window = { crypto: globalThis.crypto, isSecureContext: true };
  const ctx = vm.createContext({
    window, document, navigator: {}, crypto: globalThis.crypto,
    TextEncoder, TextDecoder, URL, atob, btoa, console, setTimeout, clearTimeout,
  });
  vm.runInContext(
    pageSrc + '\nglobalThis.__page = { verifyResponse, buildCanonical, canonicalHeaders, strictB64urlOk, bytesFromB64url };',
    ctx, { filename: 'assets/core.js' });
  return { page: ctx.__page, get: id => document.getElementById(id) };
}

const { page, get } = loadPage();
const enc = new TextEncoder();
const kp = await crypto.subtle.generateKey(
  { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
  true, ['sign', 'verify']);
const spki = new Uint8Array(await crypto.subtle.exportKey('spki', kp.publicKey));
const body = '{"ok":true}';
const digest = Buffer.from(await crypto.subtle.digest('SHA-256', enc.encode(body))).toString('hex');
const headers = {
  'x-wop-content-digest': 'sha-256 ' + digest,
  'x-wop-nonce': 'n1',
  'x-wop-timestamp': '1756600000000',
};
const canonical = page.buildCanonical('v1/1800', 'POST', '/wop/test', '', page.canonicalHeaders(headers));
const sig = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', kp.privateKey, enc.encode(canonical)));
const sigB64u = Buffer.from(sig).toString('base64url');
assert.equal(sig.length, 256);
assert.equal(sigB64u.length % 4, 2, 'RSA-2048 签名 b64u 长度须余 2（存在尾随位）');

const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const last = alphabet.indexOf(sigB64u.slice(-1));
const badLast = last ^ 1; // 翻最低位：高位不变 → 解码字节相同，但非规范
assert.equal(badLast >> 2, last >> 2);
const nonCanon = sigB64u.slice(0, -1) + alphabet[badLast];
assert.notEqual(nonCanon, sigB64u);
assert.deepEqual(new Uint8Array(page.bytesFromB64url(nonCanon)), sig);
assert.equal(page.strictB64urlOk(sigB64u), true);
assert.equal(page.strictB64urlOk(nonCanon), false);

get('v-type').value = 'response';
get('r-path').value = '/wop/test';
get('v-body').value = body;
get('v-encrypt').value = '';
get('v-nonce').value = 'n1';
get('v-ts').value = '1756600000000';
get('v-sha').value = 'sha-256 ' + digest;
get('v-appkey').value = '';
get('p-pub').value = Buffer.from(spki).toString('base64');
get('m-priv').value = '';

const signHeader = sigPart => 'WOP-RSA2048-SHA256 v1/1800/x-wop-content-digest;x-wop-nonce;x-wop-timestamp/' + sigPart;

// 非规范签名：必须在验签前被拒（否则解码后字节相同会被接受）
get('v-sign').value = signHeader(nonCanon);
await page.verifyResponse();
assert.ok(get('resp-steps').textContent.includes('规范 base64url'), '非规范签名须被拒绝: ' + get('resp-steps').textContent);
assert.notEqual(get('v-status').textContent, '验证通过');

// 规范签名：正常通过验签
get('v-sign').value = signHeader(sigB64u);
await page.verifyResponse();
assert.ok(get('resp-steps').textContent.includes('验签通过'), '规范签名须通过验签: ' + get('resp-steps').textContent);
assert.equal(get('v-status').textContent, '验证通过');

console.log('ok   PAGE-VERIFY-1  非规范签名被拒');
console.log('ok   PAGE-VERIFY-2  规范签名验签通过');
console.log('ALL PASS (page_verify)');

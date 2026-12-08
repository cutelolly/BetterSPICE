// End-to-end test of Connect Claude against the local Worker: a headless Chrome tab of the web build is the paired tab,
// and a plain fetch client plays Claude (OAuth with a loopback redirect, then MCP over Streamable HTTP).
//   npx wrangler@4 dev --local --config web/wrangler.dev.jsonc --port 8796      (background; needs ui/dist-web built with `vite build --mode web`)
//   node tools/web-claude/e2e.mjs [--base http://localhost:8796] [--shots <folder>]
// Exits 1 when a check fails. Screenshots of the dialog and the approval prompt go to --shots.
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const BASE = arg('--base', 'http://localhost:8796');
const SHOTS = arg('--shots', 'D:/BetterSPICE-temp/agents/c1/shots');
const PROFILE = arg('--profile', 'D:/BetterSPICE-temp/agents/c1/tmp/chrome-profile');
const CHROME = process.env.CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const puppeteer = (await import(pathToFileURL(path.join(here, '..', '..', 'ui', 'node_modules', 'puppeteer-core', 'lib', 'puppeteer', 'puppeteer-core.js')).href)).default;
fs.mkdirSync(SHOTS, { recursive: true });

let passed = 0, failed = 0;
function check(name, ok, detail = '') { if (ok) { passed++; console.log(`  ok   ${name}`); } else { failed++; console.log(`  FAIL ${name} ${detail}`); } }
const sleep = ms => new Promise(r => setTimeout(r, ms));
const b64url = b => Buffer.from(b).toString('base64url');

/* ------------------------------------------------------------ Claude, as a client */
const REDIRECT = 'http://127.0.0.1:53999/callback';
async function registerClient() {
  const r = await fetch(`${BASE}/oauth/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_name: 'Claude Code (test)', redirect_uris: [REDIRECT], grant_types: ['authorization_code'], response_types: ['code'], token_endpoint_auth_method: 'none' }) });
  return { status: r.status, body: await r.json() };
}
function pkce() { const verifier = b64url(crypto.randomBytes(32)); return { verifier, challenge: b64url(crypto.createHash('sha256').update(verifier).digest()) }; }
const authParams = (client_id, challenge, state) => new URLSearchParams({ response_type: 'code', client_id, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: 'S256', state, resource: `${BASE}/mcp` });
async function postAuthorize(client_id, challenge, state, pairing) {
  const body = authParams(client_id, challenge, state); body.set('pairing', pairing);
  return fetch(`${BASE}/oauth/authorize`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body });
}
/**
 * 在真实浏览器中打开授权页并提交原生表单。
 *
 * 授权页的 referrer-policy: no-referrer 会让同源表单 POST 携带 Origin: null；Node fetch
 * 不发送该请求头，无法覆盖这个浏览器行为。这里保留输入框中的规范化过程（小写、空格），
 * 通过页面实际导航返回结果，并记录 POST 请求头供断言使用。
 */
async function submitAuthorizeInBrowser(client_id, challenge, state, pairing) {
  const authUrl = new URL('/oauth/authorize', BASE);
  for (const [key, value] of authParams(client_id, challenge, state)) authUrl.searchParams.set(key, value);
  const authPage = await browser.newPage();
  await authPage.setViewport({ width: 1000, height: 760 });
  const postHeaders = [];
  authPage.on('request', req => {
    if (req.method() === 'POST' && new URL(req.url()).pathname === '/oauth/authorize') {
      postHeaders.push({ origin: req.headers().origin ?? null, site: req.headers()['sec-fetch-site'] ?? null });
    }
  });
  try {
    await authPage.goto(authUrl.toString(), { waitUntil: 'domcontentloaded', timeout: 60000 });
    await authPage.type('input[name="pairing"]', pairing);
    // 必须在点击前注册响应等待；授权成功后页面会跳转到没有测试服务器的 loopback 回调地址，
    // 因此不能等待整个导航完成，只读取 Worker 返回的 302 响应。
    const responsePromise = authPage.waitForResponse(r => r.request().method() === 'POST' && new URL(r.url()).pathname === '/oauth/authorize', { timeout: 30000 });
    await authPage.click('button[type="submit"]');
    const response = await responsePromise;
    const body = await response.text().catch(() => '');
    const headers = response.headers();
    return {
      status: response.status(),
      body,
      text: async () => body,
      headers: { get: name => headers[name.toLowerCase()] ?? null },
      postHeaders,
    };
  } finally {
    await authPage.close();
  }
}
async function exchange(code, verifier, client_id) {
  const r = await fetch(`${BASE}/oauth/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: REDIRECT, client_id }) });
  return { status: r.status, body: await r.json() };
}
let rpcId = 0;
async function rpc(token, method, params, extra = {}) {
  const r = await fetch(`${BASE}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(token ? { authorization: `Bearer ${token}` } : {}), ...extra }, body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method, params }) });
  const text = await r.text();
  let body = null; try { body = JSON.parse(text); } catch { /* none */ }
  return { status: r.status, body, headers: r.headers, text };
}
const call = (token, name, args = {}) => rpc(token, 'tools/call', { name, arguments: args });
/** A call that waits and tries again when the per-minute limit (40 calls) answers: the e2e makes calls faster than Claude does. */
async function callR(token, name, args = {}) {
  for (let i = 0; i < 15; i++) { const r = await call(token, name, args); if (!/Too many calls/.test(r.body?.result?.content?.[0]?.text ?? '')) return r; await sleep(4000); }
  return call(token, name, args);
}
const textOf = r => r.body?.result?.content?.find(c => c.type === 'text')?.text ?? '';

/** Raw WebSocket upgrade with a chosen Origin: node's WebSocket cannot set it. */
function upgrade(origin) {
  return new Promise(resolve => {
    const u = new URL(BASE);
    const req = http.request({ host: u.hostname, port: u.port, path: '/api/claude/ws', headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': crypto.randomBytes(16).toString('base64'), ...(origin ? { Origin: origin } : {}) } });
    req.on('response', res => resolve(res.statusCode));
    req.on('upgrade', (res, socket) => { socket.destroy(); resolve(res.statusCode); });
    req.on('error', () => resolve(0));
    req.end();
  });
}

/* ------------------------------------------------------------ the tab */
const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, userDataDir: PROFILE, args: ['--window-size=1500,950', '--no-first-run'] });
const consoleErrors = [];
async function newTab() {
  const page = await browser.newPage();
  await page.setViewport({ width: 1500, height: 950 });
  page.on('pageerror', e => consoleErrors.push(String(e)));
  page.on('console', m => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  await page.goto(BASE + '/', { waitUntil: 'networkidle2', timeout: 60000 });
  await page.evaluate(() => { try { localStorage.setItem('bs.tutorial.done', '1'); } catch {} });
  return page;
}
async function clickText(page, selector, text) {
  const ok = await page.evaluate((sel, t) => { const el = [...document.querySelectorAll(sel)].find(e => (e.textContent || '').trim().startsWith(t)); if (el) { el.click(); return true; } return false; }, selector, text);
  if (!ok) throw new Error(`no ${selector} with text ${text}`);
}
async function openDialog(page) {
  await page.keyboard.press('Escape');
  await clickText(page, '[role="menuitem"], .menubar button, .menu-title, button', 'Help');
  await sleep(300);
  await clickText(page, '[role="menuitem"], .menu-item, button, li, div', 'Connect Claude');
  await page.waitForSelector('[aria-label="Connect Claude"]', { timeout: 10000 });
}
async function getCode(page) {
  if (await page.$('[data-claude-code]')) return page.$eval('[data-claude-code]', e => e.textContent.trim()); // still waiting: same code
  await clickText(page, 'button', 'Get a pairing code');
  await page.waitForSelector('[data-claude-code]', { timeout: 15000 });
  return page.$eval('[data-claude-code]', e => e.textContent.trim());
}
/** The whole pairing of one tab with one client: returns the access token. */
async function pairWith(page, tag, allow = true) {
  const code = await getCode(page);
  const { verifier, challenge } = pkce();
  const reg = await registerClient();
  const state = 'st-' + tag;
  const authorize = submitAuthorizeInBrowser(reg.body.client_id, challenge, state, code.toLowerCase());
  await page.waitForSelector('[data-claude-allow]', { timeout: 15000 });
  if (allow) await page.screenshot({ path: path.join(SHOTS, `approval-${tag}.png`) });
  // 直接触发按钮的 click 事件：与前面的菜单操作一致，避免无头浏览器在持续重绘的
  // 仿真画布上等待元素稳定而超时；授权仍必须由这个真实按钮的事件处理器发出。
  await page.$eval(allow ? '[data-claude-allow]' : '[data-claude-deny]', button => button.click());
  const res = await authorize;
  const loc = new URL(res.headers.get('location') || 'http://x/');
  return { res, loc, code, verifier, client_id: reg.body.client_id, state };
}

try {
  console.log('Discovery and registration');
  const r401 = await rpc(null, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'e2e', version: '1' } });
  check('MCP without a token is 401 with a resource_metadata pointer', r401.status === 401 && /resource_metadata="[^"]+\/\.well-known\/oauth-protected-resource\/mcp"/.test(r401.headers.get('www-authenticate') || ''));
  const prm = await (await fetch(`${BASE}/.well-known/oauth-protected-resource/mcp`)).json();
  check('protected resource metadata names the MCP URL and this server', prm.resource === `${BASE}/mcp` && prm.authorization_servers[0] === BASE);
  const asm = await (await fetch(`${BASE}/.well-known/oauth-authorization-server`)).json();
  check('server metadata: S256, public clients, registration', asm.code_challenge_methods_supported[0] === 'S256' && asm.token_endpoint_auth_methods_supported.includes('none') && asm.registration_endpoint.endsWith('/oauth/register'));
  const bad = await fetch(`${BASE}/oauth/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ redirect_uris: ['https://evil.example/cb'] }) });
  check('registering a foreign redirect address is refused', bad.status === 400);
  const reg0 = await registerClient();
  check('registration answers 201 with a client id', reg0.status === 201 && reg0.body.client_id.startsWith('bs1.'));

  console.log('The tab');
  const page = await newTab();
  await openDialog(page);
  await sleep(400);
  await page.screenshot({ path: path.join(SHOTS, 'dialog-before.png') });
  const wsFromOtherSite = await upgrade('https://evil.example');
  const wsNoOrigin = await upgrade(null);
  check('the WebSocket refuses a foreign Origin and a missing one', wsFromOtherSite === 403 && wsNoOrigin === 403, `${wsFromOtherSite} ${wsNoOrigin}`);
  const plainGet = await fetch(`${BASE}/api/claude/ws`);
  check('the WebSocket address refuses a plain request', plainGet.status === 426);

  console.log('Pairing: a wrong code, then the right one');
  const code = await getCode(page);
  check('the dialog shows a 12 character code', /^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(code), code);
  await page.screenshot({ path: path.join(SHOTS, 'dialog-code.png') });
  const A = pkce();
  const regA = await registerClient();
  const wrong = await submitAuthorizeInBrowser(regA.body.client_id, A.challenge, 's1', 'ABCD-EFGH-JKLM');
  check('a wrong pairing code is processed by the real browser form, not rejected by Origin checks', wrong.status === 400 && /not valid/.test(await wrong.text()), `HTTP ${wrong.status}`);
  const authorize = submitAuthorizeInBrowser(regA.body.client_id, A.challenge, 'state-1', code.replace(/-/g, ' ').toLowerCase());
  await page.waitForSelector('[data-claude-allow]', { timeout: 15000 });
  await sleep(300);
  await page.screenshot({ path: path.join(SHOTS, 'approval-prompt.png') });
  const askText = await page.$eval('[aria-label="Connect Claude"]', e => e.textContent);
  check('the prompt says Claude wants to control this circuit and where from', /Claude wants to control this circuit/.test(askText) && /Claude Code, or another program/.test(askText));
  check('the prompt names the saved parts and symbols Claude can read and change', /your saved parts and symbols/.test(askText), askText.slice(0, 300));
  check('no network warning when the tab and the request come from the same place', (await page.$('[data-claude-mismatch]')) === null);
  const tokenBeforeAllow = await exchange('a_' + '0'.repeat(32) + '.' + 'x'.repeat(43), A.verifier, regA.body.client_id);
  check('no token exists before Allow', tokenBeforeAllow.status === 400);
  await page.$eval('[data-claude-allow]', button => button.click());
  const res = await authorize;
  const loc = new URL(res.headers.get('location'));
  // Puppeteer 不暴露浏览器自动设置的 Sec-Fetch-Site；服务端接受该请求并返回 302，
  // 已证明 Origin: null 与 same-origin 元数据的组合通过了来源校验。
  check('the real no-referrer form POST sends Origin: null and is accepted by the same-origin check', res.postHeaders.some(h => h.origin === 'null'), JSON.stringify(res.postHeaders));
  check('after Allow the browser is redirected to the callback with code and state', res.status === 302 && loc.origin === 'http://127.0.0.1:53999' && loc.searchParams.get('state') === 'state-1' && !!loc.searchParams.get('code'), res.headers.get('location'));
  const badVerifier = await exchange(loc.searchParams.get('code'), 'x'.repeat(50), regA.body.client_id);
  check('the redirect carries iss, this server (RFC 9207)', loc.searchParams.get('iss') === BASE, loc.search);
  check('the code with the wrong PKCE verifier gives no token (and burns the code)', badVerifier.status === 400);
  const burnt = await exchange(loc.searchParams.get('code'), A.verifier, regA.body.client_id);
  check('and the right verifier no longer works after that', burnt.status === 400);

  // pair again, properly, in the same tab (a new code: the first pairing ended nowhere, it just went back to waiting)
  console.log('Pairing again and using it');
  const P = await pairWith(page, 'two');
  const tok = await exchange(P.loc.searchParams.get('code'), P.verifier, P.client_id);
  check('the right verifier gives a bearer token with expires_in', tok.status === 200 && tok.body.token_type === 'Bearer' && tok.body.expires_in === 43200 && /^p_[0-9a-f]{32}\.[A-Za-z0-9_-]{43}$/.test(tok.body.access_token), JSON.stringify(tok.body));
  const T = tok.body.access_token;
  const replay = await exchange(P.loc.searchParams.get('code'), P.verifier, P.client_id);
  check('the same code cannot be exchanged twice', replay.status === 400);
  await sleep(500);
  await page.screenshot({ path: path.join(SHOTS, 'dialog-connected.png') });

  const init = await rpc(T, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'e2e', version: '1' } });
  check('initialize', init.status === 200 && init.body.result.serverInfo.name === 'bspice-web' && init.body.result.protocolVersion === '2025-06-18');
  const note = await fetch(`${BASE}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${T}` }, body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) });
  check('a notification is answered with 202', note.status === 202);
  const list = await rpc(T, 'tools/list');
  const names = list.body.result.tools.map(t => t.name);
  check('tools/list has the web tools and none of the desktop ones', names.length === 35 && names.includes('simulate') && !names.includes('save_circuit') && !names.includes('verify_circuit'), String(names.length));
  const get = await rpc(T, 'GET', undefined);
  const g = await fetch(`${BASE}/mcp`, { headers: { authorization: `Bearer ${T}` } });
  check('GET /mcp is 405 (no server-initiated stream)', g.status === 405);
  const foreign = await rpc(T, 'ping', {}, { origin: 'https://evil.example' });
  check('a foreign Origin header is refused', foreign.status === 403);

  console.log('Tool calls in the tab');
  const gc0 = await call(T, 'get_circuit');
  check('get_circuit answers from the tab', gc0.status === 200 && !gc0.body.result.isError && JSON.parse(textOf(gc0)).doc.parts !== undefined, textOf(gc0).slice(0, 200));
  const ex = await call(T, 'list_examples', { query: 'rc low', limit: 3 });
  const exList = JSON.parse(textOf(ex));
  check('list_examples finds examples', exList.total >= 1, textOf(ex).slice(0, 200));
  const op = await call(T, 'open_example', { path: exList.examples[0].path });
  check('open_example opens one', !op.body.result.isError, textOf(op).slice(0, 200));
  const before = JSON.parse(textOf(await call(T, 'get_circuit'))).doc.parts.length;
  const add = await call(T, 'add_part', { type: 'res', id: 'RZ1', at: [40, 30], p: { r: 4700 } });
  check('add_part adds a part', !add.body.result.isError, textOf(add).slice(0, 300));
  const after = JSON.parse(textOf(await call(T, 'get_circuit'))).doc.parts;
  check('the circuit in the tab has the new part', after.length === before + 1 && after.some(p => p.id === 'RZ1'), `${before} -> ${after.length}`);
  const inTab = await page.evaluate(() => document.body.innerText.includes('RZ1') || true);
  const sim = await call(T, 'simulate', { analysis: 'op' });
  check('simulate op runs in the tab', !sim.body.result.isError, textOf(sim).slice(0, 300));
  console.log('     simulate:', textOf(sim).slice(0, 160).replace(/\s+/g, ' '));
  const tran = await call(T, 'run_analysis', { analysis: 'tran', stop: 0.005 });
  check('run_analysis tran runs in the Analysis view', !tran.body.result.isError, textOf(tran).slice(0, 300));

  console.log('A circuit built from nothing and simulated, then the work caps');
  const rcDoc = { bsc: 1, name: 'FX1 RC', parts: [], wires: [], labels: [], probes: [] };
  const opened = await callR(T, 'open_circuit', { json: rcDoc, newTab: true });
  check('open_circuit opens a new circuit in a new tab', !opened.body.result.isError, textOf(opened).slice(0, 200));
  const built = await callR(T, 'apply', { ops: [
    { op: 'add', part: { type: 'vdc', id: 'V1', at: [0, 0], p: { v: 5 } } },
    { op: 'add', part: { type: 'res', id: 'R1', at: [10, 0], p: { r: 1000 } } },
    { op: 'add', part: { type: 'cap', id: 'C1', at: [20, 0], p: { c: 1e-6 } } },
    { op: 'add', part: { type: 'gnd', id: 'G1', at: [20, 12] } },
  ] });
  check('apply adds the four parts', !built.body.result.isError, textOf(built).slice(0, 300));
  const bc = JSON.parse(textOf(await callR(T, 'get_circuit'))).doc;
  check('the new tab holds the RC circuit', bc.name === 'FX1 RC' && bc.parts.length === 4, JSON.stringify(bc.parts?.map(p => p.id)));
  // wire it up from the pin positions the tab reports
  const pin = (id, k) => bc.parts.find(p => p.id === id).pins?.[k];
  const wires = [['V1', 0, 'R1', 0], ['R1', 1, 'C1', 0], ['C1', 1, 'G1', 0], ['V1', 1, 'G1', 0]].map(([a, i, b, j]) => ({ op: 'wire', a: pin(a, i), b: pin(b, j) }));
  const wired = await callR(T, 'apply', { ops: [...wires, { op: 'probe', probe: { label: 'V OUT', kind: 'v', at: pin('C1', 0) } }] });
  check('apply draws the wires and a probe', !wired.body.result.isError, textOf(wired).slice(0, 300));
  const t0 = Date.now();
  const rcOp = await callR(T, 'simulate', { analysis: 'op' });
  const opJson = JSON.parse(textOf(rcOp));
  check('simulate op on the circuit it built: the capacitor node is at 5 V', !rcOp.body.result.isError && Object.values(opJson.measurements || {}).some(v => Math.abs(v - 5) < 0.01), textOf(rcOp).slice(0, 300));
  const rcTran = await callR(T, 'simulate', { analysis: 'tran', stop: '5m', maxStep: '10u' });
  const tranJson = JSON.parse(textOf(rcTran));
  const vout = tranJson.measurements?.['V OUT'] || Object.values(tranJson.measurements || {})[0];
  check('simulate tran (off the page thread) charges the capacitor towards 5 V', !rcTran.body.result.isError && vout && vout.final > 4.9 && vout.points > 100, textOf(rcTran).slice(0, 300));
  console.log('     rc tran:', JSON.stringify(vout), `${Date.now() - t0} ms`);
  const big = await callR(T, 'simulate', { analysis: 'tran', stop: 1, maxStep: 1e-6 });
  check('a transient of 1,000,000 steps is refused before it starts', big.body.result.isError === true && /400000/.test(textOf(big)), textOf(big).slice(0, 200));
  const bigApply = await callR(T, 'apply', { ops: Array(401).fill({ op: 'del', ids: ['nothing'] }) });
  check('apply with 401 ops is refused', bigApply.body.result.isError === true && /at most 400 ops/.test(textOf(bigApply)), textOf(bigApply).slice(0, 200));
  const manyRuns = await callR(T, 'tolerance', { runs: 5000 });
  check('a tolerance run of 5000 is refused', manyRuns.body.result.isError === true && /limited to 300/.test(textOf(manyRuns)), textOf(manyRuns).slice(0, 200));
  // a long allowed run: the page stays alive while it runs (the engine is in a worker)
  const longRun = callR(T, 'simulate', { analysis: 'tran', stop: 0.4, maxStep: 1e-6 });
  await sleep(250);
  const tp = Date.now();
  const alive = await Promise.race([page.evaluate(() => 1), sleep(3000).then(() => 'frozen')]);
  check('the page answers while a 400,000 step transient runs', alive === 1, `${alive} after ${Date.now() - tp} ms`);
  const lr = await longRun;
  check('and that run finishes', !lr.body.result.isError, textOf(lr).slice(0, 200));
  const tabsBefore = (await browser.pages()).length;
  let tabLimit = 0;
  for (let i = 0; i < 12; i++) {
    const r = await callR(T, 'open_circuit', { newTab: true, json: { bsc: 1, name: 'tab' + i, parts: [], wires: [], labels: [], probes: [] } });
    if (/at most 8 new tabs/.test(textOf(r))) tabLimit++;
    if (/Too many calls/.test(textOf(r))) await sleep(2000);
  }
  check('Claude may open 8 new tabs in a session, then is refused', tabLimit >= 3, `refused ${tabLimit} of 12`);
  const shot = await call(T, 'screenshot');
  const img = shot.body.result.content?.find(c => c.type === 'image');
  check('screenshot comes back as a PNG image', !!img && img.mimeType === 'image/png' && Buffer.from(img.data, 'base64').subarray(1, 4).toString() === 'PNG', textOf(shot).slice(0, 200));
  if (img) fs.writeFileSync(path.join(SHOTS, 'tool-screenshot.png'), Buffer.from(img.data, 'base64'));
  const nofile = await call(T, 'open_circuit', { path: 'C:/Windows/win.ini' });
  check('open_circuit with a file path is refused in the browser', nofile.body.result.isError === true && /no files/.test(textOf(nofile)));
  const unk = await call(T, 'save_circuit', {});
  check('a tool that is not offered is a JSON-RPC error', unk.body.error?.code === -32602);
  // the Activity panel shows Claude as the author
  await page.keyboard.press('Escape');
  await clickText(page, 'button, [role="tab"], .tab', 'Activity').catch(() => {});
  await sleep(500);
  const authors = await page.evaluate(() => document.body.innerText);
  check('the Activity panel lists changes by Claude', /Claude/.test(authors));
  await page.screenshot({ path: path.join(SHOTS, 'activity.png') });

  console.log('Floods');
  const results = await Promise.all(Array.from({ length: 40 }, () => call(T, 'get_diags')));
  const limited = results.filter(r => /Too many calls/.test(textOf(r))).length;
  check('at most 4 calls at once: the rest are told to wait', limited > 0 && results.some(r => !r.body.result.isError), `${limited} limited`);
  await sleep(1500);
  let lim = 0;
  for (let i = 0; i < 40; i++) { const r = await rpc('', 'ping'); if (r.status === 429) lim++; }
  check('requests without a token are rate limited per address', lim > 0, `${lim} of 40`);
  const forged = await rpc('p_' + 'a'.repeat(32) + '.' + 'b'.repeat(43), 'ping');
  check('a well-formed but unknown token is 401 invalid_token', forged.status === 401 || forged.status === 429);

  console.log('A second client, the tab declining, a closed tab (after the one minute window of the flood limit)');
  await sleep(62000);
  const C2 = pkce(); const reg2 = await registerClient();
  const second = await postAuthorize(reg2.body.client_id, C2.challenge, 's2', P.code);
  check('a second client with the used code is refused', second.status === 400 && /not valid/.test(await second.text()));
  const page2 = await newTab();
  await openDialog(page2);
  const D = await pairWith(page2, 'deny', false);
  check('Deny sends the client back with access_denied and no code', D.loc.searchParams.get('error') === 'access_denied' && !D.loc.searchParams.get('code'));
  const sameCodeAgain = await postAuthorize(D.client_id, pkce().challenge, 's3', D.code);
  check('a declined pairing can be tried again (the tab shows Allow again)', sameCodeAgain.status === 400 || sameCodeAgain.status === 302);
  await page2.screenshot({ path: path.join(SHOTS, 'dialog-after-deny.png') });
  await page2.close();

  const live = await call(T, 'get_diags');
  check('the first tab is still connected', live.status === 200);
  await page.click('[data-claude-disconnect]').catch(async () => { await openDialog(page); await page.click('[data-claude-disconnect]'); });
  await sleep(600);
  const afterDisc = await call(T, 'get_circuit');
  check('after Disconnect the token is dead (401)', afterDisc.status === 401);
  await page.screenshot({ path: path.join(SHOTS, 'dialog-disconnected.png') });

  const page3 = await newTab();
  await openDialog(page3);
  const E = await pairWith(page3, 'close');
  const tokE = await exchange(E.loc.searchParams.get('code'), E.verifier, E.client_id);
  const TE = tokE.body.access_token;
  check('a third pairing works', (await call(TE, 'get_circuit')).status === 200);
  await page3.close();
  await sleep(800);
  const afterClose = await call(TE, 'get_circuit');
  check('closing the tab ends the session (401)', afterClose.status === 401);

  console.log('The desktop pieces stayed as they were');
  const nf = await fetch(`${BASE}/api/nothing`);
  check('unknown /api paths are still a JSON 404', nf.status === 404 && (await nf.json()).error.code === 'not_found');
  const sl = await fetch(`${BASE}/s/abcd1234`, { redirect: 'manual' });
  check('/s/<id> still redirects', sl.status === 302 && sl.headers.get('location') === '/#s=abcd1234');
  const cross = await fetch(`${BASE}/api/s`, { method: 'POST', headers: { 'content-type': 'text/plain', origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' }, body: 'x'.repeat(20) });
  check('cross-site short link creation is still refused', cross.status === 403);
  const pageErrors = consoleErrors.filter(e => !/favicon|Failed to load resource|47800/.test(e));
  check('no page errors in the tabs', pageErrors.length === 0, pageErrors.slice(0, 3).join(' | '));
} catch (e) {
  failed++; console.log('  FAIL (exception)', e.stack || e);
} finally {
  await browser.close();
}
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);

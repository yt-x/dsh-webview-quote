// 登录完成后的重载循环检查。
//
// 背景：登录帧发 `dsh-login-done`，镜像页收到就 reload；reload 之后镜像页会
// 重新渲染 SPA，SPA 又起一个带 bizPassParams 的登录帧，于是可能再度通知、
// 再度 reload，形成循环。真机表现是右栏不停闪。
//
// 去重必须按时间窗（`RELOAD_WINDOW`），不能「设标记 → 刷新 → 加载时清标记」：
// 后者清得太早，同一批通知会连续触发重载（实测 5 秒 8 次）。
//
// 结构同真机：宿主(localhost, 跨站) → 镜像页(127.0.0.1) → 登录帧。
//
// 跑法：node tools/login-reload-loop-test.mjs   （0=通过，1=失败）
import http from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SITES, renderShim } from '../sites.js';

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const CDP_PORT = 9367;
const MIRROR_PORT = 4551;
const HOST_PORT = 4552;
const OBSERVE_MS = 5000;
const MAX_LOADS = 3;

const shim = renderShim(SITES.qianwen);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SANDBOX = 'allow-scripts allow-same-origin allow-forms allow-popups';

let mirrorLoads = 0;

const mirror = http.createServer((req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${MIRROR_PORT}`);

  if (url.pathname === '/api/handover') {
    setTimeout(() => {
      res.writeHead(200, { 'content-type': 'application/json', 'set-cookie': 'SESSION=1; Path=/; SameSite=None; Secure' });
      res.end('{"ok":true}');
    }, 150);
    return;
  }

  if (url.search.includes('bizPassParams')) {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html><body><script>${shim}</script><script>fetch('/api/handover');</script></body>`);
    return;
  }

  mirrorLoads++;
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end(`<!doctype html><body><script>${shim}</script><script>
var f = document.createElement('iframe');
f.setAttribute('sandbox', '${SANDBOX}');
f.src = '/?bizPassParams=1';
document.body.appendChild(f);
</script></body>`);
});

const host = http.createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end(`<!doctype html><body><iframe src="http://127.0.0.1:${MIRROR_PORT}/" sandbox="${SANDBOX}"></iframe></body>`);
});

await new Promise((r) => mirror.listen(MIRROR_PORT, '127.0.0.1', r));
await new Promise((r) => host.listen(HOST_PORT, '127.0.0.1', r));
console.log(`mirror http://127.0.0.1:${MIRROR_PORT}/  host http://localhost:${HOST_PORT}/  观察 ${OBSERVE_MS}ms`);

const profile = mkdtempSync(join(tmpdir(), 'dsh-loop-'));
const chrome = spawn(
  CHROME,
  ['--headless=new', `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=${profile}`, '--no-first-run', '--disable-gpu', 'about:blank'],
  { stdio: 'ignore' },
);

let wsUrl = null;
for (let i = 0; i < 80 && !wsUrl; i++) {
  try {
    const r = await fetch(`http://127.0.0.1:${CDP_PORT}/json/version`);
    if (r.ok) wsUrl = (await r.json()).webSocketDebuggerUrl;
  } catch {}
  await sleep(250);
}

const ws = new WebSocket(wsUrl);
await new Promise((res, rej) => {
  ws.addEventListener('open', res, { once: true });
  ws.addEventListener('error', rej, { once: true });
});

let nextId = 1;
const pending = new Map();
ws.addEventListener('message', (e) => {
  const m = JSON.parse(e.data);
  if (m.id !== undefined) {
    const f = pending.get(m.id);
    pending.delete(m.id);
    if (f) f(m);
  }
});
const send = (method, params = {}, sessionId) => {
  const i = nextId++;
  const p = { id: i, method, params };
  if (sessionId) p.sessionId = sessionId;
  ws.send(JSON.stringify(p));
  return new Promise((r) => pending.set(i, r));
};

const { result: targets } = await send('Target.getTargets');
const page = targets.targetInfos.find((x) => x.type === 'page');
const { result: attached } = await send('Target.attachToTarget', { targetId: page.targetId, flatten: true });
await send('Page.enable', {}, attached.sessionId);
await send('Page.navigate', { url: `http://localhost:${HOST_PORT}/` }, attached.sessionId);
await sleep(OBSERVE_MS);

console.log('\n结果');
console.log('  镜像页加载次数 :', mirrorLoads, `（上限 ${MAX_LOADS}）`);

let fail = 0;
if (mirrorLoads <= MAX_LOADS) {
  console.log('  ok   无重载循环');
} else {
  fail++;
  console.log(`  FAIL 疑似重载循环（${OBSERVE_MS}ms 内加载 ${mirrorLoads} 次）`);
}

ws.close();
chrome.kill();
mirror.close();
host.close();
await sleep(200);
try {
  rmSync(profile, { recursive: true, force: true });
} catch {}
process.exit(fail === 0 ? 0 : 1);

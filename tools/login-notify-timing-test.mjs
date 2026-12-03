// 登录完成通知的时序测试。
//
// 结构必须与真机一致：DSH 里镜像页自己就嵌在 `dsh-app://app` 的 iframe 中，
// 登录弹窗又是镜像页里的第二个 iframe。即三层：
//
//   宿主页(dsh-app 同构, 跨站) → 镜像页(127.0.0.1, 带 shim) → 登录回跳帧(带 bizPassParams)
//
// 之前的测试把镜像页当顶层文档，于是「父页收到消息就 reload」这段在测试里成立、
// 在真机里从不执行（镜像页的 self !== top），属于假阳性。
//
// 断言：登录回跳帧完成会话交接后，镜像页应当在交接完成之后、明显早于旧的
// 2500ms 兜底就重新加载。
//
// 跑法：node tools/login-notify-timing-test.mjs [交接毫秒]   （0=通过，1=失败）
import http from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SITES, renderShim } from '../sites.js';

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const CDP_PORT = 9357;
const MIRROR_PORT = 4541;
const HOST_PORT = 4542;
// 交接接口耗时可用命令行覆盖：默认 600ms，另跑 3000ms 验证兜底行为。
const HANDOVER_MS = Number(process.argv[2] ?? 600);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const shim = renderShim(SITES.qianwen);

// 时间线：镜像页每次加载、交接帧每次加载、交接接口完成时刻都记下来。
const timeline = { mirrorLoads: [], loginFrameAt: null, handoverDoneAt: null };

const SANDBOX = 'allow-scripts allow-same-origin allow-forms allow-popups';

// 镜像源（127.0.0.1）：镜像页与登录回跳帧
const mirror = http.createServer((req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${MIRROR_PORT}`);

  if (url.pathname === '/api/handover') {
    setTimeout(() => {
      if (timeline.handoverDoneAt === null) timeline.handoverDoneAt = Date.now();
      res.writeHead(200, { 'content-type': 'application/json', 'set-cookie': 'SESSION=1; Path=/; SameSite=None; Secure' });
      res.end('{"ok":true}');
    }, HANDOVER_MS);
    return;
  }

  const isLoginFrame = url.search.includes('bizPassParams');

  if (isLoginFrame) {
    // 登录回跳帧：带 shim，页内做一次会话交接请求。
    // 只记第一次——镜像页重载后会再起一个登录帧，别让它覆盖基准时刻。
    if (timeline.loginFrameAt === null) timeline.loginFrameAt = Date.now();
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html><html lang="zh"><head><meta charset="utf-8"><title>landing</title></head>
<body>
<div id="app">loading</div>
<script>${shim}</script>
<script>
(async function () {
  try {
    var r = await fetch('/api/handover');
    document.getElementById('app').textContent = 'ready:' + r.status;
  } catch (e) { document.getElementById('app').textContent = 'error'; }
})();
</script>
</body></html>`);
    return;
  }

  // 镜像页：真机里它是 dsh-app://app 的 iframe，自己不是顶层
  timeline.mirrorLoads.push(Date.now());
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end(`<!doctype html><html lang="zh"><head><meta charset="utf-8"><title>mirror</title></head>
<body>
<script>${shim}</script>
<script>
window.__isTop = (self === top);
window.__loads = ${timeline.mirrorLoads.length};
var frame = document.createElement('iframe');
frame.setAttribute('sandbox', '${SANDBOX}');
frame.src = '/?bizPassParams=probe%3D1';
document.body.appendChild(frame);
</script>
</body></html>`);
});

// 宿主源（localhost，与 127.0.0.1 跨站）：模拟 dsh-app://app
const host = http.createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end(`<!doctype html><html lang="zh"><head><meta charset="utf-8"><title>host</title></head>
<body>
<script>window.__t0 = Date.now();</script>
<iframe id="mirror" src="http://127.0.0.1:${MIRROR_PORT}/" sandbox="${SANDBOX}"></iframe>
</body></html>`);
});

await new Promise((r) => mirror.listen(MIRROR_PORT, '127.0.0.1', r));
await new Promise((r) => host.listen(HOST_PORT, '127.0.0.1', r));
console.log(`mirror http://127.0.0.1:${MIRROR_PORT}/  host http://localhost:${HOST_PORT}/  (handover=${HANDOVER_MS}ms)`);

const profile = mkdtempSync(join(tmpdir(), 'dsh-notify-'));
const chrome = spawn(
  CHROME,
  [
    '--headless=new',
    `--remote-debugging-port=${CDP_PORT}`,
    `--user-data-dir=${profile}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-gpu',
    'about:blank',
  ],
  { stdio: 'ignore' },
);

async function endpoint() {
  for (let i = 0; i < 80; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${CDP_PORT}/json/version`);
      if (r.ok) return (await r.json()).webSocketDebuggerUrl;
    } catch {}
    await sleep(250);
  }
  throw new Error('chrome endpoint unavailable');
}

const ws = new WebSocket(await endpoint());
await new Promise((res, rej) => {
  ws.addEventListener('open', res, { once: true });
  ws.addEventListener('error', rej, { once: true });
});

let nextId = 1;
const pending = new Map();
ws.addEventListener('message', (event) => {
  const msg = JSON.parse(event.data);
  if (msg.id !== undefined) {
    const entry = pending.get(msg.id);
    pending.delete(msg.id);
    if (entry) entry(msg);
  }
});
function send(method, params = {}, sessionId) {
  const id = nextId++;
  const payload = { id, method, params };
  if (sessionId) payload.sessionId = sessionId;
  ws.send(JSON.stringify(payload));
  return new Promise((resolve) => pending.set(id, resolve));
}

const { result: targets } = await send('Target.getTargets');
const page = targets.targetInfos.find((i) => i.type === 'page');
const { result: attached } = await send('Target.attachToTarget', { targetId: page.targetId, flatten: true });
const session = attached.sessionId;
await send('Page.enable', {}, session);
await send('Runtime.enable', {}, session);

await send('Page.navigate', { url: `http://localhost:${HOST_PORT}/` }, session);

// 等第二次镜像页加载（或超时 6 秒）
const deadline = Date.now() + 6000;
while (timeline.mirrorLoads.length < 2 && Date.now() < deadline) await sleep(100);

const first = timeline.mirrorLoads[0] ?? null;
const second = timeline.mirrorLoads[1] ?? null;
const reloadAfterHandoverAt = second && timeline.loginFrameAt ? second - timeline.loginFrameAt : null;
const handoverAt = timeline.handoverDoneAt && timeline.loginFrameAt ? timeline.handoverDoneAt - timeline.loginFrameAt : null;

let pass = 0;
let fail = 0;
function check(name, ok, detail) {
  if (ok) {
    pass++;
    console.log(`  ok   ${name}${detail ? ` (${detail})` : ''}`);
  } else {
    fail++;
    console.log(`  FAIL ${name}${detail ? ` (${detail})` : ''}`);
  }
}

console.log('\n结果');
console.log('  镜像页加载次数 :', timeline.mirrorLoads.length);
console.log('  交接完成时刻   :', handoverAt === null ? '(未发生)' : `${handoverAt}ms`);
console.log('  镜像页重载时刻 :', reloadAfterHandoverAt === null ? '(未重载)' : `${reloadAfterHandoverAt}ms`);
console.log('  镜像页 isTop   :', '应为 false（它是宿主页的 iframe）');

check('镜像页被重新加载（登录结果传到了镜像页）', timeline.mirrorLoads.length >= 2);

if (timeline.mirrorLoads.length >= 2) {
  if (HANDOVER_MS < 2000) {
    check('重载发生在交接完成之后（不会抢在会话建立前）', reloadAfterHandoverAt >= HANDOVER_MS - 50, `${reloadAfterHandoverAt}ms >= ${HANDOVER_MS}ms`);
    check('明显早于旧的固定 2500ms', reloadAfterHandoverAt < 2000, `${reloadAfterHandoverAt}ms < 2000ms`);
  } else {
    // 慢交接：旧实现 2500ms 就刷新了，那时交接还没完——这正是「登录成功却仍显示
    // 未登录」的成因。正确行为是等交接真完成再刷，然后立刻刷，不多等。
    check('慢交接时等到交接完成才重载（旧实现会抢跑）', reloadAfterHandoverAt >= HANDOVER_MS - 50, `${reloadAfterHandoverAt}ms >= ${HANDOVER_MS}ms`);
    check('交接完成后立刻重载，不多等', reloadAfterHandoverAt <= HANDOVER_MS + 800, `${reloadAfterHandoverAt}ms <= ${HANDOVER_MS + 800}ms`);
  }
}

console.log(`\n${pass} passed, ${fail} failed`);
ws.close();
chrome.kill();
mirror.close();
host.close();
await sleep(300);
try {
  rmSync(profile, { recursive: true, force: true });
} catch {}
process.exit(fail === 0 ? 0 : 1);

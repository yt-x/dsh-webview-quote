// 真镜像 + 第三方上下文下的端到端验证：预置已读标记是否生效。
//
// 为什么要在 iframe 里测：DSH 右栏把镜像页嵌在 dsh-app://app 的 iframe 里，
// 那是第三方上下文，localStorage 走分区存储（不是被禁用）。同源顶层能写通不代表
// 这里能写通，所以补这一层。
//
// 注意：镜像与宿主不同站，Chrome 会把它做成独立的 OOPIF target，
// `Page.getFrameTree` 看不到它——必须用 `Target.getTargets` 拿 `type: "iframe"`
// 的 target 再 attach。
//
// 跑法：node tools/unsafe-env-mark-e2e.mjs [mirrorUrl]
//   前置：另一个终端起 host，例如
//     WEBVIEW_QUOTE_PORT_DEEPSEEK=18085 node tools/run-host.mjs
//   0=弹窗未出现且标记已落库
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const MIRROR = process.argv[2] ?? 'http://127.0.0.1:18085/';
const HOST_PORT = 4590;
const CDP_PORT = 9399;
const SETTLE_MS = Number(process.argv[3] ?? 14000);
const SANDBOX = 'allow-scripts allow-same-origin allow-forms allow-popups';
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const CHROME_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36';
const ELECTRON_UA = CHROME_UA.replace('Safari/537.36', 'Electron/24.8.8 Safari/537.36');
const MARK_JSON = '{"value":true,"__version":"0"}';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// 宿主页：localhost 与 127.0.0.1 不同站，等价于 dsh-app://app 嵌镜像。
const hostPage = `<!doctype html><html><head><meta charset="utf-8"><title>host</title></head>
<body style="margin:0">
<iframe id="f" src="${MIRROR}" sandbox="${SANDBOX}" style="width:900px;height:800px;border:0"></iframe>
</body></html>`;
const server = createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end(hostPage);
});
await new Promise((resolve) => server.listen(HOST_PORT, 'localhost', resolve));

const profile = mkdtempSync(join(tmpdir(), 'dsh-unsafe-e2e-'));
const chrome = spawn(
  CHROME,
  ['--headless=new', `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=${profile}`,
    '--no-first-run', '--disable-gpu', '--window-size=1100,900', 'about:blank'],
  { stdio: 'ignore' },
);

async function endpoint() {
  for (let attempt = 0; attempt < 80; attempt++) {
    try {
      const response = await fetch(`http://127.0.0.1:${CDP_PORT}/json/version`);
      if (response.ok) return (await response.json()).webSocketDebuggerUrl;
    } catch {}
    await sleep(250);
  }
  throw new Error('CDP endpoint never came up');
}

let failed = 0;
function check(message, ok, detail) {
  if (ok) console.log(`  ok   ${message}`);
  else {
    failed++;
    console.log(`  FAIL ${message}${detail === undefined ? '' : ' → ' + detail}`);
  }
}

let socket;
try {
  socket = new WebSocket(await endpoint());
  const pending = new Map();
  let nextId = 1;
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });
  socket.addEventListener('message', (event) => {
    const message = JSON.parse(event.data);
    const entry = message.id && pending.get(message.id);
    if (!entry) return;
    pending.delete(message.id);
    if (message.error) entry.reject(new Error(message.error.message));
    else entry.resolve(message.result);
  });
  const send = (method, params = {}, sessionId) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      const payload = { id, method, params };
      if (sessionId) payload.sessionId = sessionId;
      socket.send(JSON.stringify(payload));
    });

  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  await send('Page.enable', {}, sessionId);
  await send('Runtime.enable', {}, sessionId);
  await send('Network.setUserAgentOverride', { userAgent: ELECTRON_UA }, sessionId);
  await send('Page.navigate', { url: `http://localhost:${HOST_PORT}/` }, sessionId);
  await sleep(SETTLE_MS);

  const { targetInfos } = await send('Target.getTargets');
  const mirrorPrefix = MIRROR.replace(/\/$/, '');
  const iframes = targetInfos.filter((t) => t.type === 'iframe');
  const mirrorTarget = iframes.find((t) => t.url.startsWith(mirrorPrefix));
  check(
    '镜像页作为独立 iframe target 起来了',
    Boolean(mirrorTarget),
    iframes.map((t) => t.url.slice(0, 60)).join(' | ') || '(no iframe target)',
  );

  let report = null;
  if (mirrorTarget) {
    const attached = await send('Target.attachToTarget', { targetId: mirrorTarget.targetId, flatten: true });
    const mirSession = attached.sessionId;
    await send('Runtime.enable', {}, mirSession);
    const r = await send(
      'Runtime.evaluate',
      {
        expression: `(function () {
          var stored = null;
          try { stored = localStorage.getItem('closeUnsafeEnvWarn'); } catch (e) { stored = 'THROW:' + e.name; }
          var text = document.body ? document.body.innerText : '';
          return JSON.stringify({
            href: location.href,
            stored: stored,
            warnShown: text.indexOf('使用环境异常') !== -1,
            bodyLen: text.length,
            hasLoginUi: text.indexOf('登录') !== -1
          });
        })()`,
        returnByValue: true,
        awaitPromise: true,
      },
      mirSession,
    );
    try { report = JSON.parse(r.result?.value); } catch { report = null; }
    console.log('    报告 ' + JSON.stringify(report));

    check('镜像页里标记已落库', report?.stored === MARK_JSON, report?.stored);
    check('镜像页没有「使用环境异常」', report?.warnShown === false, report?.warnShown);
    check('镜像页渲染了登录界面', report?.hasLoginUi === true, report?.bodyLen);
  }

  await send('Target.closeTarget', { targetId });
} finally {
  try { socket?.close(); } catch {}
  server.close();
  chrome.kill();
  try { rmSync(profile, { recursive: true, force: true }); } catch {}
}

console.log(failed === 0 ? '\n全部通过' : `\n${failed} 项失败`);
process.exit(failed === 0 ? 0 : 1);

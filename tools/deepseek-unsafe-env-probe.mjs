// 「使用环境异常」弹窗的触发条件实证。
//
// 背景：右栏打开 chat.deepseek.com（原生或镜像）时会弹出「使用环境异常」。
// 官方 bundle（main.b2127178f0.js）里的判据是：
//   Ap = UA.toLowerCase().includes('electron') || window.process.type === 'renderer'
//   Ag = UA.includes('Tauri') || window.__TAURI__
//   两者任一为真就渲染该弹窗；关闭状态记在 localStorage 里，所以只弹一次。
//
// 本探针用 headless Chrome 打开真实站点，只改 UA 这一个变量，比对弹窗是否出现，
// 从而把「是不是 UA 决定的」从推断变成实测。
//
// 跑法：node tools/deepseek-unsafe-env-probe.mjs
//   0=符合预期（带 Electron 令牌出现弹窗、纯 Chrome 不出现）
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const CDP_PORT = 9381;
const TARGET = process.argv[2] ?? 'https://chat.deepseek.com/';
const SETTLE_MS = Number(process.argv[3] ?? 9000);

const CHROME_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36';
// Electron 的默认 UA 就是在 Chrome UA 里插 `Electron/<ver>`；DSH 桌面版即此形态。
const ELECTRON_UA = CHROME_UA.replace('Safari/537.36', 'Electron/24.8.8 Safari/537.36');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const profile = mkdtempSync(join(tmpdir(), 'dsh-ds-env-'));
const chrome = spawn(
  CHROME,
  [
    '--headless=new',
    `--remote-debugging-port=${CDP_PORT}`,
    `--user-data-dir=${profile}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-gpu',
    '--window-size=1280,900',
    'about:blank',
  ],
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

/** 单连接 + flatten：命令带上 sessionId 直接发给页面 target。 */
async function openSession(webSocketUrl) {
  const socket = new WebSocket(webSocketUrl);
  const pending = new Map();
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
  let nextId = 1;
  const send = (method, params = {}, sessionId) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      const payload = { id, method, params };
      if (sessionId) payload.sessionId = sessionId;
      socket.send(JSON.stringify(payload));
    });
  return { send, close: () => socket.close() };
}

/** 设定 UA → 打开站点 → 等 SPA 起来 → 读「使用环境异常」文案是否在 DOM 里。 */
async function runOnce(send, userAgent) {
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });

  await send('Page.enable', {}, sessionId);
  await send('Runtime.enable', {}, sessionId);
  await send('Network.setUserAgentOverride', { userAgent }, sessionId);
  await send('Page.navigate', { url: TARGET }, sessionId);
  await sleep(SETTLE_MS);

  const probe = await send(
    'Runtime.evaluate',
    {
      expression: `(function () {
        var text = document.body ? document.body.innerText : '';
        return JSON.stringify({
          ua: navigator.userAgent,
          hasProcess: typeof window.process !== 'undefined',
          processType: (window.process && window.process.type) || null,
          warnShown: text.indexOf('使用环境异常') !== -1,
          warnBody: text.indexOf('数据和隐私泄露') !== -1,
          bodyLength: text.length
        });
      })()`,
      returnByValue: true,
    },
    sessionId,
  );

  await send('Target.closeTarget', { targetId });
  return JSON.parse(probe.result.value);
}

let failed = 0;
function check(ok, message, detail) {
  if (ok) {
    console.log(`  ok   ${message}`);
  } else {
    failed++;
    console.log(`  FAIL ${message}${detail === undefined ? '' : ' → ' + detail}`);
  }
}

try {
  const webSocketUrl = await endpoint();
  const { send, close } = await openSession(webSocketUrl);

  console.log(`目标 ${TARGET}`);
  console.log('\n[1] UA 带 Electron 令牌（DSH 桌面版原生 webview 的真实形态）');
  const withElectron = await runOnce(send, ELECTRON_UA);
  console.log('    ' + JSON.stringify(withElectron));
  check(withElectron.ua.includes('Electron/'), 'UA 覆盖生效', withElectron.ua);
  check(withElectron.warnShown, '出现「使用环境异常」弹窗');
  check(withElectron.warnBody, '弹窗正文是隐私风险提示');

  console.log('\n[2] 同一站点，UA 换成纯 Chrome');
  const plain = await runOnce(send, CHROME_UA);
  console.log('    ' + JSON.stringify(plain));
  check(!plain.ua.includes('Electron/'), 'UA 里没有 Electron 令牌', plain.ua);
  check(!plain.warnShown, '不出现「使用环境异常」弹窗');

  close();
  console.log(
    `\n结论：弹窗只由 UA 里的 Electron 令牌决定（带令牌 ${withElectron.warnShown} / 纯 Chrome ${plain.warnShown}）`,
  );
  console.log(failed === 0 ? '\n全部通过' : `\n${failed} 项失败`);
} finally {
  chrome.kill();
  try {
    rmSync(profile, { recursive: true, force: true });
  } catch {}
}

process.exit(failed === 0 ? 0 : 1);

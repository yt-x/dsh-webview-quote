// 「使用环境异常」提示的预置已读标记。
//
// 背景：官方前端读到 UA 里的 Electron 令牌就渲染这句提示；关闭状态记在站点自己的
// localStorage 键 closeUnsafeEnvWarn 里（value === true 即视为已读）。
// 处置：不改 UA（不伪装），只把「已读」预置好。
//
// 两个承载模式的时机不同，测试分三块：
//   A 单元：只有 deepseek 配了标记，shim 填值正确、且写在 shim 最前面；
//   B 浏览器：镜像模式——shim 在页面脚本之前执行，写完页面就看不到提示；
//   C 源码：原生模式——dom-ready 已晚于页面读值，必须补写后重载一次，
//     并核对 client.js 与 sites.js 两份站点表的键和值不漂移。
//
// 跑法：node tools/unsafe-env-mark-test.mjs （0=全过）
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SITES, renderShim } from '../sites.js';
import { injectScripts } from '../index.js';

const MARK_KEY = 'closeUnsafeEnvWarn';
const MARK_VALUE = { value: true, __version: '0' };
const MARK_JSON = JSON.stringify(MARK_VALUE);

let pass = 0;
let fail = 0;
function check(name, actual, expected) {
  if (actual === expected) {
    pass++;
    console.log(`  ok   ${name}`);
  } else {
    fail++;
    console.log(`  FAIL ${name}\n       got: ${JSON.stringify(actual)}\n        exp: ${JSON.stringify(expected)}`);
  }
}

/* ---------- A 单元：配置与 shim 填充 ---------- */

console.log('[A] 站点配置与 shim 填充');
check('deepseek 配了预置标记', SITES.deepseek.preMark?.key, MARK_KEY);
check('deepseek 标记值', JSON.stringify(SITES.deepseek.preMark?.value ?? null), MARK_JSON);
check('qianwen 不预置', SITES.qianwen.preMark ?? null, null);
check('kimi 不预置', SITES.kimi.preMark ?? null, null);

const dsShim = renderShim(SITES.deepseek);
check('deepseek shim 填入了键值', dsShim.includes(`"key":"${MARK_KEY}"`), true);
check('deepseek shim 不再留占位', dsShim.includes('var PREMARK = null;'), false);
check('deepseek shim 里的值可解析', /"raw":"\{\\"value\\":true/.test(dsShim) || dsShim.includes('\\"value\\":true'), true);

const shimWriteAt = dsShim.indexOf(`localStorage.setItem(PREMARK.key`);
const shimTargetAt = dsShim.indexOf('function isTarget(');
check('写入语句存在', shimWriteAt >= 0, true);
check('写入早于 shim 其它逻辑', shimWriteAt >= 0 && shimTargetAt >= 0 && shimWriteAt < shimTargetAt, true);

const qwShim = renderShim(SITES.qianwen);
check('qianwen shim 仍是 null（不误写）', qwShim.includes('var PREMARK = null;'), true);

/* ---------- C 源码：原生模式的时机与两份站点表一致性 ---------- */

console.log('\n[C] 原生模式（client.js）');
const clientSrc = readFileSync(new URL('../client.js', import.meta.url), 'utf8');
const dsEntry = /id: 'deepseek'[^\n]*/.exec(clientSrc)?.[0] ?? '';
check('client.js 的 deepseek 带 preMark', /preMark:\s*'closeUnsafeEnvWarn'/.test(dsEntry), true);
check('client.js 与 sites.js 的键一致', /preMark:\s*'([^']+)'/.exec(dsEntry)?.[1], MARK_KEY);
check('client.js 写入的值与 sites.js 一致', clientSrc.includes(`'${MARK_JSON}'`), true);
check('原生路径有"已读就跳过"的守卫', clientSrc.includes('.value === true'), true);
check('原生路径会重载一次', /element\.reload\(\)/.test(clientSrc), true);
const attachAt = clientSrc.search(/addEventListener\('dom-ready',\s*markUnsafeEnvRead/);
const loadAt = clientSrc.indexOf('await element.loadURL(siteById(siteId).origin');
check('dom-ready 监听先于导航挂上', attachAt >= 0 && loadAt >= 0 && attachAt < loadAt, true);

/* ---------- B 浏览器：镜像模式下 shim 先于页面脚本 ---------- */

/** 假站点：页面脚本在自己的执行才去读标记，模拟官方前端「加载时读一次」。 */
function fakePage(label) {
  return `<!doctype html><html><head><meta charset="utf-8"><title>${label}</title></head><body>
<div id="root"></div>
<script>
  var raw = null;
  try { raw = localStorage.getItem(${JSON.stringify(MARK_KEY)}); } catch (e) {}
  var dismissed = false;
  try { dismissed = JSON.parse(raw || 'null').value === true; } catch (e) {}
  window.__probe = { readAt: Date.now(), raw: raw, dismissed: dismissed };
  if (!dismissed) {
    var box = document.createElement('div');
    box.textContent = '使用环境异常';
    box.id = 'warn';
    document.body.appendChild(box);
  }
</script>
</body></html>`;
}

const PAGES = {
  '/': injectScripts(fakePage('probe'), SITES.deepseek),
};

/** 每个站点一个独立端口：localStorage 按 origin 隔离，才测得出「只给 deepseek 写」。 */
const served = [];
function serveOnce(port, html) {
  const srv = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(html);
  });
  served.push(srv);
  return new Promise((resolve) => srv.listen(port, '127.0.0.1', resolve));
}

const DS_PORT = 4581;
const QW_PORT = 4582;
await serveOnce(DS_PORT, PAGES['/']);
await serveOnce(QW_PORT, injectScripts(fakePage('probe'), SITES.qianwen));

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const CDP_PORT = 9387;
const CHROME_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36';
const ELECTRON_UA = CHROME_UA.replace('Safari/537.36', 'Electron/24.8.8 Safari/537.36');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const profile = mkdtempSync(join(tmpdir(), 'dsh-unsafe-mark-'));
const chrome = spawn(
  CHROME,
  ['--headless=new', `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=${profile}`,
    '--no-first-run', '--disable-gpu', '--window-size=1280,900', 'about:blank'],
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

let socket;
let nextId = 1;
const pending = new Map();
try {
  socket = new WebSocket(await endpoint());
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

  async function load(port, userAgent) {
    const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    await send('Page.enable', {}, sessionId);
    await send('Runtime.enable', {}, sessionId);
    await send('Network.setUserAgentOverride', { userAgent }, sessionId);
    await send('Page.navigate', { url: `http://127.0.0.1:${port}/` }, sessionId);
    await sleep(1200);
    const probe = await send(
      'Runtime.evaluate',
      {
        expression: `(function () {
          var raw = null;
          try { raw = localStorage.getItem(${JSON.stringify(MARK_KEY)}); } catch (e) {}
          return JSON.stringify({
            ua: navigator.userAgent,
            warnShown: !!document.getElementById('warn'),
            stored: raw,
            dismissedAtRead: window.__probe ? window.__probe.dismissed : null,
            readRaw: window.__probe ? window.__probe.raw : null
          });
        })()`,
        returnByValue: true,
      },
      sessionId,
    );
    await send('Target.closeTarget', { targetId });
    return JSON.parse(probe.result.value);
  }

  console.log('\n[B] 镜像模式：shim 先于页面脚本');
  const ds = await load(DS_PORT, ELECTRON_UA);
  console.log('    ' + JSON.stringify(ds));
  check('deepseek 页面读到时已是已读', ds.dismissedAtRead, true);
  check('deepseek 页面没有提示', ds.warnShown, false);
  check('deepseek 标记已落库', ds.stored, MARK_JSON);

  const qw = await load(QW_PORT, ELECTRON_UA);
  console.log('    ' + JSON.stringify(qw));
  check('qianwen 不写标记', qw.stored, null);
  check('qianwen 仍会出现提示（未误改）', qw.warnShown, true);
} finally {
  try { socket?.close(); } catch {}
  for (const srv of served) srv.close();
  chrome.kill();
  try { rmSync(profile, { recursive: true, force: true }); } catch {}
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);

// 测试：深色主题下工具栏站选择器的文字是否还看得见。
//
// 背景：`.wvq-select` 是原生 <select>，写的是 `background: transparent; color: inherit`。
// 深色主题下 inherit 拿到的是浅色文字，而原生下拉弹出层由浏览器自己画背景（默认浅色），
// 结果就是「白底白字」——选项列表里除高亮那一行外全都看不见。
//
// 所以判据不是「CSS 里写了什么」，而是据实算对比度：
//   1. option 的背景必须不透明——透明时浏览器用自己的默认底色，我们算出来的对比度不算数
//   2. option 文字与 option 背景对比度 >= 4.5（WCAG AA 正文）
//   3. 收起状态的 select 文字与它实际落在的背景对比度 >= 4.5
//
// 主题变量值取自 DSH 本体（app.asar 里 body[data-ds-dark-theme] 的定义），
// 用真值而不是自造色，测试结论才对得上真机。
//
// 用法：node tools/dark-theme-select-test.mjs（0=全过）
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';

const HERE = dirname(fileURLToPath(import.meta.url));
const CLIENT = join(HERE, '..', 'client.js');
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const CDP_PORT = 9377;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 从 client.js 里取 CSS 模板串，避免测试与实现各写一份站点/样式表。
function extractCss(source) {
  const start = source.indexOf('const CSS = `');
  if (start === -1) throw new Error('client.js 里找不到 const CSS = `');
  const from = start + 'const CSS = `'.length;
  const end = source.indexOf('`;', from);
  if (end === -1) throw new Error('CSS 模板串没有闭合');
  return source.slice(from, end);
}

const CSS = extractCss(readFileSync(CLIENT, 'utf8'));

// DSH 真实主题色：light 用 neutral-bluish-00/1000，dark 用 950/850/50。
const THEMES = {
  light: {
    label: '浅色',
    vars: `--dsw-alias-bg-base:#ffffff;
           --dsw-alias-bg-layer-1:#ffffff;
           --dsw-alias-bg-layer-2:#ffffff;
           --dsw-alias-label-primary:#0f1115;
           --dsw-alias-label-secondary:#61666b;`,
    selector: 'body',
  },
  dark: {
    label: '深色',
    vars: `--dsw-alias-bg-base:#151517;
           --dsw-alias-bg-layer-1:#232324;
           --dsw-alias-bg-layer-2:#2c2c2e;
           --dsw-alias-label-primary:#f9fafb;
           --dsw-alias-label-secondary:#cfd3d6;`,
    selector: 'body[data-ds-dark-theme]',
  },
};

const PAGE = `<!doctype html>
<html lang="zh"><head><meta charset="utf-8"><title>select contrast</title>
<style>
html, body { height: 100%; }
body { margin: 0; color: var(--dsw-alias-label-primary); background-color: var(--dsw-alias-bg-base); }
${THEMES.light.selector} { ${THEMES.light.vars} }
${THEMES.dark.selector} { ${THEMES.dark.vars} }
${CSS}
</style></head>
<body>
  <div class="wvq-root">
    <div class="wvq-bar">
      <select class="wvq-select" id="site">
        <option>DeepSeek 网页版</option>
        <option selected>通义千问</option>
        <option>Kimi</option>
      </select>
      <button type="button" class="wvq-btn">引用选区</button>
    </div>
  </div>
</body></html>`;

function parseColor(text) {
  const m = String(text).match(/rgba?\(([^)]*)\)/i);
  if (!m) return null;
  const parts = m[1].split(',').map((v) => Number.parseFloat(v.trim()));
  if (parts.length < 3 || parts.some((v) => Number.isNaN(v))) return null;
  return { r: parts[0], g: parts[1], b: parts[2], a: parts.length > 3 ? parts[3] : 1 };
}

/** 半透明前景压到背景上，得到实际看到的颜色。 */
function composite(fg, bg) {
  return {
    r: fg.r * fg.a + bg.r * (1 - fg.a),
    g: fg.g * fg.a + bg.g * (1 - fg.a),
    b: fg.b * fg.a + bg.b * (1 - fg.a),
    a: 1,
  };
}

function luminance(c) {
  const ch = (v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * ch(c.r) + 0.7152 * ch(c.g) + 0.0722 * ch(c.b);
}

function contrastRatio(a, b) {
  const l1 = luminance(a);
  const l2 = luminance(b);
  const [hi, lo] = l1 > l2 ? [l1, l2] : [l2, l1];
  return (hi + 0.05) / (lo + 0.05);
}

let failed = 0;
function check(ok, label, detail) {
  if (ok) {
    console.log(`  ok   ${label}${detail ? ` (${detail})` : ''}`);
  } else {
    failed += 1;
    console.log(`  FAIL ${label}${detail ? ` (${detail})` : ''}`);
  }
}

// ---- 起本地服务 + headless Chrome ----
const { createServer } = await import('node:http');
const PORT = 4571;
const server = createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
  res.end(PAGE);
});
await new Promise((resolve) => server.listen(PORT, '127.0.0.1', resolve));

const profile = mkdtempSync(join(tmpdir(), 'dsh-select-contrast-'));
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
  for (let i = 0; i < 80; i += 1) {
    try {
      const r = await fetch(`http://127.0.0.1:${CDP_PORT}/json/version`);
      if (r.ok) return (await r.json()).webSocketDebuggerUrl;
    } catch {}
    await sleep(250);
  }
  throw new Error('chrome 没起来');
}

const ws = new WebSocket(await endpoint());
await new Promise((resolve, reject) => {
  ws.addEventListener('open', resolve, { once: true });
  ws.addEventListener('error', reject, { once: true });
});

let nextId = 1;
const pending = new Map();
ws.addEventListener('message', (event) => {
  const msg = JSON.parse(event.data);
  if (msg.id === undefined) return;
  const entry = pending.get(msg.id);
  pending.delete(msg.id);
  if (entry) entry(msg);
});
function send(method, params = {}, sessionId) {
  const id = nextId++;
  const payload = { id, method, params };
  if (sessionId) payload.sessionId = sessionId;
  ws.send(JSON.stringify(payload));
  return new Promise((resolve) => pending.set(id, resolve));
}

const { result: targets } = await send('Target.getTargets');
const page = targets.targetInfos.find((info) => info.type === 'page');
const { result: attached } = await send('Target.attachToTarget', { targetId: page.targetId, flatten: true });
const session = attached.sessionId;
await send('Page.enable', {}, session);
await send('Runtime.enable', {}, session);
await send('Page.navigate', { url: `http://127.0.0.1:${PORT}/` }, session);
await sleep(900);

const PROBE = `(() => {
  const sel = document.querySelector('.wvq-select');
  const opt = sel.options[sel.selectedIndex];
  const pick = (cs) => ({ color: cs.color, background: cs.backgroundColor });
  return { select: pick(getComputedStyle(sel)), option: pick(getComputedStyle(opt)), body: pick(getComputedStyle(document.body)), scheme: getComputedStyle(sel).colorScheme };
})()`;

console.log(`select contrast — http://127.0.0.1:${PORT}/\n`);

for (const [key, theme] of Object.entries(THEMES)) {
  const apply = theme.selector === 'body' ? '' : `document.body.setAttribute('data-ds-dark-theme','')`;
  await send(
    'Runtime.evaluate',
    { expression: `(() => { ${apply}; return true; })()` },
    session,
  );

  const { result } = await send('Runtime.evaluate', { expression: PROBE, returnByValue: true }, session);
  const data = result.result?.value;
  console.log(`===== ${theme.label} =====`);
  if (!data) {
    failed += 1;
    console.log('  探测失败：拿不到 computed style');
    continue;
  }

  const optFg = parseColor(data.option.color);
  const optBg = parseColor(data.option.background);
  const selFg = parseColor(data.select.color);
  const selBg = parseColor(data.select.background);
  const pageBg = parseColor(data.body.background) ?? { r: 255, g: 255, b: 255, a: 1 };

  console.log(`  option 文字 ${data.option.color} / 背景 ${data.option.background}`);
  console.log(`  select 文字 ${data.select.color} / 背景 ${data.select.background}`);

  if (!optFg || !optBg || !selFg || !selBg) {
    failed += 1;
    console.log('  FAIL 颜色值解析不出来');
    continue;
  }

  // 弹出层背景必须由我们自己定：透明时浏览器会用它自己的默认底色画弹出层，
  // 那时候「文字色 vs 背景色」算出来的对比度是自欺欺人（等于拿文字色跟自己比）。
  const optOpaque = optBg.a >= 1;
  check(optOpaque, 'option 背景不透明（弹出层底色受我们控制）', `alpha=${optBg.a}`);
  if (optOpaque) {
    const optContrast = contrastRatio(composite(optFg, optBg), optBg);
    check(optContrast >= 4.5, 'option 文字对比度 >= 4.5', `${optContrast.toFixed(2)}:1`);
  } else {
    console.log('  跳过 option 对比度：背景透明时浏览器自带底色，算不出真实对比度');
  }

  // 收起状态：select 背景透明时，它落在页面/工具栏背景上。
  const selEffectiveBg = selBg.a >= 1 ? selBg : composite(selBg, pageBg);
  const selContrast = contrastRatio(composite(selFg, selEffectiveBg), selEffectiveBg);
  check(selContrast >= 4.5, 'select 文字对比度 >= 4.5', `${selContrast.toFixed(2)}:1`);

  // 弹出层边框/滚动条跟随 color-scheme；不显式声明就会跟着系统走（normal），
  // 系统深色 + 应用浅色时会画出深色边框配浅色列表。两边都写死，测试按值断言。
  const wantScheme = key === 'dark' ? 'dark' : 'light';
  check(String(data.scheme) === wantScheme, `color-scheme = ${wantScheme}`, String(data.scheme));
}

ws.close();
chrome.kill();
server.close();
await sleep(300);
try {
  rmSync(profile, { recursive: true, force: true });
} catch {}

console.log(`\n${failed === 0 ? '全过' : `${failed} 项失败`}`);
process.exit(failed === 0 ? 0 : 1);

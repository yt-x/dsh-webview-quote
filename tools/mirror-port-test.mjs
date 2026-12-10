// 镜像端口可用性：默认端口必须真的能绑上，且不落在系统预留段里。
//
// 背景：Windows 的 Hyper-V / WinNAT 会把动态端口段成段「预留」，落在预留段里的
// 端口绑定会直接 EACCES（不是 EADDRINUSE，进程管理器里也看不到占用者）。
// 4399–4401 曾这样整段不可用，表现是右栏「网页服务没有在运行：Failed to fetch」，
// 而 host 日志里只有一句 failed to listen。
//
// 因此这里的判据不是「代码里写了端口」，而是：
//   A 两份站点表的端口一致（client.js 与 sites.js 各存一份）；
//   B 每个默认端口在本机真能 listen 成功；
//   C 端口不落在系统 TCP 预留段内，也不落在动态端口段内
//     （动态段里的端口会被临时连接随机占走，造成偶发 EADDRINUSE）。
//
// 跑法：node tools/mirror-port-test.mjs （0=全过）
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { SITES, SITE_LIST } from '../sites.js';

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

/* ---------- A 两份站点表一致 ---------- */

console.log('[A] 两份站点表的端口');
const clientSrc = readFileSync(new URL('../client.js', import.meta.url), 'utf8');
const clientPorts = {};
for (const match of clientSrc.matchAll(/id: '([^']+)'[^\n]*?port: (\d+)/g)) {
  clientPorts[match[1]] = Number(match[2]);
}
console.log('    client.js: ' + JSON.stringify(clientPorts));
console.log('    sites.js : ' + JSON.stringify(Object.fromEntries(SITE_LIST.map((s) => [s.id, s.port]))));
for (const site of SITE_LIST) {
  check(`${site.id} 端口两边一致`, clientPorts[site.id], site.port);
}
const ports = SITE_LIST.map((s) => s.port);
check('三站端口互不相同', new Set(ports).size, ports.length);

/* ---------- C 不落系统预留段 / 动态段（仅 Windows） ---------- */

console.log('\n[C] 与系统端口策略的关系');
if (process.platform === 'win32') {
  const excluded = [];
  const raw = execFileSync('netsh', ['int', 'ipv4', 'show', 'excludedportrange', 'protocol=tcp'], {
    encoding: 'utf8',
  });
  for (const line of raw.split(/\r?\n/)) {
    const m = /^\s*(\d+)\s+(\d+)/.exec(line);
    if (m) excluded.push([Number(m[1]), Number(m[2])]);
  }
  console.log('    预留段: ' + (excluded.map(([a, b]) => `${a}-${b}`).join(', ') || '(none)'));

  const dyn = /Start Port\s*:\s*(\d+)[\s\S]*?Number of Ports\s*:\s*(\d+)/.exec(
    execFileSync('netsh', ['int', 'ipv4', 'show', 'dynamicport', 'tcp'], { encoding: 'utf8' }),
  );
  const dynStart = Number(dyn?.[1] ?? 0);
  const dynEnd = dynStart + Number(dyn?.[2] ?? 0) - 1;
  console.log(`    动态段: ${dynStart}-${dynEnd}`);

  for (const site of SITE_LIST) {
    const inExcluded = excluded.some(([a, b]) => site.port >= a && site.port <= b);
    const inDynamic = site.port >= dynStart && site.port <= dynEnd;
    check(`${site.id} 端口 ${site.port} 不在预留段`, inExcluded, false);
    check(`${site.id} 端口 ${site.port} 不在动态段`, inDynamic, false);
  }
} else {
  console.log('    跳过（非 Windows）');
}

/* ---------- B 真能绑上 ---------- */

console.log('\n[B] 实际绑定');
// 插件运行时端口本来就该被自己占着，这时去 bind 只会得到 EADDRINUSE。
// 先问 `/__whoami`：答的是本插件的这一站，说明端口可用且正在服务；否则才试绑。
async function probeLive(site) {
  try {
    const response = await fetch(`http://127.0.0.1:${site.port}/__whoami`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(1500),
    });
    if (!response.ok) return null;
    const payload = await response.json().catch(() => null);
    if (!payload || payload.plugin !== 'dsh-webview-quote') return null;
    if (payload.site && payload.site.id !== site.id) return null;
    return payload.version ?? 'unknown';
  } catch {
    return null;
  }
}

for (const site of SITE_LIST) {
  const live = await probeLive(site);
  if (live) {
    check(`${site.id} 端口 ${site.port} 正在被本插件服务（version ${live}）`, 'live', 'live');
    continue;
  }
  const result = await new Promise((resolve) => {
    const server = createServer(() => {});
    server.once('error', (error) => resolve('bind failed: ' + error.code));
    server.listen(site.port, '127.0.0.1', () => server.close(() => resolve('ok')));
  });
  check(`${site.id} 端口 ${site.port} 可绑定`, result, 'ok');
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);

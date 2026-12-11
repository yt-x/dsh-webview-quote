#!/usr/bin/env node
// 按站点取承载模式的等价验证：复制 client.js 里 readMode 的判断逻辑，覆盖默认值、
// 按站点记忆、无桥降级、旧全局键兜底与新键优先五组情形。
// 用法：node tools/mode-resolution-test.mjs（0=全过 / 1=有失败）
import { readFileSync } from 'node:fs';
import { SITE_LIST } from '../sites.js';

const CLIENT = new URL('../client.js', import.meta.url);

/** 从源码里取 SITES 的 id 与 defaultMode，避免测试与实现各写一份站点表。 */
function sitesFromSource(source) {
  const block = source.slice(source.indexOf('const SITES = ['), source.indexOf('];', source.indexOf('const SITES = [')));
  const sites = [];
  for (const match of block.matchAll(/id:\s*'([^']+)'[\s\S]*?defaultMode:\s*'([^']+)'/g)) {
    sites.push({ id: match[1], defaultMode: match[2] });
  }
  return sites;
}

const source = readFileSync(CLIENT, 'utf8');
const SITES = sitesFromSource(source);
if (SITES.length === 0) {
  console.error('FAIL 无法从 client.js 解析出 SITES/defaultMode');
  process.exit(1);
}

const WS = 'dsh-webview-quote';
const siteById = (id) => SITES.find((site) => site.id === id) ?? SITES[0];
const modeKey = (id) => WS + ':mode:' + id;

/** 与 client.js 的 readMode 同构：站点键 → 旧全局键 → 站点默认 → 无桥降级。 */
function makeReadMode(store, bridgeAvailable) {
  return function readMode(siteId) {
    const fallback = siteById(siteId).defaultMode ?? 'native';
    let stored;
    let legacy;
    try {
      stored = store[modeKey(siteId)];
      if (stored !== 'native' && stored !== 'mirror') legacy = store[WS + ':mode'];
    } catch {
      // localStorage 不可用时按站点默认走。
    }
    const chosen =
      stored === 'native' || stored === 'mirror'
        ? stored
        : legacy === 'native' || legacy === 'mirror'
          ? legacy
          : fallback;
    if (chosen === 'native' && !bridgeAvailable) return 'mirror';
    return chosen;
  };
}

const results = [];
function check(label, got, want) {
  results.push({ label, got, want, ok: got === want });
}

const defaultOf = (id) => siteById(id).defaultMode;

// 站点数不写死：与 sites.js 的实际条目数比对。加站点时这里不该需要改。
check('客户端站点数等于站点表条目数', String(SITES.length), String(SITE_LIST.length));
check('客户端站点 id 覆盖站点表', SITES.map((s) => s.id).sort().join(','), SITE_LIST.map((s) => s.id).sort().join(','));
for (const site of SITES) {
  check(`空存储 ${site.id} 用默认(${site.defaultMode})`, makeReadMode({}, true)(site.id), site.defaultMode);
}
check('无桥时千问降级镜像', makeReadMode({}, false)('qianwen'), 'mirror');

const qianwenMirror = makeReadMode({ [modeKey('qianwen')]: 'mirror' }, true);
check('千问手动切镜像后保持', qianwenMirror('qianwen'), 'mirror');
check('千问的选择不影响 deepseek', qianwenMirror('deepseek'), defaultOf('deepseek'));

const deepseekNative = makeReadMode({ [modeKey('deepseek')]: 'native' }, true);
check('deepseek 手动切原生后保持', deepseekNative('deepseek'), 'native');
check('deepseek 的选择不影响 qianwen', deepseekNative('qianwen'), defaultOf('qianwen'));

check('旧全局键作兜底', makeReadMode({ [WS + ':mode']: 'native' }, true)('deepseek'), 'native');
check(
  '新站点键优先于旧全局键',
  makeReadMode({ [WS + ':mode']: 'native', [modeKey('deepseek')]: 'mirror' }, true)('deepseek'),
  'mirror',
);

let failed = 0;
for (const item of results) {
  if (item.ok) console.log(`ok   ${item.label}: ${item.got}`);
  else {
    failed += 1;
    console.log(`FAIL ${item.label}: got=${item.got} want=${item.want}`);
  }
}
console.log(`\n${results.length - failed}/${results.length} 通过`);
process.exit(failed === 0 ? 0 : 1);

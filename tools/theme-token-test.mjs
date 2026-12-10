// 主题令牌：client 的 CSS 只能引用 DSH 真实存在的令牌。
//
// 背景：`--dsw-alias-border-subtle` 与 `--dsw-alias-bg-hover` 曾长期写在 CSS 里，
// 实际并不存在，一直静默走 fallback。它们不报错、不白屏，只是外观悄悄脱钩主题，
// 靠肉眼几乎发现不了。
//
// 判据怎么来的：在所有已装插件的产物里统计令牌出现情况——上面两个只出现在本插件
// （以及它的旧 @local 副本）里，其余第三方插件（dsh-context、dsh-better-sidebar、
// dsh-learn-mode、@xmanrui/dsh-im）一致使用 `border-l2` / `interactive-bg-hover`。
//
// 跑法：node tools/theme-token-test.mjs （0=全过）
import { readFileSync } from 'node:fs';

const client = readFileSync(new URL('../client.js', import.meta.url), 'utf8');

/** 已核实存在的令牌（DSH 内置 UI 与多个第三方插件共同使用）。 */
const KNOWN = new Set([
  '--dsw-alias-bg-base',
  '--dsw-alias-bg-layer-1',
  '--dsw-alias-bg-layer-2',
  '--dsw-alias-bg-layer-3',
  '--dsw-alias-label-primary',
  '--dsw-alias-label-secondary',
  '--dsw-alias-border',
  '--dsw-alias-border-l1',
  '--dsw-alias-border-l2',
  '--dsw-alias-border-l3',
  '--dsw-alias-border-l4',
  '--dsw-alias-border-selected',
  '--dsw-alias-interactive-bg-hover',
  '--dsw-alias-interactive-bg-active',
]);

/** 已知不存在、不许再写回来的令牌。 */
const BANNED = ['--dsw-alias-border-subtle', '--dsw-alias-bg-hover'];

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

const used = [...new Set([...client.matchAll(/--dsw-alias-[a-z0-9-]+/g)].map((m) => m[0]))].sort();
console.log('CSS 里用到的令牌: ' + (used.join(', ') || '(none)'));

for (const token of used) check(`${token} 是真实令牌`, KNOWN.has(token), true);
for (const token of BANNED) check(`${token} 不再出现`, used.includes(token), false);

check('用到主题令牌（不是纯硬编码颜色）', used.length > 0, true);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);

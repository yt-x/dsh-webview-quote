// 规格里的站点表必须与 sites.js 一致。
//
// 为什么需要它：加站点时「代码加了、规格忘了」是重复出现的漂移。消融实验的 9 次运行里
// 每个会话都要手工同步这张表，说明它靠自觉必然漏。这里把「规格的站点表 = 代码的站点表」
// 变成一条断言：端口集合必须完全一致，多一行、少一行、改错端口都会红。
//
// 跑法：node tools/spec-site-table-test.mjs（0=全过）
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { SITES, SITE_LIST } from '../sites.js';

// 工作区里是 spec/CURRENT.md，公开仓库与 npm 包里同步成 docs/spec.md；两处都认。
const SPEC_CANDIDATES = ['../spec/CURRENT.md', '../docs/spec.md'];
const specPath = SPEC_CANDIDATES.map((p) => fileURLToPath(new URL(p, import.meta.url))).find((p) => existsSync(p));
if (!specPath) {
  console.log('  FAIL 找不到规格文件（试过 ' + SPEC_CANDIDATES.join(' / ') + '）');
  process.exit(1);
}
const spec = readFileSync(specPath, 'utf8');

/** 取 `## 站点` 到下一个 `## ` 之间的表格行，返回 [{name, port}]。 */
function siteRows(text) {
  const start = text.indexOf('## 站点');
  if (start < 0) return null;
  const next = text.indexOf('\n## ', start + 3);
  const section = text.slice(start, next < 0 ? text.length : next);
  const rows = [];
  for (const line of section.split('\n')) {
    const m = /^\|\s*([^|]+?)\s*\|\s*(\d{2,5})\s*\|/.exec(line);
    if (m) rows.push({ name: m[1].trim(), port: Number(m[2]) });
  }
  return rows;
}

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

const rows = siteRows(spec);
check('规格里有「## 站点」表格', rows !== null, true);

const specPorts = (rows ?? []).map((r) => r.port).sort((a, b) => a - b);
const codePorts = SITE_LIST.map((s) => s.port).sort((a, b) => a - b);

check('规格站点表的端口集合等于站点表', specPorts.join(','), codePorts.join(','));
check('规格站点表行数等于站点数', (rows ?? []).length, SITE_LIST.length);

for (const site of SITE_LIST) {
  const row = (rows ?? []).find((r) => r.port === site.port);
  check(`${site.id} 在规格站点表里有对应端口 ${site.port}`, Boolean(row), true);
  if (row) {
    const label = site.clientLabel ?? site.label;
    check(`${site.id} 的规格名称包含「${label}」`, row.name.includes(label), true);
  }
}

// 反向：sites.js 里也不能出现规格没写的端口
for (const row of rows ?? []) {
  check(`规格里的端口 ${row.port} 在站点表里存在`, Boolean(SITES[Object.keys(SITES).find((k) => SITES[k].port === row.port)]), true);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);

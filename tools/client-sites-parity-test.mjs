// 客户端站点表一致性：client.js 里的站点表必须由 sites.js 生成，且没有手抄副本。
//
// 为什么需要它：client 半区是单文件产物，import 不到 host 半区的 sites.js，历史上
// 是手抄一份，于是 id / 端口 / origin / 标签 / 预置标记的 JSON 都有两个副本。
// 端口漂移能让探针看出一半，preMark 的值漂移则完全无声。
//
// 跑法：node tools/client-sites-parity-test.mjs （0=全过）
import { readFileSync } from 'node:fs';
import { SITES } from '../sites.js';
import { BEGIN, END, renderClientSites } from './gen-client-sites.mjs';

const client = readFileSync(new URL('../client.js', import.meta.url), 'utf8');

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

console.log('[生成块]');
const beginAt = client.indexOf(BEGIN);
const endAt = client.indexOf(END);
check('client.js 里有生成块起始标记', beginAt >= 0, true);
check('client.js 里有生成块结束标记', endAt > beginAt, true);

const block = beginAt >= 0 && endAt > beginAt ? client.slice(beginAt, endAt + END.length) : '';
check('生成块与 sites.js 同步（过期就跑 tools/gen-client-sites.mjs）', block, renderClientSites());

console.log('\n[没有手抄副本]');
check('client.js 不再硬编码 PREMARK_RAW 常量', /const PREMARK_RAW\s*=/.test(client), false);
const sitesDecls = [...client.matchAll(/const SITES = \[/g)].length;
check('站点表只声明一次', sitesDecls, 1);
const declAt = client.indexOf('const SITES = [');
check('唯一那次声明在生成块内', declAt > beginAt && declAt < endAt, true);

console.log('\n[站点元数据齐全]');
for (const site of Object.values(SITES)) {
  check(`${site.id} 有 defaultMode`, typeof site.defaultMode, 'string');
  check(`${site.id} 有 clientLabel`, typeof site.clientLabel, 'string');
  if (site.preMark) {
    check(`${site.id} 的 preMark 可序列化`, typeof JSON.stringify(site.preMark.value), 'string');
  }
}

console.log('\n[生成物可被解析]');
const ids = [...block.matchAll(/id: '([^']+)'/g)].map((m) => m[1]);
check('生成块里的站点数一致', ids.length, Object.keys(SITES).length);
check('生成块覆盖所有站点', ids.slice().sort().join(','), Object.keys(SITES).sort().join(','));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);

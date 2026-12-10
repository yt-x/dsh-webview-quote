// shim 生成：占位符必须被显式填满，缺一个就报错。
//
// 现状（改前）：`renderShim` 做四次 `String.replace('var X = null;', …)`。占位符被
// 重排、改名、或者模板里少写一行，`replace` 都静默不生效——生成出来的 shim 里
// 仍是 `var SUFFIX = null;`，于是子域白名单、预置标记这些功能整体失效，而页面
// 看起来「只是某个功能不好用」，很难定位。
//
// 跑法：node tools/shim-build-test.mjs （0=全过）
import { HOST_REWRITE_SHIM, SITES, fillShim, renderShim } from '../sites.js';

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

function throws(fn) {
  try {
    fn();
    return 'no-throw';
  } catch (error) {
    return 'throw';
  }
}

console.log('[四个占位符都只声明一次]');
for (const [id, site] of Object.entries(SITES)) {
  const shim = renderShim(site);
  for (const name of ['SUFFIX', 'HOSTS', 'DEFAULT_HOST', 'PREMARK']) {
    const count = (shim.match(new RegExp(`var ${name} = `, 'g')) || []).length;
    check(`${id}: ${name} 恰好声明一次`, count, 1);
  }
  check(`${id}: shim 语法可解析`, throws(() => new Function(shim)), 'no-throw');
}

console.log('\n[站点差异真的进了 shim]');
const ds = renderShim(SITES.deepseek);
check('deepseek 的额外宿主进了 HOSTS', ds.includes('fe-static.deepseek.com'), true);
check('deepseek 的预置标记键进了 PREMARK', ds.includes('closeUnsafeEnvWarn'), true);
const qw = renderShim(SITES.qianwen);
check('千问的后缀进了 SUFFIX', qw.includes('.qianwen.com'), true);
check('千问没有预置标记', qw.includes('var PREMARK = null;'), true);

console.log('\n[缺占位符必须报错]');
const broken = HOST_REWRITE_SHIM.replace('  var HOSTS = null;\n', '');
const ALL_NULL = { SUFFIX: 'null', HOSTS: 'null', DEFAULT_HOST: '"x"', PREMARK: 'null' };
check('模板少一个占位符时抛错', throws(() => fillShim(broken, ALL_NULL)), 'throw');
check('正常模板不抛错', throws(() => fillShim(HOST_REWRITE_SHIM, ALL_NULL)), 'no-throw');
check('缺取值时抛错', throws(() => fillShim(HOST_REWRITE_SHIM, { ...ALL_NULL, PREMARK: undefined })), 'throw');

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);

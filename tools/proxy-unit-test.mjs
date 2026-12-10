// 代理内部的单元测试：路由、地址改写、表单体还原、注入点。
//
// 这些原来只有集成探针覆盖（起真反代、打真站点），失败时看不出是哪一层坏的。
// 拆出 src/proxy 之后按函数钉住契约，集成探针只负责「拼起来是否还通」。
//
// 跑法：node tools/proxy-unit-test.mjs （0=全过）
import { SITES } from '../sites.js';
import { HOST_PREFIX, hostAllowed, resolveTarget } from '../src/proxy/routes.js';
import {
  injectScripts,
  mirrorRedirectFields,
  rewriteAbsoluteHosts,
  rewriteSetCookie,
  stripCorsAttributes,
} from '../src/proxy/rewrite.js';
import { fixLoginRedirectType, fixReturnUrl, unmirrorFormBody } from '../src/proxy/server.js';

const deepseek = SITES.deepseek;
const qianwen = SITES.qianwen;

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

console.log('[resolveTarget]');
check('裸路径落在站点主域', resolveTarget(deepseek, '/a/b?x=1').url.href, 'https://chat.deepseek.com/a/b?x=1');
check('/__host/ 允许的精确宿主', resolveTarget(deepseek, '/__host/fe-static.deepseek.com/x.woff2').url.href, 'https://fe-static.deepseek.com/x.woff2');
check('/__host/ 外域被拒', resolveTarget(deepseek, '/__host/evil.example.com/x').rejected, 'evil.example.com');
check('后缀通配站点允许子域', resolveTarget(qianwen, '/__host/passport.qianwen.com/a').url.href, 'https://passport.qianwen.com/a');
check('后缀通配拒绝外域', resolveTarget(qianwen, '/__host/evil.com/a').rejected, 'evil.com');
check('/__host/ 无路径补斜杠', resolveTarget(qianwen, '/__host/passport.qianwen.com').url.href, 'https://passport.qianwen.com/');

console.log('\n[hostAllowed]');
check('精确宿主命中', hostAllowed(deepseek, 'fe-static.deepseek.com'), true);
check('主域本身不算额外宿主', hostAllowed(deepseek, 'chat.deepseek.com'), false);
check('后缀站点命中子域', hostAllowed(qianwen, 'passport.qianwen.com'), true);
check('后缀站点命中裸后缀', hostAllowed(qianwen, 'qianwen.com'), true);
check('后缀站点拒绝别的域', hostAllowed(qianwen, 'qianwen.com.evil.com'), false);

console.log('\n[rewriteAbsoluteHosts]');
check(
  '精确宿主被改写',
  rewriteAbsoluteHosts(deepseek, 'url(https://fe-static.deepseek.com/a.woff2)'),
  `url(${HOST_PREFIX}fe-static.deepseek.com/a.woff2)`,
);
check(
  '后缀站点按实际主机改写',
  rewriteAbsoluteHosts(qianwen, '"https://passport.qianwen.com/x"'),
  `"${HOST_PREFIX}passport.qianwen.com/x"`,
);
check('不相关地址不动', rewriteAbsoluteHosts(deepseek, 'https://example.com/a'), 'https://example.com/a');
check('没有额外宿主的站点原样返回', rewriteAbsoluteHosts(SITES.kimi, 'https://statics.moonshot.cn/a.js'), 'https://statics.moonshot.cn/a.js');

console.log('\n[stripCorsAttributes]');
check('同时剥 crossorigin 与 integrity', stripCorsAttributes('<script crossorigin integrity="sha1-x" src="a.js">'), '<script src="a.js">');

console.log('\n[injectScripts]');
const page = '<!doctype html><html><head><title>t</title></head><body><script>var a=1</script></body></html>';
const injected = injectScripts(page, deepseek);
check('shim 注入在 head 之后', injected.indexOf('data-dsh-host-shim') > injected.indexOf('<head>'), true);
check('shim 早于页面脚本', injected.indexOf('data-dsh-host-shim') < injected.indexOf('var a=1'), true);
check('选区桥在 </body> 之前', injected.indexOf('data-dsh-bridge') < injected.lastIndexOf('</body>'), true);
check('不注入站点不产生 shim', injectScripts(page, SITES.kimi).includes('data-dsh-host-shim'), false);

console.log('\n[unmirrorFormBody]');
check('明文前缀还原', unmirrorFormBody('returnUrl=%2Fa'), 'returnUrl=%2Fa');
check('明文 /__host/ 还原成绝对地址', unmirrorFormBody('r=/__host/passport.qianwen.com/a'), 'r=https://passport.qianwen.com/a');
check('百分号编码的前缀还原', unmirrorFormBody('r=%2F__host%2Fpassport.qianwen.com%2Fa'), 'r=https%3A%2F%2Fpassport.qianwen.com%2Fa');

console.log('\n[fixReturnUrl / fixLoginRedirectType]');
const fixedReturn = fixReturnUrl(qianwen, new URL('https://passport.qianwen.com/x?returnUrl=https%3A%2F%2Fevil.com%2F'));
check('returnUrl 改回站点本域', fixedReturn.searchParams.get('returnUrl'), 'https://www.qianwen.com/');
check('非配置站点不改', fixReturnUrl(deepseek, new URL('https://chat.deepseek.com/?returnUrl=x')).searchParams.get('returnUrl'), 'x');
check(
  'redirectType 改成 iframeRedirect',
  fixLoginRedirectType(qianwen, new URL('https://passport.qianwen.com/x?redirectType=topRedirect')).searchParams.get('redirectType'),
  'iframeRedirect',
);

console.log('\n[mirrorRedirectFields / rewriteSetCookie]');
check('JSON 回跳改写成镜像前缀', mirrorRedirectFields(qianwen, '{"redirectUrl":"https://passport.qianwen.com/a"}'), '{"redirectUrl":"/__host/passport.qianwen.com/a"}');
check('cookie 归一并幂等', rewriteSetCookie(['a=1; Domain=x; SameSite=Lax'])[0], 'a=1; SameSite=None; Secure');
check('非数组原样返回', rewriteSetCookie('a=1'), 'a=1');

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);

// Set-Cookie 改写的单元测试：镜像页在 DSH 里是 dsh-app://app 下的跨站 iframe，
// 浏览器对第三方上下文的 cookie 只保留 `SameSite=None`（且必须带 `Secure`）。
// 把 `SameSite=None` 降级成 `Lax`、或保留站点原本的 `Lax`/缺省值，cookie 会被
// 直接丢弃，登录态传不进镜像页。
//
// 浏览器层面的证据由 tools/lax-cookie-threeparty-probe.mjs 提供：
//   顶层文档 发送 lax,noneSecure,noAttr
//   跨站 iframe 只发送 noneSecure
//
// 跑法：node tools/set-cookie-test.mjs  （0=全过，1=有失败）
import { rewriteSetCookie } from '../index.js';

let pass = 0;
let fail = 0;

function check(name, actual, expected) {
  if (actual === expected) {
    pass++;
    console.log(`  ok   ${name}`);
  } else {
    fail++;
    console.log(`  FAIL ${name}\n       got: ${actual}\n        exp: ${expected}`);
  }
}

/** 拆出属性名序列，便于断言「有 / 没有」而不被顺序牵制。 */
function attrs(cookie) {
  return String(cookie)
    .split(';')
    .slice(1)
    .map((part) => part.trim())
    .filter(Boolean);
}

function hasAttr(cookie, name, value) {
  return attrs(cookie).some((attr) => {
    const eq = attr.indexOf('=');
    const key = (eq === -1 ? attr : attr.slice(0, eq)).toLowerCase();
    if (key !== name.toLowerCase()) return false;
    if (value === undefined) return true;
    return eq !== -1 && attr.slice(eq + 1).toLowerCase() === value.toLowerCase();
  });
}

/** 只保留属性名（丢掉值），用于「不应出现」的断言。 */
function attrNames(cookie) {
  return attrs(cookie).map((attr) => {
    const eq = attr.indexOf('=');
    return (eq === -1 ? attr : attr.slice(0, eq)).toLowerCase();
  });
}

function one(input) {
  const out = rewriteSetCookie([input]);
  return Array.isArray(out) && out.length === 1 ? out[0] : String(out);
}

console.log('rewriteSetCookie');

// 1. 站点原来下发 None + Secure：保留 None，Secure 不丢，Domain 去掉。
{
  const out = one('Q_SESSION=abc; Path=/; Domain=.qianwen.com; SameSite=None; Secure');
  check('保留 cookie 名值', out.split(';')[0].trim(), 'Q_SESSION=abc');
  check('去掉 Domain', attrNames(out).includes('domain'), false);
  check('SameSite=None 仍在', hasAttr(out, 'samesite', 'none'), true);
  check('Secure 仍在', attrNames(out).includes('secure'), true);
  check('保留 Path', hasAttr(out, 'path', '/'), true);
}

// 2. 站点原来下发 Lax（第三方上下文里会被丢弃）→ 必须改成 None + Secure。
{
  const out = one('Q_SESSION=abc; Path=/; SameSite=Lax');
  check('Lax 改写为 None', hasAttr(out, 'samesite', 'none'), true);
  check('Lax 改写后补 Secure', attrNames(out).includes('secure'), true);
  check('Lax 不残留', attrNames(out).filter((n) => n === 'samesite').length, 1);
}

// 3. 站点没写 SameSite（浏览器按 Lax 处理，同样被丢弃）→ 补 None + Secure。
{
  const out = one('Q_SESSION=abc; Path=/');
  check('缺省 SameSite 补 None', hasAttr(out, 'samesite', 'none'), true);
  check('缺省 SameSite 补 Secure', attrNames(out).includes('secure'), true);
}

// 4. 站点写了 None 但漏了 Secure（浏览器会整条拒收）→ 补上 Secure。
{
  const out = one('Q_SESSION=abc; Path=/; SameSite=None');
  check('None 缺 Secure 时补上', attrNames(out).includes('secure'), true);
  check('None 仍在', hasAttr(out, 'samesite', 'none'), true);
}

// 5. `__Host-` 前缀的 cookie 要求 Secure + Path=/ + 无 Domain，改写后仍合法。
{
  const out = one('__Host-token=xyz; Path=/; Domain=.qianwen.com; SameSite=Lax');
  check('__Host- 无 Domain', attrNames(out).includes('domain'), false);
  check('__Host- 带 Secure', attrNames(out).includes('secure'), true);
  check('__Host- Path=/', hasAttr(out, 'path', '/'), true);
  check('__Host- SameSite=None', hasAttr(out, 'samesite', 'none'), true);
}

// 6. HttpOnly 等其它属性原样保留。
{
  const out = one('hl_sk=1; Path=/; HttpOnly; SameSite=Lax');
  check('保留 HttpOnly', attrNames(out).includes('httponly'), true);
}

// 7. 多条 cookie 逐条改写。
{
  const out = rewriteSetCookie([
    'a=1; Path=/; SameSite=Lax',
    'b=2; Path=/; Domain=.qianwen.com; SameSite=None; Secure',
  ]);
  check('多条都改成 None', Array.isArray(out) && out.every((c) => hasAttr(c, 'samesite', 'none')), true);
  check('多条都带 Secure', Array.isArray(out) && out.every((c) => attrNames(c).includes('secure')), true);
}

// 8. 非数组原样返回（上游可能给字符串）。
{
  const raw = 'a=1; Path=/; SameSite=Lax';
  check('非数组不动', rewriteSetCookie(raw), raw);
}

// 9. 幂等：改写结果再过一遍不变。
{
  const once = one('a=1; Path=/; SameSite=Lax');
  check('幂等', one(once), once);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);

// 回跳地址改写的单元测试：把登录响应体里的绝对地址改成镜像前缀。
// 跑法：node tools/mirror-redirect-test.mjs  （0=全过，1=有失败）
import { SITES } from '../sites.js';
import { mirrorRedirectFields } from '../index.js';

const qianwen = SITES.qianwen;
let pass = 0;
let fail = 0;

function check(name, actual, expected) {
  if (actual === expected) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name}\n       got: ${actual}\n        exp: ${expected}`); }
}

console.log('mirrorRedirectFields');

// 1. 主域根路径回跳（带查询）→ 镜像根 + 原查询串（保留 bizPassParams 交接参数）
check(
  '主域根+查询 → 镜像根带查询',
  mirrorRedirectFields(qianwen, '{"iframeRedirectUrl":"https://www.qianwen.com/?a=1"}'),
  '{"iframeRedirectUrl":"/?a=1"}',
);

// 1b. 主域根路径无查询 → 镜像根
check(
  '主域裸根 → 镜像根',
  mirrorRedirectFields(qianwen, '{"replaceUrl":"https://www.qianwen.com"}'),
  '{"replaceUrl":"/"}',
);

// 1c. 主域的非根路径仍旧走镜像前缀（只有根路径是「登录成功回首页」）
check(
  '主域非根路径仍走镜像',
  mirrorRedirectFields(qianwen, '{"iframeRedirectUrl":"https://www.qianwen.com/chat/abc"}'),
  '{"iframeRedirectUrl":"/__host/www.qianwen.com/chat/abc"}',
);

// 2. 子域回跳（passport 域）→ 镜像前缀，保留路径与查询
check(
  'redirectUrl 子域带路径',
  mirrorRedirectFields(qianwen, '{"redirectUrl":"https://passport.qianwen.com/havanaone/login/login.htm?x=2"}'),
  '{"redirectUrl":"/__host/passport.qianwen.com/havanaone/login/login.htm?x=2"}',
);

// 3. 子域无路径的裸域 → 补一个斜杠
check(
  '子域裸域补斜杠',
  mirrorRedirectFields(qianwen, '{"replaceUrl":"https://passport.qianwen.com"}'),
  '{"replaceUrl":"/__host/passport.qianwen.com/"}',
);

// 4. 非本站域名保持原样（不能把分享链接、头像 CDN 改坏）
check(
  '外域不动',
  mirrorRedirectFields(qianwen, '{"redirectUrl":"https://example.com/x"}'),
  '{"redirectUrl":"https://example.com/x"}',
);

// 5. 非回跳字段的同站地址保持原样（只改白名单字段）
check(
  '非回跳字段不动',
  mirrorRedirectFields(qianwen, '{"shareUrl":"https://www.qianwen.com/s/1"}'),
  '{"shareUrl":"https://www.qianwen.com/s/1"}',
);

// 6. 无回跳字段的普通 JSON 原样返回
const plain = '{"success":true,"data":{"n":1}}';
check('普通 JSON 不动', mirrorRedirectFields(qianwen, plain), plain);

// 7. 多个字段同时出现都要改
check(
  '多字段同改',
  mirrorRedirectFields(
    qianwen,
    '{"redirectUrl":"https://www.qianwen.com/a","iframeRedirectUrl":"https://www.qianwen.com/b"}',
  ),
  '{"redirectUrl":"/__host/www.qianwen.com/a","iframeRedirectUrl":"/__host/www.qianwen.com/b"}',
);

// 8. 已经是镜像前缀的不重复改写
const already = '{"iframeRedirectUrl":"/__host/www.qianwen.com/"}';
check('已镜像不重复改', mirrorRedirectFields(qianwen, already), already);

// 9. 非 qianwen 站点（无 hostSuffix、无 extraHosts）一律不改
const kimi = SITES.kimi;
const kimiBody = '{"redirectUrl":"https://www.kimi.com/x"}';
check('kimi 不改写', mirrorRedirectFields(kimi, kimiBody), kimiBody);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);

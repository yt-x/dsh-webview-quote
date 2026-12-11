// 离线测试入口：`npm test`。
//
// 只跑不依赖浏览器与真实站点的断言。需要 Chrome 或会真连站点的脚本列在 SKIPPED
// 里，明确标成 skipped 而不是静默不跑——把「没测」说成「通过」比不测更糟。
//
// 单独跑某个浏览器测试：node tools/<name>.mjs（见 tools/README.md）。
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));

const SUITES = [
  ['plugin-manifest-test.mjs', '插件清单：包名 / client 模块 id / patch 插入名 / 导出 / 版本'],
  ['spec-site-table-test.mjs', '规格站点表与 sites.js 一致（加站点不许漏改文档）'],
  ['client-sites-parity-test.mjs', '客户端站点表由 sites.js 生成且无手抄副本'],
  ['proxy-unit-test.mjs', '代理内部：路由白名单、地址改写、表单体还原、注入点'],
  ['shim-build-test.mjs', 'shim 占位符必须被填满，缺一个就报错'],
  ['theme-token-test.mjs', 'CSS 只引用真实存在的 DSH 主题令牌'],
  ['mirror-port-test.mjs', '站点端口：两表一致、可用、不在系统预留段与动态段'],
  ['mode-resolution-test.mjs', '承载模式解析：站点默认值、按站点记忆、无桥降级'],
  ['mirror-redirect-test.mjs', '登录回跳字段改写边界'],
  ['set-cookie-test.mjs', 'Set-Cookie 归一到 SameSite=None; Secure'],
];

const SKIPPED = [
  ['dark-theme-select-test.mjs', '需要 Chrome：工具栏下拉对比度'],
  ['unsafe-env-mark-test.mjs', '需要 Chrome：预置已读标记在页面脚本之前生效'],
  ['login-notify-timing-test.mjs', '需要 Chrome：登录完成通知时机（三层同构）'],
  ['login-reload-loop-test.mjs', '需要 Chrome：登录后重载循环'],
  ['unsafe-env-mark-e2e.mjs', '需要 Chrome + 运行中的镜像 host'],
  ['deepseek-unsafe-env-probe.mjs', '需要 Chrome + 真连 chat.deepseek.com'],
];

let failed = 0;
for (const [file, what] of SUITES) {
  process.stdout.write(`\n== ${file} — ${what}\n`);
  const result = spawnSync(process.execPath, [join(here, file)], { stdio: 'inherit', cwd: join(here, '..') });
  if (result.status !== 0) {
    failed += 1;
    console.log(`   FAIL ${file} (exit ${result.status})`);
  }
}

if (SKIPPED.length > 0) {
  console.log('\n== skipped（需要浏览器或真实站点，不在 npm test 里跑）');
  for (const [file, why] of SKIPPED) console.log(`   skip ${file} — ${why}`);
}

console.log(failed === 0 ? `\n${SUITES.length} 个套件通过，${SKIPPED.length} 个跳过` : `\n${failed} 个套件失败`);
process.exit(failed === 0 ? 0 : 1);

// 插件清单一致性：包名 / client 模块 id / bundle patch 插入名 / 导出 / 版本。
//
// 这些约束不是风格问题，而是装载契约：
// - client 模块的 `id` 必须等于包名（DSH UI 文档：the browser artifact registers a
//   lazy factory whose id equals the package name）。不相等时 client 半区不注册，
//   表现为「页签消失」，而 host 半区的反代照常在跑，很容易误判成反代挂了。
// - bundle patch 里 `name:` 也必须解析得到包名，否则装进 profile 后那一行去不到包。
// - package.json 必须声明 `dsh.bundle`：市集 CI 用这一项判断能不能装。
//
// 跑法：node tools/plugin-manifest-test.mjs （0=全过）
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const pkg = JSON.parse(read('../package.json'));
const client = read('../client.js');
const patch = read('../cordis.patch.yml');
const index = read('../index.js');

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

console.log('[包名]');
check('包名合法（小写、无作用域亦可）', /^[a-z0-9][a-z0-9._-]*$/.test(pkg.name), true);
check('版本是 semver', /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(pkg.version), true);

console.log('\n[client 模块 id]');
const declaredId = /__ModuleLoader__\.load\(\{\s*id:\s*'([^']+)'/.exec(client)?.[1] ?? null;
check('client 注册了模块 id', declaredId !== null, true);
check('client 模块 id 等于包名', declaredId, pkg.name);
const tabId = /const TAB_ID = '([^']+)'/.exec(client)?.[1] ?? null;
check('页签 id 等于包名', tabId, pkg.name);

console.log('\n[bundle patch]');
const patchNames = [...patch.matchAll(/^\s*-?\s*name:\s*'([^']+)'/gm)].map((m) => m[1]);
check('patch 至少插入一行', patchNames.length > 0, true);
check('patch 插入名等于包名', patchNames.every((n) => n === pkg.name), true);
check('package.json 声明 dsh.bundle.patch', pkg.dsh?.bundle?.patch, './cordis.patch.yml');

console.log('\n[导出与客户端声明]');
check('exports 有 ./client', Boolean(pkg.exports?.['./client']), true);
check('dsh.client.platform', pkg.dsh?.client?.platform, 'web');
check('files 覆盖运行时文件', ['index.js', 'client.js', 'sites.js', 'cordis.patch.yml'].every((f) => (pkg.files ?? []).includes(f)), true);

console.log('\n[host 半区自报]');
check('__whoami 用包名自报（不写字面量）', /plugin: PLUGIN_NAME/.test(read('../src/proxy/server.js')), true);
check('host 侧版本来自 package.json', /VERSION = pkg\.version/.test(read('../src/proxy/server.js')), true);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);

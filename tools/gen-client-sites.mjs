// 从 sites.js 生成 client.js 里的站点表。
//
// 为什么要生成：client 半区是单文件产物（`window.__ModuleLoader__.load({factory})`），
// 拿不到 host 半区的 import；过去只能手抄一份，于是 id / 端口 / origin / 标签 / 预置
// 标记全都有两个副本，改一处忘一处就漂移（端口漂移还能被测试抓到，preMark 的 JSON
// 常量则完全靠人眼）。
//
// 现在 sites.js 是唯一事实源，client.js 里只留一段被标记包住的生成物：
//   // >>> generated ...
//   // <<< generated
// 改站点配置后跑 `node tools/gen-client-sites.mjs` 重新生成；
// `tools/client-sites-parity-test.mjs` 会在生成物过期时失败。
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { SITES } from '../sites.js';

const here = dirname(fileURLToPath(import.meta.url));
const CLIENT = join(here, '..', 'client.js');
export const BEGIN = '    // >>> generated from sites.js by tools/gen-client-sites.mjs — 不要手改';
export const END = '    // <<< generated';

const literal = (value) => JSON.stringify(value);
const quote = (value) => `'${String(value).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;

/** 一个站点一行：保持可读，也让既有测试里的正则能继续按行解析。 */
function renderSite(site) {
  const parts = [
    `id: ${quote(site.id)}`,
    `label: ${quote(site.clientLabel ?? site.label)}`,
    `port: ${site.port}`,
    `origin: ${quote(site.origin)}`,
    `defaultMode: ${quote(site.defaultMode ?? 'mirror')}`,
  ];
  if (site.preMark) {
    parts.push(
      `preMark: { key: ${quote(site.preMark.key)}, raw: ${quote(JSON.stringify(site.preMark.value))} }`,
    );
  }
  return `      { ${parts.join(', ')} },`;
}

export function renderClientSites(sites = SITES) {
  const rows = Object.values(sites).map(renderSite).join('\n');
  return `${BEGIN}\n    const SITES = [\n${rows}\n    ];\n${END}`;
}

/** 把生成块替换进 client.js 文本；块不存在时抛错（说明标记被删了）。 */
export function spliceClientSites(source, block = renderClientSites()) {
  const beginAt = source.indexOf(BEGIN);
  const endAt = source.indexOf(END);
  if (beginAt < 0 || endAt < 0 || endAt < beginAt) {
    throw new Error('client.js 里找不到生成块标记（// >>> generated / // <<< generated）');
  }
  return source.slice(0, beginAt) + block + source.slice(endAt + END.length);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const before = readFileSync(CLIENT, 'utf8');
  const after = spliceClientSites(before);
  if (after === before) {
    console.log('站点表已是最新');
  } else {
    writeFileSync(CLIENT, after, 'utf8');
    console.log('已重新生成 client.js 的站点表');
  }
}

/**
 * Webview Quote — Host 半区（装配层）。
 *
 * 在 harness 进程内按站点各起一个本地反向代理，把目标站点镜像到
 * `127.0.0.1:<port>`，供 client 半区的 iframe 嵌入。放在 host 侧而不是外部脚本，
 * 是为了让它的生命周期和插件绑定：DSH 起、代理一起起；插件卸了、代理一起停。
 *
 * 为什么需要反代：目标站回 `Content-Security-Policy: frame-ancestors 'none'`
 * 或 `X-Frame-Options`，直接 iframe 必被拒。
 *
 * 分工：
 *   src/proxy/routes.js   请求目标 → 上游主机 + 路径（含 /__host/ 白名单）
 *   src/proxy/rewrite.js  响应体改写（剥属性、改绝对地址、注入脚本、归一 cookie、回跳字段）
 *   src/proxy/server.js   单个站点的监听与转发
 *   本文件                装配：起停、端口、把公开符号转出去给测试用
 *
 * 站点差异全部收敛在 sites.js。
 */
import { SITES, SITE_LIST } from './sites.js';
import { LISTEN_HOST, VERSION, createSiteServer, listen } from './src/proxy/server.js';
import { HOST_PREFIX, hostAllowed, resolveTarget } from './src/proxy/routes.js';
import { injectScripts, mirrorRedirectFields, rewriteSetCookie } from './src/proxy/rewrite.js';

export function apply(ctx) {
  ctx.effect(() => {
    const servers = [];
    let disposed = false;

    for (const site of SITE_LIST) {
      const port = Number(process.env[`WEBVIEW_QUOTE_PORT_${site.id.toUpperCase()}`] ?? site.port);
      const server = createSiteServer(site, { log: ctx.logger });
      listen(server, port)
        .then((started) => {
          if (disposed) {
            started.close();
            return;
          }
          servers.push(started);
          ctx.logger?.info?.(`webview-quote: ${site.id} mirror on http://${LISTEN_HOST}:${port}`);
        })
        .catch((error) => {
          // 单个站点端口被占不应让其它站点失效（例如探针正在占用）。
          ctx.logger?.warn?.(`webview-quote: ${site.id} failed to listen on ${port}: ${error.message}`);
        });
    }

    return () => {
      disposed = true;
      for (const server of servers) server.close();
    };
  }, 'webview-quote: proxies');
}

export const inject = [];

// 测试与外部探针直接从这里取；实现分别住在 src/proxy 下。
export {
  HOST_PREFIX,
  LISTEN_HOST,
  SITES,
  VERSION,
  hostAllowed,
  injectScripts,
  mirrorRedirectFields,
  resolveTarget,
  rewriteSetCookie,
};

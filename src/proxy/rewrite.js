/**
 * 响应体的改写：剥安全属性、改写绝对地址、注入脚本、归一 cookie、改写回跳字段。
 *
 * 这里只放「纯函数」——输入文本、输出文本，不碰 socket、不碰响应头。代理本体在
 * server.js，路由在 routes.js。
 */
import { renderShim, SELECTION_BRIDGE } from '../../sites.js';
import { HOST_PREFIX, hostAllowed } from './routes.js';

/**
 * 目标站的 SPA 常用 `crossorigin` + `integrity` 加载 CDN 资源，而 CDN 回的是
 * 字面量通配的 `Access-Control-Allow-Origin`。跨 origin 时 CORS 校验失败；一旦
 * 去掉 crossorigin，浏览器又无法校验 integrity 而拦掉脚本。两个属性必须一起剥。
 */
export function stripCorsAttributes(html) {
  return html
    .replace(/\s+crossorigin(?:=(?:"[^"]*"|'[^']*'|[^\s>]+))?/gi, '')
    .replace(/\s+integrity(?:=(?:"[^"]*"|'[^']*'|[^\s>]+))?/gi, '');
}

export function isHtmlBody(raw) {
  const head = raw.slice(0, 400).toLowerCase();
  return head.includes('<!doctype html') || head.includes('<html');
}

/** 在 <head> 之后注入 shim（必须先于页面脚本），在 </body> 前注入选区桥。 */
export function injectScripts(html, site) {
  const shim = site.injectShim ? `<script data-dsh-host-shim>${renderShim(site)}</script>` : '';
  const bridge = `<script data-dsh-bridge>${SELECTION_BRIDGE}</script>`;
  let out = html;
  if (shim) {
    const lower = out.toLowerCase();
    const headAt = lower.indexOf('<head');
    if (headAt >= 0) {
      const afterHead = out.indexOf('>', headAt);
      out = afterHead >= 0 ? out.slice(0, afterHead + 1) + shim + out.slice(afterHead + 1) : shim + out;
    } else {
      out = shim + out;
    }
  }
  const lower2 = out.toLowerCase();
  const at = lower2.lastIndexOf('</body>') >= 0 ? lower2.lastIndexOf('</body>') : lower2.lastIndexOf('</html>');
  if (at < 0) return out + bridge;
  return out.slice(0, at) + bridge + out.slice(at);
}

/**
 * 把 CSS / JS 里写死的 `https://<允许的宿主>/…` 改写成 `/__host/<宿主>/…`。
 *
 * 字体由 CSS 的 @font-face 加载、wasm 由 JS 运行时请求，两者都不经过 fetch/XHR，
 * 页内 shim 覆盖不到；只有改文本才能让这些请求同源，避免被 CDN 的
 * `Access-Control-Allow-Origin: https://*.deepseek.com` 拦掉。
 */
export function rewriteAbsoluteHosts(site, text) {
  const hosts = [];
  if (site.hostSuffix) {
    const suffix = site.hostSuffix;
    // 通配站点在文本里按具体出现的主机替换。
    const pattern = new RegExp(`https?://([A-Za-z0-9.-]+\\${suffix})(?=[/"')\\s]|$)`, 'g');
    return text.replace(pattern, (match, host) => HOST_PREFIX + host);
  }
  for (const host of site.extraHosts ?? []) hosts.push(host);
  if (hosts.length === 0) return text;
  let out = text;
  for (const host of hosts) {
    const pattern = new RegExp(`https?://${host.replace(/\./g, '\\.')}(?=[/"')\\s]|$)`, 'g');
    out = out.replace(pattern, HOST_PREFIX + host);
  }
  return out;
}

/** 登录接口在 JSON 里回传的回跳字段名。只改这几个，避免把分享链接、头像地址改坏。 */
export const REDIRECT_FIELDS = ['redirectUrl', 'iframeRedirectUrl', 'parentRedirectUrl', 'replaceUrl', 'returnUrl'];

/**
 * 登录接口在 JSON 响应里回传回跳地址，指向站点真实域名。
 *
 * Havana 登录（`loginLegacy/sms/login.do`）成功时返回 `iframeRedirectUrl`，
 * 页面据此执行 `location.href = <该地址>`。地址是真实域名，登录 iframe 一旦跳过去
 * 就脱离了镜像：Cookie 落在真实域，主站读不到，表现为「登录成功但没登上」。
 *
 * 回跳落点不能带 `/__host/` 前缀：那个 iframe 里的 SPA 读到带前缀的 pathname，
 * 路由表没有这条路径，会渲染站点自己的「页面丢失了」。但也不能整个换成代理的静态页：
 * 千问靠回跳 URL 上的 `bizPassParams` 完成会话交接。主域根路径本来就映射到镜像根，
 * 所以主域根回跳直接落 `/` + 原查询串。
 */
export function mirrorRedirectFields(site, text) {
  const mainHost = new URL(site.origin).host;
  let out = text;
  for (const field of REDIRECT_FIELDS) {
    const pattern = new RegExp(`("${field}"\\s*:\\s*")(https?:\\/\\/([A-Za-z0-9.-]+))([^"]*)(")`, 'g');
    out = out.replace(pattern, (match, head, origin, host, rest, tail) => {
      if (!hostAllowed(site, host)) return match;
      const isMainRoot = host === mainHost && (rest === '' || rest === '/' || rest.startsWith('/?'));
      if (isMainRoot) return head + (rest === '' ? '/' : rest) + tail;
      return head + HOST_PREFIX + host + (rest || '/') + tail;
    });
  }
  return out;
}

/**
 * 把站点下发的 cookie 归一成「能在跨站 iframe 里存活」的属性组合。
 *
 * 镜像页在 DSH 里嵌在 `dsh-app://app` 的 iframe 中，对 `127.0.0.1:<port>` 而言是
 * 第三方上下文。浏览器对第三方 cookie 只保留 `SameSite=None`（且必须带 `Secure`），
 * `SameSite=Lax`、`Strict` 与缺省值一律不发送——连存储都被拒。实测见
 * tools/lax-cookie-threeparty-probe.mjs：顶层文档发出 `lax,noneSecure,noAttr`，
 * 同一页面嵌进跨站 iframe 后只发出 `noneSecure`。
 *
 * 曾把 `SameSite=None` 降级成 `Lax` 并删掉 `Secure`，那是按「镜像永远是顶层文档」
 * 的旧假设写的，正是登录成功后仍显示未登录的原因。
 *
 * `Secure` 在镜像的 http 源上可用，因为 127.0.0.1 属「潜在可信来源」。
 * Domain 必须去掉：cookie 要落在镜像源上。先删后补让结果与输入属性顺序无关，幂等。
 */
export function rewriteSetCookie(value) {
  if (!Array.isArray(value)) return value;
  return value.map((cookie) => {
    const stripped = String(cookie)
      .replace(/;\s*domain=[^;]*/gi, '')
      .replace(/;\s*samesite=[^;]*/gi, '')
      .replace(/;\s*secure/gi, '')
      .replace(/[\s;]+$/, '');
    return `${stripped}; SameSite=None; Secure`;
  });
}

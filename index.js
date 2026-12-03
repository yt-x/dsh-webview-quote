/**
 * Webview Quote — Host 半区。
 *
 * 在 harness 进程内启动本地反向代理，把目标站点镜像到 127.0.0.1:{port}，
 * 供 client 半区的 iframe 嵌入。放在 host 侧而不是外部脚本，是为了让它的生命
 * 周期和插件绑定：DSH 起、代理一起起；插件卸了、代理一起停。
 *
 * 为什么需要反代：目标站回 `Content-Security-Policy: frame-ancestors 'none'`
 * 或 `X-Frame-Options`，直接 iframe 必被拒。
 *
 * 路由形态：
 *   /__site/<siteId>/...            站点主页面（其下相对路径继续走该站点）
 *   /__host/<host>/...              多子域站点的其他子域（按前缀转发）
 *   /__whoami                       存活与站点清单，client 用它区分自己的代理
 *
 * 站点差异全部收敛在 sites.js。
 */
import http from 'node:http';
import https from 'node:https';
import { SITES, SITE_LIST, renderShim, SELECTION_BRIDGE } from './sites.js';

const LISTEN_HOST = '127.0.0.1';
/** 端口可用 `WEBVIEW_QUOTE_PORT` 覆盖：换机器或撞端口时不必改代码。 */

const HOST_PREFIX = '/__host/';

const DROP_RESPONSE_HEADERS = [
  'content-security-policy',
  'content-security-policy-report-only',
  'x-frame-options',
];

const DROP_REQUEST_HEADERS = new Set([
  'host',
  'connection',
  'content-length',
  'accept-encoding',
  'origin',
  'referer',
]);

/**
 * 目标站的 SPA 常用 `crossorigin` + `integrity` 加载 CDN 资源，而 CDN 回的是
 * 字面量通配的 `Access-Control-Allow-Origin`。跨 origin 时 CORS 校验失败；一旦
 * 去掉 crossorigin，浏览器又无法校验 integrity 而拦掉脚本。两个属性必须一起剥。
 */
function stripCorsAttributes(html) {
  return html
    .replace(/\s+crossorigin(?:=(?:"[^"]*"|'[^']*'|[^\s>]+))?/gi, '')
    .replace(/\s+integrity(?:=(?:"[^"]*"|'[^']*'|[^\s>]+))?/gi, '');
}

function isHtmlBody(raw) {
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
function rewriteAbsoluteHosts(site, text) {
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

/**
 * 登录接口在 JSON 响应里回传回跳地址，指向站点真实域名。
 *
 * Havana 登录（`loginLegacy/sms/login.do`）成功时返回 `iframeRedirectUrl`，
 * 页面据此执行 `location.href = <该地址>`。地址是真实域名，登录 iframe 一旦跳过去
 * 就脱离了镜像：Cookie 落在真实域，主站读不到，表现为「登录成功但没登上」。
 *
 * 只改写这几个回跳字段，且只改写本站点允许的宿主——JSON 里其它地址（分享链接、
 * 头像 CDN 等）保持原样，避免把数据改坏。改写后是同源相对路径，
 * iframe 在原地跳转，仍留在镜像里。
 */
const REDIRECT_FIELDS = ['redirectUrl', 'iframeRedirectUrl', 'parentRedirectUrl', 'replaceUrl', 'returnUrl'];

/**
 * 登录 iframe 的回跳落点。
 *
 * 回跳地址原本被改写成 `/__host/<主域>/`，那个 iframe 里的 SPA 读到带镜像前缀的
 * `location.pathname`，路由表没有这条路径，于是渲染站点自己的「页面丢失了」弹窗。
 *
 * 但也不能把落点整个换成代理自己的静态页：千问靠回跳 URL 上的 `bizPassParams`
 * 完成会话交接，跳过它就等于登录没落定（登录 iframe 走了，父页刷新后仍是未登录）。
 * 镜像根路径 `/` 本来就映射到本站点主域，所以主域根路径的回跳直接落 `/` + 原查询串。
 */
export function mirrorRedirectFields(site, text) {
  const mainHost = new URL(site.origin).host;
  let out = text;
  for (const field of REDIRECT_FIELDS) {
    const pattern = new RegExp(`("${field}"\\s*:\\s*")(https?:\\/\\/([A-Za-z0-9.-]+))([^"]*)(")`, 'g');
    out = out.replace(pattern, (match, head, origin, host, rest, tail) => {
      if (!hostAllowed(site, host)) return match;
      // 主域根路径落回镜像根：保留查询串（`bizPassParams` 是会话交接参数），
      // 但去掉 `/__host/` 前缀，让 SPA 读到 pathname === '/'。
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
 * 的旧假设写的，正是登录成功后仍显示未登录的原因：登录接口回了 cookie，浏览器丢了，
 * 之后的请求都不带会话。
 *
 * `Secure` 在镜像的 http 源上可用，因为 127.0.0.1 属「潜在可信来源」，浏览器按
 * 安全上下文对待（探针同样证实了这一点）。
 *
 * Domain 必须去掉：cookie 要落在镜像源上，站点自己的域在这里不存在。
 * 先删后补让结果与输入属性顺序无关，改写幂等。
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

function hostAllowed(site, host) {
  if (site.extraHosts && site.extraHosts.includes(host)) return true;
  if (!site.hostSuffix) return false;
  const suffix = site.hostSuffix;
  return host === suffix.slice(1) || host.endsWith(suffix);
}

/**
 * 解析请求目标。返回 { site, host, url } 或 { rejected }。
 * 只接受 origin-form，绝对形式一律拒绝，避免变成开放代理。
 *
 * 每个监听端口只服务一个站点，所以裸路径就属于该站点的原始路径——
 * 浏览器地址栏保持 `http://127.0.0.1:<port>/`，站点前端读到的 `location.pathname`
 * 是 `/`，客户端路由按原生语义工作。
 */
function resolveTarget(site, rawUrl) {
  if (rawUrl.startsWith(HOST_PREFIX)) {
    const rest = rawUrl.slice(HOST_PREFIX.length);
    const slash = rest.indexOf('/');
    const host = slash === -1 ? rest : rest.slice(0, slash);
    const pathPart = slash === -1 ? '/' : rest.slice(slash);
    // 只有本端口所属站点声明的域名后缀可以走这条前缀，避免跨站点转发。
    if (!hostAllowed(site, host)) return { rejected: host };
    return { site, host, url: new URL(pathPart, `https://${host}`), origin: `https://${host}` };
  }
  const base = new URL(site.origin);
  return { site, host: base.hostname, url: new URL(rawUrl, base), origin: base.origin };
}

/**
 * passport 一类登录页对回跳地址做域名白名单：非本站域直接返回 500 错误页。
 * 命中配置的参数名时改写为站点本域。
 */
function fixReturnUrl(site, url) {
  if (!site.fixReturnUrl) return url;
  if (!url.searchParams.has(site.fixReturnUrl)) return url;
  const fixed = new URL(url.toString());
  fixed.searchParams.set(site.fixReturnUrl, site.origin + '/');
  return fixed;
}

/**
 * 把登录页的回跳模式改成镜像下能走通的那种。
 *
 * Havana 成功后按 `redirectType` 三选一回跳：`topRedirect` 执行 `top.location.href`，
 * 在 DSH 应用窗口里被主进程的 `will-navigate` 守卫吞掉（非 dsh-app 协议一律
 * preventDefault，只把链接丢给系统浏览器）；`iframeRedirect` 执行 `location.href`，
 * 只导航登录 iframe 自己，不碰顶层窗口。服务端四种取值都接受并原样透传。
 */
function fixLoginRedirectType(site, url) {
  const rule = site.loginRedirectType;
  if (!rule || !url.searchParams.has(rule.param)) return url;
  if (url.searchParams.get(rule.param) === rule.value) return url;
  const fixed = new URL(url.toString());
  fixed.searchParams.set(rule.param, rule.value);
  return fixed;
}

/** 读完整个请求体（表单 POST 需先缓冲才能改写后再转发）。 */
function readRequestBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

/**
 * 还原表单体里被 shim / HOST_PREFIX 改写成镜像前缀的绝对地址。
 * 站点自身绝不会发出 /__host/... 这种地址；上游只认真实的 https://<host>/。
 * Havana 登录（passport.qianwen.com .../loginLegacy/sms/sendSms.do）会把这种前缀写进
 * returnUrl、renderRefer 等域名白名单字段，上游据此判 resultCode:100「参数异常」。
 */
function unmirrorFormBody(text) {
  return text
    .replace(/%2F__host%2F([A-Za-z0-9.-]+)%2F/gi, (_m, host) => `https%3A%2F%2F${host}%2F`)
    .replace(/(?<![A-Za-z0-9%])\/__host\/([A-Za-z0-9.-]+)\//g, 'https://$1/');
}

/** 为一个站点起一个独立监听：端口固定，路径空间就是这个站点自己的。 */
function createSiteServer(site, { log } = {}) {
  return http.createServer(async (req, res) => {
    if (req.url === '/__whoami') {
      const body = Buffer.from(
        JSON.stringify({
          ok: true,
          plugin: 'dsh-webview-quote',
          build: '018-mirror-port-range',
          site: { id: site.id, label: site.label, origin: site.origin },
        }),
        'utf8',
      );
      res.writeHead(200, {
        'content-type': 'application/json',
        'access-control-allow-origin': '*',
        'content-length': String(body.length),
      });
      res.end(body);
      return;
    }

    if (!req.url || req.url[0] !== '/') {
      res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('absolute-form request targets are not accepted');
      return;
    }

    const resolved = resolveTarget(site, req.url);
    if (resolved.rejected) {
      log?.warn?.(`webview-quote: rejected host ${resolved.rejected} on site ${site.id}`);
      res.writeHead(403, { 'content-type': 'text/plain' });
      res.end('host not allowed: ' + resolved.rejected);
      return;
    }

    const target = fixLoginRedirectType(site, fixReturnUrl(site, resolved.url));
    const upstreamOrigin = resolved.origin;
    const upUrl = new URL(upstreamOrigin);
    const client = upUrl.protocol === 'https:' ? https : http;

    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'access-control-allow-origin': '*',
        'access-control-allow-methods': 'GET, POST, PUT, DELETE, OPTIONS',
        'access-control-allow-headers': String(req.headers['access-control-request-headers'] ?? '*'),
        'access-control-max-age': '600',
      });
      res.end();
      return;
    }

    const headers = {};
    for (const [key, value] of Object.entries(req.headers)) {
      if (DROP_REQUEST_HEADERS.has(key.toLowerCase())) continue;
      headers[key] = value;
    }
    headers.host = upUrl.host;
    headers.origin = upstreamOrigin;
    headers.referer = upstreamOrigin + '/';
    headers['accept-encoding'] = 'identity';

    // 表单 POST（Havana 登录 sendSms 等）需先缓冲：shim 会把 /__host/<host>/ 前缀注入到
    // returnUrl、renderRefer 这类域名白名单字段，上游会判「参数异常」。转发前还原成真实域名。
    let bufferedBody = null;
    const contentTypeLower = String(req.headers['content-type'] ?? '').toLowerCase();
    if (req.method === 'POST' && contentTypeLower.includes('application/x-www-form-urlencoded')) {
      try {
        const inbound = await readRequestBody(req);
        let text = inbound.toString('utf8');
        if (text.includes('__host')) text = unmirrorFormBody(text);
        bufferedBody = Buffer.from(text, 'utf8');
        headers['content-length'] = String(bufferedBody.length);
      } catch (error) {
        log?.warn?.(`webview-quote proxy: ${site.id} body read failed: ${error.message}`);
        if (!res.headersSent) res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' });
        res.end('bad request body');
        return;
      }
    }

    const upstream = client.request(
      {
        protocol: upUrl.protocol,
        hostname: upUrl.hostname,
        port: upUrl.port || (upUrl.protocol === 'https:' ? 443 : 80),
        path: target.pathname + target.search,
        method: req.method,
        headers,
      },
      (response) => {
        const outHeaders = {};
        for (const [key, value] of Object.entries(response.headers)) {
          const name = key.toLowerCase();
          if (DROP_RESPONSE_HEADERS.includes(name)) continue;
          if (name === 'content-length' || name === 'content-encoding' || name === 'transfer-encoding') continue;
          // HTML 改写后由下面统一重设类型；nosniff 会让浏览器拒绝把 text/plain 当文档渲染。
          if (site.sniffHtml && (name === 'content-type' || name === 'x-content-type-options')) continue;
          if (name === 'location' && typeof value === 'string') {
            try {
              const loc = new URL(value, upstreamOrigin);
              const sameSite = loc.hostname === upUrl.hostname || hostAllowed(site, loc.hostname);
              if (sameSite) {
                outHeaders[key] =
                  loc.hostname === upUrl.hostname
                    ? loc.pathname + loc.search + loc.hash
                    : HOST_PREFIX + loc.hostname + loc.pathname + loc.search + loc.hash;
                continue;
              }
            } catch {}
            outHeaders[key] = value;
            continue;
          }
          if (name === 'set-cookie') {
            outHeaders[key] = rewriteSetCookie(value);
            continue;
          }
          outHeaders[key] = value;
        }

        const contentType = String(response.headers['content-type'] ?? '').toLowerCase();
        const looksLikeDocument =
          contentType.includes('text/html') || (site.sniffHtml && contentType.includes('text/plain'));
        const isCss = contentType.includes('text/css');
        const isJs = /(javascript|ecmascript)/.test(contentType);
        // 只有登录接口才缓冲并改写 JSON：聊天接口是 SSE 流，缓冲会破坏流式输出；
        // 其它 JSON 也没有回跳地址需要改。
        const isJson = site.mirrorRedirect && contentType.includes('json') && /login/i.test(target.pathname);
        if (!looksLikeDocument && !isCss && !isJs && !isJson) {
          // 流式响应（SSE 等）与二进制原样透传，不缓冲。
          res.writeHead(response.statusCode ?? 502, outHeaders);
          response.pipe(res);
          return;
        }

        const chunks = [];
        response.on('data', (chunk) => chunks.push(chunk));
        response.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf8');

          // 登录接口在 JSON 响应里回传回跳地址（Havana 的 iframeRedirectUrl）。
          // 不改的话登录 iframe 会跳到真实域名、脱离镜像。没命中回跳字段就原样透传。
          if (isJson) {
            const mirrored = mirrorRedirectFields(site, raw);
            const body = Buffer.from(mirrored, 'utf8');
            outHeaders['content-length'] = String(body.length);
            res.writeHead(response.statusCode ?? 502, outHeaders);
            res.end(body);
            return;
          }

          // CSS 与 JS 里写死的 CDN 绝对地址：字体来自 CSS 的 @font-face、wasm 来自
          // JS 的运行时请求，两者都绕不过 fetch/XHR shim，只能在这里把域名改写成
          // 本代理的 /__host/ 前缀，请求才会同源。
          if (isCss || isJs) {
            const rewritten = rewriteAbsoluteHosts(site, raw);
            const body = Buffer.from(rewritten, 'utf8');
            outHeaders['content-length'] = String(body.length);
            res.writeHead(response.statusCode ?? 502, outHeaders);
            res.end(body);
            return;
          }

          if (site.sniffHtml && !isHtmlBody(raw)) {
            const passthrough = Buffer.from(raw, 'utf8');
            outHeaders['content-length'] = String(passthrough.length);
            res.writeHead(response.statusCode ?? 502, outHeaders);
            res.end(passthrough);
            return;
          }
          // 千问这类站点用 text/plain 下发 HTML 以防 XSS；配上 nosniff 后浏览器会
          // 拒绝把它当文档渲染，iframe 里就是一片文字或空白。既然内容已确认是 HTML
          // 文档，就把类型改回 text/html 并去掉 nosniff。
          outHeaders['content-type'] = 'text/html; charset=utf-8';
          delete outHeaders['x-content-type-options'];
          // HTML 里的 CDN 绝对地址也要改写：字体由 <link rel=stylesheet> 引入的那份
          // CSS 触发解析器去取，只要 link 还指向真域名，那份 CSS 就没经过本代理，
          // 里面的 @font-face 仍会被 CORS 拦掉。
          const withHosts = rewriteAbsoluteHosts(site, raw);
          const prepared = site.rewriteHtmlTags ? stripCorsAttributes(withHosts) : withHosts;
          const body = Buffer.from(injectScripts(prepared, site), 'utf8');
          outHeaders['content-length'] = String(body.length);
          res.writeHead(response.statusCode ?? 502, outHeaders);
          res.end(body);
        });
      },
    );

    upstream.on('error', (error) => {
      log?.warn?.(`webview-quote proxy: ${site.id} ${error.message}`);
      if (!res.headersSent) res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('proxy error: ' + error.message);
    });

    if (bufferedBody) {
      upstream.write(bufferedBody);
      upstream.end();
    } else {
      req.pipe(upstream);
    }
  });
}

function listen(server, port) {
  return new Promise((resolve, reject) => {
    const onError = (error) => reject(error);
    server.once('error', onError);
    server.listen(port, LISTEN_HOST, () => {
      server.removeListener('error', onError);
      resolve(server);
    });
  });
}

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
export { SITES };

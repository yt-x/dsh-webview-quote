/**
 * 单个站点的反向代理：监听、转发、按内容类型分发改写、错误处理。
 *
 * 生命周期绑在插件上（见 index.js 的 apply）：DSH 起、代理一起起；插件卸了、一起停。
 * 为什么需要反代：目标站回 `Content-Security-Policy: frame-ancestors 'none'` 或
 * `X-Frame-Options`，直接 iframe 必被拒。
 */
import http from 'node:http';
import https from 'node:https';
import { readFileSync } from 'node:fs';
import { HOST_PREFIX, hostAllowed, resolveTarget } from './routes.js';
import {
  injectScripts,
  isHtmlBody,
  mirrorRedirectFields,
  rewriteAbsoluteHosts,
  rewriteSetCookie,
  stripCorsAttributes,
} from './rewrite.js';

/** 包清单是版本号的唯一来源：装了什么版本，`/__whoami` 就报什么。 */
const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));

export const VERSION = pkg.version;
export const PLUGIN_NAME = pkg.name;

export const LISTEN_HOST = '127.0.0.1';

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
 * passport 一类登录页对回跳地址做域名白名单：非本站域直接返回 500 错误页。
 * 命中配置的参数名时改写为站点本域。
 */
export function fixReturnUrl(site, url) {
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
 * 在 DSH 应用窗口里被主进程的 `will-navigate` 守卫吞掉；`iframeRedirect` 执行
 * `location.href`，只导航登录 iframe 自己。服务端四种取值都接受并原样透传。
 */
export function fixLoginRedirectType(site, url) {
  const rule = site.loginRedirectType;
  if (!rule || !url.searchParams.has(rule.param)) return url;
  if (url.searchParams.get(rule.param) === rule.value) return url;
  const fixed = new URL(url.toString());
  fixed.searchParams.set(rule.param, rule.value);
  return fixed;
}

/** 读完整个请求体（表单 POST 需先缓冲才能改写后再转发）。 */
export function readRequestBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

/**
 * 还原表单体里被 shim 改写成镜像前缀的绝对地址。
 * 站点自身绝不会发出 /__host/... 这种地址；上游只认真实的 https://<host>/。
 * Havana 登录会把这种前缀写进 returnUrl、renderRefer 等域名白名单字段，
 * 上游据此判 resultCode:100「参数异常」。
 */
export function unmirrorFormBody(text) {
  return text
    .replace(/%2F__host%2F([A-Za-z0-9.-]+)%2F/gi, (_m, host) => `https%3A%2F%2F${host}%2F`)
    .replace(/(?<![A-Za-z0-9%])\/__host\/([A-Za-z0-9.-]+)\//g, 'https://$1/');
}

/** 为一个站点起一个独立监听：端口固定，路径空间就是这个站点自己的。 */
export function createSiteServer(site, { log } = {}) {
  return http.createServer(async (req, res) => {
    if (req.url === '/__whoami') {
      const body = Buffer.from(
        JSON.stringify({
          ok: true,
          plugin: PLUGIN_NAME,
          version: VERSION,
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

export function listen(server, port) {
  return new Promise((resolve, reject) => {
    const onError = (error) => reject(error);
    server.once('error', onError);
    server.listen(port, LISTEN_HOST, () => {
      server.removeListener('error', onError);
      resolve(server);
    });
  });
}

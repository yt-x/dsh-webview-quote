// Spike: can a local reverse proxy make chat.deepseek.com usable inside an iframe?
//
// Proves the three things the design depends on:
//   1. stripping the upload's anti-framing headers makes it embeddable;
//   2. subresources, API calls and SSE streams survive the hop;
//   3. we can inject our own bridge script, so a page we do not own can still
//      report a selection back to the DSH client plugin via postMessage.
//
// Deliberately a single upstream for the spike, but every per-site concern is
// already a field of UPSTREAM, so adding sites means adding entries there.

import http from 'node:http';
import https from 'node:https';
import { URL } from 'node:url';

const LISTEN = { host: '127.0.0.1', port: 18080 };

/** Per-site upstream description. Adding a site = adding one entry. */
const UPSTREAM = {
  origin: 'https://chat.deepseek.com',
  // Headers the upstream sets to forbid framing; we drop them.
  dropResponseHeaders: [
    'content-security-policy',
    'content-security-policy-report-only',
    'x-frame-options',
  ],
  // Host-header cookie quirks are left to the browser; we only strip Domain so
  // the cookie sticks to the proxy's host.
  rewriteSetCookie: true,
};

/** The bridge injected into every proxied HTML document. */
const BRIDGE = `<script data-dsh-bridge>
(function () {
  if (window.__DSH_BRIDGE__) return;
  window.__DSH_BRIDGE__ = true;
  var send = function (payload) {
    try { parent.postMessage(Object.assign({ source: 'dsh-webview-bridge' }, payload), '*'); } catch (e) {}
  };
  document.addEventListener('selectionchange', function () { send({ kind: 'selection-changed' }); });
  parent.postMessage({ source: 'dsh-webview-bridge', kind: 'ready', title: document.title }, '*');
  window.addEventListener('message', function (event) {
    var data = event.data;
    if (!data || data.source !== 'dsh-webview-host') return;
    if (data.kind === 'get-selection') {
      var text = String(window.getSelection ? window.getSelection().toString() : '');
      send({ kind: 'selection', requestId: data.requestId, text: text, title: document.title, url: location.href });
    }
  });
})();
</script>`;

const upstream = new URL(UPSTREAM.origin);

/** Hop-by-hop headers plus the ones that would leak the proxy's own identity. */
const DROP_REQUEST_HEADERS = new Set([
  'host',
  'connection',
  'content-length',
  'accept-encoding', // keep bodies readable so HTML can be rewritten
  'origin',
  'referer',
]);

function rewrittenLocation(value) {
  if (typeof value !== 'string') return value;
  if (value.startsWith(UPSTREAM.origin)) return value.slice(UPSTREAM.origin.length) || '/';
  return value;
}

function rewriteSetCookie(value) {
  if (!Array.isArray(value)) return value;
  return value.map((cookie) =>
    cookie
      .replace(/;\s*domain=[^;]*/i, '')
      .replace(/;\s*secure/gi, '')
      .replace(/;\s*samesite=none/gi, '; SameSite=Lax'),
  );
}

function requestHeaders(incoming) {
  const headers = {};
  for (const [key, value] of Object.entries(incoming.headers)) {
    if (DROP_REQUEST_HEADERS.has(key.toLowerCase())) continue;
    headers[key] = value;
  }
  headers.host = upstream.host;
  headers.origin = upstream.origin;
  headers.referer = UPSTREAM.origin + '/';
  headers['accept-encoding'] = 'identity';
  return headers;
}

function responseHeaders(upstreamHeaders) {
  const headers = {};
  for (const [key, value] of Object.entries(upstreamHeaders)) {
    const name = key.toLowerCase();
    if (UPSTREAM.dropResponseHeaders.includes(name)) continue;
    if (name === 'content-length' || name === 'content-encoding' || name === 'transfer-encoding') continue;
    if (name === 'location') {
      headers[key] = rewrittenLocation(value);
      continue;
    }
    if (name === 'set-cookie' && UPSTREAM.rewriteSetCookie) {
      headers[key] = rewriteSetCookie(value);
      continue;
    }
    headers[key] = value;
  }
  return headers;
}

function injectBridge(html) {
  // The app loads its bundles with crossorigin + SRI, while the CDN answers
  // `Access-Control-Allow-Origin: https://*.deepseek.com`. From any other origin
  // that fails the CORS check and the scripts never execute. Dropping the
  // attribute makes them plain classic loads; SRI still validates, because the
  // bytes are unchanged.
  //
  // Careful: without CORS the browser cannot verify an `integrity` attribute at
  // all and blocks the script outright ("integrity cannot be enforced"), so the
  // two attributes have to go together.
  const withoutCors = html
    .replace(/\s+crossorigin(?:=(?:"[^"]*"|'[^']*'|[^\s>]+))?/gi, '')
    .replace(/\s+integrity(?:=(?:"[^"]*"|'[^']*'|[^\s>]+))?/gi, '');
  const tag = BRIDGE;
  const lower = withoutCors.toLowerCase();
  const bodyClose = lower.lastIndexOf('</body>');
  if (bodyClose >= 0) return withoutCors.slice(0, bodyClose) + tag + withoutCors.slice(bodyClose);
  const htmlClose = lower.lastIndexOf('</html>');
  if (htmlClose >= 0) return withoutCors.slice(0, htmlClose) + tag + withoutCors.slice(htmlClose);
  return withoutCors + tag;
}

const server = http.createServer((req, res) => {
  const target = new URL(req.url, UPSTREAM.origin);
  const client = target.protocol === 'https:' ? https : http;

  const upstreamRequest = client.request(
    {
      protocol: target.protocol,
      hostname: target.hostname,
      port: target.port || 443,
      path: target.pathname + target.search,
      method: req.method,
      headers: requestHeaders(req),
    },
    (upstreamResponse) => {
      const headers = responseHeaders(upstreamResponse.headers);
      const contentType = String(upstreamResponse.headers['content-type'] ?? '');
      const isHtml = contentType.includes('text/html');

      if (!isHtml) {
        // Streams (SSE included) go through untouched and unbuffered.
        res.writeHead(upstreamResponse.statusCode ?? 502, headers);
        upstreamResponse.pipe(res);
        return;
      }

      const chunks = [];
      upstreamResponse.on('data', (chunk) => chunks.push(chunk));
      upstreamResponse.on('end', () => {
        const html = injectBridge(Buffer.concat(chunks).toString('utf8'));
        const body = Buffer.from(html, 'utf8');
        headers['content-length'] = String(body.length);
        res.writeHead(upstreamResponse.statusCode ?? 502, headers);
        res.end(body);
      });
    },
  );

  upstreamRequest.on('error', (error) => {
    res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('proxy error: ' + error.message);
  });

  req.pipe(upstreamRequest);
});

server.listen(LISTEN.port, LISTEN.host, () => {
  console.log(`spike proxy on http://${LISTEN.host}:${LISTEN.port} -> ${UPSTREAM.origin}`);
});

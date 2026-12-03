// Drive headless Chrome over CDP (no dependencies: Node 24 has global WebSocket)
// to find out whether the proxied DeepSeek web app actually boots inside an
// iframe-shaped embed: does the SPA render, do its API calls succeed through the
// proxy, and does anything get blocked.
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PORT = 9333;
const TARGET = process.argv[2] ?? 'http://127.0.0.1:18080/';
const WAIT_MS = Number(process.argv[3] ?? 12000);

const profile = mkdtempSync(join(tmpdir(), 'dsh-cdp-'));
const chrome = spawn(
  CHROME,
  [
    '--headless=new',
    `--remote-debugging-port=${PORT}`,
    `--user-data-dir=${profile}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-gpu',
    '--window-size=1280,900',
    'about:blank',
  ],
  { stdio: 'ignore' },
);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function endpoint() {
  for (let attempt = 0; attempt < 60; attempt++) {
    try {
      const response = await fetch(`http://127.0.0.1:${PORT}/json/version`);
      if (response.ok) return (await response.json()).webSocketDebuggerUrl;
    } catch {}
    await sleep(250);
  }
  throw new Error('Chrome never opened its debugging endpoint');
}

const version = await endpoint();
const socket = new WebSocket(version);
await new Promise((resolve, reject) => {
  socket.addEventListener('open', resolve, { once: true });
  socket.addEventListener('error', reject, { once: true });
});

let nextId = 1;
const pending = new Map();
const consoleErrors = [];
const requests = [];
const byRequestId = new Map();

socket.addEventListener('message', (event) => {
  const message = JSON.parse(event.data);
  if (message.id !== undefined) {
    const entry = pending.get(message.id);
    pending.delete(message.id);
    if (entry) entry(message);
    return;
  }
  if (message.method === 'Log.entryAdded') {
    const entry = message.params.entry;
    consoleErrors.push(`[${entry.source}/${entry.level}] ${entry.text} ${entry.url ?? ''}`.trim());
  }
  if (message.method === 'Runtime.consoleAPICalled') {
    const text = message.params.args.map((a) => a.value ?? a.description ?? a.type).join(' ');
    if (message.params.type !== 'log') consoleErrors.push(`console.${message.params.type}: ${text}`);
  }
  if (message.method === 'Runtime.exceptionThrown') {
    const details = message.params.exceptionDetails;
    consoleErrors.push(`exception: ${details.exception?.description ?? details.text}`);
  }
  if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') {
    consoleErrors.push('console.error: ' + message.params.args.map((a) => a.value ?? a.description ?? a.type).join(' '));
  }
  if (message.method === 'Network.requestWillBeSent') {
    byRequestId.set(message.params.requestId, message.params.request.url);
  }
  if (message.method === 'Network.responseReceived') {
    const { response, type, requestId } = message.params;
    if (type === 'XHR' || type === 'Fetch' || response.status >= 400) {
      requests.push({ status: response.status, type, url: response.url });
    }
    byRequestId.set(requestId, response.url);
  }
  if (message.method === 'Network.loadingFailed') {
    const url = byRequestId.get(message.params.requestId) ?? '(unknown)';
    requests.push({ status: 0, type: message.params.type, url, error: message.params.errorText });
  }
});

function send(method, params = {}, sessionId) {
  const id = nextId++;
  const payload = { id, method, params };
  if (sessionId) payload.sessionId = sessionId;
  socket.send(JSON.stringify(payload));
  return new Promise((resolve) => pending.set(id, resolve));
}

// Attach to the page target.
const { result: targets } = await send('Target.getTargets');
const page = targets.targetInfos.find((info) => info.type === 'page');
const { result: attached } = await send('Target.attachToTarget', { targetId: page.targetId, flatten: true });
const session = attached.sessionId;

await send('Runtime.enable', {}, session);
await send('Network.enable', {}, session);
await send('Log.enable', {}, session);
await send('Page.enable', {}, session);
await send('Page.navigate', { url: TARGET }, session);
await sleep(WAIT_MS);

const evaluated = await send(
  'Runtime.evaluate',
  {
    expression: `(() => {
      const text = (document.body?.innerText ?? '').replace(/\\s+/g, ' ').trim();
      return JSON.stringify({
        title: document.title,
        href: location.href,
        hostname: location.hostname,
        bridge: !!window.__DSH_BRIDGE__,
        textLen: text.length,
        textHead: text.slice(0, 400),
        inputs: document.querySelectorAll('input,textarea').length,
        buttons: [...document.querySelectorAll('button')].slice(0, 8).map((b) => (b.innerText || b.getAttribute('aria-label') || '').trim()).filter(Boolean),
      });
    })()`,
    returnByValue: true,
    awaitPromise: false,
  },
  session,
);
const pageState = JSON.parse(evaluated.result.result.value);

const apiCalls = requests.filter((r) => /\/api\//.test(r.url));
const failures = requests.filter((r) => r.status === 0 || r.status >= 400);

console.log('== page state ==');
console.log(JSON.stringify(pageState, null, 2));
console.log('== api calls through proxy (' + apiCalls.length + ') ==');
for (const call of apiCalls.slice(0, 12)) console.log(`  ${call.status}  ${call.url.replace(/^https?:\/\/[^/]+/, '')}`);
console.log('== failures (' + failures.length + ') ==');
for (const failure of failures.slice(0, 12)) console.log(`  ${failure.status}  ${failure.error ?? ""}  ${failure.url.slice(0, 140)}`);
console.log('== console errors (' + consoleErrors.length + ') ==');
for (const error of consoleErrors.slice(0, 20)) console.log('  ' + error.slice(0, 400));

socket.close();
chrome.kill();
await sleep(500);
try {
  rmSync(profile, { recursive: true, force: true });
} catch {}



/**
 * Webview Quote — Client 半区。
 *
 * 做两件事：
 *   1. 往右侧 Sidebar 注册一个 `webview-quote` tab 类型，正文按「模式」承载站点页面：
 *      原生模式用 `window.dshDesktop.browser` 申请 Electron webview 租约直连官网；
 *      镜像模式指向本地反代（`http://127.0.0.1:<端口>/`）。
 *   2. 提供一个「引用选区」动作：读取页面里用户选中的文字，作为带来源标记的
 *      引用块（正文用 code fence 包裹）追加到当前会话输入框草稿的尾部，不自动
 *      发送——用户加工后自行提交。
 *
 * 选区读取：原生模式用 `executeJavaScript` 取 `window.getSelection()`；镜像模式靠
 * 反代注入的桥（postMessage）。两条通道的校验不混用，且都不向被访问页面注入任何
 * Electron/Node 能力。
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-webview-quote',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const { useState, useEffect, useRef, useCallback } = React;

    const TAB_ID = '@local/dsh-webview-quote';
    const TAB_KIND = 'webview-quote';
    const NS = 'webviewQuote';
    const BRIDGE_SOURCE = 'dsh-webview-bridge';
    const HOST_SOURCE = 'dsh-webview-host';
    /**
     * 站点列表与默认站点。与 host 半区 sites.js 的 id/端口/origin 一一对应。
     * 每个站点独占一个本地端口，iframe 的地址就是 `http://127.0.0.1:<端口>/`——
     * 路径保持干净，站点前端的客户端路由看到的是 `/`，不会渲染自己的 404。
     * origin 是站点真实域：引用块里的来源 URL 用它改写回可追溯的真实地址。
     * defaultMode 是首次进入（没有用户选择）时该站点用的承载模式。三站默认都走镜像：
     * 镜像用持久分区，登录态跨重启保留；原生租约分区是内存会话，每次重开都要重登。
     * 千问的回跳曾被主进程 will-navigate 守卫吞掉，现由代理把登录页的 redirectType
     * 改成 iframeRedirect、回跳地址改写回镜像前缀、注入的通知让父页刷新来兜住。
     * 用户手动切过之后以选择为准，按站点分别记住。
     */
    const SITES = [
      { id: 'deepseek', label: 'DeepSeek', port: 18080, origin: 'https://chat.deepseek.com', defaultMode: 'mirror', preMark: 'closeUnsafeEnvWarn' },
      { id: 'qianwen', label: '千问', port: 18081, origin: 'https://www.qianwen.com', defaultMode: 'mirror' },
      { id: 'kimi', label: 'Kimi', port: 18082, origin: 'https://www.kimi.com', defaultMode: 'mirror' },
    ];
    const DEFAULT_SITE = 'deepseek';
    function siteById(id) {
      return SITES.find((site) => site.id === id) ?? SITES[0];
    }
    function siteUrl(id) {
      return 'http://127.0.0.1:' + siteById(id).port + '/';
    }

    const zh = {
      'type.label': '网页引用',
      'guide.title': '网页引用',
      'guide.description': '嵌入网页并引用选中文字',
      'toolbar.quote': '引用选区',
      'toolbar.reload': '刷新',
      'toolbar.empty': '还没有选中文字：在下方页面里拖动选中一段，再点「引用选区」。',
      'toolbar.selected': '已选中 {n} 字',
      'toolbar.appended': '已追加到输入框',
      'toolbar.failed': '追加失败：{message}',
      'toolbar.noService': '输入框服务不可用',
      'toolbar.checking': '正在检查网页服务…',
      'toolbar.proxyDown': '网页服务未就绪：{reason}',
      'toolbar.retry': '重试',
      'toolbar.site': '站点',
      'toolbar.mode': '模式',
      'mode.native': '原生',
      'mode.mirror': '镜像',
      'placeholder.title': '网页服务没有在运行',
      'placeholder.hint': '它由插件在 DSH 启动时一并拉起（127.0.0.1:{port}）。若反复失败，检查端口是否被其它进程占用。',
      'placeholder.nativeTitle': '原生网页视图不可用',
      'placeholder.nativeHint': '当前环境没有暴露 dshDesktop.browser。用「模式」切到镜像即可继续使用。',
    };
    const en = {
      'type.label': 'Web Quote',
      'guide.title': 'Web Quote',
      'guide.description': 'Embed a page and quote its selection',
      'toolbar.quote': 'Quote selection',
      'toolbar.reload': 'Reload',
      'toolbar.empty': 'Nothing selected yet: drag-select text below, then press Quote.',
      'toolbar.selected': '{n} characters selected',
      'toolbar.appended': 'Appended to the input box',
      'toolbar.failed': 'Append failed: {message}',
      'toolbar.noService': 'The input service is unavailable',
      'toolbar.checking': 'Checking the page service…',
      'toolbar.proxyDown': 'Page service not ready: {reason}',
      'toolbar.retry': 'Retry',
      'toolbar.site': 'Site',
      'placeholder.title': 'The page service is not running',
      'placeholder.hint': 'The plugin starts it together with DSH (127.0.0.1:{port}). If this keeps failing, check whether the port is taken by another process.',
      'mode.native': 'Native',
      'mode.mirror': 'Mirror',
      'toolbar.mode': 'Mode',
      'placeholder.nativeTitle': 'Native page view unavailable',
      'placeholder.nativeHint': 'This environment does not expose dshDesktop.browser. Switch Mode to Mirror to keep using the pane.',
    };

    const CSS = `
.wvq-root { display: flex; flex-direction: column; height: 100%; min-height: 0; }
.wvq-bar { display: flex; align-items: center; gap: 8px; padding: 6px 10px; border-bottom: 1px solid var(--dsw-alias-border-subtle, rgba(128,128,128,.24)); flex: none; }
.wvq-hint { flex: 1; min-width: 0; font-size: 12px; opacity: .72; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.wvq-host { flex: none; max-width: 150px; font-size: 11px; opacity: .55; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.wvq-btn { font-size: 12px; padding: 3px 10px; border-radius: 6px; border: 1px solid var(--dsw-alias-border-subtle, rgba(128,128,128,.32)); background: transparent; color: inherit; cursor: pointer; }
.wvq-btn:hover { background: var(--dsw-alias-bg-hover, rgba(128,128,128,.12)); }
/* 原生 select 的弹出层由浏览器自己画：它用 option 自己的背景，但文字色默认继承。
   深色主题下 inherit 拿到浅色文字、底色却是浅的，选项就看不见了（只剩高亮行可读）。
   所以底色和文字色都显式给出来，两边跟着主题变量走；色值不许省略。 */
.wvq-select { font-size: 12px; padding: 2px 4px; border-radius: 6px; border: 1px solid var(--dsw-alias-border-subtle, rgba(128,128,128,.32)); background: var(--dsw-alias-bg-layer-2, #fff); color: var(--dsw-alias-label-primary, #16181d); color-scheme: light; }
.wvq-select option { background-color: var(--dsw-alias-bg-layer-2, #fff); color: var(--dsw-alias-label-primary, #16181d); }
/* 弹出层自己的边框与滚动条由 color-scheme 决定；不跟着主题走会在深色列表外圈留一道浅色描边。 */
body[data-ds-dark-theme] .wvq-select, html[data-ds-dark-theme] .wvq-select { color-scheme: dark; }
.wvq-frame { flex: 1; min-height: 0; width: 100%; border: 0; display: block; background: #fff; }
.wvq-guest-host { flex: auto; min-width: 0; min-height: 0; width: 100%; display: flex; background: #fff; }
/* webview 是独立进程的 guest，尺寸约束照抄内置浏览器的规则：flex:auto + min-width:0，
   少了 min-width 在长内容下会被撑破；-webkit-app-region:no-drag 避免落到窗口拖拽区。 */
.wvq-guest { -webkit-app-region: no-drag; flex: auto; width: 100%; min-width: 0; height: 100%; min-height: 0; border: 0; display: flex; }
.wvq-placeholder { flex: 1; min-height: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 8px; padding: 24px; text-align: center; font-size: 13px; }
.wvq-placeholder-detail { font-size: 12px; opacity: .66; max-width: 34em; line-height: 1.5; }
`;

    /** 插件内共享的可变句柄：apply 早于组件渲染执行，用它把服务交给组件。 */
    const runtime = {
      ctx: null,
      t: (key) => key,
    };

    /**
     * 一次引用的可读包装：来源标记一行，正文用 code fence 包裹。
     * fence 长度自适应：选区里本身含 ``` 时加长一档，避免正文破坏围栏。
     */
    function fenceFor(text) {
      let longest = 0;
      const runs = String(text).match(/`{3,}/g);
      if (runs) for (const run of runs) longest = Math.max(longest, run.length);
      return '`'.repeat(Math.max(3, longest + 1));
    }

    function quoteBlock(text, url, title) {
      const origin = [title, url].filter(Boolean).join(' · ');
      const fence = fenceFor(text);
      const header = `> [引用 · 网页版${origin ? ' · ' + origin : ''}]`;
      return `${header}\n\n${fence}\n${text}\n${fence}\n`;
    }

    /**
     * 镜像 URL → 真实站点 URL：桥回传的 location.href 是 `http://127.0.0.1:<端口>/...`，
     * 只在本机有效、不可追溯。引用块里的来源要换成站点真实域，才有出处意义。
     * 非当前站点镜像的 URL 原样返回（剪贴板引用等场景）。
     */
    function originUrl(url, siteId) {
      const raw = String(url ?? '');
      if (!raw) return '';
      const site = siteById(siteId);
      try {
        const parsed = new URL(raw);
        if (parsed.host === '127.0.0.1:' + site.port) {
          return site.origin + parsed.pathname + parsed.search + parsed.hash;
        }
      } catch {
        // 非法 URL 原样返回，不阻断引用。
      }
      return raw;
    }

    /**
     * 原生模式所需的桌面桥。只有 DSH 桌面版的主帧预加载脚本会暴露它；
     * Web 版或旧版本没有，此时自动退回镜像模式。
     */
    function browserBridge() {
      const bridge = typeof window === 'undefined' ? undefined : window.dshDesktop?.browser;
      if (!bridge) return undefined;
      if (typeof bridge.acquire !== 'function' || typeof bridge.release !== 'function') return undefined;
      return bridge;
    }

    function nativeAvailable() {
      return browserBridge() !== undefined;
    }

    /**
     * 站点「预置已读」标记的落库文本，与 sites.js 里 `preMark.value` 的序列化结果一致。
     * 镜像模式由 shim 在页面脚本之前写；原生模式没有注入通道，只能 dom-ready 后补写。
     */
    const PREMARK_RAW = '{"value":true,"__version":"0"}';

    /** 分区按 workspace 名复用：三个站点共用一份浏览器会话，等同同一浏览器里开三个标签。 */
    const WORKSPACE_KEY = 'dsh-webview-quote';
    /** 模式按站点分别记：千问要原生才登得上，另外两站镜像能跨重启免登录，默认不同。 */
    function modeKey(siteId) {
      return WORKSPACE_KEY + ':mode:' + siteId;
    }

    function readMode(siteId) {
      const fallback = siteById(siteId).defaultMode ?? 'native';
      let stored;
      let legacy;
      try {
        stored = window.localStorage.getItem(modeKey(siteId));
        // 曾经的全局键：只在某站点还没有自己的选择时当作选择沿用，不覆盖新键。
        if (stored !== 'native' && stored !== 'mirror') {
          legacy = window.localStorage.getItem(WORKSPACE_KEY + ':mode');
        }
      } catch {
        // localStorage 不可用时按站点默认走。
      }
      const chosen =
        stored === 'native' || stored === 'mirror'
          ? stored
          : legacy === 'native' || legacy === 'mirror'
            ? legacy
            : fallback;
      // 存的是原生但环境不支持时直接降级，避免每次进来都报错。
      if (chosen === 'native' && !nativeAvailable()) return 'mirror';
      return chosen;
    }

    function writeMode(siteId, mode) {
      try {
        window.localStorage.setItem(modeKey(siteId), mode);
      } catch {
        // 存不下就只在本次会话生效。
      }
    }

    /** 只取 URL 的 host：工具栏空间有限，host 足够判断页面落在哪个域。 */
    function hostOf(url) {
      try {
        return new URL(String(url)).host;
      } catch {
        return String(url ?? '');
      }
    }

    /** 探测某个站点的镜像是否在线：它由 host 半区随插件一起启动。 */
    async function probeProxy(siteId) {      const site = siteById(siteId);
      try {
        const response = await fetch('http://127.0.0.1:' + site.port + '/__whoami', { cache: 'no-store' });
        if (!response.ok) return { ok: false, reason: 'HTTP ' + response.status };
        const payload = await response.json().catch(() => null);
        // 端口被别的进程占用时也要说清楚，而不是把陌生页塞进 iframe。
        if (!payload || payload.plugin !== 'dsh-webview-quote') {
          return { ok: false, reason: 'port ' + site.port + ' is held by another process' };
        }
        if (payload.site && payload.site.id !== site.id) {
          return { ok: false, reason: 'port ' + site.port + ' serves ' + payload.site.id };
        }
        return { ok: true };
      } catch (error) {
        return { ok: false, reason: error?.message ?? String(error) };
      }
    }

    /**
     * `conversation` 是 scope-addressed 服务：必须先 `sessions.scope(id)`，
     * 再从那个 scope 取服务实例（根上下文直接取会拿不到 session 寻址）。
     */
    function conversationFor(sessionId) {
      const ctx = runtime.ctx;
      if (!ctx || sessionId === undefined) return undefined;
      const scope = ctx.sessions?.scope?.(sessionId);
      return scope?.get?.('conversation');
    }

    /**
     * 当前会话输入框的 shell（SessionInputShell）。追加草稿走它：
     * `draftSnapshot` 读语义文档（text + references + command），`actions.setDraft`
     * 写回，`actions.persistDraft` 持久化。接口缺失或 session 无 binding 时返回
     * undefined，由调用方按「服务不可用」报告。
     */
    function inputShellFor(sessionId) {
      const conversation = conversationFor(sessionId);
      const hub = conversation?.input;
      if (!hub || typeof hub.shell !== 'function') return undefined;
      try {
        return hub.shell(sessionId);
      } catch {
        return undefined;
      }
    }

    function WebQuoteBody(props) {
      const sessionId = props?.sessionId;
      const iframeRef = useRef(null);
      const guestHostRef = useRef(null);
      const guestRef = useRef(null);
      const leaseRef = useRef(null);
      const lastSelection = useRef({ text: '', url: '', title: '' });
      const askTimer = useRef(null);
      const [status, setStatus] = useState('idle');
      const [message, setMessage] = useState('');
      const [selectedLength, setSelectedLength] = useState(0);
      const [proxy, setProxy] = useState({ checked: false, ok: false, reason: '' });
      const [siteId, setSiteId] = useState(DEFAULT_SITE);
      const [mode, setMode] = useState(() => readMode(DEFAULT_SITE));
      // iframe 用 key 强制重建：直接把 src 设成同一个值不会触发重载。
      const [frameKey, setFrameKey] = useState(0);
      const [guestKey, setGuestKey] = useState(0);
      // guest 实际停在哪个地址：原生模式是否真的加载了官网，靠它一眼确认。
      const [guestUrl, setGuestUrl] = useState('');
      const native = mode === 'native' && nativeAvailable();

      const checkProxy = useCallback(async () => {
        const result = await probeProxy(siteId);
        setProxy({ checked: true, ok: result.ok, reason: result.reason ?? '' });
        return result.ok;
      }, [siteId]);

      useEffect(() => {
        let cancelled = false;
        setProxy({ checked: false, ok: false, reason: '' });
        (async () => {
          const result = await probeProxy(siteId);
          if (!cancelled) setProxy({ checked: true, ok: result.ok, reason: result.reason ?? '' });
        })();
        return () => {
          cancelled = true;
        };
      }, [siteId]);

      const askSelection = useCallback(() => {
        const frame = iframeRef.current;
        if (!frame || !frame.contentWindow) return;
        frame.contentWindow.postMessage({ source: HOST_SOURCE, kind: 'get-selection', requestId: String(Date.now()) }, '*');
      }, []);

      useEffect(() => {
        // 每个站点一个端口，因此校验的是当前站点那个 origin。
        const frameOrigin = new URL(siteUrl(siteId)).origin;
        function onMessage(event) {
          const data = event.data;
          if (!data || data.source !== BRIDGE_SOURCE) return;
          // 只认我们自己那个 iframe、且来自镜像 origin 的消息：
          // 否则应用内任何窗口都能伪造一条"选区"把文本注入主对话（提示注入面）。
          if (event.origin !== frameOrigin) return;
          if (iframeRef.current !== null && event.source !== iframeRef.current.contentWindow) return;
          if (data.kind === 'selection') {
            lastSelection.current = {
              text: String(data.text ?? ''),
              url: String(data.url ?? ''),
              title: String(data.title ?? ''),
            };
            setSelectedLength(lastSelection.current.text.trim().length);
            // 新的选区意味着上一轮"已追加到输入框"的提示该让位了。
            setStatus((current) => (current === 'appended' ? 'idle' : current));
            return;
          }
          if (data.kind === 'selection-changed' || data.kind === 'ready') {
            // 桥只在被问时才回文本，所以每次选区变化后追问一次，让提示实时更新。
            if (askTimer.current !== null) clearTimeout(askTimer.current);
            askTimer.current = setTimeout(() => {
              askTimer.current = null;
              askSelection();
            }, 150);
          }
          if (typeof data.url === 'string' && data.url) setGuestUrl(data.url);
        }
        window.addEventListener('message', onMessage);
        return () => {
          window.removeEventListener('message', onMessage);
          if (askTimer.current !== null) clearTimeout(askTimer.current);
        };
      }, [askSelection, siteId]);

      /**
       * 原生模式：向主进程申请真实 webview 的租约，加载官网本体。
       * 顺序不能变——先 acquire 拿 lease/partition，再用 `about:blank#<lease>` 建元素，
       * 主进程的 will-attach-webview 只放行这一种 src；等 dom-ready 再 loadURL 到官网。
       */
      useEffect(() => {
        if (!native) return undefined;
        const bridge = browserBridge();
        const host = guestHostRef.current;
        if (!bridge || !host) return undefined;
        let disposed = false;
        let lease;
        let element;
        let unsubscribeOpen;

        (async () => {
          try {
            const reservation = await bridge.acquire(WORKSPACE_KEY);
            if (disposed) {
              // acquire 后才被卸载：租约已经发下来，必须还回去，否则主进程侧泄漏。
              void bridge.release(reservation.lease).catch(() => {});
              return;
            }
            lease = reservation.lease;
            leaseRef.current = lease;
            element = document.createElement('webview');
            element.className = 'wvq-guest';
            // DSH 的原生键盘桥按这个 dataset 认「这是侧栏浏览器的 guest」并核对 name，
            // 少了它 guest 里的快捷键不会被路由回应用。
            element.dataset.sidebarBrowserFrame = 'webview';
            element.setAttribute('name', lease);
            element.setAttribute('partition', reservation.partition);
            element.setAttribute('allowpopups', '');
            element.setAttribute('src', 'about:blank#' + lease);
            guestRef.current = element;
            host.appendChild(element);
            // 弹窗（SSO 等）由主进程拒绝新建窗口，改发 open-requested；就地加载同样的效果。
            unsubscribeOpen = bridge.onOpenRequested?.(lease, (url) => {
              if (!disposed) element.loadURL(url).catch(() => {});
            });
            // 主进程侧加载失败（证书、DNS、被策略拦）只在 guest 事件里可见，不会让 loadURL 抛错。
            element.addEventListener('did-fail-load', (event) => {
              if (disposed || !event?.isMainFrame || event.errorCode === -3) return;
              setStatus('error');
              setMessage('page load failed: ' + (event.errorDescription || 'error ' + event.errorCode));
            });
            // 记录 guest 落到的地址：面板上直接显示 host，用来确认是官网还是别的落点。
            const noteUrl = (event) => {
              const url = typeof event?.url === 'string' ? event.url : element.getURL?.();
              if (disposed || typeof url !== 'string' || !url) return;
              if (event?.isMainFrame === false) return;
              setGuestUrl(url);
            };
            element.addEventListener('did-navigate', noteUrl);
            element.addEventListener('did-navigate-in-page', noteUrl);
            const siteOrigin = siteById(siteId).origin;
            /**
             * 原生模式没有注入通道，只能等页面起来后再补写「已读」标记。
             * 站点前端在执行脚本时就已读过这个键，dom-ready 再写已经晚了一步——
             * 所以写完必须重载一次让它重读；重载后读到已读就不再显示。
             * 每个挂载只动一次，避免和用户自己点 × 的行为打转。
             */
            let preMarked = false;
            const markUnsafeEnvRead = () => {
              const key = siteById(siteId).preMark;
              if (disposed || preMarked || !key) return;
              if (typeof element.executeJavaScript !== 'function') return;
              const current = typeof element.getURL === 'function' ? String(element.getURL() || '') : '';
              // about:blank 那次 dom-ready 的存储不属于站点，跳过。
              if (!current.startsWith(siteOrigin)) return;
              preMarked = true;
              element
                .executeJavaScript(
                  `(() => {
                    const key = ${JSON.stringify(key)};
                    const raw = ${JSON.stringify(PREMARK_RAW)};
                    let current = null;
                    try { current = localStorage.getItem(key); } catch (e) { return 'blocked'; }
                    try { if (JSON.parse(current).value === true) return 'already'; } catch (e) {}
                    try { localStorage.setItem(key, raw); } catch (e) { return 'blocked'; }
                    return 'written';
                  })()`,
                  true,
                )
                .then((outcome) => {
                  if (disposed || outcome !== 'written') return;
                  element.reload();
                })
                .catch(() => {});
            };
            if (typeof element.addEventListener === 'function') {
              element.addEventListener('dom-ready', markUnsafeEnvRead);
            }
            await new Promise((resolve) => {
              if (typeof element.addEventListener !== 'function') {
                resolve();
                return;
              }
              element.addEventListener('dom-ready', resolve, { once: true });
              // 挂载被主进程拒绝时 dom-ready 永不到来；到点直接尝试导航，让失败可见而不是静默空窗。
              setTimeout(resolve, 8000);
            });
            if (disposed) return;
            await element.loadURL(siteById(siteId).origin + '/');
          } catch (error) {
            if (!disposed) {
              setStatus('error');
              setMessage(error?.message ?? String(error));
            }
          }
        })();

        return () => {
          disposed = true;
          const owned = leaseRef.current;
          leaseRef.current = null;
          guestRef.current = null;
          try {
            if (typeof unsubscribeOpen === 'function') unsubscribeOpen();
          } catch {}
          try {
            element?.remove();
          } catch {}
          if (owned) void bridge.release(owned).catch(() => {});
        };
      }, [native, siteId, guestKey]);

      /** 原生模式下读选区：guest 注入脚本取 window.getSelection()。 */
      const readNativeSelection = useCallback(async () => {
        const element = guestRef.current;
        if (!element || typeof element.executeJavaScript !== 'function') return undefined;
        try {
          const payload = await element.executeJavaScript(
            `(() => {
              const sel = String(window.getSelection ? window.getSelection() : '');
              return { text: sel, url: location.href, title: document.title };
            })()`,
            true,
          );
          if (!payload || typeof payload !== 'object') return undefined;
          return {
            text: String(payload.text ?? ''),
            url: String(payload.url ?? ''),
            title: String(payload.title ?? ''),
          };
        } catch {
          return undefined;
        }
      }, []);

      const appendQuote = useCallback(
        async (text, url, title) => {
          const trimmed = String(text ?? '').trim();
          if (!trimmed) {
            setStatus('idle');
            return;
          }
          const conversation = conversationFor(sessionId);
          const shell = inputShellFor(sessionId);
          if (!conversation || !shell) {
            setStatus('error');
            // 诊断信息：区分"拿不到 sessionId"与"拿到 session 但取不到输入 shell"。
            setMessage(
              runtime.t('toolbar.noService') +
                ` [sessionId=${sessionId === undefined ? 'undefined' : String(sessionId)}, conversation=${conversation ? 'no-input' : 'missing'}]`,
            );
            return;
          }
          try {
            // 语义文档快照：text 是含 chip 文字的投影，references/command 是 chip 坐标。
            // 追加只增长尾部，前缀不变，chip 坐标仍然有效，可原样写回。
            // 快照拿不到时抛错走失败分支：静默用空快照会清掉既有草稿，方向反了。
            const snapshot = shell.draftSnapshot;
            if (snapshot === null || typeof snapshot !== 'object') {
              throw new Error('input shell exposes no draftSnapshot');
            }
            const block = quoteBlock(trimmed, originUrl(url, siteId), title);
            const nextText = snapshot.text ? snapshot.text + '\n\n' + block : block;
            shell.actions.setDraft({
              text: nextText,
              references: snapshot.references ?? [],
              ...(snapshot.command ? { command: snapshot.command } : {}),
            });
            // setDraft 的落盘依赖 writer 绑定（会话视图挂载时每次 draft-changed 自动持久化）；
            // 显式 persistDraft 兜底未绑定场景，幂等。
            shell.actions.persistDraft?.();
            // 光标送回输入框末尾（setDraft 的语义就是 caret 落尾），可直接加工。
            shell.focus?.();
            setStatus('appended');
            setMessage('');
          } catch (error) {
            setStatus('error');
            setMessage(error?.message ?? String(error));
          }
        },
        [sessionId, siteId],
      );

      const onQuoteClick = useCallback(async () => {
        if (native) {
          const read = await readNativeSelection();
          if (!read) {
            setStatus('error');
            setMessage('cannot read the page selection');
            return;
          }
          if (read.url) setGuestUrl(read.url);
          setSelectedLength(read.text.trim().length);
          // 原生模式拿到的是官网页面的真实地址，不需要再反向映射。
          await appendQuote(read.text, read.url, read.title);
          return;
        }
        askSelection();
        // 桥是异步的：等一拍再读它回填的选区。
        await new Promise((resolve) => setTimeout(resolve, 120));
        const { text, url, title } = lastSelection.current;
        await appendQuote(text, url, title);
      }, [native, readNativeSelection, askSelection, appendQuote]);

      const reloadFrame = useCallback(async () => {
        if (native) {
          setGuestKey((key) => key + 1);
          return;
        }
        const alive = await checkProxy();
        if (alive) setFrameKey((key) => key + 1);
      }, [native, checkProxy]);

      const switchMode = useCallback(
        (next) => {
          writeMode(siteId, next);
          setMode(next);
          lastSelection.current = { text: '', url: '', title: '' };
          setSelectedLength(0);
          setGuestUrl('');
          setStatus('idle');
          setMessage('');
        },
        [siteId],
      );

      const t = runtime.t;
      const hint =
        status === 'appended'
          ? t('toolbar.appended')
          : status === 'error'
            ? t('toolbar.failed').replace('{message}', message || 'unknown')
            : native
              ? selectedLength > 0
                ? t('toolbar.selected').replace('{n}', String(selectedLength))
                : t('toolbar.empty')
              : !proxy.checked
                ? t('toolbar.checking')
                : !proxy.ok
                  ? t('toolbar.proxyDown').replace('{reason}', proxy.reason || 'unknown')
                  : selectedLength > 0
                    ? t('toolbar.selected').replace('{n}', String(selectedLength))
                    : t('toolbar.empty');

      /** 正文区：原生 guest / 镜像 iframe / 不可用占位，三选一。 */
      let body;
      if (mode === 'native' && !nativeAvailable()) {
        body = h(
          'div',
          { className: 'wvq-placeholder' },
          h('div', null, t('placeholder.nativeTitle')),
          h('div', { className: 'wvq-placeholder-detail' }, t('placeholder.nativeHint')),
          h('button', { type: 'button', className: 'wvq-btn', onClick: () => switchMode('mirror') }, t('mode.mirror')),
        );
      } else if (native) {
        body = h('div', { className: 'wvq-guest-host', ref: guestHostRef, key: 'guest-' + guestKey + '-' + siteId });
      } else if (proxy.ok) {
        body = h('iframe', {
          key: frameKey,
          ref: iframeRef,
          className: 'wvq-frame',
          src: siteUrl(siteId),
          title: t('type.label'),
          // 反代已经剥掉反嵌入头，这里不需要放宽任何权限；页面只用于阅读与选中。
          sandbox: 'allow-scripts allow-same-origin allow-forms allow-popups',
        });
      } else {
        body = h(
          'div',
          { className: 'wvq-placeholder' },
          h('div', null, t('placeholder.title')),
          h('div', { className: 'wvq-placeholder-detail' }, hint),
          h('div', { className: 'wvq-placeholder-detail' }, t('placeholder.hint').replace('{port}', String(siteById(siteId).port))),
          h('button', { type: 'button', className: 'wvq-btn', onClick: reloadFrame }, t('toolbar.retry')),
        );
      }

      return h(
        'div',
        { className: 'wvq-root' },
        h(
          'div',
          { className: 'wvq-bar' },
          h(
            'select',
            {
              className: 'wvq-select',
              value: siteId,
              title: t('toolbar.site'),
              onChange: (event) => {
                const next = event.target.value;
                setSiteId(next);
                // 每个站点各自的承载模式要跟着站点一起换。
                setMode(readMode(next));
                // 换站点等于换页面内容：清掉旧选区的引用，避免把 A 站的文字当成 B 站的。
                lastSelection.current = { text: '', url: '', title: '' };
                setSelectedLength(0);
                setGuestUrl('');
                setStatus('idle');
                setFrameKey((key) => key + 1);
                setGuestKey((key) => key + 1);
              },
            },
            SITES.map((site) => h('option', { key: site.id, value: site.id }, site.label)),
          ),
          h(
            'select',
            {
              className: 'wvq-select',
              value: mode,
              title: t('toolbar.mode'),
              onChange: (event) => switchMode(event.target.value),
            },
            h('option', { value: 'native' }, t('mode.native')),
            h('option', { value: 'mirror' }, t('mode.mirror')),
          ),
          h('span', { className: 'wvq-hint', title: hint }, hint),
          // 地址只显示 host：既能确认加载的是官网，又不把长 URL 挤进工具栏。
          // 两种模式都显示——镜像下它是 `127.0.0.1:<端口>`，若登录回跳脱离了镜像，
          // 这里会变成站点真实域，是这个缺陷唯一的界面可见信号。
          guestUrl ? h('span', { className: 'wvq-host', title: guestUrl }, hostOf(guestUrl)) : null,
          h('button', { type: 'button', className: 'wvq-btn', onClick: onQuoteClick }, t('toolbar.quote')),
          h('button', { type: 'button', className: 'wvq-btn', onClick: reloadFrame }, t('toolbar.reload')),
        ),
        body,
      );
    }

    return {
      inject: ['slots', 'locale', 'sidebarRightTabs', 'sidebarRight', 'sessions'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'webview-quote: dictionaries');
        runtime.t = ctx.locale.bind(NS);
        // 正文里要按 session scope 取 conversation，因此把 ctx 交给组件。
        runtime.ctx = ctx;

        ctx.effect(() => {
          const style = document.createElement('style');
          style.dataset.pluginCss = 'dsh-webview-quote';
          style.textContent = CSS;
          document.head.appendChild(style);
          return () => style.remove();
        }, 'webview-quote: styles');

        ctx.effect(
          () =>
            ctx.sidebarRightTabs.register({
              id: TAB_ID,
              kind: TAB_KIND,
              multiple: false,
              priority: 'extension',
              keepMounted: true,
              title: () => runtime.t('type.label'),
              guide: [
                {
                  id: 'new',
                  order: 40,
                  title: () => runtime.t('guide.title'),
                  description: () => runtime.t('guide.description'),
                },
              ],
            }),
          'webview-quote: tab type',
        );

        ctx.effect(
          () =>
            ctx.slots.inject('sidebar.right.pane.tab', () =>
              ctx.slots.register({ name: 'sidebar.right.pane.tab', key: TAB_ID, locale: NS }, WebQuoteBody),
            ),
          'webview-quote: tab body',
        );
      },
    };
  },
});

/**
 * 站点配置与逐站点改写策略。
 *
 * 每个站点只需声明自己的差异；代理主体（监听、转发、HTML 改写入口、错误处理）
 * 是共享的。新增站点 = 加一条配置，不碰代理代码。
 *
 * 已落地的两站在改写需求上差别很大，所以策略是"每站点一组开关 + 一个 shim"：
 * - DeepSeek：API 走相对路径、天然同源；但字体与 wasm 的地址写死在 JS 里，指向
 *   静态 CDN `fe-static.deepseek.com`，该 CDN 回的 ACAO 是字面量通配，跨域必被拒。
 *   因此同样需要 shim，把 CDN 收进代理。
 * - 千问：API 拆到多子域且用绝对地址、登录弹窗是 iframe、passport 校验 returnUrl，
 *   需要子域通配、地址改写 shim、returnUrl 修正。
 */

/** 注入到被代理页面的宿主 shim。 */
export const HOST_REWRITE_SHIM = `(function () {
  var PREFIX = '/__host/';
  var SUFFIX = null;
  var HOSTS = null;
  var DEFAULT_HOST = null;
  var PREMARK = null;
  // 预置「已读」标记：站点前端会在脚本执行时读一次这个键，读到已读就不再显示
  // 「使用环境异常」提示。shim 在 <head> 里、先于页面脚本，所以这里写就来得及。
  // 只补不覆盖：已经是已读就不动，避免动别人的存储。
  (function () {
    if (!PREMARK) return;
    try {
      var current = localStorage.getItem(PREMARK.key);
      if (current === PREMARK.raw) return;
      try {
        if (JSON.parse(current).value === true) return;
      } catch (e) {}
      localStorage.setItem(PREMARK.key, PREMARK.raw);
    } catch (e) {}
  })();
  function isTarget(host) {
    if (HOSTS && HOSTS.indexOf(host) !== -1) return true;
    if (SUFFIX) return host === SUFFIX.slice(1) || host.slice(-SUFFIX.length) === SUFFIX;
    return host === DEFAULT_HOST;
  }
  // 本页原本属于哪个上游主机：/__host/<host>/... 子页面取前缀里的 host，
  // 主站页面（无前缀）视为站点默认主机。子页面里的相对路径请求必须回到自己的
  // 主机，否则代理会把它当成主站路径，导致 404。
  var ORIGIN_HOST = (function () {
    var match = location.pathname.match(/^\\/__host\\/([^/]+)\\//);
    return match ? match[1] : DEFAULT_HOST;
  })();
  // 在途请求计数：登录回跳页要用它判断「会话交接做完没有」。
  // 交接是在页面加载后由脚本发起的，光等 load 事件不够——那时请求可能刚发出。
  var inflight = 0;
  var inflightWaiters = [];
  function inflightAdd(delta) {
    inflight += delta;
    if (inflight < 0) inflight = 0;
    if (inflight === 0) {
      var waiting = inflightWaiters;
      inflightWaiters = [];
      for (var i = 0; i < waiting.length; i++) {
        try { waiting[i](); } catch (e) {}
      }
    }
    if (inflight === 0) {
      try { window.dispatchEvent(new Event('dsh-idle')); } catch (e) {}
    }
  }
  function whenIdle(callback) {
    if (inflight === 0) {
      callback();
      return;
    }
    inflightWaiters.push(callback);
  }
  function rewrite(url) {
    try {
      var u = new URL(String(url), location.href);
      if (u.origin === location.origin) {
        if (location.pathname.indexOf(PREFIX) !== 0) return null;
        if (u.pathname.indexOf(PREFIX) === 0) return null;
        return PREFIX + ORIGIN_HOST + u.pathname + u.search + u.hash;
      }
      if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
      if (!isTarget(u.hostname)) return null;
      return PREFIX + u.hostname + u.pathname + u.search + u.hash;
    } catch (e) { return null; }
  }
  var nativeFetch = window.fetch;
  if (nativeFetch) {
    window.fetch = function (input, init) {
      var target = typeof input === 'string' ? input : input && input.url;
      var mapped = rewrite(target);
      if (mapped) {
        if (typeof input === 'string') input = mapped;
        else input = new Request(mapped, input);
      }
      inflightAdd(1);
      var pending = nativeFetch.call(window, input, init);
      // 计数必须在 settle 时减回来，无论成功失败；登录通知靠它判断「交接做完没有」。
      // 注意要传函数而不是调用结果——传调用结果（then(settle())）会立刻同步执行。
      var settle = function () {
        inflightAdd(-1);
      };
      try { pending.then(settle, settle); } catch (e) { settle(); }
      return pending;
    };
  }
  var nativeOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url) {
    var args = Array.prototype.slice.call(arguments);
    var mapped = rewrite(url);
    if (mapped) args[1] = mapped;
    if (!this.__dshCounted) {
      this.__dshCounted = true;
      inflightAdd(1);
      var self = this;
      var done = function () {
        self.removeEventListener('loadend', done);
        inflightAdd(-1);
      };
      this.addEventListener('loadend', done);
    }
    return nativeOpen.apply(this, args);
  };
  var nativeAssign = location.assign.bind(location);
  try {
    location.assign = function (url) {
      var mapped = rewrite(url);
      nativeAssign(mapped || url);
    };
  } catch (e) {}
  var nativeSetAttribute = Element.prototype.setAttribute;
  Element.prototype.setAttribute = function (name, value) {
    if (String(name).toLowerCase() === 'src' && this.tagName === 'IFRAME') {
      var mapped = rewrite(value);
      if (mapped) return nativeSetAttribute.call(this, name, mapped);
    }
    return nativeSetAttribute.call(this, name, value);
  };
  try {
    var desc = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, 'src');
    if (desc && desc.set) {
      Object.defineProperty(HTMLIFrameElement.prototype, 'src', {
        configurable: true,
        get: desc.get,
        set: function (value) {
          var mapped = rewrite(value);
          return desc.set.call(this, mapped || value);
        },
      });
    }
  } catch (e) {}
  function fixFrames(root) {
    if (!root || !root.querySelectorAll) return;
    var frames = root.querySelectorAll('iframe');
    for (var i = 0; i < frames.length; i++) {
      var frame = frames[i];
      if (frame.dataset && frame.dataset.dshMapped) continue;
      var mapped = rewrite(frame.src || '');
      if (!mapped) continue;
      try {
        frame.dataset.dshMapped = '1';
        nativeSetAttribute.call(frame, 'src', mapped);
      } catch (e) {}
    }
  }
  try {
    new MutationObserver(function (records) {
      for (var i = 0; i < records.length; i++) {
        var added = records[i].addedNodes;
        for (var j = 0; j < added.length; j++) {
          var node = added[j];
          if (node.nodeType !== 1) continue;
          if (node.tagName === 'IFRAME') fixFrames(node.parentNode || document);
          else fixFrames(node);
        }
      }
    }).observe(document.documentElement, { childList: true, subtree: true });
  } catch (e) {}

  // 登录完成通知。登录 iframe 回跳后落在站点主域，而外层 SPA 是登录前渲染的，
  // 不会自己知道登录成功。镜像下父子同源（都在 127.0.0.1:<port>），所以子页面
  // 可以把这个事实告诉父页，父页刷新一次即可读到新登录态。
  var LOGIN_FLAG = '__dsh_login_reloaded__';
  try {
    if (self !== top && ORIGIN_HOST === DEFAULT_HOST && location.pathname.indexOf('/__host/passport') !== 0) {
      // 只在「登录 iframe 跳回了主域」这种情况下发：passport 自己的页面不参与。
      if (location.search.indexOf('bizPassParams') !== -1 || document.referrer.indexOf('passport') !== -1) {
        // 不能立刻通知：iframe 里还要用 bizPassParams 完成会话交接（拉用户信息、
        // 写会话 Cookie），太早通知会让父页抢在交接完成前重载，结果是未登录态。
        // 但也别死等固定时长——那会让登录框白白多挂一会儿（用户实测能感到）。
        //
        // 判据：load 之后再过 FLOOR，且此刻没有在途请求。FLOOR 是给「交接请求
        // 在 load 之后才发起」留的余量，光看 idle 会在请求还没发出时就误判为空闲。
        //
        // 兜底不能无条件按时间抢跑：早先写的是「2500ms 到点就通知」，实测会在
        // 交接还没做完时把页面刷掉，交接请求被中断，于是又回到未登录态。
        // 现在的兜底是「等到 HARD 还没空闲才强发」，只用于防长连接把 idle 拖死。
        var FLOOR = 600;
        var HARD = 8000;
        var notified = false;
        var loadedAt = 0;
        var notify = function () {
          if (notified) return;
          notified = true;
          try {
            parent.postMessage({ source: 'dsh-login-done' }, location.origin);
          } catch (e) {}
        };
        var tryNotify = function () {
          if (notified) return;
          var since = loadedAt ? Date.now() - loadedAt : 0;
          if (since < FLOOR) {
            setTimeout(tryNotify, FLOOR - since);
            return;
          }
          whenIdle(notify);
        };
        var onLoaded = function () {
          loadedAt = Date.now();
          tryNotify();
        };
        if (document.readyState === 'complete') onLoaded();
        else window.addEventListener('load', onLoaded, { once: true });
        setTimeout(notify, HARD);
      }
    }
  } catch (e) {}
  // 收通知的一侧：登录帧的父页就是镜像页，登录成功时它在原地 reload，
  // 才会重新以登录态渲染 SPA，登录弹窗也随之消失。
  //
  // 这里不能判 self === top：DSH 里镜像页自己就嵌在 dsh-app://app 的 iframe 中，
  // 永远是某个窗口的子帧。早先按 self === top 注册，导致这段在真机里从不执行
  // （测试里镜像页是顶层文档，才让假阳性通过了）。
  //
  // 现在的判据不猜「我是哪一层」，而是直接校验「这条消息是不是来自我的直接子帧」：
  // 只有登录帧的父页会通过，其它任何同源窗口都过不了，也就不需要按层级加守卫。
  function isChildSource(source) {
    try {
      for (var i = 0; i < window.frames.length; i++) {
        if (window.frames[i] === source) return true;
      }
    } catch (e) {}
    return false;
  }
  try {
    {
      // 去重不能用「设标记 → 刷新 → 加载时清标记」：清得太早，同一批通知会触发
      // 连续重载（实测 5 秒内 8 次，右栏不停闪）。改成记时刻，WINDOW 内的重复
      // 通知一律忽略，过期后自然放行——用户隔一会儿重新登录仍然有效。
      var RELOAD_WINDOW = 15000;
      window.addEventListener('message', function (event) {
        var data = event.data;
        if (!data || data.source !== 'dsh-login-done') return;
        if (event.origin !== location.origin) return;
        if (!isChildSource(event.source)) return;
        try {
          var last = Number(sessionStorage.getItem(LOGIN_FLAG) || 0);
          if (last && Date.now() - last < RELOAD_WINDOW) return;
          sessionStorage.setItem(LOGIN_FLAG, String(Date.now()));
        } catch (e) {}
        location.reload();
      });
    }
  } catch (e) {}
})();`;

/** 选区桥：每个站点都注入，负责把选区用 postMessage 报给宿主页面。 */
export const SELECTION_BRIDGE = `(function () {
  if (window.__DSH_BRIDGE__) return;
  window.__DSH_BRIDGE__ = true;
  var send = function (payload) {
    try { parent.postMessage(Object.assign({ source: 'dsh-webview-bridge' }, payload), '*'); } catch (e) {}
  };
  document.addEventListener('selectionchange', function () { send({ kind: 'selection-changed' }); });
  parent.postMessage({ source: 'dsh-webview-bridge', kind: 'ready', title: document.title, url: location.href }, '*');
  window.addEventListener('message', function (event) {
    var data = event.data;
    if (!data || data.source !== 'dsh-webview-host') return;
    if (data.kind === 'get-selection') {
      var text = String(window.getSelection ? window.getSelection().toString() : '');
      send({ kind: 'selection', requestId: data.requestId, text: text, title: document.title, url: location.href });
    }
  });
})();`;

/**
 * 站点表。字段说明：
 * - origin：镜像目标。
 * - port：本站点独占的本地端口。每个站点一个端口，浏览器地址栏里就是 `http://127.0.0.1:<port>/`，
 *   路径保持干净——站点前端读 `location.pathname` 看到的是 `/`，客户端路由按原生语义工作。
 *   曾用单端口 + `/__site/<id>/` 前缀，结果千问前端路由表里没有该前缀，直接渲染自己的 404
 *   （界面显示「页面丢失了」）。前缀方案对 SSR 站点不可用。
 * - hostSuffix：允许通过 `/__host/<子域>/` 转发的主机后缀（通配）。
 * - extraHosts：额外允许的精确宿主，用于主域之外、但不适合用后缀通配的 CDN 域。
 * - rewriteHtmlTags：是否剥 HTML 里的 crossorigin 与 integrity（CDN 用 CORS+SRIs 的站点需要）。
 * - sniffHtml：是否按响应体内容判断 HTML（站点以 text/plain 下发时需要）。
 * - injectShim：是否注入地址改写 shim（站点有绝对地址的跨域资源时需要）。
 * - fixReturnUrl：登录回跳参数名，命中则改写为站点本域（passport 白名单场景）。
 * - loginRedirectType：登录页 URL 里回跳模式参数的默认值，命中时改成同站可用的模式。
 * - mirrorRedirect：是否改写 JSON 响应里的回跳地址为镜像前缀（登录接口在体内回地址时需要）。
 *
 * 端口都在 15000 以上：Windows 的动态端口段默认是 1024–15000，Hyper-V / WinNAT 会在
 * 该段内整段「预留」，落在预留段的端口绑定直接 EACCES（进程管理器里还看不到占用者）。
 * 4399–4401 曾这样整段不可用，表现为右栏「网页服务没有在运行」。15000 以上不在动态段，
 * 系统不会随机分给临时连接，也不参与这种预留。改动后跑 `tools/mirror-port-test.mjs`。
 */
export const SITES = {
  deepseek: {
    id: 'deepseek',
    label: 'DeepSeek 网页版',
    clientLabel: 'DeepSeek',
    defaultMode: 'mirror',
    origin: 'https://chat.deepseek.com',
    port: 18080,
    hostSuffix: null,
    // 字体与 wasm 的地址写死在主 JS 里、指向这个静态 CDN；它回的 ACAO 是字面量
    // 通配 `https://*.deepseek.com`，跨域必被拒。用精确宿主而非 .deepseek.com 通配，
    // 避免把主域以外的 deepseek 子域一并放行。
    extraHosts: ['fe-static.deepseek.com'],
    rewriteHtmlTags: true,
    sniffHtml: false,
    injectShim: true,
    fixReturnUrl: null,
    // 官方前端在脚本执行时读一次 localStorage 里的 closeUnsafeEnvWarn，读到已读就
    // 不弹「使用环境异常」。这个键是站点自己的，值的形态是 appkit 的
    // `{"value":…,"__version":"0"}`。这里只是预置「已读」，不改 UA、不改任何上报。
    preMark: { key: 'closeUnsafeEnvWarn', value: { value: true, __version: '0' } },
  },
  qianwen: {
    id: 'qianwen',
    label: '通义千问',
    clientLabel: '千问',
    defaultMode: 'mirror',
    origin: 'https://www.qianwen.com',
    port: 18081,
    hostSuffix: '.qianwen.com',
    extraHosts: [],
    rewriteHtmlTags: true,
    sniffHtml: true,
    injectShim: true,
    fixReturnUrl: 'returnUrl',
    // Havana 登录按 URL 里的 redirectType 决定成功后怎么回跳。topRedirect 走
    // top.location.href，被 DSH 主进程的 will-navigate 守卫吞掉（app 窗口只允许
    // dsh-app: 协议与自身页面，其它一律 preventDefault）；iframeRedirect 只导航
    // 登录 iframe 自己，不触发顶层导航。服务端四种取值都接受并原样透传。
    loginRedirectType: { param: 'redirectType', value: 'iframeRedirect' },
    mirrorRedirect: true,
  },
  kimi: {
    id: 'kimi',
    label: 'Kimi',
    clientLabel: 'Kimi',
    defaultMode: 'mirror',
    origin: 'https://www.kimi.com',
    port: 18082,
    hostSuffix: null,
    // 静态资源在 statics.moonshot.cn，但它们是普通 <script> / <img>（无 crossorigin），
    // 直连公开 CDN 就能加载。这里刻意不收进代理：实测把 169 处地址改写为 /__host/
    // 会让 SPA 起不来（页面连「登录」文案都没有）。
    extraHosts: [],
    // HTML 里也不需要剥 crossorigin：Kimi 的脚本没有该属性。
    rewriteHtmlTags: false,
    sniffHtml: false,
    // Kimi 的 API 全走相对路径（/apiv2/...），没有跨子域绝对地址，因此不需要 shim。
    injectShim: false,
    fixReturnUrl: null,
  },
};

export const SITE_LIST = Object.values(SITES);

export function siteById(id) {
  return SITES[id] ?? null;
}

/**
 * 预置「已读」标记的落库形态。`value` 是站点自己存的 JSON（appkit 的
 * `{ value, __version }` 外壳），`raw` 是它的序列化文本，shim 直接写这串。
 */
function preMarkLiteral(site) {
  if (!site.preMark) return 'null';
  const raw = JSON.stringify(site.preMark.value);
  return JSON.stringify({ key: site.preMark.key, raw });
}

/** shim 模板里必须被填掉的占位符。少一个就说明模板被改坏了。 */
export const SHIM_PLACEHOLDERS = ['SUFFIX', 'HOSTS', 'DEFAULT_HOST', 'PREMARK'];

/**
 * 把模板里的 `var X = null;` 逐个换成给的字面量。
 *
 * 缺占位符直接抛错：早先直接四次 `String.replace`，模板被重排或改名时静默不生效，
 * 生成出来的 shim 仍带着 null 跑——子域白名单、预置标记整体失效，页面上只表现为
 * 「某个功能不好用」，极难定位。宁可在生成时就炸。
 */
export function fillShim(template, literals) {
  let out = template;
  for (const name of SHIM_PLACEHOLDERS) {
    const token = `var ${name} = null;`;
    if (!out.includes(token)) throw new Error(`shim 模板缺少占位符 ${name}`);
    const value = literals?.[name];
    if (typeof value !== 'string') throw new Error(`shim 模板占位符 ${name} 没有取值`);
    // 用函数式替换：字面量里若含 `$&` 之类的替换模式，字符串替换会把它当语法处理。
    out = out.replace(token, () => `var ${name} = ${value};`);
  }
  return out;
}

/** 把 shim 模板填上本站点参数，避免每个站点维护一份脚本。 */
export function renderShim(site) {
  const literals = {
    SUFFIX: site.hostSuffix ? JSON.stringify(site.hostSuffix) : 'null',
    HOSTS: site.extraHosts && site.extraHosts.length > 0 ? JSON.stringify(site.extraHosts) : 'null',
    DEFAULT_HOST: JSON.stringify(new URL(site.origin).hostname),
    PREMARK: preMarkLiteral(site),
  };
  return fillShim(HOST_REWRITE_SHIM, literals);
}

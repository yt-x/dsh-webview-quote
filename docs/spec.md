# 当前规格 — free-ai-chat-pane

在 DSH 右侧 Sidebar 提供一个「免费 AI 对话面板」：把一个 AI 网页版装进右栏，用户选中网页上的文字后可一键引用进当前会话。当前支持 DeepSeek、通义千问、Kimi 三个站点。

面板有两种承载模式，工具栏可切换；**三站默认都是镜像**：

| 模式 | 承载方式 | 页面来源 | 登录态 | 适用 |
|---|---|---|---|---|
| 原生 | Electron `<webview>` guest | 官网真实域 | 内存分区，DSH 完全退出后不保留 | DSH 桌面版（有 `dshDesktop.browser`） |
| 镜像 | iframe + 本地反代 | `127.0.0.1:<端口>` | 落在 profile 磁盘，可跨重启 | 默认；Web 版 DSH、旧版本也走它 |

原生通道保留为可选：它直连官网本体，站点兼容性天然最好，但分区是内存会话，每次 DSH 完全退出后都要重登。

用户手动切换后按站点记住选择（localStorage 键 `<workspace>:mode:<siteId>`）；环境无 `dshDesktop.browser` 时一律降级为镜像。

镜像模式是三站默认承载方式，站点兼容性靠逐站点改写策略维持。原生模式加载的是官网本体，登录、短信、扫码、SSO、跨域回跳全部按站点原生行为执行，代理层不做任何改写。

## 站点

| 站点 | 本地端口 | 登录方式 | 状态 |
|---|---|---|---|
| DeepSeek 网页版 | 18080 | 短信验证码 / 密码 | 可用 |
| 通义千问 | 18081 | 阿里云账号 + 短信验证码 | 可用 |
| Kimi | 18082 | 手机号 + 验证码 | 可用 |

站点端口只服务镜像模式；原生模式直连官网，不经本机端口。

**默认端口必须高于 15000**：Windows 的动态端口段默认是 1024–15000，Hyper-V / WinNAT 会在该段内整段「预留」，落在预留段的端口绑定直接返回 `EACCES`（不是 `EADDRINUSE`，进程管理器里也看不到占用者）。4399–4401 曾这样整段不可用，右栏只显示「网页服务没有在运行：Failed to fetch」。15000 以上的端口不在动态段，系统不会分给临时连接，也不参与这类预留。校验方式：`tools/mirror-port-test.mjs`（解析 `netsh` 的预留段与动态段，并对每个端口做一次真实 `listen`）。

每个站点独占一个本地端口：iframe 地址是 `http://127.0.0.1:<端口>/`，**路径保持干净**。站点前端读 `location.pathname` 时看到的是 `/`，客户端路由按原生语义工作。

> 单端口 + `/__site/<id>/` 前缀方案对 SSR 站点不可用：代理转发时虽已剥前缀，但浏览器地址栏仍带前缀，千问的路由表里没有该路径，会渲染自己的 404 页（界面显示「页面丢失了」）。

各站点的改写需求差别很大，由 `sites.js` 逐站点声明：

| 站点 | 反嵌入头 | API 形态 | HTML 剥 CORS 属性 | 内容嗅探 | 地址 shim | 回跳改写 |
|---|---|---|---|---|---|---|
| DeepSeek | 有 | 相对路径 | 需要 | 不需要 | 需要（CDN） | — |
| 通义千问 | 有 | 5+ 子域绝对地址 | 需要 | 需要（`text/plain`） | 需要 | 需要（`returnUrl` + `redirectType` + 登录响应回跳字段） |
| Kimi | 无 | 相对路径 | 不需要 | 不需要 | 不需要 | 不需要 |

Kimi 的静态资源在 `statics.moonshot.cn`，但都是普通 `<script>` / `<img>`（无 `crossorigin`），直连公开 CDN 即可。**刻意不收进代理**：实测把 169 处地址改写为 `/__host/` 会让 SPA 起不来（页面连「登录」文案都没有）。

## 承诺的行为

| 行为 | 判定 |
|---|---|
| 右栏出现 `网页引用` tab 类型入口 | 打开会话 → 右侧 Sidebar 可见该入口，点击后加载页面 |
| 工具栏可切换站点 | 下拉框可选 DeepSeek / 千问 / Kimi，切换后加载对应站点 |
| 工具栏可切换承载模式 | 下拉框可选原生 / 镜像；选择按站点分别存入 localStorage（`<workspace>:mode:<siteId>`），重启后保持 |
| 默认模式 | 三站首次打开都是镜像（登录态跨重启）；切站点时模式随之取该站点的记忆值 |
| 原生模式显示官网本体 | guest 的 `getURL()` 是 `https://chat.deepseek.com/` 一类真实地址，页面可正常登录与对话 |
| 工具栏显示当前页面的 host | 两种模式都显示：原生取 guest 的 `did-navigate` / `did-navigate-in-page`，镜像取选区桥回报的 `location.href`。原生下用来确认落在官网域；镜像下应是 `127.0.0.1:<端口>`，若变成站点真实域说明登录回跳脱离了镜像 |
| 原生模式承载弹窗类跳转 | SSO / 扫码等 `window.open` 目标被 `onOpenRequested` 接住并在同一 guest 内加载 |
| 原生模式不可用时明确降级 | 环境无 `dshDesktop.browser` 时显示「原生网页视图不可用」与一键切镜像按钮；localStorage 里存的是原生也会自动降级 |
| iframe 内正常显示所选站点 | 页面渲染出登录页或对话页，无白屏、无站点自身的 404 |
| 可在页面内用短信验证码登录 | 登录成功，进入对话页 |
| 镜像下登录态在登录后立即生效 | 短信登录成功 → 父页刷新 → 显示已登录（会话 cookie 能在镜像 iframe 里留存并随请求发出） |
| 镜像模式跨重启保持登录 | 重启 DSH 后打开 tab，仍是已登录状态（各站点 Cookie 按端口隔离） |
| 选中文字后工具栏显示计数 | 在页面内拖动选中 → 工具栏显示「已选中 N 字」 |
| 一键追加引用到输入框 | 点击「引用选区」→ 当前会话的输入框草稿尾部出现引用块，不自动发送；用户加工后自行发送 |
| 引用块带来源 | 一行 `> [引用 · 网页版 · <页面标题> · <URL>]` 后接空行与 fence 包裹的正文（fence 长度自适应，正文含 ``` 时加长）；镜像模式下 URL 从 `127.0.0.1:<端口>` 改写回站点真实域，原生模式下本来就是真实域 |
| 追加保留既有草稿 | 输入框已有文字时以空行分隔后追加；已有 @引用 / 命令 chip 保留 |
| 反代未就绪时不白屏 | 显示「网页服务没有在运行」占位与原因，并提供重试 |
| 端口被他人占用时明确拒绝 | 占位提示写明端口被其它进程占用，不加载陌生页面 |
| 工具栏在深浅主题下都可读 | 深色主题下站点选择器与模式选择器的弹出层里，未高亮的行也清晰可读：文字与底色对比度 ≥ 4.5:1，`color-scheme` 跟随主题 |
| DeepSeek 不出现「使用环境异常」提示 | 两种承载模式下打开 DeepSeek 都不弹该提示；站点 localStorage 的 `closeUnsafeEnvWarn` 为已读，且请求头 UA 与任何上报字段均未被改动 |


## 原生 webview 通道

原生模式用 DSH 桌面版预加载脚本暴露的 `window.dshDesktop.browser` 申请真实 Electron webview 的租约，把官网装进右栏。这条通道由 DSH 内置的 sidebar-browser 提供，第三方 client 插件可直接使用：

| 步骤 | 契约 |
|---|---|
| 申请 | `browser.acquire(workspace)` → `{ lease, partition }`；`workspace` 是任意非空字符串（≤4096），决定分区复用粒度 |
| 建元素 | `<webview name=lease partition=partition src="about:blank#<lease>" allowpopups>`；主进程 `will-attach-webview` 只放行这一种 src 组合，其余一律 `preventDefault` |
| 就绪 | 元素 `dom-ready` 后才可 `loadURL(目标)`；主进程在 `did-attach-webview` 里校验 guest 当前 URL 等于预留值后才放行导航 |
| 导航 | 只放行 http/https、无内嵌凭据、端口不等于 DSH 宿主端口的地址 |
| 弹窗 | 由主进程 `setWindowOpenHandler` 拦下并改为 `sidebar-browser:open-requested` 事件；渲染侧用 `onOpenRequested(lease, cb)` 接住，在同 guest 内加载 |
| 释放 | `browser.release(lease)`；组件卸载时必须调用，否则 guest 泄漏 |

guest 强制 `sandbox: true`、`contextIsolation: true`、`nodeIntegration: false`，被访问页面拿不到 Electron 与 Node 能力。

guest 元素还要带 `data-sidebar-browser-frame="webview"`：DSH 的原生键盘桥按这个标记认「这是侧栏浏览器的 guest」，并核对元素 `name` 与事件里的 `frameName`，缺了标记 guest 内的快捷键不会被路由回应用。

加载失败只在 guest 的 `did-fail-load` 事件里可见（`loadURL` 本身不会 reject），主帧为此单独报错，避免出现静默空白。

**登录态不跨重启**：分区名是 `dsh-sidebar-browser-<uuid>`，没有 `persist:` 前缀，属内存会话。DSH 完全退出后 Cookie 清空，下次要重新登录。这是「让站点按官网原生行为跑」的代价，不是缺陷。已做对照验证：主进程存活期间只重启 host 子进程与渲染进程，登录态保持；结束主进程后重开，登录态消失。

插件侧无法自建持久分区：`dshDesktop` 只暴露 `keyboard` / `shortcuts` / `fileDrag` / `browser`，没有 cookie 或 session 能力；`will-attach-webview` 强制 `params.partition === lease.partition`，自建 `persist:` 分区会被 `preventDefault`。把 guest 的 `document.cookie` / `localStorage` 读出来存在主应用再灌回去也不成立——登录态的 HttpOnly 部分（DeepSeek 的 `ds_session_id` 等）读不到，灌回去只能得到半残会话。

镜像模式的 Cookie 落在 profile 磁盘（`%APPDATA%\dsh-desktop\Network\Cookies`），可跨重启。这就是 DeepSeek 与 Kimi 默认用镜像的理由。

详见 `changes/011-native-webview-mode/CHANGE.md` 与 `decisions/2026-11-28-native-login-state-not-persistent.md`。

## 边界（不做）

- 不自动抓取「最后一条回复」：只引用用户选中的内容。
- **镜像模式下不支持微信扫码登录（DeepSeek）**，两层原因：
  1. 微信开放平台按 `appid` + `redirect_uri` 域名白名单校验，代理域 `127.0.0.1` 不在白名单内，表现为 SDK 与 iframe 全 200 但二维码不渲染（微信回 872 字节错误页，无 HTTP 错误码）；
  2. 更根本的一层：扫码确认后由**手机端微信**去打开 `redirect_uri`，而该地址是 `http://127.0.0.1:18080/...` —— `127.0.0.1` 在手机上是手机自己，不是运行 DSH 的电脑，因此手机端加载不出来。回调由手机发起，网络拓扑上到不了电脑的 loopback。

  详见 `changes/005-wechat-login-infeasible/CHANGE.md`。原生模式下页面是官网页、`redirect_uri` 是站点真实域，这两条限制都不成立，但扫码回跳未实测，不作承诺。
- 不支持 Apple 登录（DeepSeek）：镜像模式下 `appleRedirectURI` 硬编码站点域，同理。
- 镜像模式下千问用短信验证码登录（阿里云账号）：passport 有 `returnUrl` 域名白名单，其他方式未验证。原生模式不受此限。
- 不接管任何站点自身域之外的域：千问只代理 `*.qianwen.com`，不碰 `login.taobao.com` 等阿里系其他域。
- 不做 hosts 劫持 + 本地证书那种系统级改造。
- 不做剪贴板引用（任何位置）：DSH 的 preload 没有剪贴板桥，主进程也没有 `setPermissionRequestHandler` 放行 `clipboard-read`，`navigator.clipboard.readText()` 必被拒。会话页头按钮尝试过并已撤销（`changes/006-header-quote-button/CHANGE.md`）；tab 工具栏的「引用剪贴板」按钮走同一条死路（001 残留，点击后 readText 静默失败、无反馈），已删除，见 `changes/009-remove-clipboard-button/CHANGE.md`。
- 不向被访问页面注入 Electron 或 Node 能力；原生模式的 guest 由主进程强制 sandbox + contextIsolation，插件也拿不到它的 preload 注入权。
- 引用块的来源 URL 指向站点真实域，但**打开它需要在该站点登录同一账号**：登录态不随 URL 迁移；未登录或异账号时站点显示「该对话不存在」。URL 的价值是归因与追溯，不是免登录直链。改用站点「分享链接」的方向已评估并放弃（Agent 抓分享页只得到客户端渲染壳，读不到内容；另有工作流与隐私成本），见 `decisions/2026-10-23-quote-source-url-weak-provenance.md`。
- 不修改 DSH 发布产物，不申请比 `sidebar-browser` 更宽的桌面桥能力。

## 登录方式

| 站点 | 镜像模式可用 | 不可用 |
|---|---|---|
| DeepSeek | 手机号 + 短信验证码、密码 | 微信扫码、Apple |
| 通义千问 | 阿里云账号 + 短信验证码 | 未验证的其他方式 |
| Kimi | 手机号 + 验证码 | 面板本身无邮箱与微信；企业 SSO 未验证 |

原生模式下列表由站点自己决定，插件不干预也不承诺。


## 加站点的判定条件

原生模式接站点不需要任何条件（页面是官网本体）。以下九条只约束**镜像模式**：

1. 登录能在该站点自己的域内完成（短信/密码等页内流程），不需要跳转到其他厂商的 SSO 域；
2. 站点 API 要么走相对路径，要么其子域全部属于该站点自身域，可用 `/__host/<子域>/` 前缀收进代理；
3. 首页若以 `text/plain` 等非 HTML 类型下发，改写判断须按响应体内容而非 `content-type`，并把类型改回 `text/html`、去掉 `nosniff`；
4. 若站点对回跳地址做域名白名单，代理须能改写该参数（千问的 `returnUrl` 即属此类）；若该白名单校验发生在**表单 POST 请求体**里（`returnUrl`、`renderRefer` 等字段），代理还须在转发前把表单体里被注入的 `/__host/<host>/` 还原为 `https://<host>/`（千问短信登录即属此类，见变更 010）；
5. 登录成功后的回跳若由页面脚本做顶层导航（如 Havana 的 `top.location.href`），必须能切到该站点自己的 iframe 内跳转模式（千问的 `redirectType=iframeRedirect`），否则会被 DSH 主进程的 `will-navigate` 守卫吞掉，表现为「点了登录没反应」（见变更 013）；
6. 登录回跳的目标若是站点主域根路径，代理须让它落回镜像根 `/` 并保留原查询串（会话交接参数在里面），而不是映射成 `/__host/<主域>/`——否则该 iframe 里的 SPA 会因路由匹配失败渲染自己的「页面丢失了」；
7. 站点依赖的登录弹窗若由 iframe 承载，shim 必须覆盖 `src` 的三种写入路径（setter、`setAttribute`、DOM 插入）；
8. 站点若是依赖 `location.pathname` 的客户端路由 SPA，必须给它独立端口而不是路径前缀；
9. 站点若把字体、wasm 等资源放在主域之外的静态 CDN 上，该 CDN 必须能收进代理，且**HTML、CSS、JS 三处的绝对地址都要改写**（见下节）。

## CDN 绝对地址必须在三处改写

页内 shim 只能拦 `fetch` 与 `XMLHttpRequest`，管不到以下三类：

| 来源 | 由谁发起 | 改写位置 |
|---|---|---|
| `<link rel="stylesheet">`、`<script src>`、`<img src>` | HTML 解析器 | 代理改写 HTML |
| `@font-face { src: url(...) }` | CSS 解析器 | 代理改写 CSS |
| `WebAssembly.instantiateStreaming`、`fetch` 到 CDN | 脚本运行时 | 代理改写 JS + shim |

只改其中一处会留下一条不经过代理的路径，现象是「CSS 已改写但字体仍失败」——因为那份 CSS 本身是从真域名取的，里面的 `@font-face` 依旧是绝对地址。判定通过的标准是：无头浏览器里 `woff2`、`.wasm`、`manifest.json` 的请求 URL 全部带 `/__host/` 前缀且返回 200，`Network.loadingFailed` 为 0。

## 表单 POST 请求体的镜像前缀还原

登录类接口常把「回跳地址 / 来源地址」放在**表单 POST 请求体**里（千问 Havana 的 `returnUrl`、`renderRefer`）。这些字段受站点域名白名单校验，若带着代理注入的 `/__host/<host>/` 前缀，上游判「参数异常」（`resultCode:100`）。

代理对 `application/x-www-form-urlencoded` 的 POST，在转发前缓冲请求体，把 `%2F__host%2F<host>%2F` 与明文 `/__host/<host>/` 还原为 `https://<host>/` 后重发，并重算 `content-length`。只在该类型且体内含 `__host` 时改写，其余请求体（JSON、multipart、SSE 上行）与响应流一律不改。详见 `changes/010-qianwen-login-fix/CHANGE.md` 与 `decisions/2026-11-25-qianwen-login-form-body-unmirror.md`。

## Cookie 属性归一（第三方上下文的硬约束）

镜像页在 DSH 里嵌在 `dsh-app://app` 的 iframe 中，对 `127.0.0.1:<端口>` 而言是**跨站第三方上下文**。浏览器对第三方 cookie 只保留 `SameSite=None` 且必须带 `Secure`；`SameSite=Lax`、`Strict` 与不写 SameSite 的默认值一律**连存储都被拒**，不是只不发。

代理因此把所有 `Set-Cookie` 归一成同一形态：

| 输入属性 | 输出 |
|---|---|
| `Domain=...` | 删除（cookie 必须落在镜像源上） |
| `SameSite=None` / `Lax` / `Strict` / 缺省 | 一律重写为 `SameSite=None` |
| `Secure` 有或无 | 一律补上 `Secure` |
| `Path` / `HttpOnly` / `Max-Age` / `Expires` 等 | 原样保留 |

先删后补，使改写与输入属性顺序无关且幂等。`Secure` 在镜像的 http 源上可用：`127.0.0.1` 属「潜在可信来源」，浏览器按安全上下文对待。

浏览器层面的对照（`tools/lax-cookie-threeparty-probe.mjs`，同一页面两种承载）：

| 承载 | 实际发送的 cookie |
|---|---|
| 顶层文档（第一方） | `lax`、`noneSecure`、`noAttr` |
| 跨站 iframe（第三方） | 仅 `noneSecure` |

真镜像上的验证（`tools/mirror-cookie-threeparty-probe.mjs`）：千问镜像下发的 5 个 cookie（`cna`、`XSRF-TOKEN`、`__itrace_wid`、`_ON_EXT_DVIDN`、`isg`）全部以 `sameSite=None, secure=true` 落库，`Lax`/`Strict` 为 0 条。

DeepSeek 与 Kimi 的登录态存在 localStorage 而非 cookie，故它们不受这条约束影响；千问的会话在 cookie 里，是唯一暴露该问题的站点。详见 `changes/014-third-party-cookie/CHANGE.md`。

**代理管不到页面脚本自己写的 cookie**：站点若在 JS 里 `document.cookie = "..."` 且不带 `SameSite`，浏览器按 `Lax` 处理，在第三方上下文里同样被丢弃。已在真镜像 iframe 内实测：不带 SameSite 的写入不落库，带 `SameSite=None; Secure` 的落库。千问首屏不靠 JS 写 cookie（写入审计为空），登录流程未做同样审计。

## 登录回跳的四件事

登录成功后站点要把页面导航到目标地址。这件事在镜像模式下有四处会断，缺一不可：

| 缺口 | 现象 | 解法 | 落点 |
|---|---|---|---|
| 回跳模式是顶层跳转 | 点「登录」毫无反应 | 代理把登录页 URL 的 `redirectType` 参数改成站点自己的 iframe 内跳转模式（千问为 `iframeRedirect`） | `sites.js` `loginRedirectType` → `index.js` `fixLoginRedirectType` |
| 回跳地址是真实域 | 跳到官网去了，脱离镜像 | 代理把登录类 JSON 响应里的回跳字段改写回 `/__host/<host>/` 前缀 | `sites.js` `mirrorRedirect` → `index.js` `mirrorRedirectFields` |
| 回跳落点带镜像前缀 | 登录 iframe 里弹出站点自己的「页面丢失了」 | 站点主域**根路径**的回跳落回镜像根 `/` 并保留原查询串（`bizPassParams` 是会话交接参数）；非根路径与子域仍走 `/__host/<host>/` | `index.js` `mirrorRedirectFields` 的 `isMainRoot` 分支 |
| 父页不感知登录完成 | iframe 里登录成了，外层仍是未登录态 | 注入的 shim 在子页面回跳到主域、且会话交接请求已结束（见下两节）后向父页 `postMessage`；父页（=镜像页）收到即 `location.reload()` | `sites.js` `HOST_REWRITE_SHIM` |

第三件事不能靠「把落点换成代理自己的静态页」绕过：登录 iframe 加载站点首页并带上 `bizPassParams` 才完成会话交接，跳过它父页刷新后仍是未登录态。

第四件事的时机靠**在途请求空闲**判定，不是固定延迟：shim 包装 `fetch` 与 `XMLHttpRequest` 统计在途请求数，回跳页 `load` 之后再过 600ms 下限、且此刻在途请求归零就通知父页；8 秒硬兜底仅用于防长连接（SSE / 心跳）把空闲判定拖死。600ms 下限是给「交接请求在 `load` 之后才发起」留的余量——只看空闲会在请求还没发出时误判。太早通知会让父页抢在交接完成前重载，结果是未登录态；固定等 2.5 秒则让登录框白白多挂一会儿，且 2.5 秒兜底会在交接没做完时抢跑（同构测试里交接 3000ms 即复现）。同构测试里重载时刻由 2516ms 抢跑改为 655ms 且不早于交接完成（`tools/login-notify-timing-test.mjs`）。详见 `changes/015-login-notify-idle/CHANGE.md`。

第四件事的接收侧：登录帧的父页就是镜像页，**镜像页自己也在宿主 iframe 里**（`self !== top` 恒成立），所以监听条件不能写 `self === top`——那样在真机里从不注册，登录框会一直挂着。当前不猜层级，直接校验来源身份：`event.origin` 同源且 `event.source` 必须是本页某个 `window.frames[i]`。只有登录帧的父页会通过，既不必按层级加守卫，也堵住了同源帧伪造登录完成把页面刷掉的口子。

去重按**时间窗**（`RELOAD_WINDOW=15000ms`，`sessionStorage` 存上次重载时刻），不按布尔标记：`设标记 → 刷新 → 加载时清标记` 的写法清得太早，同一批通知会连续触发重载（实测 5 秒内 8 次），真机表现为右栏不停闪。见 `tools/login-reload-loop-test.mjs`。

第一件事的根据：DSH 主进程对应用窗口挂 `will-navigate`，非 `dsh-app:` 且非同源 http 的顶层导航一律 `preventDefault` 并转交系统浏览器。镜像根帧是 `127.0.0.1:<端口>`，被判为不可信，所以任何 `top.location.href` 都到不了。

第三件事的根据：`/__host/www.qianwen.com/` 会让 SPA 在那个 iframe 里读到带镜像前缀的 `location.pathname`，路由表里没有这条路径，于是渲染自己的错误弹窗。判定只看站点主域的根路径（含只带查询参数的根）；主域的非根路径仍走镜像前缀。

第二件只对路径含 `login` 的 JSON 响应生效并缓冲响应体；聊天接口是 SSE，缓冲会破坏流式输出，故不放宽范围。

详见 `changes/013-qianwen-mirror-login/CHANGE.md` 与 `decisions/2026-11-28-mirror-login-via-iframe-redirect.md`。

## 注入型脚本的三证

给被代理页面注入脚本时，以下三条同时成立才算验证通过：

1. `node --check` 通过（脚本独立成 `.js` 文件，禁止用模板字符串拼装——`\/` 与 `\.` 会被 JS 解析掉一层）；
2. 注入后 HTML 里的关键正则/常量肉眼核对正确；
3. 运行时日志里出现**被改写后的真实请求**，而不只是「脚本已注入」这个字符串。

## 改写类功能的验收口径

代理返回的字节正确 ≠ 浏览器行为正确。凡是改写响应的能力，必须以**浏览器实际渲染结果**验收：

- 用无头浏览器打开目标地址，读 `document.body.innerText` 与 `document.contentType`；
- 页面正文里出现站点自己的错误页文案（如「页面丢失了」「网络异常」）即判定失败，即使 HTTP 状态是 200。

## 原生控件的配色（主题一致性）

原生控件（`<select>` 弹出层一类）的外观由渲染器绘制，CSS 里不显式给出就等于交给浏览器默认值，并与主题脱钩。约束：

- 控件底色与文字色**必须显式给出**，跟随 DSH 主题令牌（`--dsw-alias-bg-layer-2` / `--dsw-alias-label-primary`），不写 `background: transparent` 配 `color: inherit`；
- 弹出层内逐项（`option`）也要给底色——浏览器画弹出层用的是 option 自己的背景；
- `color-scheme` 显式声明并随主题切换（`body[data-ds-dark-theme]` 与 `html[data-ds-dark-theme]` 都覆盖），它决定弹层边框与滚动条的颜色。

验收方式是**算对比度**，不是看 CSS 写了什么：`tools/dark-theme-select-test.mjs` 注入浅深两套真实主题变量，断言 option 背景不透明（alpha=1）、option 与 select 文字对比度均 ≥ 4.5:1、`color-scheme` 精确匹配主题。背景透明时浏览器用自己的默认底色，算出来的对比度不作数。

## 站点自带的「非官方客户端」提示（预置已读）

DeepSeek 官方前端在脚本执行时读一次 localStorage 键 `closeUnsafeEnvWarn`，若未读到已读、且判据命中（UA 含 `electron`，或 `window.process.type === 'renderer'`，或 UA 含 `Tauri` / `window.__TAURI__`），就渲染「使用环境异常」提示。DSH 的 guest 里 `window.process` 为 `undefined`，实际只靠 UA 里的 Electron 令牌命中。

处置原则：

- **不改 UA，不改任何请求头或上报字段**。Electron 令牌本来就随每个请求发出，并被埋点接口以结构化字段单独上报（`gator.volces.com/webid` 的 `user_agent` 字段）与设备指纹接口收到；改 UI 不改变任何一个字节，换 UA 才改变。换 UA 属伪装客户端标识，本模块不做。
- 只把「已读」预置好，语义等价于用户自己点一次 ×。
- 站点配置用 `preMark: { key, value }` 表达，`value` 是站点自己的存储形态（appkit 的 `{ value, __version }` 外壳）；未配置 `preMark` 的站点不写任何键。

两条承载路径的时机不同，实现必须分开：

| 承载 | 通道 | 时机 | 是否重载 |
|---|---|---|---|
| 镜像 | 反代在 `<head>` 后注入 shim | 先于页面脚本，写入即生效 | 不需要 |
| 原生 | 只有 `executeJavaScript` | `dom-ready` 时页面已读过值 | **必须重载一次**让页面重读 |

写入选「只补不覆盖」：目标键已是已读就不动；写失败（存储被拒）静默跳过，不影响页面加载。原生路径每挂载只执行一次，只在 `getURL()` 属于站点 origin 时执行（跳过 `about:blank` 那次 `dom-ready`）。

同页内写 localStorage 再派发 `StorageEvent` 无效——`storage` 事件不派发给写它的文档，且站点没有监听；因此原生路径选择重载而不是事件唤醒。

## 分发与安装

包名 `dsh-webview-quote`，MIT，源码在 `https://github.com/yt-x/dsh-webview-quote`。安装走 `dsh plugin --profile <profile> add dsh-webview-quote`（npm）或 `… add github:yt-x/dsh-webview-quote`（源码）。

`package.json` 必须声明 `dsh.bundle`——市集 CI 用这一项判断能不能装；只声明 `dsh.client` 会被直接判为不可安装。`files` 只含四个运行时文件（`index.js`、`client.js`、`sites.js`、`cordis.patch.yml`），测试与内部文档不随包分发。

`npm test` 是离线入口（`tools/run-tests.mjs`）：跑不依赖浏览器与真实站点的套件，需要 Chrome 或真连站点的套件列为 skipped 并说明原因，不得静默跳过。

公开仓库由 `tools/sync-public.ps1` 按白名单同步，内部工作流产物（`AGENTS.md`、`TODO.md`、`changes/`）不进公开仓库。

## 接口与产物

| 产物 | 位置 |
|---|---|
| client 半区（tab 类型 / 正文 / 模式与站点切换 / 原生 guest / 选区桥宿主端 / 投递） | `client.js` |
| host 半区装配（起停 / 端口 / 导出公开符号） | `index.js` |
| 代理路由与主机白名单 | `src/proxy/routes.js` |
| 响应体改写（剥属性 / 绝对地址 / 注入脚本 / 回跳字段 / cookie 归一） | `src/proxy/rewrite.js` |
| 单站点监听与转发 | `src/proxy/server.js` |
| 客户端站点表生成器 | `tools/gen-client-sites.mjs`（源是 `sites.js`） |
| 站点配置与逐站点改写策略 | `sites.js` |
| 插件行声明 | `cordis.patch.yml` |
| DeepSeek 探针与复现工具 | `tools/cdp-probe.mjs`、`tools/proxy.mjs`、`tools/wrapper.mjs` |
| 千问探针（多子域转发 + fetch/XHR shim） | `tools/qwen-probe.mjs`、`tools/qwen-shim.js`、`tools/qwen-login-probe.mjs` |
| 千问登录短信链路探针 | `tools/qwen-passport-probe.mjs`、`tools/qwen-real-compare.mjs`、`tools/qwen-fix-test.mjs` |
| 千问镜像登录端到端 | `tools/qwen-mirror-login-e2e.mjs`（会真发短信）、`tools/qwen-iframe-redirect-probe.mjs` |
| 回跳字段改写单测 | `tools/mirror-redirect-test.mjs`、`tools/mode-resolution-test.mjs` |
| 回跳落点 → SPA 不 404 | `tools/qwen-redirect-landing-probe.mjs`（不消耗短信） |
| 登录完成通知时机 | `tools/login-notify-timing-test.mjs`（`node … 600` 常规、`3000` 慢交接、`0` 无交接） |
| 登录后重载循环 | `tools/login-reload-loop-test.mjs`（三层同构，5 秒内镜像页加载 ≤ 3 次） |
| 工具栏原生控件主题可读性 | `tools/dark-theme-select-test.mjs`（浅深两套真实主题变量，算对比度） |
| 「使用环境异常」提示的触发判据实证 | `tools/deepseek-unsafe-env-probe.mjs`（只改 UA 一个变量，比对弹窗出现与否） |
| 预置已读标记（单元 + 浏览器 + 源码） | `tools/unsafe-env-mark-test.mjs`（站点配置、shim 填值与时机、原生路径守卫、两站互不误写） |
| 预置已读标记（真镜像 + 第三方上下文） | `tools/unsafe-env-mark-e2e.mjs`（需先起 `run-host.mjs`；跨站 iframe 是 OOPIF target，须按 target 取而非帧树） |
| 千问登录回跳与导航排障探针 | `tools/qwen-login-submit-probe.mjs`、`tools/qwen-nav-translate-probe.mjs`、`tools/qwen-nav-shadow-probe.mjs`、`tools/qwen-loc-hook-probe.mjs` |
| DSH asar 契约勘查（桥暴露 / 租约放行 / guest 导航 / 元素配方 / 尺寸样式 / 主窗口守卫） | `tools/asar-contract.mjs`（9 节断言，升级 DSH 后先跑） |
| 独立启动 host 半区（仅验证用） | `tools/run-host.mjs` |
| 浏览器渲染观测 | `tools/observe-qianwen.mjs`、`tools/diag-qianwen.mjs` |

运行时约定：

- 端口可用 `WEBVIEW_QUOTE_PORT_DEEPSEEK` / `WEBVIEW_QUOTE_PORT_QIANWEN` 覆盖。
- `/__whoami` 返回 `{"ok":true,"plugin":"dsh-webview-quote","version":"<package.json 的 version>","site":{"id":"…"}}`，client 用它区分自己的代理、陌生进程与端口串站；`version` 由 `package.json` 派生，不再有手写的 build 串。
- 投递路径：`ctx.sessions.scope(sessionId).get('conversation').input.shell(sessionId)` → 读 `draftSnapshot` 拼接引用块 → `actions.setDraft(语义文档)` 写回 + `persistDraft()`。直接 `send(text)` 的路径已随变更 008 移除。
- 安装位置：`%APPDATA%\dsh-desktop\harness\profiles\<profile>\node_modules\@local\dsh-webview-quote`。本机**活动 profile 是 `desktop`**（主进程 `host.js …\harness\profiles\desktop`）；另有 `web` profile 副本。改 `index.js` 两处副本都要同步，只改一处重启后仍跑旧代码。

## 验收条件

1. 镜像页响应无 `Content-Security-Policy`、无 `X-Frame-Options`；HTML 的 `content-type` 为 `text/html` 且无 `nosniff`。
2. 镜像页 HTML 中 `crossorigin` 与 `integrity` 属性均不存在，且不含主域之外的 CDN 绝对地址（全部改写为 `/__host/` 前缀）。
3. 镜像页 HTML 含选区桥标记 `dsh-webview-bridge` 与地址改写标记 `dsh-host-shim`；两份配置的注入参数各自正确（DeepSeek 填 `fe-static.deepseek.com` 精确宿主，千问填 `.qianwen.com` 后缀）。
4. 绝对形式请求目标（`GET http://host/path`）返回 400。
5. 非本站点声明的域走 `/__host/` 前缀返回 403（DeepSeek 端口上 `evil.example.com` 与 `www.qianwen.com` 都应被拒）。
6. 浏览器打开千问镜像页，正文出现站点首页内容而不是「页面丢失了」。
7. 浏览器打开 DeepSeek 镜像页，`woff2`、`.wasm`、`manifest.json` 请求全部 200 且 URL 带 `/__host/` 前缀，`Network.loadingFailed` 为 0。
8. 用户真机：切到千问 → 登录 → 对话流式回复 → 选中文字 → 引用 → 输入框草稿尾部出现 fence 包裹的引用块且光标在末尾 → 手动发送后会话出现该引用块。
9. 用户真机：输入框已有文字与 @引用 chip 时追加引用，既有文字与 chip 保留、引用块落在尾部。
10. 浏览器打开千问镜像页，在登录弹窗填手机号、勾选协议、点「获取验证码」并同意合规提示后，`sendSms.do` 返回 `success:true`（`status:0`），页面显示「短信验证码已发送」——即表单体里的镜像前缀已被还原。
11. 用户真机（原生模式）：右栏加载的是官网本体（guest `getURL()` 为 `https://www.qianwen.com/` 一类真实地址），千问短信登录点「登录」后真正进入对话页。
12. 无 `dshDesktop.browser` 的环境（Web 版 DSH）：面板显示「原生网页视图不可用」并可一键切到镜像；localStorage 存过原生时也自动降级，不抛错。
13. 首次打开（localStorage 无该站点模式记录）：三站都加载镜像 iframe；在某站点手动换模式后重开，该站点保持手动选择，其它站点仍是镜像。
14. 用户真机（镜像模式）：千问登录弹窗填手机号 + 验证码点「登录」后，右栏内自动刷新成登录态（右上角「登录」消失），工具栏 host 仍是 `127.0.0.1:18081`，全程没有弹出系统浏览器窗口，也没有出现站点自己的「页面丢失了」弹窗；重启 DSH 后仍是登录态。
15. `node tools/mirror-redirect-test.mjs` 11/11 通过；`node tools/mode-resolution-test.mjs` 11/11 通过；`node tools/qwen-redirect-landing-probe.mjs` 判定「落点符合预期」且退出码 0；`node tools/login-notify-timing-test.mjs 600` 三项断言全过。
16. 用户真机（镜像模式）：千问登录成功后登录弹窗很快消失（不再固定等约 2.5 秒），且刷新出来的是登录态而不是未登录态。
17. `node tools/login-notify-timing-test.mjs 600`、`… 3000`、`… 0` 三场景全过；该测试必须是三层结构（宿主 → 镜像页 → 登录帧），镜像页作顶层文档会掩盖接收侧缺陷。
18. `node tools/dark-theme-select-test.mjs` 在浅色与深色两套主题下都通过：option 背景 alpha=1、option 与 select 文字对比度 ≥ 4.5:1、`color-scheme` 与主题匹配。
19. 用户真机（深色主题）：展开工具栏的站点选择器与模式选择器，每一行选项文字都清晰可读，不再出现白底白字。
20. `node tools/unsafe-env-mark-test.mjs` 21 项全过：只有 deepseek 配了预置标记、shim 写入早于其它逻辑、镜像模式下页面首次读值即为已读、千问不被误写。
21. `node tools/unsafe-env-mark-e2e.mjs http://127.0.0.1:18085/`（先起 `run-host.mjs`）在第三方 iframe 上下文下通过：镜像页 localStorage 的 `closeUnsafeEnvWarn` 为 `{"value":true,"__version":"0"}`，页面无「使用环境异常」，登录界面正常渲染。
22. 用户真机：镜像与原生两种模式下打开 DeepSeek 都不再出现「使用环境异常」；网络面板里请求头 UA 仍是带 `Electron/` 的原样值（未改标识）。
23. `node tools/mirror-port-test.mjs` 13 项全过：两份站点表端口一致且互不相同、每个默认端口在本机真实 `listen` 成功、端口既不落在系统 TCP 预留段内也不落在动态端口段内。
24. 用户真机：重启 DSH 后右栏不再出现「网页服务没有在运行」，`http://127.0.0.1:18080/__whoami`（千问为 18081、Kimi 为 18082）返回 `plugin` 为 `dsh-webview-quote`，三站镜像页正常加载。
25. `node tools/run-tests.mjs`（即 `npm test`）退出码 0：镜像端口、模式解析、回跳改写、cookie 归一四个套件全过，其余按需要浏览器/真实站点列为 skipped。
26. `npm pack --dry-run` 只含 LICENSE、README.md、client.js、cordis.patch.yml、index.js、package.json、sites.js，不含 `tools/` 与 `docs/`。
27. `package.json` 声明 `dsh.bundle.patch`；市集条目 `yt-x__dsh-webview-quote.yml` 的 `url` 与仓库地址一致、`category` 取允许值、`description.en` 单行且以句号结尾。
28. `node tools/plugin-manifest-test.mjs` 全过：包名、client 模块 id、bundle patch 插入名三者一致，`dsh.bundle.patch` 与 `exports['./client']` 在位。
29. `node tools/client-sites-parity-test.mjs` 全过：`client.js` 的站点表与 `sites.js` 完全同步，且不存在第二份手抄副本。
30. `node tools/proxy-unit-test.mjs`、`node tools/shim-build-test.mjs`、`node tools/theme-token-test.mjs` 全过：路由白名单与改写边界、shim 占位符缺失必须报错、CSS 只引用真实令牌。
31. 拆分后运行时等价：临时 host（`WEBVIEW_QUOTE_PORT_DEEPSEEK=18090`）的 `/__whoami` 返回 `plugin=dsh-webview-quote` 与 `version`，`GET /` 返回 200 且 HTML 含 `data-dsh-host-shim` 与 `data-dsh-bridge`。
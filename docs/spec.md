# 当前规格 — free-ai-chat-pane

DSH 右栏插件：把 **DeepSeek 网页版 / 通义千问 / Kimi** 的网页装进右侧栏，选中文字后以带来源的引用块追加到当前会话输入框，不自动发送。

本文件只写**现在承诺什么、边界在哪、怎么判**。为什么这么定、否掉了什么，在根 `decisions/` 与各轮 `changes/`；能用测试守住的细节不复述，直接跑 `node tools/run-tests.mjs`。

## 站点

| 站点 | 本地端口 | 登录方式 | 状态 |
|---|---|---|---|
| DeepSeek 网页版 | 18080 | 短信验证码 / 密码 | 可用 |
| 通义千问 | 18081 | 阿里云账号 + 短信验证码 | 可用 |
| Kimi | 18082 | 手机号 + 验证码 | 可用 |

端口只服务镜像模式；原生模式直连官网，不经本机端口。

每个站点独占一个端口，iframe 地址是 `http://127.0.0.1:<端口>/`，路径保持干净——站点前端读到的 `pathname` 是 `/`，客户端路由按原生语义工作。不要改成「单端口 + `/__site/<id>/` 前缀」：浏览器地址栏会带上前缀，站点路由表里没有它，会渲染自己的 404。

**默认端口必须在系统动态端口段（1024–15000）之上**：Hyper-V / WinNAT 会整段预留动态段端口，落在里面的绑定直接 `EACCES`。判据是 `tools/mirror-port-test.mjs`（解析 `netsh` 预留段与动态段 + 真实 `listen`）。

## 承诺的行为

| 行为 | 判定 |
|---|---|
| 右栏出现「网页引用」页签 | 打开会话 → 右侧 Sidebar 可见入口 |
| 工具栏可切站点与承载模式 | 选择按站点存 localStorage（`<workspace>:mode:<siteId>`），重启保持 |
| 默认镜像 | 三站首开都走镜像（登录态跨重启）；原生是内存分区，重开要重登 |
| 原生模式加载官网本体 | guest `getURL()` 是真实站点地址，可登录可对话 |
| 原生不可用时明确降级 | 无 `dshDesktop.browser` 时显示占位与一键切镜像 |
| 镜像页正常显示 | 渲染登录页或对话页，无白屏、无站点自身 404 |
| 镜像登录即时生效 | 登录成功 → 父页刷新 → 已登录，无固定等待 |
| 镜像登录跨重启保留 | 重启后仍是登录态 |
| 选中文字显示计数 | 拖动选中 → 工具栏「已选中 N 字」 |
| 一键追加引用 | 引用块进草稿尾部，不自动发送；既有文字与 chip 保留 |
| 引用块带来源 | `> [引用 · 网页版 · 标题 · URL]` + fence 包裹正文；镜像 URL 改写回真实域 |
| 反代未就绪不白屏 | 显示原因与重试；端口被他人占用时明确说明 |
| 工具栏在深浅主题可读 | 下拉弹层逐项对比度 ≥ 4.5:1，`color-scheme` 跟主题 |
| DeepSeek 不弹「使用环境异常」 | 预置站点已读标记；UA 与上报字段不动 |

## 边界（不做）

- 不自动抓「最后一条回复」，只引用用户选中的内容。
- 镜像模式不支持 DeepSeek 微信扫码登录：`redirect_uri` 域名不在白名单，且回调由**手机端**发起，`127.0.0.1` 在手机上是手机自己。详见 `changes/005-wechat-login-infeasible/`。
- 不支持 DeepSeek 的 Apple 登录（镜像下 `appleRedirectURI` 硬编码站点域）。
- 千问镜像模式只承诺短信验证码登录（passport 有 `returnUrl` 白名单）；原生不受限。
- 不代理站点自身域之外的域（不碰 `login.taobao.com` 等）。
- 不做 hosts 劫持 + 本地证书这类系统级改造。
- 不做剪贴板引用：DSH preload 无剪贴板桥，`clipboard.readText()` 必被拒（`changes/009-remove-clipboard-button/`）。
- 不向被访问页面注入 Electron / Node 能力。
- 引用块来源 URL 需要在该站点登录同一账号才能打开——它是归因，不是免登录直链（`decisions/2026-10-23-quote-source-url-weak-provenance.md`）。
- 不修改 DSH 发布产物，不申请比 `sidebar-browser` 更宽的桌面桥能力。

## 镜像改写的四条硬约束

改 `src/proxy/` 前先读这一节；每条的判据都是测试，不是本文。

1. **三件剥离**：`Content-Security-Policy`、`X-Frame-Options`、`crossorigin`+`integrity`（后两者必须同时剥，否则 SRI 拦脚本）。
2. **Cookie 归一**：去 `Domain`，其余一律 `SameSite=None; Secure`。镜像页在 DSH 里是第三方上下文，`Lax`/`Strict`/缺省连存储都被拒。判据 `set-cookie-test`。
3. **表单 POST 前缀还原**：`application/x-www-form-urlencoded` 体内的 `/__host/<host>/` 还原成 `https://<host>/`（Havana 登录把 `returnUrl` 放体内做域名白名单）。其它请求体不动。
4. **登录回跳**：把登录页的 `redirectType` 改成 `iframeRedirect`、JSON 回跳字段改回镜像前缀、主域根落 `/` 保住 `bizPassParams`、通知父页刷新。四件事缺一＝登录不成功。来龙去脉见 `changes/013-qianwen-mirror-login/`。

非 HTML 响应一律原样透传不缓冲（SSE 依赖这一点）。

## 原生控件配色

`<select>` 弹出层由渲染器绘制，底色取 option 自己的背景、文字色默认继承——不显式给就会白底白字。底色与文字色都必须是**核实存在**的 DSH 主题令牌（`--dsw-alias-bg-layer-2`、`--dsw-alias-label-primary`、`--dsw-alias-border-l2`、`--dsw-alias-interactive-bg-hover`），`color-scheme` 随主题声明。判据：`theme-token-test`（令牌名单）+ `dark-theme-select-test`（对比度）。

## 分发与安装

包名 `dsh-webview-quote`，MIT，源码 `https://github.com/yt-x/dsh-webview-quote`。安装 `dsh plugin --profile <profile> add dsh-webview-quote`（npm）或 `… add github:yt-x/dsh-webview-quote`（源码）。

`package.json` 必须声明 `dsh.bundle`（市集 CI 用这一项判断可装）；`files` 只含运行时文件，测试与内部文档不随包分发。`npm test` 是离线入口，需要 Chrome 或真连站点的套件显式列 skipped。

公开仓库由 `tools/sync-public.ps1` 按白名单同步，内部工作流产物不进公开仓库。

## 接口与产物

| 产物 | 位置 |
|---|---|
| host 装配（起停 / 端口 / 导出） | `index.js` |
| 代理路由与主机白名单 | `src/proxy/routes.js` |
| 响应体改写（剥属性 / 绝对地址 / 注入 / 回跳 / cookie） | `src/proxy/rewrite.js` |
| 单站点监听与转发 | `src/proxy/server.js` |
| 站点表与逐站点策略（唯一事实源） | `sites.js` |
| client 半区（tab / 正文 / 模式 / 原生 guest / 引用投递） | `client.js` |
| 客户端站点表生成器 | `tools/gen-client-sites.mjs` |
| 插件行声明 | `cordis.patch.yml` |

运行时约定：

- `/__whoami` 返回 `{"ok":true,"plugin":"dsh-webview-quote","version":"<package.json>","site":{…}}`，client 用它区分自己的代理、陌生进程与端口串站。`version` 由 `package.json` 派生，没有手写版本串。
- 端口可用 `WEBVIEW_QUOTE_PORT_<SITEID>` 覆盖。
- 投递路径：`ctx.sessions.scope(sessionId).get('conversation').input.shell(sessionId)` → 读 `draftSnapshot` → `actions.setDraft` + `persistDraft()`。`send(text)` 是立即发送，追加不能用。

## 验收条件

**自动**（`node tools/run-tests.mjs`，9 套件；逐套件项数见 `tools/README.md`）：

1. 站点表两份一致、端口 ≥15000 且不落预留段/动态段。
2. 客户端站点表由 `sites.js` 生成，无手抄副本。
3. 清单一致：包名 = client 模块 id = bundle patch 插入名；`dsh.bundle.patch` 与 `./client` 在位。
4. 代理：绝对形式请求 400；非本站域经 `/__host/` 返回 403；路由与改写边界。
5. shim 四个占位符必须被填满，缺一个报错。
6. CSS 只引用真实主题令牌。
7. `Set-Cookie` 归一幂等；回跳字段改写边界。
8. `npm pack --dry-run` 只含运行时文件。

**真机**（脚本代替不了，需人工确认）：

1. 三站镜像页加载正常、可登录、可对话；重启后仍是登录态。
2. 千问登录成功后弹窗快速消失，且刷新出的是登录态。
3. 原生模式加载官网本体、可登录；无桥环境下占位与降级正确。
4. 引用追加：草稿尾部出现 fence 块，既有文字与 chip 保留。
5. 深色主题下两个选择器逐行可读。
6. 重启后 `/__whoami` 的 `version` 与 `package.json` 一致。

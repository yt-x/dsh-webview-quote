# 探针工具清单

一次性勘查脚本用完即删；留下的都是**可复现某条结论**的。每条写清它能证明什么、怎么跑。

通用约定：`node` 必须用绝对路径 `D:\software\node_js\node.exe`（PATH 上的 `node` 是 DSH 的 shim）；Chrome 在 `C:\Program Files\Google\Chrome\Application\chrome.exe`；CDP 类探针自带临时 `user-data-dir`，不碰你的真实浏览器配置。

## 契约勘查

| 脚本 | 证明什么 | 跑法 |
|---|---|---|
| `asar-contract.mjs` | DSH Desktop 侧栏浏览器的内部契约还在：主帧暴露 `dshDesktop.browser`、`will-attach-webview` 只放行一种启动组合、guest 导航白名单、`<webview>` 元素配方与尺寸样式、主窗口对顶层导航的拦截。**升级 DSH 后先跑它**，9 节断言全绿才说明原生模式的前提没变 | `node tools/asar-contract.mjs`；`--dump "<锚点串>"` 打印源码片段 |

## 反代与页面承载（镜像模式）

| 脚本 | 证明什么 | 跑法 |
|---|---|---|
| `proxy.mjs` | 独立跑一份反代（不依赖 DSH 进程），验 SSRF 拒绝、桥注入、API 透传 | `node tools/proxy.mjs`（默认 18080，改 `WEBVIEW_QUOTE_PORT`） |
| `run-host.mjs` | 用假 ctx 调 `apply(ctx)` 起三站点端口，验 host 半区改动 | `node tools/run-host.mjs`（`WEBVIEW_QUOTE_PORT_<ID>` 覆盖端口） |
| `cdp-probe.mjs` | 无头浏览器打开镜像页，抓控制台、网络失败、正文与 `contentType`——「字节正确 ≠ 渲染正确」的验收手段 | `node tools/cdp-probe.mjs "http://127.0.0.1:18080/" 16000` |
| `wrapper.mjs` | 包一层启动脚本，便于把探针挂到固定端口 | 见文件头 |
| `qwen-probe.mjs` / `qwen-shim.js` | 千问多子域转发与 fetch/XHR shim 的最小复现 | 见文件头 |
| `observe-qianwen.mjs` / `diag-qianwen.mjs` | 千问页面渲染观测与诊断（找站点自己的错误页文案） | 见文件头 |

## 千问登录链路

| 脚本 | 证明什么 | 跑法 |
|---|---|---|
| `qwen-passport-probe.mjs` | 完整走「开镜像 → 开登录弹窗 → 填号 → 勾协议 → 取验证码」，抓 `sendSms.do` 的真实请求体与响应 | `node tools/qwen-passport-probe.mjs`（会真发短信） |
| `qwen-real-compare.mjs` | 在**真站**上抓同一请求做对照，抓到即 `abort`，不发短信。用来定位「镜像与真站究竟差哪个字段」 | `node tools/qwen-real-compare.mjs`（不发短信） |
| `qwen-fix-test.mjs` | 定点验证修法：在镜像会话里拦截 `sendSms` 改写后放行，看页面是否显示「短信验证码已发送」。两种改法（删字段 / 还原域名）都可 | `node tools/qwen-fix-test.mjs`（会真发短信） |
| `qwen-iframe-redirect-probe.mjs` | 把登录页 `redirectType` 手工换成 `iframeRedirect` 后走完整登录，验证该模式确实只导航 iframe 自己、不触发顶层守卫 | `node tools/qwen-iframe-redirect-probe.mjs`（会真发短信） |
| `qwen-mirror-login-e2e.mjs` | 端到端验收：开镜像 → 登录 → 填码 → 观察 iframe 回跳地址与父页刷新，确认顶层始终停在 `127.0.0.1:<端口>` | `node tools/qwen-mirror-login-e2e.mjs [地址] [手机号] [验证码文件] [等待秒数]`（会真发短信） |
| `qwen-login-submit-probe.mjs` | 填号+假验证码点登录，抓登录类请求与响应，并抽取登录页脚本里的回跳逻辑 | `node tools/qwen-login-submit-probe.mjs`（不发短信） |
| `qwen-havana-src.mjs` / `qwen-passport-src.mjs` | 抓 Havana 登录脚本落盘并 grep，定位 `handleLoginResult`、`getSafeUrl`、`redirectAction` 的原文 | `node tools/qwen-havana-src.mjs` |
| `qwen-parent-login-grep.mjs` | 查千问主站如何消费 passport iframe 的 `loginResult`，判断「改走 postMessage」是否可行 | `node tools/qwen-parent-login-grep.mjs` |

## 导航与回跳（排障证据：为什么页面层拦不住顶层跳转）

| 脚本 | 证明什么 | 跑法 |
|---|---|---|
| `qwen-nav-translate-probe.mjs` | 纯 Chrome 下跨源 iframe 里 `top.location.href=` **能**导航父页——证明 DSH 里失败不是浏览器限制 | `node tools/qwen-nav-translate-probe.mjs` |
| `qwen-nav-shadow-probe.mjs` | `Object.defineProperty(window,'top')` 抛 `Cannot redefine property: top`，而 `parent` 可以遮蔽——证明「注入脚本拦 top」这条路走不通 | `node tools/qwen-nav-shadow-probe.mjs` |
| `qwen-loc-hook-probe.mjs` | `location.href` 的 setter 同样不可重定义——第二条被否掉的拦截路线 | `node tools/qwen-loc-hook-probe.mjs` |
| `qwen-iframe-probe.mjs` | 跨源 iframe 里的 Cookie 可见性与 `top` 导航行为 | `node tools/qwen-iframe-probe.mjs` |

## 逻辑自测

| 脚本 | 证明什么 | 跑法 |
|---|---|---|
| `mode-resolution-test.mjs` | 承载模式的解析规则：站点默认值、按站点记忆、无桥降级、旧全局键兜底、新键优先。直接从 `client.js` 解析 `SITES` 的 `defaultMode`，避免测试与实现各写一份站点表 | `node tools/mode-resolution-test.mjs`（0=全过） |
| `mirror-redirect-test.mjs` | 登录类 JSON 响应里的回跳字段改写边界：主域根 → 镜像根带查询、主域非根仍走镜像前缀、子域保留路径查询、子域裸域补斜杠、外域不动、已镜像不重复改、无 hostSuffix 的站点不改写 | `node tools/mirror-redirect-test.mjs`（0=全过） |
| `qwen-redirect-landing-probe.mjs` | 登录回跳落点：镜像根带 `bizPassParams` 可服务且返回站点页面、host shim 已注入、遗留的 `/__login-done` 已 404 | `node tools/qwen-redirect-landing-probe.mjs [地址]`（0=符合预期，**不消耗短信**） |
| `set-cookie-test.mjs` | `Set-Cookie` 归一规则：去 Domain、Lax/Strict/缺省一律改成 `SameSite=None`、缺 `Secure` 时补上、`__Host-` 前缀仍合法、其余属性保留、多条逐条改、非数组原样、幂等 | `node tools/set-cookie-test.mjs`（0=全过） |
| `lax-cookie-threeparty-probe.mjs` | 浏览器对第三方 cookie 的硬约束：同一页面作顶层文档时发出 `lax,noneSecure,noAttr`，嵌进跨站 iframe 后只发出 `noneSecure`；并证明 `SameSite=None; Secure` 在 `http://127.0.0.1` 上可用 | `node tools/lax-cookie-threeparty-probe.mjs`（自起 4500/4501 两个本地服务，不碰站点） |
| `login-notify-timing-test.mjs` | 登录完成通知时机：**三层同构**（宿主 `localhost` 跨站嵌镜像页 `127.0.0.1`，镜像页再嵌登录帧）；断言镜像页被重载、重载不早于交接完成、明显早于旧的 2500ms；慢交接时要求等交接完成才重载 | `node tools/login-notify-timing-test.mjs [交接毫秒]`（默认 600；`3000` 测慢交接，`0` 测无交接） |
| `login-reload-loop-test.mjs` | 登录完成后的重载循环：同构三层下观察 5 秒，镜像页加载次数不得超 3 次（去重靠 `RELOAD_WINDOW`，早期「设标记/加载时清标记」写法会连刷 8 次） | `node tools/login-reload-loop-test.mjs`（0=无循环） |
| `qwen-login-handover-probe.mjs` | 用假 `bizPassParams` 观察回跳页网络时序。**局限**：假票据不触发真实交接，落点页没有 API 交换，只能证明请求序列结构，不能替代真实短信 e2e | `node tools/qwen-login-handover-probe.mjs` |
| `dark-theme-select-test.mjs` | 工具栏原生控件的主题可读性：从 `client.js` 抽出 CSS 模板串，注入 DSH 浅/深两套真实主题变量，算 option 与 select 的文字对比度（要求 ≥4.5:1）、option 背景必须不透明、`color-scheme` 与主题匹配。改前深色下报 `alpha=0` | `node tools/dark-theme-select-test.mjs`（0=全过） |
| `run-tests.mjs` | `npm test` 的离线入口：跑端口、模式解析、回跳改写、cookie 归一四个套件；需要 Chrome 或真连站点的套件显式列为 skipped | `node tools/run-tests.mjs`（0=全过） |
| `check-market-entry.mjs` | 按 awesome-dsh-plugin 的 CI 规则自查投稿条目：slug、category 取值、`description.en` 单行带句号、无 `: `、无注释行 | `node tools/check-market-entry.mjs changes/019-market-release/entry.yml`（0=通过） |
| `plugin-manifest-test.mjs` | 插件清单一致性：包名 / client 模块 id / bundle patch 插入名三者必须相同，`dsh.bundle.patch` 与 `./client` 导出在位 | `node tools/plugin-manifest-test.mjs`（0=全过） |
| `client-sites-parity-test.mjs` | 客户端站点表必须由 `sites.js` 生成：生成块同步、只声明一次、无硬编码 `PREMARK_RAW` | `node tools/client-sites-parity-test.mjs` |
| `gen-client-sites.mjs` | 生成器本体：从 `sites.js` 渲染 `client.js` 的站点表。改站点配置后跑 `node tools/gen-client-sites.mjs` | — |
| `proxy-unit-test.mjs` | 代理内部纯函数：路由与主机白名单、绝对地址改写、剥 crossorigin/integrity、注入点、表单体还原、回跳字段 | `node tools/proxy-unit-test.mjs` |
| `shim-build-test.mjs` | shim 占位符必须被填满：四个占位符各只声明一次、缺占位符或缺取值都抛错 | `node tools/shim-build-test.mjs` |
| `theme-token-test.mjs` | CSS 只引用真实存在的 DSH 主题令牌；`--dsw-alias-border-subtle` / `--dsw-alias-bg-hover` 不得回潮 | `node tools/theme-token-test.mjs` || `spec-site-table-test.mjs` | 规格 `## 站点` 表格与 `sites.js` 一致：端口集合、行数、各站对应行都要对上。加站点漏改规格会红（负例已验证：删一行、改错端口都失败） | `node tools/spec-site-table-test.mjs` |
| `mirror-port-test.mjs` | 镜像端口可用性：两份站点表端口一致且互不相同、每个默认端口不落在系统 TCP 预留段与动态端口段内（解析 `netsh`）、并真实 `listen` 一次。曾因 4399–4401 落进 Windows 预留段 4383–4482 而使三站全起不来 | `node tools/mirror-port-test.mjs`（0=全过；非 Windows 跳过系统段检查） |
| `deepseek-unsafe-env-probe.mjs` | 「使用环境异常」弹窗的触发判据：只改 UA 一个变量，带 `Electron/` 令牌就弹、纯 Chrome 不弹；并证明 DSH guest 里 `window.process` 为 `undefined`（实际只靠 UA 命中） | `node tools/deepseek-unsafe-env-probe.mjs [地址] [毫秒]`（0=符合预期；会真连站点） |
| `unsafe-env-mark-test.mjs` | 预置「已读」标记的三块：站点配置只落 deepseek、shim 填值且写入早于其它逻辑、镜像模式下页面首次读值即已读（千问用独立端口验不被误写）、原生路径的守卫与重载顺序（读 `client.js` 源码断言） | `node tools/unsafe-env-mark-test.mjs`（0=全过，21 项） |
| `unsafe-env-mark-e2e.mjs` | 真镜像 + 跨站 iframe 上下文下标记确实落库、弹窗不出现、登录界面正常。**注意**跨站 iframe 是独立 OOPIF target，`Page.getFrameTree` 看不到，必须按 `Target.getTargets` 取 | 先 `WEBVIEW_QUOTE_PORT_DEEPSEEK=18085 node tools/run-host.mjs`，再 `node tools/unsafe-env-mark-e2e.mjs http://127.0.0.1:18085/` |

## cookie 与承载

| 脚本 | 证明什么 | 跑法 |
|---|---|---|
| `mirror-cookie-threeparty-probe.mjs` | 真镜像下发的 cookie 在跨站 iframe 里是否真落库：列出镜像源下所有 cookie 的 `sameSite`/`secure`，统计 `None+Secure` 与 `Lax/Strict` 条数 | 先 `node tools/run-host.mjs`（`WEBVIEW_QUOTE_PORT_QIANWEN=18085`），再 `node tools/mirror-cookie-threeparty-probe.mjs http://127.0.0.1:18085/` |

## 站点专项

| 脚本 | 证明什么 |
|---|---|
| `kimi-probe.mjs` / `kimi-login-probe.mjs` / `kimi-tabs-probe.mjs` | Kimi 零改写接入的页面结构、登录面板形态（只有手机号 + 企业 SSO）、tab 结构 |
| `qwen-login-probe.mjs` / `qwen-login-inspect.mjs` | 千问登录面板的早期勘查（登录方式枚举） |

## 已知会真发短信的脚本

`qwen-passport-probe.mjs`、`qwen-fix-test.mjs`、`qwen-iframe-redirect-probe.mjs`、`qwen-mirror-login-e2e.mjs`。跑之前先确认手机号，跑完统计条数。其余登录链路探针都用假验证码或拦截后 abort，不发短信。


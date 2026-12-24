# IceTV 项目约束

给 AI 编码助手读的项目专属规则。只写本项目里**改错了不会报错、会静默出问题**的约束；通用工程规范不在此重复，实现细节看代码，改动历史看 git log。

## 按改动范围先读

| 改动涉及                                         | 先读                                     |
| ------------------------------------------------ | ---------------------------------------- |
| 存储层、配置写入、用户权限、邀请码、新增表       | [数据与存储](docs/data-storage.md)       |
| 评价、收藏库、观看状态、个人主页、关注、卡片菜单 | [评价与收藏](docs/reviews-favorites.md)  |
| 消息、追更、关注动态                             | [消息与追更](docs/messages-tracking.md)  |
| 搜索、源站接入、源站健康与探测、逐集解析         | [源站与搜索](docs/sources-search.md)     |
| 点播 / 直播播放、换源、分片缓存、弹幕、去广告    | [播放](docs/playback.md)                 |
| 页面、组件、样式、后台界面                       | [前端界面](docs/frontend.md)             |
| 部署、环境变量、缓存与回源预算、定时任务         | [部署](docs/deployment.md)               |
| 性能相关改动                                     | [性能验证](docs/performance-baseline.md) |
| 打 tag、发版                                     | [发布](docs/release.md)                  |

## 框架版本

- Next、React、播放器等依赖的版本以 `package.json` 与 `pnpm-lock.yaml` 为准，API 可能与训练记忆不同。写 Next 相关代码前先查 `node_modules/next/dist/docs/`（随安装版本分发），类型以本地 `.d.ts` 为准；Context7 等外部文档可能返回 canary 版，使用前核对版本。
- 易误写处：`cookies()` / `headers()` / `params` / `searchParams` 是异步；请求拦截在 `src/proxy.ts`（不是 `middleware`）；开发用 Turbopack、生产构建用 webpack，两边都要能跑。

## 配置读写

统一入口 `src/lib/config.ts`。三个读取函数不可混用：

| 函数                 | 返回         | 用途                        |
| -------------------- | ------------ | --------------------------- |
| `getConfigForRead()` | 冻结、带缓存 | 纯读路径                    |
| `getConfigFresh()`   | 冻结、跳缓存 | 后台面板等必须看到最新写入  |
| `getConfig()`        | 可写克隆     | 要修改，改完 `saveConfig()` |

- 写路径**必须先 `invalidateConfigCache()` 再 `getConfig()`**，否则拿到 TTL 缓存里的旧版本，`saveConfig()` 撞版本冲突。
- 原地修改 `getConfig()` 返回的对象再保存；版本号绑定在对象身份上，展开或克隆后保存会绕过冲突检测。
- `getConfigFresh()` 的结果**绝不能喂给写路径**。它 `deepFreeze` 的是共享缓存对象本身，不是副本。
- `saveConfig()` 可能抛 `ConfigConflictError`（应用层乐观锁）。捕获后重试前要重新失效缓存。
- 用户权限、邀请码、订阅状态、直播频道数已迁出配置 JSON，真相源见 [数据与存储](docs/data-storage.md)。

## 鉴权与访问边界

- 入口 `src/lib/api-auth.ts`。Guard 三档：`requireActiveUser`（任意登录用户）、`requireAdmin`（admin + owner）、`requireOwner`。
- Cookie 与登录签名统一走 `src/lib/signing-secret.server.ts`，会话签名与校验仅使用 `AUTH_SECRET`。会话可撤销依赖 Guard 查库比对会话密钥，只验签不算登录校验，见 [登录会话](docs/data-storage.md#登录会话)。
- 根布局经 `src/lib/auth-session.server.ts` 校验后把初始会话注入 `AuthProvider`，客户端统一用 `useAuthSession()` 消费。`/api/auth/session` 只用于显式重新验证，首次渲染与普通路由切换不调用。登录态失效派发 `AUTH_SESSION_LOST_EVENT`，由 `AuthProvider` 统一处理。
- 受保护路由在对应 `layout.tsx` 挂 `AuthenticatedRoute`，确保门禁先于 `loading.tsx` 和页面内 `Suspense`。
- 游客点受保护入口时先进目标页展示统一登录提示，**不在入口组件直接跳 `/login`**。
- 前端拦截不算防线，服务端仍需对应 Guard。代理模式、播放路由统计等辅助接口同属登录后能力。公开能力仅限：首页、分类、版本信息、登录注册、受限封面缓存、TMDB 横图中转（固定图床、尺寸与文件名白名单）、Bangumi 日历（固定地址的共享缓存）、设为游客可见的片单详情与片单广场（仅游客可见等级，见 [评价与收藏](docs/reviews-favorites.md#片单)）、本人设为游客可见的个人主页与其公开年度报告（见 [游客可见的主页](docs/reviews-favorites.md#游客可见的主页)）。

## 外部请求与客户端 IP

- **不要直接 `fetch` 未经校验的外部输入 URL**。复用 `authorizeProxyRequest()`、`fetchWithUrlGuard()`、`validateProxyUrlForRequest()`（签名 `src/lib/proxy-auth.ts`，校验 `src/lib/url-guard.ts`）；独立 URL 校验须传入当前调用方的 `signal` 与请求预算，共享 loader 的信号边界见[回源预算](docs/deployment.md#回源预算)。
- 普通服务端回源复用 `fetchUpstream()` / `fetchWithUrlGuard()`，它们会申请数据库共享资源额度。得到的响应体必须消费或取消，连接租约不会在响应头到达时释放。外部正文用 `readJsonLimited()` / `readTextLimited()` / `readArrayBufferLimited()`（`src/lib/proxy-response-limits.ts`）限字节读取，不直接 `.json()` / `.text()`。
- `getClientIp()` 在 `TRUSTED_PROXY_COUNT` 为 0（默认）时依次取 `cf-connecting-ip`、`x-real-ip`、`x-forwarded-for` 第一段，均可由客户端伪造。反代后不设该变量，注册限流可被绕过。
- `FixedWindowRateLimiter` 是进程内 `Map`，每实例独立计数。多实例或 Vercel 部署时实际放行量按实例数翻倍。

## 目录归属

- 只被一个业务域使用的代码放 `src/features/<domain>/`，被两个及以上复用才上提。
- `page.tsx`、`route.ts` 优先做装配，不堆业务细节。
- 跨目录导入（含动态 import）统一走 `@/...`，同目录内可用相对路径；测试文件可相对导入被测模块。

## 界面硬约束

其余界面规范见 [前端界面](docs/frontend.md)。原生 `<select>`、`max-*` 变体、`animate-pulse` / `animate-spin`、`backdrop-blur` 由 ESLint（`eslint.config.mjs`）报错拦截。

- 简繁转换只在显示边界进行，业务状态与自定义组件 props 保持原值；语言切换整页刷新，升级 Next 须重验 JSX 运行时与请求 ALS，见 [简繁显示](docs/frontend.md#简繁显示)。
- `tailwind.config.ts` 含 raw 断点（`split`），Tailwind 因此**不生成 `max-sm:` / `max-md:` 等 `max-*` 变体**，写了也静默无效。窄屏样式写成基础类加 `sm:` / `md:` 覆盖，窄屏横屏用 `phone-landscape:`。
- `@tailwindcss/forms` 按控件类型给原生 input / select / textarea 加边框、内边距和背景（select 另有背景箭头）。自定义样式的控件须显式 `border-0`、重置 padding、`focus:ring-0`（select 再加 `bg-none`），否则浅色模式出现灰框或文字被裁切。用 `ring-inset` 做描边的控件聚焦时同时写 `focus:ring-inset`，插件的聚焦样式优先级更高，会把内描边改回外描边，在滚动容器边缘被裁掉。下拉统一用 `src/components/Select.tsx`，不写原生 `<select>`。
- 页面滚动必须由文档承担：`html` / `body` 不设固定高度，`body` 横向裁切用 `overflow-x: clip`（见 `src/app/globals.css`）。让 `body` 成为一屏高的内部滚动容器后，手机浏览器地址栏不再收起，页面底部约一个地址栏高度的内容滚不到，桌面模拟器无法复现。
- 页面滚动可能发生在 `window`、`documentElement` 或 `body` 上，监听或回顶统一用 `src/hooks/usePageScroll.ts`，只监听其中一处会静默失效。需要捕获任意容器滚动的虚拟列表、无限加载可在 `document` 上用捕获监听。换页滚动位置由根布局的 `PageScrollRestorer` 接管（新页面回顶、前进后退恢复），不要在页面里另写换页回顶。
- 加载反馈与骨架有统一入口，骨架与真实组件共用布局常量，不手写 `animate-pulse` / `animate-spin` 或像素高度，见 [前端界面](docs/frontend.md#加载反馈与骨架)。
- 本站数据的列表骨架条数跟随真实条数（快照、计数 cookie 或服务端同次渲染的轻量计数），已知为 0 时渲染空状态骨架；条数未知时转圈，不回退固定条数；固定默认条数仅限分类等总是满页的外部数据源列表；结果数未知的查找（搜索结果、后台关键词搜索）用 `SearchingState`；加载、查找与空状态统一走 `src/components/ListState.tsx`，同一槽位共用外层留白，切换时高度不变。新增或改造列表页时同次接入计数来源，见 [前端界面](docs/frontend.md#加载反馈与骨架)。

## 本地设置

- `localStorage` 只经 `src/lib/browser-storage.ts` 访问（ESLint 拦截直接访问），它统一处理服务端渲染、隐私模式与配额已满时的异常；写入返回是否成功，配额满时调用方可清理后重试。
- 业务代码不直接拼 key 与默认值，各类设置用对应 helper（均在 `src/lib/`）：布尔开关 `local-preference-toggles.ts`、其他偏好 `local-preferences.ts`、Douban `douban-source.ts`、播放器快捷键 `player-shortcuts.ts`、源播放统计 `source-playback-stats.ts`、源与作品近期失败记忆 `source-work-failures.ts`。新增设置先补 helper，再让设置面板和消费方接入。
- 主题的存储键、默认值与首屏主题脚本都在 `src/lib/theme-preference.ts`，脚本与 `ThemeProvider` 共用常量；新增主题取值时同步改脚本里的取值判断。

## 错误处理

- 包住 `cookies()` / `headers()` 等 Next 动态 API（含间接调用）的 catch 必须先调用 `unstable_rethrow(error)`（`next/navigation`），再处理业务异常。
- 客户端严重错误走 `src/lib/client-error-reporting.ts`，根布局已挂 `ClientErrorReporter`。
- `error.tsx`、`global-error.tsx` 生产只展示通用提示，开发展示类型、信息、编号、堆栈。
- 业务可恢复错误返回明确文案，不要抛给全局错误边界。
- API 返回的 `error` 只放可展示信息；兜底 `catch` 不要把任意异常的 `message` 透传给客户端，敏感上下文只打服务端日志。
- 生产构建经 `next.config.js` 的 `removeConsole` 剥离 `console.log` / `info` / `debug`，生产需要留存的日志（审计、告警）用 `console.warn` / `console.error`。

## 测试

- 测试断言行为、数据与文档约定的不变量（如骨架与真实组件共用布局常量），不断言页面标题的完整列表与顺序、已移除的旧界面不存在等布局快照；改版式不应牵动无关测试。
- 需要 `crypto` 的测试调 `installCryptoPolyfill()`（`src/app/api/test-utils/crypto-polyfill.ts`）。jest 的 jsdom 与 node 环境都不提供全局 `crypto`，**只加 `@jest-environment node` 不够**。
- 需要 `Headers` / `Request` / `Response` 的路由测试调 `installWebPolyfills()`（同目录），它不含 crypto。
- `jest.setup.js` 把 `LOCAL_DB_PATH` 固定为 `:memory:`，防止测试写进开发库。新增测试不要覆盖成真实路径。
- `jest.mock` 工厂必须列出被测模块导入的每个符号，**漏一个会让路由静默 500**。
- `jest.setup.js` 默认 mock 回源与资源保护边界以隔离普通单测；资源限额集成测试必须 `jest.unmock('@/lib/upstream-resource-guard.server')`，并用 `installStreamPolyfills()` 安装真实流响应实现。
- `mysql-storage-contract.test.ts` 走 fake pool，不执行真 SQL，证明不了两侧谓词等价。`pnpm test:mysql` 启动一次性 MySQL 容器；普通 Jest 未配 `MYSQL_TEST_URL` 时会跳过真实 MySQL 用例，全绿不代表 MySQL 已验证。

## 验证

按**完整改动单元和风险**验证，不在每次编辑后重复全量执行。CI（`.github/workflows/quality.yml`）跑 `lint:strict`、`typecheck`、`test:ci`（串行）；本地全量用并行的 `pnpm test`，用例与 CI 相同，耗时约为串行的五分之一。

| 改动范围                                                        | 验证要求                                                                                                                             |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| 纯文档                                                          | 检查链接、命令与当前实现；无需跑应用测试或构建                                                                                       |
| 界面、组件与业务逻辑（含跨模块共享组件）                        | 改动文件 ESLint（跨模块用 `pnpm lint:strict`）、`pnpm typecheck`、`pnpm test --findRelatedTests <改动文件>`；UI 交互加浏览器实际操作 |
| 鉴权、数据写入、共享缓存、并发，或 Jest 配置与测试工具          | `pnpm lint:strict` → `pnpm typecheck` → `pnpm test`                                                                                  |
| 依赖，或影响编译与测试的配置（`next.config.js`、`tsconfig` 等） | 上述全量检查，加 `pnpm build`（`next/jest` 读取 `next.config.js`）                                                                   |
| 只影响样式产物的构建配置（如 `tailwind.config.ts`）             | `pnpm lint:strict`、`pnpm build`；Jest 不读取这类配置                                                                                |
| 发布                                                            | 复用该提交的 CI 结果，见[发布前提](docs/release.md#发布前提)                                                                         |

- `--findRelatedTests` 按导入关系选出所有直接或间接依赖改动文件的测试，共享组件改动不必为覆盖使用方而跑全量；删除或重命名文件时把引用方一并列入。影响范围不明确时按全量处理。仅后续文档变化时可复用代码验证结果。
- 中文变更加 `pnpm check:encoding`；MySQL 查询、事务或共享存储变更加 `pnpm test:mysql`；性能改动按 [性能验证](docs/performance-baseline.md) 选择场景。
- 测试输出完整保存（重定向到文件，或加 `--json --outputFile=<文件>`），从失败汇总定位用例，不只看末尾几行。失败时只重跑失败的测试文件；同一文件重跑 3 次仍不复现的按偶发失败处理，报告用例名与报错，不为确认而重跑全量。
- 提交钩子只检查暂存文件的 lint / 格式，CI 不跑 `check:encoding` 与 `test:mysql`。说明实际检查及未覆盖项，不把 skip 当通过。

## 文档

`docs/` 的索引与维护规则见 [docs/README.md](docs/README.md)。改动使文档中的约束失效时同次更新对应文档。

用户或部署者可感知的改动，同次提交更新 `CHANGELOG.md` 顶部的 `## [Unreleased]`：先判受众，只有站长、管理员或部署者能感知的一律写进 `Admin`，其余再按类型分 `Added` / `Changed` / `Fixed`；重要改动单列，细节改动并入已有的概括条目或省略，见 [发布](docs/release.md#发布说明)。

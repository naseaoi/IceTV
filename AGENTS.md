# IceTV 项目约束

给 AI 编码助手读的项目专属规则。只写本项目里**改错了不会报错、会静默出问题**的约束；通用工程规范不在此重复，实现细节看代码，改动历史看 git log。

## 按改动范围先读

| 改动涉及                                             | 先读                                          |
| ---------------------------------------------------- | --------------------------------------------- |
| 播放器外壳、全屏、竖屏沉浸、播放偏好、下载           | [播放器](docs/playback.md)                    |
| 私密观影室                                           | [私密观影室](docs/watch-party.md)             |
| 起播、卡顿与出错恢复、换源                           | [起播、容错与换源](docs/playback-recovery.md) |
| 线路测速与检测、流畅度统计                           | [线路检测](docs/playback-lines.md)            |
| 缓冲、分片缓存与预取、去广告                         | [分片缓存与去广告](docs/playback-segments.md) |
| 播放进度、观看历史与统计、完结卡片、观后信、观影等级 | [观看进度与历史](docs/watch-history.md)       |
| 直播                                                 | [直播](docs/live.md)                          |
| 弹幕                                                 | [弹幕](docs/danmaku.md)                       |
| 搜索                                                 | [搜索](docs/search.md)                        |
| 源站配置、订阅合并、源站分类、成人源                 | [源站配置与分类](docs/sources.md)             |
| 源站健康、评分、探测、线路统计                       | [源站健康与探测](docs/source-health.md)       |
| 特殊源站接入、逐集解析                               | [特殊源适配](docs/source-adapters.md)         |
| 存储层、配置持久化、新增表、共享缓存                 | [数据与存储](docs/data-storage.md)            |
| 用户权限、登录会话、邀请码、LinuxDo                  | [账号与权限](docs/accounts.md)                |
| 评价、收藏库、观看状态、个人主页、关注、片单         | [评价与收藏](docs/reviews-favorites.md)       |
| 消息中心、关注动态、通知                             | [消息中心](docs/messages.md)                  |
| 追更、更新提醒、元数据检查                           | [追更](docs/tracking.md)                      |
| 页面、组件、样式、本地设置、后台界面                 | [前端界面](docs/frontend.md)                  |
| 节日皮肤、主题色阶、节日装饰                         | [节日皮肤](docs/season-skin.md)               |
| 列表页、加载态、骨架、封面加载                       | [加载反馈与骨架](docs/loading-skeletons.md)   |
| 分类页、自定义分类                                   | [分类页](docs/category-page.md)               |
| 文案输出、简繁转换、升级 Next                        | [简繁显示](docs/chinese-variants.md)          |
| 服务端回源、代理池、缓存与回源预算、故障降级         | [回源与缓存](docs/upstream.md)                |
| 部署、环境变量、定时任务、网页内升级                 | [部署](docs/deployment.md)                    |
| 编写测试、浏览器验证                                 | [测试](docs/testing.md)                       |
| 性能相关改动                                         | [性能验证](docs/performance-baseline.md)      |
| 打 tag、发版                                         | [发布](docs/release.md)                       |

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
- 用户权限、邀请码、订阅状态、直播频道数不在配置 JSON 中，真相源见 [运行时配置](docs/data-storage.md#运行时配置)与[账号与权限](docs/accounts.md)。

## 鉴权与访问边界

- 入口 `src/lib/api-auth.ts`。Guard 三档：`requireActiveUser`（任意登录用户）、`requireAdmin`（admin + owner）、`requireOwner`。
- Cookie 与登录签名统一走 `src/lib/signing-secret.server.ts`，会话签名与校验仅使用 `AUTH_SECRET`。会话可撤销依赖 Guard 查库比对会话密钥，只验签不算登录校验，见 [登录会话](docs/accounts.md#登录会话)。
- 根布局经 `src/lib/auth-session.server.ts` 校验后把初始会话注入 `AuthProvider`，客户端统一用 `useAuthSession()` 消费。`/api/auth/session` 只用于显式重新验证，首次渲染与普通路由切换不调用。登录态失效派发 `AUTH_SESSION_LOST_EVENT`，由 `AuthProvider` 统一处理。
- 受保护路由在对应 `layout.tsx` 挂 `AuthenticatedRoute`，确保门禁先于 `loading.tsx` 和页面内 `Suspense`。
- 游客点受保护入口时先进目标页展示统一登录提示，**不在入口组件直接跳 `/login`**。
- 前端拦截不算防线，服务端仍需对应 Guard。代理模式、播放路由统计等辅助接口同属登录后能力。公开能力仅限：首页、分类、版本信息、登录注册、受限封面缓存、TMDB 横图中转（固定图床、尺寸与文件名白名单）、Bangumi 日历（固定地址的共享缓存）、设为游客可见的片单详情与片单广场（仅游客可见等级，见 [评价与收藏](docs/reviews-favorites.md#片单)）、本人设为游客可见的个人主页与其公开年度报告（见 [游客可见的主页](docs/reviews-favorites.md#游客可见的主页)）。

## 外部请求与客户端 IP

- **不要直接 `fetch` 未经校验的外部输入 URL**。复用 `authorizeProxyRequest()`、`fetchWithUrlGuard()`、`validateProxyUrlForRequest()`（签名 `src/lib/proxy-auth.ts`，校验 `src/lib/url-guard.ts`）；独立 URL 校验须传入当前调用方的 `signal` 与请求预算，共享 loader 的信号边界见[回源预算](docs/upstream.md#回源预算)。
- 普通服务端回源复用 `fetchUpstream()` / `fetchWithUrlGuard()`，它们会申请数据库共享资源额度。得到的响应体必须消费或取消，连接租约不会在响应头到达时释放。外部正文用 `readJsonLimited()` / `readTextLimited()` / `readArrayBufferLimited()`（`src/lib/proxy-response-limits.ts`）限字节读取，不直接 `.json()` / `.text()`。
- `getClientIp()` 在 `TRUSTED_PROXY_COUNT` 为 0（默认）时依次取 `cf-connecting-ip`、`x-real-ip`、`x-forwarded-for` 第一段，均可由客户端伪造。反代后不设该变量，注册限流可被绕过。
- `FixedWindowRateLimiter` 是进程内 `Map`，每实例独立计数。多实例或 Vercel 部署时实际放行量按实例数翻倍。

## 目录归属

- 只被一个业务域使用的代码放 `src/features/<domain>/`，被两个及以上复用才上提。
- `page.tsx`、`route.ts` 优先做装配，不堆业务细节。
- 跨目录导入（含动态 import）统一走 `@/...`，同目录内可用相对路径；测试文件可相对导入被测模块。

## 界面

- 改界面前先读 [静默失效点](docs/frontend.md#静默失效点)：Tailwind `max-*` 变体不生成、原生表单控件样式被插件覆盖、滚动容器必须是文档。
- 下拉、弹窗、轻提示、加载、骨架与空状态都有统一组件，见 [通用组件](docs/frontend.md#通用组件)与[加载反馈与骨架](docs/loading-skeletons.md)。
- 本站数据的列表骨架条数跟随真实条数，新增或改造列表页时同次接入计数来源。
- 简繁转换只在显示边界进行，业务状态与自定义组件 props 保持原值，见 [简繁显示](docs/chinese-variants.md)。

## 本地设置

`localStorage` 只经 `src/lib/browser-storage.ts` 访问，业务代码用对应 helper 而不直接拼 key 与默认值，见 [本地设置](docs/frontend.md#本地设置)。

## 错误处理

- 包住 `cookies()` / `headers()` 等 Next 动态 API（含间接调用）的 catch 必须先调用 `unstable_rethrow(error)`（`next/navigation`），再处理业务异常。
- 客户端严重错误走 `src/lib/client-error-reporting.ts`，根布局已挂 `ClientErrorReporter`。
- `error.tsx`、`global-error.tsx` 生产只展示通用提示，开发展示类型、信息、编号、堆栈。
- 业务可恢复错误返回明确文案，不要抛给全局错误边界。
- API 返回的 `error` 只放可展示信息；兜底 `catch` 不要把任意异常的 `message` 透传给客户端，敏感上下文只打服务端日志。
- 生产构建经 `next.config.js` 的 `removeConsole` 剥离 `console.log` / `info` / `debug`，生产需要留存的日志（审计、告警）用 `console.warn` / `console.error`。

## 测试

- 断言行为、数据与文档约定的不变量，不断言布局快照。
- `jest.mock` 工厂必须列出被测模块导入的每个符号，**漏一个会让路由静默 500**。
- 普通 Jest 跳过真实 MySQL 用例，全绿不代表 MySQL 已验证。
- polyfill、资源限额集成测试、`test:mysql` 与浏览器验证手法见 [测试](docs/testing.md)。

## 验证

按**完整改动单元和风险**验证，不在每次编辑后重复全量执行。CI（`.github/workflows/quality.yml`）跑 `check:docs`、`lint:strict`、`typecheck`、`test:ci`（串行）；本地全量用并行的 `pnpm test`，用例与 CI 相同，耗时约为串行的五分之一。

| 改动范围                                                        | 验证要求                                                                                                                             |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| 纯文档                                                          | `pnpm check:docs`，核对命令与当前实现；无需跑应用测试或构建                                                                          |
| 界面、组件与业务逻辑（含跨模块共享组件）                        | 改动文件 ESLint（跨模块用 `pnpm lint:strict`）、`pnpm typecheck`、`pnpm test --findRelatedTests <改动文件>`；UI 交互加浏览器实际操作 |
| 鉴权、数据写入、共享缓存、并发，或 Jest 配置与测试工具          | `pnpm lint:strict` → `pnpm typecheck` → `pnpm test`                                                                                  |
| 依赖，或影响编译与测试的配置（`next.config.js`、`tsconfig` 等） | 上述全量检查，加 `pnpm build`（`next/jest` 读取 `next.config.js`）                                                                   |
| 只影响样式产物的构建配置（如 `tailwind.config.ts`）             | `pnpm lint:strict`、`pnpm build`；Jest 不读取这类配置                                                                                |
| 发布                                                            | 复用该提交的 CI 结果，见[发布前提](docs/release.md#发布前提)                                                                         |

- `--findRelatedTests` 按导入关系选出所有直接或间接依赖改动文件的测试，共享组件改动不必为覆盖使用方而跑全量；删除或重命名文件时把引用方一并列入。影响范围不明确时按全量处理。仅后续文档变化时可复用代码验证结果。
- 中文变更加 `pnpm check:encoding`；MySQL 查询、事务或共享存储变更加 `pnpm test:mysql`；性能改动按 [性能验证](docs/performance-baseline.md) 选择场景。
- 提交钩子只检查暂存文件的 lint / 格式，暂存文档时另跑 `check:docs`；CI 不跑 `check:encoding` 与 `test:mysql`。说明实际检查及未覆盖项，不把 skip 当通过。

## 文档

`docs/` 的索引与维护规则见 [docs/README.md](docs/README.md)。改动使文档中的约束失效时同次更新对应文档。

用户或部署者可感知的改动，同次提交更新 `CHANGELOG.md` 顶部的 `## [Unreleased]`：先判受众，只有站长、管理员或部署者能感知的一律写进 `Admin`，其余再按类型分 `Added` / `Changed` / `Fixed`；重要改动单列，细节改动并入已有的概括条目或省略，见 [发布](docs/release.md#发布说明)。

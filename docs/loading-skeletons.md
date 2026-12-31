# 加载反馈与骨架

本文说明加载、查找、空状态和骨架屏的统一入口与条数来源。

## 加载反馈与骨架

### 状态与尺寸

- 骨架只在叶子块加 `globals.css` 的 `skeleton`，父子叠加会重复扫光。
- `skeleton` 禁止用在计算后为 `display: inline` 的行内元素上；`overflow: hidden` 对行内盒不生效，`.skeleton::after` 的扫光会溢出文字块之外。
- 转圈用 `src/components/Spinner.tsx`，ArtPlayer 缓冲复用 `SPINNER_MARKUP`。禁止手写 `animate-pulse` / `animate-spin`。
- 整页加载和错误用 `LoadingStatePanel`，列表统一 `src/components/ListState.tsx`。条数未知的首加载用 `ListLoadingState`，结果未知的查找用 `SearchingState`（搜索、后台关键词、换源、弹幕候选）。
- 已知为 0 用 `ListEmptySkeleton`，确认空后才用 `ListEmptyState`，跨设备旧计数可能误报空。最终隐藏的首页继续观看、搜索历史为 0 时免占位。
- 加载、查找与空状态共用同一槽位和外层留白常量。按钮、说明也要预留（如 `LibraryEmptySkeleton`）。首屏骨架期间分页底栏免转圈。
- 骨架与实物共用布局常量，禁止手写像素高度。改卡片、标题和间距时改 `poster-card-layout.ts`、`continue-card/layout.ts`、`section-header.ts`、`home-layout.ts` 或 `search-layout.ts`。
- `SkeletonText` 与正文共用字号、行高和间距。同行计数用 `SkeletonNumber` 同字号字重的隐形等宽数字撑宽，固定灰块会让按钮跳宽；按已知位数占位，`LibraryToolbar` 按 `countsKey` 记忆。
- 「我的」最近观看和收藏空横排用 `PosterShelfEmpty`，保留文字行高度。已知为 0 的加载态传 `placeholder`；`POSTER_DASHED_SLOT_CLASS` 与「全部收藏」入口共用。
- 个人内容库即使省略工具栏也复用 `LibraryToolbar.tsx` 的 `LibrarySearchField`，保持 `/` 聚焦、Esc 先清空再失焦。

### 条数来源

- 新增或改造本站列表时同次接入真实条数。依次取标签页快照、计数 cookie、服务端同次渲染的轻量计数，禁止客户端另发计数请求或回退固定条数。加载更多取 `min(剩余条数, 每页条数)`。
- 标签页优先复用 `getKnownPublicReviewCount()`、`src/lib/my-review-count.ts`、`peekListSummary()` 或[首页展示记忆](frontend.md#页面状态)。七天统计槽等固定布局与列表条数无关。
- 服务端 `COUNT` 或计数列的可见范围须与列表一致。片单详情 `getListDetailPreview()` 同读标题、简介，无摘要缓存时直接展示；灰条无法预测简介行数，会让头部跳高。
- 本人列表拿到数据后写 cookie，新增时同步 `src/lib/list-count-cookies.ts` 和 `src/lib/list-count-seed.server.ts`。计数按接口口径，历史取首页条数，继续观看按入口上限截断。
- cookie 不分账号，登录先清再按当前账号播种，退出清空，禁止存 localStorage。`loading.tsx` 和 `page.tsx` 用 `getListSkeletonCount()` 的列表缺值按 0；`peekListCountCookie()` 保留未知态。
- 后台评价、弹幕只有游标，`src/features/admin/lib/list-counts.ts` 仅记无筛选首页条数，搜索和续页不覆盖，删除成功后失效。
- 仅分类等通常满页的外部列表用固定默认值。`DOUBAN_SKELETON_COUNT` 取多种列数公倍数并限高一屏；有续页时 `lastRowPlaceholder` 按实际列数补齐末行。

### 导航与路由外壳

- 服务端渲染前等待会话、计数或资料的页须配 `loading.tsx`。动态路由预取只到最近的 loading 边界，缺边界会停在旧页等服务端返回。
- loading 自身等待也会推迟未预取的切页。优先读标签页计数，冷启动直达页如广场的片单读 `plaza_count`，只查 cookie 不查库，未知时内容区转圈。
- 父级 loading 覆盖子路由。仅本页使用时把 page 与 loading 放同一路由组，如 `/u/[profileId]/(profile)`、`/plaza/(lists)`。
- 高频入口加入根布局 `RouteShellPrefetcher`，空闲预取分类与登录后的播放外壳，省流量时跳过。可见时每 30 秒及回前台复查。
- `staleTimes.static` 在取回时确定到期时间，未过期再预取只命中内存、不会续期。拉长检查周期会增加过期后点击等往返的空档。
- 升级 Next 回归「预取在途时点击」：生产构建前置延迟代理，悬停导航后在响应到达前点击，逐帧检查顶栏和 loading 是否同时消失。
- 页段闪空时查 `layout-router` 的 `InnerLayoutRouter`：`useDeferredValue` 取到的普通预取 Promise（非 `DeferredRsc`）若解析为 `null`，需回到最终数据以挂起到 loading 边界。
- 本地验证路由补丁须先清 `.next/cache/webpack` 再构建。

### 播放入口与遮罩

- 命令式播放入口用 `usePendingNavigation` 防重复点击，封面放 `NavigationPendingOverlay`。Link 后代用 `LinkNavigationPendingOverlay`，同时传入触屏短按与菜单 pending。
- 遮罩层级须高于 `CoverImage` 的 `z-[100]` 占位。播放按钮等待时禁用并用同尺寸 `Spinner` 替换图标，纯文字链接保持原样。
- `/play` 的 loading 只依赖轻量模块，禁止引入播放器和选集大分块，见[起播与起播等待](playback-recovery.md#起播与起播等待)。
- 外壳与真实页共用 `useVerticalImmersive`、`EpisodeSelector/layout.ts` 与 `videoLoadingStage.ts`，保持竖屏判定、面板布局和遮罩文案一致。
- `PlayerStateOverlay` 放 `PlayerPageLayout` 的 `playerOverlay`。外层 `isolate` 让展开按钮压过遮罩，内部 z-index 无法越层。
- `.art-video-player` 须 `isolation: isolate`，遮罩包裹层须排在播放器挂载点之后，否则视频和控制栏盖住遮罩。网页全屏 `FULLSCREEN_WEB_IN_BODY` 把播放器移到 `body`，脱离此层级。
- `globals.css` 用 `:has()` 仅在遮罩可见（无 `aria-hidden`）且非原生全屏（无 `.art-fullscreen`）时隐藏内置缓冲。
- 中央按钮 `.art-state` 则在遮罩整个挂载期隐藏并禁用过渡，含淡出期，否则续播 seek 结束亮出的按钮会穿透遮罩。

### 刷新与分页

- 收藏、继续观看、本人评价、观看历史仅无结果的首加载用骨架。切筛选或排序时保留旧列表或空状态，变暗并标 `aria-busy`、`inert`。刷新时停无限滚动，否则触发标记无法复位。
- 游标列表用 `src/hooks/usePagedQuery.ts` 处理竞态、取消和续页去重。首页快照仅限组件实例，`initialLoading` 显示骨架，`refreshing` 变暗旧结果。
- `data` 可含旧条件占位，首页失败后隐藏；计数、游标、操作和 `loadMore` 只认 `currentData`。`errorPhase` 区分首页和续页失败，统一 `retry`。
- 本地写入用 `updateData` 改当前数据，写入事件调 `refresh` 清快照重拉。
- 外部回源慢且结果整批替换，豆瓣切条件立即换骨架，新关键词立即换搜索动画，均回顶，避免误以为筛选失效。已加载结果的本地筛选即时生效。

### 首页 Hero 与封面

- 桌面 Hero 同组全有或全无 `backdrop`。横图与海报外层等高，避免数据到达后整页下移。
- 服务端与水合阶段由 CSS 切换两套 Hero，只按请求头推测预加载哪套首图。水合后只挂当前版式，手机竖屏用海报，避免隐藏侧请求横图。
- `HomeHeroSkeleton` 路由回退用 `predictHomeHeroBackdrop()` 取进程最近下发版式，未知按 TMDB 密钥推测；客户端补挑固定海报骨架。
- 横图四边淡出用横纵钟形 mask 相交，叠底色会在暗图上起灰雾，四边单独渐变会围出方角。
- `CoverImage` 自用 `IntersectionObserver` 和 `imageScheduler` 调度 `<img>`，固定 `loading='eager'`，原生懒加载会让超时早于请求起算。
- 常规等待上限为图片代理超时加宽限，豆瓣非服务端线路单独限时。候选耗尽时超时只占位，加载错误才缓存本轮全部候选，确保重挂首地址即命中。
- 源站封面 `auto` 仅在代理失败且直连成功时暂记该域名直连，标签页记忆到期再试代理。两者都失败只视为单图问题。
- 客户端普通挂载延迟扫光，提前完成则免淡入。监听原生 `load` 并在到点复查 `complete`，`next/image` 的 `onLoad` 等 `decode()`，并发时缓存图也会误播。
- `src/lib/cover-image-cache.ts` 只记显示过，未区分规格。命中后挂载仍未完成则回普通流程。仅地址或代理模式真变时重置，避免严格模式副作用重跑误判换图。
- 骨架后接封面用 `CoverLoadingImmediateContext` 立即扫光，避免静止灰块。根布局 `SkeletonSweepSync` 把 `skeleton-sweep` 对齐文档时间轴零点，交接时相位连续。

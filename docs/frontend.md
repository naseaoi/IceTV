# 前端界面约束

改页面、组件、样式或后台界面前先读本文。会静默失效的 Tailwind 与滚动约束在 [AGENTS.md](../AGENTS.md#界面硬约束)。

## 视觉

- 强调色统一用 `brand-*`（`tailwind.config.ts` 定义的冰蓝色阶），`gray` 已覆盖为冷调中性灰；分区标题等装饰统一用中性灰，主色只出现在选中态、进度和主操作上。
- 弹窗、下拉、菜单等浮层用实底（`bg-white` / `dark:bg-gray-900` + 细 ring），遮罩只压暗不模糊。吸顶导航与筛选栏同样用实底，底色与页面背景一致（`bg-gray-50` / `dark:bg-gray-950`），靠底部分隔线与内容区分；全站不用毛玻璃。叠在海报上的徽标与按钮用不低于 `bg-black/70` 的深色实底保证可读。弹窗标题、关闭与按钮复用 `src/components/modals/modal-styles.ts`。
- 吸附在桌面顶栏下方的子栏（分区筛选栏、搜索结果栏）根元素加 `data-nav-subbar`，顶栏据此去掉自己的底线，两者连成一块吸顶区，只在子栏底部留一条分隔线。只在部分断点吸附的子栏，只给在顶栏可见断点上吸附的那个元素加。
- 图标用 `lucide-react` 或 SVG，不用 emoji。
- 主题切换的圆形扩散动画基于 View Transitions：圆圈外显示的是整页静态快照，持续变化的内容会冻住。播放器、登录页海报墙这类不随主题变化又一直在动的区域加 `data-theme-transition="live"`，过渡期间单独成层实时绘制；叠在 live 区域上方的元素（如手机端登录面板、播放器边缘的面板开关）加 `data-theme-transition="reveal"`，否则过渡期间会被 live 层盖住。
- 西文字体只用根布局以 `next/font/local` 加载的 Inter（`src/app/fonts/`，可变字重 200–800），不用 `next/font/google`：它在构建时联网下载，Google 偶发返回异常地址会直接让构建失败。
- 版本面板的四类改动（新增、改进、修复、后台）各用一种固定语义色（`VersionPanel.tsx` 的 `CHANGE_KINDS`），是全站中性配色的特例，其他界面不借用。
- 提醒小圆点（版本更新等）用纯色实心点，不加描边。版本更新提醒只对站长显示，入口统一走 `useHasUpdate()`。
- 悬浮在内容之上的圆形图标按钮（横排滚动箭头、回顶、列表定位）复用 `FLOATING_CONTROL_CLASS`（`src/components/floating-control.ts`），中性实底不用主色，尺寸与定位由调用方追加。
- 海报卡片的徽标、悬停与按压样式取自 `poster-card-layout.ts`（`POSTER_BADGE_*`、`POSTER_CARD_INTERACTION_CLASS`、`POSTER_HOVER_SHADE_CLASS`），悬停收藏按钮用 `PosterFavoriteButton`。海报四角只放状态：左上来源、右上集数或评分、左下更新或我的评分（同一位置只显示一个）、右下悬停收藏；年份、来源数等次要信息放标题下的副标题行，播放、外链、删除等操作走卡片菜单。
- 网格加副标题行时，虚拟网格行高改用 `POSTER_VIRTUAL_GRID_WITH_SUBTITLE_LAYOUT`（`poster-grid-layout.ts`），骨架传 `subtitle`，否则滚动定位与骨架高度会错位。分类页的源站分类卡片带年份副标题，`DoubanPageClient`、页面 Suspense 回退（`DoubanInitialFeedLoading`）与加载骨架按同一源站分类判定切换副标题布局。
- `VirtualizedGrid` 在首帧绘制前同步测量容器，回退 CSS 网格与绝对定位网格共用同一层 DOM、同一 key，尺寸就绪时原地复用卡片与 `<img>`。两种形态换成不同层级会让整屏卡片卸载重挂载，入场动画重播、封面重新加载，表现为数据到达或返回分类页时闪一下。
- 卡片入场动画（`VideoCard` 的 `animateEntrance`，默认仅搜索页开启）只用于结果逐步追加的场景；接在骨架后的列表关闭，真实卡片直接替换骨架。

## 布局与导航

- 桌面顶栏 `src/components/TopNav.tsx`、移动端频道条与底部标签栏由根布局的 `SiteChromeHostProvider`（`src/components/SiteChrome.tsx`）常驻渲染，换页不随页面卸载重挂；`PageLayout` 只渲染随页面变化的部分（移动端普通顶栏、返回栏、`main`、页脚），并在布局副作用里把 `activePath` 与 `transparentTopNav` 上报给常驻导航。服务端首屏与上报之前按 `deriveSiteChromeState()` 从地址推导这两项，新增页面或改这两个 props 的取值时同步推导规则，否则首屏导航状态在水合后跳变。不挂常驻导航的全屏页面列在 `isChromelessPath()`（登录、风险提示、年度报告），这些页面里的 `PageLayout`（如登录提示）自行渲染一套导航。播放页 `main` 带 `data-player-main`，外壳列靠 `:has()` 锁定一屏高，`PageLayout` 输出的节点必须是外壳列的直接子元素，两者之间不能插入 DOM 包裹。页面水平容器统一用 `PAGE_CONTAINER_CLASS`（`src/components/page-container.ts`），否则内容与导航左边缘错位。顶栏频道与移动端频道条共用 `getChannelItems()`，个人中心入口在头像菜单与移动端底部标签栏。宽度不够时末尾频道收进「更多」：隐藏的测量行与真实导航项共用 `NAV_ITEM_CLASS` 并按选中态字重测量，改导航项字号、内边距或间距时两处一起生效，单独改真实项会让收起判断偏差；当前页被收起时选中态与指示条落在「更多」上。
- 移动端顶部区域按 `activePath` 决定：首页、`/douban` 与片单广场走常驻的 `MobileChannelHeader`（频道条，频道列表与高亮规则在 `src/components/channel-nav.ts`，与桌面顶栏共用），其余页面走 `PageLayout` 渲染的 `MobileHeader`；传 `mobileHeader={false}` 表示页面自带顶部区域（搜索、`/me`）。频道页忽略 `mobileHeader` 的标题和操作按钮，入口不要放在那里。
- 只改地址栏参数、不想重新请求服务端组件时，用 `window.history.replaceState(null, '', url)` 并让页面从 `useSearchParams()` 读取参数（如继续观看页的 `filter`）。传入 `window.history.state` 会带上 Next 内部标记 `__NA`，路由不会同步新地址，之后的路由重渲染或前进后退会把地址和页面状态恢复成旧值。
- 首页入口沿用意图预取：桌面悬停或聚焦、移动端触摸时预取，站点图标与文字导航保持一致；页面挂载和消息刷新不主动刷新首页 RSC。
- `/api/server-config` 的成功结果仅在标签页内存中按账号与角色复用 5 分钟，失败结果不复用；身份变化失效，旧身份的迟到响应丢弃。`SiteProvider` 在可见时每分钟检查并在聚焦时检查缓存，过期才回源；后台保存立即强制读取（`?fresh=1`），并广播失效通知给其他标签页（收到后同样强制读取），广播不携带用户配置。其他设备的配置变化在可见页下一次过期检查时生效，隐藏页恢复可见时检查。HTTP 请求仍使用 `no-store`，私有配置不落持久存储或公共缓存。
- 首页继续观看在服务端数据取得后 5 秒内水合时复用记录与更新总数，预取或后退恢复的旧数据重新查询。`playRecordStatesUpdated` 按键合并已展示条目并校准计数，后续状态更新独立于首屏去重窗口。首页路由回退（`loading.tsx` 按首页快照渲染的 `HomeClient`）没有服务端种子，继续观看沿用本标签页上次展示的记录与更新数（按用户名区分，`playRecordStatesUpdated` 或写入完成的 `userLibraryUpdated` 即作废），作废后才回落骨架。
- 账号相关能力（退出、登录跳转、版本更新标记、设置 / 改密 / 版本面板）在 `src/components/user-menu/`，桌面 `UserMenu` 与移动端 `/settings` 共用。
- 版本更新标记只对站长显示。打开版本面板即把当前最新版本号记入本地，该版本的标记随之消失，更晚的版本发布后重新出现；`useHasUpdate()` 的各处实例经 `RELEASE_SEEN_EVENT` 同步，不要在单个入口自行清除标记。
- 桌面播放页「详情」标签的详情与选集在同一个滚动容器（`[data-play-detail-scroll]`）内按内容自然排布，头部始终是左封面右文字，内容少时靠豆瓣摘要（`/api/douban/subject`）补地区、片长、演职员与短评，不再按简介长短或集数切换版式。选集标题与分页吸顶，因此该容器只淡出底边，加顶部渐隐会把吸顶条一起淡掉。选集按钮流式排布后，自动定位当前集只在集数变化时进行（扣除吸顶条高度），不在每次渲染或滚动时把用户拉回当前集。
- 消息面板是固定高度的居中浮层，列表、通知设置与评价详情在同一框内滚动，空、加载与错误状态在框内居中。改回随内容伸缩会让面板在切换视图、加载完成或标记已读时整体上下跳动。
- `/me` 下各标签页的外壳（`PageLayout`、个人横幅、标签栏）由 `app/me/layout.tsx` 的 `MeShell` 提供，子页面与其 `loading.tsx` 只渲染内容区，**再套 `PageLayout` 会出现双层移动端顶栏与嵌套 `main`**。概览页及其骨架放在路由组 `app/me/(overview)/`，`app/me/` 根目录不放 `loading.tsx`，否则冷加载其他标签会先闪出概览骨架。海报网格统一用 `POSTER_GRID_CLASS`（`src/components/poster-grid-layout.ts`）。
- 年度报告 `/recap/[year]`（本人）与 `/u/[profileId]/recap/[year]`（公开快照）是不套 `PageLayout` 的全屏层，跟随站点主题。两条路由的 layout 都套 `RecapRoot`（`src/features/annual-report/components/RecapRoot.tsx`），它引入 `recap.css`（专用动效与细字重映射，减弱动效在同文件降级）并单独加载 200/300 字重；全站 Inter 只加载 400–800，挪出 `.recap-root` 的 `font-extralight` / `font-light` 会静默回退成常规字重。卡片文案的人称、昵称、年份切换与退出链接都取自 `RecapAudience`（`lib/audience.ts`），不在卡片里写死「你」或 `/me`；公开快照隐藏作息时由 `buildSlides()` 跳过作息卡片。舞台的点击、滚轮与触摸只响应舞台自身 DOM 内的事件，经 portal 挂到 body 的弹窗（如分享面板）冒泡上来不翻页，键盘翻页在有 `ModalShell` 打开时暂停。翻页手势只在卡片滚动区已到边缘时生效，内容超高的卡片先滚动再翻页。桌面 9:16 舞台的启用条件是宽 ≥ 768px 且高 ≥ 600px，不用 `md:`，否则手机横屏会被挤成窄条。卡片内容垂直居中用 `SlideBody` 的 `center`（`safe center`），直接写 `justify-center` 会在矮视口裁掉顶部且无法滚回。

## 标签页标题

- metadata 页面只声明页面语义（如「设置」与年度报告年份），根布局的 `title.default` 与 `title.template` 统一追加配置站点名。有效站点名统一经 `src/lib/site-name.ts` 解析：配置名为空时取 `NEXT_PUBLIC_SITE_NAME`，环境默认名也为空时取 `IceTV`；metadata、根布局初值与服务端确认名、客户端配置事件共用此规则。根布局、metadata、公共配置投影和权限计算共用 React `cache` 包装的同一请求配置快照；配置读取失败沿错误边界处理，标题不额外请求作品详情。
- 客户端动态标题统一通过 `src/components/DocumentTitle.tsx` 的 `useDocumentTitle()` 登记原始语义，`DocumentTitleProvider` 追加 `useSite().siteName`，无登记时输出站点名，SSR 首屏已有兜底。Provider 放在路由门禁、Suspense 和页面错误边界之外，并与该路由 layout 的 `metadata.title: null` 成对。React 19 会把 `<title>` 提升到 head，但不去重；保留 metadata 标题会形成两个节点并受插入顺序影响。业务代码禁止命令式写入 `document.title`。
- 登记在布局副作用中进行，Activity 隐藏与卸载时撤销，恢复时重新登记；清理按登记对象身份判断，旧页面清理保留新页面的标题。简繁转换仅发生在最终显示边界，登记语义和站点状态保持原文。
- 站点改名沿用配置保存事件与跨标签页失效广播：当前标签页保存成功后与其他标签页取到新配置后，客户端标题立即重算；隐藏页保存强制读取意图，恢复可见后补读。metadata 由 `SiteProvider` 比较客户端站点名与根布局传入的服务端确认名，可见且不在 `/play`、`/live` 及其子路径时调用 `router.refresh()`，媒体路由延后至离开，隐藏时暂停。未获服务端同名确认时按可见性轮询重试，间隔至少一分钟；同名与只改图标、公告等字段保持路由不变。迟到的服务端 props 仅参与确认，保留当前客户端配置状态。
- 多实例的 metadata 与公共配置遵守[配置缓存 TTL](data-storage.md#运行时配置)，刷新可能命中旧实例快照，由后续确认重试达到最终一致；其他设备的变化遵守[运行配置检查节奏](#布局与导航)。根布局失败时全局错误页独立提供通用标题，不依赖数据库或站点上下文。

## 加载反馈与骨架

- 进入播放页的入口统一用 `usePendingNavigation` 跟踪命令式导航并忽略等待期间的重复点击，封面显示 `NavigationPendingOverlay`；Link 封面在 Link 后代中放 `LinkNavigationPendingOverlay`，触屏短按与菜单导航的 pending 同时传入，播放按钮以同尺寸 `Spinner` 替换图标并禁用。遮罩层级须高于 `CoverImage` 的 `z-[100]` 加载占位，否则封面未就绪时被盖住。新增入口同样接入，纯文字链接保持原样。

- 简繁匹配的 OpenCC 字典经 `playback-source-match.ts` 动态加载，转换器首次匹配时才创建；作品身份仍按原规则归一化，不做简繁转换。仅用身份函数的模块从 `source-match.ts` 的轻量重导出取值；客户端播放筛选在异步流程里导入匹配模块，搜索聚合在关键词非空时并行加载，有结果但匹配模块尚未就绪时沿用搜索动画。同步渲染工具只接收已加载的筛选函数，避免静态依赖把字典重新带回各页面首屏分块。
- 骨架块用 `globals.css` 的 `skeleton` 类（自带底色与扫光，只加在叶子块上，父子叠加会出现两层动画），转圈用 `src/components/Spinner.tsx`（ArtPlayer 缓冲图标复用其 `SPINNER_MARKUP`），整页加载 / 错误用 `LoadingStatePanel`，播放器内遮罩用 `PlayerStateOverlay`。列表区域在结果出现前后的状态统一用 `src/components/ListState.tsx`：条数未知的首次加载 `ListLoadingState`、结果数量乃至有无结果都未知的查找 `SearchingState`（搜索结果区、后台关键词搜索、播放页换源与弹幕候选，代替固定条数骨架）、已知为 0 的占位 `ListEmptySkeleton`、空状态 `ListEmptyState`。四者共用 40px 图标框加一行文字的框架，同一槽位的各状态传同一个外层留白常量，状态切换时高度不变；空状态带按钮或说明文字时，对应占位同步留出这些区域（如 `LibraryEmptySkeleton`）。加载提示与空状态放在同一槽位，不放到槽位外的顶部。不要再手写 `animate-pulse` 灰块或 `animate-spin` 图标。
- 客户端导航能否立即切页取决于目标路由的 `loading.tsx`：动态路由的预取只取到最近的 loading 边界，没有边界时点击后旧页面停留到服务端渲染完成（线上至少一次往返，个人主页这类多查询页面达数秒）。页面在渲染前 await 服务端数据（会话、计数、资料）的路由必须配 `loading.tsx`；loading 自身的 await 在预取未命中时同样推迟切页，骨架条数优先取本标签页已知计数（如 `getKnownPublicReviewCount()`、`peekListSummary()`），未知时内容区只转圈。从顶部导航直达、冷启动时标签页内必然没有计数的页面（如片单广场），把条数写入计数 cookie（`plaza_count`），loading 改为服务端组件经 `peekListCountCookie()` 读取（只读 cookie、不查库，缺失时仍转圈），否则冷启动先出现只有转圈的整屏深色空页。父级 loading 会成为所有子路由的外层边界，只想覆盖本页时把 page 与 loading 放进路由组（如 `/u/[profileId]/(profile)`、`/lists/(plaza)`）。慢网下从任意页面高频进入的路由（播放页、分类页）由根布局的 `RouteShellPrefetcher` 在空闲时预取到 loading 外壳，页面可见时每 30 秒及回到前台时再调用一次。外壳按 `staleTimes.static`（默认 5 分钟）复用，到期时间在取回时确定，未过期时再预取不会延期、也不发请求，只有过期后才重新取回，因此不能拉长周期当作提前续期；未预取到时点击要等一次往返。新增此类入口路由时加入其名单。`/play` 的 loading 只依赖轻量模块，不引入播放器与选集面板的大分块，否则外壳本身就要等几百 KB 脚本；它与播放页始终使用同一播放器外壳（加载衔接见[起播与起播等待](playback.md#起播与起播等待)），外壳同样经 `useVerticalImmersive` 判断竖屏沉浸，面板外框与操作行取 `EpisodeSelector/layout.ts` 的共享常量，遮罩文案取 `videoLoadingStage.ts`，导航提交后外壳换成真实页面时不跳动。
- 升级 Next 后回归「预取在途时点击导航」：Next 16.2 在此时把页段渲染为空内容，旧页面已卸载、loading 也不出现，表现为首次切页整页（含顶栏）闪黑；16.4.6 不打补丁已无法复现。复现方法是生产构建前加 300ms 响应延迟代理，悬停顶部导航约 0.5 秒后点击，逐帧检查顶栏是否消失。若再现，补丁位置在 `layout-router` 的 `InnerLayoutRouter`：`useDeferredValue` 取得的普通预取 Promise（非 `DeferredRsc`）解析为 `null` 时改用最终数据，使页段挂起到 loading 边界；改补丁后删除 `.next/cache/webpack` 再本地构建。
- `PlayerStateOverlay` 挂在 `PlayerPageLayout` 的 `playerOverlay` 位置，`globals.css` 靠 `:has()` 仅在遮罩可见（无 `aria-hidden`）且播放器未进入原生全屏（无 `.art-fullscreen`）时隐藏内置缓冲指示；遮罩挂载期间（含退场淡出）同时压住中央播放按钮 `.art-state` 并去掉其过渡，续播 seek 结束时 ArtPlayer 会亮出该按钮，起播后再放大淡出，否则会透过退场中的遮罩露出来。`playerOverlay` 外有 `isolate` 包裹层，作用是让展开按钮压过遮罩，所以遮罩的 z-index 只在这层包裹内生效。遮罩能盖住播放器靠两个条件：`.art-video-player` 设了 `isolation: isolate`，把视频和内部图层（z-index 10–120）关在播放器内；遮罩包裹层在 DOM 上排在 ArtPlayer 挂载点之后。任一条件不满足，遮罩都会被视频和控制栏盖住，加载期只剩黑屏，且不报错。网页全屏时播放器节点会移到 `body`（`FULLSCREEN_WEB_IN_BODY`），不受上述两个条件影响。
- 骨架与真实组件共用布局常量（`poster-card-layout.ts`、`continue-card/layout.ts`、`section-header.ts`、`src/features/home/lib/home-layout.ts`、`src/features/search/lib/search-layout.ts`），文字行用 `SkeletonText` 传入与真实文字相同的字号、行高与间距类，与标签同行的计数（含筛选胶囊、标签页等按钮内的计数）用 `SkeletonNumber` 传入与真实数字相同的字号字重类（宽度由隐形等宽数字撑出），不用固定宽度的灰块，否则按钮在占位与真实数字之间来回变宽；位数取已知值，`LibraryToolbar` 按 `countsKey` 记住上次位数。**不要手写像素高度**。改卡片、标题或间距时改共享常量，骨架随之同步；只改真实组件一侧会让骨架换成内容时跳动。
- 首页 Hero 桌面有横图与海报两种版式（服务端同组全有或全无 `backdrop`），两者外层高度相同，单独加高横图版式会在数据到达时整页下移。`HomeHeroSkeleton` 的 `backdrop` 区分两种版式：路由回退由 `loading.tsx` 经 `predictHomeHeroBackdrop()` 取得版式（进程内记住最近一次下发的版式，尚未下发过时按是否配置 TMDB 密钥推测）；客户端补挑的 Hero 没有横图，固定用海报骨架。手机竖屏只用海报版式，不请求横图。横图四边淡出用 mask 透明度（横纵两道钟形渐变相交），不用底色渐变叠在图上：底色叠在暗图上会出现灰雾，各边独立的底色渐变会围出方角。
- 列表骨架数量跟随已知的真实条数，不为骨架在客户端另发计数请求：本标签页内的快照与已知计数（如 `src/lib/my-review-count.ts`、首页继续观看展示记忆、列表缓存里的摘要）优先，其次是计数 cookie，再次是服务端页面同次渲染时的轻量计数（单条 `COUNT` 或读计数列，经 props 传给客户端组件，如片单广场、片单详情、个人主页片单标签）。服务端计数的可见范围必须与对应列表查询一致，否则骨架条数与结果对不上。片单详情经 `getListDetailPreview()` 同次读出标题与简介，标签页内没有摘要时骨架直接渲染真实标题与简介：简介有无与行数决定头部高度，只画灰条会在内容到达时整块上移。本人列表（收藏、继续观看、评价、观看历史）在拿到数据后把条数写入计数 cookie，路由 `loading.tsx` 与 `page.tsx` 经 `getListSkeletonCount()` 读取，首屏 HTML 即按真实条数渲染；cookie 名单与读写统一在 `src/lib/list-count-cookies.ts`，新增本人列表时加入名单。登录时先清空再由 `src/lib/list-count-seed.server.ts` 按列表接口同一口径写入当前账号的计数（新增本人列表时同步补上），退出时清空；cookie 不区分账号，因此计数不落 localStorage。缺少 cookie 按 0 处理。后台评价、弹幕接口只有游标，`src/features/admin/lib/list-counts.ts` 在标签页内记住无筛选首页的条数（搜索与续页不覆盖，删除成功后失效）。上述来源都拿不到时内容区用 `ListLoadingState`，不回退固定条数；七天统计槽位、"常看"海报行外壳这类各状态共用的固定布局不算列表条数。只有分类等总是满页的外部数据源列表用固定默认值：分类页首屏骨架取多种列数的公倍数（`DOUBAN_SKELETON_COUNT`）并限高一屏，任何列数下视口内都是整行；还有续页时虚拟网格经 `lastRowPlaceholder` 按实际列数用骨架补齐最后一行，首页条数不满整行也不在右下角露出缺口；本站数据的列表一律接入上述某一来源，分页列表的加载更多骨架取 `min(剩余条数, 每页条数)`。
- 海报横排（“我的”概览的最近观看、收藏）为空时用 `src/components/PosterShelfEmpty.tsx`：与真实横排同几何的虚线格，首格放提示与入口，文字行留白使整排与有内容时同高；已知为 0 的加载占位传 `placeholder`，同样占满整排但不提前显示空状态文案。虚线格样式取 `POSTER_DASHED_SLOT_CLASS`，与收藏横排末尾的“全部收藏”入口共用。个人内容库的搜索框统一用 `LibraryToolbar.tsx` 导出的 `LibrarySearchField`（`/` 聚焦、Esc 先清空再失焦），不用完整工具栏的页面（如观看历史）也单独接入。
- 已知为 0 时渲染与空状态同高的空状态骨架（与空状态共用留白常量，如 `LibraryEmptySkeleton`、`HISTORY_PREVIEW_EMPTY_CLASS`），不画列表骨架，也不提前渲染真实空状态：计数可能来自其他设备写入前的旧值，"还没有……"再变成列表看起来像出错。最终什么都不渲染的区块（首页继续观看、搜索历史）已知为 0 时不占位。首屏骨架期间分页底栏不再显示 `Spinner`，转圈只用于加载更多。
- 封面统一用 `CoverImage`：它自己用 `IntersectionObserver` 与 `imageScheduler` 决定何时挂载 `<img>`，所以图片固定 `loading='eager'`，改回原生懒加载会让超时计时早于请求开始。等待上限是后台"图片代理超时"加 5 秒，服务端还在回源时前端不先判失败；超时只显示占位、不写失败缓存，加载错误才写（10 分钟），且写入本轮全部候选地址，重新挂载时首个候选即命中。源站封面 `auto` 模式下，代理失败且直连成功的域名在本标签页改为直连，10 分钟后重新尝试代理；两者都失败视为图片本身的问题，不改变同域名其他封面的加载方式。
- `CoverImage` 的加载态先等 200ms：缓存命中的图片在此之前完成就直接显示，不播扫光与淡入；超过才显示扫光，完成后淡入。就绪判定监听原生 `load` 并在计时到点时复查 `complete`：`next/image` 的 `onLoad` 要等 `decode()`，整屏并发挂载时会拖过 200ms，已缓存的封面会误播扫光。会话级显示记录（`src/lib/cover-image-cache.ts`）只表示这张图显示过，不区分尺寸规格；记录命中但 `<img>` 挂载后仍未完成（换了规格或浏览器缓存已淘汰）时回到普通加载流程。接在骨架后挂载的封面（分类页网格经 `CoverLoadingImmediateContext` 声明）跳过这段等待立即扫光，否则骨架换成卡片时封面先变成静止灰块再重新扫光。`SkeletonSweepSync`（根布局）把全站 `skeleton-sweep` 动画的起点统一到文档时间轴零点，骨架与封面占位交接时扫光相位连续。重置加载态只在地址或代理模式真正变化时进行，严格模式重复执行副作用不能当成换图。
- 本站数据的列表（收藏、继续观看、我的评价、观看历史）响应快、切换前后结果多有重叠，列表骨架只用于尚无结果的首次加载：已展示过结果后切换筛选或排序，保留屏幕上的旧结果（列表或空状态）并变暗、标 `aria-busy` 与 `inert`，新结果到达再替换；刷新期间同时停用无限滚动，否则触发标记不复位会让自动加载停住。游标分页列表统一用 `src/hooks/usePagedQuery.ts`（收藏、继续观看、我的评价已接入）：它负责请求竞态与取消、组件实例内的首页快照、加载更多去重，返回 `initialLoading`（显示骨架）与 `refreshing`（变暗旧结果）。快照不跨页面保留；`data` 可含切换中的旧条件占位，计数、游标与操作只用 `currentData`，占位首页失败后隐藏；`errorPhase` 区分首页与续页失败，错误按钮统一走 `retry`，`loadMore` 仅接受当前条件的数据。本地写入用 `updateData` 改当前数据，收到写入事件调 `refresh` 清空快照重新拉取。
- 切换后换成另一批内容、且要从外部数据源加载的列表，豆瓣分类筛选立即显示骨架，新的搜索关键词立即显示搜索动画，均替换旧结果并回到顶部：旧内容与刚选的条件对不上，回源又常需数秒，变暗的旧结果会被当成筛选没生效。只在本地筛选已加载结果的控件（如搜索页的结果筛选）即时生效，不经过加载态。
- 分类页 `/douban` 的查询、已加载页与加载状态是 `useDoubanFeed` reducer 里的一个整体，请求、续页与重试都走 `fetchFeedPage()`（`src/features/douban/lib/feed-query.ts`）；结果按查询键记在 `feed-store.ts`（标签页内 1 小时、最多 20 条），返回分类时恢复上次查询与已加载页。首页只经 `seedDefaultFeedPreview()` 写入默认查询的预览，不覆盖分类自己加载过的数据，也不改最近的筛选。该存储只在客户端提交后写入，硬加载时服务端与客户端都为空，初始化时读取不会造成水合不一致；不要在服务端或渲染期间写入。
- 自定义分类的身份是 `${type}:${query}`（`src/features/douban/lib/custom-categories.ts`），也是独立分类页 `/douban?type=custom&c=<身份>` 的 `c` 参数与源站分类的一级筛选值。带 `c` 时页面只含该分类所在的频道（同名源站频道为整组，一级筛选按源站切换；只有一个分类时隐藏一级筛选），不带 `c` 的合并入口只含未设顶栏独立显示的分类；顶栏高亮按 `type` 与组内首条的 `c` 比较。筛选骨架与分类页经 `getInitialFeedQuery()` 取同一初始查询，并传入同一份已知子分类；源站分类的二级筛选首次加载以「全部」占住一行，桌面端二级筛选按固定基准宽度决定是否换行，子分类到达前后筛选栏高度不变；父分类首屏为空且有子分类时，同一次加载改取第一个子分类，并在标签页内记住该分类 query 的空父分类状态，此后二级选项省去「全部」、默认选首个子分类，骨架与真实筛选共用这一规则。运行时配置刷新会换新的分类数组，`useDoubanFeed` 按内容稳定引用，否则列表被整体重置并重拉首屏。源站分类列表没有豆瓣客户端的请求合并，`fetchSourceCategoryPage()` 自行合并同地址的进行中请求；游客访问源站分类时不发请求、不展示源站列表与源站二级筛选（无可见筛选时隐藏筛选栏，骨架与真实页面一致直接展示登录提示），分类登录提示与 `AuthenticatedRoute` 共用 `page-container.ts` 的可用视口高度常量，手机频道栏的额外高度由 `PageLayout` 提供；筛选栏占用该高度内的自然空间，提示在剩余区域居中，真实页与路由加载页共用提示布局，外层保持无列表留白。游客源站频道链接为 `source:<频道名>`，登录后按频道名回落解析到对应源站组。顶栏在分类页内切换频道只改查询参数，`useChannelNavigation` 直接调用 `history.pushState`，不经服务端往返；`PageScrollRestorer` 只处理路径变化，回到顶部由 `useDoubanFeed` 在频道变化的同次提交里完成，提前滚动会先露出几帧旧列表顶部。浅切换后 Next 内部的路由树仍对应切换前的参数，之后的 `router.refresh()` 会把页面段当作新段并回到顶部（只影响滚动位置，列表不重建）。

## 简繁显示

- 文案与业务状态保持原始文字，转换只发生在显示边界。`tsconfig.json` 的 `jsxImportSource` 指向 `src/lib/display-text/`，其 JSX / JSX DEV 与根 `createElement` 入口透传 React 的 key、ref、Fragment 等行为（SWC 对 spread 后的 key 使用根入口）；其他自定义组件 props 保持原值，尤其是可能写回服务端的片名、评价与表单值。
- 宿主元素转换字符串 children（含嵌套数组）与显示属性白名单；Fragment 转字符串 children。`next/link` 与 `next/image` 在 Next 内部创建宿主节点，运行时按默认导出的组件身份特判：Link 只转字符串 children、title、aria-label，Image 只转 alt。组件名相同或封装了 Link / Image 的自定义组件不属于该特判。
- `value` / `defaultValue`、URL、data 属性、原始 HTML、script / style / textarea 子节点保持原值。第三方组件自行生成的界面、命令式 DOM / canvas / 播放器文案走独立显示边界；同步入口为 `@/lib/display-text` 的 `toDisplayText(text)`。新增命令式显示文字时在最终写入处调用它，避免转换业务状态。
- ArtPlayer 的 settings `name` 是定位键，保持原文；初建与 `setting.update()` 都只转换 html / tooltip。内置语言从 zh-cn 字典值生成并注册当前变体，不能只切 lang，否则回落英文。
- 弹幕正文只在插件 `beforeVisible` 的队列副本上转换，并按队列项保留原文以应对 seek 后再次显示；缓存、加载结果与发送参数保持原文。插件面板经 pnpm 补丁提供的 `transformText` 转换固定文案，升级插件时须重验初建、开关与发送冷却结束路径。
- 语言下拉的选项自称通过 `Select.renderOptionLabel` 返回从 `react` 导入的 `createElement` 创建的原文节点，避免 JSX 运行时改写语言名称。
- 偏好由 `@/lib/display-language` 统一维护，cookie `display_language` 接受 `auto`、`zh-CN`、`zh-TW`、`zh-HK`，缺失或非法值按 auto。auto 按 Accept-Language 中最高有效权重的语言决定：台湾与 Hant 用台湾用词，香港与澳门用香港字形，其余简体。设置通过 `setDisplayLanguagePreference()` 写 cookie，清理 Serwist 的 pages / pages-rsc / pages-rsc-prefetch / next-data 缓存后整页刷新，清理失败仍刷新。页面存续期间以服务端生成的 `<html lang>` 为准；SiteProvider 在 pageshow（含 BFCache）与页面重新可见时比较加载时的原始 cookie，变化则整页刷新，仅在可见时执行以保留后台播放。
- 服务端的同步转换钩子由 instrumentation 注册，`src/lib/display-text/server.ts` 单独封装 Next 内部 `workUnitAsyncStorage`；请求 cookie 与语言头逐请求读取，转换结果缓存只按文字和变体复用。无请求上下文与预渲染按简体。根布局 metadata 同样经显示入口转换。
- **升级 Next 时先跑实际探针，再更新 `server.test.ts` 中的已验证版本**：在 instrumentation 注册的钩子内读取 ALS，分别从服务端组件和客户端组件 SSR 调用，确认两者都取得同一请求的 cookie；在 webpack 生产和 Turbopack 开发下同时验证 JSX 包装器、Link / Image 的 RSC client reference 身份比较以及浏览器水合。仅 mock ALS 的单测无法证明框架内部使用的是同一实例。
- 简转繁显示在服务端与资产生成脚本读取 opencc-js 词典，等价性测试以它为对照，两端共用紧凑 Map 转换器。`build.ts` 统一从 preset 打包分组，CJS 生成脚本用现有 TypeScript 转译器加载它；服务端首次需要繁体时构建，两个变体共享一份 cn→t Map，各自保留地区转换器和 LRU，源码目录不保存词典 JSON。须保留 preset 的规范化、分词边界、逐组最长匹配、组内词典优先级及未匹配表意描述序列语义；仅串接 Locale.from / to 会绕过 preset configs，产生不同结果。
- `pnpm gen:display-converter` 生成台湾 / 香港各自的内容指纹资产，成功写入后清理 `public/display-text/` 中其余 `opencc-*.js`；dev / build 已串联生成。`asset.generated.ts` 随源码入库供 CI 直接检查，资产目录忽略并在部署时包含构建产物；生成不包含时间戳，同版本词典与生成逻辑重复执行保持不变。简转繁显示词典不进入客户端应用分块，简体文档不加载它。繁体文档经根布局的 `beforeInteractive` 脚本初始化转换器后再水合；加载失败降级原文，允许 React 回退水合。
- global-error 用同步 `getDisplayLanguage()` 保持当前请求 / 文档语言，并独立输出普通同步词典 script，根布局失败时也能先加载词典再水合。全局错误页的 html lang 须与本次 JSX 使用的语言一致，否则下一次渲染会切回简体。
- `__ICETV_GET_DISPLAY_CONVERTER__` / `__ICETV_GET_DISPLAY_LANGUAGE__` 是 instrumentation 注册的服务端钩子，`__ICETV_DISPLAY_CONVERTER__` 是独立浏览器脚本的桥接变量；业务代码使用显示入口。长文本仍转换，LRU 只保留有界短文本。

## 动效

- 缓动统一用 `globals.css` 的 `--motion-spring`（明显回弹）、`--motion-spring-soft`（轻微回弹）、`--motion-ease-out` 与 `--motion-ease-in`，不在组件里另写贝塞尔曲线。弹簧曲线由 `linear()` 采样，不支持时退回近似的 `cubic-bezier`。
- 浮层进出场：下拉与菜单加 `motion-popover`，弹窗面板加 `motion-dialog`，遮罩加 `motion-backdrop`，统一用 `data-open` 切换。挂载与卸载交给 `usePresence`，**卸载延时要比 CSS 离场过渡长约 40ms**，否则开发模式或主线程繁忙时离场动画会被截断。下拉与菜单用 `--popover-origin` 指定展开原点、`--popover-shift` 指定位移方向。
- 居中弹窗一律用 `ModalShell`，它负责进出场、遮罩、滚动锁定与 Esc（叠放时只关最上层），不再手写遮罩与 `fixed` 面板。点遮罩关闭要求按下也发生在遮罩上：在面板内按下、移到遮罩上松开时，click 落在两者共同的外层容器，只看 click 会在拖选文字后误关弹窗。从一个弹窗直接切到另一个（同一次提交里卸载旧弹窗、挂载新弹窗，如资料切到修改密码）时，新弹窗沿用遮罩只播面板入场；被切入的弹窗须静态导入，按需加载会在代码块到达前留下无遮罩的空档。父组件条件渲染会让弹窗瞬间卸载、退场动画丢失：常驻的弹窗由父组件传 `isOpen` 控制，关闭时会被清空的目标数据用 `useRetainedValue` 保留最后一份，撑住退场期间的内容（传入值须是稳定引用，如 state 或 props 本身；每次渲染新建的对象会让它反复 setState 直至渲染死循环）；按需加载、打开时才挂载的面板在内部用同文件的 `useDeferredClose(onClose)` 拿到 `open` 与 `requestClose`，所有关闭入口都走 `requestClose`，退场结束后才通知父组件卸载。弹窗内容放在 `ModalShell` 的子组件里，每次打开重新挂载，初始状态在首帧直接从本地存储读出，不在副作用里补读，避免内容跳动。消息面板等不经 `ModalShell` 的自绘浮层自行监听 Esc 时，先用 `hasOpenModalShell()` 判断，有弹窗叠在上面就不处理，否则会和上层弹窗一起被关闭。自绘浮层锁页面滚动同样用 `useBodyScrollLock`，它只给 `html` 设 `overflow: hidden`；同时锁 `body` 会让 `body` 成为滚动容器，页面已滚动时顶栏等 `sticky` 元素被移出视口。
- 同一区域整组内容切换（如“常看”切换周/月/年）时，内容容器以当前范围为 `key` 重新挂载，条目加 `motion-swap-in` 并给出 `--stagger-index`，容器的 `--swap-shift` 用正负表示切换方向；首次展示不加。
- 导航与标签栏的选中条用 `useSlidingIndicator`：目标项加 `data-indicator-target`，容器设为定位元素。指示条由 Web Animations 驱动 `transform`，在合成层运行，换页时主线程繁忙也不掉帧，不要改回 `left`/`width` 过渡。会重新挂载的导航（移动端频道条在频道页与其他页之间切换时）传 `memoryKey`，新挂载的导航才能从上一次的位置滑过来；路由完成时旧导航的滑动若未播完，新导航按已播时长接着播，不在目标处直接定格；链接式导航配合同文件的 `usePendingTarget`，点击后立即切换选中态，不等路由完成。
- 收藏爱心的回弹与粒子只在用户点击后、收藏状态真正翻转时播放，异步加载或其他页面同步的状态变化不播放。评分星的弹起同理，由 `RatingInput` 在用户改分时传 `pop` 给 `RatingStars`，外部传入的新分值不播放。
- 计数（点赞、粉丝、未读）用 `AnimatedCount`，数值变化时按增减方向滚动；首次渲染不播放，跨实体复用同一组件时（如切换个人主页）用 `key` 重置。
- 列表增删与重排用 `useListLayoutMotion(keys)`：容器设为定位元素并挂返回的 ref，列表项根元素加 `data-list-motion-key`，值与 React key 一致。被删项由 React 移出后，原节点放回容器原位置作为残影淡出，其余项按布局偏移（`offsetLeft`/`offsetTop`，不受进行中的变换影响）做 FLIP 滑动。增或删超过 8 项、只在末尾追加（加载更多）、首批数据到达、前后没有共同项（如骨架换成数据）时直接切换。子项是无法加属性的组件时传 `matchChildOrder`，按直接子元素顺序对应 keys，`ScrollableRow` 已内置。虚拟网格按序号绝对定位，不接这个 hook。分组列表（如消息面板）整表共用一个容器，分组标题与空状态也带 key；每组各用一个容器时，组被删空会随容器卸载丢掉离场动画，下一组也不会滑动补位。
- 动效须处理 `prefers-reduced-motion`：CSS 动效在 `globals.css` 的减弱动效媒体查询里降级，JS 驱动的动效自行检查该媒体查询。

## 通用组件

- 安卓返回手势先关闭最上层浮层。`ModalShell`、`MobileSheet`、`Select`、`MoreMenu` 等通用浮层已内置；自绘的可关闭浮层须接入 `useCloseOnBack`，以打开状态而非退场期间的挂载状态启用；安卓返回行为与 Esc 一致，子视图先退回上一级，没有 Esc 的浮层沿用遮罩或外部点击关闭。命令式播放器通过共用的 CloseWatcher 工厂监听设置面板与网页全屏的开关事件。
- 返回拦截使用原生 CloseWatcher：history 占位会与页面 `replaceState` 更新地址冲突，也会干扰 `PageScrollRestorer` 依赖的 `popstate`。仅安卓启用，避免桌面 Esc 同时触发 CloseWatcher 和现有键盘处理；浏览器不支持时保留原有返回行为。
- 下拉统一用 `src/components/Select.tsx`（`field` 表单整宽、`pill` 工具栏胶囊），`AdminSelect` 只是 `field` 的包装。只认触发器本身的点击：关联 `<label>` 的点击会被浏览器转发给触发器，`Select` 在捕获阶段拦掉，整行 label 的设置行点空白处不会展开。下拉层挂到 `body` 上按触发器 `fixed` 定位，放在弹窗等滚动容器内不会被裁切，下方空间不足时向上展开；`field` 与触发器等宽，`pill` 随最长选项自适应。“更多”操作菜单统一用 `src/components/MoreMenu.tsx`，同样挂 `body`。
- 操作结果、错误与提醒的轻提示统一调 `showToast()`（`src/lib/toast.ts`），由根布局的 `ToastViewport` 渲染；`triggerGlobalError()`、消息中心新消息提醒、站长的新版本提醒都走这条路径。结果告知使用轻提示，确认操作使用 `ConfirmModal`，其他居中弹窗使用 `ModalShell`。
  - 同一 `key` 的提示原地更新文案并重新计时，同时播放一次回弹，不叠加；默认 `key` 为语气加文案，所以连续重复同一操作只会回弹不会刷屏。轮询类提醒传固定 `key`，需要主动收起时调 `dismissToast(key)`。
  - `notice` 用于需要用户留意的提醒，可带一个 `action`；点击后执行回调并收起提示。
  - 离场动画时长由 CSS 的 `.toast-*` 动画决定，`TOAST_LEAVE_MS` 必须与之一致，否则节点会在动画结束前被移除或残留。
  - 只在用户主动触发、且界面上没有其他可见变化的操作后提示成功；列表行消失、按钮状态切换等已有直接反馈的操作不再叠加提示。同一操作可能从多个入口触发时（如标记评分面板、卡片菜单），按入口是否已有可见结果决定是否提示。
  - 一次失败只由最靠近操作的一层提示：请求封装与通用写入 hook 只抛错，表单与弹窗内的失败就地显示并保留草稿，其他失败用 error 提示。部分成功写明成功与失败数量，界面只移除确认成功的部分。
- 界面展示的错误文案一律经 `getErrorMessage(err, fallback)`（`src/lib/user-facing-error.ts`），不直接显示任意 `Error.message`：浏览器网络异常、JSON 解析错误会把英文原文透给用户。请求封装（`socialRequest`、后台 `adminGet` / `adminPost` 等）把 API 的 `error` 包成 `DisplayableError`，只有它的文案被原样展示，`status` 与业务 `code` 随之保留。`fetchWithAuth` 对非 2xx 直接抛 `ClientRequestError`、不读响应体，需要接口文案、404 或冲突 `code` 时用 `socialRequest`；`isAbortError()` 为真的取消不提示。
- 读取失败不能表现为空结果：首次加载失败用 `LoadErrorState`（基于 `LoadingStatePanel`，带重试）；加载更多失败保留已加载内容与游标，`usePagedQuery` 的 `retry` 重试失败的那一页；流式搜索中断保留已收到的结果并标为未完成，不写入成功快照；部分源失败的提示条（源名称、只重试这些源）只对站长与管理员显示，普通用户不提示；全部源失败且无结果时所有人都显示不含源名称的 `LoadErrorState`，不显示为“未找到”。卡片收藏状态用未知态区分尚未确认与未收藏：未知时禁用收藏操作，读取失败后在下次交互重读。
- 写操作的进行中状态：
  - `ConfirmModal` 简单模式下 `onConfirm` 返回 Promise 时，等待期间确认按钮忙碌、取消与 Esc 失效，成功后关闭，失败保持打开；需要保留确认框的调用方提示错误后要继续 reject。返回非 Promise 仍立即关闭。
  - 卡片菜单的写操作（收藏、追更、标记已读、删除）由 `CardInteractionProvider` 按“对象键 + 操作”持有在途锁。菜单关闭、卡片卸载后锁仍然有效，所以锁不能放在菜单或卡片组件里。
- 长文本折叠用 `src/components/ExpandableText.tsx`；弹窗外壳 `ModalShell` 支持 `backdropClassName`（遮罩底色）与 `initialFocusRef`（打开后聚焦的元素）。
- 卡片菜单与标记评分入口见 [评价与收藏](reviews-favorites.md#入口复用)。

## 后台

- 新增 tab：在 `src/features/admin/lib/admin-tabs.ts` 注册，在 `AdminTabContent.tsx` 挂载；`useAdminTab.ts` 经注册表解析，无需改动。
- 确认操作复用 `ConfirmModal`，其他弹窗复用 `ModalShell`；普通失败统一走 `showError(err, fallback)`（`src/features/admin/lib/notifications.ts`，内部为 error 轻提示）。`withLoading()` 只设置状态、不防重，防重复提交靠按钮禁用或调用方的 ref。表单样式复用 `src/features/admin/lib/buttonStyles.ts`（`buttonStyles` / `inputStyles` / `checkboxStyles`）；设置行与表单里的单行控件（输入框、行内按钮、预览框）及骨架占位共用 `ADMIN_CONTROL_HEIGHT_CLASS`（36px，`h-9`），后台 `field` 形态的 `Select` / `AdminSelect` 统一传 `size={ADMIN_SELECT_SIZE}` 与之等高。
- 设置类内容用 `AdminSettings.tsx` 的 `AdminSettingsGroup` / `AdminSettingRow`，开关用 `AdminStatusSwitch`，列表行操作收进 `MoreMenu`。`AdminSettingRow` 的 `description` 放标题下方的说明，测试结果、致谢链接等短状态用 `labelAddon` 与标题同行。
- 后台列表工具栏统一用 `AdminListToolbar`：搜索在左，筛选、视图切换、排序与操作按钮依次在右；批量选择放在列表外框表头行。条件偏离默认时传 `onReset` 显示「重置」，一键恢复搜索、筛选与排序。可拖动排序的列表在筛选中或非手动排序时禁用拖动，拖动只在完整的手动顺序上进行；名称与数值排序复用 `src/features/admin/lib/list-sort.ts`。勾选状态用 `src/features/admin/hooks/useKeySelection.ts`（服务端分页的用户列表只用其中的 `useRangeKeys`），Shift 连选按当前可见顺序取区间，配置重新加载时清空勾选。
- 视频源与分类健康详情统一用 `src/features/admin/components/AdminHealthStatus.tsx`，以模块级互斥保证同一时刻只打开一个健康浮层，每行在每个断点只保留一个状态入口；浮层挂到 `body`，优先贴在触发器可见内容左侧（触发器占满列宽、内容右对齐，按子元素左缘定位），不遮挡同列上下行，左侧放不下才上下展开；限高并内部滚动，内部滚动保持打开，页面或列表滚动关闭。两业务共用 `HealthPanel.tsx` 的头部、比率指标、数字块与底部，行内分数和迷你色条共用 `HealthScore.tsx`，颜色取自 `src/features/admin/lib/health-styles.ts`；状态文案、样本门槛与统计口径由各业务独立定义，不能混用。分类健康列及检测指示器预留固定宽度，加载与检测状态保持分数对齐。视频源表头、实际行和骨架共用 `video-source/sourceRowColumns.tsx` 的列宽与断点；质量、观看与线路成功率三列来自独立的统计接口，各自返回前实际行在该列显示同一组列骨架，不显示「—」（它表示无数据），之后的刷新保留旧值。质量分数块固定靠右，告警按内容宽度放在左侧；窄屏只显示最严重告警或分数。详情展示原始比率，未达策略样本门槛的维度保留数值并降灰注明未计分，分层卡顿诊断与有效样本总览保持各自统计口径。
- 未保存的改动统一用吸底的 `AdminSaveBar`（表单传 `formId`，其他传 `onSave`；挂载期间 Ctrl/Cmd+S 触发保存）；设置表单与 `useSortDraft` 共用 `useReportDirty`，经 `AdminTabContent.onDirtyChange` 上报给 `src/app/admin/page.tsx` 的单一 `tabDirty`，有改动报 true，复位或卸载报 false。同一时刻只挂载当前标签，放弃改动通过重新挂载复位；切换标签确认、导航圆点、站内跳转与关闭页面确认均使用这一状态，漏报或遗漏卸载清理会导致丢失改动或残留提示。拖动排序用 `useSortDraft`：本地只存 key 顺序并与服务端最新列表合并，配置刷新不丢草稿，是否未保存由顺序比较得出。
- 后台列表勾选后的批量操作统一用 `AdminSelectionBar`（已选数量、取消选择、操作按钮），不放在列表表头。同页需与保存栏并存时，两者放进同一个 `AdminFloatingDock` 上下叠放，保存栏改用 `AdminSaveBarPanel`；`AdminFloatingDock` 经 portal 挂到 `document.body` 固定在视口底部，并与侧栏宽度常量对齐使浮动栏在内容列内居中，原位置留一个由 `ResizeObserver` 跟随实际内容高度（含叠放多条栏）的流内占位，保证列表底部内容可滚出。
- `ADMIN_PANEL_CLASS` 外框不裁切溢出，行内下拉才能伸出；贴边底色的子元素自行加圆角，不要给外框补 `overflow-hidden`。
- 视频源权限选择器的勾选条件与源条件取交集；进入已选／未选筛选时冻结勾选快照，勾选、全选、搜索或切换源条件保持快照，重新选择勾选条件才刷新。选项文案省略计数，避免实时勾选数量与冻结列表口径混用。

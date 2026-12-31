# 前端界面

本文说明页面、组件、样式、本地设置与后台界面的约束；另见[加载反馈与骨架](loading-skeletons.md)、[简繁显示](chinese-variants.md)与[分类页](category-page.md)。

## 静默失效点

- `eslint.config.mjs` 拦截原生 `<select>`、常规 `max-*` 断点变体、`animate-pulse` / `animate-spin` 和 `backdrop-blur`。
- `tailwind.config.ts` 含 raw 断点 `split`，Tailwind 不生成 `max-sm:` / `max-md:` 等变体。窄屏写基础类，加 `sm:` / `md:` 覆盖；窄屏横屏用 `phone-landscape:`。
- `@tailwindcss/forms` 按类型给原生控件加边框、内边距和背景。自定义控件显式设 `border-0`、重置 padding 和 `focus:ring-0`，否则浅色有灰框或文字被裁。原生 select 另有背景箭头（`bg-none` 清除）。
- `ring-inset` 须配 `focus:ring-inset`，否则插件更高优先级的聚焦样式会恢复外描边，在滚动容器边缘被裁。
- 页面由文档滚动。`html` / `body` 禁设固定高度，`body` 横向裁切用 `overflow-x: clip`（`src/app/globals.css`）。一屏高的内部滚动会让手机地址栏无法收起、底部滚不到，桌面模拟器难以复现。
- 监听页面滚动和回顶用 `src/hooks/usePageScroll.ts`，实际目标可能是 `window`、`documentElement` 或 `body`。虚拟列表和无限加载要覆盖任意容器时，在 `document` 捕获滚动。
- 新页回顶、前进后退恢复位置由根布局的 `PageScrollRestorer` 接管，页面禁止另写换页回顶。

## 视觉

### 配色与图层

- `gray` 是冷调中性灰，用于分区标题等装饰；冰蓝 `brand-*` 留给选中态、进度与主操作，色值是可被[节日皮肤](season-skin.md#颜色)覆盖的变量，禁止写死。`VersionPanel.tsx` 的 `CHANGE_KINDS` 语义色仅限版本面板。
- 浮层用实底 `bg-white` / `dark:bg-gray-900` 加细 ring；遮罩只压暗。吸顶栏用页面底色 `bg-gray-50` / `dark:bg-gray-950` 加底线。全站禁用毛玻璃。
- 仅在桌面顶栏下吸附的子栏根元素标 `data-nav-subbar`，让 `TopNav` 隐去自身底线。分断点渲染时只标顶栏可见时吸附的元素。
- 主题圆形扩散时圈外是静态快照。持续运动且与主题无关的播放器、海报墙标 `data-theme-transition="live"` 实时绘制；其上层面板或开关标 `data-theme-transition="reveal"` 防遮挡。
- 西文统一用根布局 `next/font/local` 的 Inter（`src/app/fonts/`，含年度报告所需的细字重）。`next/font/google` 构建时联网，异常响应会导致构建失败。
- 图标用 `lucide-react` 或 SVG，提醒圆点用无描边实心点。悬浮圆形按钮复用 `FLOATING_CONTROL_CLASS`（`src/components/floating-control.ts`），调用方补尺寸和定位。

### 海报与虚拟网格

- `poster-card-layout.ts` 统一徽标和交互样式（`POSTER_BADGE_*`、`POSTER_CARD_INTERACTION_CLASS`、`POSTER_HOVER_SHADE_CLASS`）。海报上的徽标与按钮底色至少 `bg-black/70`。
- 四角预留给来源、集数或评分、更新或我的评分、悬停收藏 `PosterFavoriteButton`，同一位置只显示一个。年份、来源数放副标题，其他操作走卡片菜单。
- 海报网格用 `POSTER_GRID_CLASS`。加副标题须同步切到 `poster-grid-layout.ts` 的 `POSTER_VIRTUAL_GRID_WITH_SUBTITLE_LAYOUT`，骨架传 `subtitle`，否则定位与高度错位。
- 源站分类带年份副标题，`DoubanPageClient`、`DoubanInitialFeedLoading` 与加载骨架共用分类判定。
- `VirtualizedGrid` 首帧前测量，回退 CSS 网格与绝对定位网格须同层、同 key，才能复用卡片与 `<img>`；换层会重播动画、重载封面，返回分类时闪屏。
- `VideoCard` 的 `animateEntrance` 仅适合逐步追加（默认搜索页开启），骨架替换时关闭。

## 布局与导航

### 常驻外壳

- 根布局的 `SiteChromeHostProvider`（`src/components/SiteChrome.tsx`）常驻桌面顶栏、移动频道条与底栏。`isChromelessPath()` 中的全屏页例外，若用 `PageLayout` 则自行挂导航。
- `PageLayout` 在布局副作用上报 `activePath`、`transparentTopNav`。新增页面或改值时同步 `deriveSiteChromeState()` 的首屏推导，防水合后跳变。
- 播放页 `main` 的 `data-player-main` 由外壳列的 `:has()` 直接子选择器识别以锁定一屏，禁止在 `PageLayout` 输出与外壳列之间加 DOM 包裹。
- 页面用 `PAGE_CONTAINER_CLASS`（`src/components/page-container.ts`）对齐导航。桌面与移动频道共用 `channel-nav.ts` 的 `getChannelItems()` 和高亮规则。
- `TopNav.tsx` 隐藏测量行与真实项共用 `NAV_ITEM_CLASS`，按选中字重测量。字号、内边距与间距同步改，否则「更多」收起判断偏差；当前项收起后指示条落在「更多」。
- 首页、`/douban` 与广场按 `activePath` 使用 `MobileChannelHeader`，`mobileHeader` 的标题和操作会被忽略。其他页用 `MobileHeader`，自带顶部区域的页传 `mobileHeader={false}`。
- 首页图标与文字入口只按意图预取（悬停、聚焦、触摸）。页面挂载和消息刷新不主动刷新首页 RSC。
- 仅同步地址参数时用 `window.history.replaceState(null, '', url)` 配 `useSearchParams()`。传 `window.history.state` 会携带 Next 的 `__NA`，路由跳过同步，重渲染或回退会恢复旧值。

### 页面状态

- `/api/server-config` 用 `no-store`，成功结果仅在标签页内存按账号和角色复用 5 分钟。身份变化失效，丢弃旧身份迟到响应，私有配置禁止持久化或进公共缓存。
- `SiteProvider` 在可见时每分钟、聚焦及恢复可见时检查过期。后台保存强读 `?fresh=1` 并跨标签页只广播失效；接收页强读，隐藏时保留意图。其他设备靠过期检查更新。
- 首页继续观看只在服务端取数后 5 秒内水合时复用记录与更新数，旧预取和回退数据重查。`playRecordStatesUpdated` 始终按键合并已展示项并校准计数。
- 首页 `loading.tsx` 的 `HomeClient` 无服务端种子，按用户名复用本标签页上次展示值；`playRecordStatesUpdated` 或写完后的 `userLibraryUpdated` 使其作废，再回落骨架。
- `UserMenu` 和 `/settings` 共用 `src/components/user-menu/`。站长版本标记统一走 `useHasUpdate()`，打开面板记下最新版本，经 `RELEASE_SEEN_EVENT` 同步各入口，后续新版本再提醒。
- 桌面播放详情与选集共用 `[data-play-detail-scroll]`，豆瓣摘要 `/api/douban/subject` 补资料，版式与简介长度、集数无关。只淡出底边，顶部渐隐会遮吸顶选集栏。
- 当前集只随集数变化自动定位，扣除吸顶条高度，保留用户手动滚动位置。
- 消息面板固定高度居中，列表、设置与评价详情在框内滚动，空、加载与错误框内居中，避免切换视图或已读时整体跳动。
- `/me` 子页与骨架只渲染内容，`app/me/layout.tsx` 的 `MeShell` 已含 `PageLayout`，重复嵌套会出现双顶栏与嵌套 `main`。
- 概览及骨架放 `app/me/(overview)/`，`app/me/` 根目录禁止放 `loading.tsx`，否则其他标签冷加载先闪概览骨架。

### 年度报告

- `/recap/[year]` 与 `/u/[profileId]/recap/[year]` 均为全屏层，layout 用 `RecapRoot` 引入 `recap.css` 和减弱动效规则，跟随站点主题，免套 `PageLayout`。
- 人称、昵称、年份切换与退出链接来自 `RecapAudience`（`lib/audience.ts`），禁止写死「你」或 `/me`。公开快照隐藏作息时 `buildSlides()` 跳过作息卡。
- 点击、滚轮与触摸只认舞台 DOM 内的事件，排除 portal 弹窗冒泡；`ModalShell` 打开时暂停键盘翻页。
- 手势翻页先让卡片滚到边缘。垂直居中用 `SlideBody` 的 `center`（`safe center`），直接 `justify-center` 会让矮屏顶部裁掉且滚不回。
- 桌面 9:16 舞台同时要求宽 ≥ 768px、高 ≥ 600px，单用 `md:` 会把手机横屏挤成窄条。

## 标签页标题

- metadata 页只声明页面语义，根布局 `title.default` / `title.template` 统一处理站名。各端共用 `src/lib/site-name.ts`，按配置、`NEXT_PUBLIC_SITE_NAME`、`IceTV` 依次取值。
- 根布局、metadata、公共配置投影和权限计算共用 React `cache` 的请求快照。读取失败交错误边界，标题不额外查作品详情；全局错误页独立提供通用标题。
- 动态页 layout 的 `metadata.title: null` 与 `DocumentTitleProvider` 成对，Provider 放在门禁、Suspense 和页面错误边界外。React 19 提升 `<title>` 但不去重，两套标题会受插入顺序影响。
- `src/components/DocumentTitle.tsx` 的 `useDocumentTitle()` 登记原文，Provider 追加 `useSite().siteName`，无登记时只显示站名，最终输出才转简繁。禁止直接写 `document.title`。
- 布局副作用随 Activity 隐藏撤销、恢复重登；按登记对象身份清理，防旧页面清掉新标题。
- [配置更新](#页面状态)后客户端立即重算标题。`SiteProvider` 仅在站名与服务端确认值不同时 `router.refresh()`，隐藏页和 `/play`、`/live` 及子路径延后，避免打断播放。
- 多实例可能命中[旧快照](data-storage.md#运行时配置)，未确认时按可见性轮询重试，至少间隔一分钟。迟到的服务端 props 仅作确认，禁止覆盖客户端配置。

## 动效

### 浮层与退场

- 缓动取 `globals.css` 的 `--motion-spring`、`--motion-spring-soft`、`--motion-ease-out`、`--motion-ease-in`；弹簧 `linear()` 有 `cubic-bezier` 回退。
- `prefers-reduced-motion` 下 CSS 由全局媒体查询降级，JS 动效自行检查。
- 浮层用 `data-open` 驱动 `motion-popover`、`motion-dialog`、`motion-backdrop`。菜单用 `--popover-origin` 和 `--popover-shift` 控制方向。
- 在播放页等不宜离开的场景查看他人资料用 `ProfileCardPopover`，卡内链接一律在新标签打开。
- `usePresence` 卸载比 CSS 离场晚约 40ms，避免主线程忙时截断动画。
- 居中弹窗用 `ModalShell`，标题、关闭与按钮复用 `src/components/modals/modal-styles.ts`。点遮罩关闭须在遮罩按下，面板拖选到外部松开也会在共同父节点触发 click。
- 弹窗超出视口由 `ModalShell` 外层滚动，居中容器使用 `min-h-full` 保证溢出时从顶部完整滚动；百分比高度对子元素不再是确定值，固定高度的弹窗在 `panelClassName` 使用确定高度（如 `h-[min(600px,calc(100dvh-2rem))]`）而不使用 `h-full`。
- 同次提交直接切换弹窗可沿用遮罩；切入方须静态导入，懒加载会留下无遮罩空档。内容须先请求再显示的弹窗传 `pending` 保持遮罩与关闭交互，不延迟 `isOpen`。
- 常驻弹窗传 `isOpen`，父级条件卸载会丢退场。关闭清空的目标用 `useRetainedValue` 保留稳定引用，每次渲染新建对象会反复 setState。
- 按需挂载的面板用 `useDeferredClose(onClose)` 的 `open` 和 `requestClose`，所有关闭入口等退场后再通知父级卸载。
- 内容放在 `ModalShell` 子组件内，每次打开重挂，首帧直接读本地初值，避免副作用补读造成跳动。
- Esc 只关最上层。自绘浮层先用 `hasOpenModalShell()` 避让；滚动锁用 `useBodyScrollLock` 只锁 `html`，同时锁 `body` 会改变滚动容器，让 `sticky` 顶栏移出视口。

### 导航与列表

- 导航用 `useSlidingIndicator`，定位容器内标 `data-indicator-target`。Web Animations 驱动 `transform` 走合成层，改成 `left` / `width` 会受换页主线程阻塞。
- 重挂的导航共用 `memoryKey` 才能从上次位置或未完进度续播；链接配 `usePendingTarget` 点击即切换。
- 整组切换以范围为 `key` 重挂，容器 `--swap-shift` 正负表方向，条目 `motion-swap-in` 配 `--stagger-index`，首次展示跳过。
- 收藏回弹和粒子只在点击后状态真翻转时播；评分由 `RatingInput` 用户改分时传 `pop` 给 `RatingStars`，加载和同步免播。
- `AnimatedCount` 首次静止，跨实体用 `key` 重置，避免把不同人的数字当增减。
- `useListLayoutMotion(keys)` 的 ref 挂定位容器，项根 `data-list-motion-key` 与 React key 一致。无法加属性时用 `matchChildOrder` 按直接子元素匹配；`ScrollableRow` 已内置，绝对定位虚拟网格不接。
- 删除项原节点放回作残影，其他项按 `offsetLeft` / `offsetTop` 做 FLIP，避开进行中的变换。首批、仅末尾追加、无共同项和大批增删直接切换。
- 分组列表整表共用容器，标题与空状态也带 key。分组各挂容器会在删空时丢退场和后组补位。

## 通用组件

### 浮层与返回

- 安卓返回只退可见的最上层。浮层按打开态调用 `useCloseOnBack`；手动进入的内嵌视图用 `useCloseSubviewOnBack`，容器通过 `BackContainerVisible` 在隐藏或退场时释放子监听。portal 浮层独立于原容器。
- 每层独立监听，避免重建打乱顺序。仅安卓启用 `CloseWatcher`，避免桌面 Esc 重复触发；不支持时保留浏览器返回。禁止 history 占位，以免干扰换源和滚动恢复。
- 下拉用 `src/components/Select.tsx`（表单 `field`、工具栏 `pill`），`AdminSelect` 包装 `field`。捕获阶段拦截 `<label>` 转发，避免点整行空白也展开。
- `Select` 与操作菜单 `MoreMenu` 挂 `body` 避免滚动容器裁切。长文本折叠用 `src/components/ExpandableText.tsx`。

### 反馈与错误

- 结果、错误、消息和版本提醒统一 `showToast()`（`src/lib/toast.ts`），由根布局 `ToastViewport` 渲染。只给用户主动触发且当前入口无可见变化的成功操作加提示。
- 同 `key` 提示原地更新并重新计时，默认按语气和文案去重。轮询提醒传固定键以便 `dismissToast(key)`；需用户留意用 `notice`，可带 `action`。
- `TOAST_LEAVE_MS` 须与 `.toast-*` 离场总时长一致，避免节点提前移除或残留。
- 一次失败只由操作最近层反馈。封装与通用写入 hook 抛错，表单和弹窗就地显示并保留草稿，其他用 error 提示。部分成功报两侧数量，只移除确认成功项。
- 展示错误经 `getErrorMessage(err, fallback)`（`src/lib/user-facing-error.ts`），仅信任 `DisplayableError`，避免透出网络或解析原文。`isAbortError()` 取消免提示。
- `socialRequest` 保留 `status` 和业务 `code`，`adminGet` / `adminPost` 只附状态码。
- `fetchWithAuth` 对普通非 2xx 直接抛 `ClientRequestError`，需接口文案、404 分支或冲突码用 `socialRequest`。
- `triggerGlobalError()` 也走 error 轻提示，调用方避免重复报错。
- 首次读失败用可重试的 `LoadErrorState`，禁止当空结果；翻页保留内容和游标，`usePagedQuery` 的 `retry` 重试失败页。收藏未知时禁用，读失败下次交互重查。
- 流式搜索中断保留结果、标未完成、禁止写成功快照。部分失败仅管理员与站长见源名和重试；全部失败无结果时所有人见无源名的 `LoadErrorState`。
- `ConfirmModal` 简单模式 `onConfirm` 返回 Promise 才会等待并锁取消和 Esc；成功关闭，失败要保留弹窗须在提示后继续 reject。
- [卡片菜单](reviews-favorites.md#入口复用)写锁由 `CardInteractionProvider` 按对象键与操作持有，放在菜单或卡片内会随卸载失效。

## 后台

### 表单与列表

- tab 在 `src/features/admin/lib/admin-tabs.ts` 注册、`AdminTabContent.tsx` 挂载，`useAdminTab.ts` 按注册表解析。
- 普通错误用 `src/features/admin/lib/notifications.ts` 的 `showError(err, fallback)`。
- `withLoading()` 只设状态，防重靠按钮禁用或调用方 ref。表单复用 `buttonStyles.ts` 的 `buttonStyles`、`inputStyles`、`checkboxStyles`。
- 单行控件和骨架共用 `ADMIN_CONTROL_HEIGHT_CLASS`，`field` 下拉传 `size={ADMIN_SELECT_SIZE}`。`ADMIN_PANEL_CLASS` 外框禁止 `overflow-hidden`，让行内下拉伸出，贴边子项自行补圆角。
- 设置用 `AdminSettingsGroup`、`AdminSettingRow`、`AdminStatusSwitch`；说明用 `description`，短状态用 `labelAddon`。行操作收进 `MoreMenu`。
- `AdminListToolbar` 条件偏离默认时传 `onReset`，一起恢复搜索、筛选、排序。名称与数值排序复用 `list-sort.ts`，仅完整手动顺序允许拖动。
- 勾选用 `useKeySelection.ts`，服务端分页用户列表只取 `useRangeKeys`。Shift 按可见顺序连选，配置重载清空勾选。
- 视频源权限的勾选筛选与源条件取交集。仅切换勾选条件时刷新快照，勾选、全选、搜索或换源条件均保留原列表口径，选项省略实时计数。

### 草稿与批量操作

- 只挂当前标签，设置表单和 `useSortDraft` 用 `useReportDirty` 经 `AdminTabContent.onDirtyChange` 上报 `src/app/admin/page.tsx` 的 `tabDirty`。复位与卸载须清除，放弃靠重挂。
- 标签切换、导航圆点、站内跳转和关页确认共用该状态，漏报会丢改动。排序只存 key 顺序，与最新服务端列表合并后比较顺序，刷新保留草稿。
- 未保存改动用 `AdminSaveBar`，挂载时接管 Ctrl/Cmd+S。表头放批量选择，批量操作用 `AdminSelectionBar`；两栏并存用 `AdminSaveBarPanel` 共挂一个 `AdminFloatingDock`。
- 浮动栏 portal 到 `document.body`，按侧栏宽度对齐内容列；原位由 `ResizeObserver` 跟随叠放总高度占位，保证列表底部滚出。

### 健康与统计

- 视频源与分类共用 `AdminHealthStatus.tsx` 模块级互斥，每行每个断点只留一个入口。浮层挂 `body`，内部滚动保持打开，页面或列表滚动关闭。
- 触发器占满列且右对齐，按可见子元素左缘定位，左侧放不下才上下展开，避免遮挡同列相邻行。
- 共用 `HealthPanel.tsx`、`HealthScore.tsx` 与 `health-styles.ts`，状态文案、样本门槛和统计口径按业务独立。分类健康列与检测指示器预留宽度保持分数对齐。
- 视频源表头、行与骨架共用 `video-source/sourceRowColumns.tsx`。质量、观看与线路成功率独立请求，首次各列用对应骨架，刷新保留旧值；「—」只表示无数据。
- 质量分数固定靠右，窄屏只留最严重告警或分数。详情保留原始比率，低样本维度降灰注明未计分，分层卡顿与有效样本总览分别统计。

## 本地设置

- `localStorage` 只经 `src/lib/browser-storage.ts` 访问，统一处理 SSR、隐私模式与配额异常；写失败可清理后重试。ESLint 拦截业务代码直接访问。
- 新设置先补 `src/lib/` helper，面板和消费方共用键与默认值。布尔开关用 `local-preference-toggles.ts`，其他偏好用 `local-preferences.ts`。
- 专用入口：豆瓣 `douban-source.ts`、快捷键 `player-shortcuts.ts`、源统计 `source-playback-stats.ts`、源与作品近期失败 `source-work-failures.ts`。
- `theme-preference.ts` 首屏脚本与 `ThemeProvider` 共用存储键和默认值；新增主题须同步脚本取值判断。

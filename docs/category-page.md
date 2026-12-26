# 分类页

本文说明 `/douban` 的查询状态、自定义分类身份与源站分类入口；数据来源见[源站分类](sources.md#源站分类)。

## 分类页

### 查询与导航

- `useDoubanFeed` reducer 整体管理查询、已加载页与加载状态。首屏、续页和重试共用 `fetchFeedPage()`（`src/features/douban/lib/feed-query.ts`），只接受当前查询正等待的页。
- `feed-store.ts` 在标签页按查询键恢复已加载页，期限从第一页算。只在客户端提交后写，确保硬加载时服务端与客户端初始存储都为空。
- 首页只用 `seedDefaultFeedPreview()` 预填默认查询，保留分类已加载数据与最近筛选。预览和分类续页属不同榜单快照，续页需补取分类首页防漏项，合并按 id 去重防 React 残留卡片。
- 运行时配置刷新会换数组，`useDoubanFeed` 按内容稳定分类与可浏览源引用，防列表重置重拉。
- 分类内换频道由 `useChannelNavigation` 用 `history.pushState` 只改参数。`PageScrollRestorer` 只管路径变化，`useDoubanFeed` 随新频道首帧同次提交回顶，提前滚动会露出旧列表顶部。
- 浅切换后 Next 路由树仍对应旧参数，后续 `router.refresh()` 可能把页面段当新段回顶，列表本身保留。

### 分类范围与筛选

- `src/features/douban/lib/custom-categories.ts` 的 `${type}:${query}` 同时是独立页 `/douban?type=custom&c=<身份>` 的 `c` 与源站分类一级筛选值。顶栏按 `type` 和组内首项的 `c` 高亮。
- 带 `c` 只看目标分类，同名独立源站频道按组展示。单项隐藏一级筛选，多源用 `Select variant='pill'` 切源，子分类提升到同一行。
- 有非独立分类或可浏览源时显示固定名称「分类」。该入口不带 `c`，「精选」仅含非独立分类，之后才是可浏览源；无精选时默认首源。
- 仅合并入口支持 `FeedQuery.source`。`source-browse-feed.ts` 用父子分类作两级筛选，源和条件只记标签页内存。各入口共用 custom 最近查询，超出当前范围回默认。
- 筛选骨架与页面共用 `getInitialFeedQuery()` 和已知子分类。独立多源用 `CapsuleSelectorPlaceholder` 预留胶囊行，其他源站分类先用「全部」占行；桌面按固定基准宽度换行，避免到数后增高。
- 父分类首屏空且有子分类，同次加载改取首个子分类。标签页记住空父分类，后续骨架与筛选都省去「全部」、默认首个子分类。
- 源站分类绕过豆瓣客户端的请求合并，`fetchSourceCategoryPage()` 须自行合并同地址在途请求。

### 游客边界

- 游客只知源站浏览是否可用，禁止请求源站列表或展示源站二级筛选。仅有可浏览源而无精选时整页提示登录，无可见筛选则隐藏筛选栏。
- 游客链接 `source:<频道名>` 登录后按频道名回落到独立组；净化后同名合并项与独立项身份相同时优先独立频道。
- 路由加载与实页共用登录提示，和 `AuthenticatedRoute` 共用 `page-container.ts` 可用高度，`PageLayout` 补手机频道栏高度。筛选栏自然占高，提示在余下空间居中，外层免列表留白。

# 评价、收藏与社交约束

本文说明评价、收藏库、观看状态、个人主页、关注、片单与卡片菜单的跨模块约束；存储通则见[数据与存储](data-storage.md)。

## 作品身份

- `normalizeWorkTitle()` + `normalizeWorkYear()` 定义评价身份（`src/lib/work-identity.ts`，由 `src/lib/source-match.ts` 重导出）。
- 标题归一化与换源、搜索聚合共用，改动会让存量评价静默失配、换源后无法继承。
- 换源候选另用 `playback-source-match.ts` 的 `isYearMatched()`，搜索聚合自行比较年份，改年份规则须分别核对。
- `title_norm` 与 `year` 由服务端计算，MySQL 保持 `utf8mb4_bin`。评价查询空年份通配，指定年份查 `year IN (?, '')`，PUT 命中空年份沿用原年份，避免重复。
- 收藏库关联评价先选精确年份，再退空年份。精确记录评分为空就保留空值；对外展示时精确记录私密也阻断回退，禁止先过滤私密再匹配。

## 评价

- 评分服务端先验 1.0–10.0 再 `Math.round(r * 10) / 10`，客户端精度与换算用 `src/lib/rating.ts`。正文上限共用 `src/lib/video-reviews.ts` 的 `REVIEW_CONTENT_MAX_LENGTH`。
- 私密评价仅作者可见，作品汇总、后台列表和后台删除均须 `is_public = 1`。首次公开时间与再公开通知见[关注动态](messages.md#关注动态)。
- 本人计数与评分索引用 `/api/reviews/mine?view=count|ratings`，禁止翻完列表取数。
- 本人评价按 `filter=all|public|private` 与 `content=all|rating|text|both` 取交集。仅评分、仅文字和两者都有互斥；两端 SQL 按 JS `trim()` 的空白集合判正文，写入拒绝双空，遗留双空只进全部内容。
- 可见性计数保留搜索和内容条件，`total` 始终是未筛选本人总数。编辑、删除按相同交集修正本地条目与计数。游标绑定搜索、可见性、内容、排序，旧版或条件不符返回 400。
- 取消收藏保留评价。播放页评价和标记评分面板保存时由前端补收藏，「我的评价」编辑只改评价。
- 评价、点赞、举报与关注写入口须服务端校验昵称，缺失返回 403 `NICKNAME_REQUIRED`。注册昵称与账号同事务，失败释放邀请码名额。

## 用户资料与关注

### 账号与昵称

- 每条 `users` 必有 `user_profiles`，建号同事务写入，初始化补齐。站长无 `users` 行，会话恢复按需 `ensureUserProfile()`。用户名先归一化再比较。
- 公开身份用 `profileId`、昵称与头像标识，登录名限服务端和后台。评价与回复的 `author.role` 只标作者为 `owner` / `admin`，归一化环境变量站长优先，其余取 `user_access.role`，普通作者省略。
- 删除用户须覆盖 `user_profiles`、`user_follows`、`video_review_likes`、`video_review_reports`、`video_review_replies`、`video_review_reply_reports` 的全部用户名列。
- 删除评价同事务清点赞、举报、回复和回复举报。
- 本人资料 `suggestedNickname` 仅作资料面板与首次设置草稿。已绑 LinuxDo 且昵称为空时，`providerUsername` 经 NFKC、过滤非法字符、按 Unicode 字符截到 16 字，仍违反长度或保留名规则则留空。
- 候选共用 LinuxDo 登录名顺序：原名、`_ld`、`_ld2`…`_ld99`，加后缀前截短主体。`isNicknameAvailable()` 按 `nicknameNorm` 判重，全占用留空。
- 建议只是读取快照，保存仍校验唯一性，并发抢占返回 409，表单保留草稿。

### 主页与关注关系

- 作品评价关注作者优先、再按更新时间倒序。游标绑定观看者摘要、作品身份和关注分组；旧版返回 400 后客户端重载首页。跨组不重不漏以翻页期间关注关系稳定为前提。
- 关注看法按人汇总，状态仅来自公开等级 2 或 3 的非直播收藏；公开评价的评分独立于收藏公开等级，遵守[精确年份优先](#作品身份)。
- `tasteMatch` 随他人主页首屏返回，本人和游客为 `null`。仅将本人评分（含私密）与对方公开评分配对，差值聚合只给本人。推荐排除本人已评价、在看或看过的作品，保留想看。
- 简介与主动选择的本命面向所有可访问主页的访客。本命独立于收藏公开等级，按保存顺序联查当前有效非直播收藏，只投影作品信息，取消收藏即退出，评分与状态另守隐私边界。
- 时长默认私密，仅本人或启用 `watchTimePublic` 才返回 `user_watch_totals` 终身累计的向下取整小时数，其他访客为 `null`。累计独立于统计保留期，升级足迹仅本人可读。

### 游客可见的主页

- `user_profiles.guest_visible`（`guestVisible`）默认关闭，仅本人资料返回。它控制能否访问，收藏公开等级和 `watchTimePublic` 独立决定展示内容。
- 登录 Guard 失败后统一经 `getGuestVisibleProfile()` 放行资料、公开评价与收藏、`GET /api/lists?profileId=` 和公开年度报告，存储层 `viewer = null`。未开放与不存在返回同一 Guard 响应，防账号探测；封禁按游客处理。
- 关注和粉丝名单始终须登录，游客仅见数量，隐藏评价回复。片单列表和计数只含等级 2。年度快照按登录可见范围汇总，无法拆分，游客响应清空片单统计。
- `/u/[profileId]` layout 将可见状态交 `ProfileAccessGate`，未开放展示统一登录提示。首屏预取带 `viewerId`，身份变化时丢弃不匹配数据并重查。
- 本人复制主页或报告链接统一用 `notifyOwnLinkCopied()`，未开放时提示需登录并允许当场开放。

## 评价回复

- 回复按评价作者、归一化标题与精确年份单层关联。提及只认同一评价的回复 ID，写入 `reply_to` 用户名、展示时解析当前资料，禁止解析正文 `@昵称`。长度共用 `REVIEW_REPLY_MAX_LENGTH`。
- 父评价转私密保留回复与举报，列表、[消息](messages.md#回复消息)与后台举报按父评价公开性过滤，再公开恢复。回复作者始终可删本人回复，管理员删除走独立后台 Guard。
- 删除用户清其评价下的回复、本人发送的回复及相关举报。仅被提及时置空 `reply_to`，保留他人正文。
- 后台举报游标 `reports-v3` 将评价与回复按举报时间、类型、评价身份和回复 ID 联合排序，旧版返回 400 提示刷新。

## 收藏库与观看状态

### 存储与推导

- 收藏按 `source+id` 存储。播放页 `isFavorited()` 单键读取当前源，禁止用收藏库观看状态推导收藏。
- 片单、评价等入口只保留源键。点播收藏提交空源名时优先沿用同键收藏的名称，再从当前用户可见的源中补全，缺失时显示源键；直播沿用直播源名称。
- 查询投影与 JSON 同写，正常写入经 `favoriteProjection()` 重建。改投影须升级版本并为支持范围回填，见[初始化与升级基线](data-storage.md#初始化与升级基线)。
- 有效状态与看过时间只在 `src/features/favorites/lib/library-storage.ts` 的 SQL 推导。收藏库、按作品查询、批量匹配与公开收藏共用，禁止前端或其他查询重复推导。
- 手动 `watch_status` 优先；有评分或末集进度 ≥ 90% 判看过，`series_status = 'ongoing'` 时末集只算追平。其余有播放记录为在看，否则想看。
- 列表与计数用 `libraryStatements()`（`/api/favorites?format=library`、`src/features/favorites/lib/library-client.ts`），预览用 `limit`。
- 统一要求 `library_valid = 1`，主页再加 `profileFavoriteOriginSql()` 排除直播，独立 COUNT 同口径。

### 筛选与可见范围

- `filter=all|planned|watching|completed` 与 `review=all|reviewed|unreviewed` 取交集，匹配到评价即已评价，含仅文字与私密。
- 状态计数保留搜索和评价条件，`total` 为交集数，`libraryTotal` 为登录计数所用未筛选总数。
- 游标绑定两维条件。状态修改与批量移出走 `POST /api/favorites/batch`，全选提交 `match: { q, filter, review }` 加排除项，复用列表 SQL，禁止先拉全量键。
- 收藏与本人评价筛选只存当前组件，首页快照按完整条件分开，新进入默认全部。计数 cookie 只存未筛选总数，切换与未知计数见[加载反馈与骨架](loading-skeletons.md)。
- `user_profiles.favorites_public` 对应 `libraryVisibility`：0 私密，1 仅收藏，2 加状态，3 加状态和评分，4 只加评分。状态与评分独立，均依附公开收藏，评分只取公开评价。
- 双向换算用 `src/lib/user-profile.ts` 的 `libraryVisibilityScope()` / `toLibraryVisibility()`，本人用 `FULL_LIBRARY_VISIBILITY`（3），禁止按数值大小推断权限。

## 目录收藏

- `douban+<id>` / `bangumi+<id>` 用 `src/lib/catalog-favorites.ts` 的 `isCatalogFavoriteSource()` 判定。后台、配置文件和订阅导入均拒绝 `douban` / `bangumi` 保留键。
- 目录按标题起播，依赖可播放源的刷新须跳过。
- 服务端按 `title_norm` 与年份合并目录和真实源收藏。最终键可能变化，调用方以 `saveFavorite()` 返回键为准。
- 保存后仍为目录键时后台调 `POST /api/favorites/catalog-bind`，传 `{ key }`。收藏页每标签页会话按账号传一次 `{}`，至多绑定两条到期项。
- 绑定复用 quick 选源、用户权限和回源预算，要求完整详情有剧集、标题身份一致、年份精确匹配。目录缺有效年份或详情判完结（含识别出的单集电影）永久跳过。
- 服务端维护 `catalog_bind`，重存保留，禁止客户端覆盖。失败静默保留目录，按 30 分钟至 24 小时指数退避；成功触发收藏刷新。
- 事务内复核目录快照，防旧结果覆盖并发修改或删除。真实源键吸收目录项，保留 `catalog_origin`、保存时间、手动状态与评价身份；基线见[收藏更新](tracking.md#收藏更新)。

## 片单

### 快照与写入

- 条目独立于收藏、目录合并和源移除，目录或无来源时不存播放源编号。按服务端归一化标题与精确年份去重，空年份与具体年份独立；重复添加返回已有条目，版本不变。
- 每用户至多 50 单、每单 200 部，数量检查和写入同事务。SQLite 用即时事务，MySQL 先锁用户资料再锁片单，覆盖无 `users` 行的站长。
- 元数据、条目与排序修改同事务维护计数、版本和更新时间。排序提交全部条目 ID 与当前版本；过期返回 409 `LIST_VERSION_CONFLICT`，先刷新再重排。版本有效但集合不符返回 400。
- 广场和无作品匹配的个人摘要用窗口查询只读每单前四项封面；带匹配时读完整条目，保证 `contains` 与 `containsItemId` 正确。
- NSFW 过滤只在服务端响应边界生效，保留持久化快照。摘要仅有封面 URL，存在被过滤源时另读有界详情，重建封面和条目数，详情骨架同范围。

### 可见性与计数

- `user_lists.is_public` 对应 `visibility`：0 `private`、1 `members`、2 `everyone`。本人可读全部，登录访客须 `is_public >= 1`，禁止写 `= 1`；游客 `viewer = null` 只读 2。
- `GET /api/lists/[id]` 与 `GET /api/lists/plaza` 向游客开放，他人主页片单列表另受[主页门禁](#游客可见的主页)限制。本人列表与全部写入须登录。
- 除失效收藏占位与取消外，他人私密、无权写入和不存在统一 404。`/lists/[id]` 不挂 `AuthenticatedRoute`，游客遇 404 显示登录提示，卡片只保留播放。
- 公开作者只给 `profileId`、昵称、头像种子与等级，登录名留在服务端。登录详情复用收藏库 SQL 批量匹配本人状态，空年份通配，按条目计进度；下一部优先顺序首个在看，再取首个未看过。游客省略状态与进度。
- 主页 `listCount` 与对应列表同权限，含空片单。广场计数和查询仅含非空且有作者资料的片单。详情预览无被过滤源时只查片单行，预览不计浏览量。
- `user_lists.view_count` 只记非作者详情访问，独立自增，保留 `version` 与 `updated_at`，计数失败只记日志。登录按归一化用户名，游客按 `getClientIp()`，未知 IP 跳过。
- 同访客同片单 24 小时内计一次，进程内有界淘汰最旧项，多实例、重启或淘汰可多计。游客 IP 可伪造，见[信任边界](../AGENTS.md#外部请求与客户端-ip)。
- 广场 `hot` 按 `view_count + like_count * 10`、`new` 按更新时间降序，同值片单 ID 升序。SQL 游标含排序值和 ID 并绑定排序方式，非法排序或游标返回 400。

### 收藏与失效片单

- 片单收藏使用 `list_likes`、`user_lists.like_count` 和 `liked`。写入须登录与昵称，只能收藏可读的他人片单，游客详情 `liked` 恒为 false。
- 按片单与归一化用户名去重，同事务按实际收藏行重算数量，收藏、取消与重复请求均保留版本和更新时间。
- 作者删单、注销或转私密仍保留他人收藏记录；收藏者注销才清本人收藏。`list_likes.list_name` 仅存最后对登录用户可见的名称，收藏时写入，元数据更新后等级 ≥ 1 才同事务同步。
- 转私密及其后私密改名保持快照，初始化保留已有值，含空快照。`DELETE /api/lists/[id]/like` 允许撤回本人失效收藏，片单存在则仍重算，失效响应 `likeCount` 为 0；不可读且未收藏返回 404。
- `GET /api/lists?scope=saved` 仅本人最近 500 条，含失效项，按收藏时间倒序、同时间片单 ID 正序。与 `profileId` 及作品匹配参数互斥。
- `SavedListSummary` 的 `available` 返回过滤后摘要、`savedAt` 与广场同口径 `owner`。`deleted` / `private` 只给状态、ID、名称快照及 `savedAt`，禁止泄露私密现名、作者、封面、简介和条目数。
- `saved_list_count` 经 `list-count-cookies.ts` 在登录、读取与写入时同步，按接口上限截断，含失效项。

## 入口复用

- 根布局 `WatchRecordProvider` 与 `ListPickerProvider` 分别挂载标记评分和加入片单。入口用 `useOpenWatchRecord()` / `useOpenListPicker()`，返回 null 时隐藏。
- 评价编辑复用 `src/features/reviews/`。
- 右键与长按菜单由 `src/components/card-actions/actions.tsx` 的 `buildCardActions()` 统一排序，卡片只决定提供哪些项。
- 跳播放的作品封面统一用 `src/components/card-actions/useMediaCardMenu.ts` 的 `useMediaCardMenu()`，返回值整体展开到 `<Link>`，保留触屏短按跳转。目录作品可能换绑，收藏交标记评分面板。

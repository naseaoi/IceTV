# 起播、容错与换源

本文说明点播选源、起播等待、故障恢复和换源时必须保持的时序与身份边界。

## 起播与起播等待

### 先决定目标，再创建播放器

- 标题入口的 quick 与完整搜索各自限时（`STARTUP_SEARCH_TIMEOUT_MS`），截止时间覆盖正文读取。quick 超时转完整搜索；完整搜索经 `src/lib/search-stream.client.ts` 流式读取 `/api/search/ws`，首批结果立即合入、后续约 200ms 节流增量合入 `availableSources`（保留已有详情与剧集），`sourceSearchLoading` 直到搜索真正结束才为假。标题入口首个匹配候选到达后留 1500ms 收集更多候选，期满或搜索结束即进入选源决策；已确定可播详情后，迟到候选只补充 `availableSources`，不改已选源、集与进度，后续详情写入也须合并而非整体覆盖。开启自动换源且首批候选详情均不可用时，在原搜索截止时间内等新候选并补读对应历史，等待不占换源名额。未收到 `complete` 就断流或超时时，有匹配结果则保留并按搜索结束，无结果、请求失败或全部源失败报「播放源搜索失败」，仅搜索结束无匹配才报「未找到匹配结果」。共享流式任务取消或超时只结束当前订阅者，最后一个订阅者离开才断开连接。
- 无 source/id 时，`GET /api/playrecords?title=&year=` 与可用的 quick 并发，限时等本人最近记录。命中则中止 quick，改固定源恢复集与时间。服务端按保存时间倒序扫描最近 500 条标题投影，用 `normalizeWorkTitle` 匹配，更早记录不参与。
- 固定源详情失败且搜索也找不到原源时，按标题入口逻辑选备选，起播后提示一次并同步地址；带指定 `source + id` 入口须等到该源自身的搜索结果或失败事件，或搜索结束，才能判定原源找不到，不能因提前决策误换源。原源有意图或记录只迁移集号，越界回首集；没有则留给候选自己的记录恢复，强写首集会覆盖已有进度。
- `setLoading(false)` 前经 `usePlayProgress.ts` 的 `waitForHistoryRestore()` 确定集与续播点。`loading` 期间不派生 `videoUrl`，否则会先按默认集建播放器，白发清单和逐集解析请求。
- 常规历史读取受 `HISTORY_RESTORE_WAIT_TIMEOUT_MS` 限制；已进入起播决策时，等该决策对详情或下一集进度的有界等待结束。只读当前源或已确定候选的记录，见[进度保存](watch-history.md#进度保存)。
- 超时放行后仍接受迟到历史。同集只改续播点；实际换集才开启新播放意图、中止候选详情请求并重新显示遮罩。
- `detailSnapshot.ts` 快照可能已用于历史定位。后台详情替换时用 `src/lib/episode-groups.ts` 的 `remapEpisodeIndexToDetail()` 按分组身份换算，靠前组新增剧集会使旧绝对索引指向上一集。

### 外壳与操作门禁

- 从首帧保留播放器外壳。搜索、详情、历史与缓冲共用加载层，`loading` 放行只换文案，收起等媒体门禁。路由回退与真实页面都关闭遮罩挂载淡入，避免交接闪烁。
- `hasStartupSource()` 只读地址选首帧文案，读取会话存储会让硬加载水合不一致。
- 初始化独占目标直到决策放行。面板、竖屏换源选集与设置、滑动、键盘和媒体会话切集都遵守 `loading`。重新测速、刷新和补源也可能回写详情。决策完成即恢复操作，无需等媒体缓冲。

### 起播预算

- 无进展窗口 W 取 `VodPageTimeoutSeconds`、源站起播下限与有效分片首字节超时的最大值。HLS 从拉清单计，清单成功、分片字节增长或完成续期；原生从 `loadstart` 计，缓冲增长与 `loadedmetadata` 续期。
- 每源独立总预算 T = 4W。自动模式首路最迟在 3W 让路，回落重置无进展时间但保留总起点，给第二路至少 W。首次媒体尝试合计至多 `(1 + AUTO_SOURCE_SWITCH_MAX_ATTEMPTS) × max(T)`，另有页面轮询粒度。
- 自动换源从候选详情请求重计，详情最多用 W，超时可用有效搜索详情。未命中缓存的懒解析从请求起登记。准备与媒体沿用同一起点，共用 T；等待在途候选搜索只受搜索剩余截止时间约束。
- 首次普通详情与历史由 `loading` 隔离，不占媒体预算。准备阶段或媒体运行时登记起点，页面轮询只读预算。W 负责页面回落与换源，分片请求归 HLS 策略，详情请求另设中止计时器。
- 起点、进展与判定统一用 `playerLoading.ts` 的 `getVodStartupNow()`，不能混用 `performance.now()`。隐藏时冻结且不判超时，回前台留宽限，避免锁屏误换源。独立请求中止仍按真实时间。
- 首次起播确认永久关闭本轮 idle / total 预算。此后只计独立停滞窗口，播放推进或真实下载进展续期。线路和换源尝试仍归本意图，新意图才全部重置。
- 运行时显式传起播确认状态。资源等待在起播前冻结并扣除 idle / total，起播后连同 429 阻断与排队只冻结并扣除停滞时间，保持 settled。缓冲耗尽且无等待、无进展仍可超时。
- 懒解析与测速按 `sharedPlaybackTask.ts` 的消费者计数取消，最后一个退出才中止底层请求，同轮预热可让正式播放接管。probe 与 playback 在途键分开。

### 首帧与缓冲

- `playerLoading.ts` 统一判定续播已落地、seek 已结束、当前位置首帧可显示及连续前向缓冲达标，再随实际起播收起遮罩。合并音视频轨对齐留下的小缝，片尾不足阈值时缓冲至结尾即可，容忍时长误差。
- 写入 `currentTime` 早于 seek 完成，`paused === false` 也可能早于解码完成，两者都不能替代首帧门禁。恢复目标保留到起播确认，避免请求播放与 `playing` 之间又按从头播处理。时长未知导致 seek 失败仍保留重试资格。
- 每轮首次起播前关 `autoplay`，只在达标后由 `requestInitialPlayback()` 请求播放，否则浏览器可能在分片末尾凭首帧提前开播。自动播放被拒也须先过缓冲门禁，再按暂停就绪放行；确认后按停靠状态恢复自动播放语义。
- 复用换集先暂停旧集，防止 `switchUrl` 按旧播放态自行播放。新集重走门禁，旧线路释放不得重开新会话的自动播放；复用换集的 `video:loadedmetadata` 续播纠正与 `video:canplay` 延时恢复均须校验当前播放身份，避免快速切集串进度或回写失效实例。
- MSE 追加不保证派发原生 `progress`，HLS 分片写完须经运行时事件再评估；原生设 `preload: auto`，靠媒体就绪与 `progress` 评估。已起播且无恢复等待时，`FRAG_LOADED` 只保留采样与统计回写而不更新 `realtimeLoadSpeed`，`finishInitialLoading()` 不重复写状态或派发事件。

### 起播后的线路恢复

- HLS 与原生回落都开启加载等待，恢复后收起遮罩与线路提示。已起播且暂停时后台换路；等待中用户暂停也不会再有 `playing`，落点到达且画面就绪即可结束等待，资源等待同理。
- 起播后就绪事件只恢复位置和更新加载态，播放与暂停归用户。HLS 换址重挂媒体会重置自动播放资格，回落时临时关 `autoplay`，下次 `play` 或运行时释放再恢复，否则暂停的视频会自行播放。
- 已起播回落只写 `pendingInitialResumeTarget`，落地即消费。**不能写 `resumeTimeRef`**，它仅首次起播清空，残留会使每次 `canplay` / `progress` 都跳回回落点。
- 恢复只补报线路成功；每加载会话的起播通知和源成功统计各一次。原生与 HLS 共用受管回落入口，释放时一并清除并解除旧会话连播资格。
- 原生播放中错误同样回落或换源，重载用 `resolveActivePlayTime()` 保留目标集续播点。离线错误留到联网处理，监听随运行时释放。

## 容错与换源

### 先分清坏档与坏线路

- 分片首字节超时只取 `VodFragmentTimeoutSeconds` 与 `vodSourcePlaybackPolicy.ts` 的源站下限，自动路由失败窗口由此派生。独立设置会让窗口短于相邻失败间隔，`auto` 永远凑不满阈值。
- 至少两档可区分的 HLS 都支持画质菜单与失败降档。`vodQualityPolicy.ts` 只登记有专属策略的源，其余用 hls.js 自动码率。手动锁档不自动降档。
- 默认档只锁初始探测窗口，分片成功不结束计时，到期只放开 ABR，不重启加载。西瓜的默认档、自动起始档与上限一致，设有自动下限，档内由实际传输带宽决定；缓冲水位和 429 不额外触发降档。
- 失败档取错误载荷的子清单 `context.level` 或主轨 `frag.level`，不能用当前播放档猜。仍有未试线路时，仅当前线路本次清单已有其他档主轨成功才先降档，否则按[线路回落](playback-lines.md#线路检测)处理。
- 线路用尽后降档是判源失败前的兜底，此时不写代理成功记忆。降档把 ABR 上限压至目标档，新清单解析时解除。
- `VodSourceAttempt.qualityDowngradedRoutes` 限每源每路一次，降档不重置起播预算也不占换源名额。非致命错误时 hls.js 仍在加载，只改档位，不调 `startLoad()`。

### 本站资源保护

- 带 `X-IceTV-Resource-Limited: 1` 和 `Retry-After` 的 429/503 走受管恢复控制器，保留加载反馈、暂停预算并有限退避。`isVodRuntimeWaitingForResource()` 期间由运行时按时补拉，`play` 等入口不得提前 `startLoad()`。
- HLS 重试耗尽、换源取详情受限、普通或强刷懒解析受限，共用 `useSourceSwitch` 暂缓终态：停加载、行内等待重试、错误层手动重试。强刷显式返回 `deferred`，不能落入线路回退或 403 源失败。
- 明确暂缓只校验意图和是否已有其他流程接管。即使强刷收尾时离线，也要清理当前运行时并展示服务器繁忙；恢复联网仍等手动重试。
- 暂缓守卫覆盖迟到超时与恢复失败，不写测速失败、本机失败记忆或失败上报，不自动换源。新意图或显式重试才解除。
- 密钥和分片随请求取消，共享清单最后一个消费者离开才中止回源，后台刷新独立。

### 上游 429 与排队

- 普通 429 覆盖各源主子清单、密钥与分片。`vodHlsRateLimitLoader.ts` 补回 hls.js loader 重试，退避参数在 `vodAutoRoutePolicy.ts`；重试留在 loader 内，不逐次计线路失败、换档或进入致命恢复。
- 优先可读的 `Retry-After`，跨域可读性取决于 CDN 的 `Access-Control-Expose-Headers`。缺失时指数退避加抖动；要求超过剩余预算直接结束，不能截短后提前请求。
- 每个 loader 请求从首次 429 起限制次数与墙钟时间，含最后一次在途请求。主机阻断截止时间共享，下一片重试预算独立。耗尽只交付一次失败，直接尝试剩余线路或判源失败，手动锁档也适用。
- 退避与分片排队复用资源等待，暂停预算与卡顿恢复，计时器随受管清理取消。等待与遮罩独立：起播前提示限流，起播后正常播放或暂停时静默，退避开始或 `waiting` 时确认缺后续帧且需补缓冲才提示。
- 退避结束给已起播会话补一次卡顿确认，再由跳洞或补拉接手，浏览器未必再次派发 `waiting`。收起遮罩沿用就绪与起播门禁。

### 恢复与释放

- 其余 HLS 致命错误统一走 `src/lib/player-utils.ts` 的 `createHlsFatalRecoveryController()`，点播直播共用。直接 `startLoad()` 会绕过恢复上限，坏流反复重试而不回落或换源。
- 停源用 `runManagedVideoCleanup()`；只调 `stopLoad()` 会被待执行重试或后续 `play` 重新拉流。
- 点播与直播都移除 Artplayer 内建 `video:error` 重连。它延迟重设 `art.url`，能在换源或销毁后复活旧运行时。自定义清单加载器还须校验播放器未销毁且 video 仍属于它。
- 离线 HLS 网络错误不计失败也不回落。若 fatal 已停止加载，`online` 后只对当前、未结束且 `loadingEnabled` 为假的会话补拉一次。须仍在等首次起播或已起播未暂停；首次等缓冲的暂停不是用户暂停。监听随清理移除。
- 仅 `handleFragmentLoaded()` 确认同类型分片到达失败位置才算恢复并清零线路失败计数。恢复时早期分片常命中浏览器缓存，任意成功即清零会使坏流永远达不到上限。
- `hls.startLoad()` 会中止在途分片并重下。起播与 play 仅在 `hls.loadingEnabled` 为假时补拉；卡顿恢复避开在途分片与增长中的缓冲。清单从未成功、没有 level 时须按原线路重新 `loadSource`。
- `createHlsConfig()` 保持 `enableInterstitialPlayback: false` 与 `testBandwidth: false`（多码率起播由初始带宽估计走 `firstAutoLevel`，不额外拉取丢弃式测速分片），省略无效的 `minBufferLength` 及自定义 loader 下不生效的 `progressive`。插播控制器挂载时会把仍为零的 `currentTime` 误判为偏离续播点，重复 `startLoad` 中止首片，升级时须复核。
- 点播清单、子清单与密钥策略统一由 `vodSourcePlaybackPolicy.ts` 的 `buildVodHlsLoadPolicies()` 生成，并在新建、复用实例与线路回落时写入 `hls.config`（`manifestLoadPolicy` / `playlistLoadPolicy` / `keyLoadPolicy`），不依赖废弃的 `*LoadingTimeOut` 字段。策略上限为：存在可回落线路时错误重试 1 次（500ms）、超时重试 0；无备选线路时错误重试 2 次（起始 1000ms）、超时重试 1，超时沿用各源配置（西瓜 30 秒）。子清单由 hls.js 错误控制器而非 loader 执行重试，线路回落、换档与页面预算可提前接管。

### 懒解析与签名地址

- 客户端与服务端实例签名缓存均有时限，取可识别到期信息的最早值并留传输与时钟余量，含 `t`、`expires_at`、`sign` 末尾时间戳。稀饭拒绝进入余量窗口的地址。
- 缓存过期只影响下次取址。原生 MP4 长暂停后仍用原地址，媒体错误没有 HTTP 状态，签名过期须重新进入或选集。
- 仅当前懒解析地址的 HLS 主子清单、密钥或分片明确 403 时，`PlayPageClient` 用 `forceRefresh`（`refresh=1`）跳过两端缓存。同一意图同源同集最多一次，普通直连地址不强刷。
- 等待强刷时停加载、计资源等待，上限用 `idleMs`，运行时释放便中止。成功即使同址也重载，浏览器缓存优先强刷，迟到预热或测速不得覆盖。失败与主机标记顺序见[线路检测](playback-lines.md#线路检测)。
- 清单、密钥和分片代理须保留上游 HTTP 错误状态，正文用固定文案；统一改成 500 会静默破坏强刷与线路分类。

### 换源决策与并发

- 自动换源取用户本地开关，默认值由 `SiteConfig.AutoSwitchSource` 提供。页面超时、恢复耗尽和懒解析失败汇入 `useSourceSwitch.ts`，共用离线与意图守卫。网络加载失败先试当前源剩余线路。
- 开启且有名额时，搜索未结束但已有可用候选即按现有排序直接选用；候选用尽且 `sourceSearchLoading` 仍为真时，停失败源并等新候选到达后重新排序继续，等待不占名额。搜索结束仍无目标才展示失败。该状态只归 `usePlayInit.ts` 完整搜索，详情返回不结束搜索；截止用 `STARTUP_SEARCH_TIMEOUT_MS`。
- 换集、重试等新意图先 `resetAutoSourceSwitch()`，取消等待、递增代次并中止候选详情。手动换源和离页同样使等待失效。解析正文后再次核对身份，防止忽略中止信号的旧请求覆盖新集。
- 旧源超时、错误、起播和统计回调先用 `getVodRuntimeSourceUrl()` / `pauseIfVodRuntimeReleased()` 确认加载身份，换源中再查 `sourceSwitchInFlightRef`。懒解析换集先清空地址，此时回退旧运行时会把旧集进度带入新集。
- 普通候选与详情共用 `vod_play_url` 解析。已按集身份确认 `preserveProgress` 且目标非懒地址时先提交起播，后台刷新 `/api/detail`。懒源搜索与详情可能结构不同，仍先等详情，最多 W。
- 后台刷新共用中止控制器与代次，只有新详情仍含当前集才换算索引并提交。缺当前集保留已提交候选，交播放失败路径处理，禁止起播中途跳集。

### 集身份、进度与清理

- `resolveSourceSwitchEpisodeAnchor()` 的详情和索引是一对。起播前连续换源沿用首次锚点，不能与中间源绝对索引取最大值，否则特别篇会让集号后移。显式换集或新源起播才清空。
- `clearTargetEpisodeProgressRef` 为真时目标集尚未起播，播放器时间属于上一集。换源或重试只取 `resumeTimeRef`，可能是每集进度、giri 跨组继承或迟到历史，不能归零。去广告重建也用 `resolveActivePlayTime()`。
- 每次换源后等 `usePlayProgress` 的 `onSaved` 首次成功才清理。自动播放被拒时首帧也能触发起播回调，零进度却不会保存，提前删旧记录会丢失继续观看。
- 旧播放记录只由[服务端去重事务](watch-history.md#进度保存)合并删除，换回本页曾用源也要重新去重。
- [跳过配置迁移](playback.md#播放偏好的保存)先登记再 `setCurrentSource`，否则目标加载看不到登记。`getFreshSkipConfig()` 以当前账号未取消的服务端响应为准，乐观值不能授权删除。
- 删除旧配置须同时满足：目标首次进度保存成功、目标配置已确认存在或迁移写入成功、旧源在途配置写完。空旧配置、迁移失败或用户修改抢先均保留旧副本。
- 清理绑定独立换源代次而非播放请求代次。同源切集保留资格，再换源、回退或卸载取消未发出的清理。

### 播放地址与标题

- `buildPlayPagePath()` 生成 `/play/[source]/[id]`，入口仍可用 `/play?…`。`.`、`..` 即使编码也会被折叠，退回 `/play?source=…&id=…`。无法解码的路径不渲染，路由页以 404 兜底。
- 客户端从 `usePathname()` 经 `parsePlayPagePath()` 取身份。缩址后前进后退可能恢复旧路由渲染结果，服务端参数未必匹配地址。
- 详情落定或换源提交用 `replacePlayPageUrl()` 调 `window.history.replaceState(null, …)`。沿用 `window.history.state` 会使路由失同步，后续更新把地址改回旧源；`router.replace` 则会重新请求服务端组件。
- 页面状态与 `usePlayInit` 仅挂载时读参数，不能随 `useSearchParams()` 重跑。缩址只删入口参数，可能早于面板挂载；`tab=reviews` 等由消费方使用后立即移除，避免换源再次触发。
- `rememberPlayReturnTo()` 按播放地址在 sessionStorage 有界保存 `returnTo`，返回走 `readCurrentPlayReturnTo()`。带标题等入口参数视为新进入，缺来源时清旧值；缩址后刷新沿用，换源随地址迁移。
- 规范地址无标题，候选搜索用详情标题与年份。原源详情不可用时取本人该源播放记录标题转搜，两者皆无才报未找到匹配结果。
- 播放 layout 的 `DocumentTitleProvider` 在门禁、Suspense 与错误和 404 边界外，配 `metadata.title: null`，见[共享标题入口](frontend.md#标签页标题)。
- `usePlayMediaSession` 沿用已有详情，决策中省略默认集，单集省略集标签，撤销登记后显示站点名。

# 缓冲、分片缓存与去广告

本文说明客户端清单和分片的缓冲预算、缓存复用、预取与广告过滤边界。

## 缓冲

- hls.js 取 `maxBufferSize` 折算时长与 `maxBufferLength` 中的较大值作为目标，不能靠前者限制 SourceBuffer 字节数。
- 控制器按码率把前向字节预算换成 `hls.config.maxMaxBufferLength`。优先用实测码率，未知时沿用原配置，极高码率保留最少秒数。
- 西瓜桌面放宽时长目标以利用 CDN 宽松时段。移动端、低内存、省流量和慢网保留共享小缓冲。动态字节预算和浏览器实际配额仍会收紧，配置上限不是实际缓冲量。
- `bufferFullError` 非致命，hls.js 会降上限或清空缓冲重下。控制器按实际配额继续收紧，此时可低于最少秒数。**不计失败、不 `startLoad`、不抬回旧上限**，否则同一分片反复撞配额。

## 分片缓存与预取

### 键与线路

- 清单改写时变化的分片参数（签名、切换标记等）须登记到 `src/lib/segment-cache-key.ts` 的 `VOLATILE_SEGMENT_PARAMS`。SW 和页面内存共用归一化键，漏登只会静默未命中。
- `fragmentMemoryCache.ts` 命中时回填原始首字节与传输耗时。写入方须记录真实下载耗时，否则 ABR 把内存交付当成超高带宽而误升档。
- 播放、测速、可信候选验证和下一集预载共用[线路快照](playback-lines.md#线路检测)与 `buildVodProxyUrl()`。直连清单保留原址，其余携带一致的线路和源标识，才能命中同一服务端分区。
- 清单直连只跳过服务端清单预热，分片仍可预载。`relay` 预热 raw 清单，分片直取改写后的源站地址。SW 只缓存代理分片，直连靠浏览器与页面内存。
- `X-IceTV-Warm-Only: 1` 只填 raw 缓存，照常鉴权、校验 URL，真实回源计额，返回 204 且省去改写和正文。不可缓存的已知签名地址校验后直接 204，直播忽略此头。
- 测速与预载按每层响应的最终 URL 解析相对地址，不能沿用重定向前或父清单地址。

### 预热时机

- 当前集与候选清单在起播前预取，候选用于起播失败后的自动换源。下一集逐集解析、清单预取与预连接由 `scheduleNextEpisodePreload()` 的 `warmUp` 调度，真实起播且达到 `healthyBufferSeconds` 后每集一次。
- 关闭连播或开启省流量时跳过下一集预热。分片预载另受片尾窗口限制，西瓜跳过媒体预载。
- 详情请求和入口预热经 `video-prefetch.ts` 的 `fetchSharedPlaybackDetail()` 按账号、源和 ID 短时共享在途与成功结果，成功写快照，失败不缓存。完整搜索可接管同标题在途预热，quick 首播不能等它。
- 继续观看、历史、常看和片单卡片经 `usePlaybackIntentPrefetch()` 延迟响应 hover / focus，遵守省流量，不能可见即预热。单源搜索卡片跳转前可存普通源详情快照；懒解析源仍等完整详情。
- `src/lib/source-playback-stats.ts` 的常用源统计键是站点 `SearchResult.source`，误用测速与自动换源的 `{source}-{id}` 会静默查空。

### 西瓜媒体限流

- CDN 按 IP 计媒体请求次数，画质共享额度，子清单可能仍返回成功。正常分片频率已接近严格时段额度，预取、测速和切档重拉都会挤占播放；固定配额又会浪费宽松时段。
- `vodSourcePlaybackPolicy.ts` 对 `xgct-video.bzcdn.net` 串行分片、初始化媒体和密钥（含代理地址），清单豁免。`vodMediaRequestThrottle.ts` 按主机保留 `blockedUntil`，换集、换路和重建仍有效。
- loader 首次请求与每次内部重试均排队。`FRAG_LOADING` 已启动 abandon 检查，排队时起点设为未来值避免被判慢；放行再记真实起点，带宽和 TTFB 排除排队。
- 429 先登记主机阻断再释放并发位，到期继续串行。等待暂停起播预算与卡顿恢复，[429 墙钟截止](playback-recovery.md#容错与换源)独立生效。
- 西瓜跳过所有主动测速（含竞速与强制），网速和画质靠播放回写。逐集解析和清单预热照常，当前集仅由 HLS 加载器补缓冲。
- 完整内存命中可用，前缀命中改走受控整片加载，直接 Range 补拉会绕开主机阻断。
- 其余网络错误可带绕缓存头恢复；429 响应禁止缓存，重试沿用原 URL 且省略该头，避免额外 CORS 预检。

## 去广告

### 过滤边界

- 服务端缓存原始清单并改写地址。播放器与下一集预载在客户端共用 `ad-segment-detector.ts` 的 `filterM3U8AdsForSource()`，遵守用户开关。
- 播放器加载器可跨源复用，每次从 `detailRef.current` 取源；预载按当前会话源。主机异常检测经 `resolveSegmentAssetUri()` 还原代理地址，以响应最终清单 URL 解析相对地址，保证直连与代理判定一致。
- `ad-filter-strategy-registry.ts` 的专用规则与 `playUtils.ts` 通用过滤二选一，避免二次重建。通用重组单独保留全局标签，按原序补回删块中跨块生效的 `EXT-X-KEY` / `EXT-X-MAP`，保留真实断点。
- 新源先组合已有信号与时间轴策略，表达不了才扩展检测器。用源站 fixture 验证广告删除、正片保留和时间轴边界。
- hls.js 1.7 默认 `preferManagedMediaSource: false`，两者都有时用标准 MediaSource。仅支持 ManagedMediaSource 的设备经 blob: `<source>` 挂载。
- `ensureVideoSource()` 须保留 blob: 首位，原址只追加作 AirPlay 备选。Safari 若选原生 m3u8 会绕过客户端过滤。

### 专用信号与连续时间轴

- `rycj` 组合已知模板、25fps 网格与主机异常。同一广告跨集、作品和 CDN 字节一致，只有文件名随机，可用整块 EXTINF 序列精确匹配 `adTemplates`。新素材须用实际分片比对字节后补模板和 fixture。
- 网格检测先从全片推断正片帧网格，只删全部落在 0.04 秒网格且含非正片整帧时长的块。23.976fps 与精确 24fps 对整秒的判定不同；正片为 25fps 或帧率未知时停用该信号。
- 片尾字幕和静态画面常按整秒切片。禁止按整数规律、粗网格或局部时长偏移判广告，会成片误删 25fps 正片。
- `rycj` 按固定片数插 DISCONTINUITY，块时长随镜头浮动。周期只按片数判，加时长集中度门槛会使 `ad-filter-manifest.ts` 跳过连续化重建。
- `czzy` 清单无广告，每五片插断点但时间戳连续。只用主机异常信号并连续化重建，通用首尾短区间规则会删掉正片片头和片尾。
- 时间戳连续的伪断点会让 hls.js 反复对齐音视频，接缝补静音并推迟视频，造成周期卡顿。清单侧只能去伪断点，分片内缺音频帧仍由 hls.js 补静音。

# 特殊源适配

苹果 CMS 接口之外的源站如何注册、搜索和逐集解析。

## 特殊源注册与逐集解析

### 接入边界

- `src/lib/downstream-sources/registry.server.ts` 统一声明站点识别、搜索、可选详情、逐集解析、分类与 quick 能力，供搜索、后台检测及播放入口分派。缺详情函数时沿用普通 CMS 详情与配置的详情页回退。
- `src/lib/downstream-sources/<源名>.ts` 按 API 主机识别，优先用 `shared.ts` 的 `matchesSiteHost(site, domain)` 匹配域名及子域。特殊后缀可单独判断；禁止匹配路径或查询参数，避免误认普通 CMS。
- `omitSeasonInSearch` 声明按片名搜索、在本地匹配季数，兼容季数前有无空格的标题。仅欧乐、Giri、稀饭开启，见[匹配规则](search.md#权限与匹配)。
- `canStartFromSearch` 与逐集解析能力分别声明，只允许跳过详情等待，仍须通过 [quick 候选检查](search.md#快速起播)。分类能力见[源站分类](sources.md#源站分类)。
- 分组详情同时给出 `episode_groups` 与 `episode_group_kind`。干饭 `source_cn`、Giri 字幕与音轨属 `lines`，西瓜卡通 `volume-title` 属 `seasons`。见[分组与集身份](watch-history.md#分组与集身份)。
- 在 `src/lib/__tests__/special-source-registry.test.ts` 补站点、函数与合法懒路径样例，覆盖识别互斥和各入口分派；适配器单测用精简实测夹具覆盖协议与失败边界。
- 本节维护源地址、上游协议与跨域线路限制；可感知变更按[发布说明](release.md#发布说明)更新 `CHANGELOG.md`。
- 天涯资源走[普通 CMS 搜索兜底](search.md#普通-cms-搜索兜底)，视频 CDN 只放行浏览器直连，后台须设「直连」。

### 回源与错误分类

- 统一回源入口 `src/lib/downstream-sources/request.server.ts` 管理 `timeoutMs`、父级 `signal` 与 `UPSTREAM_METADATA_MAX_BYTES`，禁止自行 `fetch`。
- 按响应类型用 `requestSourceText()`、`requestSourceJson(label, url, options)` 或 `requestSourceBytes()`；`label` 会进入失败日志，须用固定名称。
- 普通 CMS 详情接口与 HTML 回退、西瓜卡通搜索及详情的多入口回退，每条链总预算 15 秒，单步至多 10 秒。普通 CMS 首项带 `vod_id` 时只接受与请求编号匹配的详情。
- 连续请求共用预算时在外层建 `createTimedAbortController()`。父级取消与 `ResourceLimitError` 原样透传，多入口回退遇父级取消也可返回空数组。
- 搜索失败抛含状态码、超时或底层错误类型的 Error，多入口分别列原因，禁止包含关键词与完整地址。
- `searchSpecialSource()` 将适配器故障转为 `SearchSourceUnavailableError`，原因留在 `[search.failure]`，见[搜索采样](source-health.md#搜索采样与诊断)。
- 已识别作品且结构正常，明确给出空列表、仅不支持线路或空地址时用 `NoPlayableEpisodesError`。`/api/detail` 与 `/api/episode-url` 返回 404 和该文案；客户端按详情阶段「资源不存在」计失败并换源，区别于 5xx「源站出错」。
- 编号错配、结构异常、改版无法识别或非空列表因格式全被过滤须抛普通错误。西瓜卡通「未提取到剧集」也可能是拦截页，按故障处理；普通 CMS 无剧集返回空列表交前端处理。

### 懒解析与缓存

- 确定的无签名地址直接随详情返回。限时签名、依赖会话或需逐集抓页时用 `icetv-lazy://`，播放时经 `/api/episode-url` 取址；禁止详情阶段全量抓页或客户端自行解析。
- `src/lib/lazy-episodes.ts` 只定义客户端可导入的协议，新增 `LazyEpisodeKind` 和路径白名单正则，不导入服务端注册表。适配器用 `buildLazyEpisodeUrl(kind, path)` 生成 `episodes`。
- 注册表要求每种 kind 有同名适配器与解析器，遗漏由 `typecheck` 拦截。路由核对可用源与 kind，未知或错配返回 400。
- 逐集结果和特殊源搜索按 `getSourceCacheKey()` 隔离。`src/lib/search-cache.ts` 的 `loadSpecialSourceSearch()` 只共享非空结果，失败由 loader 抛出。重试见[搜索页缓存](search.md#页缓存失败与重试)。
- `src/app/api/episode-url/cache.ts` 的 `episode-url-v1` 只共享无签名地址。依赖 Cookie、会话或出口 IP 的结果禁止共享；结果格式或有效期变化须升级缓存名版本。
- 服务端实例与浏览器共用 `src/lib/signed-url-params.ts`。签名地址最长缓存 5 分钟，能解析到期时间时扣除余量取较早者，到期重载。十六进制 `t` 不能套用十进制时间规则。
- `refresh=1` 登录强刷受每账号 `episode-url-refresh` 额度限制，绕过两级缓存，同键合并在途。结果只写本实例且优先于共享值；强刷期间或之后迟到的普通加载不能覆盖它。

### 稀饭动漫

- 填 `https://next.xifanacg.com`，按 HTTPS origin 精确识别。游客 API 用网页公开的 publishable key。
- 按 `CS` 备用（`2`）、`xfy2` 旧番（`5`）、`xfxf1` 新番（`4`）、`AL` 兜底（`1`）选首条有剧集的线路。编号全站固定，解析时同时核对编号与代码，避免上游 fallback 换线。
- CS 返回 HLS，其余是签名 MP4。AL 的 `play.xfvod.pro:8088` 使用 HTTPS、支持 Range，`t` 是十进制秒级到期时间。
- 四线共用后台播放路由，支持直连与 `auto` 网络失败回落。新番主线重定向网盘，媒体须省略 Origin 与 Referer，见[线路配置](playback-lines.md#配置与实际路径)。
- HEVC 不按线路分布，同作品少有 AVC 备选；不按设备选稀饭内部线路。解码失败自动换源，Giri 常有 AVC 版本，无需软解或服务器转码。

### 星芽短剧

- key 建议 `xingya`，API `https://app.whjzjx.cn`，detail 留空。App API 仅服务端调用。
- 各实例用随机设备向 `https://u.shytkjgs.com/user/v1/account/login` 匿名登录，须 `code: "ok"` 且 token 非空。
- token 仅存本实例内存，按 JWT `exp` 提前刷新，解析失败按一天期限复用。并发登录合并，单个消费者取消只退出等待。
- HTTP 200 仍须检查业务 `code`。`Unauthorized` 仅使请求所用 token 失效，重登后重试一次，迟到失败不能清除新会话。
- `/v3/search` 只取 `data.theater.search_data`，不混入推荐和相似作品。无分页，年份未知，统一标短剧。
- `/v2/theater_parent/detail` 一次返回全集，按集号排序，作品名取顶层 `title`。共享详情只存作品与集 ID 的懒地址；播放时重取详情，同作品仅合并在途请求，完成即释放。
- 作品和集编号都匹配且 `son_video_url` 明确为空字符串时按无可用剧集处理；缺集或缺字段仍属解析失败。
- 七牛系 CDN 域名可变。签名 MP4 的 `sign` 触发实例短缓存；适配器另查十进制毫秒 `video_expiry_time`，剩余不足 10 分钟拒绝，缺失或非法时照常取址。
- HTTP 视频升级 HTTPS，支持 Range、跨域，无需特定 Referer 或 UA。播放用自动或直连。

### 星芽目录

- 只提供稳定 ID `1` 的虚拟「星芽目录」，管理员手动挂到「短剧」。匿名接口切换剧场、题材或无效分类仍返回相同列表，不能据此划分漫剧或题材，也不保证全量或最新排序。
- 固定请求 `/cloud/v2/theater/home_page?theater_class_id=1&type=1&class2_ids=0&page_num=<页码>&page_size=24`。从第 1 页开始复用实例 token，每页一次请求，不逐卡取详情。
- `total` 与末页条数不符，终点只认 `is_end` 或原始空列表。`pageCount` 仅表示当前页或下一页，供无限滚动判断。
- 残缺条目跳过，同页按规范化作品 ID 去重；非空列表全无效报业务错误。

### Giri

- `giri` 填 `https://anime.girigirilove.icu`，按主机名的 `girigirilove` 段识别。
- 实际固定请求 `https://m3u8.girigirilove.com/api.php/Vod/get_list` 与 `get_detail`，成功码 `1`，分别读 `info.rows` 与 `info`。
- 搜索只取 `offset=0&limit=50`，空结果为 `rows: []`；相对封面拼 `https://jpg.girigirilove.com/`。
- 搜索与详情的连载状态只看 `vod_remarks`。已完结作品的 `vod_isend` 和 `vod_total` 也可能都是 0。
- `vod_id` 兼容旧站及 `__giri_<组号>` ID。`vod_play_from` 与 `vod_play_url` 按原顺序合并，`cht` / `chs` / `DB` 保持「繁中 / 简中 / 杜比」稳定标签，供历史、追更与跨组续播定位。
- 旧站入口拒绝中国大陆 IP，海外出口可用；偶发 Cloudflare 500 属暂时性错误。
- 详情直接给无签名 MP4 / HLS，无 Referer 或出口 IP 绑定。逐集注册与旧播放页解码仅服务已有 `icetv-lazy://giri` 快照和缓存，仍依赖旧站可用。

### 西瓜卡通

- key 用 `xigua`：缓冲、画质与限流策略都按该 key 生效，改名会静默退回通用策略。媒体请求限额见[西瓜媒体限流](playback-segments.md#西瓜媒体限流)。
- 站点短时间内被大量抓取会让全部入口域名暂时无响应，等待后自行恢复。上游全域名同时超时先按限流处理，不改解析器。
- 部分作品的 1080p 档位在源头损坏：请求一直无响应，或返回另一部作品的内容。用户反馈切到 1080p 变成别的片时，先比对上游各档清单的 `EXTINF` 总时长。

### 欧乐影院

- `olevod` 填 `https://www.olevod.com`，接口固定 `https://api.olelive.com`。每次按公开前端算法现算秒级 `_vv`，缺失或错误会报签名错误或 401；相对封面拼 `https://static.olelive.com/`。
- 搜索只请求首页 48 条。按 `vip === true` 排除游客不可播档，画质文案不代表权限。详情须取 `/true` 变体才返回明文 `master.m3u8`，跳过空地址，全部明确为空才报无可播放剧集。
- 搜索只有分类编号，与详情共用 `/v1/pub/vod/list/type` 一级分类静态映射。「VIP蓝光影院」归电影，子类 `1207` 归短剧。一级 `5`「午夜影院」属成人分区，搜索排除、详情拒绝。
- 集名取 `title`，`index` 只是列表序号，长篇可能从数百集起列，综艺使用日期或特辑名。缺名才给剧集补「第N集」，电影补「正片」。
- 视频按作品分布在多个 CDN 域名，同一集只有一个地址，单域故障只影响该域名下的作品。
- CDN 反射 `Origin` 且不验 `Referer`，可用自动或直连。403 正文 `Access forbidden: URL matched blacklist pattern.` 表示路径黑名单，补请求头或刷新签名无效。

### PPnix

- `ppnix` 填 `https://www.ppnix.com`。网页 `/cn/search/{词}--.html` 仅首页，ID 为 `movie-{n}` / `tv-{n}`。详情标题行可能拼原名，优先用封面 alt 的中文名对齐搜索。
- 只读 `infoid` 匹配作品的内联脚本，以 `m3u8=[...]` 参数拼无签名 `/info/m3u8/{infoid}/{参数}.m3u8`。电影取页面最高画质档，剧集按数字排序。
- 清单与 `/info/m3u8/key` 无跨域头，分片经 `ipfs.ppnix.com`、数字子域和第三方 IPFS 网关重定向，全程允许跨域且不验 Referer。须设「清单中转」，分片直连，见[月流量监控](deployment.md#月流量监控)。
- 密钥为 32 字节 ASCII 十六进制文本，正确值是前 16 字节原文，禁止十六进制解码。`/api/proxy/key` 只对长度和字符均吻合的正文做此兼容，清单中转与全量代理共用；hls.js 不能直接使用 32 字节密钥。
- 多跳重定向使每片有数秒固定往返，短分片串行下载会慢于播放，由[前向预取](playback-segments.md#预热时机)并行抵消。分片保持直连以控制月流量，首字节超时与前向缓冲沿用全局值。

### 金牌影视

- `jinpai` 须保持停用。API `https://y2s52n7.com`，换域同步更新 `jinpai.ts` 的主机名单（另含 `hkybqufgh.com`）。网页域名 `www.ghw9zwp5.com` 的接口返回 403，不能替代。
- `/api/mw-movie/anonymous/` 用 GET，成功码为数值 `200`。头含毫秒时间戳 `T`、字面量 `Deviceid: Deviceid` 与 `sign = hex(SHA1(hex(MD5(S))))`。
- S 按协议顺序拼参数原文再接 `&key=<公开协议常量>&t=<T>`，仅请求 URL 编码 keyword。
- 搜索仅首页 8 条，搜索与详情都排除「伦理」。`typeId1` 已知 1 电影、2 电视剧、3 综艺、4 动漫，88 含义未确认，暂未映射。
- 金牌 `vodIsend` 可靠，连载为 0，完结与电影为 1；备注等无法判定时用 0 补连载。普通苹果 CMS 常默认 0，禁止将此规则放进通用 `parseSeriesStatus()` 处理 `vod_isend=0`。
- 详情 `playUrl` 为空，按 `icetv-lazy://jinpai/vod/<作品id>/episode/<nid>` 逐集取临时 m3u8。`sign` 触发实例短缓存，`t` 为十六进制。
- 清单与分片的 `whip` 是签名内的取址出口 IP，改写或删除报 403 `sign not match`，异 IP 读取报 403 `the source ip is forbidden`。
- 取址无跨域头且会 302 换域，浏览器无法自行取址。代理池轮询取址、媒体按用户选出口、分片默认直连也无法保证一致；恢复须让取址、清单与分片走同一固定出口。

### 干饭

- `ganfan`（小苹果）填发布地址 `https://xpgandroid03-1372779881.cos.ap-beijing.myqcloud.com/app_xpg_android.txt`，按主机识别。
- JSON `domain` 才是业务接口根地址，可能为 HTTP 公网 IP 加端口，每次请求仍经 URL 守卫。
- 发布入口按实例缓存、合并在途。发布服务偶发超时，刷新失败可退回最近成功入口，陈旧上限从最后成功计算，退避不延长上限。无可用入口或 `ResourceLimitError` 直接失败。
- 业务失败只强刷本次所用入口版本，跳过退避，在总预算内重试一次。取消与资源限额不重试。
- POST `/api/proto/v5/...` 使用 Protobuf 二进制正文，只读接口显式开 `retrySafeReadOnlyBody` 允许换出口重放。参数原串拼毫秒时间戳后用 `dataKey` 做 AES-ECB，签名中的 `&` 与 `=` 保持原文。
- `publicParams` 携带 AES-CBC 加密的公共参数，含固定订阅公钥加密的 `sig` 与实例随机设备字段。动态公钥握手返回空。`dataKey`、`dataIv` 都按 UTF-8 原串作 AES key，禁止 Base64 或十六进制解码。
- 响应外层 field1 为 `200` 才成功，正文在 field3。搜索只取首页，空搜索可仅返回成功码，误判会触发重试并记失败；详情与取址缺 field3 仍属无效。
- 详情按 `source_cn` 分线路，缺失回退线路代码。`yunpan` 整组跳过。`hongguo`、`duanju` 的 `videoUsableUrl` 无可用媒体地址，按 `vodPlayFrom` 判断，非空地址全部为 HTTP(S) m3u8 / mp4 直链才保留整条线路；逐集删除会使[续播组内位置](watch-history.md#分组与集身份)错位。
- `RRSP` 可返回要求 Referer 的 MP4，保留为备选，排在 Ksvideo 等正常组后。
- 多集作品混入的单集直链组排最后，避免占默认起播位。单集作品不因直链降序；组内及同优先级组保留上游顺序。过滤全空时区分格式无效与无可用剧集。
- 路径为 m3u8 / mp4 的直链直接返回，其余用 `icetv-lazy://ganfan/play/<base64url(JSON{vodPlayFrom, playUrl})>` 调 `videoUsableUrl`。生成与解析共用校验，详情即跳过不可解析条目。
- 取址返回的媒体头无法随浏览器播放携带，告警只记头名。超级无敌4k / Ksvideo 返回临时 HLS，`pkey` 无可解析期限，按签名地址短存。
- 末尾独立查询参数 `&.m3u8` 也表示 HLS，须显式指定 Artplayer `m3u8` 类型。它只看 `?` 前路径，误交给原生 `<video>` 会卡起播。
- 主要线路允许跨域，后台设「自动」。「高清4k」的 MP4 动态分配 CDN，跨域头取决于实际地址；`v3-b2.toutiaovod.com` 与 `v3-xg-p.ixigua.com` 均可返回 `Access-Control-Allow-Origin: *`。

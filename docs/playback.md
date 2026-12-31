# 播放器

本文说明播放器入口、全屏与竖屏沉浸、偏好保存、提示和下载的跨模块约束。

## 模块入口

- 点播编排在 `src/features/play/lib/vodHlsRuntime.ts`。阈值、超时和冷却引用策略常量，避免各模块独立调参。
- [线路与画质](playback-lines.md)：`vodAutoRoutePolicy.ts` 与 `src/lib/proxy-modes.ts` 解释后台 `SourceConfig.proxyMode`；画质看 `vodHlsQualityController.ts` 与 `vodQualityPolicy.ts`。
- [缓冲与恢复](playback-recovery.md)：前向缓冲看 `vodBufferBudgetPolicy.ts` 与 `vodBufferBudgetController.ts`，换源看 `src/features/play/hooks/useSourceSwitch.ts`。
- 另见[分片与去广告](playback-segments.md)、[直播](live.md)、[弹幕](danmaku.md)、[观看记录](watch-history.md)。
- 新快捷键同时接入 `src/lib/player-shortcuts.ts`、`src/hooks/usePlayerKeyboard.ts` 和 `src/components/PlayerShortcutsModal.tsx`，不要在页面另监听 keydown。
- 播放器快捷键监听 `document`，不要求播放器持有焦点；控件已 `preventDefault` 的按键不再响应。只有空格和回车按控件归属分流，其余快捷键不受焦点影响（文本框除外）：指针按过的按钮和链接把空格和回车交给播放器，菜单按 Esc 关闭后焦点回到该按钮时同样如此，用 Tab 聚焦会清除该状态；从未被指针按过的控件，以及位于 `role="dialog"` 或 `ModalShell` 内的控件自行处理。不能用 `:focus-visible` 判断：Chrome 在派发 `keydown` 前就让鼠标聚焦的控件也匹配它。

## 全屏播放

### 容器能力与播放器复用

- `supportsContainerFullscreen()` 对齐 Artplayer 5.4 的 screenfull：先按退出 API 顺序选前缀，再查对应能力。iOS / iPadOS 一律走网页全屏，系统退出动画会闪回进入时的页面快照。Mac 桌面 UA 的 iPad 靠多点触控识别。
- 支持容器全屏时沿用内置全屏与方向锁定。其余环境只保留一个自定义入口，用网页全屏保留站内控件与弹幕。首次元数据事件后 Artplayer 的 `fullscreen` 属性不可重定义，图标与提示跟随 `fullscreenWeb` 事件。
- 网页全屏禁用 `autoOrientation`：CSS 旋转不会随转屏重算，手势坐标也按未旋转视口计算。控件单独避让刘海与 Home 条。
- HLS 换集复用播放器和 `<video>`，否则 iOS WebKit 对旧媒体元素授予的有声自动播放权限丢失，网页全屏也会闪退重进。
- 复用后显式同步 `option.url`。ManagedMediaSource 经 `<source>` 挂载，`video.src` 为空，Artplayer 无法据此更新集身份。
- 网页全屏把播放器移到 `body`，当前视频从 `artPlayerRef.current.video` 取，不能只查 `artRef` 子树。

### 点播全屏意图

- 无容器全屏时，按钮与快捷键经 `togglePlayerFullscreen()` 回调修改 `PlayPageClient` 的 `fullscreenMode`（`PlayerFullscreenMode`）。直播不传回调，直接切换网页全屏。
- `manual` 经 `fullscreenIntent` 传给 `useVerticalImmersive`：触屏竖持即使横版视频也进沉浸，横持才开网页全屏。沉浸要求原位挂载，与 `fullscreenWeb` 互斥。
- 只有用户退出才清除意图。转屏同步先判新旧值，setter 同值也派事件；销毁前先置空 `artPlayerRef.current`，防止 `destroyArtPlayer()` 退出网页全屏误清意图，影响换集、换源与去广告重建。
- `useRotationFullscreen` 只在无容器全屏的手机播放横版视频转横时进入 `auto`，转回竖屏退出，不能触发沉浸。直播横持已有铺满布局，网页全屏会盖住频道抽屉入口。
- 用户暂停、打开弹窗或输入时跳过自动进入。加载中转横等待当前视频的 `playing`，避免把加载暂停当作用户暂停。
- 网页无法读取方向锁。`RotateFullscreenHint` 对无容器全屏、竖持全屏看横版视频的手机提示横持与解锁，横持全屏成功后停止提示。提示挂在 `body`，层级高于网页全屏播放器。

### 窄屏弹幕控件

- 插件在普通窄屏把弹幕栏移到播放器下方，全屏却强制移回控制栏。网页全屏按插件阈值（默认 512px）另起一行，基础控件在底行，操作提示用 `--ice-prompt-extra-row` 避让。升级插件时同步核对阈值。
- 弹幕栏祖先链保留 `min-width: 0`，`.apd-input` 用 `width: 0` 配合插件的 `flex: 1`。默认 `size` 会抬高 min-content，叠加安全区后挤出退出按钮。触屏手机横持网页全屏还需精简控件。
- iOS 上插件弹幕框和沉浸发送框都保留至少 16px 字号，否则聚焦放大页面，失焦也不还原。
- 无悬停或粗指针设备禁用插件 `:hover` 展开。`bindDanmakuTouchPanels()` 在显示前同步定位，再切换 `.apd-panel-open`，避免 iOS 首帧跳动与粘滞悬停。面板互斥，外点、切换全屏或隐藏控制栏时收起。
- 全屏面板按视口限高，内部滚动区必须与 `touch-panels.ts` 识别的 `inner` 一致，否则滑动会被当成外点关闭。

## 竖屏沉浸播放

### 布局与方向

- 竖版视频在触屏竖持时自动沉浸，平板也适用。`PlayerPageLayout` 只切换 `data-player-video` 的类和 `data-immersive`，标题与侧栏隐藏但保持挂载。`artRef` 不得换父节点或移入 portal，否则播放器重建或中断。
- 视口经 `useSyncExternalStore` 读取，服务端与水合首帧都按不匹配处理。元数据到达前预判方向，缺少信号才先挂普通布局。
- 方向优先级：当前源实测 → `videoOrientationMemory.ts` 中 source+id 的实测记忆 → 同标题上一源实测 → 入口提示或 `getContentKind` 判为短剧、漫剧。
- 卡片的 `portrait=1` 在挂载时读入页面状态，缩址后仍有效。详情未提交且缺记忆和入口提示时同步读本机详情快照，分类与入口提示均为弱信号。
- 只存实测，读取只认 `measured: 1`。只在 `loadedmetadata`、`resize` 或更换视频元素时量宽高，换源后身份先变，旧元素尺寸可能仍在。
- 返回经 `useBackNavigation` 回来源页。切普通页由 `resolveImmersiveExitAction()` 区分：手动全屏带来的沉浸只清意图；自动沉浸记下 source+id 和标题，换源仍保持普通页。竖屏重入入口只给手动切回的竖版视频。

### 面板与手势

- 换源、选集、评价和弹幕设置复用 `EpisodeSelector` 的 `MobileSheet`，挂到 `document.body` 并高于沉浸层。`immersive` 同时放宽打开请求的宽度限制和面板 `allowWide`，宽屏退出沉浸时收起面板。
- 沉浸与面板共用 `useBodyScrollLock` 的计数锁，关面板后页面仍锁定。
- 沉浸的 `DanmakuDisplaySettings` 直接消费插件 `option`、`MARGIN.steps`、`SPEED.steps` 与 `FONT_SIZE`，订阅 `artplayerPluginDanmuku:config`，持久化走 `bindDanmakuSettingPersistence()`。
- `config()` 后须用 `api.mount(option.mount)` 触发 `reset()`，否则滑块与 `$player.dataset.danmukuMode*` 不同步，依赖 CSS 的类型屏蔽静默失效。
- `ENABLE_DANMAKU` 开启时沉浸弹幕栏承接 `safe-area-inset-bottom`，发送框另需 `ENABLE_USER_DANMAKU`。
- 沉浸发送经 `attach.ts` 的 `emitUserDanmaku()` 复用 `beforeEmit` 校验和上报，`api.emit(..., { priority: true })` 本地带框回显。
- 播放器外的设置按钮等本次点击派发结束再设 `setting.show`，否则 Artplayer 的 document 失焦处理会立即关闭面板。
- `.art-video-player` 有 `isolation: isolate`。设置抽屉打开时同时隐藏沉浸层与 `data-player-overlay`，暂停沉浸手势，让遮罩点击走 Artplayer 失焦关闭。
- 仅单指纵向位移占优且超过锁定阈值才接管滚动切集。横拖和长按倍速留给播放器；`bindPlayerMobileControls()` 在 `$player` 捕获 `touchmove`，拦下长按前微漂与生效后全部移动，否则 iOS 微漂会触发 Artplayer 回到按下时刻拖动进度。
- 长按生效后直到松手保持倍速，本次触摸不切集。输入聚焦或触摸起于控件、进度条、遮罩、操作提示时排除切集与单击暂停。尤其要排除 `.art-bottom`，全屏按钮同一次 click 冒泡中就可能挂载沉浸层。

## 播放偏好的保存

- `useSkipConfig` 按源与视频键串行写入。最后一次失败时恢复最后确认值，ref、界面与播放器设置面板同步。
- 普通读取与迁移读取都等同键写队列，按源身份和 revision 丢弃迟到结果。重访以本次读取为准；读取失败保留当前显示，认证失败由请求层单次提示。
- 换源只在旧配置非空（启用或任一时间非零）且目标读到无配置时继承。空值可能只是尚未读完，须保留旧源副本。
- 迁移立即应用并共用保存队列。用户操作优先于待提交迁移；在途迁移先完成，只更新确认值，随后提交用户设置。清理旧源前还须等旧源在途写入。
- 迁移写失败静默回滚；迁移读写失败都保留旧源副本。普通读取与用户保存失败提示错误。
- 弹幕开关同步失败保留本机状态并提示；剧集绑定或清除须服务端成功才展示成功。去广告重建失败则恢复开关与偏好。

## 播放器提示位置

- 顶中放自动消失的文字反馈，长按倍速期间常驻。右上源建议高于加载遮罩。
- 左下放续播，右下的结尾操作同时只显示一条。沉浸时左下标题高度可变，操作提示移到顶栏，换源建议放顶栏下方。

## 下载

- `useVodDownload` 与 `src/features/play/lib/download/` 受 `EnableDownload` 控制，只下载当前集。HLS 取最高码率变体并沿用去广告开关，支持 AES-128 和 `EXT-X-MAP`，TS 与 fMP4 分别按 `.ts`、`.mp4` 保存。
- `showSaveFilePicker` 可流式写盘，缺少该能力时整片在内存拼 Blob。为保留用户激活，清单预查超时会用默认扩展名打开保存框，此时线路错误可能稍后才出现。
- `browser` 直连，`relay` 仅清单经服务器，`server` 代理。`auto` 重新探测直连，清单或首片失败才回落代理，忽略播放记忆。
- 代理下载要求 `EnableProxyDownload` 且中转未暂停。预查发现禁用时在保存框前报错；开关只是客户端流量策略，服务端代理接口与播放共用。
- 可展示错误用 `DisplayableError`，`getErrorMessage()` 对普通 `Error` 只显示兜底文案。

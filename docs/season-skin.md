# 节日皮肤

节日期间全站换色与装饰的生效范围、档期、消息与新增节日的方式。代码在 `src/features/season-skin/`。

## 生效与关闭

- 站长设置 `SiteConfig.SeasonSkinMode` 取 `off` / `auto`（默认）/ `always`。`auto` 按 `lib/season-skin.ts` 的档期表与北京时间判断，`always` 在档期外使用默认皮肤，只用于预览，不发消息。
- 春节档期内置到 2100 年，取自香港天文台公历农历对照表，无需逐年维护。ICU 农历在朔日贴近北京零点的年份（2027、2030）会差一天，不能用它推算。
- 用户关闭的偏好按浏览器存在 `season_skin` cookie，不走 `localStorage`：服务端首屏与消息推导都要读取它，否则会先变红再撤下。
- 色阶标记是 `html[data-skin]`，弹窗挂在 `body` 下，标记只能放在 `html`。首屏由根布局直出，之后由 `SeasonSkinProvider` 随换页、开关和站点配置更新同步。
- 后台与年度报告不换肤。根布局拿不到当前路径，由 head 内联脚本在首绘前撤掉标记；脚本与客户端共用 `lib/season-skin-preference.ts` 的同一条路径规则。

## 颜色

- `brand-*` 是 `src/app/globals.css` 中 `:root` 的 RGB 变量，皮肤在 `season-skin.css` 里整组覆盖。新样式写死冰蓝色值会在换肤后残留，播放器样式用 `--player-accent`。
- 前台输入框聚焦用 `input-focus` 而不是 `brand-*`：红色描边会被看成校验错误，皮肤下改为金色。
- 红色皮肤下当前线路本身是红色，线路失败改为灰字加图标，平时仍为红字。成功提示同理改为绿色，由 `data-tone='success'` 识别。
- 顶部光晕画在 `body` 上，实底顶栏（`data-solid='true'`）与子栏（`data-nav-subbar`）各自接着画同一片，新增吸顶实底栏须带上其中一个标记，否则栏下露出色带。

## 装饰

- 静态装饰统一出自 `components/SeasonDecor.tsx`，皮肤未生效时不渲染，一律不可点击、对读屏隐藏。
- 首页「继续观看」在皮肤下整体下移，高度由 `--home-lintel-gap` 控制。骨架与真实首页共用 `HOME_BODY_CLASS`，间距只改这个变量，两者才不会跳动。
- 两角灯笼挂在常驻外壳，骨架换成真实内容时不重挂，避免摆动重播。
- 横幅由多段素材平铺，每段两端各画半个绳结，两头用 `garlandKnot` 整结收口。增减段数时同步 `season-skin.css` 的 `--season-tiles`，否则收口绳结大小不符。
- 播放页灯笼的绳子从屏幕顶端垂下，层级高于顶栏、低于网页全屏的播放器。
- 花瓣只在真实首页飘一阵后移除。随机参数在客户端生成，避免水合不一致。
- 鼠标左键点击散开花瓣（`components/SeasonClickBurst.tsx`），图层挂在根布局，换页时不中断。触屏与播放器内的点击不触发。
- 带 `display` 的自定义类会盖过 Tailwind 的 `hidden` / `md:hidden`，断点显隐写在 `season-skin.css` 内。

## 新增节日

- 在 `SeasonSkinId` 与档期表登记，在 `lib/season-art.ts` 补一组素材，在 `season-skin.css` 加对应的 `data-skin` 色阶块。装饰组件与挂点无需改动。

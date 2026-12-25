# 简繁显示

本文说明简繁转换的显示边界、请求语言与词典加载约束。

## 简繁显示

### 显示边界

- 文案、业务状态和自定义组件 props 保留原文，尤其是可写回的片名、评价与表单值。`tsconfig.json` 的 `jsxImportSource` 指向 `src/lib/display-text/`。
- JSX、JSX DEV 与根 `createElement` 入口须透传 React 的 key、ref、Fragment 行为；SWC 遇到 spread 后的 key 会用根入口。
- 宿主元素只转字符串 children（含嵌套数组）和显示属性白名单，Fragment 只转字符串 children。`value` / `defaultValue`、URL、data 属性、原始 HTML 与 script / style / textarea 子节点保持原值。
- `next/link`、`next/image` 内部创建宿主节点，按默认导出身份特判。Link 只转字符串 children、title、aria-label，Image 只转 alt；同名组件和包装组件不适用。
- 语言自称须原样显示，`Select.renderOptionLabel` 用从 `react` 导入的 `createElement` 绕过 JSX 转换。
- 第三方界面、命令式 DOM、canvas 与播放器在最终写入处调 `@/lib/display-text` 的 `toDisplayText(text)`。
- ArtPlayer settings 的 `name` 是定位键，初建与 `setting.update()` 只转 html / tooltip。内置文案从 zh-cn 字典值生成并注册当前变体，只切 lang 会回落英文。
- 弹幕只在 `beforeVisible` 转队列副本，按项留原文防 seek 重转，缓存、加载结果和发送参数保持原值。面板依赖 pnpm 补丁 `transformText`，升级重验初建、开关和发送冷却结束。

### 请求与水合

- `@/lib/display-language` 管理 `display_language` cookie，接受 `auto`、`zh-CN`、`zh-TW`、`zh-HK`，缺失或非法按 auto。
- auto 只看 Accept-Language 最高有效权重项：香港、澳门优先用香港字形，台湾与其他 Hant 用台湾用词，其余简体。
- 文档存续期以服务端 `<html lang>` 为准。`setDisplayLanguagePreference()` 写 cookie 后必须整页刷新，避免混用旧 RSC。
- 刷新前清 Serwist 的 pages、pages-rsc、pages-rsc-prefetch、next-data 缓存，清理失败仍刷新。
- `SiteProvider` 在 pageshow（含 BFCache）与恢复可见时对比加载时的原始 cookie，变化则整页刷新；仅可见时执行，保留后台播放。
- instrumentation 注册同步钩子，`src/lib/display-text/server.ts` 隔离 Next 内部 `workUnitAsyncStorage`。按请求取 cookie 与语言头，无上下文或预渲染用简体；根布局 metadata 同走显示入口。
- `__ICETV_GET_DISPLAY_LANGUAGE__`、`__ICETV_GET_DISPLAY_CONVERTER__` 是服务端钩子，`__ICETV_DISPLAY_CONVERTER__` 是浏览器脚本桥接变量，业务只用显示入口。
- 升级 Next 先在 instrumentation 钩子内实测 ALS，确认服务端组件与客户端组件 SSR 取得同一请求 cookie，再改 `server.test.ts` 已验证版本。mock 无法验证实例一致。
- webpack 生产与 Turbopack 开发均须验证 JSX 包装器、Link / Image 的 RSC client reference 身份比较和浏览器水合。

### 词典与匹配

- 服务端和资产脚本用 `build.ts` 从 opencc-js preset 分组，两端共用紧凑 Map 转换器，以 opencc-js 做等价对照。CJS 脚本通过 TypeScript 转译器加载，源码不存词典 JSON。
- 保留 preset 规范化、分词边界、逐组最长匹配、组内词典优先级和未匹配表意描述序列语义。仅串接 Locale.from / to 会绕过 preset configs。
- 服务端首次繁体请求才构建，台港共享 cn→t Map，地区转换器与 LRU 分开。长文本照常转换，仅短文本按变体和文字限量缓存。
- dev / build 串联 `pnpm gen:display-converter`。台港按内容生成指纹，禁加时间戳；成功后才清理旧 `opencc-*.js`。
- `asset.generated.ts` 入库供 CI 检查，忽略的 `public/display-text/` 产物须随部署发布。
- 显示词典独立于应用分块，简体免加载。繁体在根布局用 `beforeInteractive` 于水合前初始化，失败降级原文并允许 React 回退水合。
- global-error 独立用同步 script 加载词典，`getDisplayLanguage()` 输出的 html lang 须与 JSX 一致，否则根布局失败后再次渲染会切回简体。
- 作品身份只取 `source-match.ts` 的归一化重导出，禁止简繁转换。客户端播放筛选异步导入 `playback-source-match.ts`，匹配转换器首次使用才创建。
- 搜索关键词非空时并行加载匹配模块，结果先到仍显示搜索动画。同步渲染工具只接收已加载的筛选函数，静态导入会把匹配词典带回首屏。

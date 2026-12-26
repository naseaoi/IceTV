# 测试

单元测试、真实 MySQL、本地服务端任务与浏览器验证的操作约束。何时跑哪些检查见 [AGENTS.md](../AGENTS.md#验证)，性能场景见[性能验证](performance-baseline.md)。

## Jest

- 测试断言行为、数据与文档约定的不变量（如骨架与真实组件共用布局常量），不断言页面标题的完整列表与顺序、已移除的旧界面不存在等布局快照；改版式不应牵动无关测试。
- 需要 `crypto` 的测试调 `installCryptoPolyfill()`（`src/app/api/test-utils/crypto-polyfill.ts`）。jest 的 jsdom 与 node 环境都不提供全局 `crypto`，**只加 `@jest-environment node` 不够**。
- 需要 `Headers` / `Request` / `Response` 的路由测试调 `installWebPolyfills()`（同目录），它不含 crypto。
- `jest.setup.js` 把 `LOCAL_DB_PATH` 固定为 `:memory:`，防止测试写进开发库。新增测试不要覆盖成真实路径。
- `jest.mock` 工厂必须列出被测模块导入的每个符号，**漏一个会让路由静默 500**。
- `jest.setup.js` 默认 mock 回源与资源保护边界以隔离普通单测；资源限额集成测试必须 `jest.unmock('@/lib/upstream-resource-guard.server')`，并用 `installStreamPolyfills()` 安装真实流响应实现。
- 测试输出完整保存（重定向到文件，或加 `--json --outputFile=<文件>`），从失败汇总定位用例。失败时只重跑失败的测试文件；同一文件重跑 3 次仍不复现的按偶发失败处理，报告用例名与报错。

## 真实 MySQL

- `mysql-storage-contract.test.ts` 走 fake pool，不执行真 SQL，证明不了两侧谓词等价。`pnpm test:mysql` 启动一次性 MySQL 容器；普通 Jest 未配 `MYSQL_TEST_URL` 时会跳过真实 MySQL 用例，全绿不代表 MySQL 已验证。
- `test:mysql` 使用固定容器名 `icetv-mysql-test`，启动时先删除同名容器：同一台机器只运行一份，启动前确认没有残留的 jest 进程。
- 冷启动后的首个建表钩子可能超时，后续用例随之连锁死锁；耗时的初始化在 `beforeAll` 预热并单独放宽超时。看到成片死锁时先查第一个失败的钩子。

## 本地运行服务端任务

- 开发环境未设 `CRON_SECRET` 时 `/api/cron` 不可用，用 `jiti`（Tailwind 的间接依赖，在 `node_modules/.pnpm` 下）直接加载并调用任务函数。
- 开发库在 `data/` 下并启用 WAL；以 `readonly` 方式打开会因无法建立共享内存文件而失败，用普通方式打开、只执行查询。

## 浏览器验证

- 开发模式的热更新会打断播放页状态，验证播放行为用干净的整页导航。
- 晚到的历史记录：用初始化脚本延迟播放记录接口的响应。看完状态：直接写入一条已看完的播放记录。集数变化：截短详情快照中的剧集。
- 遮罩是否真正盖住播放器用 `elementFromPoint` 或截屏流判断，元素存在不代表可见。
- 标签页处于 `hidden` 时 rAF 停止、MediaSource 不打开，逐帧观察改用独立的 headless Chrome（`--headless=new`，测播放加 `--autoplay-policy=no-user-gesture-required`）。
- 首页路由回退只在预取到 loading 段后出现：先悬停链接 600ms 以上再点击，并把 `/?_rsc*` 的非预取请求延迟约 800ms；命中有随机性，需多跑几轮。
- 弹幕性能用临时页加 canvas 视频流测量，弹幕文本带时间前缀以计算延迟；CPU 降速配合 412px 宽视口模拟低端手机。

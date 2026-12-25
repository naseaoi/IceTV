# 账号与权限

本文说明用户权限、登录会话、邀请码、LinuxDo 身份与活跃记录的真相源和写入约束。

## 用户权限

### 权限来源

- `user_access` 和 `user_group_members` 保存个人权限与组成员。每个 `users` 行必须有权限行，建号同事务写入，初始化补缺。站长身份与封禁豁免由环境账号决定，仍从库中读个人源与组权限。
- 配置读写剥离 `Users`，保留组定义 `Tags`。`configSelfCheck()` 清除失去对应组的 `UserConfig.DefaultUserGroup`。注册取默认组，后台建号取指定组，经 `registerUser()` 的 `userGroups` 同事务写入。
- Guard 每请求按归一化用户名复核账号存在性、角色和封禁，两端用有序 LEFT JOIN 取组成员。`ActiveUserInfo.userAccess` 可传给 `getAvailableApiSites()` 第三参，仅本次请求复用。
- 用户侧取源统一走 `getAvailableApiSites()`。省略用户名供内部任务取通过 [NSFW 策略](sources.md#成人源与-nsfw)的全部启用源；显式 `null` 表示游客，免查权限库，按普通用户默认可见范围过滤。
- `SourceConfig` 中的 `adminOnly` 仅站长和管理员可见，其他账号即使缺权限行也须过滤。对可见源再应用个人或用户组限制。
- `resolveSourceAccessRule()`（`src/lib/source-access.ts`）统一决定实际权限与后台生效源计数。非空个人 `enabledApis` 整体覆盖组授权，否则取各组并集。
- 空个人列表存 `NULL`，表示取消个人限制。删掉最后一个授权源会回落到组权限；组也未限定时放行全部可见源。

### 直播权限

- 直播 API、代理、页面及 layout / server-config 的逐用户 `ENABLE_LIVE_ENTRY` 共用 `canUserWatchLive()`。
- `SiteConfig.EnableLiveEntry` 开启且 `SiteConfig.LiveAccess` 为 `groups` 时，仅站长、管理员或任一 `allowLive: true` 组成员可看。

### 后台操作与通知

- 复用 `src/features/admin/services/userActions.ts`。单人和批量更新均在存储事务内复核角色；删组或删源在配置 CAS 同事务清理用户引用，防止冲突后部分生效。
- 权限通知用一次有序 LEFT JOIN 取用户和组快照，按清理后的引用在内存比较新旧权限，保留组顺序和个人授权清空后的回落语义。
- SQLite 复用预编译语句；MySQL 每批至多 500 条写入、合并或删除通知，所有批次与配置同事务。见[管理处理与账号通知](messages.md#管理处理与账号通知)。
- `/api/admin/config` 只给用户总数。`/api/admin/user` 用 SQL 游标分页，列表、计数、游标范围和全部匹配操作共用筛选，全部匹配提交筛选与排除项。
- `role=banned` 跨角色筛选被封禁账号；`role=admin|user` 包含该角色所有封禁状态。
- `group` 传组原名，与 `ungrouped=true` 互斥。未分组指无组成员记录，包括符合条件的站长。

## 登录会话

- `auth` Cookie 签入到期时间。`AUTH_SESSION_TTL_HOURS` 固定时，`src/proxy.ts` 距上次签发满 min(24 小时, 有效期 1/3) 续满。proxy 仅验签，已撤销的 Cookie 也可能续期。
- 撤销靠签名中的 `user_access.session_key`。新增入口须经 Guard（`requireActiveUserFromAuthInfo`），与 `/api/auth/session` 一样每次查库比对，站长也查。
- 密钥只经 `getUserSessionAccess()` 返回，禁止放入后台可见的 `UserAccess`。
- 本站数据库账号登录先读密钥再验密码，并发改密时旧密码只能签出旧密钥。改密同事务轮换密钥；退出所有设备和后台强制下线走 `rotateUserSessionKey()`。
- 管理员强制下线须带普通用户角色条件轮换，防止目标在读取后被提升。
- 新建账号生成随机密钥，同名重注册使旧 Cookie 失效。`USER_ACCESS_UPSERT` 冲突更新须保留密钥；站长首次写权限用空串，避免意外撤销现有会话。空密钥沿用旧签名格式，兼容无密钥 Cookie。
- 已查库登录访问 `/login` 时，除 LinuxDo 邀请步骤与已知错误码，按 `safeLoginRedirect()` 校验 `redirect`，缺省或不安全回 `/`。
- 仅 `Sec-Fetch-Dest: document` 走服务端重定向，其余渲染整页跳转。软导航不刷新根布局，会残留游客态；Next 从 `headers()` 剥离 `rsc` 头，不能据此判断。

## 邀请码

- 定义与用量只存 `invite_codes`，配置 JSON 仅保留注册开关。`/api/admin/invite-codes` 用 SQL 游标分页，摘要用 COUNT；列表、计数共用筛选，游标绑定筛选。
- 是否需要邀请码按注册通道判断，统一走 `isInviteCodeRequired()`（`src/lib/register-channels.ts`），不直接读 `RequireInviteCode`。公共配置的 `RequireInviteCode` 只代表账号注册，LinuxDo 由回调在服务端决定。
- 「未使用」要求零用量且仍有效，过期零用量码归「已过期」。
- 单条和批量创建均在 SQLite 即时事务或 MySQL 配置行锁内按有效码余量截断（上限 200）。仅校验并返回实际选中的批次；无容量报错，冲突或写入失败整批回滚。
- `reserveInviteCodeUse()` 按库内有效期和次数上限条件 UPDATE，以影响行数判断占用。注册后续失败用 `releaseInviteCode()` 补偿。
- 仅实际占用名额时同建号事务写 `invite_code_redemptions`，每用户一行。随删号清理，删码仍可核对来源。
- 失效码留存至清理。后台清全部过期与用尽码；`metadata` 只清过期超过 30 天的码（`src/lib/cron/invite-code-retention.ts`）。表中无用尽时间，用尽码也从到期起算。

## LinuxDo 身份

- `UserConfig.LinuxDo` 保存 OAuth 凭证。后台响应须复制后清空 `ClientSecret`，共享冻结配置保持原值。数据库备份按密钥管理，见 [LinuxDo 登录](deployment.md#linuxdo-登录)。
- `oauth_identities` 按主键 `(provider, provider_user_id)` 判归属，唯一键 `(provider, username)` 用归一化本站用户名。LinuxDo 用户名只展示，同名本站账号独立。
- `registerUser()` 同事务写身份、账号、权限、资料与活跃记录，身份冲突整笔回滚。删号与不活跃清理也须同事务删身份，两端共用身份契约。
- 自动建号写随机密码哈希并标 `auto_created`，存储条件删除也须拒绝解绑。
- `users.password_set` 独立于绑定状态。自动建号为未设置，普通注册为已设置。首次设密免旧密码，之后校验旧密码；改密与管理员重置均同事务标记已设置。密码登录用本站用户名。
- 后台按用户名聚合渠道。新增渠道先补 `src/lib/oauth-identity.ts` 的 `OAUTH_PROVIDERS` 和 `UserTable` 图标、名称映射；标记、筛选项与 `login=provider:<渠道>` 校验共用该列表。已绑定与未绑定只看身份表。
- userinfo 必须有 `id`、`username` 和 0–4 的整数 `trust_level`。`active === false` 拒绝，缺 `active` 记警告后放行；`silenced` 不作门槛。签发前仍查本站封禁。

## 用户活跃记录

- 每个 `users` 行必须有 `user_login_activity` 行。建号同事务写入，每次初始化按当前时间补缺；合成时间会让长期沉睡账号暂时达不到清理阈值。
- 环境站长没有 `users` 行也可能有活跃记录，不能按 `users` 反查并删除孤儿行。
- 非活跃清理豁免 owner、admin、操作者本人及无活跃记录的用户。

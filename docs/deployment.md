# 部署指南

部署方案、外部服务接入、定时任务、网页内升级与备份的操作说明。完整变量与默认值见 [.env.example](../.env.example)。示例中的密码、密钥和 token 均须替换；`AUTH_SECRET` 使用至少 32 字符的随机值。

## Docker + SQLite

适合单机。保存为 `compose.yml`，数据库必须挂载到持久数据卷。

```yml
services:
  icetv:
    image: ghcr.io/naseaoi/icetv:latest
    container_name: icetv
    restart: unless-stopped
    ports:
      - '3000:3000'
    environment:
      ICETV_USERNAME: admin
      ICETV_PASSWORD: replace_with_admin_password
      AUTH_SECRET: replace_with_random_auth_secret
      CRON_SECRET: replace_with_random_cron_secret
      LOCAL_DB_PATH: /data/icetv-data.sqlite
    volumes:
      - icetv-data:/data
    logging:
      driver: json-file
      options:
        max-size: 10m
        max-file: '3'

volumes:
  icetv-data:
```

```bash
docker compose up -d
```

- 保留 `logging` 限制日志总量，Docker 默认 `json-file` 驱动不轮转。
- 访问 `http://localhost:3000`（或 `http://服务器地址:3000`），用站长账号登录，在后台配置播放源。项目不内置播放源。
- 公网建议用 HTTPS 反向代理，如实转发 `X-Forwarded-Proto`。HTTPS 或 `X-Forwarded-Proto: https` 会给登录 Cookie 加 `Secure`；HTTP 误报为 HTTPS 时浏览器可能拒收，页面提示「浏览器未保存登录状态」。

## Docker + MySQL

将以下配置保存为 `compose.yml`。多实例共用同一个 MySQL 数据库；独立 SQLite 文件无法共享缓存和资源额度。

```yml
services:
  mysql:
    image: mysql:8.4
    container_name: icetv-mysql
    restart: unless-stopped
    environment:
      MYSQL_DATABASE: icetv
      MYSQL_USER: icetv
      MYSQL_PASSWORD: replace_with_mysql_password
      MYSQL_ROOT_PASSWORD: replace_with_mysql_root_password
    volumes:
      - icetv-mysql:/var/lib/mysql
    healthcheck:
      test:
        [
          'CMD-SHELL',
          'mysqladmin ping -h 127.0.0.1 -u root -p"$${MYSQL_ROOT_PASSWORD}" --silent',
        ]
      interval: 10s
      timeout: 5s
      retries: 10
      start_period: 30s

  icetv:
    image: ghcr.io/naseaoi/icetv:latest
    container_name: icetv
    restart: unless-stopped
    depends_on:
      mysql:
        condition: service_healthy
    ports:
      - '3000:3000'
    environment:
      ICETV_USERNAME: admin
      ICETV_PASSWORD: replace_with_admin_password
      AUTH_SECRET: replace_with_random_auth_secret
      CRON_SECRET: replace_with_random_cron_secret
      NEXT_PUBLIC_STORAGE_TYPE: mysql
      DATABASE_URL: mysql://icetv:replace_with_mysql_password@mysql:3306/icetv
    logging:
      driver: json-file
      options:
        max-size: 10m
        max-file: '3'

volumes:
  icetv-mysql:
```

- 数据库账号须有建表、迁移和读写权限。用户名、密码中的特殊字符需在 `DATABASE_URL` 中 URL 编码。
- 同一 Compose 网络使用服务名 `mysql`；连接 Windows/macOS Docker Desktop 宿主机可用 `host.docker.internal`。
- 使用已有 MySQL 时不需要示例中的 `mysql` 服务及对应 `depends_on`，但仍需配置实际连接地址。
- MySQL 8.4 不支持 `default-authentication-plugin` 启动参数。
- 在 `compose.yml` 所在目录执行 `docker compose up -d`，按 [Docker + SQLite](#docker--sqlite) 的说明登录并配置播放源。

## 接入弹幕服务

SQLite、MySQL 共用以下叠加配置，保存为 `compose.danmaku.yml`。使用 [danmu_api](https://github.com/huangxd-/danmu_api)，IceTV 与服务端的 token 必须一致。

```yml
services:
  danmu-api:
    image: hxd66/danmu_api:latest
    restart: unless-stopped
    environment:
      DANMU_API_TOKEN: replace_with_random_token
    volumes:
      - danmu-data:/app/data

  icetv:
    depends_on:
      danmu-api:
        condition: service_started
    environment:
      DANMAKU_API_BASE_URL: http://danmu-api:9321/replace_with_random_token
      DANMAKU_API_ALLOW_PRIVATE: 'true'

volumes:
  danmu-data:
```

```bash
docker compose -f compose.yml -f compose.danmaku.yml up -d
```

- 服务只通过容器内网访问，无需把 9321 端口暴露到公网。
- `DANMAKU_API_BASE_URL` 包含 token 路径；内网地址须显式设置 `DANMAKU_API_ALLOW_PRIVATE=true`。
- 在后台「站点设置 → 播放器弹幕」开启弹幕，用「测试连接」验证地址。
- 「运行参数 → 弹幕」设置单集条数上限和上游超时。超时覆盖搜索、绑定校验、评论拉取和连接测试，计至响应头到达。播放器调整字号、透明度和速度，系统管理缓存与限流退避。
- 启动、升级等操作须沿用相同的 Compose `-f` 文件组合。

## Vercel + MySQL

使用外部 MySQL，不使用 SQLite。除下节的账号和密钥外，配置：

```bash
NEXT_PUBLIC_STORAGE_TYPE=mysql
DATABASE_URL=mysql://user:password@host:3306/dbname
```

云数据库要求 TLS 时，用 `MYSQL_SSL_CA` 提供 CA PEM 文本。Vercel 不托管 `danmu_api` 常驻进程，弹幕服务需独立部署并配置可达的地址。

## 环境变量边界

| 配置                                | 易错点                                                                                 |
| ----------------------------------- | -------------------------------------------------------------------------------------- |
| `ICETV_USERNAME` / `ICETV_PASSWORD` | 站长账号不来自普通用户表，密码须使用强随机值                                           |
| `AUTH_SECRET`                       | 会话签名密钥，不用站长密码代替；各实例保持一致                                         |
| `CRON_SECRET`                       | Docker 部署须配置；定时接口只认此凭证，缺失时启动告警、定时请求返回 401                |
| `LOCAL_DB_PATH`                     | Docker 默认在 `/data`；本地开发路径以 `.env.example` 为准                              |
| `TRUSTED_PROXY_COUNT`               | 填实际代理层数，如 Nginx 为 1、Cloudflare + Nginx 为 2；默认 0 不能防伪造转发头        |
| `CACHE_PROFILE`                     | 默认 `small` 仅限制业务缓存，不限制 Node、SQLite、sharp 等进程总内存                   |
| `MYSQL_QUEUE_LIMIT`                 | 等待连接的队列上限，默认连接数的 50 倍；队列满时数据库操作直接失败，不在内存中堆积     |
| `UPSTREAM_PROXY_POOL`               | Docker 中 `127.0.0.1` 指容器自身；选路和故障处理见[上游代理池](upstream.md#上游代理池) |

### 代理池节点

`UPSTREAM_PROXY_POOL` 用逗号或空白分隔节点，`direct` 表示服务器自身出口。连接超时和示例见 [.env.example](../.env.example)。

- 节点格式：`http://[user:pass@]host:port`、`https://[user:pass@]host:port`、`socks5://[user:pass@]host:port`。
- 使用自有或可信节点。本机监听绑定 `127.0.0.1`，与公网隔离。容器访问宿主代理可用 host 网络或可达的 `host.docker.internal`；同一 Compose 网络用服务名。
- 每个节点用不同出口 IP。mihomo 等本机代理为每个出口分配独立端口，各端口候选 IP 互不重叠。单个 `load-balance` 端口无法稳定用户出口。
- 每端口用 `fallback` / `url-test` 淘汰不可用节点。免费节点可能一天内失效，宜每 30 秒左右探测。多家查询服务看到的 IP 不一致时排除该节点；两次选点之间出口也可能变化，运行结果以实际 IP 为准。
- 通用探测用 `https://www.gstatic.com/generate_204` 等地址。sing-box `urltest` 只对单个 URL 发 HEAD，任意 HTTP 响应即算存活，不检查状态码或跟随重定向。
- 选点时用真实 GET 验收全部业务目标，通过后再接纳节点。频繁探测豆瓣等业务站点会触发风控、偏向该站延迟，又无法区分 403、429 与验证码。运行期间歇失败或冷却由应用换出口。
- 许多代理只放行 80 / 443。将 `:65` 等非标准目标端口路由到直连或已验证可用的出口，避免连接重置或挂起耗尽预算，来不及回退。
- 配置有效池后，站长可在「站点设置 → 数据与图片代理 → 视频分片走代理池」开启点播分片中转。节点通常限流量，默认关闭。

### 故障排查

- 弹幕连接失败：核对 token 与内网放行，用后台「测试连接」和 `docker compose logs danmu-api` 排查。叠加部署用 `docker compose -f compose.yml -f compose.danmaku.yml logs danmu-api`。
- 弹幕暂时为空：在弹幕面板点「重载」，再查采集服务和 DNS。`200` 空数组不能证明原视频无弹幕。
- 弹幕 429：按 `Retry-After` 等待，缺省 60 秒。不同用户可能共享服务器出口 IP 的上游额度。
- MySQL 连接失败：查 URL 编码、账号权限、容器健康状态和云数据库 TLS。反代后登录或限流异常：核对 `TRUSTED_PROXY_COUNT` 和 `X-Forwarded-Proto`。
- 多个源同秒报 `DNS lookup failed`：私网校验在应用 DNS 缓存未命中时走本地解析，宿主机解析器应带缓存并有至少两个上游。
- systemd-resolved 的 `127.0.0.54` 绕过缓存；`/etc/resolv.conf` 只写 `127.0.0.53` 时，Docker 改读 `/run/systemd/resolve/resolv.conf`，也会直连上游。
- 可用 `DNSStubListenerExtra` 增设 loopback 地址供宿主机 `resolv.conf` 使用，用 `resolvectl statistics` 核对缓存命中增长。
- 缓存 stub 按 `DNSSEC` 本地校验。`allow-downgrade` 可能把 CNAME 指向无签名区的站点误判为 `no-signature`。用宿主机 `resolvectl query` 复现，确认上游已校验时设 `DNSSEC=no`。

## LinuxDo 登录

1. 在后台「注册与登录」填写 LinuxDo Connect 的 Client ID 与 Client Secret。凭证存入数据库，仅服务端使用；后台隐藏密钥，留空保存沿用原值。
2. 生产建议固定回调地址，并在 LinuxDo Connect 登记相同完整地址：本站 HTTP/HTTPS 绝对 URL，路径必须是 `/api/auth/linuxdo/callback`，无用户名、密码和 hash。
3. 回调留空时按请求推导。仅 `TRUSTED_PROXY_COUNT` 为正整数时使用 `x-forwarded-proto` / `x-forwarded-host`，代理须覆盖客户端传入的转发头。
4. 多实例共用 `AUTH_SECRET`，用于验证十分钟有效的 HttpOnly OAuth 状态和待注册 cookie。开启 LinuxDo 登录并选择最低信任等级，刷新页面查看登录入口。

- 「开放注册」控制所有新注册。账号密码与 LinuxDo 通道分别控制普通注册和未绑定身份自动建号，至少勾选一个。默认用户组对两者统一生效；邀请码可在「适用通道」中只要求其中一种。
- 关闭 LinuxDo 注册仍允许已绑定用户登录、已有账号登录后绑定。自动建号账号须保留绑定，见 [LinuxDo 身份](accounts.md#linuxdo-身份)。

## TMDB 首页横图

- 在后台「站点设置」填 v3 API key 或以 `eyJ` 开头的 v4 Read Access Token。数据库 `SiteConfig.TmdbApiKey` 去首尾空白后非空时优先于 `TMDB_KEY`。留空沿用原密钥，显式清空才回落环境变量。
- 校验新密钥时 TMDB 明确返回 401 则拒绝保存，网络异常或超时仍保存待重试。无可用横图时首页沿用海报。
- 后台只显示来源 `admin` / `env` / `none`。公开配置、客户端运行时配置与订阅配置导出不含密钥；数据库备份含后台密钥，按密钥文件保管。
- 横图按类型与豆瓣 ID 共享缓存，命中后新鲜 7 天、额外保留 30 天；未匹配或无图保留 2 天，失败不写负缓存。
- 每次 TMDB 请求含正文最多 5 秒，独立于[首页等待预算](upstream.md#首页与豆瓣)。超时未展示的横图继续后台预热，serverless 仍受平台执行窗口限制。
- 游客可访问 `/api/tmdb-image/{size}/{file}`，仅限固定图床、`w300` / `w780` / `w1280` 和合法 jpg / png / webp 文件名。含正文限 10 秒、8 MiB，计入元数据额度。
- 浏览器公共缓存 30 天，CDN 可公共缓存；Service Worker 单独保留最多 120 张、30 天的成功响应。

## 定时维护与源站探测

### 任务与调度

- `/api/cron` 接受 `task=config|live|live-health|metadata|source-health|all`，默认 `all`。`metadata` 包含源站探测、过期邀请码清理与线路统计（`source_route_stats`）37 天保留清理。
- `live` 刷新后探测直播线路，独立 `task=live-health` 只测直播线路，`source-health` 只测源站。`all` 各测一次。见[源站探测](source-health.md#探测)与[直播线路健康](live.md#直播线路健康)。
- 200 表示已启动，完成情况看服务端日志和健康报告。任务互斥，忙时返回 202 跳过；`start.js` 和开发调度器每 2 分钟补跑，最多 15 次。
- 跨进程互斥靠文件锁。Docker 默认 `/data/icetv-cron.lock`，可改 `CRON_LOCK_PATH`。非 Docker 未设置时只有进程内互斥；容器之间须共享锁文件才能互斥。
- Docker 服务就绪后 `start.js` 只注册一组任务。默认直播、配置、元数据分别在 60、75、90 秒后首次运行，随后每 1、6、6 小时运行。调参见 [.env.example](../.env.example)。
- 本地 `pnpm dev` 进程内直接调度，默认元数据、直播、配置分别在 30、45、60 秒后首次运行，后续周期同 Docker。设 `DEV_CRON_DISABLED=true` 关闭。
- `pnpm start` 只启动 Next，须外部调度。`vercel.json` 每天 UTC 01:00 请求 `/api/cron`（`all`）；小时级刷新须另配每小时 `live` 或 `live-health` 调用。

### 直播探测预算

- 未检测线路优先，已有结果满 3 小时重测。每轮最多 4 分钟、并发 3；同 hostname 串行，含子清单、分片和重定向目标。
- 清单与最新分片样本各限 64 KiB，每请求含正文限 8 秒。每轮 96 MiB，按请求最大正文预扣（约 160 KiB/条，可覆盖约 600 条），失败、重定向和环境代理回退同样扣减，用尽留到下轮。
- 预算只计探测的应用层正文。订阅与 EPG 刷新另计；传输层缓冲和协议开销由[月流量监控](#月流量监控)计量。
- 同轮同实际主机连续两次 timeout / unreachable 后跳过剩余请求，沿用最后原因、记当前检查时间，免扣字节。成功或任一 HTTP 响应清零，资源暂缓不计失败。
- 分片和重定向按实际主机独立计数。读完清单才发现分片主机已达失败阈值时，只跳过该分片请求。
- 直播探测另持数据库 `shared_cache` 全轮租约，共用数据库的实例只有取得租约者执行。逐条写入前复核全轮租约，快照另验 token。失联 90 秒后可接管。Vercel 执行窗口截断批次时，已写结果保留，下轮继续未测或到期线路。

手动执行（环境中先设置对应站点的 `CRON_SECRET`；远程部署替换地址）：

```bash
curl -fsS -H "Authorization: Bearer $CRON_SECRET" 'http://localhost:3000/api/cron?task=source-health'
```

## 月流量监控

按月计费的 VPS 可用宿主机 vnstat 统计网卡进出流量，供 IceTV 展示、告警和自动保护。接入后刷新后台：读到文件或已设额度才显示「流量」页，已有额度但读不到文件时保留页面并告警。

在宿主机执行以下命令，先将 `eth0` 和 `out` 换成实际网卡与数据卷内的文件路径。示例按 SQLite 命名卷编写；MySQL 部署也须给 IceTV 挂载可持久访问的统计目录。

```bash
apt install -y vnstat            # 安装后 vnstatd 自动开始记录，安装前的用量不会补录
cat > /usr/local/bin/icetv-traffic-export <<'SH'
#!/bin/sh
set -e
out=/var/lib/docker/volumes/icetv_icetv-data/_data/host-traffic.json   # 数据卷在宿主机上的路径
vnstat -i eth0 --json d 40 > "$out.tmp"
chmod 644 "$out.tmp"
mv "$out.tmp" "$out"
SH
chmod 755 /usr/local/bin/icetv-traffic-export
echo '*/5 * * * * root /usr/local/bin/icetv-traffic-export' > /etc/cron.d/icetv-traffic
```

- 容器默认读 `/data/host-traffic.json`，非 Docker 读 `data/host-traffic.json`，可用 `HOST_TRAFFIC_FILE` 改路径。使用 `vnstat --json d` 原样输出，按日合计所有网卡进出流量。
- 周期按 UTC 划日，vnstat 用宿主机时区。非 UTC 主机的边界日用量可能计入相邻周期。
- 站长在「维护 → 流量」设月额度（十进制 GB）和每月重置日（1–28），保存到 `TrafficConfig`。额度留空只展示。
- 站长告警：用量达 80%、按当前速率预计超额、已暂停中转、统计超过 30 分钟未更新、设了额度却读不到文件。
- 达 95% 自动暂停服务器中转：`/api/proxy/segment` 和服务器模式的 `/api/proxy/m3u8` 返回带 `x-icetv-relay-paused: 1` 的 503，`/api/proxy-modes` 将「自动」源报为直连。
- 浏览器直连与「清单中转」仍可播放。直连分片不计本站月流量，中转清单和密钥仍计入。下周期自动恢复，站长可在流量页手动恢复本周期中转。
- 统计文件缺失或读取出错时放行；文件超过 30 分钟未更新仍按最后数据判断，防止导出中断意外恢复中转。
- 统计快照在各进程缓存 30 秒。暂停与恢复还受配置缓存影响，默认约 1 分钟内生效。

## 网页内升级（可选）

dev 通道部署只检测并升级到 dev 镜像（GHCR 上最高的 `X.Y.Z-dev.N` 标签），正式版不提示。

单实例 Docker Compose 部署可接入 updater，由站长在版本面板先下载镜像，再确认重启，确认时会显示将被关闭的观影室与人数。下载期间原容器继续服务；重启前 IceTV 在线备份 SQLite，备份失败会阻止重启。新容器启动或健康检查失败时自动回退旧镜像，并再次验证旧容器健康状态。

1. 在宿主机 `/opt/icetv` 保存原 `compose.yml` 与以下 `compose.updater.yml`。实际目录不同时，同时替换挂载两侧路径。
2. 在该目录的 `.env` 中设置至少 32 字符的高熵随机 `UPDATER_TOKEN`，两服务共用同一值，生成方式见 [.env.example](../.env.example)。

```yml
services:
  icetv:
    environment:
      UPDATER_URL: http://icetv-updater:9330
      UPDATER_TOKEN: ${UPDATER_TOKEN:?请在 .env 中设置升级密钥}

  icetv-updater:
    image: ghcr.io/naseaoi/icetv-updater:latest
    restart: unless-stopped
    environment:
      UPDATER_TOKEN: ${UPDATER_TOKEN:?请在 .env 中设置升级密钥}
      UPDATER_TARGET_CONTAINER: icetv
    volumes:
      - /var/run/docker.sock:/var/run/docker.sock
      - /opt/icetv:/opt/icetv:ro
    logging:
      driver: json-file
      options:
        max-size: 10m
        max-file: '3'
```

```bash
cd /opt/icetv
docker compose -f compose.yml -f compose.updater.yml up -d
```

### 权限与文件

- updater 只走 Compose 内网，**不要发布端口**。只有 updater 挂载 Docker socket，应用容器必须保持无 socket。即使只读挂载也能调用写 API，权限等同宿主机 root。使用可信镜像，保护 token、Compose 文件和内网。
- updater 从目标容器标签还原项目、服务、工作目录及有序的 `-f` 和 `--env-file`。所有 Compose 文件、环境文件和引用的配置都须在相同绝对路径可读；目录外文件另加同路径只读挂载。
- 启动和维护沿用同一组 `-f`。插值变量放 `.env` 或显式 `--env-file`，仅宿主 shell 提供的值无法还原。updater 环境同名变量也参与插值，须保持一致。私有仓库另给 updater 配置 Docker 登录凭证。

### 升级与回退

- 单实例服务使用 `image` 和 `latest`、`dev` 等浮动标签。固定版本、digest、缺 Compose 标签或挂载、updater 不可达时使用版本面板手动更新入口。
- 升级期间保持 Compose 配置与目标镜像标签稳定，暂停外部自动更新及镜像清理。updater 一次只执行一个任务，状态只在内存，须保持运行。
- 重建用本地镜像（`--pull never`），防止 `pull_policy: always` 覆盖回退镜像；保留原数据卷与其他服务。新旧容器以 Docker 健康检查通过为就绪，未配置时须连续运行 20 秒。
- 自动回退只恢复镜像，**不可逆迁移须恢复升级前备份**。SQLite 在线备份在数据库同目录的 `backups/`，保留最近两份；MySQL 须自行[备份](#升级与备份)。
- 版本面板按镜像的 `NEXT_PUBLIC_APP_VERSION` 显示下载版本、判断是否刷新，容器同名变量无效。官方构建用同名 build-arg 注入，`Dockerfile` 运行阶段须保留该 `ENV`；裸构建留空时版本未知。
- `start.js` 启动时调用 `scripts/generate-manifest.js`。保留 `scripts/` 和 standalone 的 `.next/required-server-files.json`，缺版本 ENV 时从后者读图标版本。
- 源码环境有 `src/lib/build-version.js`，按 `next.config.js` 重新解析版本，避免沿用旧产物。

手动升级 updater 时，应用与 updater 选择同一发布通道，默认值见 [.env.example](../.env.example)。将下列 `...` 替换成启动时同组 `-f` 参数，依次执行：

1. `docker compose ... pull icetv-updater`
2. `docker compose ... up -d --no-deps icetv-updater`

## 升级与备份

1. 先按下方步骤备份。使用弹幕或 updater 叠加文件时，所有 Compose 命令都须带启动时同一组 `-f` 参数。
2. v0.7.4 及以上可直接升级；更早版本先升到 v0.7.4，启动一次完成[存储初始化](data-storage.md#初始化与升级基线)，再升级到当前版本。
3. SQLite 的 `LOCAL_DB_PATH` 须指向实际 `.sqlite` 文件，仍写 `.json` 的部署升级前改为对应的 `.sqlite` 路径。
4. Docker 依次执行 `docker compose pull`、`docker compose up -d`，保留原数据卷；Vercel 重新部署时保留原数据库连接。

SQLite 不直接复制正在写入的主文件。停止 IceTV 后备份整个数据目录，或使用数据库在线备份；备份路径使用新的空目录：

```bash
docker compose stop icetv
docker cp icetv:/data ./icetv-backup
docker compose start icetv
```

MySQL 使用逻辑备份，不直接复制运行中的数据卷：

```bash
docker compose exec -T mysql sh -c 'exec mysqldump --single-transaction --no-tablespaces -u root -p"$MYSQL_ROOT_PASSWORD" icetv' > backup.sql
```

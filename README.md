# IceTV

<div align="center">
  <img src="public/logo.webp" alt="IceTV Logo" width="120">
</div>

> 自托管的影视聚合播放器：把多个资源站与直播源汇成一个片库，自动选择更稳定的源播放，支持弹幕、追更提醒、逐集进度与观影记录。还可在观影室与好友同步观看、实时聊天。

<div align="center">

![Next.js](https://img.shields.io/badge/Next.js-16-000?logo=nextdotjs)
![React](https://img.shields.io/badge/React-19-149eca?logo=react)
![TailwindCSS](https://img.shields.io/badge/TailwindCSS-3-38bdf8?logo=tailwindcss)
![TypeScript](https://img.shields.io/badge/TypeScript-5-3178c6?logo=typescript)
![License](https://img.shields.io/badge/License-CC%20BY--NC--SA%204.0-green)
![Docker Ready](https://img.shields.io/badge/Docker-ready-blue?logo=docker)

</div>

> [!IMPORTANT]
> 项目不内置任何播放源，部署后需在管理后台配置资源站。

> [!WARNING]
> 请勿在中国大陆社交平台宣传本项目，不授权任何"科技周刊/月刊"类项目收录。

<table>
  <tr>
    <th>桌面端</th>
    <th>移动端</th>
  </tr>
  <tr>
    <td><img src="public/screenshot-home-desktop.webp" alt="首页 - 桌面端" width="640"></td>
    <td><img src="public/screenshot-home-mobile.webp" alt="首页 - 移动端" width="203"></td>
  </tr>
  <tr>
    <td><img src="public/screenshot-play-desktop.webp" alt="点播页 - 桌面端" width="640"></td>
    <td><img src="public/screenshot-play-mobile.webp" alt="点播页 - 移动端" width="203"></td>
  </tr>
  <tr>
    <td><img src="public/screenshot-party-desktop.webp" alt="观影室 - 桌面端" width="640"></td>
    <td><img src="public/screenshot-party-mobile.webp" alt="观影室 - 移动端" width="203"></td>
  </tr>
  <tr>
    <td><img src="public/screenshot-me-desktop.webp" alt="我的 - 桌面端" width="640"></td>
    <td><img src="public/screenshot-me-mobile.webp" alt="我的 - 移动端" width="203"></td>
  </tr>
</table>

<sub>观影室截图中的账号与聊天内容均为虚拟示例。</sub>

<details>
<summary><b>更多截图：换源与源站近况、直播、后台源站管理</b></summary>

**换源与源站近况**：各源的分辨率、网速与延迟，以及近 7 天的全站表现

<img src="public/screenshot-play-sources.webp" alt="播放页 - 换源列表与源站近况" width="860">

**直播**：同频道多线路合并，标出每条线路的健康状态

<img src="public/screenshot-live.webp" alt="直播页" width="860">

**后台源站管理**：7 天健康度，悬停查看评分构成、卡顿与失败原因

<img src="public/screenshot-admin-sources.webp" alt="后台 - 视频源列表与健康详情" width="860">

<sub>以上三张图中的源站、频道与统计均为示例数据；影片画面来自 Sintel 与 Big Buck Bunny，© Blender Foundation，CC BY 3.0。</sub>

</details>

---

## 目录

- [功能特性](#功能特性)
- [部署](#部署)
- [配置文件](#配置文件)
- [环境变量](#环境变量)
- [开发](#开发)
- [安装到主屏幕](#安装到主屏幕)
- [客户端](#客户端)
- [安全与隐私](#安全与隐私)
- [License](#license)
- [致谢](#致谢)

## 功能特性

**自动选源，播放更稳**

- 起播时结合全站近 7 天的健康度与本机播放表现选源；遇到失效、卡死或无法解码时自动换源，并沿用当前集与进度
- 换源列表直接显示各源的分辨率、网速、延迟与近期稳定性
- 直播自动合并同一频道的多条线路，播放失败时切到下一条
- 支持客户端去广告、跳过片头片尾与自动连播

**观影室**

- 在播放页点「一起看」创建观影室，最多 8 人同步观看，进度、暂停、倍速、选集与换源跟随房主
- 通过邀请链接或房间码加入，也可在「广场」加入公开房间；房主可通过「x人在看」邀请正在看同一部作品的人
- 房内可实时聊天，全屏时也能收发消息
- 观影室默认关闭，需站长在后台「站点设置」中开启；仅支持[单实例常驻部署](docs/watch-party.md)，与 Vercel 和多实例部署不兼容

**追更不漏，进度不乱**

- 收藏豆瓣、Bangumi 上的连载后自动匹配可播放的源，出新集时提醒，并标出今天、明天或星期几更新
- 每集独立记录进度，换到集数不同的源时按集号对应

**弹幕与多端体验**

- 接入弹幕服务后自动匹配弹幕，换源后沿用匹配结果；也可以发送站内弹幕
- 手机竖屏沉浸播放竖版短剧，上下滑动切集；可[安装到主屏幕](#安装到主屏幕)
- 界面支持简体与台湾、香港繁体，默认跟随浏览器语言

**记录与分享**

- 片单可在「广场」公开分享，也可设为游客可见；个人主页展示本命作品与口味相合度
- 关注的人的评分与动态出现在播放页和消息中心
- 观影等级、年度报告，以及看完一部剧后写给未来自己的观后信

**站长省心**

- 后台逐源展示健康评分、卡顿与失败原因，源站持续失效时主动告警
- 限制服务器回源并发与频率；接入 vnstat 后按月额度告警，接近用完时自动暂停服务器中转
- 单实例 Docker Compose 部署可在网页内升级，自动备份 SQLite，新版本启动失败时回退到旧镜像
- 支持邀请码注册与 LinuxDo 登录，按用户组分配可用源；数据库可选 SQLite 或 MySQL，MySQL 支持多实例

## 部署

| 方案                                                 | 适用场景                     |
| ---------------------------------------------------- | ---------------------------- |
| [Docker + SQLite](docs/deployment.md#docker--sqlite) | 单机部署，数据库保存在数据卷 |
| [Docker + MySQL](docs/deployment.md#docker--mysql)   | 多实例共用数据库             |
| [Vercel + MySQL](docs/deployment.md#vercel--mysql)   | 云部署，依赖外部 MySQL       |

弹幕服务可独立接入以上任一方案，见 [接入弹幕服务](docs/deployment.md#接入弹幕服务)；升级前的备份与回退见 [升级与备份](docs/deployment.md#升级与备份)。

## 配置文件

部署后在管理后台填写配置，也可通过配置订阅从远程 JSON 同步。

```json
{
  "cache_time": 7200,
  "api_site": {
    "example": {
      "api": "http://xxx.com/api.php/provide/vod",
      "name": "示例资源"
    }
  },
  "custom_category": [
    {
      "name": "华语",
      "type": "movie",
      "query": "华语"
    }
  ],
  "lives": {
    "example": {
      "name": "示例直播",
      "url": "http://xxx.com/live.m3u"
    }
  }
}
```

| 字段              | 说明                                                                                                           |
| ----------------- | -------------------------------------------------------------------------------------------------------------- |
| `cache_time`      | 豆瓣接口的浏览器缓存时长（秒）                                                                                 |
| `api_site`        | 资源站，兼容苹果 CMS V10 API。键为唯一标识；`api` 为接口地址，`name` 为显示名称，`detail` 为可选的详情页根 URL |
| `custom_category` | 自定义分类，`type` 取 `movie` 或 `tv`，`query` 为豆瓣检索关键词                                                |
| `lives`           | 直播源。`url` 为 M3U 地址，`ua` 为可选请求 UA，`epg` 为可选节目单地址                                          |

## 环境变量

变量与默认值以 [.env.example](.env.example) 为准。签名密钥、反代层数、内网弹幕等易错配置见 [环境变量边界](docs/deployment.md#环境变量边界)。

## 开发

```bash
pnpm install
cp .env.example .env
pnpm dev
```

改代码前先读 [AGENTS.md](AGENTS.md)，其余工程文档见 [docs/](docs/README.md)。

## 安装到主屏幕

安装后以独立 App 的方式打开，不显示浏览器地址栏。iPhone 浏览器的地址栏在全屏播放时可能仍会显示，建议用这种方式观看。

- **iPhone / iPad**：用 Safari 打开站点，点「分享」→「添加到主屏幕」，有「作为网页 App 打开」选项时保持开启，再点「添加」
- **Android**：用 Chrome 打开站点，在菜单中选「添加到主屏幕」或「安装应用」

首次从主屏幕打开时可能需要重新登录。iPhone 横屏观看前，先在控制中心关闭「竖排方向锁定」。

## 客户端

IceTV 兼容 MoonTV 系客户端的接口，可用以下客户端登录本站，同步播放记录、收藏与搜索历史：

- [Selene](https://github.com/MoonTechLab/Selene)
- [OrionTV](https://github.com/zimplexing/OrionTV)：Android TV

本站一侧的接入要求：

1. 服务器地址填站点根地址，如 `https://tv.example.com`，不加 `/api`，客户端设备须能直接访问
2. 用本站用户名与密码登录，普通用户即可，可用源随用户组权限；经 LinuxDo 注册的账号没有可用密码，先在网页端「个人资料」中设置密码，用户名以本站显示的为准，不一定与 LinuxDo 用户名相同
3. 建议使用 HTTPS 部署：HTTPS 下登录 Cookie 带 `Secure` 标记，反向代理须透传 `Cookie` / `Set-Cookie` 并如实转发 `X-Forwarded-Proto`

客户端直接播放源站地址，不经过本站的服务器代理与线路回落；逐集解析型源站在客户端不可播放，追更、逐集进度、评价与片单仅网页端提供。客户端侧的安装与设置见各自项目说明。

## 安全与隐私

**建议仅供个人或小范围使用，不开放公网注册：**

1. `ICETV_PASSWORD` 与 `AUTH_SECRET` 使用高熵随机值
2. 注册默认关闭，需要时在后台开启并要求邀请码
3. 部署在反向代理之后时设置 `TRUSTED_PROXY_COUNT`

**声明**：本项目仅供学习和个人使用，请勿用于商业或公开服务。公开分享导致的法律问题由用户自行承担，开发者不对用户使用行为承担法律责任。本项目不在中国大陆地区提供服务，如有向该地区提供服务属个人行为，产生的法律风险及责任由用户自行承担。

## License

[CC BY-NC-SA 4.0](LICENSE) © 2025 IceTV & Contributors

## 致谢

- [ts-nextjs-tailwind-starter](https://github.com/theodorusclarence/ts-nextjs-tailwind-starter)
- [LibreTV](https://github.com/LibreSpark/LibreTV)
- [ArtPlayer](https://github.com/zhw2590582/ArtPlayer)
- [HLS.js](https://github.com/video-dev/hls.js)
- [danmu_api](https://github.com/huangxd-/danmu_api) — 弹幕服务
- [Zwei](https://github.com/bestzwei) — 豆瓣 CORS proxy
- [CMLiussss](https://github.com/cmliu) — 豆瓣 CDN
- [LINUX DO](https://linux.do) — 社区

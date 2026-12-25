# 心里有数生产部署操作文档

适用方案为腾讯云轻量应用服务器承载 Node.js 后端和 PostgreSQL，通过 CloudBase AnyService 供微信小程序访问。核实日期为 2026 年 12 月 25 日。

本次只新增本文档。文中的服务器配置文件、命令和小程序调用示例均未执行，项目代码和当前本机联调配置没有修改。

## 1. 开始前先确认 AnyService 是否可用

**腾讯云已公告，自 2026 年 12 月 30 日起，未开通或使用过 AnyService 的环境将无法启用该服务。已开通或创建过服务的环境可以继续使用。** 操作前在自己的云开发环境中核实是否已有可用服务。对于截止日期后的存量环境能否继续新建接入，以控制台实际权限为准。不要先买完资源，再确认入口是否存在。[官方停止新增公告](https://docs.cloudbase.net/changelog/announcement/anyservice-disable-new)

AnyService 直接选择轻量服务器资源的接入方式目前要求上海地域，而且资源需要在环境所属腾讯云账号下。本文按同账号、上海轻量服务器编写。云开发环境内的新建轻量服务器入口已经调整，需要在独立的轻量应用服务器控制台创建主机。[轻量服务器接入指引](https://docs.cloudbase.net/anyservice/quickstart-lh)、[资源范围说明](https://docs.cloudbase.net/anyservice/faq)、[轻量能力调整公告](https://docs.cloudbase.net/changelog/announcement/lighthouse-adjustment)

如果环境无法启用 AnyService，轻量服务器上的后端部署部分仍可使用。入口方案需要另选，官方给出的替代方向是通过云托管转发。本文没有把该方案当成已经部署好的能力，也没有将它混入以下操作步骤。

## 2. 部署完成后是什么结构

```text
微信小程序
  │ wx.cloud.callContainer
  ▼
CloudBase AnyService
  │ 根据服务标识转发
  ▼
上海轻量应用服务器的 80 端口
  │ Nginx 检查 AnyService 源站访问凭证
  ▼
Node.js 后端的 3000 端口，仅容器网络可访问
  ▼
PostgreSQL 16，仅容器网络可访问，数据持久化到独立卷
```

本文选择 Ubuntu 24.04 LTS、Docker Compose、单台服务器和单个后端实例。它适合先上线验证业务，服务器故障时仍会整体停服。资源规格可先按 2 核、4 GB 内存预估，再结合 AI 并发、数据库大小和监控调整。这是容量起点，未经过本项目生产压力测试。

AnyService 接入可以免去小程序端配置普通请求域名白名单，但需要使用它对应的 SDK 调用方式。**当前项目尚未适配 AnyService，服务器部署完成后，还需要一次小程序请求层改造才能完整上线。** 详见第 9 节。[AnyService 概述](https://docs.cloudbase.net/anyservice/intro)

### 关于传输加密

本文的轻量资源接入示例沿用官方指引中的 HTTP 80 端口。小程序到云入口的加密，不代表云入口到源站也一定是 HTTPS。HTTP 回源时，源站访问凭证和业务请求没有 TLS 加密。若源站经公网访问，应采用 AnyService 的 HTTPS 公网源站方式，并在服务器配置域名与可信证书。直接选择轻量资源时，回源网络属性需向腾讯云确认，本文不将它假定为已验证的私网加密链路。[源站安全配置](https://docs.cloudbase.net/anyservice/usage)、[HTTPS 公网源站接入](https://docs.cloudbase.net/anyservice/quickstart)

## 3. 准备这些信息

| 需要准备 | 用途 |
| --- | --- |
| 腾讯云账号下可用的 CloudBase 环境 ID | 小程序初始化云开发环境 |
| 可用的 AnyService 接入权限 | 将请求转到轻量服务器 |
| 同账号上海地域轻量服务器及公网 IP | 安装并运行后端 |
| Ubuntu 24.04 LTS 和服务器 SSH 登录方式 | 执行本文 Linux 命令 |
| 小程序真实 AppID 与 AppSecret | 当前后端通过微信登录换取用户身份 |
| 生产 AI 地址、模型 ID、密钥 | 真实 AI 生成能力 |
| 生产数据是否需要从本地迁移 | 决定首次上线使用空库还是恢复已有数据库 |

AppSecret、AI 密钥和服务器密码只在腾讯云控制台或服务器上填写。不要填进小程序、截图、聊天记录或上传压缩包。

CloudBase 环境需要关联或授权给对应小程序。AnyService 套餐可用性和费用以该环境当前控制台为准，不将服务器套餐费用理解为已经包含全部云开发费用。[AnyService 常见问题](https://docs.cloudbase.net/anyservice/faq)

## 4. 创建服务器并安装 Docker

在腾讯云轻量应用服务器控制台选择上海地域和 Ubuntu 24.04 LTS 系统镜像。本文按新主机编写，已有网站或其他服务的主机需要先检查 80 端口占用。

在轻量服务器防火墙中设置以下规则，同时检查系统自身防火墙。

| 端口 | 设置 |
| --- | --- |
| TCP 22 | 只允许自己的管理 IP，或使用腾讯云控制台登录 |
| TCP 80 | 允许 AnyService 回源，具体来源范围按官方提供的信息配置 |
| TCP 443 | 采用 HTTPS 回源时开放 |
| TCP 3000、5432、55432 | 不开放公网访问，本文也不将这些容器端口发布到主机 |

没有确认 AnyService 固定出口范围时，不要随意填写一个猜测的 IP。若联调临时开放 80 到所有来源，保留下文的源站凭证检查。Docker 发布的端口可能绕过部分 UFW 规则，不能仅依赖 UFW 限制公网访问。[腾讯云防火墙说明](https://cloud.tencent.com/document/product/1207/44577)、[Docker 防火墙说明](https://docs.docker.com/engine/install/ubuntu/)

下面的服务器命令都在 **Linux Bash** 中运行。先登录服务器，进入管理员终端。

```bash
sudo -i
apt-get update
apt-get install -y ca-certificates curl openssl nano
install -m 0755 -d /etc/apt/keyrings
curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
chmod a+r /etc/apt/keyrings/docker.asc
cat > /etc/apt/sources.list.d/docker.sources <<EOF
Types: deb
URIs: https://download.docker.com/linux/ubuntu
Suites: $(. /etc/os-release && echo "${UBUNTU_CODENAME:-$VERSION_CODENAME}")
Components: stable
Architectures: $(dpkg --print-architecture)
Signed-By: /etc/apt/keyrings/docker.asc
EOF
apt-get update
apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
systemctl enable --now docker
docker version
docker compose version
```

以上安装方式参考 [Docker 官方 Ubuntu 安装文档](https://docs.docker.com/engine/install/ubuntu/)。如软件下载源访问失败，应先解决服务器到官方源或经过核验的镜像源的连接。

## 5. 打包上传后端

在本机 **PowerShell** 的项目根目录执行。将示例 IP 换成自己的服务器 IP。上传账号如为 `ubuntu`，同步替换命令中的 `root`。

```powershell
Set-Location D:\project\xinli-wechat
tar.exe -czf "$env:TEMP\xinli-backend-20261225-01.tar.gz" package.json package-lock.json server miniprogram/lib/planner.js
scp.exe "$env:TEMP\xinli-backend-20261225-01.tar.gz" root@服务器公网IP:/tmp/
```

这个压缩包包含后端目录、依赖清单和共用的 `miniprogram/lib/planner.js`。后端 AI 模块直接引用这个共用文件，漏传会导致启动时报 `MODULE_NOT_FOUND`。包内不包含 `.local`、本地数据库、密钥、小程序页面或 `node_modules`。

回到服务器的管理员 Bash 终端。

```bash
install -d -m 0755 /opt/xinli/deploy /opt/xinli/releases/20261225-01
install -d -m 0700 /etc/xinli /var/backups/xinli
tar -xzf /tmp/xinli-backend-20261225-01.tar.gz -C /opt/xinli/releases/20261225-01
```

## 6. 创建服务器配置

本节文件都创建在服务器上。它们仅作为文档示例提供，本地仓库中没有新增这些配置或执行它们。

### 6.1 环境变量与密钥

首次部署执行下面这段命令。已有 `/etc/xinli/prod.env` 时会停止，避免覆盖数据库密码和会话密钥。

```bash
(
  set -eu
  umask 077
  set -o noclobber
  cat > /etc/xinli/prod.env <<EOF
APP_VERSION=20261225-01
RELEASE_DIR=/opt/xinli/releases/20261225-01
POSTGRES_PASSWORD=$(openssl rand -hex 32)
XINLI_DB_PASSWORD=$(openssl rand -hex 32)
SESSION_SECRET=$(openssl rand -hex 32)
ORIGIN_PASSWORD=$(openssl rand -hex 32)
WECHAT_APPID=填写真实的小程序AppID
WECHAT_APP_SECRET=填写真实的小程序AppSecret
AI_BASE_URL=填写生产AI接口的HTTPS基础地址
AI_MODEL=填写服务商提供的模型ID
AI_API_KEY=填写生产AI密钥
EOF
)
nano /etc/xinli/prod.env
```

编辑文件时替换所有“填写……”字段。CloudBase、微信登录和模型服务的密钥用途不同，不能互相替代。占位值没有填完前不要启动后端。

| 参数 | 当前项目中的实际作用 |
| --- | --- |
| `WECHAT_APPID`、`WECHAT_APP_SECRET` | `/api/auth/login` 调用微信 `jscode2session` |
| `SESSION_SECRET` | 签发和验证后端自己的登录凭证，需要固定保存 |
| `XINLI_DB_PASSWORD` | 应用数据库账号密码，由部署配置组装进 `DATABASE_URL` |
| `POSTGRES_PASSWORD` | PostgreSQL 管理账号密码 |
| `ORIGIN_PASSWORD` | AnyService 与 Nginx 之间的源站访问凭证 |
| `AI_BASE_URL`、`AI_MODEL`、`AI_API_KEY` | 后端访问模型服务，不传到小程序 |

`.local/ai.env` 只由本地启动器加载。生产入口 `server/index.js` 不会自动读取这个文件，所以需要通过容器环境变量注入。生产 AI 地址也不能继续指向自己电脑的 `127.0.0.1` 或本机代理。

如模型需要 `AI_TOKEN_FIELD`、`AI_DISABLE_THINKING` 或其他可选参数，需同时加入环境文件和下一节 Compose 的 `app.environment`。当前文档只接入基础三个参数，不会因为把其他字段写入环境文件就自动传入容器。

数据库密码和 `SESSION_SECRET` 在更新版本时沿用。修改 Compose 环境变量不会自动修改已有数据库卷中的密码。备份该环境文件时使用受控、加密的备份位置。

### 6.2 Dockerfile

在服务器创建 `/opt/xinli/deploy/Dockerfile`。

```dockerfile
FROM node:22-bookworm-slim
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --chown=node:node server ./server
COPY --chown=node:node miniprogram/lib/planner.js ./miniprogram/lib/planner.js
USER node
EXPOSE 3000
CMD ["node", "server/index.js"]
```

选择 Node.js 22 是为了贴近项目当前本地运行版本。部署时拉取该受支持版本的补丁镜像，后续升级运行时需要重新测试。[Node.js 版本状态](https://nodejs.org/en/about/previous-releases)

### 6.3 Compose

在服务器创建 `/opt/xinli/deploy/compose.prod.yaml`。

```yaml
name: xinli-prod
services:
  postgres:
    image: postgres:16-alpine
    restart: unless-stopped
    environment:
      POSTGRES_DB: xinli
      POSTGRES_USER: postgres
      POSTGRES_PASSWORD: ${POSTGRES_PASSWORD:?请设置数据库管理密码}
      XINLI_DB_PASSWORD: ${XINLI_DB_PASSWORD:?请设置应用数据库密码}
      TZ: Asia/Shanghai
    volumes:
      - postgres-data:/var/lib/postgresql/data
    healthcheck:
      test: [CMD-SHELL, 'pg_isready -U postgres -d xinli']
      interval: 5s
      timeout: 3s
      retries: 20
    logging:
      driver: json-file
      options: {max-size: 10m, max-file: '5'}

  app:
    image: xinli-backend:${APP_VERSION:?请设置发布版本}
    build:
      context: ${RELEASE_DIR:?请设置代码目录}
      dockerfile: /opt/xinli/deploy/Dockerfile
    restart: unless-stopped
    init: true
    stop_grace_period: 30s
    environment:
      NODE_ENV: production
      TZ: Asia/Shanghai
      PORT: '3000'
      XINLI_LOCAL_MODE: '0'
      XINLI_LAN_HOST: 0.0.0.0
      DATABASE_URL: postgres://xinli:${XINLI_DB_PASSWORD:?请设置应用数据库密码}@postgres:5432/xinli
      SESSION_SECRET: ${SESSION_SECRET:?请设置会话密钥}
      WECHAT_APPID: ${WECHAT_APPID:?请设置小程序AppID}
      WECHAT_APP_SECRET: ${WECHAT_APP_SECRET:?请设置小程序AppSecret}
      AI_BASE_URL: ${AI_BASE_URL:?请设置AI地址}
      AI_MODEL: ${AI_MODEL:?请设置模型ID}
      AI_API_KEY: ${AI_API_KEY:?请设置AI密钥}
    depends_on:
      postgres: {condition: service_healthy}
    healthcheck:
      test: [CMD, node, -e, 'fetch("http://127.0.0.1:3000/healthz").then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))']
      interval: 20s
      timeout: 5s
      retries: 3
      start_period: 20s
    logging:
      driver: json-file
      options: {max-size: 10m, max-file: '5'}

  nginx:
    image: nginx:stable-alpine
    restart: unless-stopped
    ports:
      - '80:80'
    volumes:
      - /opt/xinli/deploy/nginx.conf:/etc/nginx/conf.d/default.conf:ro
      - /etc/xinli/anyservice-credentials.conf:/etc/nginx/anyservice-credentials.conf:ro
    depends_on:
      app: {condition: service_healthy}
    logging:
      driver: json-file
      options: {max-size: 10m, max-file: '5'}

volumes:
  postgres-data:
    name: xinli_prod_postgres_data
```

不复用本地 `compose.local.yaml` 或 `npm run local`。本地启动器会启用专用本机账号、写本机偏好和处理本地 Docker 环境，生产需要使用上面的正式入口。

`restart` 负责进程退出后的拉起，健康检查负责显示状态。容器处于 `unhealthy` 但主进程还活着时，Compose 不会仅凭健康状态自动重启，需要监控告警并排查。

### 6.4 Nginx 回源配置

在服务器创建 `/opt/xinli/deploy/nginx.conf`。

```nginx
map $http_x_anyservice_authorization $anyservice_allowed {
    default 0;
    include /etc/nginx/anyservice-credentials.conf;
}

server {
    listen 80;
    server_name _;
    client_max_body_size 256k;

    if ($anyservice_allowed = 0) { return 403; }

    location / {
        proxy_pass http://app:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header Connection "";
        proxy_set_header Authorization $http_authorization;
        proxy_set_header X-AnyService-Authorization "";
        proxy_buffering off;
        proxy_cache off;
        proxy_read_timeout 300s;
        proxy_send_timeout 300s;
    }
}
```

AnyService 的源站凭证放在 `X-AnyService-Authorization`，应用自己的登录凭证仍放在 `Authorization: Bearer ...`。两者分别验证，不能让代理覆盖用户的 Bearer 登录凭证。源站凭证由 Nginx 检查，当前后端代码不会自行检查它。[官方凭证字段说明](https://docs.cloudbase.net/anyservice/usage)

当前 `aiWatch` 返回约 12 秒一轮的 NDJSON 分段数据，普通生成先创建后台任务，再读取状态。关闭代理缓冲有利于进度即时显示。它不是让客户端一直等待模型同步生成的配置。

### 6.5 生成 Nginx 源站凭证文件

以下命令只从环境文件读取自动生成的十六进制密码，不输出密码。

```bash
(
  set -eu
  umask 077
  origin_password=$(sed -n 's/^ORIGIN_PASSWORD=//p' /etc/xinli/prod.env)
  test -n "$origin_password"
  origin_basic=$(printf 'xinli_origin:%s' "$origin_password" | openssl base64 -A)
  printf '"Basic %s" 1;\n' "$origin_basic" > /etc/xinli/anyservice-credentials.conf
)
```

在 AnyService 控制台填写相同的源站 Basic Auth 信息，用户名用 `xinli_origin`，密码用环境文件中的 `ORIGIN_PASSWORD`。如界面要求完整的 Header 值，应填对应的 `Basic <Base64>` 值，不额外重复编码。

Nginx 没有正确凭证时会返回 403，包括 `/healthz`。因此后文分别检查后端内部健康和云入口健康。

## 7. 初始化数据库并启动

先在当前服务器 Bash 终端定义一个便于执行维护命令的函数。新开终端后重新定义即可。

```bash
xinli_compose() {
  docker compose --project-directory /opt/xinli \
    --env-file /etc/xinli/prod.env \
    -f /opt/xinli/deploy/compose.prod.yaml "$@"
}
xinli_compose config --quiet
xinli_compose build --pull app
xinli_compose up -d --wait postgres
```

下面按全新数据库创建非超级用户的应用账号，并将业务数据库归它所有。不要在来源不明的已有数据库上直接执行初始化。

```bash
xinli_compose exec -T postgres sh -c \
  'psql -U postgres -d postgres -v ON_ERROR_STOP=1 --set=app_password="$XINLI_DB_PASSWORD"' <<'SQL'
SELECT format('CREATE ROLE xinli LOGIN PASSWORD %L', :'app_password')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'xinli') \gexec
ALTER DATABASE xinli OWNER TO xinli;
SQL
xinli_compose run --rm --no-deps app node server/db/migrate.js
xinli_compose exec -T postgres psql -U postgres -d xinli \
  -c 'SELECT version, filename FROM xl_schema_migrations ORDER BY version;'
xinli_compose up -d --wait app nginx
xinli_compose exec -T nginx nginx -t
xinli_compose ps
```

迁移记录应包含 `001_schema.sql` 和 `002_conversations.sql`。当前迁移程序使用事务并记录已执行版本，后续重复执行会检查现有记录。

如果计划迁移已有数据，先按第 11 节做备份与恢复演练，然后再对恢复后的库运行迁移。不要先写入一批正式用户数据，再覆盖整库。

内部连通性检查使用容器自带的 Node.js，无需将应用端口开放到公网。

```bash
xinli_compose exec -T app node -e 'fetch("http://127.0.0.1:3000/healthz").then(async r=>{console.log(r.status,await r.text());process.exit(r.ok?0:1)}).catch(()=>process.exit(1))'
xinli_compose exec -T app node -e 'fetch("http://127.0.0.1:3000/api/auth/local",{method:"POST"}).then(r=>{console.log("local login",r.status);process.exit(r.status===404?0:1)}).catch(()=>process.exit(1))'
xinli_compose logs --tail 100 app
```

第一条应返回 HTTP 200 和 `{"ok":true}`，第二条必须返回 404。`/healthz` 当前只检查 HTTP 进程能否响应，不代表数据库或 AI 已验证可用。

## 8. 在 CloudBase 创建 AnyService 接入

1. 打开有权限使用 AnyService 的云开发环境，确认环境 ID 与后续小程序初始化一致。
2. 确认环境已经关联或授权给该小程序。
3. 进入 AnyService，选择新建服务接入。如果入口因停止新增政策不可用，返回第 1 节确认方案。
4. 服务名称可填“心里有数生产后端”，服务标识填 `xinli_prod`。
5. 源站类型选择“腾讯云 Lighthouse 轻量主机”，选择同账号上海主机，监听端口填 `80`。
6. 配置第 6 节生成的源站访问凭证并保存。
7. 使用下面的 SDK 调用示例验证 `/healthz`。

选择其他地域的主机时，不能指望它出现在上海资源选择器里。公网源站方式是另外一种接入路径，网络、加密和计费需要按对应方式确认。[官方轻量接入步骤](https://docs.cloudbase.net/anyservice/quickstart-lh)

SDK 示例仅供后续接入时使用，本次没有写入 `miniprogram/app.js` 或其他代码。

```javascript
wx.cloud.init({
  env: '填写实际的生产环境ID',
})

const result = await wx.cloud.callContainer({
  path: '/healthz',
  method: 'GET',
  header: {
    'X-WX-SERVICE': 'tcbanyservice',
    'X-AnyService-Name': 'xinli_prod',
    'Content-Type': 'application/json',
  },
})
console.log(result.statusCode, result.data)
```

预期返回 HTTP 200 和 `{"ok":true}`。环境 ID、服务标识、主机和端口要对应同一个接入。出现 403 时，先查 AnyService 源站凭证是否与 Nginx 配置一致。

## 9. 本项目后续需要适配什么

| 当前文件或行为 | 后续接入工作 |
| --- | --- |
| `miniprogram/app.js` 目前为 `App({})` | 初始化实际生产 CloudBase 环境 |
| `miniprogram/lib/data.js` 的 `request()` 使用 `wx.request` | 接入 `wx.cloud.callContainer`，保留方法、路径、请求体、HTTP 错误处理和 Bearer Header |
| `watchProgress()` 直接调用 `wx.request` 并监听分段事件 | 单独验证 SDK 的分段读取能力与当前 NDJSON 协议，未验证前使用项目已有的状态轮询路径 |
| `api-config.js` 目前为本地地址并有 `local: true` | 关闭本地模式，并使用适配后的生产环境与服务标识配置 |
| 登录 Token、本机快照等缓存按 `conf.baseUrl` 区分 | 为 AnyService 环境和服务设计稳定的缓存标识，隔离本地与生产，保留账号隔离 |
| 后端 `/api/auth/login` 使用 `wx.login` 的 code 换身份 | 初次接入继续保留现有登录流程，后端 AppID 与小程序保持一致 |

**不能只把 `baseUrl` 改成环境 ID、服务标识或服务器 HTTP IP，就认为完成了 AnyService 接入。** 当前 `configure.cjs` 的生产参数用于普通 HTTPS 域名请求，不会自动改造为 AnyService SDK。

AnyService 可以传入微信身份 Header，但当前后端仍校验自己签发的 Bearer Token。现有代码不应直接改成信任来自公网的 `X-WX-OPENID`。若今后改用 Header 登录，需要另行验证可信回源和身份边界。

官方说明支持 SSE 和 WebSocket，但项目的进度接口实际使用 NDJSON。是否逐段透传、SDK 事件如何消费，需要实测，不能仅凭协议宣传就判断现有进度界面可以直接使用。[调用方式与 Header 说明](https://docs.cloudbase.net/anyservice/usage)

## 10. 正式发布前逐项验证

服务器准备完成后，先发布小程序体验版验证完整业务，再提交审核发布。当前文档提供的是操作顺序，以下项目还没有在真实生产环境执行。

| 验证内容 | 通过标准 |
| --- | --- |
| 生产登录模式 | `/api/auth/local` 返回 404，真实微信账号可以登录 |
| 云入口 | SDK 调用 `/healthz` 成功，没有源站 403 或网关 502 |
| 数据库读写 | 创建计划、添加待办、完成和恢复后重新进入仍保留 |
| 两账号隔离 | 两部手机分别登录，不会互相看到未共享计划 |
| 协作流程 | 邀请、申请、同意、认领、转办各完成一次 |
| AI 能力 | 真正调用生产模型，生成、追问、确认创建均成功 |
| 后台生成 | 退出页面后仍可返回查看结果，轮询或进度流正确 |
| 重启恢复 | 先在测试数据上重启后端，已有计划不丢，处理中草稿可以恢复或重试 |
| 公网暴露面 | 3000、5432、55432 不可从公网直连，源站缺少凭证返回 403 |
| 费用与告警 | 腾讯云资源、模型额度、磁盘和服务不可用均有可收到的提醒 |
| 备份 | 已有异机备份，并成功恢复到临时数据库核对 |

当前代码对同一用户的 AI 并发有约束，仍需结合实际调用量设置模型费用提醒和整体容量限制。AnyService 的环境 QPS 配额、模型配额与轻量主机容量需要分别观察。

## 11. 数据备份与本地数据迁移

### 11.1 备份生产数据库

在定义过 `xinli_compose` 的服务器 Bash 终端执行。

```bash
(
  set -eu
  umask 077
  backup_file="/var/backups/xinli/xinli-$(date +%Y%m%d-%H%M%S).dump"
  xinli_compose exec -T postgres pg_dump -U postgres -d xinli -Fc > "$backup_file.partial"
  test -s "$backup_file.partial"
  mv -- "$backup_file.partial" "$backup_file"
  printf '备份已写入 %s\n' "$backup_file"
)
```

这里使用 PostgreSQL 自定义归档格式，恢复使用 `pg_restore`。[PostgreSQL 备份格式说明](https://www.postgresql.org/docs/16/app-pgdump.html)

上线后将备份设为定时任务，至少每天一次，并复制到另一台机器或有权限控制的对象存储。任务应使用 Compose 的完整路径和环境参数，不能直接依赖交互终端中的函数。保留周期按数据重要性安排，先完成异机副本，再清理旧备份。单机 Docker 卷和同盘备份不能覆盖整机丢失的情况。

### 11.2 演练恢复

以下示例恢复到全新的 `xinli_restore_check`，不覆盖生产库。把备份文件路径换成实际文件。临时库已存在时换一个新库名。

```bash
xinli_compose exec -T postgres createdb -U postgres -O xinli xinli_restore_check
xinli_compose exec -T postgres pg_restore -U postgres --no-owner --role=xinli \
  --exit-on-error -d xinli_restore_check < /var/backups/xinli/替换为实际备份文件.dump
xinli_compose exec -T postgres psql -U postgres -d xinli_restore_check \
  -c 'SELECT count(*) FROM xl_plans; SELECT count(*) FROM xl_tasks;'
```

### 11.3 本机数据是否会自动上云

不会。生产环境的空数据库与电脑本地 Docker 数据库互相独立。本地已确认创建的计划等数据需要先导出数据库，再在正式产生业务数据之前恢复和迁移。

当前本机模拟器有独立的固定用户身份，真实微信身份由 AppID 与微信 OpenID 生成。把数据库搬到服务器不会自动把模拟器计划转给自己的微信账号。真实微信联调账号的数据迁移时也要核对 AppID 和用户身份是否一致。

AI 对话和已提交状态有 PostgreSQL 持久化，未提交输入和部分手动编辑只在设备本地。仅备份数据库不会包含所有未提交的设备草稿。生产接入改造前应先确定这些草稿是否需要保留。

## 12. 更新、回滚与排障

### 更新一个版本

1. 在本地先运行 `npm test`，给新包使用新的版本名。
2. 将后端包上传并解压到新的 `/opt/xinli/releases/版本名`，保留旧版本目录。
3. 备份数据库，记录当前 `APP_VERSION`，保留旧镜像。
4. 在 `/etc/xinli/prod.env` 中只调整 `APP_VERSION` 和 `RELEASE_DIR`。
5. 在服务器依次执行下面的命令，每一步成功后再继续。

```bash
xinli_compose config --quiet
xinli_compose build --pull app
xinli_compose run --rm --no-deps app node server/db/migrate.js
xinli_compose up -d --no-deps --wait app
xinli_compose exec -T nginx nginx -t
xinli_compose restart nginx
xinli_compose ps
xinli_compose logs --tail 100 app nginx
```

这里的单实例更新会有短暂中断。重启 Nginx 是为了重新解析重建后的应用容器地址。更新完成后重新执行云入口与关键业务验证。

### 回滚应用

将环境文件中的 `APP_VERSION` 与 `RELEASE_DIR` 改回记录的旧版本，确认旧镜像存在，再执行以下命令。

```bash
xinli_compose up -d --no-deps --no-build --wait app
xinli_compose restart nginx
xinli_compose ps
```

回滚镜像不会回滚数据库结构或数据。数据库有破坏性变更时，需要单独设计迁移和恢复方案，不能将旧备份直接覆盖已经产生新业务数据的生产库。维护时不要运行 `docker compose down -v`，它会删除本文挂载的数据卷。

### 常见现象

| 现象 | 优先检查 |
| --- | --- |
| AnyService 没有新建入口 | 是否触发 2026 年 12 月 30 日的停止新增政策、环境是否有权限 |
| 找不到轻量主机 | 是否同账号、上海地域 |
| 403 | AnyService 源站凭证与 Nginx 是否一致 |
| 502 或源站连接失败 | 80 防火墙、Nginx 状态、app 容器健康和监听地址 |
| 微信登录失败 | AppID、AppSecret、真实 `wx.login` code，以及服务器能否连接 `api.weixin.qq.com` |
| 数据库密码错误 | 卷是否已有旧账号密码，是否误改了环境文件 |
| AI 一直失败 | 服务器是否可访问模型地址、模型 ID 与额度、是否误用了电脑本地代理 |
| AI 没有即时进度但最终有结果 | AnyService SDK 分段能力、NDJSON 消费、代理缓冲和轮询降级 |
| 重启后计划消失 | 是否接入了错误数据库、错误卷、错误微信 AppID 或本地模式 |
| `/healthz` 正常但业务失败 | 继续检查数据库、登录和 AI，健康接口当前不会覆盖这些依赖 |

本次文档编写已核对当前仓库的启动入口、迁移、登录、AI 持久化和小程序请求实现。尚未登录腾讯云控制台、创建资源、运行服务器命令或验证真实 AnyService 链路。

# 心里有数生产部署、自动发布与维护记录

本文记录本项目在腾讯云服务器上的实际部署。核实日期为 2026 年 12 月 25 日。数据库使用独立空库，本机测试数据没有迁移。本文不记录密码、密钥或完整访问凭证。

## 1. 当前实际状态

| 项目 | 实际结果 |
| --- | --- |
| 服务器 | `175.178.62.55`，Ubuntu 24.04.4 LTS，x86_64 |
| 地域 | 服务器元数据实测为 `ap-guangzhou`，广州 |
| 部署方式 | Docker Compose，独立项目 `xinli-prod` |
| 接入端口 | `HTTPS 8081`，映射到项目独立 Nginx 容器的 443 |
| 原有服务 | 保留现有 80、443、8080、主机 PostgreSQL 和其他项目容器 |
| 数据库 | 独立 PostgreSQL 16 容器和持久化卷，生产空库 |
| 后端验证 | HTTP 健康、数据库迁移、禁用本地登录、业务请求鉴权均通过 |
| AI 接口 | 生产模型接口实测成功，约 4.4 秒，未切换备用接口 |
| AI 业务任务 | 使用独立临时测试账号，后台生成约 24 秒完成，返回 2 项待办，测试对话已移除 |
| GitHub 自动部署 | 已配置并实际执行成功，最新重跑的测试、部署与公网检查全部通过 |
| 定时备份 | 每日 03:15 UTC 开始，附加不超过 5 分钟随机延迟，已启用并手动验证成功 |
| 备份恢复 | 已恢复到临时库，迁移版本和数据行数核对通过 |
| 公网入口 | HTTPS 证书可信；无凭证返回 403，正确源站凭证返回 200，GitHub 公网检查成功 |
| TLS 与续期 | 已签发 Let's Encrypt 公网 IP 证书，独立定时器每日检查续期 4 次；手动服务执行成功 |
| CloudBase 环境 | `screeching-ant-d3gj009s249ee24cc`；已从微信开发者工具通过 SDK 调用实际 AnyService |
| 域名 | 用户暂无域名；当前使用可信公网 IP 证书，无需购买域名即可加密回源 |
| AnyService | 用户已创建，实际标识为 `xinliprod`（没有下划线）；微信 SDK 健康检查、真实登录及 AI 任务已通过 |
| 小程序接入 | SDK 转发、真实微信登录、状态轮询及缓存隔离已完成；开发者工具实际联调成功，尚未发布体验版 |

首次成功的自动部署记录为 [GitHub Actions 51719572444](https://github.com/shaohua-code/xinliyoushu/actions/runs/51719572444)，发布提交为 `87d527271589ba4309e7d44d4d9ba2dc6322e9b8`。

之后的 [Actions 51720527184](https://github.com/shaohua-code/xinliyoushu/actions/runs/51720527184) 已完成测试与服务器部署，新增的公网检查超时，因此整次流程标记为失败。该次发布的 `b1adbdb6acab40dd64e8401d14ca104f68cb6f80` 已通过服务器内部健康检查。后续生效版本以服务器的 `current.env` 和 Actions 对应步骤共同判断，不能把公网失败理解为数据库丢失或所有容器停机。

HTTPS 升级前运行版本为 `edad7b504b6d1ab9f1a5837ea79a5728fbf539c0`。用户确认开放端口后，本机从公网访问当时的 HTTP 入口得到预期的 403。随后重新运行 [Actions 51721891777 的第 2 次执行](https://github.com/shaohua-code/xinliyoushu/actions/runs/51721891777/attempts/2)，测试、同版本部署验证与公网检查全部成功，流程于 2026 年 12 月 25 日 05:43:59 UTC（北京时间 13:43:59）记录为成功。

三个项目容器正常运行，应用和数据库健康检查通过，每日备份定时器为 active。服务器复核的数据库迁移、HTTP、本地登录禁用与鉴权检查均通过。此前核对的生产库计划和 AI 对话均为零，生产数据库使用新建空库，本地测试数据保留原处。此次重跑验证同一部署版本，没有为重试创建新的应用发布。

随后为无域名场景完成公网 IP 的可信 HTTPS 部署，首次 HTTPS 发布为 `cc011f4bb1479bb7ec21d1f003d5221773ba63b8`，对应 [Actions 51735543082](https://github.com/shaohua-code/xinliyoushu/actions/runs/51735543082) 全部成功。实际访问地址为 `https://175.178.62.55:8081`。本机系统信任链校验结果为 0，无凭证健康检查返回 403；使用正确源站凭证的独立公网 HTTPS 请求返回 200 和 `ok: true`，未关闭证书校验。

**当前实际部署版本为 `3ea21a49f49b7163897f3014acb43e4d4c805184`**。完成小程序接入后，代码已推送 main；[小程序集成测试 51746284283](https://github.com/shaohua-code/xinliyoushu/actions/runs/51746284283) 和 [后端测试与部署 51746284209](https://github.com/shaohua-code/xinliyoushu/actions/runs/51746284209) 均成功。服务器最终核对计划与 AI 对话均为 0，测试草稿已清理。当前尚未上传小程序体验版。

## 2. 实际架构和边界

```text
推送 main 中的后端或部署文件
  ↓
GitHub Actions 安装依赖、运行测试、检查 Shell 语法
  ↓
打包该提交的后端、共用 planner.js 和 deploy 目录
  ↓
使用固定 SSH 主机指纹与受限部署密钥上传
  ↓
服务器校验包路径，执行 deploy.sh
  ↓
构建镜像 → 备份数据库 → 迁移 → 启动 → 内部验证
  ↓
外部验证 HTTPS 证书可信，8081 无凭证返回 403

小程序的后续接入
  ↓ wx.cloud.callContainer
CloudBase AnyService
  ↓ 公网源站模式，连接广州服务器
https://175.178.62.55:8081
  ↓ 验证 X-AnyService-Authorization
项目 Nginx TLS:443
  ↓ Authorization 中继续保留用户 Bearer Token
Node.js:3000
  ↓
独立 PostgreSQL:5432
```

3000 和项目数据库的 5432 均未发布到主机。本机服务器已有的其他 PostgreSQL 端口不属于这个项目，本次没有调整其网络配置。

8081 已升级为 HTTPS，使用独立签发的 Let's Encrypt 公网 IP 证书。项目没有复用其他应用的自签名证书。证书使用约 160 小时的短有效期，已配置每日 4 次自动续期检查和 Nginx 重载，详见第 19 节。此前的 HTTP 8081 已不再作为业务入口。

## 3. 为什么 AnyService 需要单独确认

官方公告指出，自 2026 年 12 月 30 日起，未开通或使用过 AnyService 的环境将无法启用该服务，已有环境可继续使用。执行时应先确认自己的环境仍有接入权限。[官方公告](https://docs.cloudbase.net/changelog/announcement/anyservice-disable-new)

直接选择 Lighthouse 云资源的方式只支持同账号的上海资源。**当前服务器实际位于广州**，所以不能照搬“上海轻量主机直连”的操作，应在可用环境中选择“公网访问源站”。[资源范围说明](https://docs.cloudbase.net/anyservice/faq)、[公网源站指引](https://docs.cloudbase.net/anyservice/quickstart)

小程序请求层现已适配 `wx.cloud.callContainer`，配置为此环境与实际服务标识 `xinliprod`。实际登录、生产快照读取及 AI 草稿生成已通过；仍需上传体验版并完成真机和双账号验证，才构成完整的小程序上线。

## 4. 仓库中各个部署文件的作用

| 文件 | 用途 |
| --- | --- |
| `.github/workflows/deploy-production.yml` | main 自动发布与手动触发入口 |
| `deploy/Dockerfile` | 安装生产依赖并打包后端 |
| `deploy/compose.prod.yaml` | 独立应用、数据库和代理容器 |
| `deploy/nginx.conf` | 源站凭证校验、Bearer 透传和关闭进度缓冲 |
| `deploy/prod.env.example` | 生产配置字段模板，不含真实密钥 |
| `deploy/bootstrap.sh` | 准备主机目录，在新 Ubuntu 24.04 上安装 Docker |
| `deploy/runtime.sh` | 组合配置、备份与验证的共用函数 |
| `deploy/deploy.sh` | 构建、备份、迁移、切换版本和检查结果 |
| `deploy/ci-gateway.sh` | CI 密钥的 SSH 固定命令入口，限制上传格式和发布命令 |
| `deploy/backup.sh` | 备份当前生产数据库 |
| `deploy/rollback.sh` | 回滚至上一份验证成功的应用镜像 |
| `deploy/xinli-backup.service`、`deploy/xinli-backup.timer` | 每日定时备份 |
| `deploy/reload-tls.sh` | 在部署锁保护下校验证书配置、重载项目 Nginx 并验证服务 |
| `deploy/xinli-tls-renew.service`、`deploy/xinli-tls-renew.timer` | 独立检查证书续期，每次成功检查后重载并验证 |
| `deploy/smoke-ai.cjs` | 独立测试账号验证 AI 后台任务，完成后移除测试对话 |
| `.gitattributes` | 确保 Shell 等文件以 Linux 换行保存 |

后端 AI 模块引用 `miniprogram/lib/planner.js`。它必须随部署包一起上传，否则会出现 `MODULE_NOT_FOUND`。不需要上传完整小程序、`node_modules` 或 `.local`。

## 5. 首次连接服务器

本次使用 root 用户，通过本地配置文件读取密码并建立 SSH 连接，同时核对电脑已有 `known_hosts` 中的服务器主机密钥。没有关闭主机身份校验。

本地连接配置位于 `D:\project\xinli-wechat\.local\tencent-deploy.env`，由用户填写。它至少包含 `SSH_PASSWORD` 和 `WECHAT_APP_SECRET` 两项。`.local` 已被 Git 忽略。密码未写入本文和仓库。

管理员日常也可以在自己的终端使用下面的命令登录，并按 SSH 提示输入密码。

```powershell
ssh.exe root@175.178.62.55
```

首次部署前实际检查了以下内容。

- 系统版本、CPU 架构、内存与磁盘余量。
- 现有 Docker 容器和已监听端口。
- 是否已有 `/opt/xinli` 与生产配置文件。
- Docker Compose 是否可用。
- 现有业务使用的 80、443、8080、8000、5050 和 PostgreSQL 端口。

因此本项目选择了独立的 8081，未替换主机上的现有 Nginx 服务。主机自带 Node.js 18 没有改动，本项目使用容器内的 Node.js 22。

后续签发 IP 证书时，仅在主机 Nginx 的 IP 地址 HTTP 虚拟主机中增加 ACME 验证路径，并将原重定向放入 `location /`。原有业务 URL 继续保持原重定向，其他项目的 HTTPS 配置未替换。修改前已备份，具体路径和配置见第 19 节。

## 6. 准备主机和上传代码

本项目代码仓库为 [shaohua-code/xinliyoushu](https://github.com/shaohua-code/xinliyoushu)。

首次手动准备新主机时，先在本机项目根目录打包已经提交的版本。

```powershell
Set-Location D:\project\xinli-wechat
git archive --format=tar.gz --output="$env:TEMP\xinli-release.tar.gz" HEAD package.json package-lock.json server miniprogram/lib/planner.js deploy
scp.exe "$env:TEMP\xinli-release.tar.gz" root@175.178.62.55:/tmp/xinli-release.tar.gz
git rev-parse HEAD
```

记录完整的 40 位提交 ID。下面服务器 Bash 命令中的版本占位值需要替换为它。

```bash
version=替换为完整40位提交ID
install -d -m 0755 "/opt/xinli/releases/$version"
tar -xzf /tmp/xinli-release.tar.gz -C "/opt/xinli/releases/$version"
bash "/opt/xinli/releases/$version/deploy/bootstrap.sh"
```

`bootstrap.sh` 在这台服务器上检测到已有 Docker，所以保留原安装，仅准备项目目录和权限。对全新 Ubuntu 24.04 会使用 Docker 官方软件源安装 Engine 与 Compose 插件。[安装来源](https://docs.docker.com/engine/install/ubuntu/)

## 7. 配置生产环境变量

生产配置文件实际保存在服务器 `/etc/xinli/prod.env`，权限为 `600 root`。发布代码不会覆盖它。

| 字段 | 用途和处理方式 |
| --- | --- |
| `POSTGRES_PASSWORD` | 自动随机生成的 PostgreSQL 管理密码 |
| `XINLI_DB_PASSWORD` | 自动随机生成的应用数据库账号密码 |
| `SESSION_SECRET` | 自动随机生成并长期保留的登录凭证签名密钥 |
| `ORIGIN_PASSWORD` | 自动随机生成的 AnyService 源站访问密码 |
| `ORIGIN_HOST` | 当前为 `175.178.62.55`，用于 TLS 证书的身份校验 |
| `WECHAT_APPID` | 项目 AppID `wxa5d03bb4281cd52b` |
| `WECHAT_APP_SECRET` | 用户通过本地文件提供后，经 SSH 加密传入服务器 |
| `AI_BASE_URL`、`AI_MODEL`、`AI_API_KEY` | 沿用本项目已配置的模型服务 |
| `AI_FALLBACK_MODEL`、`AI_REASONING_EFFORT` | 沿用已配置的备用模型和推理参数 |
| `AI_DEEPSEEK_API_KEY` | 沿用已配置的备用提供方凭证 |
| `AI_PROXY_URL` | 未复制电脑上的本地代理地址，生产服务器直接访问模型服务 |

当前主接口实际测试成功，没有触发备用提供方。AI 原始凭证不保存在 GitHub Actions 中。

手动维护时使用服务器编辑器，避免把完整密钥输出到终端记录。

```bash
sudo nano /etc/xinli/prod.env
sudo chmod 600 /etc/xinli/prod.env
```

首次自动生成的四个随机值使用 64 位十六进制字符串。部署脚本会检查格式，不会把配置文件当 Shell 程序执行。

修改已有数据库的环境变量不会自动改变数据库卷内的账号密码。更新版本不要随意重置数据库密码或 `SESSION_SECRET`。

## 8. 首次部署在服务器执行了什么

当前仓库默认使用 HTTPS。在新主机上执行本节前，须先按第 19 节准备可信证书、独立 Certbot 和 `ORIGIN_HOST`。脚本会在重建服务前检查证书存在且至少还有一小时有效期。

```bash
bash "/opt/xinli/releases/$version/deploy/deploy.sh" "$version"
```

脚本按以下顺序完成。

1. 校验提交 ID、发布目录和生产变量，并取得部署锁。
2. 生成不含密钥的候选版本配置。
3. 生成 Nginx 源站凭证文件 `/etc/xinli/anyservice-credentials.conf`。
4. 构建后端镜像，在构建时执行 `npm ci --omit=dev`。
5. 启动独立 PostgreSQL，等待健康检查通过。
6. 创建普通应用数据库账号 `xinli`，业务数据库归该账号所有。
7. 执行迁移前备份。
8. 运行 `node server/db/migrate.js`，应用 001、002 两个迁移。
9. 启动后端并等待健康，重建项目 Nginx。
10. 检查迁移记录、HTTP 健康、本地登录禁用、无登录请求返回 401。
11. 检查 Nginx 配置，以及带凭证返回 200、无凭证返回 403。
12. 验证通过后记录当前与上一版本，更新 `current` 链接。
13. 安装并启用每日备份与 TLS 续期定时器，记录发布历史。同一版本重新验证时也会补装这些维护任务。

首次代理启动时发现长 Basic 凭证超过默认 Nginx map 哈希桶容量，已在配置中加入 `map_hash_bucket_size 256` 并验证解决。该修复已经提交到仓库。

三个容器分别限制内存为 384 MB、512 MB 和 64 MB。验证时实际用量约为数据库 62 MB、应用 26 MB、代理 5 MB，实际负载增加后仍需观察容量。

## 9. 防火墙与对外接入

本次已在系统 UFW 中增加本项目的规则。

```bash
ufw allow 8081/tcp comment "Xinli AnyService origin"
```

腾讯云轻量服务器控制台有独立的云防火墙规则，系统 UFW 放行不能替代云侧规则。用户已确认开放端口，随后本机和 GitHub Actions 的公网探测均通过。新建主机或排查时按以下步骤配置。[轻量服务器防火墙说明](https://cloud.tencent.com/document/product/1207/44577)

1. 进入轻量应用服务器控制台，选择 `175.178.62.55`。
2. 打开“防火墙”，新增允许 TCP 8081 的规则。
3. 验证阶段可先允许必要的测试来源；如使用 `0.0.0.0/0`，入口仍会检查源站凭证。
4. 获得 AnyService 回源出口范围后，按实际支持情况收窄来源。
5. 保持本项目数据库和应用端口不对外开放。

本次云侧规则由用户操作，未通过本项目的 API 或浏览器自动修改。开放前外部 HTTP 探测超时；用户确认开放后，两处外部探测均得到 403，确认 8081 已可达且无凭证访问被拒绝。此次没有核验控制台中规则的具体来源范围，不能据此认定已仅允许 AnyService 回源。

在外部电脑执行以下命令，无凭证时应得到 403。

```powershell
curl.exe --noproxy "*" --max-time 15 -i https://175.178.62.55:8081/healthz
```

直接在浏览器打开这个 HTTPS 地址看到 403 属于预期结果。带正确源站凭证的服务器内部与公网 HTTPS 检查均返回 200。证书必须正常验证，不使用 `-k`、`--insecure` 或忽略证书错误。

不要把带完整 Basic 凭证的请求命令粘贴到聊天或公开问题记录。

## 10. GitHub 自动部署如何配置

已在仓库设置中创建 `production` Environment，限制仅 main 分支发布。配置了三个加密 Environment Secrets。

| Secret | 内容 |
| --- | --- |
| `DEPLOY_HOST` | 目标服务器 IP |
| `DEPLOY_SSH_KEY` | 本项目专用 CI SSH 私钥 |
| `DEPLOY_KNOWN_HOSTS` | 事先核验的服务器 SSH 公钥记录 |

专用私钥保存在本机用户目录 `C:\Users\刘少华\.ssh\xinli_prod_ci`，未提交 Git。服务器上的公钥记录带有 `restrict` 和固定命令限制，只允许 `deploy <提交ID>`，不允许用这把 CI 密钥直接打开普通 SSH Shell 或转发端口。

固定命令安装在 `/usr/local/sbin/xinli-ci-gateway`。它检查上传包大小、路径、文件类型与提交目录，拒绝越界路径和符号链接；同一版本重传时会核对已有文件内容。

重新配置同样的发布环境时按以下顺序操作。

1. 在本机生成本项目专用 Ed25519 SSH 密钥，私钥存到用户 `.ssh` 目录。
2. 管理员将 `deploy/ci-gateway.sh` 安装到服务器的固定路径。
3. 将对应公钥追加到 root 的 `authorized_keys`，保留原有登录方式，并加上固定命令和 `restrict`。
4. 在 GitHub 仓库的 Settings → Environments 创建 `production`。
5. Deployment branches 仅允许 main。
6. 添加上表三个 Environment Secrets，主机指纹从已核验的服务器记录获取。
7. 推送工作流和部署文件到 main。
8. 打开 Actions，查看测试、部署、外部探测三个阶段的结果。

本次通过当前用户已有的 GitHub 管理凭证调用 API 完成配置，三个 Secret 在本地加密后上传。没有把 GitHub 登录凭证写进工作流。

CI 通过 root 执行本项目的发布脚本。固定命令限制了入口和上传包，但仓库 main 的代码本身会在生产主机上执行，因此拥有 main 写入权相当于能够发布生产代码。应限制仓库写入权限，并保护 GitHub 账号及这些部署 Secrets。

工作流对后端、共用 planner、依赖清单、部署文件和工作流本身的 main 推送自动触发，也支持 Actions 页面手动 `Run workflow`。单独更新本文档不会触发后端重新发布。

## 11. 今后如何发布

在本地修改后正常提交并推送即可。

```powershell
npm test
git add 要提交的文件
git commit -m "描述这次修改"
git push origin main
```

工作流会重新在 Linux、Node.js 22 环境安装依赖并测试，通过后上传该提交的精确版本。不会上传本机的 `node_modules`、`.local`、服务器密码或微信密钥。

去 [Actions 页面](https://github.com/shaohua-code/xinliyoushu/actions) 查看结果。公网探测失败时，即使应用已经在服务器发布，整次工作流也会显示失败，此时查看具体失败步骤和实际生效版本。

单实例发布会有短暂中断，不是零停机部署。异常切换会尝试重启上一验证成功的应用版本，数据库不会自动恢复旧备份。

## 12. 查看状态、日志与修改配置

下面命令在服务器管理员 Bash 终端执行。

```bash
source /opt/xinli/current/deploy/runtime.sh
compose "$STATE/current.env" ps
compose "$STATE/current.env" logs --tail 100 app nginx
cat /opt/xinli/state/current.env
tail -10 /opt/xinli/state/history.log
systemctl list-timers xinli-backup.timer --no-pager
df -h /
```

修改生产环境变量后重建应用容器，再重建 Nginx 以重新解析容器地址。

```bash
sudo nano /etc/xinli/prod.env
source /opt/xinli/current/deploy/runtime.sh
compose "$STATE/current.env" config --quiet
compose "$STATE/current.env" up -d --no-deps --force-recreate --wait app
compose "$STATE/current.env" up -d --no-deps --force-recreate nginx
verify_release "$STATE/current.env"
```

不要公开完整的 `docker compose config` 或 `docker inspect` 输出，其中可能包含凭证。这里使用的 `config --quiet` 只校验配置。

## 13. 备份和恢复

备份目录为 `/var/backups/xinli`，目录权限 700，备份文件权限 600。首次部署、后续发布和每天定时任务都会生成 PostgreSQL 自定义格式归档。

立即手动备份。

```bash
bash /opt/xinli/current/deploy/backup.sh
ls -lh /var/backups/xinli
systemctl start xinli-backup.service
systemctl show xinli-backup.service -p Result
```

查看定时任务与日志。

```bash
systemctl list-timers xinli-backup.timer --no-pager
journalctl -u xinli-backup.service --since today --no-pager
```

定时器使用 03:15 UTC，对应北京时间 11:15，附加最多 5 分钟随机延迟，错过任务后会补执行。

本次已经将备份恢复到独立的 `xinli_restore_verify_20261225` 临时数据库，确认两条迁移记录和零条计划，未覆盖生产库。未来演练使用新的临时库名。

```bash
source /opt/xinli/current/deploy/runtime.sh
archive=/var/backups/xinli/替换为实际备份文件.dump
compose "$STATE/current.env" exec -T postgres createdb -U postgres -O xinli xinli_restore_check
compose "$STATE/current.env" exec -T postgres pg_restore -U postgres --no-owner --role=xinli --exit-on-error -d xinli_restore_check < "$archive"
compose "$STATE/current.env" exec -T postgres psql -U postgres -d xinli_restore_check -c 'SELECT version, filename FROM xl_schema_migrations ORDER BY version; SELECT count(*) FROM xl_plans;'
```

恢复使用 `pg_restore`，格式说明见 [PostgreSQL 文档](https://www.postgresql.org/docs/16/app-pgdump.html)。

当前自动备份只在服务器本机，尚未配置 COS 或其他异机自动副本，也没有自动删除旧备份。上线后应补充异机备份并安排保留周期，避免单机故障和磁盘持续增长。

## 14. 应用回滚

```bash
bash /opt/xinli/current/deploy/rollback.sh
```

脚本会先备份当前数据库，再启动上一份验证成功的应用与代理配置，检查后更新当前版本记录。

脚本拒绝回滚到 HTTPS 升级前的 HTTP 发布，避免切回未加密源站。首次 HTTPS 发布时上一版为 HTTP，因此那时回滚会明确拒绝；当前已成功产生新的 HTTPS 发布，紧邻上一版也是 HTTPS。日后如遇 HTTP 旧版本，仍应保留 HTTPS 配置发布修复版本。

回滚只切换应用版本，不撤销数据库迁移或业务数据。如果将来有与旧代码不兼容的数据库结构变更，需单独设计迁移恢复方案。

不要执行 `docker compose down -v` 或随意清理 `xinli_prod_postgres_data`，否则会删除项目数据库数据。

## 15. AnyService 后续连接步骤

用户已在 CloudBase 环境 `screeching-ant-d3gj009s249ee24cc` 创建服务，截图中的实际标识是 **`xinliprod`**，没有下划线。下面记录准确填写方式，不能继续沿用之前建议的 `xinli_prod`。

1. 在云开发控制台选择 `screeching-ant-d3gj009s249ee24cc`，确认已关联此小程序，打开 AnyService 的“新建服务接入”。
2. 当前服务名称为“心里有数生产”，实际服务标识为 `xinliprod`。
3. 因服务器位于广州，选择“公网访问源站”。
4. 源站协议选 **HTTPS**，源站连接信息填 **`175.178.62.55:8081`**，不带协议前缀或路径。
5. 配置源站访问凭证。本机 `.local/anyservice-connection.txt` 已通过核验的 SSH 通道生成，包含准确填写清单以及对应用户名和密码，未提交 Git。**当前控制台会自动添加 `Basic ` 前缀，所以输入框只填 `Base64(xinli_origin:密码)` 的长字符串，不能加 `Basic` 和空格。**本次已实际诊断出复制完整 Basic 行会造成双前缀，源站返回 403；之前的说明已纠正。将输入框全部清空后，复制本机清单中标明的长字符串再保存。真实凭证只放在 CloudBase 服务端配置中，不放入小程序。若其他版本界面分别提供用户名和密码框，则按对应字段填写。
6. 确认云防火墙和源站访问正常。
7. 在小程序初始化对应 CloudBase 环境，通过 SDK 调用 `/healthz`。
8. 接入用户登录、普通业务请求与 AI 状态轮询。
9. 发布体验版，用真实微信验证，再提交审核上线。

健康检查示例；业务请求现已在 `miniprogram/lib/backend.js` 中统一封装。

```javascript
wx.cloud.init({ env: 'screeching-ant-d3gj009s249ee24cc' })

const result = await wx.cloud.callContainer({
  config: { env: 'screeching-ant-d3gj009s249ee24cc' },
  path: '/healthz',
  method: 'GET',
  header: {
    'X-WX-SERVICE': 'tcbanyservice',
    'X-AnyService-Name': 'xinliprod',
    'Content-Type': 'application/json',
  },
})
console.log(result.statusCode, result.data)
```

AnyService 源站凭证使用 `X-AnyService-Authorization`，业务登录使用 `Authorization: Bearer ...`，两者必须分别保留。[官方调用和 Header 说明](https://docs.cloudbase.net/anyservice/usage)

## 16. 已完成的小程序接入改动

| 位置 | 实际改造 |
| --- | --- |
| `miniprogram/app.js` | 启动时初始化 CloudBase，失败时由页面显示错误和重试入口 |
| `miniprogram/lib/backend.js` | 统一 SDK Promise 转发，指定环境和服务，保留用户 Bearer，不包含源站密码 |
| `miniprogram/lib/data.js` 的 `request()` | 处理 HTTP 错误、JSON 和错误页面，网络失败保留可重试标记 |
| `watchProgress()` | AnyService 模式使用约 1.2 秒间隔的 `aiStatus` 轮询，原 HTTP 模式仍支持分段进度 |
| `api-config.js` | `transport: 'anyservice'`、实际环境、`service: 'xinliprod'`、`local: false` |
| Token 和快照缓存 | 按接入方式、环境、服务隔离；草稿再按用户隔离，快照绑定当前登录凭证 |
| 微信登录 | 使用真实 `wx.login` code 和后端 Token；并发登录合并，401 后重新登录并且只重试一次 |
| 离线恢复 | 仅网络错误且当前会话与快照一致时恢复；401、403 不回填旧账号资料 |
| `tests/cloud.test.cjs` | 覆盖 SDK Header、会话过期、缓存隔离、错误处理、缺少 code 与 HTTP 兼容 |
| `.github/workflows/test-miniprogram.yml` | 小程序与测试修改自动执行测试，无需因此重新发布后端 |

不能仅把 `baseUrl` 改成环境 ID 或服务标识就认为完成接入。当前后端没有改成直接信任微信身份 Header，也没有开放本地模拟登录。

以后切换开发模式，在项目根目录执行以下命令并重新编译。切换不会迁移本地测试数据到生产。

```powershell
# 切换到此生产 AnyService
node configure.cjs --cloud screeching-ant-d3gj009s249ee24cc xinliprod
# 切回本机模拟器；然后按原方式启动本地后端
node configure.cjs --local
```

旧 HTTP 模式的已登录用户草稿会按原账号读取并保存到新的隔离缓存；生产云环境不会读取这些本机草稿。旧登录凭证和快照不自动跨模式迁移。

## 17. 已验证范围与仍待完成项

已经实际完成服务器部署、空库初始化、GitHub SSH 自动发布、内部健康与鉴权检查、公网可达性与无凭证拒绝检查、生产模型接口调用、每日备份和恢复演练。小程序接入后，本机全部 89 项测试通过，并在微信开发者工具中使用真实 `wx.login` 完成生产登录，首页读取成功（无错误、0 个计划、0 条待办）。邀请码、跨账号协作和真机界面仍需在体验版验证。

公网 IP 的可信 HTTPS 回源和自动续期已完成。实际 SDK 首次调用返回 503，服务器日志确认 `no shared cipher`；改签 RSA 3072 证书后，已能到达源站，随后发现控制台重复添加 Basic 前缀导致 403。用户替换为不带前缀的长字符串并保存后，配置生效，SDK 健康检查返回 200。更新配置后曾短暂观察到 200 与 403 交替，后续复测健康、鉴权与完整 AI 任务均已通过。

完整 AI 验证使用当前登录账号的专用临时描述：“自动化接入验证：今天在家整理书桌……”。从实际 AI 页提交，经 SDK 发起任务与状态轮询，最终显示“确认草稿”，得到 5 条待办，没有点击发布或创建正式计划。通过 `aiDrop` 清理了临时对话，并移除了对应设备草稿，回到首页后再次读取生产快照成功。数据库最终核对计划为 0、AI 对话为 0。该验证会调用真实模型接口，但没有迁移本机测试数据。

仍待完成体验版上传、真机微信验证、双账号邀请与协作，以及异机备份。本文不会将这些项目标成已上线。

## 18. 排障顺序

| 现象 | 检查位置 |
| --- | --- |
| Actions 测试失败 | 查看 Install and test，不会继续部署 |
| SSH 连接失败 | production Secrets、22 防火墙、固定主机指纹和 CI 公钥 |
| 不允许的 SSH 命令 | CI 密钥只接受 deploy 加 40 位提交 ID |
| 构建失败 | 镜像源、npm 网络、磁盘空间 |
| 数据库鉴权失败 | 环境密码与已有卷是否一致 |
| 代理不断重启 | 项目 Nginx 日志、map 哈希桶与源站凭证配置 |
| 内部正常、外部超时 | 腾讯云 8081 防火墙、系统网络和回源方式 |
| 无凭证返回 403 | 源站保护的预期行为 |
| 带凭证仍返回 403 | AnyService 源站凭证是否一致 |
| HTTPS 证书错误 | 核对使用 HTTPS 8081、IP SAN、证书到期时间和证书链；不忽略校验 |
| TLS 续期失败 | 查看 xinli-tls-renew.service 日志、主机 80 端口和 ACME 验证路径 |
| 业务返回 401 | 用户 Bearer Token 是否保留和有效 |
| 微信登录失败 | AppID、AppSecret、真实 code 和服务器到微信的网络 |
| AI 调用失败 | 模型接口、额度、模型 ID 和生产服务器出网 |
| 健康正常但数据异常 | 健康接口只测 HTTP，还要检查数据库和身份 |
| 空间持续减少 | 发布镜像与备份保留情况，只清理本项目确认无用的资源 |

## 19. 无域名的公网 IP HTTPS：实际配置与续期

本次采用 Let's Encrypt 的公网 IP 证书。官方已支持 IP 证书，并要求短有效期；使用 webroot 验证时 Certbot 至少需要 5.4。证书签发与安装说明见 [Let's Encrypt 官方说明](https://letsencrypt.org/2026/03/11/shorter-certs-certbot)。本次独立安装 Certbot 5.12.1，没有替换主机原有的 Certbot 2.9.0，也没有修改其他网站在 `/etc/letsencrypt` 中的证书。

### 19.1 安装独立证书工具与目录

以下命令在服务器管理员 Bash 中执行。服务器已经具备 Python 3.12 和 venv；新主机若缺少 venv，先安装对应的 `python3-venv` 软件包。

```bash
python3 -m venv /opt/xinli/certbot-venv
/opt/xinli/certbot-venv/bin/pip install --disable-pip-version-check certbot==5.12.1
/opt/xinli/certbot-venv/bin/certbot --version
install -d -m 0755 /var/lib/xinli-acme/.well-known/acme-challenge
install -d -m 0700 /etc/xinli/letsencrypt /var/log/xinli-acme
```

### 19.2 为现有 HTTP 服务添加证书验证路径

本机 IP 的 HTTP 虚拟主机位于 `/etc/nginx/conf.d/iam-ip.conf`。本次原文件已备份到 `/opt/xinli/state/iam-ip.before-acme.conf`。以下是修改后的 **80 端口 server 块**；同文件的 443 块、其他虚拟主机及现有应用配置保留。

```nginx
server {
    listen 80 default_server;
    server_name 175.178.62.55;
    if ($host != 175.178.62.55) { return 444; }

    # Xinli ACME HTTP-01 validation
    location ^~ /.well-known/acme-challenge/ {
        root /var/lib/xinli-acme;
        default_type text/plain;
        try_files $uri =404;
    }
    location / {
        return 301 https://175.178.62.55$request_uri;
    }
}
```

必须把原来的 server 级 `return 301` 放到 `location /`，否则验证路径也会被提前重定向。修改后先检查，再平滑重载。配置检查失败时恢复备份，不能带错误重载。

```bash
nginx -t
systemctl reload nginx
printf 'xinli-acme-route-ok' > /var/lib/xinli-acme/.well-known/acme-challenge/xinli-route-check
chmod 0644 /var/lib/xinli-acme/.well-known/acme-challenge/xinli-route-check
curl --noproxy '*' --fail http://175.178.62.55/.well-known/acme-challenge/xinli-route-check
```

实测该路径返回测试文本，原业务路径仍返回原有的 301 重定向。HTTP 80 必须持续可供 CA 验证，后续自动续期也依赖此路径。该目录只承载验证文本，不放凭证或业务文件。

### 19.3 先测试签发，再申请可信证书

本次先在独立 staging 目录验证签发流程，避免测试证书混入生产目录。

```bash
/opt/xinli/certbot-venv/bin/certbot certonly --staging \
  --non-interactive --agree-tos --register-unsafely-without-email \
  --preferred-profile shortlived \
  --webroot --webroot-path /var/lib/xinli-acme \
  --ip-address 175.178.62.55 \
  --config-dir /etc/xinli/letsencrypt-staging \
  --work-dir /var/lib/xinli-acme-staging \
  --logs-dir /var/log/xinli-acme-staging
```

测试通过后，实际使用以下命令签发生产证书。

```bash
/opt/xinli/certbot-venv/bin/certbot certonly \
  --non-interactive --agree-tos --register-unsafely-without-email \
  --required-profile shortlived \
  --webroot --webroot-path /var/lib/xinli-acme \
  --ip-address 175.178.62.55 --cert-name xinli-origin \
  --key-type rsa --rsa-key-size 3072 \
  --config-dir /etc/xinli/letsencrypt \
  --work-dir /var/lib/xinli-acme-work \
  --logs-dir /var/log/xinli-acme
```

本次使用无联系邮箱的 ACME 账号，没有配置邮件提醒。证书私钥只生成并保存在服务器上，没有上传 Git 或 GitHub Secrets。

生产文件路径如下。

- 证书链：`/etc/xinli/letsencrypt/live/xinli-origin/fullchain.pem`。
- 私钥：`/etc/xinli/letsencrypt/live/xinli-origin/privkey.pem`。
- 续期配置：`/etc/xinli/letsencrypt/renewal/xinli-origin.conf`。

首次默认签发的是 ECDSA 证书（`Let's Encrypt YE2`），普通 curl 校验通过，但 AnyService 回源实际报 `no shared cipher`。因此已为同一 IP、同一证书名称重新签发 **RSA 3072** 证书，签发者为 `Let's Encrypt YR1`，IP SAN 为 `175.178.62.55`，当前签发有效时间为 2026 年 12 月 25 日 05:53:18 UTC 至 12 月 31 日 21:53:17 UTC。续期配置已保存 `key_type = rsa`、`rsa_key_size = 3072`。这是签发记录，后续实际期限以服务器当前证书为准。

从默认 ECDSA 切换到兼容 RSA 时，实际执行了下面的重签与平滑重载。`--force-renewal` 只用于本次确有必要的更换密钥类型，日常由定时器自动续期，不要反复强制签发。

```bash
/opt/xinli/certbot-venv/bin/certbot certonly \
  --non-interactive --agree-tos --register-unsafely-without-email \
  --required-profile shortlived \
  --webroot --webroot-path /var/lib/xinli-acme \
  --ip-address 175.178.62.55 --cert-name xinli-origin \
  --key-type rsa --rsa-key-size 3072 --force-renewal \
  --config-dir /etc/xinli/letsencrypt \
  --work-dir /var/lib/xinli-acme-work \
  --logs-dir /var/log/xinli-acme
/usr/local/sbin/xinli-reload-tls
```

### 19.4 通过正常发布将 8081 切换到 HTTPS

在 `/etc/xinli/prod.env` 增加 `ORIGIN_HOST=175.178.62.55`，保留原有所有密钥。更新后的 Compose 将 `8081:443` 映射到项目 Nginx，并只读挂载独立证书目录。Nginx 使用 TLS 1.2 和 1.3，继续校验源站凭证。

本次先通过 Shell 语法、Compose 配置检查、使用真实证书的独立 Nginx 配置检查和本机 80 项测试，再提交并推送 `cc011f4bb1479bb7ec21d1f003d5221773ba63b8`，由 GitHub Actions 完成实际发布。公网步骤改为验证 HTTPS，证书链或 IP 身份校验失败时流程会失败。没有使用跳过证书校验的参数。

服务器内部检查使用 `--connect-to` 连本机端口，同时保留 `175.178.62.55` 的证书身份校验。独立公网检查也已验证正确凭证得到 200。源站凭证通过 SSH 读取并保存到本机 `.local/anyservice-connection.txt`，没有打印到聊天，也没有写入发布日志。

### 19.5 自动续期与检查

发布脚本安装 `xinli-tls-renew.service` 与 `xinli-tls-renew.timer`。定时器在每日 00、06、12、18 点 UTC 检查续期，附加不超过 10 分钟的随机延迟，错过时补执行。北京时间对应 08、14、20、02 点。

Certbot 按续期条件决定是否换证；每次检查成功后，`ExecStartPost` 都会执行 `/usr/local/sbin/xinli-reload-tls`。该脚本取得部署锁，检查项目 Nginx、平滑重载，再运行完整服务验证。因此，即使之前因部署并发导致重载失败，下一次检查也会重试重载，不需要等待再次签发证书。

```bash
systemctl is-active xinli-tls-renew.timer
systemctl list-timers xinli-tls-renew.timer --no-pager
systemctl start xinli-tls-renew.service
systemctl show xinli-tls-renew.service -p Result
journalctl -u xinli-tls-renew.service --since today --no-pager
openssl x509 -in /etc/xinli/letsencrypt/live/xinli-origin/fullchain.pem \
  -noout -issuer -dates -ext subjectAltName
```

本次手动执行服务返回 `Result=success`，定时器为 active；`renew --dry-run` 续期演练也已成功。以下命令在测试 CA 上演练续期，不替换当前可信生产证书。

```bash
/opt/xinli/certbot-venv/bin/certbot renew --dry-run \
  --config-dir /etc/xinli/letsencrypt \
  --work-dir /var/lib/xinli-acme-work \
  --logs-dir /var/log/xinli-acme
```

完整操作结果以服务器状态、Actions 运行记录和本文更新为准。真实密码、访问令牌和私钥始终不写入文档。

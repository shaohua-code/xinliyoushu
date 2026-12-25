# 心里有数生产部署、自动发布与维护记录

本文记录本项目在腾讯云服务器上的实际部署。核实日期为 2026 年 12 月 25 日。数据库使用独立空库，本机测试数据没有迁移。本文不记录密码、密钥或完整访问凭证。

## 1. 当前实际状态

| 项目 | 实际结果 |
| --- | --- |
| 服务器 | `175.178.62.55`，Ubuntu 24.04.4 LTS，x86_64 |
| 地域 | 服务器元数据实测为 `ap-guangzhou`，广州 |
| 部署方式 | Docker Compose，独立项目 `xinli-prod` |
| 接入端口 | `8081`，由项目独立的 Nginx 容器提供 |
| 原有服务 | 保留现有 80、443、8080、主机 PostgreSQL 和其他项目容器 |
| 数据库 | 独立 PostgreSQL 16 容器和持久化卷，生产空库 |
| 后端验证 | HTTP 健康、数据库迁移、禁用本地登录、业务请求鉴权均通过 |
| AI 接口 | 生产模型接口实测成功，约 4.4 秒，未切换备用接口 |
| AI 业务任务 | 使用独立临时测试账号，后台生成约 24 秒完成，返回 2 项待办，测试对话已移除 |
| GitHub 自动部署 | 已配置并实际执行成功，最新重跑的测试、部署与公网检查全部通过 |
| 定时备份 | 每日 03:15 UTC 开始，附加不超过 5 分钟随机延迟，已启用并手动验证成功 |
| 备份恢复 | 已恢复到临时库，迁移版本和数据行数核对通过 |
| 公网入口 | 用户确认已开放端口；本机与 GitHub 外部 HTTP 探测均收到预期的 403，无凭证访问被拒绝 |
| CloudBase 环境 | 用户提供 `screeching-ant-d3gj009s249ee24cc`，尚未通过控制台或 SDK 核验 |
| AnyService | 待确认该环境有接入权限、实际服务标识与 HTTPS 源站；未创建或修改接入 |
| 小程序发布 | 当前仍为原有本地配置，尚未适配和发布 AnyService 版本 |

首次成功的自动部署记录为 [GitHub Actions 51719572444](https://github.com/shaohua-code/xinliyoushu/actions/runs/51719572444)，发布提交为 `87d527271589ba4309e7d44d4d9ba2dc6322e9b8`。

之后的 [Actions 51720527184](https://github.com/shaohua-code/xinliyoushu/actions/runs/51720527184) 已完成测试与服务器部署，新增的公网检查超时，因此整次流程标记为失败。该次发布的 `b1adbdb6acab40dd64e8401d14ca104f68cb6f80` 已通过服务器内部健康检查。后续生效版本以服务器的 `current.env` 和 Actions 对应步骤共同判断，不能把公网失败理解为数据库丢失或所有容器停机。

最终核对时，实际运行版本为 `edad7b504b6d1ab9f1a5837ea79a5728fbf539c0`。用户确认开放端口后，本机从公网访问 `http://175.178.62.55:8081/healthz` 得到预期的 403。随后重新运行 [Actions 51721891777 的第 2 次执行](https://github.com/shaohua-code/xinliyoushu/actions/runs/51721891777/attempts/2)，测试、同版本部署验证与公网检查全部成功，流程于 2026 年 12 月 25 日 05:43:59 UTC（北京时间 13:43:59）记录为成功。

三个项目容器正常运行，应用和数据库健康检查通过，每日备份定时器为 active。服务器复核的数据库迁移、HTTP、本地登录禁用与鉴权检查均通过。此前核对的生产库计划和 AI 对话均为零，生产数据库使用新建空库，本地测试数据保留原处。此次重跑验证同一部署版本，没有为重试创建新的应用发布。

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
外部验证 8081 无凭证返回 403

小程序的后续接入
  ↓ wx.cloud.callContainer
CloudBase AnyService
  ↓ 公网源站模式，连接广州服务器
175.178.62.55:8081
  ↓ 验证 X-AnyService-Authorization
项目 Nginx
  ↓ Authorization 中继续保留用户 Bearer Token
Node.js:3000
  ↓
独立 PostgreSQL:5432
```

3000 和项目数据库的 5432 均未发布到主机。本机服务器已有的其他 PostgreSQL 端口不属于这个项目，本次没有调整其网络配置。

8081 当前使用 HTTP。HTTP 回源不具备 TLS 加密，源站 Basic 凭证也不能替代加密。生产业务正式对外使用前，应确定 HTTPS 回源方案或经核实的受保护网络方案。服务器现有 IP 证书为自签名证书，本次没有将它当成可信证书复用，也没有关闭证书校验。

## 3. 为什么 AnyService 需要单独确认

官方公告指出，自 2026 年 12 月 30 日起，未开通或使用过 AnyService 的环境将无法启用该服务，已有环境可继续使用。执行时应先确认自己的环境仍有接入权限。[官方公告](https://docs.cloudbase.net/changelog/announcement/anyservice-disable-new)

直接选择 Lighthouse 云资源的方式只支持同账号的上海资源。**当前服务器实际位于广州**，所以不能照搬“上海轻量主机直连”的操作，应在可用环境中选择“公网访问源站”。[资源范围说明](https://docs.cloudbase.net/anyservice/faq)、[公网源站指引](https://docs.cloudbase.net/anyservice/quickstart)

小程序仍使用普通 `wx.request` 和本地地址。服务器部署成功后，还要适配请求层、初始化 CloudBase 并上传小程序体验版，才构成完整的小程序上线。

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
13. 安装并启用每日备份定时器，记录发布历史。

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
curl.exe --noproxy "*" --max-time 15 -i http://175.178.62.55:8081/healthz
```

直接在浏览器打开这个地址看到 403 属于预期结果。带正确源站凭证的服务器内部检查返回 200；不通过当前 HTTP 公网入口发送真实凭证。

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

回滚只切换应用版本，不撤销数据库迁移或业务数据。如果将来有与旧代码不兼容的数据库结构变更，需单独设计迁移恢复方案。

不要执行 `docker compose down -v` 或随意清理 `xinli_prod_postgres_data`，否则会删除项目数据库数据。

## 15. AnyService 后续连接步骤

用户已提供 CloudBase 环境 ID：`screeching-ant-d3gj009s249ee24cc`。它是环境标识，不是访问密钥。以下控制台创建与 SDK 验证尚未执行；仍需确认此环境属于当前小程序、可以使用 AnyService，并确定 HTTPS 源站地址。

1. 在云开发控制台选择 `screeching-ant-d3gj009s249ee24cc`，确认已关联此小程序，并能打开 AnyService 的“新建服务接入”。
2. 新建 AnyService，服务标识建议 `xinli_prod`。
3. 因服务器位于广州，选择“公网访问源站”。
4. 现有 HTTP 接入信息为 `175.178.62.55:8081`。正式业务使用前完成 HTTPS 回源方案。
5. 源站凭证用户名填 `xinli_origin`，密码从服务器 `ORIGIN_PASSWORD` 字段获取。
6. 确认云防火墙和源站访问正常。
7. 在小程序初始化对应 CloudBase 环境，通过 SDK 调用 `/healthz`。
8. 接入用户登录、普通业务请求与 AI 状态轮询。
9. 发布体验版，用真实微信验证，再提交审核上线。

示例仅说明目标调用方式，尚未写入小程序。

```javascript
wx.cloud.init({ env: 'screeching-ant-d3gj009s249ee24cc' })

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

AnyService 源站凭证使用 `X-AnyService-Authorization`，业务登录使用 `Authorization: Bearer ...`，两者必须分别保留。[官方调用和 Header 说明](https://docs.cloudbase.net/anyservice/usage)

## 16. 小程序还需要哪些改动

| 位置 | 待完成的改造 |
| --- | --- |
| `miniprogram/app.js` | 初始化真实 CloudBase 环境 |
| `miniprogram/lib/data.js` 的 `request()` | SDK 转发、Header 与 HTTP 错误处理 |
| `watchProgress()` | 实测 SDK 分段兼容性，必要时使用已有状态轮询 |
| `api-config.js` | 关闭本地模式，配置生产环境与服务标识 |
| Token 和快照缓存 | 按环境、服务与账号隔离 |
| 微信登录 | 继续保留真实 `wx.login` code 和后端签发 Token |

不能仅把 `baseUrl` 改成环境 ID 或服务标识就认为完成接入。当前后端没有改成直接信任微信身份 Header，也没有开放本地模拟登录。

## 17. 已验证范围与仍待完成项

已经实际完成服务器部署、空库初始化、80 项测试、GitHub SSH 自动发布、内部健康与鉴权检查、公网可达性与无凭证拒绝检查、生产模型接口调用、每日备份和恢复演练。最新 Actions 第 2 次执行全部通过。真实微信用户尚未登录此生产后端，邀请码、跨账号协作和小程序界面仍需在接入后验证。

当前仍需完成 AnyService 配置、小程序请求层适配与真实微信验证。HTTP 回源加密和异机备份也需要补齐。本文不会将这些项目标成已上线。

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
| 业务返回 401 | 用户 Bearer Token 是否保留和有效 |
| 微信登录失败 | AppID、AppSecret、真实 code 和服务器到微信的网络 |
| AI 调用失败 | 模型接口、额度、模型 ID 和生产服务器出网 |
| 健康正常但数据异常 | 健康接口只测 HTTP，还要检查数据库和身份 |
| 空间持续减少 | 发布镜像与备份保留情况，只清理本项目确认无用的资源 |

完整操作结果以服务器状态、Actions 运行记录和本文更新为准。真实密码、访问令牌和私钥始终不写入文档。

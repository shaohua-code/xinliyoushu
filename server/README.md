# 后端与数据库

后端使用 Node.js、Express 和 PostgreSQL。

## 目录

| 路径 | 职责 |
| --- | --- |
| `app.js` | 创建 Express 应用并注册接口 |
| `index.js` | 建立数据库连接、启动后端 |
| `local.js` | 启动本地 PostgreSQL、执行迁移、运行后端 |
| `auth/` | 微信登录、登录凭证签发和校验 |
| `routes/` | 接收登录和业务请求 |
| `services/plan-service.js` | 校验权限，处理计划、待办、邀请和资料 |
| `db/store.js` | PostgreSQL 查询和事务写入 |
| `db/conversations.js` | 保存对话、领取后台任务、续租和恢复中断的生成 |
| `ai/conversation.js`、`ai/planning.js` | 追问表单、天气查询、流式预览和草稿校验 |
| `db/migrate.js` | 初始化和升级数据库 |
| `db/migrations/001_schema.sql` | 建表语句、约束和索引 |

## 表结构

| 表 | 主要字段 |
| --- | --- |
| `xl_users` | 用户 ID、昵称、头像、资料更新时间 |
| `xl_plans` | 计划 ID、发起人、标题、类型、日期、备注、私有标记、版本号、时间戳 |
| `xl_plan_members` | 计划 ID、用户 ID、加入时间、成员顺序 |
| `xl_tasks` | 待办 ID、计划 ID、标题、日期、时间、备注、负责人、完成状态、步骤、转办状态 |
| `xl_plan_invites` | 邀请 ID、计划 ID、邀请码摘要、过期时间、申请人、顺序 |
| `xl_ai_conversations` | 用户 ID、对话 ID、对话状态与草稿、运行标记、任务租约、更新时间 |
| `xl_schema_migrations` | 已执行的迁移版本、文件名和执行时间 |

计划与成员、待办、邀请均为一对多关系。成员表对「计划 ID + 用户 ID」设联合主键。用户可以先建计划、后填写资料，因此成员和负责人可引用尚未填写资料的用户 ID。待办步骤、完成前的勾选状态和当前转办状态用 JSONB 存在待办表中。写入时在同一个事务里更新计划和关联记录，并核对计划版本号，防止并发操作覆盖彼此。

## 本机使用

打开 Docker Desktop，在项目根目录运行 `npm run local`。命令会启动 PostgreSQL、执行迁移，并在 `127.0.0.1:3000` 提供接口。数据库只监听本机 `127.0.0.1:55432`，数据保存在 Docker 卷 `xinli-local_postgres-data`。本机密码和会话密钥保存在 `.local/secrets.json`。

当前仓库小程序默认接入生产 AnyService。要使用本机后端，先运行 `node configure.cjs --local`，再在微信开发者工具里编译，适用于电脑上的模拟器。本机测试数据保留在本地数据库中。

## 两台手机同 Wi-Fi 联调

1. 在本机新建 `.local/wechat.env`，填写 `WECHAT_APP_SECRET=小程序的实际密钥`。这个文件只供后端读取。AppID 来自 `project.config.json`。
2. 查看电脑当前 Wi-Fi 的 IPv4 地址，例如 `192.168.1.10`。打开 Docker Desktop，在项目根目录运行 `npm run local -- --lan 192.168.1.10`，将示例地址换成电脑的地址。服务监听该地址的 3001 端口，启动成功后会把小程序接口地址切换到这里。
3. 两部手机和电脑接入同一可信 Wi-Fi。先用手机浏览器打开该地址的 `/healthz`，确认能看到响应。如果手机打不开，检查 Wi-Fi 是否隔离设备，以及电脑是否允许同一私有网络访问该端口。
4. 在微信公众平台添加好友为体验成员，并将上传的版本设为体验版。两人用各自的微信打开体验版。发起人先新建一个计划，再通过微信分享面板选好友发送。好友填昵称并申请，发起人批准后，双方就可以看到同一条计划。

本机模拟器账号和微信账号各有自己的计划。结束联调后，按 Ctrl+C 停止联调后端，运行 `node configure.cjs --local` 将小程序切回本机模拟器，再编译一次。

## 旧数据迁移

首次升级会在一个事务中把旧的 JSON 计划表改名为 `xl_plans_legacy`，再把计划、成员、待办和邀请写入新表。旧表保留供核对，原有资料仍存放在 `xl_users`。旧计划没有独立的创建时间时，以原更新时间填充。

## 后续部署

生产部署、HTTPS、自动发布和维护步骤见 [生产部署文档](../docs/生产部署-腾讯轻量服务器与CloudBase-AnyService.md)。切回生产配置可运行 `node configure.cjs --cloud screeching-ant-d3gj009s249ee24cc xinliprod`，然后重新编译小程序。源站凭证和模型密钥不放入小程序。

后端配置 `DATABASE_URL`、`WECHAT_APPID`、`WECHAT_APP_SECRET`、`SESSION_SECRET`，可选配置 `PORT`。先运行 `npm run migrate`，再运行 `npm start`。

## AI 计划草稿

本机使用时在 `.local/ai.env` 填写下面的配置，再重启 `npm run local`。部署后使用同名环境变量。小程序仍通过原有登录状态调用后端，模型密钥由后端读取。

```dotenv
AI_BASE_URL=http://127.0.0.1:11434/v1
AI_MODEL=你的模型名称
# AI_API_KEY=你的模型密钥
# AI_JSON_MODE=0
# AI_TOKEN_FIELD=max_completion_tokens
# AI_DISABLE_THINKING=1
# AI_PROXY_URL=http://127.0.0.1:7897
# AI_DEEPSEEK_API_KEY=你的 DeepSeek 密钥
# AI_DEEPSEEK_MODEL=deepseek-flash
```

- `AI_BASE_URL` 可以填写完整 Responses 地址（以 `/responses` 结尾），或填写 Chat Completions 基础地址，由后端补上 `/chat/completions`。本机 Ollama 可以省略密钥。OpenAI 可填 `https://api.openai.com/v1`，DeepSeek 可填 `https://api.deepseek.com`，通义千问请使用工作空间对应的 OpenAI 兼容地址。
- 可通过 `AI_REASONING_EFFORT` 设置支持推理的模型的推理强度。`AI_FALLBACK_MODEL` 可选，主模型遇到连接错误、断流、404 或服务端错误时尝试同一接口的备用模型。
- 设置 `AI_DEEPSEEK_API_KEY` 启用 DeepSeek 兜底，默认使用 `deepseek-flash`，也可以用 `AI_DEEPSEEK_MODEL` 指定模型。原网关不可用、断流、超时、鉴权失败、额度不足或限流时可切换。启用后，在单次调用总时限内为 DeepSeek 预留三分之一时间，最多 60 秒。DeepSeek 使用 JSON 输出，关闭思考和联网搜索。
- 后端访问外部 AI 网关需要代理时，可设置 `AI_PROXY_URL`。此设置只用于发往外部模型的请求，本机模型仍直接连接。
- `AI_MODEL` 填所选服务提供的模型 ID。切换模型时重新加载后端配置。默认启用 JSON Object 模式，模型只支持文本输出时设置 `AI_JSON_MODE=0`。使用 `max_completion_tokens` 的模型需要设置 `AI_TOKEN_FIELD=max_completion_tokens`。通义千问等支持 `enable_thinking` 的服务可通过 `AI_DISABLE_THINKING=1` 关闭思考模式。
- 规划时会向模型发送对话、表单回答、当天日期、可用的天气和待调整的草稿。目的地和行程日期明确后，后端会通过 Open-Meteo 查询预报。外部 Responses 模型默认可按需调用联网搜索，设置 `AI_WEB_SEARCH=0` 可关闭该工具。设置 `AI_STREAM=0` 可兼容仅支持完整响应的模型。未配置模型时使用本地规则。
- 模型输出格式如下。后端校验分类、日历日期、时间、字段长度和步骤，再交给原有草稿编辑页。计划日期由用户确认，待办日期可在计划日前准备，也可以安排活动后的跟进。用户点击创建后，选中的待办才与计划一起写入 PostgreSQL。
- 对话通过 `aiStart`、`aiReply`、`aiRetry`、`aiRevise` 提交，每轮先写入 PostgreSQL，再由后台进程执行。`aiWatch` 分段返回处理记录与预览，连接结束后用 `aiStatus` 获取完整结果。不支持分段接收时小程序会轮询。单次模型请求最多等待 240 秒，补查天气和修正格式可能需要多次请求。
- 服务启动后会自动接手租约已到期的任务，从中断的那一轮重新生成。新对话保留到创建计划或移除草稿。已提交的表单和模型草稿可从账号快照恢复，未提交的输入与手动编辑保存在当前设备。AI 标注的角色是分工建议，正式计划中的待办仍可由真实成员认领或转办。

```json
{
  "title": "周末湖边露营",
  "kind": "camp",
  "day": "2027-01-16",
  "tasks": [
    {
      "title": "确认营地开放时间",
      "day": "2027-01-15",
      "time": "",
      "steps": ["查看营地公告", "核实营位和预约时间"],
      "note": "确认费用是否在预算内"
    }
  ]
}
```

## 语音输入

1. 在[腾讯云语音识别控制台](https://console.cloud.tencent.com/asr)开通语音识别，给服务端账号授予「一句话识别」权限。在后端环境变量中设置 `ASR_SECRET_ID` 和 `ASR_SECRET_KEY`，然后重启后端。两个变量留空时，小程序只提供文字输入。
2. 在微信公众平台的小程序用户隐私保护指引中声明麦克风的用途，说明录音将交由腾讯云转写为待办描述。
3. 用真机打开「AI 拆计划」，点「语音输入」并允许使用麦克风。每次录音最多 25 秒。结束后，识别文字会加到描述末尾，可以编辑后再提交。

后端将录音直接交给转写接口，应用不把录音写入数据库。识别密钥只配置在后端。

## 微信待办提醒

小程序后台在「功能 > 订阅消息」申请一条待办提醒模板。当前代码按 `thing1`（待办/计划内容）、`time2`（提醒时间）和 `thing3`（提醒说明）提交。小程序设置 `notifyTemplateId`，后端设置 `WECHAT_NOTIFY_TEMPLATE_ID`，两处必须是同一个模板 ID。

用户点击添加或保存待办时，小程序直接请求一次性订阅授权。用户同意且待办保存成功后，后端才增加一条发送额度。每天北京时间 08:00 按计划合并提醒当天未完成的待办，设置了具体时间的待办会在到期前一小时提醒。用户点开消息后进入对应计划。用户拒绝、模板未配置或微信接口不可用时，保存待办不受影响。

| 字段 | 早间提醒 | 到期提醒 |
| --- | --- | --- |
| `thing1` | 计划名称 | 待办标题 |
| `time2` | `08:00` | 待办时间，如 `09:30` |
| `thing3` | 日期与待办数量 | 即将开始及计划名称 |

在服务器环境中设置 `WECHAT_NOTIFY_TEMPLATE_ID`，并确认 `WECHAT_APPID`、`WECHAT_APP_SECRET` 对应当前小程序。模板字段 ID、字段类型和最大字数必须以微信后台申请到的模板为准。正式版跳转状态使用 `formal`。

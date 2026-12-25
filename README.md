# VoiceHub 0.8.6

## Git URL 安装

在 SillyTavern 的扩展管理中选择“安装扩展”，输入 `https://github.com/wabisabi525/voicehub.git`。已安装时选择更新再刷新，不用重复安装。不要同时手动挂载一份前端，否则会加载两次。无需卸载原版 IndexTTS 播放器。

从 0.6.1 起，HTTP 酒馆页面也可直接填写并保存 API Key，无需修改 Docker Compose 或重装已有服务端插件。这只改变酒馆页面的限制，不改变语音服务商 URL 的校验。仅在可信内网使用 HTTP，公网仍请使用 HTTPS。

默认优先使用已安装的酒馆服务端插件。没有服务端时自动进入「浏览器直连」；已有服务端的实例也可在「设置 → 连接方式」选「浏览器直连」。两个模式各自保存配置，切换不会覆盖原来的数据。浏览器直连的 API Key 只保留在当前页面，刷新或换设备需重新输入。使用 Breeze 官方、百炼新加坡官方、跨设备共享配置，或供应商不支持 CORS 时，可选装下方的酒馆服务端插件，无需额外 Docker 容器。

| 接入方式 | 浏览器直连配置 |
| --- | --- |
| MiniMax 官方 | 选择国内或国际站、模型，输入对应区域的 API Key，保存。点获取音色或在“角色”中输入音色 ID，保存角色方案后即可试听、配音。 |
| IndexTTS 原版 | 输入已运行的 IndexTTS 完整合成 URL（以 `/v1/audio/speech` 结尾），选择服务端音色或手填文件名。此扩展不会运行模型。 |
| Breeze、IndexTTS、MiniMax 第三方 | 填写支持浏览器 CORS 的服务商合成 URL、协议、模型 ID，按需输入密钥。可配置音色列表 URL，或在角色页手填音色 ID。 |
| CosyVoice 第三方 / 自建 | 填写支持 CORS 的 OpenAI 兼容合成 URL、模型 ID，按需输入 Key。可配置音色列表 URL，或在角色页手填音色 ID。 |
| CosyVoice 阿里云百炼官方 · 北京 | 只装 Git 扩展即可。选择模型并输入北京 API Key，Workspace ID 可选。保存后自动拉取复刻音色，也可按 ID 查询或手动收藏。合成使用百炼官方 HTTP API。 |

### CosyVoice

- **阿里云百炼官方**：在「服务商 → CosyVoice」选「阿里云百炼官方 · 北京」或「阿里云百炼官方 · 新加坡」。使用 `cosyvoice-v3.5-plus` 时选北京。填该地域的 API Key；不填 Workspace ID 时使用区域共享域名。点「保存连接」，VoiceHub 通过百炼 [音色列表 API](https://www.alibabacloud.com/help/zh/model-studio/voice-clone-design-http-api) 拉取可用的 CosyVoice 复刻音色。保持「服务商」选中 CosyVoice，去「角色」从「音色库」选音色并保存，模型会随音色填入。列表可用「获取音色」重新拉取；不需要上传参考录音或手填 ID。v3.5 没有系统音色。
- **什么时候需要服务端？** 浏览器直连的北京站使用[官方 HTTP API](https://help.aliyun.com/zh/model-studio/cosyvoice-tts-http-api)。新加坡官方保留酒馆服务端 WebSocket 接入。已有酒馆服务端且希望在该模式跨模型拉取和按 ID 查询时，服务端版本需为 v0.8.1；Git 网页扩展更新不会覆盖已安装的服务端。`18081` 的模拟实验室不会连接真实百炼。
- **复刻音色未列出**：确认连接使用创建音色的账号、地域和业务空间的 API Key，且百炼音色状态为 `OK`。在「我的音色」填入完整 ID，点「查询并保存」，通过 `query_voice` 核对可用状态并保存模型。也可点「保存音色」离线保存 ID；手填不会绕过百炼权限或审核。
- **自建 / 第三方**：选「OpenAI 兼容 / 自建」，填完整 `/v1/audio/speech` 风格 URL 和模型 ID，端点需返回 WAV。浏览器直连需 HTTPS 和 CORS；服务端模式需先登记 HTTPS 来源。开源 CosyVoice 原始 FastAPI 示例的 `/inference_sft` 和参考音频上传不是该协议，请使用兼容网关或现成的兼容服务。VoiceHub 不运行或训练模型。

Breeze 官方接口当前不允许浏览器跨域请求；需安装下方服务端插件，或选支持 CORS 的第三方兼容接口。浏览器直连时，第三方和自建服务需允许酒馆页面的 Origin、相应方法和鉴权头。公网、手机或 HTTPS 酒馆请使用手机可访问的 HTTPS 服务地址；`127.0.0.1` 指正在打开网页的那台设备，不是 NAS。

直连向选定的服务商发送待朗读文本。地址、模型和角色映射可保存到酒馆账号；API Key 只在当前页面内存中，刷新后需重新输入，不会上传到酒馆或保存入浏览器存储。音频和任务也只保留在当前页面，不跨设备、不保证切后台继续。

## NAS：酒馆服务端插件

以下以 SillyTavern 1.18.0 为基准。服务端插件使用同源 `/api/plugins/voice-hub`，复用酒馆登录与 CSRF，不监听新端口、不安装 npm 依赖，也不启动额外容器。**Git URL 只安装网页扩展**；服务端文件需由 NAS 管理员安装一次。网页扩展的 Git 更新不会自动执行服务端代码。

1. 先备份酒馆配置和数据。确认 NAS 原 Compose 已持久挂载 `config`、`data` 和 `plugins`；都有挂载时不用编辑 Compose。安装前审核 `plugins` 内的其他代码，因为酒馆的服务端开关会一起启用这些插件。旧独立桥接使用同一插件 ID，迁移前须先停用旧桥接。
2. 下载 GitHub Releases 的 `VoiceHub-0.8.1-server-plugin.zip`，解压到宿主现有 `plugins` 挂载源。也可从 v0.8.1 标签，把 `service/index.mjs`、`service/runtime.mjs`、`service/providers.mjs`、`service/endpoints.mjs`、`service/cosyvoice.mjs`、`service/voice-list.mjs` 复制到 `plugins/voice-hub`。目录最终是 `plugins/voice-hub/index.mjs`。不要把整个仓库、前端 `index.js` 或旧 `bridge/index.mjs` 放进此目录。
3. Breeze、MiniMax 和 CosyVoice 官方 API 无需登记 URL。若使用原版 IndexTTS 或第三方服务，按下面的例子设置酒馆 `data` 挂载源下的 `_voicehub/config.json`；不存在该文件时仅启用官方云端目标。先确认酒馆容器的进程可读写 `_voicehub`，不要把这个目录暴露为网页资源：

```json
{
  "thirdPartyOrigins": ["https://speech.example.org", "https://tts.example.org:8443"],
  "indexEndpoint": "http://192.168.1.20:7880/v1/audio/speech",
  "cacheMB": 512
}
```

删除不用的示例项。`thirdPartyOrigins` 只登记信任的 HTTPS 来源（含非默认端口，不含路径）；之后才在 VoiceHub 面板保存完整第三方合成 URL。`indexEndpoint` 是信任的完整原版合成路径，可为容器能访问的 NAS 内网 HTTP 地址。容器里的 `127.0.0.1` 是容器自身，不是 NAS 宿主。更换原版地址会清除该连接的旧密钥。修改此文件后需重启酒馆。

4. 保留酒馆账号登录（`enableUserAccounts: true`）和现有认证设置，在酒馆 `config.yaml` 启用 `enableServerPlugins: true`。建议关闭 `enableServerPluginsAutoUpdate`，审查版本后手动更新。使用原 Compose 项目重启 `sillytavern`，不用切换镜像、服务名或文件组合。更新或安装 Git 网页扩展，再刷新，面板顶部显示「酒馆服务端」即已接上。若仍显示「浏览器直连」，检查 NAS 容器日志中的插件加载信息、文件路径和配置。
5. 登录后由管理员在「服务商」设置 API Key。Breeze 选「官方云端」，MiniMax 选国内或国际站。原版 IndexTTS 既有音色可获取或手填；第三方按下方协议表填写，可选配音色列表接口。绑定角色后用短句试听。服务端模式的连接设置由全站管理员管理、可信账号共享额度；角色配置和音频按账号隔离。HTTP 酒馆会将密钥经未加密的连接发送给酒馆；公网请通过 HTTPS 配置。密钥不会随状态接口回传。此插件**不包含任何 IndexTTS 模型或推理服务**，仍需一个可用的自建或托管端点。

SQLite、缓存与加密密钥保存在 `data/_voicehub`；备份需纳入此目录并限制访问。浏览器直连、旧独立服务和内置插件各用不同的存储，不会自动迁移配置、密钥或缓存；初次切换需重新配置。原版 IndexTTS 播放器不受影响。

以后仍使用原 Compose 流程拉取、重建酒馆，保留原挂载即可保留插件、配置与缓存。固定镜像标签仍需升级时主动修改；建议在独立实例验证目标酒馆版本。更新 VoiceHub 服务端时只替换上述六个文件再重启，不要覆盖 `data/_voicehub`。回退时移走 `plugins/voice-hub` 并还原原有插件开关，再重启；不删数据或登录配置。

## 本机试用

在本地开发树运行 `docker compose up -d`，打开 `http://127.0.0.1:18081/`。首次出现酒馆欢迎页时完成初始化。点击右下角 VoiceHub，或在“扩展”中打开 VoiceHub。选择“整条播放”可听三句固定样音。实际角色消息下方有配音列表、整楼播放和角色配置入口。长回复会按顺序逐批合成，已就绪的句子直接复用；浏览器直连的整条播放按进度续批，酒馆服务端接入按现有插件的每批 120 段及请求体上限拆分，无需升级服务端插件。改点单句会停止尚未提交的整条续批；所选片段不在缓存或进行中的任务里时，只提交这一句。开启“聊天正文逐句播放按钮”后，能可靠匹配的 GAL 段落会出现单句按钮；带 iframe、折叠块或不明确的排版仍可从配音列表播放。

同一页面有合成任务时，不再为后来收到的消息叠加自动预生成。酒馆服务端明确返回「排队任务过多，请稍后重试」时，VoiceHub 使用同一个请求 ID 延时最多重试三次。网络中断或结果未知时不会自动重发。使用已安装的 VoiceHub 服务端插件时，只更新网页扩展即可，不需要改 Docker Compose。

测试版强制模拟。三句示例及通用试听由 Windows 自带语音离线生成，其他文本统一返回通用试听；不是三家云端模型的音质演示。服务不会外发语音请求，不接受密钥。原来的 18000、NAS 和本地模型都不是启动依赖。该端口仅供回环使用，默认测试用户无密码，不要转发公网。

1. “角色”：只显示「服务商」页当前选中的供应商的音色。只能在「服务商」页切换供应商。在音色下拉框可直接选取，或选「手动输入 ID / 文件名」原位切换为输入框。音色提供兼容的模型信息时，模型自动跟随；浏览其他供应商不会改动现有绑定，只有为该角色选定新音色才会更换。选中 IndexTTS 时，“导入原版”只预览并新增旧扩展当前角色卡中没有冲突的映射；原版按角色序号存储，请核对名字。文件名不等同于云端 ID。

在「服务商 → 对应服务商 → 我的音色」可保存手填 ID 或 IndexTTS 文件名，也可点已拉取音色旁的铅笔添加备注。备注按酒馆账号和接入方式保存，在角色的「音色库」显示，不会改动云端音色名称。百炼官方模式优先从完整 ID 识别模型，无法识别时可手动指定。移出个人音色库不会删除已有角色绑定或云端音色。
2. “设置”：GAL 识别 `[小夏|惊喜][0,0,0,0,0,0,0.8,0.2]|「你怎么来了？」`。配音语言只读取紧邻的 `@VOICE-JA: ...` 等行，不额外调用语言模型。听书模式按标点分句、使用旁白。GAL 没有匹配台词时，也能从配音列表手动播放普通文字（使用旁白音色）；不会为这类文字自动预生成。可选注入只面向 Chat Completion 提示词事件。保存前检查正则。不要同时启用两个播放器的提示词和自动推理。
3. “配音”：单句、整条或只预生成。播放时可关闭面板，使用浮窗。缓存键包含账号、服务版本、模型、音色、语速、台词和情绪。缓存默认 512 MiB、30 天；任务约 24 小时，面板恢复最近 12 个任务中的匹配项。缺失音色不会发给其他供应商。未知结果请先核对账单，停止不保证撤销上游费用。
4. “服务商”：四套连接由管理员维护，普通用户共享已配置的服务额度；不要开放给不信任的账号。每家都可设置兼容服务的完整 URL。切换区域、协议、工作空间或 URL 不会沿用旧密钥。IndexTTS 只保留“原版兼容 / 本地”和“第三方服务”。旧的已移除模式不再外连；需要管理员重新保存连接，再重新绑定旧音色。已保存配置不代表通过合成验证。
5. “IndexTTS 原生推理”：配置生成时长倍率、情感强度和随机情绪参考。仅 IndexTTS 原版协议使用这些字段，不影响 MiniMax、Breeze 或任意 OpenAI 兼容接口。角色语速与播放器倍速、音量是独立设置。

MiniMax [国内站](https://platform.minimax.cn/docs/api-reference/speech-t2a-http)与[国际站](https://platform.minimax.io/docs/api-reference/speech-t2a-http)的同步语音 API 下拉框均提供 `speech-2.8-hd`、`speech-2.8-turbo`、`speech-2.6-hd`、`speech-2.6-turbo`、`speech-02-hd`、`speech-02-turbo`、`speech-01-hd`、`speech-01-turbo`。默认仍为 `speech-2.8-turbo`，已有配置不自动切换。第三方连接可填写该服务商的模型 ID。

参考音频由原版 IndexTTS 服务管理，支持从其音色列表选择或手填文件名。VoiceHub 不负责上传参考音频、迁移原版浏览器 IndexedDB 音频库或改写聊天正文。音频缓存仍是账号隔离的 NAS 服务端缓存。

## 第三方语音 URL

浏览器直连不需要服务端登记，但目标必须支持 CORS。内置插件使用 `_voicehub/config.json` 的 `thirdPartyOrigins`；旧独立容器使用 `VH_THIRD_PARTY_ORIGINS`。仅登记供应商的稳定域名，不允许网页用户自行管理此列表。服务拒绝未登记的来源、含凭据或查询串的 URL 及重定向。模拟环境接受有效 HTTPS URL，但不会外连或保存密钥。

| 协议 | URL 及格式 |
| --- | --- |
| MiniMax 兼容 | 完整合成地址，例如 `/v1/t2a_v2`。Bearer Key，MiniMax 请求体和 Hex 音频 JSON。 |
| Breeze 兼容 | 完整合成地址，例如 `/v1/text-to-speech/{voice_id}`。必须保留 `{voice_id}`；服务替换为当前音色 ID，附加 `output_format=mp3`，用 `xi-api-key`。 |
| IndexTTS 兼容 | 完整合成地址，例如 `/v1/audio/speech`。原版 JSON，返回 WAV，按需使用 Bearer Key。 |
| OpenAI 兼容 | 四家均可选。完整合成地址，POST `model`、`input`、`voice`、`speed`、`response_format:"wav"`，返回 WAV，可用 Bearer Key。 |

使用 OpenAI 兼容模式时按服务商填写模型 ID；该协议不传八维情绪向量。未内置的专用协议不能只靠更换 URL 使用。

### 拉取第三方音色

1. 填好第三方合成 URL 和所需的 API Key 后点「保存连接」。VoiceHub 会按已选的合成协议和地址推断列表接口，并自动拉取。MiniMax 原生兼容识别 `/v1/t2a_v2`，Breeze 原生兼容识别 `/v1/text-to-speech/{voice_id}`，IndexTTS 原生兼容识别 `/v1/audio/speech`。OpenAI 兼容接口使用 `/v1/audio/speech` 时只尝试同前缀的 `GET /v1/voices`；这不是 OpenAI 兼容的必选接口。不会尝试其他域名或路径。使用酒馆服务端时，已有 0.7.0 服务端插件只需更新网页扩展，不必重装服务端。
2. 识别不到、拉取失败或返回空列表时，「手动配置音色列表」会展开。填供应商文档给出的列表 URL，选「GET · JSON」或「POST · MiniMax 兼容」（发送 `{"voice_type":"all"}`）后再次保存。列表 URL 须与合成 URL 同源（相同协议、主机和端口），且为 HTTPS，不含查询参数、凭据或占位符。浏览器直连时列表接口也须允许酒馆的 CORS。
3. 拉取成功后在「角色」中选择音色，也可以点「获取音色」重试或刷新。列表沿用该连接的 API Key：Breeze 原生兼容用 `xi-api-key`，其他用 `Authorization: Bearer ...`。支持字符串或含 `id` / `voice_id` 的对象数组、`voices` / `data` / `data.voices` 数组，以及 MiniMax 的 `system_voice` / `voice_cloning` / `voice_generation` 分组；单次最多显示 500 个唯一 ID。没有兼容列表接口时仍可手填音色 ID，连接保存不受影响。

## 测试

以下测试不调用付费服务。先运行协议测试，再用仅启动酒馆的隔离 Compose 测试真实插件加载、登录、CSRF、账号隔离以及容器重建后缓存仍可读取：

```powershell
node --test tests/*.test.mjs
docker compose -f tests/sillytavern-compose.yaml up -d
docker compose -f tests/sillytavern-compose.yaml exec -T sillytavern node /voicehub-tests/sillytavern.mjs
docker compose -f tests/sillytavern-compose.yaml up -d --force-recreate
docker compose -f tests/sillytavern-compose.yaml exec -T sillytavern node /voicehub-tests/sillytavern.mjs verify
docker compose -f tests/sillytavern-compose.yaml stop
```

`tests/playback.browser.js` 用模拟接口覆盖超长回复、单句切换和队列拒收。把本仓库静态服务在 `127.0.0.1:18987`，用 Playwright CLI 打开一个会话后运行 `playwright-cli run-code --filename=tests/playback.browser.js`。

开发测试使用 Node 22.23+、Chrome 与 Docker Compose。运行 `npm ci --ignore-scripts` 后：

```powershell
npm test
node tests/lab.js
npm run browser
```

后两项依次运行，目标仅限 18081 的初始模拟实验室。lab.js 创建一个随机命名的临时测试用户，结束时仅注销该测试用户；browser.js 使用独立浏览器上下文和内存消息并保存测试设置。若手动改过模拟默认方案，请在独立测试卷上复测。截图在 artifacts/。停止实验室：`docker compose stop`。同版重建：`docker compose up -d --force-recreate --wait`，不加清卷参数。

## 兼容：旧独立容器部署

运行单元：Git URL 安装的酒馆前端、`bridge/` 同源服务端插件、`service/` 独立 Node 服务。部署时不需要 npm 开发依赖。前端使用宿主的 Font Awesome 和 SillyTavern 上下文。协议参考 [IndexTTS Player](https://github.com/bronie-honkai/st-indextts-player) 2.1.5；保留原版，无需覆盖或卸载。

1. 核对 NAS 实例版本、认证、代理和服务名。先在独立测试实例演练；备份原 Compose、配置、用户数据和扩展，记录镜像摘要。开启服务端插件会加载目录中的其他插件，逐个审核，不确认则暂停。需确保既有酒馆与语音服务同一内部网络且容器可互相解析。默认模板要求主服务名为 `sillytavern`，进程能读取受限的 token 卷。若使用自定义 UID，先调整卷的所有权和权限，不开放全局读取。
2. 在扩展目录之外另行克隆本仓库，供 Compose Mount 使用。使用 NAS 原有 Compose 作为基础，只叠加本项目 `compose.voicehub.yaml`，不要用实验室的 `compose.yaml`，不要复制 PC 的免登录设置。`VH_ROOT` 指向此运维克隆在 NAS 上的绝对路径（非 Windows 路径）。`VH_MODE` 默认 disabled，生产需明确选择 live；启动后在 HTTPS 管理界面配置密钥。`VH_INDEX_ENDPOINT` 只允许管理员设置受信任的完整原版合成地址，以 `/v1/audio/speech` 结尾。`VH_CACHE_MB` 控制音频缓存上限。绝不将推理、桥接或数据库端口公开。
3. 以下仅为示例，替换实际路径，并沿用 NAS 原有项目名和所有必要的基础文件。先检查 `config` 合并结果，确保原有登录、挂载、端口、插件配置正确。不要把完整输出贴到聊天。桥接插件只加载本项目的独立子目录；插件自动更新关闭，需手动维护。

```bash
export VH_ROOT=/path/to/voicehub
export VH_MODE=live
docker compose -f compose.yaml -f "$VH_ROOT/compose.voicehub.yaml" config --quiet
# 仅在获准且已完成备份后
docker compose -f compose.yaml -f "$VH_ROOT/compose.voicehub.yaml" up -d
```

4. 使用 HTTPS 登录，配置一个服务，用获准的短句试听。MiniMax 按地区选站点，Breeze 用对应音色 ID；IndexTTS 原版选择服务端音色或手填文件名。模型能力、账户、实际返回格式、费用要分别实测。升级 VoiceHub 时同时更新运维克隆与酒馆 Git 扩展，并重建语音服务和桥接插件所在容器，不更换酒馆镜像。
5. `vh-token` 用于服务间验证；`vh-store` 保存 SQLite、音频和本机加密密钥。密钥和数据库共卷，不防卷泄漏；备份务必加密并限制访问。日志不输出密钥、聊天或任务链接。服务默认限制同时执行 3 句、每账号 3 个活跃任务、每次 120 句；正式开放前设置供应商额度和网关用量限制。只给可信用户开放，NAS 公网必须保留认证。
6. 同账号验证手机和 PC 的缓存及播放，再验证另一账号无法访问。使用 HTTPS 从内网和公网访问同一 NAS，PC 关机复测。每次酒馆升级先在复制卷上对目标版本演练；固定标签需要主动选新版本。升级时保持相同 `-f` 文件组合，先 `pull sillytavern` 再 `up -d`，核查桥接路由、登录、音色、播放、缓存与权限。未验证未来版本。

**回退**：关闭新扩展自动推理、停用扩展，停止独立服务，恢复原 Compose 文件组合与原插件开关，重建酒馆后重新启用旧播放器。确认登录、聊天与原播放正常。不要删除持久卷或用旧数据覆盖新聊天。正式更新和回退都应保留备份与版本记录。

## 独立扩展：文字生成监控

监控已移到独立仓库 `https://github.com/wabisabi525/st-text-generation-monitor.git`。只用浏览器记录时独立安装网页扩展；需要由 NAS 管理员通过 SSH 排障时，可安装其服务端接收器，不依赖 VoiceHub。

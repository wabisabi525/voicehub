# VoiceHub 0.4

## Git URL 安装

在 SillyTavern 的扩展管理中选择“安装扩展”，输入 `https://github.com/wabisabi525/voicehub.git`。已安装时选择更新再刷新，不用重复安装。不要同时手动挂载一份前端，否则会加载两次。无需卸载原版 IndexTTS 播放器。

从 0.4 起，没有 VoiceHub 桥接接口时，扩展会自动进入「浏览器直连」，不用安装 VoiceHub 后端、不用改 Compose。已有桥接的实例继续使用原来的配置和缓存。

| 接入方式 | 浏览器直连配置 |
| --- | --- |
| MiniMax 官方 | 选择国内或国际站、模型，输入对应区域的 API Key，保存。点获取音色或在“角色”中输入音色 ID，保存角色方案后即可试听、配音。 |
| IndexTTS 原版 | 输入已运行的 IndexTTS 完整合成 URL（以 `/v1/audio/speech` 结尾），选择服务端音色或手填文件名。此扩展不会运行模型。 |
| Breeze / 三家第三方服务 | 填写支持浏览器 CORS 的服务商 URL、协议、模型 ID，按需输入密钥，角色页手填音色 ID。 |

Breeze 官方接口当前不允许浏览器跨域请求；须选支持 CORS 的第三方兼容接口，或继续使用可选的服务端模式。第三方和自建服务需允许酒馆页面的 Origin、相应方法和鉴权头。公网、手机或 HTTPS 酒馆请使用手机可访问的 HTTPS 服务地址；`127.0.0.1` 指正在打开网页的那台设备，不是 NAS。

直连向选定的服务商发送待朗读文本。地址、模型和角色映射可保存到酒馆账号；API Key 只在当前页面内存中，刷新后需重新输入，不会上传到酒馆或保存入浏览器存储。音频和任务也只保留在当前页面，不跨设备、不保证切后台继续。请通过 HTTPS 或本机回环使用 API Key。

## 本机试用

在本地开发树运行 `docker compose up -d`，打开 `http://127.0.0.1:18081/`。首次出现酒馆欢迎页时完成初始化。点击右下角 VoiceHub，或在“扩展”中打开 VoiceHub。选择“整条播放”可听三句固定样音。实际角色消息下方有配音列表、整楼播放和角色配置入口。开启“聊天正文逐句播放按钮”后，能可靠匹配的 GAL 段落会出现单句按钮；带 iframe、折叠块或不明确的排版仍可从配音列表播放。

测试版强制模拟。三句示例及通用试听由 Windows 自带语音离线生成，其他文本统一返回通用试听；不是三家云端模型的音质演示。服务不会外发语音请求，不接受密钥。原来的 18000、NAS 和本地模型都不是启动依赖。该端口仅供回环使用，默认测试用户无密码，不要转发公网。

1. “角色”：为当前角色卡和方案选择服务商、模型和音色。刷新音色库或手动输入音色 ID。切换供应商需重新选择音色。“导入原版”只预览并新增旧扩展当前角色卡中没有冲突的映射；原版按角色序号存储，请核对名字。文件名不等同于云端 ID。
2. “设置”：GAL 识别 `[小夏|惊喜][0,0,0,0,0,0,0.8,0.2]|「你怎么来了？」`。配音语言只读取紧邻的 `@VOICE-JA: ...` 等行，不额外调用语言模型。听书模式按标点分句、使用旁白。可选注入只面向 Chat Completion 提示词事件。保存前检查正则。不要同时启用两个播放器的提示词和自动推理。
3. “配音”：单句、整条或只预生成。播放时可关闭面板，使用浮窗。缓存键包含账号、服务版本、模型、音色、语速、台词和情绪。缓存默认 512 MiB、30 天；任务约 24 小时，面板恢复最近 12 个任务中的匹配项。缺失音色不会发给其他供应商。未知结果请先核对账单，停止不保证撤销上游费用。
4. “服务商”：固定三套连接，管理员维护，普通用户共享已配置的服务额度；不要开放给不信任的账号。三家都可选择“第三方服务”，设置完整合成 URL 和协议。切换区域、协议或 URL 不会沿用旧密钥。IndexTTS 只保留“原版兼容 / 本地”和“第三方服务”。旧的已移除模式不再外连；需要管理员重新保存连接，再重新绑定旧音色。已保存配置不代表通过合成验证。
5. “IndexTTS 原生推理”：配置生成时长倍率、情感强度和随机情绪参考。仅 IndexTTS 原版协议使用这些字段，不影响 MiniMax、Breeze 或任意 OpenAI 兼容接口。角色语速与播放器倍速、音量是独立设置。

MiniMax [国内站](https://platform.minimax.cn/docs/api-reference/speech-t2a-http)与[国际站](https://platform.minimax.io/docs/api-reference/speech-t2a-http)的同步语音 API 下拉框均提供 `speech-2.8-hd`、`speech-2.8-turbo`、`speech-2.6-hd`、`speech-2.6-turbo`、`speech-02-hd`、`speech-02-turbo`、`speech-01-hd`、`speech-01-turbo`。默认仍为 `speech-2.8-turbo`，已有配置不自动切换。第三方连接可填写该服务商的模型 ID。

参考音频由原版 IndexTTS 服务管理，支持从其音色列表选择或手填文件名。VoiceHub 不负责上传参考音频、迁移原版浏览器 IndexedDB 音频库或改写聊天正文。音频缓存仍是账号隔离的 NAS 服务端缓存。

## 第三方语音 URL

浏览器直连无需设置 `VH_THIRD_PARTY_ORIGINS`，但目标必须支持 CORS。可选的服务端模式先在 `VH_THIRD_PARTY_ORIGINS` 中登记可信 HTTPS 来源，如 `https://tts.example.org,https://speech.example.org:8443`，然后重建语音服务。仅登记供应商的稳定域名，不允许用户自行管理此列表。服务拒绝未登记的来源、含凭据或查询串的 URL 及重定向。模拟环境接受有效 HTTPS URL，但不会外连或保存密钥。

| 协议 | URL 及格式 |
| --- | --- |
| MiniMax 兼容 | 完整合成地址，例如 `/v1/t2a_v2`。Bearer Key，MiniMax 请求体和 Hex 音频 JSON。 |
| Breeze 兼容 | 完整合成地址，例如 `/v1/text-to-speech/{voice_id}`。必须保留 `{voice_id}`；服务替换为当前音色 ID，附加 `output_format=mp3`，用 `xi-api-key`。 |
| IndexTTS 兼容 | 完整合成地址，例如 `/v1/audio/speech`。原版 JSON，返回 WAV，按需使用 Bearer Key。 |
| OpenAI 兼容 | 三家均可选。完整合成地址，POST `model`、`input`、`voice`、`speed`、`response_format:"wav"`，返回 WAV，可用 Bearer Key。 |

第三方模式中在角色页手工填写服务商提供的音色 ID。使用 OpenAI 兼容模式时按服务商填写模型 ID；该协议不传八维情绪向量。未内置的专用协议不能只靠更换 URL 使用。

## 测试

开发测试使用 Node 22.23+、Chrome 与 Docker Compose。运行 `npm ci --ignore-scripts` 后：

```powershell
npm test
node tests/lab.js
npm run browser
```

后两项依次运行，目标仅限 18081 的初始模拟实验室。lab.js 创建一个随机命名的临时测试用户，结束时仅注销该测试用户；browser.js 使用独立浏览器上下文和内存消息并保存测试设置。若手动改过模拟默认方案，请在独立测试卷上复测。截图在 artifacts/。停止实验室：`docker compose stop`。同版重建：`docker compose up -d --force-recreate --wait`，不加清卷参数。

## 可选：NAS 服务端部署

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

在酒馆的“扩展 → 文字生成监控”开启记录，关闭弹窗即可继续使用酒馆。监控独立于 VoiceHub，可以通过 `compose.monitor.yaml` 单独挂载，无需语音服务、服务端插件或 API Key。实验室 Compose 已挂载两个扩展。

仅记录本标签页 UTC 时间、可见性、在线状态、每秒至多一次的收流事件和酒馆的生成开始/停止/结束事件。关闭开关停止采集，已有记录可清空或导出。不记录提示词、对话、音频或密钥，也不会上传。日志保存在标签页会话中，刷新通常可恢复，关闭标签页可能丢失。在 iOS 挂起期间不能持续采样；切回后显示的后台间隔是浏览器事件间距，不是服务器推理时长。

用测试聊天，在同一网络下比较前台和首字后切出 5 / 15 / 30 秒，分开测锁屏，再比较内外网和非流式。先等待再在另一设备只读核对保存结果。按 UTC 对照公网入口、酒馆和模型请求日志。1.18.0 的 `src/endpoints/backends/chat-completions.js` 部分路由遇到 socket close 会取消请求；`public/script.js` 的 `onFinishStreaming` 触发正常保存，而 `onErrorStreaming` 也可能发出消息事件。因此收到消息不证明保存成功。时间线只能帮助定位，不能证明断开原因。本扩展没有接管文字生成，不能保证锁屏后文字继续生成。

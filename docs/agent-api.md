# 在桌面窗口中用 Agent 编辑工程

在 NeoNBS 打开要编辑的工程，从 **设置 → Agent 与音源 → 当前工程** 勾选 **允许 Agent 控制**。本机按 NBSX 的路径和工程 ID 记住开关。下次打开同一工程时自动恢复，并建立新的连接凭据。新建或导入的工程可先开启，首次保存或另存为 NBSX 时会记住当前选择。通过文件管理器复制、移动或改名后需要重新开启。授权不会写入工程文件。

切换工程时旧连接会关闭。取消勾选或点击状态栏的 **断开** 会清除当前工程的授权。**收回控制权** 仅停止当前连接的写操作。状态栏显示连接数、控制状态和最近操作。用工具栏的撤销按钮或 `history.undo` 可以撤回整笔编辑。

展开 **Agent 操作说明** 可查看或复制内置指南。MCP 客户端在初始化时通过 `instructions` 收到同一份说明，也可以读取 `neonbs://guide`。读取说明无需启动桌面端或开启工程控制。更新 MCP 工具后，请重新连接客户端以获取新版说明。

## 把编辑位置发给 Agent

右键点击编曲区的样式片段、轨道头或轨道空白处，选择 **复制 Agent 编辑位置**，再粘贴到对话里并说明修改要求。轨道头代表整轨，空白处额外标明点击处的工程 MIDI Tick。片段位置同时标明工程范围、片段 ID、片段源 ID、源内偏移及循环状态。若多个片段引用同一个源，复制内容会提示联动影响。音频片段保留以秒为单位的偏移和时长。

复制无需开启 Agent 控制，也不会自动发送。位置是复制时的快照，执行修改前应先查询当前工程并核对 ID 和范围。

## 查看 Agent 的操作

点击底部状态栏的 **Agent** 打开活动记录。首次打开时，日志悬浮在右下角，编辑区保持原有大小。拖动标题栏可移动窗口，双击标题栏可复位。点击齿轮旁的 **切换日志布局**，可选择悬浮窗、右侧栏或下边栏。应用会记住上次选择。悬浮窗和下边栏都可以拖动上边缘调整高度。窗口宽度不超过 1280 像素时，右侧栏会暂时替代检查器，收起日志后恢复。

日志可按类型、主题、错误或关键词筛选。在悬浮窗和右侧栏中点击记录查看详情，按 Esc 返回列表。下边栏将列表和详情并排显示。详情包括调用耗时、工程版本、批处理步骤、修改前后和技术 JSON。预演不会提交工程。批处理中途失败时，已执行的步骤会一起回滚。

默认的 **标准** 模式只在当前可见区域标示变化。**跟随** 会自动定位目标，手动点击工作区、滚动或输入后会暂停，可从面板恢复。**静默** 只保留状态和记录。动画强度和记录条数可在活动面板的齿轮或 **设置 → Agent 与音源** 中调整。

在游戏刻查询详情中点击 **游戏刻**，可在钢琴卷帘查看只读标尺。琥珀色标记代表不同起音落在同一游戏刻，悬停可查看原始 MIDI Tick、游戏刻和时间偏差。点击表格的定位按钮切换到对应片段及循环位置。工程更新后需要重新查询。

记录只保留在当前窗口内存中，默认保留最近 1000 条。连续相同的成功查询会合并显示。详情最多保留 256 个音符和 256 个片段的变更样例、80 个属性变更及每页 512 个游戏刻落点。技术 JSON 和手动导出的记录会省略二进制内容及过长字段，仍可能包含工程名称及路径，分享前请检查。

开发验证可在构建后运行 `npm run test:activity`。加上 `-- --record` 可通过本机 FFmpeg 把临时测试工程的无声操作演示保存到 `.local/agent-activity/`。

## 连接 MCP 客户端

从源码使用时，按仓库要求安装 Node.js，在仓库根目录运行 `npm ci` 和 `npm run build`，然后启动 `npm start`。将下列配置加入支持 stdio MCP 的客户端，按本机位置修改脚本的绝对路径。客户端使用自己可访问的 Node 可执行文件。安装包中的对应工具位于应用资源目录的 `agent-tools/neonbs-mcp/index.mjs`。

```json
{
  "mcpServers": {
    "neonbs": {
      "command": "node",
      "args": ["<path-to-repo>/tools/neonbs-mcp/dist/index.mjs"]
    }
  }
}
```

服务自动查找 NeoNBS 的用户数据目录。使用独立配置启动桌面应用时，在脚本路径后增加 `"--profile", "配置目录的绝对路径"`，也可设置 `NEONBS_PROFILE`。Windows 桥接使用命名管道，macOS 和 Linux 在系统临时目录的私有子目录（权限 `0700`）中创建 Unix socket，路径过长时使用 `/tmp` 下的私有短目录。实际地址与随机令牌保存在用户数据目录中仅当前用户可读的 `agent-endpoint.json` 内。关闭控制或正常退出时清理端点和 socket。

首个连接的客户端可以写入，后续连接可查询。点击状态栏的 **收回控制权** 后，已连接的客户端仍可查询。**断开** 会关闭桥接。再次开启可授予新的写入会话。每条连接每秒最多 40 次请求。

## 查询、修改、撤销一次

1. 调用 `neonbs_query_summary`，参数为 `{}`。从 `structuredContent.data` 读取 `sessionId`、`revision`、`ppq` 和 `regions[0].patternId`。也可读取或订阅资源 `neonbs://project/summary`。
2. 调用 `neonbs_transact`，将下例中的会话、版本和片段源替换为查询结果。先使用 `dryRun: true` 查看 `diffSummary`，再使用相同版本提交。预演不会消耗历史条目。新建对象的 ID 随正式提交的 `results[].created` 返回。
3. 需要试听时调用 `neonbs_transport_play`。撤销时调用 `neonbs_history_undo`，传入相同的 `sessionId` 和**提交结果里的最新 revision**。若用户已编辑工程，先重新查询。

```json
{
  "sessionId": "<query.summary 的 sessionId>",
  "baseRevision": 0,
  "label": "为主旋律添加起音",
  "dryRun": true,
  "commands": [
    {
      "cmd": "note.add",
      "args": {
        "patternId": "<目标片段的 patternId>",
        "notes": [{"tick": 0, "midi": "C#4", "duration": {"beats": 1}, "velocity": 0.75}]
      }
    }
  ]
}
```

`neonbs_execute` 接受 `{sessionId, baseRevision, cmd, args, dryRun?}`。独立工具名由命令名加 `neonbs_` 前缀并把点换成下划线生成，例如 `neonbs_note_add` 把 `patternId`、`notes`、`sessionId`、`baseRevision` 放在同一级。`tools/list` 给出各工具的完整 JSON Schema。每笔事务最多 64 条命令，最多处理 5,000 个音符。全部验证通过后才提交，形成一条 `Agent: …` 历史记录。历史保留 80 步。保存、定位、试听等外部操作需单独调用。

## 定位与读取大工程

- 对象用 ID 寻址。位置可用非负整数 tick、`{"tick":480}`、`{"beats":1}`、`{"seconds":0.5}` 或 `"3:2:120"`。`beats` 按四分音符计，秒按速度图换算。片段和区段的秒时长从起点换算，音符使用片段源内的起音位置。小节和拍从 1 开始，最后一项是拍内的整数 tick。直接写入小数 tick 会返回参数错误。拍数和秒数可以带小数，按最近整数 tick 落点，正好半个 tick 时取较晚的位置。范围含开始、不含结束。
- `query.summary` 读取元数据、速度、拍号、轨道统计、片段概要、定位标记及曲式区段。`query.track` 包含该轨道分页的音符、片段和音频片段，`query.pattern` 按片段源内时间读取音符。`query.regions` 可按轨道、片段源和时间范围筛选相交片段。`query.notes` 按轨道、绝对范围、MIDI 音域或乐器过滤，`local` 和 `absolute` 同时给出 tick 和 BBT。
- 写回音符时用源内位置。举例来说，片段从 1920 tick 开始，源偏移为 240 tick，源音符在 360 tick 起音，它首次出现在工程的 2040 tick（1920 + 360 − 240）。要把这个起音延后 60 tick，给 `note.update` 传 `patch.tick: 420`。通过 `query.notes` 核对时，`absolute.tick` 应为 2100。同一音符在循环中可以出现多次，对源音符 ID 的一次修改会影响它的所有出现位置。
- 音值用 PPQ 换算。PPQ 480 时八分音符为 240 tick，四分音符三连音的每个音为 320 tick。6/8 中从第 1 拍到第 2 拍是 240 tick，而 `{"beats":1}` 始终是一个四分音符，即 480 tick。新增音符时可显式传入 `duration: {"beats":0.5}` 表示八分音符，省略时沿用固定的 240 tick。
- 三连音用每个音相对起点的拍数定位。例如 PPQ 97 时，一拍三等分的边界是 0、32、65、97 tick，对应时值 32、33、32。批量创建时给出起音拍数 0、1/3、2/3 和相同的 1/3 拍时值（JSON 用相应的数值），这样三个音正好占满一拍。
- 分页参数为 `page` 和 `limit`。第一页是 0，每页上限 2,000。普通分页返回 `items`、`total`、`nextPage`。工程概要的片段在 `regions` 中，`regionCount` 是总数。`query.selection`、`query.instruments`、`query.diagnostics` 和 `history.list` 提供其他只读视图。
- 裸桥接使用换行分隔的 JSON-RPC 2.0，鉴权后可调用 `query`、`execute`、`transact` 和 `subscribe`。编辑与工程切换通过 `session.changed` 推送。MCP 对概要订阅发送 `notifications/resources/updated`，其 `_meta` 包含 `sessionId`、`revision`、`origin` 和 `label`。

### 按目标 TPS 预览游戏刻

调用只读工具 `neonbs_query_gameTicks`。例如，以下参数查询工程前 1920 个 MIDI tick 内，在目标 20 TPS 下会挤到同一游戏刻的音符。

```json
{"targetTps":20,"range":{"start":0,"end":1920},"collisionsOnly":true}
```

游戏刻 0 对应工程起点。服务沿速度图累加到每个音符的绝对起音，将累计秒数乘以目标 TPS，再取最近整数，恰好半刻时取较晚一刻。查询从中段开始也沿用工程起点。目标 TPS 可以是正小数。该参数仅用于本次查询。

- 默认返回范围内每次编曲起音，包括和弦、循环重复及静音轨道中的谱面音符。可传 `trackId` 限定轨道。每行的 `id`、`patternId`、`regionId` 标识来源，`localTick` 是源内 MIDI tick，`absoluteTick` 是编曲 MIDI tick，`gameTick` 是预计游戏刻。鼓组映射和 Delay 产生的额外声音属于渲染阶段。
- `notesAtGameTick` 是该游戏刻的音符数，`distinctOnsetsAtGameTick` 是其中不同 MIDI 起音的数量。后者大于 1 时存在时间碰撞。例如同起音的三音和弦为 3 个音、1 个起音。如果另一个稍晚的音也落在这一刻，则为 4 个音、2 个起音。
- `sharedGameTicks` 统计容纳多个音符的游戏刻数，`collisionGameTicks` 统计合并了不同起音的游戏刻数。两者均按整个查询范围和所选轨道计算。`collisionsOnly: true` 只返回发生时间碰撞的音符；`total` 和分页以筛出的音符为准。

## 命令领域

| 对象 | 可用操作 |
| --- | --- |
| project、tempo、meter | getInfo、setMeta、setAudio、setPreviewBackend，速度 set/add/remove，拍号 add/remove |
| track、mixer、delay、drum | create/delete/update/reorder/duplicate/setMonitor，setTrack，set/toggle，applyPreset |
| pattern、region | 创建片段源、改名、改长度；创建、改名、移动、调整长度、循环、拆分、独立复制、删除及 makeUnique |
| note | add、update、delete、transpose、quantize、setVelocity、humanize。人性化使用显式 seed |
| audioClip | move、trim、mute、delete，裁剪的 offsetSeconds 与 durationSeconds 以秒计 |
| marker、section、cycle | 标记 create/rename/move/delete，区段 create/rename/move/duplicate/delete/setCycleTo，循环 set/toggle |
| selection、view、transport、history | set、reveal、play/stop/seek/audition、undo/redo/list |
| 文件与审阅 | project.save/saveAs、export.nbs/midi、render.audio/stems/pianoRollImage、analysis.report |

音符力度为 0–1，轨道声像为 −1 至 1，混音器轨道音量为 0–4，音分偏移以 cent 计。片段独立复制会为源及音符重新分配 ID。锁定轨道也会保护它引用的共享片段源。区段操作以起点和长度界定范围，复制时保留源片段，移动或删除时在边界拆分跨界片段。音符、时间线音频、标记、速度和拍号随区段处理。其他时间位置保持原位。MIDI 写入标记与区段起点，NBS 导出在诊断中列出丢失的信息。

## 渲染、响度和音源

`render.audio` 默认渲染开头四小节。`range` 指定起止，`tracks` 选轨，`soloTracks` 指定独奏，`engine` 可取 `minecraft` 或 `soundfont`。`sampleRate` 可选 22050、44100、48000 或 96000 Hz。审阅时长默认 60 秒，可在设置中调整至 300 秒。`render.stems` 一次最多按 64 条轨道分别输出。`render.pianoRollImage` 接受 `trackId` 与 `range`，输出 PNG。

默认输出立体声 WAV。本机已安装 FFmpeg 时，Agent 审听长片段应优先使用 mp3 或 ogg。`render.read` 的内联上限为 16 MiB（Base64 编码前）。超限时，请缩短片段或直接读取渲染结果 `results[].path` 指向的本地文件，分轨结果请使用各声部的 `path`。`format: "ogg"` 和 `"mp3"` 需要本机 FFmpeg 提供 Vorbis 或 MP3 编码器。返回值含文件路径、秒数、线性峰值、dBFS、综合 LUFS 和削波帧数。低于响度门限或不足一个 400 ms 测量块的信号，其 `lufs` 为 `null`。指标取自编码前的 PCM。MCP 同时返回可通过 `resources/read` 获取的媒体资源。工程切换或缓存淘汰会使旧 URI 失效，已导出的文件仍在输出目录。

`analysis.report` 汇总游戏音域、接近当前配置同时发声上限的位置和工程诊断。桌面还对选定范围计算各轨峰值、削波和响度，`trackPeaks` 默认每页 16 轨，上限 64。

在 **设置 → Agent 与音源** 登记本机 SF2、SF3 或 DLS，也可以点 **下载 GeneralUser GS**。Windows 的 **使用系统 GM** 读取本机 `gm.dls`。`query.soundfonts` 列出库 ID、名称和 SHA-256，`query.presets` 按页列出音色。用 `project.setPreviewBackend` 切换工程监听，或用 `track.setMonitor` 设置单轨覆盖。`backend: "inherit"` 恢复跟随工程。默认采用 MIDI 来源的程序号，第 10 通道选 GM 鼓组。监听配置写入 NBSX，音色库保存在本机。GM 后端支持最长 300 秒的单音，松键后的释放尾音保留至多 4 秒。库的来源与下载策略见[素材权利说明](assets-and-rights.md)。

## 保存与出错恢复

`project.save` 写回已经打开或保存过的 NBSX，使用桌面原有的备份与音频 sidecar 流程。`project.saveAs`、`export.nbs`、`export.midi` 和渲染仅接受单个文件名。默认输出在工程同级的 `<工程名>.agent-out/`，尚未保存时在用户数据目录的 `agent-out/`。可在设置中选择其他输出目录。另存和导出遇到重名会失败，每次成功写入都显示在状态栏并记录于 `agent-activity.jsonl`。

| 错误码 | 客户端处理 |
| --- | --- |
| `REVISION_CONFLICT`、`SESSION_CHANGED` | 重新读取概要和相关对象，根据新状态重建操作 |
| `BUSY_USER_GESTURE` | 等待拖拽、框选或数值输入结束 |
| `CONTROL_HELD`、`AGENT_DISABLED` | 在窗口检查控制状态，或作为只读客户端继续查询 |
| `LOCKED`、`NOT_FOUND` | 查询对象及引用轨道的锁定状态 |
| `LIMIT_EXCEEDED` | 缩小范围或分批编辑 |
| `VALIDATION_FAILED`、`UNAVAILABLE` | 检查返回的 message、参数 schema、桌面连接与本机音源 |

## 离线 CLI

```sh
node tools/neonbs-cli/dist/index.mjs open input.nbsx
node tools/neonbs-cli/dist/index.mjs open input.nbsx --exec script.json --dry-run
node tools/neonbs-cli/dist/index.mjs open input.nbsx --exec script.json --out output.nbsx
```

省略脚本时打印工程概要。脚本使用相同的命令和校验，例如 `{"label":"工程署名","commands":[{"cmd":"project.setMeta","args":{"author":"Studio"}}]}`。生成新工程后可再次执行 `open output.nbsx` 验证结果。带时间线音频的工程会一并准备内容寻址的 sidecar 文件。

## 开发验证

`npm test` 覆盖命令、回滚、历史、时间输入、音符分页和格式兼容。执行 `npm run build` 后，`npm run test:agent` 会用独立用户配置启动实际桌面窗口和两个 stdio 客户端。安装或允许 npm 获取官方 Inspector 后，可运行 `npm run test:agent -- --inspector` 进行客户端查询、编辑、撤销验证。附加 `--codecs` 可检查压缩音频与自制的 SF2/SF3 音色；`--default-bank` 会实际获取并校验可选的上游 GM 库。桌面编辑检查需先运行 `npm run dev:web`（端口 5173），再执行 `npm run test:desktop`。直接检查构建产物可用 `npm run test:desktop -- --built`。文件生命周期检查使用 `npm run test:lifecycle`。

构建后运行 `node scripts/smoke-agent-rhythm.mjs` 可单独验收节奏。脚本通过真实 MCP stdio 编辑临时工程，对照预期的源内 tick、工程播放 tick 和音符时值，并检查事务回滚、撤销重做、重新打开 NBSX 和导出 MIDI 的起音与松键位置。

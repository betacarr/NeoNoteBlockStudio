# 发布验证

## 开发者验证入口

| 改了什么 | 从哪里运行 | 命令（依次执行） | 通过条件 |
| --- | --- | --- | --- |
| 初始化干净检出 | 新检出的仓库根目录，Node 24、npm，联网 | `npm ci` | 使用锁文件安装成功。安装脚本下载并校验对应的官方 Electron。CI 另配 Java 17。 |
| 常规源码 | 已安装依赖的仓库根目录 | `npm test` → `npm run build` | 测试零失败；TypeScript、Vite 和 Electron 均构建成功。私有 FLP 对照的跳过条件见下文。 |
| 删轨、焦点、相关播放 | Windows x64 桌面会话，仓库根目录 | `npx vitest run tests/track-delete-audio.test.ts tests/app-track-management.test.ts` → `npm run build` → `node scripts/smoke-track-delete.mjs` | 两个套件通过，Electron 报告为 `passed` 且无渲染错误。另改排序或新增轨道时，加跑 `npx vitest run tests/app-track-order.test.ts`。 |
| 发布源码、历史、第三方材料 | 仓库根目录 | 暂存后 `npm run audit:publication`；指定提交时 `npm run audit:publication -- --ref <完整提交号>` | 退出码 0 且 0 issues。PR 工作流审查分支提交，测试和构建运行在 GitHub 检出的合并结果上。 |

首次测试或构建会按 [清单](../third_party/minecraft-samples/manifest.json) 从 Mojang 下载元数据和 20 个 Minecraft Java 26.3 默认采样，验证事件映射、尺寸和哈希，缓存于 `.local/minecraft-preview-*`。桌面删轨脚本自行生成工程、WAV 和临时用户配置，最后输出本次 `report.json` 路径。基础检查配置见 [Source checks](../.github/workflows/source-checks.yml)。

### 删轨场景与断言

下表中的英文为测试名或桌面 JSON 报告条目。命令和模型所在文件见 [开发版删轨规则](track-deletion.md#修改规则与验证)。

| 场景 | 可直接导入运行的测试 | 需要 Electron 的报告条目 |
| --- | --- | --- |
| 分轨组、共享资源与锁定 | `deletes a nonempty collapsed group and all children together, preserving audio resources`；`rejects the whole group when a child is locked, with no partial removal` | `Locked child prevents partial group deletion`；`Save/reopen preserves restored audio references; original disk audio bytes are untouched` |
| 撤销、重做、选择及空工程 | `deletes the current track in one transaction, pins MIDI channels and restores both selections`；`restores the audio group, child mix and clip references through undo and redo` | `Group deletion, one undo, save and reopen restore the complete project`；`Add a new track to the empty arrangement` |
| 目标与焦点 | `prefers an explicit target and keeps a surviving primary and its notes`；`preserves project, selection and redo for a … target` | `Explicit right-click/keyboard target cannot delete the previously selected track`；`Holding Delete keeps the adjacent focused header intact`；`Delete in text edits text without deleting tracks` |
| 播放与持久化 | `round-trips an empty project and restores the final track with its selected notes`；组测试验证音频引用 | `Deleting a playing group removes its actual output while the surviving track continues`；`Deleting the last sounding audio track stops transport/source and undo restores its clip`；保存重开条目同时核对音频字节 |

### 专项素材与设备

- 私有 FLP 对照用例从 `NBSX_FLP_FIXTURE`、`NBSX_FLP_ORACLE` 和 `NBSX_FLP2NBS_CATALOG` 取工程、参考结果和目录。三份材料齐备时随 `npm test` 执行。
- 分轨推理、模型下载和 CUDA 性能验收按 [音频分析说明](audio-assist.md) 准备模型、Python 运行时、相应语料或 GPU，再运行对应专项。物理 MIDI 设备、原版声音对照及 macOS 分发验收按目标设备和系统单独记录。

## 0.1.59 合并版本

- 合并后的单元与组件测试：105 个测试文件通过，2036 项通过，1 项因缺少私人语料跳过；类型检查和生产构建通过。
- Windows x64 安装版／便携版重新构建，分发检查逐一验证官方采样与来源说明，不含私人工程、开发路径、源码映射和游戏客户端。
- 实际 Windows 程序在断网、禁止游戏资源与原生渲染的条件下，20 条乐器轨道与总输出均有信号；工程启动／二次打开、恢复保存、取消关闭和保存后关闭通过。
- 合并后的主程序帮助菜单通过正常导出、两阶段取消、渲染界面崩溃后导出及日志目录不可写时的内存导出检查，诊断包记录新的官方采样库标识。
- Windows 安装版实际安装、核对程序内容、默认播放、日志导出和卸载检查通过；本次检查使用独立目录，保留日常用户数据。
- macOS 合并版本的双架构分发包需在 Mac 重新构建和检查；尚未用下方旧适配分支的验收代替 0.1.59 实测。

下方保留此前各版本实际验收范围，不能代替新构建的验收。

## macOS 适配分支 0.1.56（历史验收）

2026-10-27 在 Apple Silicon Mac、macOS 27.0.1 上检查。最低系统要求为 macOS 13：按 Electron 实际二进制的最低系统版本核对，不以打包配置文字代替运行时要求。

- 单元与组件测试：101 个测试文件通过，1999 项通过、1 项因缺少私人语料跳过；类型检查与生产构建通过。
- Apple Silicon arm64 的实际 DMG 已挂载、复制到独立安装目录并启动。检查了原生设置菜单、Command 全选／独立复制／撤销、物理 Control 隔离、取消退出和取消保存、保存退出、关闭最后窗口后重开，以及经 LaunchServices 打开工程。
- Intel x64 DMG 同样挂载并复制安装，在 Apple Silicon 上经 Rosetta 通过上述 macOS 工作流、原生桥接、MIDI 保存重开及工程恢复／单实例转交检查；没有将 Rosetta 结果当作物理 Intel Mac 验收。
- 实时试听使用独立测试工程内嵌的原创合成 WAV，检查解码、播放位置推进和暂停。检查了原生桥接组件加载及调用系统库；没有把这些结果当作 Minecraft 原生声音验收。
- 打包程序完成 MIDI 导入、编辑、撤销／重做、保存与重开；跨两次进程会话完成五次工程压缩包读回，原始 MIDI 导出逐字节一致。工程恢复、单实例转交、取消关闭和保存后关闭通过。
- 两个架构的 DMG／ZIP 均检查程序版本、NBSX 关联、最低系统要求、ICNS 图标、Electron／Chromium 与第三方许可、Java 适配器、主程序／桥接组件架构，以及 ad-hoc 代码签名完整性。
- 两个 ZIP 通过完整 CRC、可执行权限和内部程序／工程代码／桥接组件与受检构建的一致性检查；提供四个分发文件的 SHA-256 校验值。
- 分发内容扫描不含源码映射、开发目录路径、私人工程、未公开功能或 Minecraft 游戏素材；源码发布检查通过。

完整曲目的预览、真实音频输出、静音／音量、循环、编辑与 NBS／MIDI／WAV 导出等补充结果见 [常用功能验收](common-workflow-verification.md)。

未进行 Apple Developer ID 签名和公证。物理 Intel Mac、macOS 13～26、硬件音频／MIDI、Minecraft 原生库及游戏录音一致性不在本次实机验收范围。macOS 安装与构建见 [macOS 说明](macos.md)。

## Windows 0.1.58（历史验收）

本页记录可下载版本的检查范围，面向使用者说明哪些内容已验证。

- 单元与组件测试：103 个测试文件通过，2029 项通过、1 项因缺少私人语料跳过；覆盖工程读写、编辑、撤销、MIDI／NBS 互通、混音和效果事件。
- 20 种默认采样逐一匹配官方 Java 26.3 的声音事件、资源路径、字节长度和 SHA-1／SHA-256；版本元数据、索引和声音定义也分别校验。解码前使用原始字节，保留各采样振幅，不做响度归一化或音量补偿。
- 使用相同 FFmpeg 解码设置比较上一版 OpenNBS 采样与官方文件，旧钢琴文件峰值约低 4.24 dB，方波约低 2.29 dB。该结果是单文件 PCM 峰值比较，不代表感知响度或游戏整条输出链路一致。
- Windows 安装版已实际安装并确认版本、程序启动、默认播放、诊断包导出及程序内容一致。卸载检查通过，未要求删除用户数据。下载页提供安装版、便携版与 SHA-256 校验值。
- 分发检查通过：程序版本与必要许可齐全，不含源码映射、开发目录路径、私人工程、游戏贴图和客户端文件。音频文件仅允许默认采样清单中的 20 项，并逐一核对哈希与来源说明。
- 缺少资源回归：受控返回空游戏实例列表、阻止 HTTP(S)、拒绝游戏资源加载和原生渲染请求。旧版 0.1.55 在该场景报缺少采样；0.1.58 的实际生产程序加载 20 种不同乐器，20 条对应轨道与总输出均测得非零电平；安装后程序也通过默认播放和日志导出检查。该检查证明软件音频链路产生信号，不代表特定用户的扬声器、系统音量或设备已经验证。
- 诊断导出通过实际主程序菜单处理链路，控制文件选择器结果完成正常导出、两阶段取消、界面崩溃后导出和日志目录不可写时的内存导出。检查导出包及原始日志，测试中的个人路径、文件名、工程标题与描述均未出现。
- 日志单元测试覆盖字段白名单、错误脱敏、文件轮换、过期记录、并发读写、限流与独立异常记录。导出包不包含工程、音符事件、采样或环境变量，测试不代表能够识别任意错误文本中的所有个人信息。

0.1.57 曾完成 MIDI 原始字节导出、五次工程读回、启动／二次打开、恢复与关闭保存，以及便携版真实菜单导出检查；这些既有工作流本版未修改，上述历史验收不计为 0.1.58 的新实测。

当前 Windows 安装包未做数字签名。声音处理有版本与设备边界，数学测试和同库比对不代表所有游戏场景等价。macOS 尚未完成同等实际验收。

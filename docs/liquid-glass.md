# Liquid Glass 浮层

在“设置 → 外观”中开启 **Liquid Glass · 实验**。默认关闭，仅保存在当前设备；不会写入工程或改变音频计算设备。菜单、Logic 右键菜单、顶部图标按钮提示和底部状态消息共享光学层，时间轴、钢琴卷帘、音域提示、波形、主工具栏、侧栏与弹窗正文保持原有绘制。

“玻璃渲染 → 纯色”关闭折射成本。自动模式在系统减少动态、减少透明度、高对比度、缺少背景滤镜，或浏览器报告至多 2 个逻辑处理器/至多 4 GiB 内存时使用纯色。未报告的硬件参数不视作零。关闭效果会清理贴图、SVG 定义、观察器与装饰层，并恢复原生按钮提示。

## 上游与移植

- 官方实验预发布：[v3.12.0-beta.6](https://github.com/OpenNBS/NoteBlockStudio/releases/tag/v3.12.0-beta.6)，commit `5f57b1ac2f9d0e09730f5f048a866cb0a3fb3602`。
- 引入提交：[5a45f2a9853faa07a1d1613810900160b03ea75f](https://github.com/OpenNBS/NoteBlockStudio/commit/5a45f2a9853faa07a1d1613810900160b03ea75f)，GameMaker GML + GLSL；并非 Apple 原生 API。上游仅 Fluent + Transparency effects 下的菜单、提示、消息使用此效果。
- 读取并保留了实际 MIT 许可，Copyright (c) 2026 OpenNBS。原文件与适配说明在 `third_party/noteblockstudio-glass/`；既有 Shu Ding 的 MIT 署名同时保留，打包清单包含两套许可。
- `glass-material.ts` 直接移植 shader 的四阶连续圆角距离/法线、内外双折射带与薄边反向折射公式，使用原 menu 参数；`LiquidGlassTheme.tsx` 复用既有生命周期管理，把有符号位移编码为 RG 贴图交给 SVG `feDisplacementMap`。
- Chromium 的 `backdrop-filter: url(...)` 采样当前应用中浮层后方的实时 DOM 像素；文字、图标、菜单输入目标独立绘制。没有桌面截屏、其他应用采样、系统录屏权限或截图轮询。
- CSS 提供 4px 背景模糊、暗色 tint、方向高光、边缘阴影与连续圆角裁切。Chromium 不支持连续圆角时按普通圆角裁切。

这属于真实背景折射的 Web 适配，未移植上游逐 RGB 色散、自适应逐像素 tint、GameMaker surface 池与 13tap Gaussian shader。没有声称与完整 GLSL 渲染逐像素一致；不引入原生渲染库或额外依赖。

## 性能与验证

贴图在浮层创建/尺寸改变时生成，最多 96,000 像素/张，缓存最多 24 个尺寸；播放和鼠标移动不触发逐帧贴图生成。滤镜运行在 Chromium 合成管线，音频继续使用现有 CPU 默认策略。

`node scripts/smoke-liquid-glass.mjs` 在全新配置、隐藏窗口中验证真实菜单和提示、Logic 右键焦点、播放、最小窗口/125% 缩放、关闭清理与各系统回退。生成的应用内条纹夹具对比无位移/有位移、改变背景后的截图，检测边缘发生像素位移而中心基本不变。该夹具只用于验证，没有进入产品界面。平台现场验收范围为 Windows Electron；macOS/Linux 需要各自实机验收。

# 双脊鱼骨 · 只读布局预览

**入口**：选一条音符轨，在检查器展开「Delay 回声」→「鱼骨布局预览…」。即使 Delay 已旁路，也能查看「验证短谱」。Esc 回到入口。现有逐声预览、播放、普通 NBS/MIDI 导出与 NBSX 文件格式均不改变。

## 怎么看

- 「当前轨」只看一个真实起音，不为整曲背书。优先使用当前轨选中的原音；否则取当前片段（无片段时为当前轨）第一个有效起音。裁剪、循环与多片段卷帘按工程中的发生位置计算。没有有效音符时显示原因，不偷换成示例。
- 改变轨道或实际 Delay 参数后，再次打开即可看新结果。对话框不会回写工程，不启动试听。仅在有干声声像时提供一次性的「只按方向偏一格」；它不影响湿声。
- 时间以这次原音为 0。俯视图横轴是从主脊**出线**的时刻，不是音符盒发声的时刻。左右鱼刺的长度表示距离。点音符盒或在右侧按 ↑↓ / Home / End 查看时序。实际触发红石刻 = 主脊 + 相位 + 续接；入口另加 2 游戏刻。
- 右表给出「目标力度 → 距离估算」。上条是目标，下条是模型值。目标来自原音力度 × 轨道音量 × Delay 反馈与包络。音符高度为零时，按力度选取最接近的可用高度；已有非零高度则不覆盖。听者假设沿 X 轴跟随每次起音、朝东，采用 Java 1.19.4 原版衰减距离模型；估算不是实测音量或声像角度。
- 「不能完整放置」时只画候选支路、保留未放置声部并给出原因。没有部分投影、自动移调、偷改回声时间或增加轨道。居中湿声没有独立耦合；「跟随原音」不等于独立左右，不能直接套干声声像。

## 试用工程

运行 `node scripts/create-fishbone-example.mjs example.nbsx` 生成一个新的独立工程，不覆盖已存在的文件。依次点三轨查看「独立 · 左右」「独立 · 右左」「居中起音拒绝」。它与预览内的「晚风」为两份不同样例。

## 证据与边界

物理模型取自独立投影原型 `9213632ff1ec9ed8e7ffadc8f9dcf282bb79b238` 的核心和方块构建器，切换为浏览器 ESM，不包含文件写入器、Node 依赖或游戏启动代码。验证短谱使用原始相对回声；真实音符通过现有 `previewDelayTaps` 得到每次回声的准确目标和左右顺序，再交给**相同的几何求解与完整构建**。节拍模式按工程速度图分段换算，毫秒模式不受速度图改变。

- 冻结投影 `NeoNBS-Fishbone-1.19.4.litematic` SHA256 `3f31094dd69f59a7613d40756ef2b821e7be08ef121237b7dfcfdadf01e655f1`。4 原音 + 16 回声，8 条长支路需要中继；868 个非空气方块，Java 1.19.4 开发版 GameTest 放置后真实发声事件连续两轮 40/40 一致。不是插件导入或耳听验收。
- 当前预览重建了相同短谱的有序方块及其朝向状态、20 声坐标和准确时序；`tests/fishbone-preview.test.ts` 独立锁定这两份 SHA256。其他输入的「单音可排布」仅表示通过构建器检查，不表示已在游戏内验证。
- 范围：竖琴（harp）、吉他（guitar）、方波（bit）原版音色和 0–24 半音，不接受换样、微调或鼓组宏。主脊要求双侧都出现；实际输入仅检查 1 个原音，最多 32 声回声，≤11.5 秒，100 ms 时间格；干声高度 0–9 格。超出 3.5 个百分点的力度误差整笔拒绝。
- 不含整曲布线、落盘投影、听感校准或新增工程字段。现有按层导出回声仍是独立功能。

## 验证

```
node node_modules/typescript/bin/tsc --noEmit
node node_modules/vitest/vitest.mjs run tests/fishbone-preview.test.ts tests/delay tests/app-delay-audition.test.ts tests/nbs-echo-layers.test.ts tests/number-draft-recording.test.ts
node node_modules/vite/bin/vite.js build
node scripts/build-electron.mjs
node scripts/smoke-fishbone-preview.mjs
node scripts/smoke-fishbone-example.mjs
```

桌面夹具使用临时工程和隔离配置。验证 24 轨实际打开、选音、切轨、改声像、拒绝场景、撤销、保存重开、MIDI 与 NBS 逐字节一致，以及三轨可打开实例。环境变量 `NEONBS_QA_FISHBONE_ROOT` 可选择已有截图目录。

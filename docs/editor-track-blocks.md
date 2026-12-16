# 编曲区：多选与同级轨道整理

在轨道头上用 Ctrl（Mac 为 Command）逐个增减，Shift 连选。保持多选时，点某条轨道的编号能切换当前轨道，不会清空其余高亮。

- 在已选轨道中拖动任一条，或将焦点放在轨道头后按 ↑ / ↓，选中的同级轨道按**原显示顺序**成块移动。未选中的轨道仍可单独拖动。一次移动可一步撤销。
- Shift + 滚轮只在轨道头生效。短时间连续滚动会锁定最初指向的轨道，避免挪动后抓错下一条。松开 Shift 可切换目标。
- 支持未分组的顶层轨道、同一个组内的多条子轨。跨组混选不移动；移动整个组请拖文件夹标题。锁定只保护内容与混音，不阻止轨道排序。筛选时禁用重排。
- 右击轨道头选择本轨或当前多轨的全部 MIDI 片段。设有循环范围时，也可以只选**完全落在范围内**的片段。不会截断跨界片段；锁定、折叠隐藏及音频轨不参与 MIDI 选区。
- Ctrl / Command 点按片段可增减选择，按住从 MIDI 片段上拖动仍会框选；Shift 拖动空白处可追加框选。原有 Shift 点选不变。

使用当前构建执行 `node scripts/smoke-track-block-editing.mjs`。脚本使用独立临时配置、24 条合成轨道，从桌面入口所用的 Electron 构建验收，重开 NBSX 并分别解码标准 MIDI 和 NBS v5。

交互对照：[Apple · 选择轨道](https://support.apple.com/en-bh/guide/logicpro/lgcp66ed91bd/mac)、[选择片段](https://support.apple.com/en-mide/guide/logicpro/lgcpf7c0e62a/10.7/mac/11.0)、[调整轨序](https://support.apple.com/en-ge/guide/logicpro/lgcpc84d96bd/10.7/mac/11.0)。Shift + 滚轮、跨层级保护和片段右键范围按 NeoNBS 自身工作流设计。

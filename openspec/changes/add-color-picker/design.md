# Design

## Context

`src/renderer/src/components/ColorStrip.tsx` 只渲染取色器(SV 方块、色相条、hex 输入、
H/S/V/R/G/B 读数),`stripColor` 是唯一的筛选入口,匹配规则在 `data/query.ts` 的
`paletteHasColor()`。

## Goals / Non-Goals

**Goals:**

- 取色器读数、hex 输入、指针位置与筛选值始终指向同一个颜色。
- 拖动、手输即时生效,匹配规则沿用现有近似匹配。
- 不引入依赖,不改动数据库。

**Non-Goals:**

- 预设色板、历史颜色、HSV/RGB 通道的逐通道输入(读数是只读的)。
- 展示当前视图的占比色块或百分比(用户已要求删除)。
- 改变 `paletteHasColor` 的近似匹配阈值与规则。

## Decisions

### 1. 颜色换算独立成 `data/color-picker.ts` 纯函数

hex / RGB / HSV 的往返放在渲染层纯函数里,便于单测。
**H 用 0-360 度,S/V 用 0-255**,与图一面板读数(H 228、S 130、V 225)同一量纲;
H、S、V 都按整数显示,但 `rgbToHsv` 内部**不取整**。

原因:`rgbToHsv` 里提前取整会让 `hex → hsv → hex` 往返漂 1 个色阶
(实测 `#3CDDCE` 变 `#3CDDCD`),手输或回显 hex 时预览与读数会和输入对不上。

### 2. 面板显示的 hex 单独存一份,不从 hsv 每帧反推

`shownHex` 与 `hsv` 并列维护,面板预览、输入框、读数都用 `shownHex`,指针位置用 `hsv`。

### 3. 取色器指针用 pointer capture

SV 方块与色相条在 `pointerdown` 后 `setPointerCapture`,`pointermove` 挂在捕获目标上,
拖出面板边界仍继续更新;`pointerup`/`pointercancel` 统一收尾。
筛选写入放在事件回调里,不放进 `setState` 的 updater——StrictMode 双调用 updater,
在里面调 `setStripColor` 会把副作用执行两遍。

### 4. 色相条用 linear-gradient,不复用 `--grad-rainbow`

`--grad-rainbow` 是 conic 色轮,压进 184×12 的横条后只剩中心附近一小段,
渲染出来是橙→黄而不是完整色相,所以色相条单独写 linear 渐变。

### 5. 删除占比色块,保留透明像素过滤

占比色块网格、百分比、点选逻辑与 `aggregatePalette`/`readableInk` 全部删除;
`extractPaletteFromImage` 保留 `ensureAlpha()` 后只把 alpha ≥ 128 的像素交给 k-means,
全透明图片返回空 palette,避免透明背景被抽成黑色混进颜色筛选数据。

## Risks

- 拖动 SV/色相每帧都 `setStripColor`,大库下 `queryAssets` 会重算。
  现有 `queryAssets` 带 32 项缓存、`Grid` 已按列宽走 `useDeferredValue`;
  本次沿用这一口径,未额外节流。若后续出现卡顿,优先在拖动帧上合并更新。

## Alternatives considered

- **保留占比色块网格**:用户最终要求删除,未保留。
- **只读数不响应拖动**:拖动不写入筛选会让取色器与网格脱节,未采用。

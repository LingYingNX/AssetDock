# Proposal

## Why

筛选条已有的「颜色构造」浮层此前列出当前视图提取的占比色块。用户最终要求删掉占比色块与百分比,只保留 Billfish 同款取色器:SV 方块、色相条、hex 输入、H/S/V 与 R/G/B 读数,拖动或手输即筛选。

## What Changes

- 颜色构造浮层只保留取色器:SV 方块(横轴饱和度、纵轴明度)、色相条、
  hex 输入与色块预览、H/S/V/R/G/B 只读读数。
- 拖动 SV 方块或色相条、在 hex 输入框回车/失焦都即时写入现有 `stripColor`,
  沿用 `paletteHasColor` 的近似匹配(色相差 ≤ 22°、亮度差 < 0.45,低饱和按灰/黑处理),
  网格计数实时联动;存在筛选值时显示「清除颜色筛选」。
- 删除占比色块网格、百分比、色块点选逻辑及其聚合函数、墨色选择函数与样式。
- 保留库内主色提取的透明像素过滤(alpha < 128 不参与聚类),避免透明背景被抽成黑色。

## Capabilities

### Modified Capabilities

- `palette`:颜色构造浮层改为纯取色器,移除占比色块网格与百分比;主色提取跳过透明像素。

## Impact

- 渲染层:`data/color-picker.ts` 纯换算(hex/rgb/hsv 往返、hex 归一化)、
  `components/ColorStrip.tsx` 重构为取色器、`styles/content.css` 取色器样式;
  删除 `data/query.ts` 的 `aggregatePalette` 与 `color-picker.ts` 的 `readableInk`。
- 主进程:`src/main/services/palette.ts` 的 `extractPaletteFromImage` 改为
  `ensureAlpha` 后只聚类不透明像素。
- 无数据库改动、无新依赖。
- 验证:`tests/colorPicker.test.ts` 覆盖换算与往返;`tests/palette.test.ts`
  覆盖透明背景与全透明图片;隔离 userData 实例经 CDP 驱动 SV/色相拖动、hex 输入、
  清除筛选,并确认面板不再出现占比色块。

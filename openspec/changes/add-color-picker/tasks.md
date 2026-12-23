# Tasks

## 1. 取色器换算与样式

- [x] 1.1 新增 `src/renderer/src/data/color-picker.ts`:hex/RGB/HSV 换算与往返、
      hex 归一化;运行 `npm run test -- tests/colorPicker.test.ts` 验证读数口径、
      往返不漂色阶与六个色相区间
- [x] 1.2 在 `src/renderer/src/styles/content.css` 增加取色器样式(SV 方块、色相条、
      hex 输入行、读数两列),色相条用 linear 渐变;运行 `npm run typecheck` 验证渲染层类型

## 2. 面板

- [x] 2.1 重构 `src/renderer/src/components/ColorStrip.tsx`:只保留取色器(SV 方块、
      色相条、hex 输入与预览、H/S/V/R/G/B 只读读数);删除占比色块网格、百分比、
      色块点选与「无颜色数据」空态
- [x] 2.2 SV 方块与色相条用 pointer capture 拖动,拖动实时写 `stripColor`;
      在隔离 userData 实例经 CDP 断言拖动后读数、hex、卡片计数联动
- [x] 2.3 hex 输入回车/失焦写入筛选,非法值回退显示;存在筛选值时显示
      「清除颜色筛选」按钮,点击取消筛选
- [x] 2.4 打开浮层时以当前 `stripColor` 为初值,没有筛选色落到默认蓝;
      展开期间拖动取色器不被回写
- [x] 2.5 删除 `aggregatePalette`、`readableInk`、对应测试与色块样式,保留
      `paletteHasColor` 与透明像素过滤

## 3. 验证

- [x] 3.1 运行 `npm run typecheck`(node + web 两侧)通过
- [x] 3.2 运行 `npm run test` 全绿,`tests/colorPicker.test.ts` 通过
- [x] 3.3 运行 `npm run build` 通过
- [x] 3.4 隔离 userData + CDP 实测:面板 334×224、只有取色器与 6 个读数,
      `.color-grid`/`.cs`/空态均为 0;拖色相到最左筛到 1 张并出现「清除颜色筛选」,
      输入 `#00ff00` 筛到 1 张;点清除恢复 7 张、按钮消失

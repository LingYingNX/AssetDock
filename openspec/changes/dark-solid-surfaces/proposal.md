# Proposal

## Why

夜间主题下面板叠在深色内容上做半透明模糊,文字对比被底色和滚动内容拉扯;用户明确要求
夜间不显示毛玻璃,筛选条这一栏尤其明显。玻璃质感保留给浅色主题。

## What Changes

- 夜间主题下,标题栏 / 筛选条 / 侧栏 / 检查器 / 菜单 / 提示条 / 确认框 / 列表吸顶表头
  改用实色 `#1B2430`(检查器 `#161E2A`),SHALL NOT 使用 `backdrop-filter`。
- 浅色主题与 frosted / acrylic 主题的玻璃配方保持不变。

## Capabilities

### Modified Capabilities

- `glass-theme`:玻璃面板配方增加夜间实色例外,并明确夜间不挂折射滤镜。

## Impact

- 仅渲染层样式:`styles/glass.css`、`styles/app.css`、`styles/grid.css`。
- 无主进程、数据库、依赖改动。
- 验证:隔离 userData 实例用 CDP 读取夜间筛选条与菜单的计算样式(均为
  `rgb(27,36,48)` 且 `backdrop-filter: none`),并截图核对。

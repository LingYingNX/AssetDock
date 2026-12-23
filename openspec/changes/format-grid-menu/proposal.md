# Proposal

## Why

筛选条的「格式」下拉此前是单列列表、单选且点选即关。用户要求:格式下拉改成网格面板;点选格式后菜单保持打开、鼠标移到别处再消失;分组行不要高亮、只做折叠不参与筛选、点击不要抖动;再次点击已选格式取消筛选;Ctrl 点击可在选中与未选中之间切换(加选或减选);Shift 按 Windows 惯例做区间加选(从锚点到目标之间全部加入,而不是只加点击的那一个);选中不要额外把边框加粗。

## What Changes

- 格式筛选下拉改为网格面板:格式选项等宽排成 4 列网格单元;「全部格式」与分组行独占整行。
- 分组行是单个折叠按钮:点击只展开/收起该组,不筛选、不选中;悬停与选中均不高亮;取消全局按压缩放/抖动反馈。
- 格式筛选改为多选:`Filters.format: string` 改为 `formats: string[]`(空数组=全部格式)。
- 单击任一格式把选中收敛为只含该格式(多选时单击已选格式不移除它);唯一选中项再点一次取消并恢复全部格式;Ctrl+点击切换(未选则加选、已选则减选);Shift+点击用锚点到目标按显示顺序的区间替换选中(可跨分组),Ctrl+Shift 把区间并入选中,锚点缺失时退化为单击;「全部格式」清空选中。
- 选中态只用底色与文字色区分,去掉额外的 1px 内描边与 2px 焦点描边(键盘焦点改用底色提示)。
- 点选任一格式后菜单保持打开,筛选即时生效;指针移出面板(或触发按钮)、点击面板外、按 Esc 关闭。
- 其它筛选下拉(形状/尺寸/评分/标签)、视图下拉保持原样。

## Capabilities

### Modified Capabilities

- `asset-browser`:格式筛选下拉改为网格面板与多选,Shift 区间加选,分组行只折叠不高亮,点选后保持打开、指针移开关闭。

## Impact

- `src/renderer/src/data/filter-menu.ts`:`formatMenuGroups` 接受多选集合;`nextFormatSelection` 支持锚点与显示顺序的 Shift 区间加选。
- `src/renderer/src/data/query.ts`:`Filters.formats: string[]`、`matchFilters` 改为任一命中;移除旧单值别名映射。
- `src/renderer/src/data/empty-state.ts`、`src/renderer/src/store/ui.ts`:适配 `formats` 并新增 `setFormats`。
- `src/renderer/src/components/Dropdown.tsx`:网格分支支持显式 `selected`、多选 `menuitemcheckbox`、`onPick` 带鼠标事件;分组行为折叠按钮。
- `src/renderer/src/components/FilterBar.tsx`、`src/renderer/src/styles/menu.css`:格式下拉多选与锚点逻辑、分组行样式。
- 验证:`npm run typecheck`、`npm run test`、`npm run build`;`tests/filterBar.test.ts`、`tests/query.test.ts` 新增多选用例;隔离 userData + CDP 真实鼠标事件验证。

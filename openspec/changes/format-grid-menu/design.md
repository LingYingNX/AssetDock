# Design

## Context

筛选条的筛选下拉共用 `Dropdown` 组件:`FilterBar` 负责悬停展开与 180ms 延迟关闭,`Dropdown` 负责定位、外部点击/Esc 关闭与点选行为。格式下拉项由 `formatMenuGroups()` 生成;前几轮已改成 4 列网格、点选不关、分组只做折叠与 Shift 区间加选。用户最新要求:分组点击不要抖动交互,Ctrl 既能加选也能减选,选中不要额外把边框加粗。

## Goals / Non-Goals

**Goals:**

- 格式筛选多选:再次点击取消、Ctrl 减选、Shift 从锚点到目标区间加选。
- 分组行只折叠/展开,不筛选、不选中、不高亮。
- 点选后菜单保持打开;指针移开即关闭;其它下拉行为不变。

**Non-Goals:**

- 不改格式注册表、分组顺序与 `paletteHasColor` 等其它筛选。
- 不改其它筛选下拉与视图下拉的布局或关闭方式。

## Decisions

### 1. 多选数据模型:`Filters.formats: string[]`

`Filters.format: string` 改为 `formats: string[]`,空数组表示全部格式;`matchFilters` 改为 `formats.length === 0 || formats.includes(a.format)`。旧单值别名映射(`photo`/`psd-ai` 等)随单值字段一起移除。`uiPrefs` 不持久化 `filters`,无需迁移。store 新增 `setFormats(formats)`(去重后走 `applyViewChange`),`setFilter` 的键排除 `formats`。

### 2. 选中集合算法:`nextFormatSelection(current, target, mods)`

纯函数放在 `data/filter-menu.ts`,便于单测:

- `shift`:用 `mods.anchor` 与 `mods.order`(当前网格按显示顺序排列的格式,可跨分组)定位锚点与目标的下标,得到区间;不带 Ctrl 时用区间替换当前集合(Windows 资源管理器语义),带 Ctrl 时把区间并入当前集合;锚点缺失或不在顺序里时退化成单击。
- `ctrl`(或 Meta):对 `target` 逐个切换——已在集合里则移除(减选),不在则加入(加选)。
- 单击:当前集合恰好等于 `target` → 清空(唯一选中项再点一次取消);否则用 `target` 替换当前集合(多选时单击已选项收敛为只含它)。

`FilterBar.pickFormat` 用 `formatAnchor` ref 保存锚点:单击或 Ctrl 点击后锚点=被点格式;Shift 点击不移动锚点;Shift 点击与锚点相同的格式为无操作;点「全部格式」清空锚点与选中集合。`order` 取 `formatGroups.filter(open).flatMap(group.formats)`。

### 3. 分组行只折叠、不高亮

网格分支中分组项渲染为单个 `.fmt-fold` 按钮(整行,`onToggleGroup`),不调用 `pick`;CSS 覆盖 `.menu button:hover` 的背景/颜色与 `.menu button:hover .ic`,悬停时保持透明背景、`--t2` 文字与 `--t3` 箭头;并覆盖全局 `button:active{transform:scale(.97);opacity:.9}` 为 `transform:none;opacity:1`,点击分组行不再缩放回弹。

### 4. Dropdown 网格多选接口

`MenuItem` 新增 `selected?: boolean`(网格分支 `on = it.selected ?? it.id === value`);`onPick(id, event?)` 透传 `React.MouseEvent`,供 `FilterBar.pickFormat` 读取 `shiftKey`/`ctrlKey`/`metaKey`。网格选项角色为 `menuitemcheckbox`。`stayOpenOnPick` 保持点选不关;面板 `onPointerLeave` 立即 `setOpenMenu(null)`。

### 5. 选中不加粗边框

`.fmt-opt.on` 只保留 `background:var(--acc-soft); color:var(--acc2)`,去掉原先的 `box-shadow:inset 0 0 0 1px var(--acc-line)`;`.fmt-opt:focus-visible` 覆盖全局 2px `outline`,改用 `--bg3` 底色提示键盘焦点,选中项聚焦时保持 `--acc-soft` 底色。

## Risks

- 锚点指向的格式若因分组折叠而从显示顺序消失,Shift 点击会退化为单击(不产生区间)。
- 连续点选会多次走 `applyViewChange` 重新查询;与单次切换同一路径,未额外节流。

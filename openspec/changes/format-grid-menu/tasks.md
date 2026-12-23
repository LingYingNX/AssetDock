# Tasks

## 1. 网格面板

- [x] 1.1 `Dropdown.tsx` 增加 `grid` / `stayOpenOnPick` 可选属性与网格渲染分支,`pick()` 在 `stayOpenOnPick` 为真时不关闭菜单
- [x] 1.2 `FilterBar.tsx` 的「全部格式」加 `wide`,格式下拉使用网格与点选不关
- [x] 1.3 `menu.css` 新增 `.format-menu` 网格面板样式(4 列、整行标题/全部格式、选中态)

## 2. 多选与分组

- [x] 2.1 `Filters.format: string` 改为 `formats: string[]`;`matchFilters`、`empty-state.ts`、store `setFormats`、`formatMenuGroups` 多选适配
- [x] 2.2 `filter-menu.ts` 的 `nextFormatSelection`:单击替换/再次点击取消、Ctrl 减选;Shift 用锚点 + 显示顺序做 Windows 式区间加选;`tests/filterBar.test.ts` 覆盖
- [x] 2.3 分组行改为单个 `.fmt-fold` 折叠按钮:只展开/收起,不筛选、不选中、悬停不高亮
- [x] 2.4 `Dropdown` 网格分支支持 `selected`、`menuitemcheckbox`、`onPick` 透传鼠标事件;`FilterBar.pickFormat` 用 `formatAnchor` ref 维护锚点并处理 `all` / 格式与修饰键

## 3. 验证

- [x] 3.1 `npm run typecheck` 通过;`tests/filterBar.test.ts`、`tests/query.test.ts`、`tests/emptyState.test.ts` 通过
- [x] 3.2 完整 `npm run test`(91 个文件全过)与 `npm run build` 通过
- [x] 3.3 隔离 userData + CDP 真实鼠标事件实测:分组行只剩 `.fmt-fold`(无 `.fmt-group`),
      悬停背景 `rgba(0,0,0,0)` 且文字色不变,点击只折叠/展开、选中集合不变;
      点 JPG 得 1 张,Shift 点 GIF 得 JPG/PNG/WEBP/GIF 四者(5 张),再 Shift 点 TIFF 得整组
      图片格式(7 张);Ctrl 点 JPG 后只剩 PNG(2 张);TIFF 后 Shift 点 CSS 得 TIFF+CSS(2 张);
      点「全部格式」后无锚点 Shift 点 PNG 只选 PNG;指针移出面板后关闭

## 4. 交互收尾

- [x] 4.1 `.fmt-fold:active{transform:none;opacity:1}`:去掉点击分组行的全局按压缩放/抖动
- [x] 4.2 `nextFormatSelection` 的 Ctrl 分支改为切换:未选中则加选,已选中则减选;`tests/filterBar.test.ts` 补 Ctrl 加选用例
- [x] 4.3 `.fmt-opt.on` 去掉 `box-shadow` 内描边;`.fmt-opt:focus-visible` 不再画 2px 描边,改用底色提示
- [x] 4.4 重跑 `npm run typecheck`、`npm run test`(91 个文件全过)、`npm run build`;
      CDP 实测:Ctrl 点 JPG 移除(PNG 2 张)、再 Ctrl 点 JPG 加回(JPG+PNG 3 张)、
      Ctrl 点 PNG 移除(只剩 JPG 1 张);选中单元 `box-shadow:none`、`outline-style:none`;
      Tab 聚焦到「全部格式」时 `:focus-visible` 为真但 `outline-style:none`、`box-shadow:none`;
      分组按钮 `:active` 时 `transform:none`、`opacity:1`,点击仍只折叠不筛选

## 5. 对齐 Windows 资源管理器选择语义

- [x] 5.1 单击:选中集合恰好等于目标才清空;否则替换为只含目标(多选时单击已选项收敛为单选,不再移除)
- [x] 5.2 Shift:用锚点到目标的区间替换选中;Ctrl+Shift 把区间并入选中;`FilterBar.pickFormat` 把 `ctrl` 一并传给 Shift 分支
- [x] 5.3 `tests/filterBar.test.ts` 更新:多选单击 JPG 只剩 JPG;Shift 替换(MP4 不再保留);Ctrl+Shift 加选区间;Ctrl 切换加/减选
- [x] 5.4 重跑 `npm run typecheck`、`npm run test`(91 个文件全过)、`npm run build`;
      CDP 实测:JPG+PNG+…多选时单击 JPG 只剩 JPG(1 张),唯一选中 JPG 再点恢复全部(11 张);
      Ctrl 点 PNG 后锚点 PNG,Shift 点 SVG 得 PNG/WEBP/GIF/SVG(5 张,替换掉 JPG);
      Ctrl+Shift 点 TIFF 时 JPG 保留并并入 PNG..TIFF(7 张);Ctrl 点 JPG 移除(6 张)、
      再 Ctrl 点 JPG 加回(7 张);指针移出面板后关闭

## 6. 格式单元点击动画

- [x] 6.1 `menu.css` 对 `.fmt-opt:active` 覆盖全局 `button:active` 的 `scale(.97)` 与透明度变化为 `transform:none;opacity:1`
- [x] 6.2 重跑 `npm run typecheck`、`npm run build`;CDP 实测鼠标按下 JPG 单元时 `:active` 为真、`transform:none`、`opacity:1`,松开后选择正常

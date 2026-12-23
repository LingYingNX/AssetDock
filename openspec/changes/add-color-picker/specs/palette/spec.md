# Spec Delta

## MODIFIED Requirements

### Requirement: 筛选数据源切换

颜色构造浮层 SHALL 改读库内 palette;无 palette 的素材不参与颜色筛选结果;颜色构造浮层 SHALL 只提供取色器(SV 方块、色相条、hex 输入与色块预览、H/S/V/R/G/B 只读读数),SHALL NOT 展示占比色块网格或百分比。

拖动 SV 方块或色相条、在 hex 输入框回车或失焦,都 SHALL 立即写入筛选值 `stripColor`;匹配沿用 `paletteHasColor`(色相差 ≤ 22°、亮度差 < 0.45,低饱和按灰/黑处理),网格计数实时联动。存在筛选值时浮层 SHALL 显示「清除颜色筛选」按钮,点击后取消颜色筛选、网格恢复全量。

#### Scenario: 点色筛选真实数据

- **WHEN** 用户用取色器选定一个颜色(拖动色相条、SV 方块或输入 hex)
- **THEN** 结果为库内 palette 含该色系的素材,计数实时联动

#### Scenario: 拖动取色器即筛选

- **WHEN** 用户拖动 SV 方块或色相条
- **THEN** 网格按新颜色实时过滤,读数、hex 输入与指针位置同步更新

#### Scenario: 手输十六进制

- **WHEN** 用户在 hex 输入框输入合法十六进制并按回车或失焦
- **THEN** 筛选值更新为该颜色;输入非法时面板保留原显示,不写入筛选

#### Scenario: 清除颜色筛选

- **WHEN** 浮层已有筛选值,用户点击「清除颜色筛选」
- **THEN** 颜色筛选被取消,网格恢复全量显示

#### Scenario: 不展示占比色块

- **WHEN** 用户打开颜色构造浮层
- **THEN** 面板只显示取色器与读数(有筛选时另有清除按钮),不出现占比色块网格或百分比

### Requirement: 提取算法

图片素材 SHALL 由库内原文件缩至 64px 后在 Worker 线程执行 k-means 聚类(5 色,含占比,取整为 hex),随入库或主色补齐写入素材记录;透明像素(alpha < 128)SHALL NOT 参与聚类;全透明图片、非图片素材与提取失败者 palette 为空。

#### Scenario: 提取结果入库

- **WHEN** 扫描含图片的库完成且主色补齐结束
- **THEN** 每张图片素材的 palette 含不超过 5 个 hex 与占比,之和约 100%

#### Scenario: 透明背景不产生黑色主色

- **WHEN** 图片为透明背景的 SVG/PNG,不透明区域为单一彩色
- **THEN** palette 主色为该彩色,不出现透明区域的 #000000

#### Scenario: 全透明图片无主色

- **WHEN** 图片所有像素的 alpha 都低于 128
- **THEN** 该图片 palette 为空

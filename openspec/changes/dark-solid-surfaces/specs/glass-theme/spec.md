# Spec Delta

## MODIFIED Requirements

### Requirement: 玻璃面板配方

浅色主题下,标题栏 / 侧栏 / 检查器 / 筛选条 / 色带 / 菜单 SHALL 使用统一玻璃配方:斜向镜面高光渐变 + 蓝调基底 rgba(219,236,255,.24~.36);backdrop-filter 两条声明依次为 blur 回退版与 url(#liquid-lens) 折射版(顺序不可颠倒);边框为白色玻璃亮边;带上下缘 inset 高光与蓝调投影。素材卡片只使用 blur(18px) saturate(1.7) brightness(1.04),不挂折射滤镜。

夜间主题下,标题栏 / 筛选条 / 侧栏 / 检查器 / 菜单 / 提示条 / 确认框 / 列表吸顶表头 SHALL 使用实色背景(侧栏、筛选条、菜单、提示条为 `#1B2430`,检查器为 `#161E2A`),SHALL NOT 使用 `backdrop-filter`。夜间主题 SHALL NOT 呈现毛玻璃或半透明面板。

#### Scenario: Chromium 折射

- **WHEN** 应用运行于 Chromium 内核(Electron)且主题为浅色
- **THEN** 大面积面板背景经 liquid-lens 滤镜呈现折射扭曲;卡片缩略图滚动流畅无滤镜开销

#### Scenario: 夜间面板为实色

- **WHEN** 主题为夜间,用户查看筛选条、下拉菜单或侧栏
- **THEN** 面板背景为实色 `#1B2430`(`backdrop-filter` 为 none),不透明显示背后内容

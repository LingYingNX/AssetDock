export const THUMB_SIZE = 640
export const THUMB_CACHE_VERSION = 3
/** 3: Tailwind 类 CSS 改用工具类演示骨架，CSS 封面缓存键需跟着变。 */
export const CSS_SHELL_VERSION = 3
/** 3: 字体 SVG 改为字形网格，不再落到 sharp 的坏尺寸占位。 */
export const SVG_THUMB_RENDERER = 3
/**
 * 2:渲染页 CSP 的 connect-src 补上 blob:。GLB 内嵌贴图经 blob: URL 由 fetch 读取,
 *    旧版本全被拦截,封面只剩白模;升级让存量模型封面按新管线重建。
 * 3:等 FBX 内嵌贴图解码完再截图。此前 parse 一返回就通知就绪,封面拍到纯黑模型。
 */
export const MODEL_THUMB_RENDERER = 3
/**
 * 4:HTML 缩略图改为铺满取景(不再套 30px 内边距的白纸卡片)。
 * 5:HTML 缩略图先按内容边界裁掉四周空白再铺满,否则小卡片只占缩略框一小点。
 * 6:裁切容差收紧到 8、内容框改用 cover 铺满,避免卡片被误当成背景整片裁掉。
 * 7:HTML 缩略图改回渲染原文件并允许脚本执行;文档清洗会剥掉脚本,运行时渲染的页面只剩空白。
 * 8:21st 播放器外壳改经 localhost 宿主并开启 autoplay,旧的黑底首帧必须重建。
 * 9:HTML 缩略图隐藏滚动条,去掉截图右侧白边。
 */
export const DOCUMENT_RENDERER_VERSION = 9

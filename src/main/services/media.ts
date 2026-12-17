import { protocol } from 'electron'
import { createReadStream, promises as fsp } from 'node:fs'
import { Readable } from 'node:stream'
import { join, extname } from 'node:path'
import { libScopeDb, realPathWithinRoot, registryLib, libScopeRelease } from './libResolve'
import { inlinePlaceholderSvg, thumbPath, warmThumbInBackground } from './thumbs'
import { send } from '../events'
import { detectFormat } from '../../shared/formats'
import { transcodePath } from './transcode'
import { blendPreviewPath } from './externalPreview'
import { ensureAiPagePreview } from './aiPreview'
import { ensureImagePreview } from './imagePreview'

const MIME: Record<string, string> = {
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp',
  '.gif': 'image/gif', '.svg': 'image/svg+xml', '.psd': 'image/vnd.adobe.photoshop',
  '.ai': 'application/pdf', '.heic': 'image/heic', '.heif': 'image/heic',
  '.avif': 'image/avif', '.tif': 'image/tiff', '.tiff': 'image/tiff',
  '.bmp': 'image/bmp', '.ico': 'image/x-icon', '.tga': 'image/x-tga',
  '.hdr': 'image/vnd.radiance', '.exr': 'image/x-exr',
  '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime',
  '.webm': 'video/webm', '.mkv': 'video/x-matroska', '.avi': 'video/x-msvideo',
  '.flv': 'video/x-flv', '.wmv': 'video/x-ms-wmv', '.mpg': 'video/mpeg',
  '.mpeg': 'video/mpeg', '.ts': 'video/mp2t',
  '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json', '.vrm': 'model/gltf-binary',
  '.fbx': 'application/octet-stream', '.obj': 'text/plain', '.mtl': 'text/plain',
  '.stl': 'model/stl', '.ply': 'application/octet-stream', '.3ds': 'application/octet-stream',
  '.dae': 'model/vnd.collada+xml', '.usdz': 'model/vnd.usdz+zip',
  '.3mf': 'application/vnd.ms-package.3dmanufacturing-3dmodel+xml',
  '.amf': 'application/x-amf', '.vrml': 'model/vrml', '.wrl': 'model/vrml',
  '.blend': 'application/octet-stream', '.c4d': 'application/octet-stream',
  // CSS 素材及其同名预览骨架经协议读取:必须是文本类型,否则 Chromium 会当二进制处理
  '.css': 'text/css', '.html': 'text/html', '.htm': 'text/html', '.txt': 'text/plain',
  '.md': 'text/markdown', '.markdown': 'text/markdown', '.csv': 'text/csv',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.doc': 'application/msword', '.xls': 'application/vnd.ms-excel', '.ppt': 'application/vnd.ms-powerpoint',
  '.rtf': 'application/rtf', '.odt': 'application/vnd.oasis.opendocument.text',
  '.ods': 'application/vnd.oasis.opendocument.spreadsheet',
  '.odp': 'application/vnd.oasis.opendocument.presentation',
  '.wps': 'application/octet-stream', '.et': 'application/octet-stream', '.dps': 'application/octet-stream'
}

const CORS_HEADERS = { 'access-control-allow-origin': '*' }

/**
 * HTML 素材在灯箱里是「原样播放」,脚本必须能跑,但素材库页面不该能发起远程请求。
 * sandbox="allow-scripts" 已经把它隔离出应用上下文,这里再补一层资源策略。
 */
export const HTML_PREVIEW_CSP =
  "default-src 'none'; " +
  "script-src 'unsafe-inline' 'unsafe-eval' https: http: data: blob:; " +
  "style-src 'unsafe-inline' https: http: data:; " +
  "img-src media: data: blob: https: http:; " +
  "font-src data: https: http: media:; " +
  "media-src media: data: blob: https: http:; " +
  "connect-src 'none'; " +
  "frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'"

/** 扩展名 → MIME;未知扩展名按二进制流处理(纯函数,便于测试) */
export function mimeForExtension(ext: string): string {
  return MIME[ext.toLowerCase()] ?? 'application/octet-stream'
}

/**
 * 解析 HTTP Range 头为流式读取的 [start, end](含端)。
 * 返回 null 表示区间不可满足,由协议层转成 416。
 */
export function parseRangeHeader(range: string, total: number): { start: number; end: number } | null {
  if (!Number.isSafeInteger(total) || total <= 0) return null
  const m = /^bytes=(\d*)-(\d*)$/.exec(range.trim())
  if (!m || (m[1] === '' && m[2] === '')) return null

  if (m[1] === '') {
    const suffix = Number(m[2])
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return null
    return { start: Math.max(0, total - suffix), end: total - 1 }
  }

  const start = Number(m[1])
  const end = m[2] === '' ? total - 1 : Number(m[2])
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start >= total || end < start) return null
  return { start, end: Math.min(end, total - 1) }
}

/** 缩略图缓存参数只接受内容指纹,不能把任意字符串拼进缓存路径。 */
export function isValidThumbFingerprint(value: string): boolean {
  return /^[0-9a-f]{20}$/i.test(value)
}

/** 素材库的隐藏/内部路径不允许经 media:// 暴露给预览页。 */
export function isPrivateMediaPath(rel: string): boolean {
  return rel.split(/[\\/]/).some((part) => part === '..' || part.startsWith('.') || part.startsWith('~$'))
}

/**
 * media:// 的 host 是库 id。standard 模式下 WHATWG URL 会把纯数字 host
 * 规范成 IPv4(media://1/ → 0.0.0.1),这里把两种形式都还原成库 id。
 */
export function hostToLibId(host: string): number {
  if (/^\d+$/.test(host)) return Number(host)
  const parts = host.split('.').map(Number)
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return NaN
  return parts.reduce((acc, n) => acc * 256 + n, 0)
}

/**
 * media:// 请求来源校验(S0-1)。只放行应用自身发起的请求:
 *  1. 生产环境主文档（file://）
 *  2. dev server 主文档（http://localhost:5173）
 *  3. Electron 内部 origin（app://、about: 等,理论上不出现,保守放行）
 * 外部 http/https 页面自带的 origin 会被拒绝；只有生产 file:// 主文档
 * 因 Chromium 清空 Referer 而走显式空 referrer 例外。
 * 纯函数,便于单测。Chromium 从 file:// 主文档请求自定义协议时会刻意清空
 * Referer，因此生产构建需显式允许空 referrer；dev server 仍要求精确 origin。
 */
export function isAllowedMediaReferrer(referrer: string, allowEmpty = false): boolean {
  if (referrer === '') return allowEmpty
  try {
    const r = new URL(referrer)
    if (r.protocol === 'file:') return true
    // Electron 内部页面(app://、about: 等)按自身 origin 放行
    if (r.protocol !== 'http:' && r.protocol !== 'https:') return true
    // electron-vite 在 5173 被占用时会换端口，允许当前开发主文档的精确 origin。
    const devOrigin = process.env.ELECTRON_RENDERER_URL
      ? new URL(process.env.ELECTRON_RENDERER_URL).origin
      : 'http://localhost:5173'
    return r.origin === devOrigin
  } catch {
    return false
  }
}

function corsHeaders(request: Request): Record<string, string> {
  // HTML 预览页也使用 media://;不能给它通配 CORS，否则去掉 same-origin 后
  // 仍然可以被页面脚本跨来源读取。
  return (request.referrer ?? '').startsWith('media:') ? {} : CORS_HEADERS
}

function serveFile(
  path: string,
  type: string,
  immutable: boolean,
  size: number | undefined,
  cors: Record<string, string>
): Response {
  const headers: Record<string, string> = {
    ...cors,
    'content-type': type,
    'accept-ranges': 'bytes',
    // 缩略图文件名即指纹,天然内容寻址;带指纹的原图 URL 同理
    'cache-control': immutable ? 'public, max-age=31536000, immutable' : 'public, max-age=0, must-revalidate'
  }
  if (size != null) headers['content-length'] = String(size)
  // HTML 是唯一会执行脚本的类型:内联动效必须能跑,远程资源一律不许
  if (type === 'text/html') headers['content-security-policy'] = HTML_PREVIEW_CSP
  const stream = createReadStream(path)
  return new Response(Readable.toWeb(stream) as ReadableStream, { status: 200, headers })
}

/**
 * media://<libraryId>/<encodeURIComponent(relPath)>
 *
 * 只读取资源库内的原始素材,支持 Range(视频拖动)。
 * 带 ?thumb=1 时返回库内缩略图缓存(<库>/.mediahub/thumbs/<fingerprint>.jpg),
 * 首次请求懒生成;原图移动或改名后指纹不变,缩略图继续有效。
 */
export function registerMediaProtocol(): void {
  protocol.handle('media', async (request) => {
    try {
      // S0-1:正常请求必须来自应用 origin；生产 file:// 主文档没有 Referer,
      // 仅在未配置 dev server 时放行，避免开发环境出现同类豁免。
      if (!isAllowedMediaReferrer(request.referrer ?? '', !process.env.ELECTRON_RENDERER_URL)) {
        return new Response('forbidden', { status: 403 })
      }
      const parsed = /^media:\/\/([^/]+)\/([^?]*)(?:\?(.*))?$/.exec(request.url)
      const libId = hostToLibId(parsed?.[1] ?? '')
      const rel = decodeURIComponent(parsed?.[2] ?? '')
      const params = new URLSearchParams(parsed?.[3] ?? '')
      const lib = registryLib(libId)
      /* 只看路径段:文件名本身含 '..'(如 a..b.png)是合法素材;越界由 realPathWithinRoot 兜底 */
      if (!lib || !rel || rel.split(/[\\/]/).some((part) => part === '..')) {
        return new Response('forbidden', { status: 403 })
      }
      if (isPrivateMediaPath(rel)) return new Response('forbidden', { status: 403 })
      const abs = join(lib.path, rel)
      let realPath = await realPathWithinRoot(lib.path, abs)
      if (!realPath) {
        return new Response('forbidden', { status: 403 })
      }
      let st = await fsp.stat(realPath).catch(() => null)
      if (!st || !st.isFile()) return new Response('not found', { status: 404 })

      const ext = extname(realPath).toLowerCase()
      const fingerprint = params.get('v') ?? ''
      const thumbRequested = params.get('thumb') === '1'
      const transcodeRequested = params.get('transcoded') === '1'
      const blendRequested = params.get('blend') === '1'
      const aiPageRequested = params.get('aiPage') === '1'
      const imagePreviewRequested = params.get('imagePreview') === '1'
      const aiPage = Number(params.get('page') ?? '1')

      if ((thumbRequested || transcodeRequested || blendRequested || aiPageRequested || imagePreviewRequested) && !isValidThumbFingerprint(fingerprint)) {
        return new Response('forbidden', { status: 403 })
      }

      let derivedRow: { fingerprint: string; deleted_at: string | null } | null = null
      if (thumbRequested || transcodeRequested || blendRequested || aiPageRequested || imagePreviewRequested) {
        const scope = libScopeDb(libId)
        try {
          const row = scope
            ? scope.db
              .prepare('SELECT fingerprint, deleted_at FROM assets WHERE library_id = ? AND rel_path = ?')
              .get(libId, rel) as { fingerprint: string; deleted_at: string | null } | undefined
            : undefined
          derivedRow = row ?? null
        } finally {
          libScopeRelease(scope)
        }
        if (!derivedRow || derivedRow.fingerprint !== fingerprint) {
          return new Response('forbidden', { status: 403 })
        }
      }

      if (transcodeRequested) {
        realPath = transcodePath(lib.path, fingerprint)
        const cached = await fsp.stat(realPath).catch(() => null)
        if (!cached?.isFile()) return new Response('not found', { status: 404 })
        st = cached
      }
      if (blendRequested) {
        realPath = blendPreviewPath(lib.path, fingerprint)
        const cached = await fsp.stat(realPath).catch(() => null)
        if (!cached?.isFile()) return new Response('not found', { status: 404 })
        st = cached
      }
      if (aiPageRequested) {
        if (!Number.isInteger(aiPage) || aiPage < 1 || aiPage > 1000) {
          return new Response('invalid page', { status: 400 })
        }
        realPath = await ensureAiPagePreview(lib.path, realPath, fingerprint, aiPage)
        st = await fsp.stat(realPath)
      }
      if (imagePreviewRequested) {
        const format = detectFormat(rel)?.format
        if (format !== 'PSD' && format !== 'HEIC') return new Response('invalid image preview', { status: 400 })
        realPath = await ensureImagePreview(lib.path, realPath, fingerprint, format)
        st = await fsp.stat(realPath)
      }

      if (thumbRequested) {
        // 回收站素材的缩略图已随删除清理;此处不再懒生成,直接回原图,避免把刚删掉的缓存写回来
        const trashed = derivedRow?.deleted_at != null
        if (!trashed) {
          // 缩略图请求与生成解耦(S1-8):命中缓存直接回;miss 立即回占位 SVG,
          // 生成转后台并发池,完成后 thumbs:progress 通知渲染层重取该图。
          // 三维模型传 thumb=1 时也在此路由；不支持离屏渲染的格式会得到可缓存占位图。
          const meta = { relPath: rel, mtimeMs: st.mtimeMs, sizeBytes: st.size, libraryId: libId }
          const format = detectFormat(rel)?.format ?? ext.slice(1).toUpperCase()
          // CSS 封面由配套 HTML 决定外观,把 HTML 摘要一并作为缓存依据
          // 动态导入:cssThumb 顶层依赖 electron,不能在模块加载期把它拉进依赖图
          const look = format === 'CSS'
            ? await import('./cssThumb').then((m) => m.resolveShellSignature(lib.path, realPath))
            : ''
          const thumbFile = thumbPath(lib.path, fingerprint)
          const cached = await fsp.stat(thumbFile).catch(() => null)
          if (cached?.isFile()) {
            /*
             * 先回已有文件,再后台核对版本。CSS/SVG 的渲染规则升级后旧封面可能过期,
             * 但协议请求不能等重新渲染:一张慢图会把后续所有缩略图请求排在同一队列里,
             * 整个网格看起来就是全部图片卡住不出。
             *
             * 缩略图只有几十 KB,直接读成 Buffer 再回:后台重建可能立刻删旧文件,
             * 用流式 Response 会撞上 Windows 的文件句柄占用。
             */
            const body = await fsp.readFile(thumbFile).catch(() => null)
            if (body) {
              const libraryId = libId
              warmThumbInBackground(lib.path, realPath, fingerprint, format, meta, look, () => {
                send('thumbs:progress', { libraryId, done: 0, total: 0, phase: 'done', fingerprint })
              })
              return new Response(body, {
                status: 200,
                headers: {
                  ...corsHeaders(request),
                  'content-type': 'image/jpeg',
                  'content-length': String(body.length),
                  'cache-control': 'public, max-age=31536000, immutable'
                }
              })
            }
            // stat 之后文件被清掉(孤儿清扫/换版本):按未命中处理,本次回占位并在后台重建
          }
          const libraryId = libId
          warmThumbInBackground(lib.path, realPath, fingerprint, format, meta, look, () => {
            send('thumbs:progress', { libraryId, done: 0, total: 0, phase: 'done', fingerprint })
          })
          return new Response(inlinePlaceholderSvg(format), {
            status: 200,
            headers: { ...corsHeaders(request), 'content-type': 'image/svg+xml', 'cache-control': 'no-store' }
          })
        }
      }
      const type = transcodeRequested
        ? 'video/mp4'
        : blendRequested
          ? 'model/gltf-binary'
          : aiPageRequested
            ? 'image/jpeg'
          : imagePreviewRequested
            ? 'image/jpeg'
          : mimeForExtension(ext)
      // 预览 URL 带指纹版本参数(?v=),内容变化即换 URL,可安全长缓存:
      // 切换文件夹时命中 Chromium 缓存而非重下整张原图。无指纹时用 last-modified 兜底。
      const versioned = fingerprint !== ''
      const cacheHeaders: Record<string, string> = {
        'last-modified': st.mtime.toUTCString(),
        'cache-control': versioned ? 'public, max-age=31536000, immutable' : 'public, max-age=0, must-revalidate'
      }
      if (versioned) cacheHeaders.etag = `"${fingerprint}"`

      const range = request.headers.get('range')
      if (range) {
        const total = st.size
        const parsed = parseRangeHeader(range, total)
        if (!parsed) {
          return new Response('range not satisfiable', {
            status: 416,
            headers: { 'content-range': `bytes */${total}` }
          })
        }
        const { start, end } = parsed
        const stream = createReadStream(realPath, { start, end })
        return new Response(Readable.toWeb(stream) as ReadableStream, {
          status: 206,
          headers: {
            ...corsHeaders(request),
            'content-type': type,
            'content-length': String(end - start + 1),
            'content-range': `bytes ${start}-${end}/${total}`,
            'accept-ranges': 'bytes',
            ...(type === 'text/html' ? { 'content-security-policy': HTML_PREVIEW_CSP } : {}),
            ...cacheHeaders
          }
        })
      }
      return serveFile(realPath, type, versioned, st.size, corsHeaders(request))
    } catch {
      // 细节只进主进程日志;协议响应不回显异常文本,防渲染层被注入后借 500 响应探测内部路径/SQL
      console.error('[media] protocol handler error')
      return new Response('internal error', { status: 500 })
    }
  })
}

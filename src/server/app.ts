import { extname, join, normalize, resolve, relative, isAbsolute, sep } from 'node:path'
import { handleApi } from './api.ts'
import { EMBEDDED_ASSETS } from './assets.ts'

/** 前端构建产物目录（开发形态回退；单文件编译形态走嵌入资产，见 assets.ts） */
export const DIST_DIR = resolve(import.meta.dir, '../../web/dist')

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf'
}

export async function handle(req: Request): Promise<Response> {
  const url = new URL(req.url)
  if (url.pathname.startsWith('/api/')) {
    // 跨站请求防护：服务只监听 127.0.0.1，但恶意网页可在用户浏览器里跨站 POST 本机端口；
    // 浏览器跨站写请求必带 Origin 且 host 与请求 Host 不同源 → 拒绝；curl/脚本无 Origin 放行。
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      const origin = req.headers.get('origin')
      const host = req.headers.get('host') ?? ''
      if (origin !== null) {
        let originHost = ''
        try { originHost = new URL(origin).host } catch { originHost = '' }
        if (originHost === '' || originHost !== host) {
          return Response.json({ ok: false, error: '拒绝跨站请求' }, { status: 403 })
        }
      }
    }
    return handleApi(req, url)
  }
  return serveStatic(url)
}

async function serveStatic(url: URL): Promise<Response> {
  let p: string
  try {
    p = decodeURIComponent(url.pathname)
  } catch {
    return new Response('Bad Request', { status: 400 })
  }
  if (p === '/') p = '/index.html'
  // 单文件编译形态：先查嵌入资产（M6，08 一：全部资源打进二进制）
  const embedded = EMBEDDED_ASSETS[p]
  if (embedded !== undefined) {
    const file = Bun.file(embedded)
    if (await file.exists()) {
      const immutable = p.startsWith('/assets/')
      return new Response(file, {
        headers: {
          'content-type': MIME[extname(p).toLowerCase()] ?? 'application/octet-stream',
          'cache-control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache'
        }
      })
    }
  }
  // 开发/磁盘形态回退。编码过的斜杠（%2f）在 decode 后会变成路径分隔符，
  // 只用 startsWith(DIST_DIR) 会放过 dist2 这类同前缀兄弟目录，必须用 relative 判越界。
  const file = normalize(join(DIST_DIR, p))
  const rel = relative(DIST_DIR, file)
  if (rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) return new Response('Forbidden', { status: 403 })

  const target = Bun.file(file)
  if (await target.exists()) {
    // 带内容哈希的 assets 可永久缓存；其余（尤其 index.html）必须每次回源，
    // 否则浏览器启发式缓存会让构建升级后用户仍看到旧版页面（2026-10-01 实测踩坑）
    const immutable = p.startsWith('/assets/')
    return new Response(target, {
      headers: {
        'content-type': MIME[extname(file).toLowerCase()] ?? 'application/octet-stream',
        'cache-control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache'
      }
    })
  }

  // 单页应用兜底 & 未构建提示
  const index = Bun.file(join(DIST_DIR, 'index.html'))
  if (await index.exists()) {
    return new Response(index, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache' } })
  }
  return new Response(
    '<body style="font-family:sans-serif;padding:40px"><h2>前端尚未构建</h2><p>先运行 <code>bun run build</code>，或开发模式 <code>bun run dev:web</code>。</p></body>',
    { status: 404, headers: { 'content-type': 'text/html; charset=utf-8' } }
  )
}

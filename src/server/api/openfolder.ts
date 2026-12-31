/**
 * 打开产物所在文件夹（2026-12-31 易用性优化）：结果卡上的「打开所在文件夹」。
 * 只接受数据目录内的路径；Windows 用资源管理器选中文件，Linux 用 xdg-open 打开目录。
 */
import { realpathSync, statSync } from 'node:fs'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import { dataRoot } from '../store.ts'
import { appendLog } from '../log.ts'
import { errMsg } from './shared.ts'

/** 路径是否落在数据目录内（真实路径比对，防 .. 与符号链接穿越）；不存在或越界返回 null */
export function resolveInDataRoot(raw: string, root: string = dataRoot()): string | null {
  if (raw === '' || raw.includes('\0')) return null
  let base: string
  try { base = realpathSync(resolve(root)) } catch { return null }
  let real: string
  try { real = realpathSync(resolve(base, raw)) } catch { return null }
  const rel = relative(base, real)
  if (rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) return null
  return real // rel === '' 即数据目录本身
}

/**
 * 打开命令（纯函数，便于测试）：isFile 时 Windows 让资源管理器选中该文件、Linux 打开它所在的目录。
 * Windows 参数按文档写法 `/select,"路径"`；系统没有 xdg-open 时返回 null（调用方给出手动路径）。
 */
export function openCommand(platform: string, target: string, isFile: boolean, hasXdgOpen: boolean): string[] | null {
  if (platform === 'win32') return ['explorer.exe', isFile ? '/select,"' + target + '"' : target]
  if (hasXdgOpen) return ['xdg-open', isFile ? dirname(target) : target]
  return null
}

/** POST /api/open-folder { path }：在文件管理器里打开数据目录内的文件或文件夹 */
export async function apiOpenFolder(req: Request): Promise<Response> {
  // DNS 重绑定防护：只接受本机回环的 Host（通用的 Origin 检查挡不住「域名重绑定到 127.0.0.1」）
  // 手工构造的 Request（测试）没有 Host 头，退回用请求地址里的主机名
  const host = (req.headers.get('host') ?? new URL(req.url).host).toLowerCase()
  if (!/^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(host)) {
    return Response.json({ ok: false, error: '拒绝非本机请求' }, { status: 403 })
  }
  let raw = ''
  try {
    raw = String(((await req.json()) as { path?: unknown }).path ?? '')
  } catch {
    // 请求体不是 JSON：按空路径处理
  }
  const target = raw === '' ? resolveInDataRoot('.') : resolveInDataRoot(raw)
  if (target === null) {
    return Response.json({ ok: false, error: '只能打开数据目录内的文件或文件夹' }, { status: 400 })
  }
  const isFile = statSync(target).isFile()
  const cmd = openCommand(process.platform, target, isFile, process.platform !== 'win32' && Bun.which('xdg-open') !== null)
  if (cmd === null) {
    return Response.json({ ok: false, error: '当前系统没有 xdg-open，请手动打开：' + (isFile ? dirname(target) : target), path: target })
  }
  try {
    // 不等它退出：xdg-open 可能一直挂着，资源管理器也会秒退
    Bun.spawn(cmd, { stdout: 'ignore', stderr: 'ignore', stdin: 'ignore' })
  } catch (e) {
    return Response.json({ ok: false, error: '无法打开文件夹：' + errMsg(e), path: target })
  }
  appendLog('打开文件夹 ' + target)
  return Response.json({ ok: true, path: target })
}

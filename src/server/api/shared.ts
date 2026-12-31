/**
 * API 共享工具与常量（api/ 下各工具处理函数与路由 api.ts 共用）。
 * 只依赖 core 与同级服务模块，绝不反向引用 api.ts，避免循环 import。
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import PizZip from 'pizzip'
import type { CaseRow } from '../../core/convert/rows.ts'
import { renderTemplate, renderTemplateBatched, renderTemplateBatchedAsync, stripAnchorMarks, type LoopSpec } from '../../core/render/docx.ts'
import { begin, phase, tick, type Task } from './task.ts'
import { appendLog } from '../log.ts'
import { dataRoot } from '../store.ts'
import { EMBEDDED_TEMPLATES } from '../assets.ts'

export function templateFile(name: string): Buffer {
  // 单文件编译形态：嵌入模板优先（M6）；开发形态回退磁盘 模板/ 目录
  const embedded = EMBEDDED_TEMPLATES[name]
  if (embedded !== undefined) return readFileSync(embedded)
  return readFileSync(join(process.cwd(), '模板', name))
}

/** 模板表格 gridCol 宽清单（列配平时按总宽配平用） */
export function readTemplateGrid(name: string): number[] {
  const xml = new PizZip(templateFile(name)).file('word/document.xml')?.asText() ?? ''
  const m = /<w:tblGrid>([\s\S]*?)<\/w:tblGrid>/.exec(xml)
  return m !== null ? [...m[1].matchAll(/w:w="(\d+)"/g)].map(x => parseInt(x[1], 10)) : []
}

/**
 * multipart 文件名兜底：浏览器上传的文件名是标准 UTF-8，不受影响；
 * Windows 命令行工具（curl）按本地代码页（GBK）发原始字节，服务端 latin1 解码成乱码——
 * 依次尝试 UTF-8 严格还原、GBK 还原（结果含汉字才采用），中文正常名零误伤。
 */
export function fixFileName(name: string): string {
  // Bun 解析 multipart 时对非法 UTF-8 文件名已先行替换成 U+FFFD（GBK 通道原始字节已丢，无法还原）——
  // 绝不让乱码落进项目名/产物路径，兜底通用干净名（2026-11-22 乱码修复）
  if (name.includes('�')) return '上传文档.docx'
  if (!/[\u0080-ÿ]/.test(name)) return name
  const bytes = Uint8Array.from([...name].map(c => c.charCodeAt(0)))
  try {
    const fixed = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    if (fixed !== name && !fixed.includes('�')) return fixed
  } catch {
    // 不是合法 UTF-8 字节序列，继续试 GBK
  }
  try {
    const fixed = new TextDecoder('gbk').decode(bytes)
    if (/[一-裿]/.test(fixed)) return fixed
  } catch {
    // GBK 不可用，保持原样
  }
  return name
}

/** 核对进度（05：可疑判定唯一入口在前端，服务端只随存档透传展示） */
export interface EditProgress {
  reviewed: number
  suspects: number
}

/**
 * 生成回退开关（10-大文档处理 5.2）：≤该用例数走整体渲染（成熟路径零风险），
 * 超过走分批渲染（逐批即用即弃，内存与用例总数脱钩——实测 29686 例整体渲染 6.7GB，
 * 分批后峰值 <1GB）。v1.3.0 起生成上限撤销。
 */
export const BATCH_RENDER_THRESHOLD = 500

/**
 * 测试记录文档的用例数边界（2026-10-09 42MB 实测发现的产品边界）：
 * 记录模板每例 ~38KB XML（记录表+步骤+签字栏结构），29686 例产物解压后 1.1GB——
 * Word 物理上打不开（非生成过程问题，是产物体积边界）。2000 例 ≈ 76MB XML 为
 * Word 可用的保守上限；超限只生成测试说明并明确告知（说明每例 ~1.2KB，35MB@29686 可用）。
 */
export const RECORD_CASE_LIMIT = 2000

/** 分批渲染的循环区配置（与模板锚点手术的锚点名对应；两份模板同一 cases 锚点名） */
export const SPEC_LOOPS: LoopSpec[] = [
  { field: 'caselist', begin: '_CL_BEGIN_', end: '_CL_END_', batchSize: 1000 },
  { field: 'traceRows', begin: '_TR_BEGIN_', end: '_TR_END_', batchSize: 1000 },
  { field: 'cases', begin: '_CT_BEGIN_', end: '_CT_END_', batchSize: 300 }
]
export const REC_LOOPS: LoopSpec[] = [
  { field: 'cases', begin: '_CT_BEGIN_', end: '_CT_END_', batchSize: 300 }
]

/** 追踪文档的循环区配置（模板/追踪-*.docx 四套模板锚点同构，循环字段同名 traceRows） */
export const TRACE_LOOPS: LoopSpec[] = [
  { field: 'traceRows', begin: '_TR_BEGIN_', end: '_TR_END_', batchSize: 1000 }
]

export const TRACE_MODES = ['outline', 'spec', 'report', 'returnSpec'] as const
export type TraceMode = (typeof TRACE_MODES)[number]

/** 上传开始日志（内网大文件 "failed to fetch" 三层取证 2026-11-21）：请求头一到就有痕。
 *  断点判定：日志无「上传开始」= 请求头都没到（传输层/浏览器侧）；有「开始」无「抵达」= 请求体传一半断；
 *  有「上传抵达」= 已进服务端处理，看后续 ERROR 行 */
export function logUploadStart(req: Request, tag: string): void {
  const cl = Number(req.headers.get('content-length') ?? '0')
  if (cl > 0) appendLog(`上传开始：${(cl / 1048576).toFixed(1)}MB（${tag}）`)
}

/** 所有产物不分大小一律附 base64 供浏览器直接下载（2026-12-28 用户拍板取消 10MB 阈值），数据目录落盘副本照常保留 */

/** 异常 → 可读消息（各处理函数 catch 里统一用） */
export function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

/** 读上传文件：文件名过 fixFileName 兜底 + 记「上传抵达」日志；该字段不是文件 → null */
export async function readUpload(form: FormData, field: string, tag: string): Promise<{ name: string; bytes: Uint8Array } | null> {
  const file = form.get(field)
  if (!(file instanceof File)) return null
  const name = fixFileName(file.name || '未命名.docx')
  const bytes = new Uint8Array(await file.arrayBuffer())
  appendLog(`上传抵达：${name}，${(bytes.length / 1048576).toFixed(1)}MB` + (tag === '' ? '' : `（${tag}）`))
  return { name, bytes }
}

/** 产物落盘交付（10-大文档处理 5.3）：原子写 数据/生成/<dirName>/<name>（先写 .tmp 再改名，不留半截文件） */
export function saveGenerated(dirName: string, name: string, buf: Buffer): { name: string; sizeKB: string; path: string } {
  const dir = join(dataRoot(), '生成', dirName)
  mkdirSync(dir, { recursive: true })
  const path = join(dir, name)
  const tmp = path + '.tmp'
  writeFileSync(tmp, buf)
  renameSync(tmp, path)
  return { name, sizeKB: (buf.length / 1024).toFixed(1), path }
}

/** 落盘副本降级（2026-12-28）：所有产物都有 base64 浏览器下载兜底，落盘失败（如被 Word 锁定）不拦下载，只返回提示文案 */
export function trySaveGenerated(
  dirName: string,
  name: string,
  buf: Buffer
): { info: { name: string; sizeKB: string; path: string }; note?: string } {
  try {
    return { info: saveGenerated(dirName, name, buf) }
  } catch (e) {
    appendLog(`ERROR 产物落盘失败 ${name}：${errMsg(e)}`)
    return {
      info: { name, sizeKB: (buf.length / 1024).toFixed(1), path: '' },
      note: `${name} 未能保存到数据目录（可能正被 Word 打开），产物已生成可直接下载，如需数据目录副本请关闭占用后重新生成`
    }
  }
}

/** 渲染一份 docx：分批（大数据量，内存与总数脱钩）或整体（成熟路径） */
export function renderDoc(template: Buffer, data: Record<string, unknown>, loops: LoopSpec[], batched: boolean): Buffer {
  return batched ? renderTemplateBatched(template, data, loops) : stripAnchorMarks(renderTemplate(template, data))
}

/** 带任务通道的渲染（长任务用）：分批时每批之间让出事件循环、上报真实进度并响应取消；整体渲染按一个阶段处理 */
export async function renderDocTask(
  t: Task | null,
  text: string,
  template: Buffer,
  data: Record<string, unknown>,
  loops: LoopSpec[],
  batched: boolean
): Promise<Buffer> {
  if (!batched) return phase(t, text, () => renderDoc(template, data, loops, false))
  if (t === null) return renderDoc(template, data, loops, true)
  await begin(t, text)
  return renderTemplateBatchedAsync(template, data, loops, (done, total) => tick(t, done, total))
}

/** 测试说明的用例清单与追踪表行（工具一生成与说明↔记录转换共用） */
export function specAuxRows(cases: CaseRow[]): {
  caselist: Array<{ no: number; mingcheng: string; caseId: string; summary: string }>
  traceRows: Array<{ no: number; srsChapter: string; srsDesc: string; outlineChapter: string; itemName: string; itemItemId: string; caseName: string; caseId: string }>
} {
  return {
    caselist: cases.map((c, i) => ({ no: i + 1, mingcheng: c.mingcheng, caseId: c.caseId, summary: c.summary })),
    traceRows: cases.map((c, i) => ({
      no: i + 1,
      srsChapter: c.srsChapter,
      srsDesc: c.srsDesc,
      outlineChapter: c.chapter,
      itemName: c.itemName,
      itemItemId: c.itemItemId,
      caseName: c.mingcheng,
      caseId: c.caseId
    }))
  }
}

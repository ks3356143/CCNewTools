import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, rmdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { EDIT_STATE_VERSION, type EditState } from '../core/persistence.ts'
import { dataRoot } from './store.ts'
import { appendLog } from './log.ts'

/** 项目制本地数据管理（09）：一份大纲一个项目，哈希寻址，可查看/打开/删除 */

export interface ProjectStats {
  items: number
  cases: number
  steps: number
}

export interface ProjectProgress {
  reviewed: number
  suspects: number
}

export interface ProjectMeta {
  id: string
  name: string
  hash: string
  addedAt: string
  updatedAt: string
  lastGeneratedAt?: string
  hasSource: boolean
  /** 源文档类型（12-追踪文档工具 v2）：outline=大纲（默认，旧数据无此字段） / record=测试记录 / returnSpec=回归说明 */
  sourceType?: 'outline' | 'spec' | 'record' | 'returnSpec'
  /** 记录/回归说明项目配对的大纲项目 hash（打开项目时自动重配） */
  alignHash?: string
  stats: ProjectStats | null
  progress: ProjectProgress | null
}

export interface ProjectFile {
  meta: ProjectMeta
  edits: EditState | null
}

const ID_RE = /^[0-9a-f]{12}$/

function projectsRoot(): string {
  return join(dataRoot(), '项目')
}

export function projectId(hash: string): string {
  return hash.slice(0, 12)
}

/** id 是否合法（12 位小写十六进制）：请求里带来的 hash/id 先用它判，再拿去拼路径 */
export function isProjectId(id: string): boolean {
  return ID_RE.test(id)
}

/** id 来自请求参数，严格校验防路径穿越 */
function assertId(id: string): void {
  if (!isProjectId(id)) throw new Error('非法项目 ID')
}

function projectDir(id: string): string {
  assertId(id)
  return join(projectsRoot(), id)
}

function fileOf(id: string): string {
  return join(projectDir(id), '项目.json')
}

/** 源副本文件名按类型区分（旧 outline 项目沿用 大纲.docx，历史数据零迁移） */
export function sourceFileOf(id: string, sourceType: 'outline' | 'spec' | 'record' | 'returnSpec' = 'outline'): string {
  return join(projectDir(id), sourceType === 'outline' ? '大纲.docx' : '源文档.docx')
}

export function sourceTypeOf(meta: ProjectMeta): 'outline' | 'spec' | 'record' | 'returnSpec' {
  return meta.sourceType ?? 'outline'
}

/** 改项目的源文档类型（除大纲外源副本都叫 源文档.docx，不用搬文件）；项目不存在返回 false */
export function setProjectSourceType(id: string, sourceType: 'outline' | 'spec' | 'record' | 'returnSpec'): boolean {
  const f = loadProject(id)
  if (f === null) return false
  f.meta.sourceType = sourceType
  saveProjectFile(id, f)
  return true
}

/** 按 hash 读项目源副本：项目不存在 / 没有源副本 / 类型不符 → null（调用方各自给提示文案） */
export function readProjectSource(
  hash: string,
  type: 'outline' | 'spec' | 'record' | 'returnSpec'
): { meta: ProjectMeta; bytes: Uint8Array } | null {
  const p = loadProject(projectId(hash))
  if (p === null || !p.meta.hasSource || sourceTypeOf(p.meta) !== type) return null
  return { meta: p.meta, bytes: new Uint8Array(readFileSync(sourceFileOf(p.meta.id, type))) }
}

export function loadProject(id: string): ProjectFile | null {
  try {
    const raw = readFileSync(fileOf(id), 'utf8')
    const f = JSON.parse(raw) as ProjectFile
    if (f && f.meta && f.meta.id === id) return f
  } catch {
    // 损坏/不存在按无项目处理（06）
  }
  return null
}

function saveProjectFile(id: string, file: ProjectFile): void {
  mkdirSync(projectDir(id), { recursive: true })
  // 先写临时文件再改名：写到一半崩溃/断电只会留下 .tmp，不会把 项目.json（meta + 编辑存档）截成半截
  const tmp = fileOf(id) + '.tmp'
  writeFileSync(tmp, JSON.stringify(file), 'utf8')
  renameSync(tmp, fileOf(id))
}

export function listProjects(): ProjectMeta[] {
  const root = projectsRoot()
  if (!existsSync(root)) return []
  const metas: ProjectMeta[] = []
  for (const d of readdirSync(root, { withFileTypes: true })) {
    if (!d.isDirectory()) continue
    const f = loadProject(d.name)
    if (f !== null) metas.push(f.meta)
  }
  metas.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1))
  return metas
}

export function deleteProject(id: string): void {
  rmSync(projectDir(id), { recursive: true, force: true })
}

/** 上传/打开解析成功后建档或更新：写源副本、刷统计，已有编辑保留不动 */
export function recordParse(
  name: string,
  hash: string,
  bytes: Uint8Array,
  stats: ProjectStats,
  sourceType: 'outline' | 'spec' | 'record' | 'returnSpec' = 'outline',
  alignHash?: string
): void {
  const id = projectId(hash)
  const now = new Date().toISOString()
  const prev = loadProject(id)
  const meta: ProjectMeta = {
    id: id,
    name: name,
    hash: hash,
    addedAt: prev?.meta.addedAt ?? now,
    updatedAt: now,
    lastGeneratedAt: prev?.meta.lastGeneratedAt,
    hasSource: true,
    sourceType: sourceType,
    stats: stats,
    progress: prev?.meta.progress ?? null
  }
  if (alignHash !== undefined && alignHash !== '') meta.alignHash = alignHash
  else if (prev?.meta.alignHash !== undefined) meta.alignHash = prev.meta.alignHash
  saveProjectFile(id, { meta: meta, edits: prev?.edits ?? null })
  mkdirSync(projectDir(id), { recursive: true })
  writeFileSync(sourceFileOf(id, sourceType), bytes)
}

/** 版本闸与旧 loadEditState 一致：版本不符整体作废 */
export function loadProjectEdits(id: string): EditState | null {
  const f = loadProject(id)
  if (f === null || f.edits === null) return null
  const st = f.edits
  if (st && st.version === EDIT_STATE_VERSION && Array.isArray(st.cases)) return st
  return null
}

/** 保存编辑进项目文件；项目不存在时兜底建档（无源副本） */
export function saveProjectEdits(
  outline: { name: string; hash: string },
  state: EditState,
  progress: ProjectProgress | null
): void {
  const id = projectId(outline.hash)
  const prev = loadProject(id)
  const now = new Date().toISOString()
  const meta: ProjectMeta = prev?.meta ?? {
    id: id,
    name: outline.name,
    hash: outline.hash,
    addedAt: now,
    updatedAt: now,
    hasSource: false,
    stats: null,
    progress: null
  }
  meta.name = outline.name
  meta.updatedAt = now
  meta.progress = progress
  saveProjectFile(id, { meta: meta, edits: state })
}

export function recordGenerated(hash: string): void {
  const id = projectId(hash)
  const f = loadProject(id)
  if (f === null) return
  f.meta.lastGeneratedAt = new Date().toISOString()
  saveProjectFile(id, f)
}

/** 报告人工编辑（V2 预览页）：一组输入（大纲 + 首轮记录）一份，行键 → 列3 / 列4 覆盖文本 */
export interface ReportRowEdit {
  c3?: string
  c4?: string
  /** 列4 由内网大模型生成时记下模型与时间（人工再改这一行后标记随之清除，不会被重新生成覆盖） */
  llm?: { model: string; at: string }
  /** 列3 由内网大模型摘录时记下模型与时间（同上） */
  llm3?: { model: string; at: string }
}

export interface ReportEdits {
  version: 1
  /** 编辑组键（大纲项目 id + 首轮记录项目 id）→ 行键 → 覆盖文本 */
  sets: Record<string, Record<string, ReportRowEdit>>
}

function reportEditsFile(id: string): string {
  return join(projectDir(id), '报告编辑.json')
}

/** 读报告人工编辑；不存在 / 损坏 / 版本不符按无编辑处理 */
export function loadReportEdits(outlineId: string): ReportEdits {
  try {
    const f = JSON.parse(readFileSync(reportEditsFile(outlineId), 'utf8')) as ReportEdits
    if (f && f.version === 1 && f.sets !== null && typeof f.sets === 'object') return f
  } catch {
    // 同 loadProject：损坏/不存在按无编辑处理（06）
  }
  return { version: 1, sets: {} }
}

/** 写报告人工编辑（先写临时文件再改名，同 项目.json） */
export function saveReportEdits(outlineId: string, edits: ReportEdits): void {
  mkdirSync(projectDir(outlineId), { recursive: true })
  const tmp = reportEditsFile(outlineId) + '.tmp'
  writeFileSync(tmp, JSON.stringify(edits), 'utf8')
  renameSync(tmp, reportEditsFile(outlineId))
}

/** 启动时执行一次：旧 数据/编辑记录/*.json 迁入项目（无源副本），导入成功后删除旧文件 */
export function migrateLegacyEdits(): void {
  const legacyDir = join(dataRoot(), '编辑记录')
  if (!existsSync(legacyDir)) return
  let imported = 0
  for (const f of readdirSync(legacyDir)) {
    if (!f.endsWith('.json')) continue
    try {
      const st = JSON.parse(readFileSync(join(legacyDir, f), 'utf8')) as EditState
      if (!st || st.version !== EDIT_STATE_VERSION || !st.outline?.hash || !Array.isArray(st.cases)) continue
      const id = projectId(st.outline.hash)
      const prev = loadProject(id)
      if (prev === null) {
        const meta: ProjectMeta = {
          id: id,
          name: st.outline.name,
          hash: st.outline.hash,
          addedAt: st.savedAt,
          updatedAt: st.savedAt,
          hasSource: false,
          stats: null,
          progress: null
        }
        saveProjectFile(id, { meta: meta, edits: st })
      } else if (prev.edits === null) {
        prev.edits = st
        saveProjectFile(id, prev)
      }
      // 项目里已有编辑 → 以项目为准，旧文件照样丢弃
      rmSync(join(legacyDir, f))
      imported++
    } catch {
      // 单个文件失败不影响其他
    }
  }
  if (imported > 0) appendLog(`迁移旧编辑记录 ${imported} 个到项目目录`)
  try {
    rmdirSync(legacyDir)
  } catch {
    // 非空（有未识别文件）则保留
  }
}

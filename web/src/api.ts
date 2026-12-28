import type { CaseRow, GlobalParams, ParseResponse, GenerateResponse, ProjectMeta, GeneratedFile, Issue } from './types.ts'

async function post<T>(url: string, body: unknown): Promise<T> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body)
  })
  return (await res.json()) as T
}

/** DELETE 请求，返回 JSON（失败时服务端一般也返回 JSON，交由调用方判断 ok） */
async function del<T>(url: string): Promise<T> {
  const res = await fetch(url, { method: 'DELETE' })
  return (await res.json()) as T
}

export async function parseOutline(file: File): Promise<ParseResponse> {
  const form = new FormData()
  form.append('file', file)
  const res = await fetch('/api/parse', { method: 'POST', body: form })
  return (await res.json()) as ParseResponse
}

export async function saveEdits(
  outline: { name: string; hash: string },
  cases: CaseRow[],
  progress?: { reviewed: number; suspects: number } | null
): Promise<void> {
  await post('/api/edits', { outline: outline, cases: cases, progress: progress })
}

/** 项目列表（按 updatedAt 降序）。接口返回失败必须抛错：调用方有把「空列表」当成「项目已删除」而清空内存态的，
 *  返回 [] 会让一次接口异常变成误删（2026-12-26 复查） */
export async function listProjects(): Promise<ProjectMeta[]> {
  const res = await fetch('/api/projects')
  const data = (await res.json()) as { ok: boolean; projects?: ProjectMeta[] }
  if (!data.ok || !Array.isArray(data.projects)) throw new Error('项目列表读取失败')
  return data.projects
}

/** 打开项目：服务端读源副本重新解析并恢复编辑，返回结构与 /api/parse 一致 */
export async function openProject(id: string): Promise<ParseResponse> {
  return post<ParseResponse>('/api/projects/open', { id: id })
}

/** 删除项目目录，返回是否成功 */
export async function deleteProject(id: string): Promise<boolean> {
  const data = await del<{ ok: boolean }>(`/api/projects/${encodeURIComponent(id)}`)
  return data.ok === true
}

export async function loadSettings(): Promise<{ params: GlobalParams | null; theme: string }> {
  const res = await fetch('/api/settings')
  return (await res.json()) as { params: GlobalParams | null; theme: string }
}

export async function saveSettings(params: GlobalParams, theme: string): Promise<void> {
  await post('/api/settings', { params: params, theme: theme })
}

export async function generate(outline: { name: string; hash: string }, cases: CaseRow[], params: GlobalParams): Promise<GenerateResponse> {
  return post<GenerateResponse>('/api/generate', { outline: outline, cases: cases, params: params })
}

/** 追踪文档生成响应（12-追踪文档工具）：单文档，附 base64 下载 */
export interface TraceGenerateResponse {
  ok: boolean
  error?: string
  name: string
  sizeKB: string
  files?: GeneratedFile[]
  /** base64 内容（所有大小均附） */
  doc?: string
  saveNote?: string
}

/** 回归生成响应：回归测试说明 + 回归测试记录两份文件，各附 base64 */
export interface RegressGenerateResponse {
  ok: boolean
  error?: string
  files: Array<{ name: string; sizeKB: string; path: string; doc?: string }>
  stats?: { items: number; cases: number; steps: number }
  issues?: Issue[]
  saveNote?: string
}

/** 追踪解析响应（12-追踪文档工具 v2）：统一 TraceTable + 问题清单 + 配对文档信息 */
export interface TraceParseResponse {
  ok: boolean
  error?: string
  traceType: 'outline' | 'spec' | 'report' | 'returnSpec'
  spec: import('../../src/core/trace/table.ts').TraceTable
  issues: Issue[]
  stats: { items: number; cases: number; steps: number }
  outline: { name: string; hash: string } | null
  /** 配对文档的识别类型（大纲=报告表 SRS 自动填；说明=SRS 留空人工补） */
  alignKind?: 'outline' | 'spec' | null
  primary: { name: string; hash: string }
}

/** 追踪解析（四 tab 第 1 步）：主文档 + 可选大纲（report/returnSpec 必须） */
export async function traceParse(
  mode: string,
  file: File,
  outline?: { hash?: string; file?: File }
): Promise<TraceParseResponse> {
  const form = new FormData()
  form.append('mode', mode)
  form.append('file', file)
  if (outline?.hash) form.append('outlineHash', outline.hash)
  if (outline?.file) form.append('outlineFile', outline.file)
  const res = await fetch('/api/trace/parse', { method: 'POST', body: form })
  return (await res.json()) as TraceParseResponse
}

export async function traceGenerate(
  traceType: string,
  rows: import('../../src/core/trace/table.ts').TraceRowVM[],
  primary: { name: string; hash?: string },
  configName: string,
  cols?: string[],
  docName?: string
): Promise<TraceGenerateResponse> {
  return post<TraceGenerateResponse>('/api/trace/generate', {
    traceType: traceType, rows: rows, primary: primary, configName: configName,
    ...(cols !== undefined && cols !== null ? { cols } : {}),
    ...(docName !== undefined && docName !== '' && docName !== '系统规格说明' ? { docName } : {})
  })
}

/** 追踪工具打开最近项目（按项目 sourceType 重建追踪表；outline 项目用当前 tab 的 mode） */
export async function traceOpen(id: string, mode?: string): Promise<TraceParseResponse> {
  return post<TraceParseResponse>('/api/trace/open', { id: id, mode: mode })
}


/** base64 → 浏览器下载 */
export function downloadBase64(base64: string, filename: string): void {
  // 大产物（几十~上百MB）也能顺畅下载：分块写入预分配数组避免高阶函数逐字符回调开销；URL 延迟 60s 回收防大文件未写完被释放
  const bin = atob(base64)
  const bytes = new Uint8Array(bin.length)
  const CHUNK = 65536
  for (let i = 0; i < bin.length; i += CHUNK) {
    const end = Math.min(i + CHUNK, bin.length)
    for (let j = i; j < end; j++) bytes[j] = bin.charCodeAt(j)
  }
  const blob = new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 60000)
}

export function base64KB(base64: string): string {
  return ((base64.length * 3) / 4 / 1024).toFixed(1)
}

/** 回归解析响应（F11/13-回归测试说明工具） */
export interface RegressParseResponse {
  ok: boolean
  error?: string
  draft: import('./types.ts').RegressDraft
  issues: Issue[]
  outline: { name: string; hash: string }
  primary: { name: string; hash: string }
  stats: { items: number; cases: number; steps: number }
}

/** 回归解析：测试记录（上传文件或项目库 hash）+ 配对大纲（项目库 hash 或新上传文件） */
export async function regressParse(
  record: { file?: File; hash?: string },
  outline?: { hash?: string; file?: File }
): Promise<RegressParseResponse> {
  const form = new FormData()
  if (record.file) form.append('file', record.file)
  if (record.hash) form.append('recordHash', record.hash)
  if (outline?.hash) form.append('outlineHash', outline.hash)
  if (outline?.file) form.append('outlineFile', outline.file)
  const res = await fetch('/api/regress/parse', { method: 'POST', body: form })
  return (await res.json()) as RegressParseResponse
}

/** 回归生成：勾选的大纲 caseId + 全局参数 → 回归测试说明与回归记录 docx */
export async function regressGenerate(
  outline: { name: string; hash: string },
  record: { name: string; hash: string },
  selected: string[],
  params: import('./types.ts').GlobalParams
): Promise<RegressGenerateResponse> {
  return post<RegressGenerateResponse>('/api/regress/generate', { outline, record, selected, params })
}

/** 报告生成响应（工具四 14-报告统计与需求符合性）：表38 产物 + 统计数目 + 告警 */
export interface ReportGenerateResponse {
  ok: boolean
  error?: string
  saveNote?: string
  files: Array<{ name: string; sizeKB: string; path?: string; doc?: string }>
  /** 未测试项逐项诊断（为什么没匹配上记录） */
  untestedDiag?: Array<{ no: number; name: string; cases: string[]; hints: string[] }>
  stats: {
    items: number
    outlineCases: number
    outlineSteps: number
    recordCases: number
    executedSteps: number
    failedSteps: number
    regCases: number
    regZero: number
    regLeft: number
    firstPass: number
    regPass: number
    firstFail: number
    regFail: number
    untested: number
  }
  issues: Issue[]
}

/** 工具四生成：大纲 + 首轮记录 +（可选）回归记录 → 软件测评报告（表38 需求符合性对照）。
 *  descMode：需求描述超长处理（smart=智能精简省略流程段（默认）/ clip=400字截断 / full=全文照排） */
export async function reportGenerate(
  input: { outline: { hash?: string; file?: File }; record: { hash?: string; file?: File }; regFile?: File | null; descMode?: string; proofMode?: 'lines' | 'merged' }
): Promise<ReportGenerateResponse> {
  const form = new FormData()
  if (input.outline.hash) form.append('outlineHash', input.outline.hash)
  if (input.outline.file) form.append('outlineFile', input.outline.file)
  if (input.record.hash) form.append('recordHash', input.record.hash)
  if (input.record.file) form.append('recordFile', input.record.file)
  if (input.regFile) form.append('regFile', input.regFile)
  form.append('descMode', input.descMode ?? 'smart')
  if (input.proofMode !== undefined) form.append('proofMode', input.proofMode)
  const res = await fetch('/api/report/generate', { method: 'POST', body: form })
  return (await res.json()) as ReportGenerateResponse
}

/* ---------------- 小工具集合（15-小工具集合） ---------------- */

/** 说明→记录 / 记录→说明 转换响应：一律带 base64（doc）供浏览器下载；path 为数据目录副本路径（可选） */
export interface ToolsConvertResponse {
  ok: boolean
  error?: string
  doc?: string
  path?: string
  saveNote?: string
  sizeKB?: string
  name?: string
  stats?: { cases: number; steps: number; tables?: number }
  issues?: Issue[]
}

export async function toolsConvert(
  mode: 'spec2rec' | 'rec2spec',
  file: File,
  params: GlobalParams
): Promise<ToolsConvertResponse> {
  const form = new FormData()
  form.append('file', file)
  form.append('params', JSON.stringify(params))
  const res = await fetch('/api/tools/' + mode, { method: 'POST', body: form })
  return (await res.json()) as ToolsConvertResponse
}

/** 单元格填充 / 清空 响应：一律带 base64（doc）供浏览器下载 */
export interface ToolsCellsResponse {
  ok: boolean
  error?: string
  doc?: string
  path?: string
  saveNote?: string
  sizeKB?: string
  hit?: number
  filled?: number
  cleared?: number
  rows?: string[][]
  tableCount?: number
}

export async function toolsCells(
  op: 'fill' | 'clear' | 'extract',
  file: File,
  fields: Record<string, string>
): Promise<ToolsCellsResponse> {
  const form = new FormData()
  form.append('file', file)
  for (const [k, v] of Object.entries(fields)) form.append(k, v)
  const res = await fetch('/api/tools/cells/' + op, { method: 'POST', body: form })
  return (await res.json()) as ToolsCellsResponse
}

/* ---------------- 记录交付体检（15-小工具集合 tab5） ---------------- */

export type CheckupKind = 'exec' | 'people' | 'id' | 'problem'

export interface CheckupProblem {
  kind: CheckupKind
  level: 'error' | 'warning'
  caseId: string
  caseName: string
  where: string
  detail: string
}

export interface CheckupReport {
  cases: number
  steps: number
  problems: CheckupProblem[]
  counts: Record<CheckupKind, number>
  passed: boolean
}

export interface ToolsCheckupResponse {
  ok: boolean
  error?: string
  report?: CheckupReport
  issues?: Issue[]
}

/** 记录交付体检：上传测试记录 → 问题清单（只读，不落盘） */
export async function toolsCheckup(file: File): Promise<ToolsCheckupResponse> {
  const form = new FormData()
  form.append('file', file)
  const res = await fetch('/api/tools/checkup', { method: 'POST', body: form })
  return (await res.json()) as ToolsCheckupResponse
}

/* ---------------- 外发清理（15-小工具集合 tab6） ---------------- */

export interface ToolsCleanupOptions {
  acceptRevisions: boolean
  clearComments: boolean
  clearProps: boolean
}

export interface ToolsCleanupResponse {
  ok: boolean
  error?: string
  doc?: string
  path?: string
  sizeKB?: string
  name?: string
  stats?: { revisions: number; comments: number; props: number; cellMarks: number }
  issues?: Issue[]
}

/** 外发清理：三项可多选；一律带 base64 供浏览器下载 */
export async function toolsCleanup(file: File, options: ToolsCleanupOptions): Promise<ToolsCleanupResponse> {
  const form = new FormData()
  form.append('file', file)
  form.append('options', JSON.stringify(options))
  const res = await fetch('/api/tools/cleanup', { method: 'POST', body: form })
  return (await res.json()) as ToolsCleanupResponse
}

/* ---------------- 测试项与用例统计（15-小工具集合 tab7） ---------------- */

export type StatsRound = 'first' | 'regress'

export interface StatsTypeCount {
  typeName: string
  count: number
}

export interface StatsCountBlock {
  /** 全部数目 */
  total: number
  /** 剔除静态类型后的数目 */
  dynamic: number
  /** 各类型明细（按文档出现顺序） */
  byType: StatsTypeCount[]
}

export interface DocStats {
  kind: 'outline' | 'doc'
  round: StatsRound
  /** 测试项（仅大纲有；说明/记录为 null） */
  items: StatsCountBlock | null
  /** 用例 · 表格口径（一张用例表算 1 个） */
  cases: StatsCountBlock
  /** 用例 · 步骤行口径（一步骤行算 1 个） */
  stepCases: StatsCountBlock
  unknownTypeCount: number
}

export interface ToolsStatsResponse {
  ok: boolean
  error?: string
  stats?: DocStats
  issues?: Issue[]
}

/** 测试项与用例统计：上传文档 → 三档数（全部 / 剔除静态 / 各类型）× 两种用例口径（只读，不落盘） */
export async function toolsStats(file: File, round: StatsRound): Promise<ToolsStatsResponse> {
  const form = new FormData()
  form.append('file', file)
  form.append('round', round)
  const res = await fetch('/api/tools/stats', { method: 'POST', body: form })
  return (await res.json()) as ToolsStatsResponse
}

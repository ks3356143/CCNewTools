import type { CaseRow, GlobalParams, ParseResponse, GenerateResponse, ProjectMeta, GeneratedFile, Issue } from './types.ts'

/** 长任务上下文：signal 用于取消（点「取消」即中断请求），taskId 让服务端上报真实阶段进度 */
export interface TaskCtx { signal?: AbortSignal; taskId?: string }

const taskHeaders = (ctx?: TaskCtx): Record<string, string> =>
  ctx?.taskId !== undefined && ctx.taskId !== '' ? { 'x-task-id': ctx.taskId } : {}

async function post<T>(url: string, body: unknown, ctx?: TaskCtx): Promise<T> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...taskHeaders(ctx) },
    body: JSON.stringify(body),
    signal: ctx?.signal
  })
  return (await res.json()) as T
}

/** multipart 上传（长任务可带 ctx） */
async function postForm<T>(url: string, form: FormData, ctx?: TaskCtx): Promise<T> {
  const res = await fetch(url, { method: 'POST', body: form, headers: taskHeaders(ctx), signal: ctx?.signal })
  return (await res.json()) as T
}

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url)
  return (await res.json()) as T
}

/** DELETE 请求，返回 JSON（失败时服务端一般也返回 JSON，交由调用方判断 ok） */
async function del<T>(url: string): Promise<T> {
  const res = await fetch(url, { method: 'DELETE' })
  return (await res.json()) as T
}

export async function parseOutline(file: File, ctx?: TaskCtx): Promise<ParseResponse> {
  const form = new FormData()
  form.append('file', file)
  return postForm<ParseResponse>('/api/parse', form, ctx)
}

export async function saveEdits(
  outline: { name: string; hash: string },
  cases: CaseRow[],
  progress?: { reviewed: number; suspects: number } | null
): Promise<void> {
  // 服务端拒绝（项目标识无效等）也必须当失败：否则界面会一直显示「已保存」
  const r = await post<{ ok: boolean; error?: string }>('/api/edits', { outline: outline, cases: cases, progress: progress })
  if (!r.ok) throw new Error(r.error ?? '保存失败')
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
export async function openProject(id: string, ctx?: TaskCtx): Promise<ParseResponse> {
  return post<ParseResponse>('/api/projects/open', { id: id }, ctx)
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
  const r = await post<{ ok: boolean; error?: string }>('/api/settings', { params: params, theme: theme })
  if (!r.ok) throw new Error(r.error ?? '保存失败')
}

export async function generate(outline: { name: string; hash: string }, cases: CaseRow[], params: GlobalParams, ctx?: TaskCtx): Promise<GenerateResponse> {
  return post<GenerateResponse>('/api/generate', { outline: outline, cases: cases, params: params }, ctx)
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
  /** 功能性能展示写进报告的条数（表38 之前的两张小表） */
  fp?: { funcs: number; perfs: number }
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
  /** 打开时发现项目类型不对（记录错存成说明）并已改归记录类 */
  migrated?: boolean
  primary: { name: string; hash: string }
}

/** 追踪解析（四 tab 第 1 步）：主文档 + 可选大纲（report/returnSpec 必须） */
export async function traceParse(
  mode: string,
  file: File,
  outline?: { hash?: string; file?: File },
  ctx?: TaskCtx
): Promise<TraceParseResponse> {
  const form = new FormData()
  form.append('mode', mode)
  form.append('file', file)
  if (outline?.hash) form.append('outlineHash', outline.hash)
  if (outline?.file) form.append('outlineFile', outline.file)
  return postForm<TraceParseResponse>('/api/trace/parse', form, ctx)
}

export async function traceGenerate(
  traceType: string,
  rows: import('../../src/core/trace/table.ts').TraceRowVM[],
  primary: { name: string; hash?: string },
  configName: string,
  cols?: string[],
  docName?: string,
  ctx?: TaskCtx
): Promise<TraceGenerateResponse> {
  return post<TraceGenerateResponse>('/api/trace/generate', {
    traceType: traceType, rows: rows, primary: primary, configName: configName,
    ...(cols !== undefined && cols !== null ? { cols } : {}),
    ...(docName !== undefined && docName !== '' && docName !== '系统规格说明' ? { docName } : {})
  }, ctx)
}

/** 追踪工具打开最近项目（按项目 sourceType 重建追踪表；outline 项目用当前 tab 的 mode） */
export async function traceOpen(id: string, mode?: string, ctx?: TaskCtx): Promise<TraceParseResponse> {
  return post<TraceParseResponse>('/api/trace/open', { id: id, mode: mode }, ctx)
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
  outline?: { hash?: string; file?: File },
  ctx?: TaskCtx
): Promise<RegressParseResponse> {
  const form = new FormData()
  if (record.file) form.append('file', record.file)
  if (record.hash) form.append('recordHash', record.hash)
  if (outline?.hash) form.append('outlineHash', outline.hash)
  if (outline?.file) form.append('outlineFile', outline.file)
  return postForm<RegressParseResponse>('/api/regress/parse', form, ctx)
}

/** 回归生成：勾选的大纲 caseId + 全局参数 → 回归测试说明与回归记录 docx */
export async function regressGenerate(
  outline: { name: string; hash: string },
  record: { name: string; hash: string },
  selected: string[],
  params: import('./types.ts').GlobalParams,
  ctx?: TaskCtx
): Promise<RegressGenerateResponse> {
  return post<RegressGenerateResponse>('/api/regress/generate', { outline, record, selected, params }, ctx)
}

/** 预览页一行（V2 人工编辑）：最终文字 + 规则版原文 + 是否人工改过 */
export interface ReportPreviewRow {
  no: number
  key: string
  source: string
  col3: string
  col4: string
  rule3: string
  rule4: string
  edited3: boolean
  edited4: boolean
  /** 列4 是大模型初稿时为模型名（界面标注用） */
  llm4?: string
  /** 列3 是大模型摘录时为模型名（界面标注用） */
  llm3?: string
}

/** 报告生成响应（工具四 14-报告统计与需求符合性）：表38 产物 + 统计数目 + 告警 */
export interface ReportGenerateResponse {
  ok: boolean
  error?: string
  /** 导出时缓存未命中（设置变了或服务重启过），需重新生成 */
  miss?: boolean
  saveNote?: string
  files: Array<{ name: string; sizeKB: string; path?: string; doc?: string }>
  /** 未测试项逐项诊断（为什么没匹配上记录） */
  untestedDiag?: Array<{ no: number; name: string; cases: string[]; hints: string[] }>
  /** 人工编辑组键（大纲 + 首轮记录） */
  editKey?: string
  /** 表38 各行（预览与人工编辑用） */
  rows?: ReportPreviewRow[]
  /** 人工改过的行数 */
  edited?: number
  /** 本次生成所用的设置（变了要重新生成才能导出） */
  settings?: { descMode: string; proofMode: string }
  /** 本次生成所用的输入文件名（变了说明结果对应上一组输入） */
  inputs?: { outline: string; record: string; reg: string }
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
  input: { outline: { hash?: string; file?: File }; record: { hash?: string; file?: File }; regFile?: File | null; descMode?: string; proofMode?: 'lines' | 'merged' },
  ctx?: TaskCtx
): Promise<ReportGenerateResponse> {
  const form = new FormData()
  if (input.outline.hash) form.append('outlineHash', input.outline.hash)
  if (input.outline.file) form.append('outlineFile', input.outline.file)
  if (input.record.hash) form.append('recordHash', input.record.hash)
  if (input.record.file) form.append('recordFile', input.record.file)
  if (input.regFile) form.append('regFile', input.regFile)
  form.append('descMode', input.descMode ?? 'smart')
  if (input.proofMode !== undefined) form.append('proofMode', input.proofMode)
  return postForm<ReportGenerateResponse>('/api/report/generate', form, ctx)
}

/** 工具四选文件预检：选完立刻识别文档类型（大纲 / 记录 / 说明），返回选错时的提示文案（null = 可以用）。
 *  预检请求本身失败（网络中断等）不拦，生成时仍会做真校验 */
export async function reportPrecheck(f: File, expect: 'outline' | 'record'): Promise<string | null> {
  const form = new FormData()
  form.append('file', f)
  form.append('expect', expect)
  let j: { ok: boolean; kind?: 'outline' | 'record' | 'spec' | 'unknown'; match?: boolean; reason?: string; error?: string }
  try {
    const res = await fetch('/api/report/precheck', { method: 'POST', body: form })
    j = (await res.json()) as typeof j
  } catch {
    return null
  }
  if (!j.ok) return j.error ?? '无法读取该文档'
  if (j.match === true) return null
  const name = f.name
  if (expect === 'outline') {
    if (j.kind === 'record') return `「${name}」是测试记录，不是测试大纲，请放到第 2 步或第 3 步`
    if (j.kind === 'spec') return `「${name}」是测试说明，不是测试大纲`
    if (j.kind === 'outline') return `「${name}」里有「测试项及方法」章节，但没有测试项表格，请确认是完整的大纲`
    return `「${name}」里没有「测试项及方法」章节，不是测试大纲`
  }
  if (j.kind === 'spec') return `「${name}」是测试说明，不是测试记录`
  if (j.kind === 'outline') return `「${name}」是测试大纲，不是测试记录`
  return `「${name}」里没有用例记录表，不是测试记录`
}

/** 编辑保存串成一条队列按顺序落盘；导出 / 生成前先等队列清空，否则「改完立刻点导出」会漏掉最后一改 */
let editQueue: Promise<unknown> = Promise.resolve()
function enqueue<T>(run: () => Promise<T>): Promise<T> {
  const p = editQueue.then(run)
  editQueue = p.then(() => {}, () => {})
  return p
}

/** 等已发出的编辑保存全部结束 */
export function reportEditsSettled(): Promise<unknown> {
  return editQueue
}

/** 保存一行的人工编辑（null = 该列恢复规则版，两列都 null = 整行恢复）。服务端拒绝返回 ok:false，网络中断抛错 */
export function reportSaveEdit(
  editKey: string,
  rowKey: string,
  col3: string | null,
  col4: string | null
): Promise<{ ok: boolean; error?: string; edited?: number }> {
  return enqueue(() => post('/api/report/edits', { editKey, rowKey, col3, col4 }))
}

/** 整组恢复规则版 */
export function reportClearEdits(editKey: string): Promise<{ ok: boolean; error?: string }> {
  return enqueue(() => post('/api/report/edits', { editKey, clearAll: true }))
}

/** 按人工编辑重新出报告（覆盖上一份）；缓存未命中时 ok=false 且 miss=true */
export async function reportExport(editKey: string, descMode: string, proofMode: string): Promise<ReportGenerateResponse> {
  return post<ReportGenerateResponse>('/api/report/export', { editKey, descMode, proofMode })
}

/* ---------------- 内网大模型（只服务需求符合性生成） ---------------- */

/** 一条已保存的大模型配置（密钥只留在服务端，前端只拿到「是否已保存」） */
export interface LlmProfileInfo { id: number; baseUrl: string; model: string; hasKey: boolean; preset: boolean }

/** 配置清单与当前使用的那条（active 为 0 表示还没保存过配置） */
export interface LlmConfigInfo {
  ok: boolean
  error?: string
  profiles: LlmProfileInfo[]
  active: number
}

export async function llmGetConfig(): Promise<LlmConfigInfo> {
  const res = await fetch('/api/llm/config')
  return (await res.json()) as LlmConfigInfo
}

/** 新增（id 为 0）或更新一条配置并设为当前；更新时 apiKey 留空表示沿用已保存的密钥。
 *  内置配置（preset）只记模型，地址和密钥固定 */
export function llmSaveConfig(c: { id: number; baseUrl: string; apiKey: string; model: string }): Promise<LlmConfigInfo> {
  return post<LlmConfigInfo>('/api/llm/config', c)
}

/** 切换到另一条已保存的配置 */
export function llmActivate(id: number): Promise<LlmConfigInfo> {
  return post<LlmConfigInfo>('/api/llm/config/activate', { id })
}

/** 获取模型列表（表单里的 Base URL / 密钥；密钥留空且地址就是当前配置时用已保存的） */
export function llmModels(baseUrl: string, apiKey: string): Promise<{ ok: boolean; error?: string; models?: string[] }> {
  return post('/api/llm/models', { baseUrl, apiKey })
}

/** 大模型生成列3 / 列4：起后台任务，立即返回任务号与总行数（内网模型慢，前端轮询进度）。
 *  only 传失败清单 [{ key, col }] 时只重试这些项，其余已成功的行不动 */
export function reportLlmStart(editKey: string, parallel: number, only?: Array<{ key: string; col: number }>): Promise<{ ok: boolean; error?: string; miss?: boolean; jobId?: string; total?: number }> {
  return post('/api/report/llm', only === undefined ? { editKey, parallel } : { editKey, parallel, only })
}

/** 任务进度与当前预览行（已完成的行已带大模型初稿；规则版原文仍在 rule3 / rule4，可逐格恢复） */
export interface ReportLlmStatus {
  ok: boolean
  error?: string
  miss?: boolean
  finished?: boolean
  cancelled?: boolean
  total?: number
  done?: number
  failed?: Array<{ no: number; key: string; col: 3 | 4; error: string }>
  rows?: ReportPreviewRow[]
}
export function reportLlmStatus(jobId: string): Promise<ReportLlmStatus> {
  return getJson<ReportLlmStatus>('/api/report/llm/status?id=' + encodeURIComponent(jobId))
}

/** 不带任务号：当前有没有大模型任务在跑（第二页重新挂载或刷新后据此接着轮询） */
export function reportLlmCurrent(): Promise<{ ok: boolean; active: boolean; jobId: string; total: number; done: number }> {
  return getJson('/api/report/llm/status')
}

/** 停止生成（已完成的行保留） */
export function reportLlmCancel(jobId: string): Promise<{ ok: boolean }> {
  return post('/api/report/llm/cancel', { jobId })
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
  params: GlobalParams,
  ctx?: TaskCtx
): Promise<ToolsConvertResponse> {
  const form = new FormData()
  form.append('file', file)
  form.append('params', JSON.stringify(params))
  return postForm<ToolsConvertResponse>('/api/tools/' + mode, form, ctx)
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
  fields: Record<string, string>,
  ctx?: TaskCtx
): Promise<ToolsCellsResponse> {
  const form = new FormData()
  form.append('file', file)
  for (const [k, v] of Object.entries(fields)) form.append(k, v)
  return postForm<ToolsCellsResponse>('/api/tools/cells/' + op, form, ctx)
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
export async function toolsCheckup(file: File, ctx?: TaskCtx): Promise<ToolsCheckupResponse> {
  const form = new FormData()
  form.append('file', file)
  return postForm<ToolsCheckupResponse>('/api/tools/checkup', form, ctx)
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
export async function toolsCleanup(file: File, options: ToolsCleanupOptions, ctx?: TaskCtx): Promise<ToolsCleanupResponse> {
  const form = new FormData()
  form.append('file', file)
  form.append('options', JSON.stringify(options))
  return postForm<ToolsCleanupResponse>('/api/tools/cleanup', form, ctx)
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
export async function toolsStats(file: File, round: StatsRound, ctx?: TaskCtx): Promise<ToolsStatsResponse> {
  const form = new FormData()
  form.append('file', file)
  form.append('round', round)
  return postForm<ToolsStatsResponse>('/api/tools/stats', form, ctx)
}

/* ---------------- 长任务通道与打开文件夹 ---------------- */

/** 任务进度（服务端在阶段边界发布；任务不存在返回 ok:false） */
export interface TaskStatus { ok: boolean; step: number; steps: number; text: string; done: number; total: number; cancelled: boolean; finished: boolean }
export function taskStatus(id: string): Promise<TaskStatus> {
  return getJson<TaskStatus>('/api/task?id=' + encodeURIComponent(id))
}

/** 取消任务：服务端在下一个阶段边界停下，不落盘、不建项目 */
export function taskCancel(id: string): Promise<{ ok: boolean }> {
  return post('/api/task/cancel', { id })
}

/** 在文件管理器里打开数据目录内的文件或文件夹（服务端只接受数据目录内的路径） */
export function openFolder(path: string): Promise<{ ok: boolean; error?: string; path?: string }> {
  return post('/api/open-folder', { path })
}

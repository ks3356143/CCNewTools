import { runWithProgress, isCancelled } from './progress.ts'
import { reactive, watch } from 'vue'
import { toast } from '@yusufceng1z/ding-vue'
import type { CaseRow, GenerateResponse, GlobalParams, GeneratedFile, Issue, ParseResponse, ProjectMeta, RegressDraft, TraceTable, TraceType } from './types.ts'
import type { TraceParseResponse, ReportGenerateResponse } from './api.ts'
import { parseOutline, saveEdits, saveSettings, generate, listProjects, openProject, traceParse, traceGenerate, traceOpen, regressParse, regressGenerate } from './api.ts'
import { activeSuspects } from './suspect.ts'
import { applyTraceEdits, countTraceEdits, loadTraceEdits, recordTraceEdit, revertTraceEdits, saveTraceEdits, traceEditsKey, type TraceEdits } from './traceEdits.ts'
import { DEFAULT_PARAMS } from '../../src/core/domain.ts'

/** 小工具集合的 tab 键（首页小卡直达对应工具用） */
export type ToolsTabKey = 'spec2rec' | 'rec2spec' | 'cells' | 'extract' | 'checkup' | 'cleanup' | 'stats'

export const store = reactive({
  /** 顶层视图：首页 / 工具一（大纲转换）/ 工具二（追踪文档生成）/ 工具三（回归测试说明）——11-工具集首页 */
  view: 'home' as 'home' | 'convert' | 'trace' | 'regress' | 'report' | 'tools',
  /** 小工具集合初始 tab（首页小卡点进来落在哪个工具；无状态工具，不进会话快照） */
  toolsTab: 'spec2rec' as ToolsTabKey,
  /** 工具一屏号（view === 'convert' 时有效）；0 无意义，屏切换由 view 承担 */
  screen: 1 as 1 | 2 | 3,
  theme: 'light',
  parsing: false,
  parsed: false,
  /** 当前打开的大纲项目已被删除（本屏删除或外部删除清空内存态）：步进器据此给出"重新解析"提示 */
  outlineDeleted: false,
  outline: { name: '', hash: '' },
  stats: { items: 0, cases: 0, steps: 0 },
  issues: [] as Issue[],
  cases: [] as CaseRow[],
  params: { ...DEFAULT_PARAMS } as GlobalParams,
  restored: { cases: 0, steps: 0, skipped: 0 },
  currentIdx: 0,
  genResult: null as { spec?: string; rec?: string; specName: string; recName: string; files?: GeneratedFile[]; recSkipped?: boolean; recNote?: string } | null,
  /** 生成完成时仍存在的疑问文案（doGenerate 算一次，完成页横幅与日志共用同一来源） */
  genWarnings: [] as string[],
  /** 可疑跳转的闪烁行（步骤下标，1.6s 后清空；Vue 状态而非手工 DOM class，重渲染不丢） */
  suspectFlash: null as number | null,
  projects: [] as ProjectMeta[],
  // —— 工具二：追踪文档生成（12-追踪文档工具 v2：四 tab 四类表；与工具一共用项目库，状态独立） ——
  traceScreen: 1 as 1 | 2,
  /** 当前 tab：大纲追踪 / 说明追踪 / 报告追踪 / 回归说明追踪 */
  traceType: 'spec' as TraceType,
  traceParsing: false,
  traceParsed: false,
  /** 解析失败原因（解析被拦/400 时常驻显示在第一屏上传区，toast 2.6s 后仍可见） */
  traceLastError: null as string | null,
  /** 主文档（outline/spec tab=大纲；report=测试记录；returnSpec=回归说明） */
  tracePrimary: { name: '', hash: '' } as { name: string; hash: string },
  /** report/returnSpec 配对的文档（大纲或说明，自动识别） */
  traceAlignOutline: null as { name: string; hash: string } | null,
  /** 配对文档识别类型：大纲=SRS 自动填；说明=SRS 留空人工补 */
  traceAlignKind: null as 'outline' | 'spec' | null,
  traceStats: { items: 0, cases: 0, steps: 0 },
  traceIssues: [] as Issue[],
  /** 统一追踪表（双层表头 + rows[vmerge]，全量列）；执行结果列编辑直接改 rows 的 cells */
  traceSpec: null as TraceTable | null,
  /** 列配置（勾选列变量名有序清单；null = 全量原序）。按 traceType 分存 localStorage */
  traceCols: null as string[] | null,
  traceGenerating: false,
  traceResult: null as { name: string; sizeKB: string; doc?: string; path?: string } | null,
  // —— 工具三：回归测试说明（F11/13-回归测试说明工具）——
  regressScreen: 1 as 1 | 2,
  regressParsing: false,
  /** 解析草稿：记录不通过用例 → 大纲匹配结果（类型分组），预览勾选的数据源 */
  regressDraft: null as RegressDraft | null,
  regressOutline: { name: '', hash: '' },
  /** 记录文档（primary）：解析后入项目库，生成时服务端读源副本 */
  regressPrimary: { name: '', hash: '' },
  regressGenerating: false,
  regressResult: null as Array<{ name: string; sizeKB: string; path?: string; doc?: string }> | null,
  // —— 工具四：报告统计与需求符合性（14）——
  /** 屏号：1 = 选输入并生成；2 = 表38 预览与人工编辑（V2，行多时不挤在第一页） */
  reportScreen: 1 as 1 | 2,
  /** 生成结果（统计、告警、表38 预览行）：第一页与第二页共用；只在内存，刷新后回第一页 */
  reportResult: null as ReportGenerateResponse | null,
  /** 第二页改过之后还没重新导出：第 1 页文件卡里的报告是改动前的版本 */
  reportFilesStale: false,
  /** 编辑存档 / 设置的保存状态（核对屏底栏与参数卡显示）：saving → saved；失败停在 failed，等用户点重试 */
  saveState: 'idle' as 'idle' | 'saving' | 'saved' | 'failed',
  /** 最近一次保存成功的时间（毫秒时间戳） */
  savedAt: 0,
  /** 追踪表手工修改（执行结果等可编辑列）的处数；traceRestored = 本次解析时从本地留存恢复的处数 */
  traceEditCount: 0,
  traceRestored: 0
})

// 验收深链（2026-10-22 UI 重验用）：?view=convert&screen=2 等让任意屏在首帧直接挂载——
// 预览面板隐藏态下 Vue 过渡冻结、无法切屏截图，深链绕开过渡；无参数时行为完全不变
if (typeof window !== 'undefined') {
  const q = new URLSearchParams(window.location.search)
  const v = q.get('view')
  if (v === 'home' || v === 'convert' || v === 'trace' || v === 'regress' || v === 'report' || v === 'tools') store.view = v
  const s = Number(q.get('screen'))
  if (store.view === 'convert' && (s === 1 || s === 2 || s === 3)) store.screen = s as 1 | 2 | 3
  const ts = Number(q.get('traceScreen'))
  if (store.view === 'trace' && (ts === 1 || ts === 2)) store.traceScreen = ts as 1 | 2
  // 验收演示数据（?demo=trace2）：注入最小示例追踪表——隐藏预览面板下无法运行切屏过渡，
  // 只能靠首帧挂载截图核对视觉；无参数时行为完全不变
  if (q.get('demo') === 'trace2') {
    store.view = 'trace'
    store.traceType = 'spec'
    store.traceParsed = true
    store.traceScreen = 2
    store.tracePrimary = { name: '演示-测试说明.docx', hash: 'demo' }
    store.traceAlignOutline = { name: '演示-测试大纲.docx', hash: 'demo-outline' }
    store.traceAlignKind = 'outline'
    store.traceStats = { items: 4, cases: 4, steps: 16 }
    store.traceSpec = {
      type: 'spec',
      vars: ['no', 'srsChapter', 'srsName', 'outlineChapter', 'itemName', 'itemItemId', 'caseName', 'caseId', 'remark'],
      heads: [
        { group: '序号', cols: ['序号'] },
        { group: '软件需求规格说明', cols: ['章节号', '章节名称'] },
        { group: '软件测试大纲', cols: ['大纲章节号', '测试项名称', '测试项标识'] },
        { group: '测试说明', cols: ['用例名称', '用例标识'] },
        { group: '备注', cols: ['备注'] }
      ],
      rows: [
        { cells: ['1', '4.1', '参数管理', '6.2.1.1', '参数查询项', 'XQ_A', '参数查询用例', 'YL_A_001', ''], span: [1, 2, 2, 2, 2, 2, 1, 1, 1] },
        { cells: ['2', '4.1', '参数管理', '6.2.1.1', '参数查询项', 'XQ_A', '参数设置用例', 'YL_A_002', ''], span: [1, 0, 0, 0, 0, 0, 1, 1, 1] },
        { cells: ['3', '4.2', '指令生成', '6.2.1.2', '指令生成项', 'XQ_B', '指令生成用例', 'YL_B_001', ''], span: [1, 1, 1, 1, 1, 1, 1, 1, 1] },
        { cells: ['4', '4.2', '指令生成', '6.2.1.2', '指令生成项', 'XQ_B', '指令校验用例', 'YL_B_002', ''], span: [1, 1, 1, 1, 1, 1, 1, 1, 1] }
      ]
    }
  }
}

/**
 * 全局 Toast（2026-11-21 起用 ding 弹层，用户点名库 @yusufceng1z/ding-vue）。
 * 统一 info 形态 + 2.6s 时长，沿用旧 toast 的行为口径；主题随应用深浅切换走 toast.configure。
 */
export function showToast(text: string): void {
  toast.info(text, { duration: 2600 })
}

/** 失败提示：停留 8 秒（错误文案往往较长，2.6 秒读不完）；成功类仍用 showToast */
export function showError(text: string): void {
  toast.error(text, { duration: 8000 })
}

/** 带一个操作按钮的提示（如「撤销」）；duration 到期自动消失 */
export function showToastAction(text: string, label: string, onClick: () => void, duration = 6000): void {
  toast.info(text, { duration: duration, action: { label: label, onClick: onClick } })
}

/** 请求没送达/中途断开时的统一文案（TypeError = fetch 层失败；其余取异常消息） */
function netErr(e: unknown): string {
  return e instanceof TypeError
    ? '无法连接本地服务：请求未送达或中途断开。请确认黑色控制台窗口仍在运行；反复出现时检查浏览器代理例外是否包含 127.0.0.1'
    : e instanceof Error ? e.message : '无法连接本地服务'
}

// —— 刷新恢复（2026-10-22 用户反馈：核对屏 F5 后回到首页，项目与核对进度全丢）——
// sessionStorage 天然是"同标签刷新保留、新标签为空"，无需嗅探 navigation type；
// 数据仍以项目存档为准，不额外复制。显式深链（?view=…）保持测试语义，不抢屏。
const SESSION_KEY = 'ccn:last-session'
interface LastSession {
  view: 'home' | 'convert' | 'trace' | 'regress' | 'report' | 'tools'
  screen: 1 | 2 | 3
  hash: string
  traceType: TraceType
  currentIdx: number
}

export function saveSession(): void {
  if (typeof window === 'undefined') return
  try {
    const data: LastSession = {
      view: store.view,
      screen: store.screen,
      hash: store.outline.hash,
      traceType: store.traceType,
      currentIdx: store.currentIdx
    }
    sessionStorage.setItem(SESSION_KEY, JSON.stringify(data))
  } catch { /* 隐私模式 / 存储禁用：静默 */ }
}

/** 刷新后恢复上次会话（新标签没有 sessionStorage，自然回首页）。
 *  口径自洽（2026-11-22 用户反馈"哪个工具刷新都该留在原工具"）：
 *  工具一还原项目与用例位置；工具二/三/四的规格与草稿只在内存里，刷新后留在本工具第 1 步；
 *  任何工具都不允许刷新后弹到别的工具（此前 report 落进 convert 兜底 + 旧 hash 会把工具一项目打开）。 */
export async function restoreSession(): Promise<void> {
  if (typeof window === 'undefined') return
  if (new URLSearchParams(window.location.search).has('view')) return
  let saved: LastSession | null = null
  try { saved = JSON.parse(sessionStorage.getItem(SESSION_KEY) ?? 'null') } catch { saved = null }
  if (!saved || saved.view === 'home') return
  if (saved.view === 'trace') {
    store.view = 'trace'
    store.traceType = TRACE_TABS.some(t => t.key === saved!.traceType) ? saved.traceType : 'spec'
    // 追踪表规格只在内存里，刷新后回选择页，不假装还能预览
    store.traceScreen = 1
    return
  }
  if (saved.view === 'regress') {
    // 回归草稿只在内存里，刷新后回第 1 步重新配对上传
    store.view = 'regress'
    store.regressScreen = 1
    return
  }
  if (saved.view === 'report') {
    // 工具四输入是屏内局部态：刷新后留在本工具重选（同工具二/三口径）
    store.view = 'report'
    store.reportScreen = 1
    return
  }
  if (saved.view === 'tools') {
    // 小工具集合无状态：刷新后留在本工具重新上传
    store.view = 'tools'
    return
  }
  // 只剩 convert 走项目还原；未知形态（存档损坏/更旧版本）留在首页，不猜
  if (saved.view !== 'convert') return
  store.view = 'convert'
  if (saved.screen === 1 || !saved.hash) {
    store.screen = 1
    return
  }
  // 项目 id = hash 前 12 位（src/server/projects.ts projectId），省一次项目列表 I/O
  const ok = await openProjectById(saved.hash.slice(0, 12), { silent: true })
  if (ok) {
    if (Number.isFinite(Number(saved.currentIdx))) goCase(Number(saved.currentIdx))
    store.screen = 2 // 完成屏不还原（生成结果只在内存）
  } else {
    store.screen = 1
  }
}

/** 生成前的必填闸门：顶部按钮态 / gen() / doGenerate() 共用同一规则与文案 */
export const REQUIRED_PARAMS_HINT = '请先填写测试人员与监测人员'
export function requiredParamsMissing(): boolean {
  return !store.params.tester?.trim() || !store.params.monitor?.trim()
}

/** 解析上传的大纲；返回 null = 成功，否则返回给用户看的错误文案（调用方常驻显示，不再只弹 toast） */
export async function doParse(file: File): Promise<string | null> {
  store.parsing = true
  try {
    const res = await runWithProgress(ctx => parseOutline(file, ctx), { text: '正在解析大纲…', inline: true })
    if (!res.ok) return res.error ?? '解析失败'
    applyParseResult(res)
    return null
  } catch (e) {
    if (isCancelled(e)) throw e // 取消由调用方复位界面，不当错误显示
    return netErr(e)
  } finally {
    store.parsing = false
  }
}

/** 解析结果统一落库到 store（上传解析与打开项目共用）；解析建档成功后刷新最近项目列表 */
function applyParseResult(res: ParseResponse): void {
  store.outline = res.outline
  store.stats = res.stats
  store.issues = res.issues
  store.cases = res.cases
  store.params = res.params
  store.theme = res.theme || 'light'
  store.restored = res.restored
  store.parsed = true
  store.outlineDeleted = false
  store.currentIdx = 0
  if (res.restored.cases > 0) {
    showToast('已恢复上次编辑：' + res.restored.cases + ' 处')
  }
  void loadProjects()
}

/** 拉取最近项目列表（失败静默，不影响主流程） */
export async function loadProjects(): Promise<void> {
  try {
    store.projects = await listProjects()
  } catch {
    // 静默
  }
}

/** 清空当前大纲的内存解析态（项目已删除时调用；标 outlineDeleted 供步进器给出准确提示） */
function clearOutlineState(): void {
  store.parsed = false
  store.outlineDeleted = true
  store.outline = { name: '', hash: '' }
  store.stats = { items: 0, cases: 0, steps: 0 }
  store.issues = []
  store.cases = []
  store.restored = { cases: 0, steps: 0, skipped: 0 }
  store.currentIdx = 0
  store.genResult = null
  store.genWarnings = []
  store.screen = 1
  try {
    sessionStorage.removeItem(SESSION_KEY)
  } catch { /* 隐私模式 / 存储禁用：静默 */ }
}

/** 删除项目后同步内存：删的正是当前打开的项目 → 清空解析态，步进器不再放行进核对屏 */
export function forgetProjectIfCurrent(id: string): boolean {
  if (!store.outline.hash || store.outline.hash.slice(0, 12) !== id) return false
  clearOutlineState()
  return true
}

// 进入核对屏前核对项目档案是否还在（第一屏「开始核对与编辑」按钮、问题跳转、步进器、
// 追踪项目打开都不经过 deleteProject 回调——其它标签页/资源管理器删掉 数据/项目/<id> 后，
// 仅凭内存态会把已不存在的项目带进第二屏）。初始 screen=2 的验收深链在 watch 注册前赋值，不触发。
watch(
  () => [store.view, store.screen] as const,
  ([v, s]) => {
    if (v !== 'convert' || s !== 2 || !store.parsed) return
    const id = store.outline.hash.slice(0, 12)
    if (!id) return
    void listProjects()
      .then(list => {
        store.projects = list
        if (store.screen !== 2 || !store.parsed) return // 检查期间已回到第一屏/换了大纲：不打断
        if (list.some(p => p.id === id)) return
        clearOutlineState()
        showToast('文件已删除，请重新解析')
      })
      .catch(() => { /* 服务异常不阻断核对（保持原行为） */ })
  }
)

/** 首页 → 进入工具；屏号保留（回首页不丢已上传大纲，重新进入仍在原屏）。
 *  小工具集合可带 tab 键（首页小卡直达对应工具） */
export function openTool(tool: 'convert' | 'trace' | 'regress' | 'report' | 'tools', toolsTab?: ToolsTabKey): void {
  store.view = tool
  if (tool === 'tools' && toolsTab !== undefined) store.toolsTab = toolsTab
}

/** 工具内返回首页；各工具各自的屏号与解析状态都保留 */
export function goHome(): void {
  store.view = 'home'
}

// —— 工具二：追踪文档生成（12-追踪文档工具 v2） ——

/** 追踪四 tab 定义（TraceScreen1 渲染用） */
export const TRACE_TABS: Array<{ key: TraceType; label: string; doc: string; hint: string }> = [
  { key: 'outline', label: '大纲追踪', doc: '大纲.docx', hint: '生成大纲附件2「测试项与软件需求规格说明对照表」' },
  { key: 'spec', label: '说明追踪', doc: '大纲.docx', hint: '生成测试说明「需求的可追踪性」追踪表' },
  { key: 'report', label: '报告追踪', doc: '测试记录.docx', hint: '生成报告附件2「软件满足软件需求规格说明对照表」' },
  { key: 'returnSpec', label: '回归说明', doc: '回归说明.docx', hint: '生成回归说明「需求的可追踪性」需求追溯表' }
]

/** report/returnSpec 需要配对大纲（SRS 与大纲章节号只有大纲里有） */
export function traceNeedsOutline(t: TraceType): boolean {
  return t === 'report' || t === 'returnSpec'
}

/** 切换 tab：丢弃旧解析结果（不同 tab 的表结构与上传要求不同） */
export function setTraceType(t: TraceType): void {
  if (store.traceType === t) return
  store.traceType = t
  resetTraceParse()
  store.traceCols = null
  store.traceScreen = 1
}

function resetTraceParse(): void {
  traceEdits = {}
  store.traceEditCount = 0
  store.traceRestored = 0
  store.traceParsing = false
  store.traceParsed = false
  store.traceLastError = null
  store.tracePrimary = { name: '', hash: '' }
  store.traceAlignOutline = null
  store.traceAlignKind = null
  store.traceStats = { items: 0, cases: 0, steps: 0 }
  store.traceIssues = []
  store.traceSpec = null
  store.traceResult = null
}

/** 追踪解析结果落库（trace/parse 与 trace/open 共用） */
function applyTraceResult(res: TraceParseResponse): void {
  store.tracePrimary = res.primary
  store.traceAlignOutline = res.outline
  store.traceAlignKind = res.alignKind ?? null
  store.traceStats = res.stats
  store.traceIssues = res.issues
  store.traceSpec = res.spec
  store.traceCols = loadTraceCols(res.spec)
  // 同一份文档上次手工改过的可编辑格（执行结果等）自动恢复（刷新、切页签后不丢）
  traceEditsKeyNow = traceEditsKey(res.traceType, res.primary.hash, res.outline?.hash ?? null)
  traceEdits = loadTraceEdits(window.localStorage, traceEditsKeyNow)
  store.traceEditCount = countTraceEdits(traceEdits)
  store.traceRestored = applyTraceEdits(res.spec, traceEdits)
  if (store.traceRestored > 0) showToast('已恢复上次手工修改 ' + store.traceRestored + ' 处')
  store.traceParsed = true
  store.traceResult = null
  void loadProjects()
}

/** 追踪表手工修改的本地留存（按表类型 + 文档哈希分键；见 traceEdits.ts） */
let traceEdits: TraceEdits = {}
let traceEditsKeyNow = ''

/** 预览里改了一格可编辑列：写回全量表并留存到本地（刷新 / 切页签后重新解析时恢复） */
export function setTraceCell(rowIdx: number, varName: string, value: string): void {
  const spec = store.traceSpec
  if (spec === null) return
  const col = spec.vars?.indexOf(varName) ?? -1
  const row = spec.rows[rowIdx]
  if (col < 0 || row === undefined || col >= row.cells.length) return
  const original = traceEdits[String(rowIdx)]?.[varName]?.o ?? row.cells[col]
  row.cells[col] = value
  recordTraceEdit(traceEdits, rowIdx, varName, value, original)
  store.traceEditCount = countTraceEdits(traceEdits)
  saveTraceEdits(window.localStorage, traceEditsKeyNow, traceEdits)
}

/** 预览里这一格是否手工改过（读 traceEditCount 让模板跟着刷新） */
export function isTraceCellEdited(rowIdx: number, varName: string): boolean {
  return store.traceEditCount >= 0 && traceEdits[String(rowIdx)]?.[varName] !== undefined
}

/** 清除这份表的全部手工修改（还原成解析原值）；返回还原处数 */
export function clearTraceEdits(): number {
  const spec = store.traceSpec
  if (spec === null) return 0
  const n = revertTraceEdits(spec, traceEdits)
  traceEdits = {}
  store.traceEditCount = 0
  saveTraceEdits(window.localStorage, traceEditsKeyNow, traceEdits)
  return n
}

/** 列配置存取（按 traceType 分键；配置里的变量名不在当前表全量 vars 里 → 视为过期，回全量） */
function traceColsKey(): string {
  return 'cn-trace-cols-' + store.traceType
}
function loadTraceCols(spec: TraceTable): string[] | null {
  try {
    const raw = localStorage.getItem(traceColsKey())
    if (raw === null) return null
    const cols = JSON.parse(raw) as string[]
    const vars = spec.vars ?? spec.heads.flatMap(g => g.cols)
    const ok = cols.length > 0 && cols.every(v => vars.includes(v)) && new Set(cols).size === cols.length
    return ok ? cols : null
  } catch {
    return null
  }
}
export function saveTraceCols(cols: string[] | null): void {
  store.traceCols = cols
  try {
    if (cols === null) localStorage.removeItem(traceColsKey())
    else localStorage.setItem(traceColsKey(), JSON.stringify(cols))
  } catch { /* localStorage 不可用（隐私模式）→ 仅内存 */ }
}

/** 四 tab 上传解析：主文档 + report/returnSpec 的大纲配对（项目库 hash 或新文件） */
export async function doTraceParse(file: File, outline?: { hash?: string; file?: File }): Promise<void> {
  store.traceParsing = true
  store.traceLastError = null
  try {
    const res = await runWithProgress(ctx => traceParse(store.traceType, file, outline, ctx), { text: '正在解析文档…' })
    if (!res.ok) {
      resetTraceParse() // 失败 = 没有解析结果：上一次成功的表不能留在内存里冒充本次结果
      store.traceLastError = res.error ?? '解析失败'
      showError(store.traceLastError)
      if (res.migrated === true) void loadProjects() // 配对候选其实是记录，已改归：刷新列表
      return
    }
    applyTraceResult(res)
  } catch (e) {
    resetTraceParse()
    if (isCancelled(e)) {
      showToast('已取消，本次解析没有保存')
      return
    }
    store.traceLastError = netErr(e)
    showError(store.traceLastError)
  } finally {
    store.traceParsing = false
  }
}

/** 追踪工具打开最近项目：服务端按项目类型重建追踪表（outline 项目按当前 tab 的表型） */
export async function openTraceProject(id: string): Promise<boolean> {
  store.traceParsing = true
  store.traceLastError = null
  try {
    const res = await runWithProgress(ctx => traceOpen(id, store.traceType, ctx), { text: '正在打开项目…' })
    if (!res.ok) {
      resetTraceParse()
      store.traceLastError = res.error ?? '打开失败'
      showError(store.traceLastError)
      if (res.migrated === true) void loadProjects() // 项目已改归别的页签：刷新最近项目列表
      return false
    }
    applyTraceResult(res)
    store.traceScreen = 2
    showToast('已打开项目')
    return true
  } catch (e) {
    resetTraceParse()
    if (isCancelled(e)) {
      showToast('已取消')
      return false
    }
    store.traceLastError = netErr(e)
    showError(store.traceLastError)
    return false
  } finally {
    store.traceParsing = false
  }
}

export async function doTraceGenerate(): Promise<boolean> {
  if (!store.traceParsed || store.traceSpec === null || store.traceSpec.rows.length === 0) {
    showToast('没有可生成的追踪表行')
    return false
  }
  store.traceGenerating = true
  try {
    // 上游文档实际书名（表头组名，2026-12-07）：从 spec.heads 里 sysChapter 所在组取
    const sysVar = store.traceSpec.vars?.indexOf('sysChapter') ?? -1
    let docName: string | undefined
    if (sysVar >= 0) {
      let n = 0
      for (const g of store.traceSpec.heads) { n += g.cols.length; if (n > sysVar) { docName = g.group; break } }
    }
    const spec = store.traceSpec
    const r = await runWithProgress(
      ctx => traceGenerate(store.traceType, spec.rows, store.tracePrimary, '', store.traceCols ?? undefined, docName, ctx),
      { text: '正在生成追踪表…' }
    )
    if (!r.ok) {
      showError(r.error ?? '生成失败')
      return false
    }
    if (r.saveNote) showToast(r.saveNote)
    store.traceResult = { name: r.name, sizeKB: r.sizeKB, doc: r.doc, path: r.files?.[0]?.path }
    return true
  } catch (e) {
    if (isCancelled(e)) {
      showToast('已取消，本次没有生成文件')
      return false
    }
    showError(netErr(e))
    return false
  } finally {
    store.traceGenerating = false
  }
}

// —— 工具三：回归测试说明（F11/13-回归测试说明工具） ——

/** 回归解析：记录（上传或项目库 hash）+ 配对大纲 → 不通过用例草稿；返回 null = 成功，否则返回错误文案 */
export async function doRegressParse(record: { file?: File; hash?: string }, outline?: { hash?: string; file?: File }): Promise<string | null> {
  store.regressParsing = true
  try {
    const res = await runWithProgress(ctx => regressParse(record, outline, ctx), { text: '正在解析测试记录…' })
    if (!res.ok) {
      clearRegressDraft() // 失败 = 没有草稿：上一次成功的草稿不能冒充本次结果
      return res.error ?? '解析失败'
    }
    store.regressDraft = res.draft
    store.regressOutline = res.outline
    store.regressPrimary = res.primary
    store.regressResult = null
    void loadProjects()
    return null
  } catch (e) {
    if (isCancelled(e)) throw e // 取消由调用方复位界面，不当错误显示
    clearRegressDraft()
    return netErr(e)
  } finally {
    store.regressParsing = false
  }
}

/** 清空回归解析态：配对大纲变更或删除当前解析的记录时调用（告警区随 draft 一起消失） */
export function clearRegressDraft(): void {
  store.regressDraft = null
  store.regressPrimary = { name: '', hash: '' }
  store.regressOutline = { name: '', hash: '' }
  store.regressResult = null
  if (store.regressScreen === 2) store.regressScreen = 1
}

/** 回归生成：勾选的大纲 caseId → 回归测试说明 docx；全局参数取设置（初始化/前提/设计人员） */
export async function doRegressGenerate(selected: string[]): Promise<boolean> {
  if (store.regressDraft === null || selected.length === 0) {
    showToast('请至少勾选一个用例')
    return false
  }
  store.regressGenerating = true
  try {
    const r = await runWithProgress(
      ctx => regressGenerate(store.regressOutline, store.regressPrimary, selected, store.params, ctx),
      { text: '正在生成回归测试说明…' }
    )
    if (!r.ok) {
      showError(r.error ?? '生成失败')
      return false
    }
    if (r.saveNote) showToast(r.saveNote)
    store.regressResult = r.files.map(f => ({ name: f.name, sizeKB: f.sizeKB, path: f.path, doc: f.doc }))
    return true
  } catch (e) {
    if (isCancelled(e)) {
      showToast('已取消，本次没有生成文件')
      return false
    }
    showError(netErr(e))
    return false
  } finally {
    store.regressGenerating = false
  }
}

/** 打开已有项目：服务端读源副本重新解析并恢复编辑；失败提示统一在此处理，调用方勿重复弹 */
export async function openProjectById(id: string, opts: { silent?: boolean } = {}): Promise<boolean> {
  store.parsing = true
  try {
    const res = await runWithProgress(ctx => openProject(id, ctx), { text: '正在打开项目…', inline: true })
    if (!res.ok) {
      showError(res.error ?? '打开失败')
      return false
    }
    applyParseResult(res)
    store.screen = 2
    if (!opts.silent) showToast('已打开项目')
    return true
  } catch (e) {
    if (isCancelled(e)) throw e
    showError(netErr(e))
    return false
  } finally {
    store.parsing = false
  }
}

// 编辑存档与设置各用各的防抖计时器（2026-10-01 检查发现：共用一个会互相清掉——
// 编辑步骤后 800ms 内改设置，编辑保存被 clearTimeout 静默丢弃）
let saveTimer: ReturnType<typeof setTimeout> | undefined
let settingsTimer: ReturnType<typeof setTimeout> | undefined
// 防抖窗口内的未落盘标记：pagehide 兜底只在真有待存数据时才发请求
let editsDirty = false
let settingsDirty = false

/** 核对进度随存档上报（可疑判定唯一入口在 suspect.ts，见 09 设计文档） */
function editProgress() {
  return {
    reviewed: store.cases.filter(c => c.reviewed).length,
    suspects: store.cases.reduce((n, c) => n + activeSuspects(c), 0)
  }
}

// 保存状态（2026-12-31 易用性优化）：原来失败被静默吞掉，界面一直写着「修改自动保存」；
// 现在保存中 / 已保存 / 保存失败都落到 store.saveState，失败停在 failed 等用户点「重试」。
let editsSaving = false
let settingsSaving = false
let editsFailed = false
let settingsFailed = false
function refreshSaveState(): void {
  if (editsSaving || settingsSaving) store.saveState = 'saving'
  else if (editsFailed || settingsFailed) store.saveState = 'failed'
  else {
    store.saveState = 'saved'
    store.savedAt = Date.now()
  }
}
function runEditsSave(): void {
  // 防抖窗口里项目被删 / 换了：这次没有可存的
  if (!store.parsed || store.outline.hash === '') return
  editsSaving = true
  editsFailed = false
  refreshSaveState()
  saveEdits(store.outline, store.cases, editProgress())
    .then(() => { editsSaving = false; refreshSaveState() })
    .catch(() => { editsSaving = false; editsFailed = true; refreshSaveState() })
}
function runSettingsSave(): void {
  settingsSaving = true
  settingsFailed = false
  refreshSaveState()
  saveSettings(store.params, store.theme)
    .then(() => { settingsSaving = false; refreshSaveState() })
    .catch(() => { settingsSaving = false; settingsFailed = true; refreshSaveState() })
}

export function scheduleSave(): void {
  if (!store.parsed) return
  editsDirty = true
  clearTimeout(saveTimer)
  saveTimer = setTimeout(() => {
    editsDirty = false
    runEditsSave()
  }, 800)
}

export function scheduleSettingsSave(): void {
  settingsDirty = true
  clearTimeout(settingsTimer)
  settingsTimer = setTimeout(() => {
    settingsDirty = false
    runSettingsSave()
  }, 800)
}

/** 立即保存（保存失败后的「重试」、Ctrl+S）：把还在防抖窗口里的改动马上存掉；上次失败的那一项也重存一次 */
export function flushSave(): void {
  clearTimeout(saveTimer)
  if (editsDirty || editsFailed) {
    editsDirty = false
    runEditsSave()
  }
  clearTimeout(settingsTimer)
  if (settingsDirty || settingsFailed) {
    settingsDirty = false
    runSettingsSave()
  }
}

// 防抖窗口内关标签页/关浏览器：最后一次编辑会随计时器一起丢（审计轮 2026-10-07 确认）。
// 兜底必须用同步 XHR——sendBeacon/fetch keepalive 有 64KB 上限，实测存档 27~123KB 会被
// 静默截断；本机回环同步写 <10ms，页面关闭前必达。pagehide 在关标签/刷新/关浏览器时都触发。
if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', () => {
    if (editsDirty) {
      editsDirty = false
      syncPost('/api/edits', { outline: store.outline, cases: store.cases, progress: editProgress() })
    }
    if (settingsDirty) {
      settingsDirty = false
      syncPost('/api/settings', { params: store.params, theme: store.theme })
    }
  })
}

function syncPost(path: string, body: unknown): void {
  try {
    const xhr = new XMLHttpRequest()
    xhr.open('POST', path, false)
    xhr.setRequestHeader('content-type', 'application/json')
    xhr.send(JSON.stringify(body))
  } catch {
    // 卸载路径尽力而为：失败无法补救，也不能阻塞页面关闭
  }
}

/** 工具一生成：说明 + 记录两份。进度与取消走长任务通道（页面内的生成卡片显示真实阶段） */
export async function doGenerate(): Promise<boolean> {
  if (requiredParamsMissing()) {
    showToast(REQUIRED_PARAMS_HINT)
    store.screen = 2
    return false
  }
  let res: GenerateResponse
  try {
    res = await runWithProgress(ctx => generate(store.outline, store.cases, store.params, ctx), { text: '正在准备生成…', inline: true })
  } catch (e) {
    if (isCancelled(e)) throw e // 取消由生成屏复位界面
    showError(netErr(e))
    return false
  }
  if (!res.ok) {
    showError(res.error ?? '生成失败')
    return false
  }
  // 疑问提醒（2026-10-01 用户反馈）：可疑未确认 / 用例未核对时必须明示，不能只报成功
  store.genWarnings = []
  const active = store.cases.filter(c => !c.excluded)
  const warnSus = active.reduce((n, c) => n + activeSuspects(c), 0)
  if (warnSus > 0) {
    store.genWarnings.push(`有 ${warnSus} 处切分可疑未确认，文档已按当前文本生成`)
  }
  const warnUnreviewed = active.filter(c => !c.reviewed).length
  if (warnUnreviewed > 0) {
    store.genWarnings.push(`有 ${warnUnreviewed} 个用例未核对`)
  }
  if (res.saveNote) showToast(res.saveNote)
  store.genResult = {
    spec: res.spec,
    rec: res.rec,
    specName: res.specName,
    recName: res.recName,
    files: res.files,
    recSkipped: res.recSkipped,
    recNote: res.recNote
  }
  return true
}

export function goCase(idx: number): void {
  store.suspectFlash = null
  if (idx >= 0 && idx < store.cases.length) store.currentIdx = idx
}

// 调试探针（M5 开发期使用，打包前保留无妨——本地单用户工具）
if (typeof window !== 'undefined') {
  ;(window as any).__store = store
  ;(window as any).__doParse = doParse // 隐藏面板下做数据级验证用（2026-10-13）
}

/**
 * 工具四 · 报告统计与需求符合性（14）：/api/report/generate、/api/report/precheck、/api/report/edits、/api/report/export。
 */
import { readDocx, type OfficeFile } from '../../core/parse/docx.ts'
import { extractOutline } from '../../core/parse/outline.ts'
import { extractRecordCases } from '../../core/parse/record.ts'
import { detectDocKind } from '../../core/tools/doc2doc.ts'
import { buildConfData, type ConfData } from '../../core/report/build.ts'
import type { DescMode } from '../../core/report/trim.ts'
import type { ProofMode } from '../../core/report/proof.ts'
import { reportPost } from '../../core/report/post.ts'
import { renderTemplate } from '../../core/render/docx.ts'
import { IssueCollector, DEFAULT_PARAMS } from '../../core/domain.ts'
import { sha132 } from '../../core/persistence.ts'
import { recordParse, recordGenerated, projectId, readProjectSource, loadProject, loadReportEdits, saveReportEdits, type ReportRowEdit, type ReportEdits } from '../projects.ts'
import { appendLog } from '../log.ts'
import { templateFile, logUploadStart, errMsg, readUpload, trySaveGenerated } from './shared.ts'
import { begin, isCancelled, phase, taskOf } from './task.ts'
import { resolveOutlineForRegress } from './regress.ts'
import { activeLlm, chat, polishMessages, cleanPolish, condense, metricMessages, metricSummaryMessages, cleanMetric, LEN_MAX, type LlmProfile, type ChatMessage } from './llm.ts'

/** 工具四选文件预检（遗留复查）：选完立刻用现有解析能力识别文档类型，选错就地报错，不必等点「生成」。只读不落盘。
 *  expect=outline → 大纲解析（没有「测试项及方法」章节即不是大纲）；
 *  expect=record → 先排除说明（带「终止条件 / 设计人员」，其用例表会被当记录表解析），再认用例记录表。 */
export async function apiReportPrecheck(req: Request): Promise<Response> {
  const form = await req.formData()
  const up = await readUpload(form, 'file', '预检')
  if (up === null) {
    return Response.json({ ok: false, error: '缺少上传文件' }, { status: 400 })
  }
  const expect = String(form.get('expect') ?? '')
  try {
    const buf = Buffer.from(up.bytes)
    // 整包只解一次：预检在选文件时就跑，大记录反复解包会明显卡顿；解包失败照旧抛给各自的 catch
    let office: OfficeFile | null = null
    const officeOf = (): OfficeFile => (office ??= readDocx(up.bytes))
    const isOutline = (): boolean => {
      try {
        extractOutline(officeOf(), new IssueCollector())
        return true
      } catch {
        return false
      }
    }
    if (expect === 'outline') {
      const iss = new IssueCollector()
      try {
        extractOutline(officeOf(), iss)
      } catch {
        return Response.json({ ok: true, kind: detectDocKind(buf), match: false })
      }
      // 有章节但没有测试项表格：不是完整的大纲，按选错拦下（否则会生成 0 行表38）
      const noTables = iss.issues.some(i => i.code === 'NO_TABLES')
      return Response.json({ ok: true, kind: 'outline', match: !noTables, ...(noTables ? { reason: 'noTables' } : {}) })
    }
    const kind = detectDocKind(buf)
    if (kind === 'spec') return Response.json({ ok: true, kind, match: false })
    if (extractRecordCases(officeOf(), new IssueCollector()).length > 0) {
      return Response.json({ ok: true, kind: 'record', match: true })
    }
    return Response.json({ ok: true, kind: isOutline() ? 'outline' : kind, match: false })
  } catch (e) {
    return Response.json({ ok: false, error: '无法读取该文档：' + errMsg(e) }, { status: 400 })
  }
}

// —— V2 预览页人工编辑（2026-12-29）——

/** 编辑组键：大纲项目 id + 首轮记录项目 id（表38 只取决于这两份文档，回归记录不改表38 内容） */
const EDIT_KEY_RE = /^[0-9a-f]{12}-[0-9a-f]{12}$/
const MAX_EDIT_LEN = 20000

/** 预览页一行：最终文字 + 规则版原文 + 是否人工改过（痕迹只在界面，报告产物里不留） */
export interface PreviewRow {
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

function normDescMode(raw: unknown): DescMode {
  return raw === 'clip' || raw === 'full' || raw === 'smart' ? raw : 'brief'
}
function normProofMode(raw: unknown): ProofMode {
  return raw === 'merged' ? 'merged' : 'lines'
}
const editedCount = (rows: PreviewRow[]): number => rows.filter(r => r.edited3 || r.edited4).length

/** 规则版行 + 人工编辑 → 预览 / 渲染用行（编辑只覆盖列3、列4） */
function withEdits(data: ConfData, editKey: string): PreviewRow[] {
  const set = loadReportEdits(editKey.slice(0, 12)).sets[editKey]
  return data.rows.map(r => {
    const e = set?.[r.key]
    return {
      no: r.no,
      key: r.key,
      source: r.source,
      col3: e?.c3 ?? r.metric,
      col4: e?.c4 ?? r.result,
      rule3: r.metric,
      rule4: r.result,
      edited3: e?.c3 !== undefined,
      edited4: e?.c4 !== undefined,
      llm4: e?.llm?.model,
      llm3: e?.llm3?.model
    }
  })
}

/** 渲染 + 落盘副本（覆盖上一份）+ 响应体（生成与导出共用） */
function deliver(outlineId: string, rows: PreviewRow[], data: ConfData, extra: Record<string, unknown>): Response {
  const docBuf = reportPost(renderTemplate(templateFile('报告模板.docx'), {
    confRows: rows.map(r => ({ no: r.no, source: r.source, metric: r.col3, result: r.col4 })),
    t26Rows: data.t26Rows,
    // 功能性能展示：两张小表各有条件块，没有数据时整块不渲染
    showFuncList: data.fpFuncRows.length > 0,
    fpFuncRows: data.fpFuncRows,
    showPerfList: data.fpPerfRows.length > 0,
    fpPerfRows: data.fpPerfRows,
    ...data.vars
  }))
  const sr = trySaveGenerated(outlineId, '软件测评报告-生成.docx', docBuf)
  return Response.json({
    ok: true,
    ...(sr.note ? { saveNote: sr.note } : {}),
    files: [{ ...sr.info, doc: docBuf.toString('base64') }],
    fp: { funcs: data.fpFuncRows.length, perfs: data.fpPerfRows.length },
    ...extra
  })
}

/** 上次构建缓存：导出时只重渲染、不再解析大文档（单进程本地服务，保留最近 3 组） */
interface CachedBuild { data: ConfData; descMode: DescMode; proofMode: ProofMode }
const buildCache = new Map<string, CachedBuild>()
function remember(editKey: string, v: CachedBuild): void {
  buildCache.set(editKey, v)
  if (buildCache.size > 3) buildCache.delete(buildCache.keys().next().value as string)
}

/** 保存人工编辑：一行的列3 / 列4 覆盖文本（null = 该列恢复规则版，两列都 null = 整行恢复）；clearAll = 整组恢复。
 *  存进大纲项目的 报告编辑.json（随数据目录带走）。 */
export async function apiReportEdits(req: Request): Promise<Response> {
  let body: { editKey?: unknown; rowKey?: unknown; col3?: unknown; col4?: unknown; clearAll?: unknown }
  try {
    body = (await req.json()) as typeof body
  } catch {
    return Response.json({ ok: false, error: '请求格式错误' }, { status: 400 })
  }
  const editKey = String(body.editKey ?? '')
  if (!EDIT_KEY_RE.test(editKey)) {
    return Response.json({ ok: false, error: '编辑标识无效，请重新生成报告' }, { status: 400 })
  }
  const outlineId = editKey.slice(0, 12)
  if (loadProject(outlineId) === null) {
    return Response.json({ ok: false, error: '大纲项目不存在或已删除，请重新生成报告' }, { status: 400 })
  }
  const all = loadReportEdits(outlineId)
  if (body.clearAll === true) {
    delete all.sets[editKey]
    saveReportEdits(outlineId, all)
    return Response.json({ ok: true, edited: 0 })
  }
  const rowKey = String(body.rowKey ?? '')
  const cell = (v: unknown): string | null => {
    if (v === null) return null
    if (typeof v !== 'string') throw new Error('编辑内容必须是文本')
    if (v.length > MAX_EDIT_LEN) throw new Error('单格内容超过 ' + MAX_EDIT_LEN + ' 字上限')
    return v.replace(/\r\n?/g, '\n')
  }
  let c3: string | null
  let c4: string | null
  try {
    c3 = cell(body.col3)
    c4 = cell(body.col4)
  } catch (e) {
    return Response.json({ ok: false, error: errMsg(e) }, { status: 400 })
  }
  // 行键一定是「测试项标识 + \0 + 章节号」（撞键再加 \0#序号）：不含 \0 的一律不是真行键，也挡掉 __proto__ 之类
  if (rowKey === '' || rowKey.length > 200 || !rowKey.includes('\0')) {
    return Response.json({ ok: false, error: '编辑请求无效' }, { status: 400 })
  }
  const cached = buildCache.get(editKey)
  if (cached !== undefined && !cached.data.rows.some(r => r.key === rowKey)) {
    return Response.json({ ok: false, error: '该行不在当前报告里，请重新生成后再编辑' }, { status: 400 })
  }
  const set = all.sets[editKey] ?? {}
  if (c3 === null && c4 === null) {
    delete set[rowKey]
  } else {
    const next: ReportRowEdit = {}
    if (c3 !== null) next.c3 = c3
    if (c4 !== null) next.c4 = c4
    set[rowKey] = next
  }
  all.sets[editKey] = set
  saveReportEdits(outlineId, all)
  return Response.json({ ok: true, edited: Object.keys(set).length })
}

/** 导出：按人工编辑重新出报告（覆盖上一份）。命中上次构建缓存时只重渲染；
 *  设置变了或服务重启过 → 409，前端提示点「生成报告」。 */
export async function apiReportExport(req: Request): Promise<Response> {
  let body: { editKey?: unknown; descMode?: unknown; proofMode?: unknown }
  try {
    body = (await req.json()) as typeof body
  } catch {
    return Response.json({ ok: false, error: '请求格式错误' }, { status: 400 })
  }
  const editKey = String(body.editKey ?? '')
  const descMode = normDescMode(body.descMode)
  const proofMode = normProofMode(body.proofMode)
  if (!EDIT_KEY_RE.test(editKey)) {
    return Response.json({ ok: false, error: '编辑标识无效，请重新生成报告' }, { status: 400 })
  }
  // 大纲项目已删：编辑已随项目清空，再导出只会得到一份丢掉人工修改的报告并重建孤儿目录
  if (loadProject(editKey.slice(0, 12)) === null) {
    return Response.json({ ok: false, error: '大纲项目不存在或已删除，请重新生成报告' }, { status: 400 })
  }
  const cached = buildCache.get(editKey)
  if (cached === undefined || cached.descMode !== descMode || cached.proofMode !== proofMode) {
    return Response.json({ ok: false, miss: true, error: '设置已变更或服务已重启，请点「生成报告」重新生成后再导出' }, { status: 409 })
  }
  try {
    const rows = withEdits(cached.data, editKey)
    appendLog(`导出报告：人工编辑 ${editedCount(rows)} 行`)
    return deliver(editKey.slice(0, 12), rows, cached.data, { rows, edited: editedCount(rows) })
  } catch (e) {
    const msg = errMsg(e)
    appendLog('ERROR ' + msg)
    return Response.json({ ok: false, error: msg }, { status: 400 })
  }
}

/** 工具四生成（14）：大纲 + 首轮记录（项目库或现场上传）+ 回归记录（可选上传）→ 表38 需求符合性对照。
 *  v1 范围（用户拍板"重点是需求符合性，先做一版"）：只生成表38，其余批注位置留原文，看效果后铺开 */
export async function apiReportGenerate(req: Request): Promise<Response> {
  logUploadStart(req, '报告')
  const t = taskOf(req)
  await begin(t, '正在接收上传…')
  const form = await req.formData()
  const outlineFile = form.get('outlineFile')
  let outline: Awaited<ReturnType<typeof resolveOutlineForRegress>>
  try {
    outline = await phase(t, '正在解析配对大纲…', () => resolveOutlineForRegress(String(form.get('outlineHash') ?? ''), outlineFile instanceof File ? outlineFile : null))
  } catch (e) {
    if (isCancelled(e)) throw e
    return Response.json({ ok: false, error: '配对大纲解析失败：' + errMsg(e) }, { status: 400 })
  }
  if ('err' in outline) return Response.json({ ok: false, error: outline.err }, { status: 400 })
  const ol = outline

  // 首轮记录：项目库 hash 或现场上传（现场上传自动建档，之后可从项目库直开）
  const recordHash = String(form.get('recordHash') ?? '')
  let rname = ''
  let rb: Uint8Array
  let rhash = ''
  let freshUpload = false
  const rup = await readUpload(form, 'recordFile', '首轮记录')
  if (rup !== null) {
    rname = rup.name
    rb = rup.bytes
    rhash = sha132(rb)
    freshUpload = true
  } else if (recordHash !== '') {
    const src = readProjectSource(recordHash, 'record')
    if (src === null) {
      return Response.json({ ok: false, error: '首轮记录项目无效或没有源文件副本，请重新选择或上传' }, { status: 400 })
    }
    rname = src.meta.name
    rhash = src.meta.hash
    rb = src.bytes
  } else {
    return Response.json({ ok: false, error: '缺少首轮测试记录（从项目库选择或上传）' }, { status: 400 })
  }

  // 回归记录：可选，仅现场上传（不入项目库，避免混进工具三的「最近测试记录」列表）
  const gup = await readUpload(form, 'regFile', '回归记录')
  const gb: Uint8Array | null = gup !== null ? gup.bytes : null
  const gname = gup !== null ? gup.name : ''

  try {
    // 接收上传 + 解析大纲 + 读取 / 解析首轮记录 +（读取 / 解析回归记录）+ 生成表38 + 套回编辑 +（保存记录项目）+ 渲染并保存
    if (t !== null) t.steps = 7 + (gb !== null ? 2 : 0) + (freshUpload ? 1 : 0)
    const issues = new IssueCollector()
    const office = await phase(t, '正在读取首轮记录…', () => readDocx(rb))
    const records = await phase(t, '正在解析首轮记录…', () => extractRecordCases(office, issues))
    if (records.length === 0) {
      return Response.json({ ok: false, error: issues.issues.find(i => i.level === 'error')?.message ?? '首轮测试记录中没有用例记录表' }, { status: 400 })
    }
    let regRecords: ReturnType<typeof extractRecordCases> = []
    if (gb !== null) {
      const gOffice = await phase(t, '正在读取回归记录…', () => readDocx(gb))
      regRecords = await phase(t, '正在解析回归记录…', () => extractRecordCases(gOffice, new IssueCollector()))
      if (regRecords.length === 0) {
        return Response.json({ ok: false, error: '回归测试记录中没有用例记录表，请确认上传的文档正确' }, { status: 400 })
      }
    }
    // 需求描述超长处理模式（2026-11-24）：smart=智能精简省略流程段（默认）/ clip=400字截断 / full=全文
    const descMode = normDescMode(form.get('descMode'))
    // 测评结果写法（2026-12-25）：lines=逐子项分行（默认）；merged=同骨架合并 + 相近要点聚类并成一段
    const proofMode = normProofMode(form.get('proofMode'))
    const data = await phase(t, '正在生成表38…', () => buildConfData(ol.parsed, records, regRecords, DEFAULT_PARAMS, descMode, proofMode))
    const t0 = Date.now()
    const outlineId = projectId(ol.info.hash)
    const editKey = outlineId + '-' + projectId(rhash)
    const rows = await phase(t, '正在套回人工编辑…', () => {
      const r = withEdits(data, editKey)
      remember(editKey, { data, descMode, proofMode })
      return r
    })
    if (freshUpload) {
      const rstats = { items: ol.parsed.stats.items, cases: records.length, steps: records.reduce((a, r) => a + r.stepCount, 0) }
      await phase(t, '正在保存记录项目…', () => recordParse(rname, rhash, rb, rstats, 'record', ol.info.hash))
    }
    return await phase(t, '正在渲染并保存报告…', () => {
    appendLog(
      `生成报告：${ol.info.name} + ${rname}` + (gb !== null ? ` + ${gname}` : '') +
      `，表38 ${data.rows.length} 行（首轮通过 ${data.stats.firstPass} / 回归通过 ${data.stats.regPass} / 待回归核验 ${data.stats.firstFail + data.stats.regFail} / 未测试 ${data.stats.untested}），人工编辑 ${editedCount(rows)} 行，${Date.now() - t0}ms`
    )
    recordGenerated(ol.info.hash)
    if (!freshUpload && recordHash !== '') recordGenerated(rhash)
    return deliver(outlineId, rows, data, {
      editKey,
      rows,
      edited: editedCount(rows),
      settings: { descMode, proofMode },
      inputs: { outline: ol.info.name, record: rname, reg: gname },
      stats: data.stats,
      issues: [...issues.issues, ...data.issues],
      untestedDiag: data.untestedDiag
    })
    })
  } catch (e) {
    if (isCancelled(e)) throw e
    const msg = errMsg(e)
    appendLog('ERROR ' + msg)
    return Response.json({ ok: false, error: msg }, { status: 400 })
  }
}

// —— 大模型生成列4：后台任务 + 进度轮询（2026-12-30 内网反馈：一次请求等几分钟，看不到进度）——

interface LlmJob {
  id: string
  editKey: string
  outlineId: string
  total: number
  done: number
  failed: Array<{ no: number; key: string; col: 3 | 4; error: string }>
  finished: boolean
  cancelled: boolean
  controllers: Set<AbortController>
}
let llmJob: LlmJob | null = null

interface LlmTask { r: PreviewRow; col: 3 | 4 }

async function runLlmJob(
  job: LlmJob, cached: CachedBuild, tasks: LlmTask[],
  all: ReportEdits, set: Record<string, ReportRowEdit>, cfg: Omit<LlmProfile, 'id'>, parallel: number
): Promise<void> {
  const queue = [...tasks]
  const worker = async (): Promise<void> => {
    while (queue.length > 0 && !job.cancelled) {
      const { r, col } = queue.shift() as LlmTask
      const ac = new AbortController()
      job.controllers.add(ac)
      /** 发给模型；网关超时（502 / 503 / 504）是暂时性的，隔 3 秒再试一次（2026-12-31 内网诊断：nginx 60 秒读超时） */
      const ask = async (msgs: ChatMessage[]): Promise<string> => {
        for (let attempt = 1; ; attempt++) {
          try {
            return await chat(cfg.baseUrl, cfg.apiKey, cfg.model, msgs, ac.signal)
          } catch (e) {
            if (attempt >= 2 || job.cancelled || !/HTTP (?:502|503|504)\b/.test(errMsg(e))) throw e
            await Bun.sleep(3000)
          }
        }
      }
      try {
        const at = new Date().toISOString()
        if (col === 4) {
          const msgs = polishMessages(r.col3, r.rule4, cached.data.evidence.get(r.key))
          let text = cleanPolish(await ask(msgs), cached.proofMode, r.rule4)
          // 超过字数上限再精炼一遍（内网反馈「有些非常长」）；第二遍失败或没变短就保留第一遍
          if (text.length > LEN_MAX) {
            try {
              text = await condense(cfg.baseUrl, cfg.apiKey, cfg.model, text, cached.proofMode, r.rule4, ac.signal)
            } catch {
              // 保留第一遍
            }
          }
          if (text.length > 1500) throw new Error('模型输出过长（超过 1500 字），疑似异常，已丢弃')
          set[r.key] = { ...set[r.key], c4: text, llm: { model: cfg.model, at: at } }
        } else {
          // 需求描述为空（「/」「--」）的行：按测试子项内容总结出指标；描述太多的行：摘出概括句
          const ev = cached.data.evidence.get(r.key)
          const msgs = ev?.item.reqEmpty === true ? metricSummaryMessages(ev.item) : metricMessages(ev?.item.reqDesc ?? '')
          const text = cleanMetric(await ask(msgs))
          if (text.length > 400) throw new Error('模型摘出的需求描述过长（超过 400 字），已丢弃')
          set[r.key] = { ...set[r.key], c3: text, llm3: { model: cfg.model, at: at } }
        }
        all.sets[job.editKey] = set
        saveReportEdits(job.outlineId, all)   // 逐行落盘：中途停止或服务重启，已完成的行不丢
        job.done++
      } catch (e) {
        if (!job.cancelled) {
          const msg = errMsg(e)
          job.failed.push({ no: r.no, key: r.key, col: col, error: (col === 3 ? '列3：' : '') + msg })
        }
      } finally {
        job.controllers.delete(ac)
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(parallel, queue.length) }, worker))
  job.finished = true
  appendLog(`大模型生成列3 / 列4：${job.cancelled ? '已停止，' : ''}成功 ${job.done} 项，失败 ${job.failed.length} 项（模型 ${cfg.model}）`)
}

/** POST /api/report/llm { editKey, parallel?, only? }：起生成任务，立即返回任务号与总行数（2026-12-30 用户口径：只用在内网大模型 + 需求符合性生成）。
 *  列4 以规则版为底稿逐行生成；列3 需求描述太多（被规则精简过）的行摘出概括句。结果按人工编辑落盘（可逐格恢复规则版）；模型不可用时规则版原样保留。
 *  未测试的行不生成；人工改过的行不覆盖；大模型初稿行重新生成时会刷新。
 *  only（2026-12-30 内网反馈「失败的只重试失败项，不要全量重新生成」）：[{ key, col }] 清单，只生成清单里这些项，其余已成功的行不动。 */
export async function apiReportLlm(req: Request): Promise<Response> {
  let body: { editKey?: unknown; parallel?: unknown; only?: unknown }
  try {
    body = (await req.json()) as typeof body
  } catch {
    return Response.json({ ok: false, error: '请求格式错误' }, { status: 400 })
  }
  const editKey = String(body.editKey ?? '')
  if (!EDIT_KEY_RE.test(editKey)) {
    return Response.json({ ok: false, error: '编辑标识无效，请重新生成报告' }, { status: 400 })
  }
  const outlineId = editKey.slice(0, 12)
  if (loadProject(outlineId) === null) {
    return Response.json({ ok: false, error: '大纲项目不存在或已删除，请重新生成报告' }, { status: 400 })
  }
  const cached = buildCache.get(editKey)
  if (cached === undefined) {
    return Response.json({ ok: false, miss: true, error: '服务已重启，请回第一页重新生成后再用大模型生成' }, { status: 409 })
  }
  if (llmJob !== null && !llmJob.finished) {
    return Response.json({ ok: false, error: '正在生成中，请等它结束或先点「停止」' }, { status: 409 })
  }
  const cfg = activeLlm()
  if (cfg.baseUrl === '' || cfg.model === '') {
    return Response.json({ ok: false, error: '请先点「获取模型」并选中模型' }, { status: 400 })
  }
  const rows = withEdits(cached.data, editKey)
  const all = loadReportEdits(outlineId)
  const set = all.sets[editKey] ?? {}
  const tasks: LlmTask[] = []
  for (const r of rows) {
    const e = set[r.key]
    // 列3：需求描述被规则精简过的行（描述太多）摘出概括句；需求描述为空（「/」「--」）的行按测试子项内容总结出指标；人工改过列3 的不覆盖
    const ev = cached.data.evidence.get(r.key)
    if ((ev?.item.trimmed === true || ev?.item.reqEmpty === true) && (e?.c3 === undefined || e?.llm3 !== undefined)) tasks.push({ r: r, col: 3 })
    // 列4：未测试的行不生成；人工改过列4 的不覆盖；大模型初稿行重新生成时会刷新
    if (!/未测试$/.test(r.rule4) && (e?.c4 === undefined || e?.llm !== undefined)) tasks.push({ r: r, col: 4 })
  }
  if (tasks.length === 0) {
    return Response.json({ ok: false, error: '没有可生成的行（未测试的行与人工改过的行不重写）' }, { status: 400 })
  }
  // only：只重试清单里的失败项（行键 + 列）；清单里的项若已不可生成（被人工改过等）就跳过
  const only = Array.isArray(body.only)
    ? body.only.filter((o): o is { key: string; col: 3 | 4 } =>
      typeof o === 'object' && o !== null && typeof (o as { key?: unknown }).key === 'string' &&
      ((o as { col?: unknown }).col === 3 || (o as { col?: unknown }).col === 4))
    : null
  const picked = only === null ? tasks : tasks.filter(t => only.some(o => o.key === t.r.key && o.col === t.col))
  if (picked.length === 0) {
    return Response.json({ ok: false, error: '没有可重试的失败项（可能已被人工修改）' }, { status: 400 })
  }
  const parallel = Math.min(8, Math.max(1, Math.round(Number(body.parallel) || 3)))
  const job: LlmJob = {
    id: crypto.randomUUID(), editKey: editKey, outlineId: outlineId, total: picked.length,
    done: 0, failed: [], finished: false, cancelled: false, controllers: new Set()
  }
  llmJob = job
  void runLlmJob(job, cached, picked, all, set, cfg, parallel)
  return Response.json({ ok: true, jobId: job.id, total: job.total })
}

/** GET /api/report/llm/status?id=：任务进度（已完成 / 总数 / 失败清单）与当前预览行（已完成的行已带大模型初稿） */
export function apiReportLlmStatus(url: URL): Response {
  const job = llmJob
  const id = url.searchParams.get('id')
  // 不带 id：只回「有没有任务在跑」（第二页重新挂载或刷新后据此接着轮询）
  if (id === null) {
    const cur = job !== null && !job.finished ? job : null
    return Response.json({
      ok: true, active: cur !== null, jobId: cur?.id ?? '', total: cur?.total ?? 0,
      done: cur?.done ?? 0, failed: cur?.failed ?? []
    })
  }
  if (job === null || job.id !== id) {
    return Response.json({ ok: false, error: '任务不存在或服务已重启' }, { status: 404 })
  }
  const cached = buildCache.get(job.editKey)
  if (cached === undefined) {
    return Response.json({ ok: false, miss: true, error: '服务已重启，请回第一页重新生成后再用大模型生成' }, { status: 409 })
  }
  const rows = withEdits(cached.data, job.editKey)
  return Response.json({
    ok: true, finished: job.finished, cancelled: job.cancelled, total: job.total, done: job.done, failed: job.failed,
    rows: rows, edited: editedCount(rows)
  })
}

/** POST /api/report/llm/cancel { jobId }：停止生成（已完成的行保留，在途的请求中断） */
export async function apiReportLlmCancel(req: Request): Promise<Response> {
  let body: { jobId?: unknown }
  try {
    body = (await req.json()) as typeof body
  } catch {
    return Response.json({ ok: false, error: '请求格式错误' }, { status: 400 })
  }
  const job = llmJob
  if (job !== null && job.id === String(body.jobId ?? '') && !job.finished) {
    job.cancelled = true
    for (const ac of job.controllers) ac.abort()
  }
  return Response.json({ ok: true })
}

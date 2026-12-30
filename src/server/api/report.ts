/**
 * 工具四 · 报告统计与需求符合性（14）：/api/report/generate、/api/report/precheck、/api/report/edits、/api/report/export。
 */
import { readDocx } from '../../core/parse/docx.ts'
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
import { recordParse, recordGenerated, projectId, readProjectSource, loadProject, loadReportEdits, saveReportEdits, type ReportRowEdit } from '../projects.ts'
import { appendLog } from '../log.ts'
import { templateFile, logUploadStart, errMsg, readUpload, trySaveGenerated } from './shared.ts'
import { resolveOutlineForRegress } from './regress.ts'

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
    const isOutline = (): boolean => {
      try {
        extractOutline(readDocx(up.bytes), new IssueCollector())
        return true
      } catch {
        return false
      }
    }
    if (expect === 'outline') {
      const iss = new IssueCollector()
      try {
        extractOutline(readDocx(up.bytes), iss)
      } catch {
        return Response.json({ ok: true, kind: detectDocKind(buf), match: false })
      }
      // 有章节但没有测试项表格：不是完整的大纲，按选错拦下（否则会生成 0 行表38）
      const noTables = iss.issues.some(i => i.code === 'NO_TABLES')
      return Response.json({ ok: true, kind: 'outline', match: !noTables, ...(noTables ? { reason: 'noTables' } : {}) })
    }
    const kind = detectDocKind(buf)
    if (kind === 'spec') return Response.json({ ok: true, kind, match: false })
    if (extractRecordCases(readDocx(up.bytes), new IssueCollector()).length > 0) {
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
      edited4: e?.c4 !== undefined
    }
  })
}

/** 渲染 + 落盘副本（覆盖上一份）+ 响应体（生成与导出共用） */
function deliver(outlineId: string, rows: PreviewRow[], data: ConfData, extra: Record<string, unknown>): Response {
  const docBuf = reportPost(renderTemplate(templateFile('报告模板.docx'), {
    confRows: rows.map(r => ({ no: r.no, source: r.source, metric: r.col3, result: r.col4 })),
    t26Rows: data.t26Rows,
    ...data.vars
  }))
  const sr = trySaveGenerated(outlineId, '软件测评报告-生成.docx', docBuf)
  return Response.json({
    ok: true,
    ...(sr.note ? { saveNote: sr.note } : {}),
    files: [{ ...sr.info, doc: docBuf.toString('base64') }],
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
  const form = await req.formData()
  const outlineFile = form.get('outlineFile')
  let outline: Awaited<ReturnType<typeof resolveOutlineForRegress>>
  try {
    outline = await resolveOutlineForRegress(String(form.get('outlineHash') ?? ''), outlineFile instanceof File ? outlineFile : null)
  } catch (e) {
    return Response.json({ ok: false, error: '配对大纲解析失败：' + errMsg(e) }, { status: 400 })
  }
  if ('err' in outline) return Response.json({ ok: false, error: outline.err }, { status: 400 })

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
    const issues = new IssueCollector()
    const records = extractRecordCases(readDocx(rb), issues)
    if (records.length === 0) {
      return Response.json({ ok: false, error: issues.issues.find(i => i.level === 'error')?.message ?? '首轮测试记录中没有用例记录表' }, { status: 400 })
    }
    const regRecords = gb !== null ? extractRecordCases(readDocx(gb), new IssueCollector()) : []
    if (gb !== null && regRecords.length === 0) {
      return Response.json({ ok: false, error: '回归测试记录中没有用例记录表，请确认上传的文档正确' }, { status: 400 })
    }
    // 需求描述超长处理模式（2026-11-24）：smart=智能精简省略流程段（默认）/ clip=400字截断 / full=全文
    const descMode = normDescMode(form.get('descMode'))
    // 测评结果写法（2026-12-25）：lines=逐子项分行（默认）；merged=同骨架合并 + 相近要点聚类并成一段
    const proofMode = normProofMode(form.get('proofMode'))
    const data = buildConfData(outline.parsed, records, regRecords, DEFAULT_PARAMS, descMode, proofMode)
    const t0 = Date.now()
    const outlineId = projectId(outline.info.hash)
    const editKey = outlineId + '-' + projectId(rhash)
    const rows = withEdits(data, editKey)
    remember(editKey, { data, descMode, proofMode })
    if (freshUpload) {
      const rstats = { items: outline.parsed.stats.items, cases: records.length, steps: records.reduce((a, r) => a + r.stepCount, 0) }
      recordParse(rname, rhash, rb, rstats, 'record', outline.info.hash)
    }
    appendLog(
      `生成报告：${outline.info.name} + ${rname}` + (gb !== null ? ` + ${gname}` : '') +
      `，表38 ${data.rows.length} 行（首轮通过 ${data.stats.firstPass} / 回归通过 ${data.stats.regPass} / 待回归核验 ${data.stats.firstFail + data.stats.regFail} / 未测试 ${data.stats.untested}），人工编辑 ${editedCount(rows)} 行，${Date.now() - t0}ms`
    )
    recordGenerated(outline.info.hash)
    if (!freshUpload && recordHash !== '') recordGenerated(rhash)
    return deliver(outlineId, rows, data, {
      editKey,
      rows,
      edited: editedCount(rows),
      settings: { descMode, proofMode },
      inputs: { outline: outline.info.name, record: rname, reg: gname },
      stats: data.stats,
      issues: [...issues.issues, ...data.issues],
      untestedDiag: data.untestedDiag
    })
  } catch (e) {
    const msg = errMsg(e)
    appendLog('ERROR ' + msg)
    return Response.json({ ok: false, error: msg }, { status: 400 })
  }
}

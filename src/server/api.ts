import { readFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import PizZip from 'pizzip'
import { readDocx } from '../core/parse/docx.ts'
import { extractOutline } from '../core/parse/outline.ts'
import { extractRecordCases } from '../core/parse/record.ts'
import { extractReturnSpec, type ReturnSpecData } from '../core/parse/returnspec.ts'
import { convertToTemplateData } from '../core/convert/index.ts'
import type { CaseRow } from '../core/convert/rows.ts'
import { renderTemplate, renderTemplateBatched, stripAnchorMarks, type LoopSpec } from '../core/render/docx.ts'
import { applyVmergeToDocx } from '../core/render/vmerge.ts'
import { buildTraceTable, TYPE_VARS, TRACE_TEMPLATE_NAMES, OUTLINE_VARS, OUTLINE_TASK_VARS, OUTLINE_TEMPLATE, OUTLINE_TASK_TEMPLATE, HEADS_OUTLINE, HEADS_OUTLINE_TASK, HEADS_SPEC, HEADS_REPORT, HEADS_RETURNSPEC, withSysDocName } from '../core/trace/build.ts'
import { reshapeTraceTemplate } from '../core/render/tracecols.ts'
import { selectRegressCases, buildRegressData } from '../core/regress/build.ts'
import { regressPost } from '../core/regress/post.ts'
import { buildConfData, type DescMode } from '../core/report/build.ts'
import { reportPost } from '../core/report/post.ts'
import { extractDocCases, detectDocKind } from '../core/tools/doc2doc.ts'
import { swapCaseTables } from '../core/tools/swap.ts'
import { fillCells, clearCells, extractCells } from '../core/tools/cells.ts'
import { checkRecord } from '../core/tools/checkup.ts'
import { cleanupDocx } from '../core/tools/cleanup.ts'
import type { ParsedOutline } from '../core/domain.ts'
import type { TraceRowVM, TraceTable } from '../core/trace/table.ts'
import { IssueCollector, DEFAULT_PARAMS, type GlobalParams } from '../core/domain.ts'
import { sha132, mergeRestored, EDIT_STATE_VERSION, type EditState, type StoredCase } from '../core/persistence.ts'
import { loadSettings, saveSettings, dataRoot, type Settings } from './store.ts'
import {
  listProjects, loadProject, deleteProject, recordParse, recordGenerated,
  loadProjectEdits, saveProjectEdits, projectId, sourceFileOf, sourceTypeOf
} from './projects.ts'
import { appendLog } from './log.ts'
import { EMBEDDED_TEMPLATES } from './assets.ts'
import { VERSION } from './app.ts'

function templateFile(name: string): Buffer {
  // 单文件编译形态：嵌入模板优先（M6）；开发形态回退磁盘 模板/ 目录
  const embedded = EMBEDDED_TEMPLATES[name]
  if (embedded !== undefined) return readFileSync(embedded)
  return readFileSync(join(process.cwd(), '模板', name))
}

/** 模板表格 gridCol 宽清单（列配平时按总宽配平用） */
function readTemplateGrid(name: string): number[] {
  const xml = new PizZip(templateFile(name)).file('word/document.xml')?.asText() ?? ''
  const m = /<w:tblGrid>([\s\S]*?)<\/w:tblGrid>/.exec(xml)
  return m !== null ? [...m[1].matchAll(/w:w="(\d+)"/g)].map(x => parseInt(x[1], 10)) : []
}

/**
 * multipart 文件名兜底：浏览器上传的文件名是标准 UTF-8，不受影响；
 * Windows 命令行工具（curl）按本地代码页（GBK）发原始字节，服务端 latin1 解码成乱码——
 * 依次尝试 UTF-8 严格还原、GBK 还原（结果含汉字才采用），中文正常名零误伤。
 */
function fixFileName(name: string): string {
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

/** API 路由（F1~F7 的服务端部分） */

/** 核对进度（05：可疑判定唯一入口在前端，服务端只随存档透传展示） */
interface EditProgress {
  reviewed: number
  suspects: number
}

/**
 * 生成回退开关（10-大文档处理 5.2）：≤该用例数走整体渲染（成熟路径零风险），
 * 超过走分批渲染（逐批即用即弃，内存与用例总数脱钩——实测 29686 例整体渲染 6.7GB，
 * 分批后峰值 <1GB）。v1.3.0 起生成上限撤销。
 */
const BATCH_RENDER_THRESHOLD = 500

/**
 * 测试记录文档的用例数边界（2026-10-09 42MB 实测发现的产品边界）：
 * 记录模板每例 ~38KB XML（记录表+步骤+签字栏结构），29686 例产物解压后 1.1GB——
 * Word 物理上打不开（非生成过程问题，是产物体积边界）。2000 例 ≈ 76MB XML 为
 * Word 可用的保守上限；超限只生成测试说明并明确告知（说明每例 ~1.2KB，35MB@29686 可用）。
 */
const RECORD_CASE_LIMIT = 2000

/** 分批渲染的循环区配置（与模板锚点手术的锚点名对应；两份模板同一 cases 锚点名） */
const SPEC_LOOPS: LoopSpec[] = [
  { field: 'caselist', begin: '_CL_BEGIN_', end: '_CL_END_', batchSize: 1000 },
  { field: 'traceRows', begin: '_TR_BEGIN_', end: '_TR_END_', batchSize: 1000 },
  { field: 'cases', begin: '_CT_BEGIN_', end: '_CT_END_', batchSize: 300 }
]
const REC_LOOPS: LoopSpec[] = [
  { field: 'cases', begin: '_CT_BEGIN_', end: '_CT_END_', batchSize: 300 }
]

/** 追踪文档的循环区配置（模板/追踪-*.docx 四套模板锚点同构，循环字段同名 traceRows） */
const TRACE_LOOPS: LoopSpec[] = [
  { field: 'traceRows', begin: '_TR_BEGIN_', end: '_TR_END_', batchSize: 1000 }
]

const TRACE_MODES = ['outline', 'spec', 'report', 'returnSpec'] as const
type TraceMode = (typeof TRACE_MODES)[number]

/** 解析大纲 → 转换层用例行（恢复编辑保持排除口径；trace/parse 的大纲通道与 /api/parse 同源） */
function parseOutlineCases(name: string, hash: string, bytes: Uint8Array): { cases: CaseRow[]; stats: { items: number; cases: number; steps: number }; sysDocName?: string } {
  const r = parseAndRestore(name, hash, bytes)
  return { cases: r.cases, stats: r.stats, sysDocName: r.sysDocName }
}

/** 解析大纲并套回项目内已存编辑（/api/parse 与 打开项目 共用，09） */
function parseAndRestore(name: string, hash: string, bytes: Uint8Array) {
  const t0 = Date.now()
  const office = readDocx(bytes)
  const issues = new IssueCollector()
  const parsed = extractOutline(office, issues)
  // 大文档分块模式的耗时随解析日志落盘（10-大文档处理 4.4 验收项）
  const mode = office.chunked ? `，大文档分块解析 ${Date.now() - t0}ms` : ''

  const settings = loadSettings()
  // 老设置文件可能缺新字段（如 configName），合并默认值
  const params: GlobalParams = { ...DEFAULT_PARAMS, ...(settings.params ?? {}) }
  const fresh = convertToTemplateData(parsed, params)

  const state = loadProjectEdits(projectId(hash))
  let cases: CaseRow[] = fresh.cases
  let restored = { cases: 0, steps: 0, skipped: 0 }
  if (state !== null) {
    const r = mergeRestored(fresh.cases, state.cases)
    cases = r.cases
    restored = { cases: r.restoredCases, steps: r.restoredSteps, skipped: r.skippedCases }
    appendLog(`解析 ${name}（哈希 ${hash.slice(0, 8)}）：恢复 ${r.restoredCases} 例 / ${r.restoredSteps} 步，跳过 ${r.skippedCases} 例${mode}`)
  } else {
    appendLog(`解析 ${name}（哈希 ${hash.slice(0, 8)}）：${parsed.stats.items} 项 / ${parsed.stats.cases} 例 / ${parsed.stats.steps} 步${mode}`)
  }

  return {
    outline: { name: name, hash: hash },
    stats: parsed.stats,
    // 上游需求文档实际书名（追踪关系格里写的，2026-12-07：不一定是系统规格说明——报告追踪表头按它显示）
    sysDocName: parsed.items.find(it => it.traceSysDoc !== undefined && it.traceSysDoc !== '')?.traceSysDoc,
    // 解析层 + 转换层告警都要上界面（2026-10-01 对抗审查：此前 fresh.issues 被丢弃，
    // 准则条数不等/一句话共用/用例标识撞号等转换层告警在界面不可见）
    issues: parsed.issues.concat(fresh.issues),
    cases: cases,
    params: params,
    theme: settings.theme,
    restored: restored
  }
}

export async function handleApi(req: Request, url: URL): Promise<Response> {
  try {
    if (url.pathname === '/api/ping') {
      return Response.json({ ok: true, version: VERSION, ts: Date.now() })
    }
    if (url.pathname === '/api/settings' && req.method === 'GET') {
      return Response.json({ ok: true, ...loadSettings() })
    }
    if (url.pathname === '/api/settings' && req.method === 'POST') {
      const body = (await req.json()) as Settings
      saveSettings(body)
      return Response.json({ ok: true })
    }
    if (url.pathname === '/api/parse' && req.method === 'POST') {
      return await apiParse(req)
    }
    if (url.pathname === '/api/edits' && req.method === 'POST') {
      const body = (await req.json()) as { outline: { name: string; hash: string }; cases: CaseRow[]; progress?: EditProgress | null }
      await saveEdits(body.outline, body.cases, body.progress ?? null)
      return Response.json({ ok: true })
    }
    if (url.pathname === '/api/generate' && req.method === 'POST') {
      return await apiGenerate(req)
    }
    // 追踪工具（工具二，12-追踪文档工具 v2）：四类追踪表
    if (url.pathname === '/api/trace/parse' && req.method === 'POST') {
      return await apiTraceParse(req)
    }
    if (url.pathname === '/api/trace/open' && req.method === 'POST') {
      return await apiTraceOpen(req)
    }
    if (url.pathname === '/api/trace/generate' && req.method === 'POST') {
      return await apiTraceGenerate(req)
    }
    // 回归测试说明工具（工具三，13-回归测试说明工具）
    if (url.pathname === '/api/regress/parse' && req.method === 'POST') {
      return await apiRegressParse(req)
    }
    if (url.pathname === '/api/regress/generate' && req.method === 'POST') {
      return await apiRegressGenerate(req)
    }
    // 工具四：报告统计与需求符合性（14）
    if (url.pathname === '/api/report/generate' && req.method === 'POST') {
      return await apiReportGenerate(req)
    }
    // 小工具集合（工具五，15-小工具集合）：说明↔记录转换 + 单元格填充/清空/提取
    if (url.pathname === '/api/tools/spec2rec' && req.method === 'POST') {
      return await apiToolsConvert(req, 'spec2rec')
    }
    if (url.pathname === '/api/tools/rec2spec' && req.method === 'POST') {
      return await apiToolsConvert(req, 'rec2spec')
    }
    if (url.pathname === '/api/tools/cells/fill' && req.method === 'POST') {
      return await apiToolsCells(req, 'fill')
    }
    if (url.pathname === '/api/tools/cells/clear' && req.method === 'POST') {
      return await apiToolsCells(req, 'clear')
    }
    if (url.pathname === '/api/tools/cells/extract' && req.method === 'POST') {
      return await apiToolsCells(req, 'extract')
    }
    if (url.pathname === '/api/tools/checkup' && req.method === 'POST') {
      return await apiToolsCheckup(req)
    }
    if (url.pathname === '/api/tools/cleanup' && req.method === 'POST') {
      return await apiToolsCleanup(req)
    }
    // 项目制本地数据管理（09）
    if (url.pathname === '/api/projects' && req.method === 'GET') {
      return Response.json({ ok: true, projects: listProjects() })
    }
    if (url.pathname === '/api/projects/open' && req.method === 'POST') {
      const body = (await req.json()) as { id: string }
      const p = loadProject(body.id)
      if (p === null) {
        return Response.json({ ok: false, error: '项目不存在' }, { status: 400 })
      }
      // 信任边界防御（2026-11-22 全流程检查）：项目库同时装着工具三的记录项目，
      // 工具一打开必须只收测试大纲，否则按大纲源名找文件直接 ENOENT 裸报错
      if (sourceTypeOf(p.meta) !== 'outline') {
        return Response.json({ ok: false, error: '该项目不是测试大纲，请在对应工具中打开' }, { status: 400 })
      }
      if (!p.meta.hasSource) {
        return Response.json({ ok: false, needsSource: true, error: '该项目没有源文件副本，请重新上传原大纲', name: p.meta.name })
      }
      const buf = readFileSync(sourceFileOf(p.meta.id))
      const data = parseAndRestore(p.meta.name, p.meta.hash, new Uint8Array(buf))
      appendLog('打开项目 ' + p.meta.name)
      return Response.json({ ok: true, ...data })
    }
    const mDelete = url.pathname.match(/^\/api\/projects\/([0-9a-f]{12})$/)
    if (mDelete !== null && req.method === 'DELETE') {
      deleteProject(mDelete[1])
      return Response.json({ ok: true })
    }
    return Response.json({ ok: false, error: '未知接口 ' + url.pathname }, { status: 404 })
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    appendLog('ERROR ' + msg)
    return Response.json({ ok: false, error: msg }, { status: 400 })
  }
}

/** 上传开始日志（内网大文件 "failed to fetch" 三层取证 2026-11-21）：请求头一到就有痕。
 *  断点判定：日志无「上传开始」= 请求头都没到（传输层/浏览器侧）；有「开始」无「抵达」= 请求体传一半断；
 *  有「上传抵达」= 已进服务端处理，看后续 ERROR 行 */
function logUploadStart(req: Request, tag: string): void {
  const cl = Number(req.headers.get('content-length') ?? '0')
  if (cl > 0) appendLog(`上传开始：${(cl / 1048576).toFixed(1)}MB（${tag}）`)
}

async function apiParse(req: Request): Promise<Response> {
  logUploadStart(req, '工具一')
  const form = await req.formData()
  const file = form.get('file')
  if (!(file instanceof File)) {
    return Response.json({ ok: false, error: '缺少上传文件' }, { status: 400 })
  }
  const name = fixFileName(file.name || '未命名.docx')
  const bytes = new Uint8Array(await file.arrayBuffer())
  const hash = sha132(bytes)
  // 上传抵达日志（内网 35MB 记录 "failed to fetch" 取证 2026-11-21）：日志里有这条 = 请求已达服务
  appendLog(`上传抵达：${name}，${(bytes.length / 1048576).toFixed(1)}MB`)

  try {
    const data = parseAndRestore(name, hash, bytes)    // 解析成功自动建档/更新（09）：写源副本、刷统计，已有编辑保留
    recordParse(name, hash, bytes, data.stats)
    return Response.json({ ok: true, ...data })
  } catch (e) {
    // 外层 catch 只记 ERROR 无上下文；这里补上文件名与大小，内网排障一眼定位是哪份文件、多大
    const msg = e instanceof Error ? e.message : String(e)
    appendLog(`解析 ${name}（${(bytes.length / 1048576).toFixed(1)}MB）失败：${msg}`)
    return Response.json({ ok: false, error: msg }, { status: 400 })
  }
}

function storedCasesOf(cases: CaseRow[]): StoredCase[] {
  return cases.map(c => ({
    caseId: c.caseId,
    reviewed: c.reviewed,
    excluded: c.excluded,
    dismissedSuspects: c.dismissedSuspects,
    steps: c.steps.map(s => ({ action: s.action, expect: s.expect }))
  }))
}

async function saveEdits(
  outline: { name: string; hash: string },
  cases: CaseRow[],
  progress: EditProgress | null
): Promise<void> {
  const state: EditState = {
    version: EDIT_STATE_VERSION,
    outline: outline,
    savedAt: new Date().toISOString(),
    cases: storedCasesOf(cases)
  }
  // 编辑存进项目文件（09），progress 随存档上报供列表展示
  saveProjectEdits(outline, state, progress)
  appendLog(`保存编辑：${outline.name}（${state.cases.length} 例）`)
}

async function apiGenerate(req: Request): Promise<Response> {
  const body = (await req.json()) as { outline: { name: string; hash?: string }; cases: CaseRow[]; params: GlobalParams }
  // 全局参数以生成这一刻提交的为准：解析时写进用例行的只是当时设置快照，
  // 之后在抽屉里改的人员/初始化/人员信息必须生效；人员必填也在服务端兜底（前端闸门可被旧缓存绕过）
  const params: GlobalParams = { ...DEFAULT_PARAMS, ...(body.params ?? {}) }
  const tester = String(params.tester ?? '').trim()
  const monitor = String(params.monitor ?? '').trim()
  if (!tester || !monitor) {
    return Response.json({ ok: false, error: '请先填写测试人员与监测人员' }, { status: 400 })
  }
  const cases = body.cases.filter(c => !c.excluded).map(c => ({
    ...c,
    init: params.init,
    constraint: params.constraint,
    designer: params.designer,
    testTime: params.testTime,
    tester,
    monitor
  }))
  if (cases.length === 0) {
    return Response.json({ ok: false, error: '没有可生成的用例（全部被排除？）' }, { status: 400 })
  }
  // 用例清单 + 追踪表由送来的用例数据推导（保持与核对结果一致）
  const caselist = cases.map((c, i) => ({ no: i + 1, mingcheng: c.mingcheng, caseId: c.caseId, summary: c.summary }))
  const traceRows = cases.map((c, i) => ({
    no: i + 1,
    srsChapter: c.srsChapter,
    srsDesc: c.srsDesc,
    outlineChapter: c.chapter,
    itemName: c.itemName,
    itemItemId: c.itemItemId,
    caseName: c.mingcheng,
    caseId: c.caseId
  }))
  const configName = params.configName
  // ≤500 例走整体渲染（成熟路径），>500 例走分批渲染（内存与总数脱钩——10-大文档处理 5.2）
  const batched = cases.length > BATCH_RENDER_THRESHOLD
  const t0 = Date.now()
  const specBuf = batched
    ? renderTemplateBatched(templateFile('测试说明模板.docx'), { cases, caselist, traceRows, configName }, SPEC_LOOPS)
    : stripAnchorMarks(renderTemplate(templateFile('测试说明模板.docx'), { cases, caselist, traceRows, configName }))
  // 记录文档边界：超 2000 例产物 XML 超出 Word 可用范围（实测 1.1GB@29686），跳过并告知
  const recSkipped = cases.length > RECORD_CASE_LIMIT
  const recBuf = recSkipped
    ? null
    : batched
      ? renderTemplateBatched(templateFile('测试记录模板.docx'), { cases, configName }, REC_LOOPS)
      : stripAnchorMarks(renderTemplate(templateFile('测试记录模板.docx'), { cases, configName }))
  const elapsed = Date.now() - t0

  // 落盘交付（10-大文档处理 5.3）：产物写 数据/生成/<项目id12>/，浏览器不再承载大文件
  const id12 = body.outline.hash ? projectId(body.outline.hash) : null
  let files: Array<{ name: string; sizeKB: string; path: string }> = []
  if (id12) {
    const dir = join(dataRoot(), '生成', id12)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, '测试说明-生成.docx'), specBuf)
    files.push({ name: '测试说明-生成.docx', sizeKB: (specBuf.length / 1024).toFixed(1), path: join(dir, '测试说明-生成.docx') })
    if (recBuf) {
      writeFileSync(join(dir, '测试记录-生成.docx'), recBuf)
      files.push({ name: '测试记录-生成.docx', sizeKB: (recBuf.length / 1024).toFixed(1), path: join(dir, '测试记录-生成.docx') })
    }
  }
  const mode = batched ? `分批渲染（${Math.ceil(cases.length / 300)} 批用例详情）` : '整体渲染'
  appendLog(`生成文档：${body.outline.name}，${cases.length} 例，${mode} ${elapsed}ms${recSkipped ? '，测试记录超 ' + RECORD_CASE_LIMIT + ' 例未生成' : ''}${id12 ? '，已落盘 数据/生成/' + id12 : ''}`)
  // 生成成功后更新项目元信息（09）
  if (body.outline.hash) recordGenerated(body.outline.hash)
  return Response.json({
    ok: true,
    files: files,
    recSkipped: recSkipped,
    recNote: recSkipped
      ? `用例数 ${cases.length} 超出测试记录文档的 Word 可用范围（上限 ${RECORD_CASE_LIMIT} 例），本批仅生成测试说明。如需完整测试记录，请把大纲按测试类型拆分成几个分册分别导入生成`
      : undefined,
    // ≤10MB 保留下载双轨（习惯延续）；大文档只给落盘路径，免浏览器大内存
    ...(specBuf.length <= 10 * 1024 * 1024 && recBuf && recBuf.length <= 10 * 1024 * 1024
      ? {
          spec: specBuf.toString('base64'),
          rec: recBuf.toString('base64')
        }
      : {}),
    // 固定文件名（2026-10-01 用户定稿）：与模板名区分的短名，不带大纲名前缀
    specName: '测试说明-生成.docx',
    recName: '测试记录-生成.docx'
  })
}

/**
 * 配对文档解析（12 v2.1：自动识别大纲/说明）。
 * 大纲：SRS/大纲章节号/项名/项标识/类型全有；说明：SRS 没有（留空人工补），其余取用例表追踪关系行。
 * 项目库 hash 按建档类型分派；上传文件先按大纲解析、失败转说明解析。
 */
async function resolveAlign(
  outlineHash: string,
  outlineFile: File | null
): Promise<{ kind: 'outline'; cases: CaseRow[]; sysDocName?: string; info: { name: string; hash: string } } | { kind: 'spec'; rs: ReturnSpecData; info: { name: string; hash: string } } | { err: string }> {
  if (outlineHash !== '') {
    const p = loadProject(outlineHash.slice(0, 12))
    if (p === null || !p.meta.hasSource) {
      return { err: '所选配对项目无效或没有源文件副本，请重新选择或上传' }
    }
    const st = sourceTypeOf(p.meta)
    if (st === 'outline') {
      const ob = new Uint8Array(readFileSync(sourceFileOf(p.meta.id, 'outline')))
      const r = parseOutlineCases(p.meta.name, p.meta.hash, ob)
      return { kind: 'outline', cases: r.cases, sysDocName: r.sysDocName, info: { name: p.meta.name, hash: p.meta.hash } }
    }
    if (st === 'spec') {
      const ob = new Uint8Array(readFileSync(sourceFileOf(p.meta.id, 'spec')))
      const iss = new IssueCollector()
      const rs = extractReturnSpec(readDocx(ob), iss)
      if (rs.cases.length === 0 && rs.items.length === 0) {
        return { err: '说明项目解析失败，请重新选择或上传' }
      }
      return { kind: 'spec', rs: rs, info: { name: p.meta.name, hash: p.meta.hash } }
    }
    return { err: '配对文档请选择大纲或说明项目' }
  }
  if (outlineFile !== null) {
    const ob = new Uint8Array(await outlineFile.arrayBuffer())
    const oh = sha132(ob)
    const n = outlineFile.name || '文档.docx'
    // 自动识别：先按大纲解析（找「测试项及方法」章），失败转说明解析
    try {
      const r = parseOutlineCases(n, oh, ob)
      recordParse(n, oh, ob, r.stats, 'outline')
      return { kind: 'outline', cases: r.cases, sysDocName: r.sysDocName, info: { name: n, hash: oh } }
    } catch {
      const iss = new IssueCollector()
      const rs = extractReturnSpec(readDocx(ob), iss)
      if (rs.cases.length === 0 && rs.items.length === 0) {
        return { err: '配对文档既不是测试大纲也不是测试说明（未识别到测试项表格或用例表）' }
      }
      recordParse(n, oh, ob, { items: rs.items.length, cases: rs.cases.length, steps: 0 }, 'spec')
      return { kind: 'spec', rs: rs, info: { name: n, hash: oh } }
    }
  }
  return { err: '报告追踪需要同时提供配对文档（大纲或说明，从项目库选择或上传）' }
}

/**
 * 追踪解析（12-追踪文档工具 v2）：四 tab 的第 1 步。
 * multipart: file=主文档（outline/spec=大纲；report=测试记录；returnSpec=回归说明），
 * mode=四类之一；report/returnSpec 另需大纲（outlineHash=项目库选现有，或 outlineFile=上传新大纲）。
 * 返回统一 TraceTable（双层表头 + rows[vmerge 标记] + 问题清单）。
 */
async function apiTraceParse(req: Request): Promise<Response> {
  logUploadStart(req, '追踪')
  const form = await req.formData()
  const mode = String(form.get('mode') ?? '') as TraceMode
  if (!TRACE_MODES.includes(mode)) {
    return Response.json({ ok: false, error: '未知追踪类型 ' + mode }, { status: 400 })
  }
  const file = form.get('file')
  if (!(file instanceof File)) {
    return Response.json({ ok: false, error: '缺少上传文件' }, { status: 400 })
  }
  const name = fixFileName(file.name || '未命名.docx')
  const bytes = new Uint8Array(await file.arrayBuffer())
  // 上传抵达日志（取证 2026-11-21）
  appendLog(`上传抵达：${name}，${(bytes.length / 1048576).toFixed(1)}MB（追踪[${mode}]）`)
  const hash = sha132(bytes)
  try {
    const issues = new IssueCollector()
    const needOutline = mode === 'report' || mode === 'returnSpec'

    // 配对文档（report 必须配大纲或说明；回归说明仍只配大纲）。自动识别：大纲/说明二选一
    let alignCases: CaseRow[] = []
    let alignSpec: ReturnSpecData | null = null
    let alignSysDocName: string | undefined
    let outlineInfo: { name: string; hash: string } | null = null
    let alignKind: 'outline' | 'spec' | null = null
    if (needOutline) {
      const outlineFile = form.get('outlineFile')
      const aligned = await resolveAlign(String(form.get('outlineHash') ?? ''), outlineFile instanceof File ? outlineFile : null)
      if ('err' in aligned) {
        return Response.json({ ok: false, error: aligned.err }, { status: 400 })
      }
      if (mode === 'returnSpec' && aligned.kind === 'spec') {
        return Response.json({ ok: false, error: '回归说明追踪的配对文档请选择测试大纲（回归说明自身编号不能替代大纲章节号）' }, { status: 400 })
      }
      alignKind = aligned.kind
      outlineInfo = aligned.info
      alignSysDocName = aligned.kind === 'outline' ? aligned.sysDocName : undefined
      if (aligned.kind === 'outline') alignCases = aligned.cases
      else alignSpec = aligned.rs
    }

    // 主文档解析 + 表构建
    let spec: TraceTable
    let primaryStats: { items: number; cases: number; steps: number } | null = null
    if (mode === 'outline' || mode === 'spec') {
      // 主文档自动识别：先按大纲解析（找「测试项及方法」章），失败转说明文档解析
      let specAlign: ReturnSpecData | null = null
      let r: { cases: CaseRow[]; stats: { items: number; cases: number; steps: number }; sysDocName?: string }
      let parsedAs: 'outline' | 'spec' = 'outline'
      try {
        r = parseOutlineCases(name, hash, bytes)
      } catch (e) {
        const rs = extractReturnSpec(readDocx(bytes), issues)
        if (rs.cases.length === 0 && rs.items.length === 0) throw e
        parsedAs = 'spec'
        specAlign = rs
        r = { cases: [], stats: { items: rs.items.length, cases: rs.cases.length, steps: 0 } }
      }
      primaryStats = r.stats
      if (parsedAs === 'spec') {
        if (mode === 'outline') {
          throw new Error('大纲追踪表需要测试大纲（识别到的是说明/回归说明文档，请切到说明追踪）')
        }
        spec = buildTraceTable({ type: 'spec', specAlign: specAlign! }, issues)
      } else {
        spec = buildTraceTable({ type: mode, outlineCases: r.cases, sysDocName: r.sysDocName }, issues)
      }
      recordParse(name, hash, bytes, r.stats, parsedAs)
      outlineInfo = { name: name, hash: hash }
    } else if (mode === 'report') {
      const office = readDocx(bytes)
      const records = extractRecordCases(office, issues)
      if (records.length === 0) {
        return Response.json({ ok: false, error: issues.issues.find(i => i.level === 'error')?.message ?? '未识别到用例记录表' }, { status: 400 })
      }
      primaryStats = { items: records.length, cases: records.length, steps: records.reduce((a, r) => a + r.stepCount, 0) }
      recordParse(name, hash, bytes, primaryStats, 'record', outlineInfo?.hash)
      spec = buildTraceTable(
        alignKind === 'spec'
          ? { type: 'report', specAlign: alignSpec!, records: records }
          : { type: 'report', outlineCases: alignCases, records: records, sysDocName: alignSysDocName },
        issues
      )
    } else {
      const office = readDocx(bytes)
      const rs = extractReturnSpec(office, issues)
      if (rs.cases.length === 0 && rs.items.length === 0) {
        return Response.json({ ok: false, error: issues.issues.find(i => i.level === 'error')?.message ?? '未识别到回归说明的测试项与用例表' }, { status: 400 })
      }
      primaryStats = { items: rs.items.length, cases: rs.cases.length, steps: 0 }
      recordParse(name, hash, bytes, primaryStats, 'returnSpec', outlineInfo?.hash)
      spec = buildTraceTable({ type: 'returnSpec', outlineCases: alignCases, returnSpec: rs, sysDocName: alignSysDocName }, issues)
    }

    appendLog(`追踪解析[${mode}]：${name}，${spec.rows.length} 行${outlineInfo !== null ? '，配对' + (alignKind === 'spec' ? '说明' : '大纲') + ' ' + outlineInfo.name : ''}，告警 ${issues.issues.filter(i => i.level !== 'info').length}`)
    return Response.json({
      ok: true,
      traceType: mode,
      spec: spec,
      issues: issues.issues,
      stats: primaryStats ?? { items: 0, cases: 0, steps: 0 },
      outline: outlineInfo,
      alignKind: alignKind,
      primary: { name: name, hash: hash }
    })
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    appendLog(`追踪解析[${mode}] ${name}（${(bytes.length / 1048576).toFixed(1)}MB）失败：${msg}`)
    return Response.json({ ok: false, error: msg }, { status: 400 })
  }
}

/**
 * 追踪工具打开最近项目（12 v2）：按项目 sourceType 分派重建追踪表。
 * outline 项目按 mode（outline/spec）重建；record/returnSpec 用 meta.alignHash
 * （或请求指定）从项目库重配大纲。
 */
async function apiTraceOpen(req: Request): Promise<Response> {
  const body = (await req.json()) as { id: string; mode?: TraceMode; alignHash?: string }
  const p = loadProject(body.id)
  if (p === null) {
    return Response.json({ ok: false, error: '项目不存在' }, { status: 400 })
  }
  if (!p.meta.hasSource) {
    return Response.json({ ok: false, needsSource: true, error: '该项目没有源文件副本，请重新上传原文档', name: p.meta.name }, { status: 400 })
  }
  try {
    const st = sourceTypeOf(p.meta)
    const issues = new IssueCollector()
    const buf = new Uint8Array(readFileSync(sourceFileOf(p.meta.id, st)))
    if (st === 'outline' || st === 'spec') {
      // 大纲项目按 mode 重建（6/8 列表）；说明项目只出说明追踪表（8 列，SRS 留空）
      if (st === 'spec' && body.mode === 'outline') {
        return Response.json({ ok: false, error: '大纲追踪表需要测试大纲项目，请在说明追踪下打开该说明项目' }, { status: 400 })
      }
      const mode: TraceMode = st === 'spec' ? 'spec' : body.mode === 'outline' ? 'outline' : 'spec'
      if (st === 'spec') {
        const iss = new IssueCollector()
        const rs = extractReturnSpec(readDocx(buf), iss)
        if (rs.cases.length === 0 && rs.items.length === 0) {
          return Response.json({ ok: false, error: '说明项目解析失败，请重新上传' }, { status: 400 })
        }
        const spec = buildTraceTable({ type: 'spec', specAlign: rs }, issues)
        appendLog(`追踪打开[spec×说明] ` + p.meta.name)
        return Response.json({
          ok: true, traceType: 'spec', spec: spec, issues: issues.issues,
          stats: { items: rs.items.length, cases: rs.cases.length, steps: 0 },
          alignKind: 'spec',
          outline: { name: p.meta.name, hash: p.meta.hash }, primary: { name: p.meta.name, hash: p.meta.hash }
        })
      }
      const r = parseOutlineCases(p.meta.name, p.meta.hash, buf)
      const spec = buildTraceTable({ type: mode, outlineCases: r.cases, sysDocName: r.sysDocName }, issues)
      appendLog(`追踪打开[${mode}] ` + p.meta.name)
      return Response.json({
        ok: true, traceType: mode, spec: spec, issues: issues.issues, stats: r.stats,
        alignKind: 'outline',
        outline: { name: p.meta.name, hash: p.meta.hash }, primary: { name: p.meta.name, hash: p.meta.hash }
      })
    }
    const aligned = await resolveAlign(body.alignHash ?? p.meta.alignHash ?? '', null)
    if ('err' in aligned) {
      return Response.json({ ok: false, alignMissing: true, error: '打开该项目需要重新配对文档：' + aligned.err }, { status: 400 })
    }
    let spec: TraceTable
    let stats: { items: number; cases: number; steps: number }
    if (st === 'record') {
      const office = readDocx(buf)
      const records = extractRecordCases(office, issues)
      if (records.length === 0) {
        return Response.json({ ok: false, error: '未识别到用例记录表，请重新上传测试记录' }, { status: 400 })
      }
      stats = { items: records.length, cases: records.length, steps: records.reduce((a, r) => a + r.stepCount, 0) }
      spec = buildTraceTable(
        aligned.kind === 'spec'
          ? { type: 'report', specAlign: aligned.rs, records: records }
          : { type: 'report', outlineCases: aligned.cases, records: records, sysDocName: aligned.sysDocName },
        issues
      )
    } else {
      const office = readDocx(buf)
      const rs = extractReturnSpec(office, issues)
      stats = { items: rs.items.length, cases: rs.cases.length, steps: 0 }
      spec = buildTraceTable({ type: 'returnSpec', outlineCases: aligned.kind === 'outline' ? aligned.cases : [], returnSpec: rs, sysDocName: aligned.kind === 'outline' ? aligned.sysDocName : undefined }, issues)
    }
    appendLog(`追踪打开[${st}] ` + p.meta.name + '，配对' + (aligned.kind === 'spec' ? '说明' : '大纲') + ' ' + aligned.info.name)
    return Response.json({
      ok: true, traceType: st, spec: spec, issues: issues.issues, stats: stats,
      alignKind: aligned.kind,
      outline: aligned.info, primary: { name: p.meta.name, hash: p.meta.hash }
    })
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    appendLog('ERROR 追踪打开失败 ' + msg)
    return Response.json({ ok: false, error: msg }, { status: 400 })
  }
}

/**
 * 追踪文档生成（12-追踪文档工具 v2）：前端送来编辑后的 rows（执行结果列可改），
 * 按类型选四套模板渲染 + vMerge 后处理。
 */
async function apiTraceGenerate(req: Request): Promise<Response> {
  const body = (await req.json()) as {
    traceType: TraceMode
    rows: TraceRowVM[]
    primary: { name: string; hash?: string }
    configName?: string
    /** 列配置（勾选列的变量名有序清单）；不传 = 全量列原序（老前端兼容） */
    cols?: string[]
    /** 上游需求文档实际书名（追踪关系里写的；表头组名「系统规格说明」按它覆写，2026-12-07） */
    docName?: string
  }
  if (!TRACE_MODES.includes(body.traceType)) {
    return Response.json({ ok: false, error: '未知追踪类型' }, { status: 400 })
  }
  const rows = body.rows
  if (!Array.isArray(rows) || rows.length === 0 || !Array.isArray(rows[0]?.cells)) {
    return Response.json({ ok: false, error: '没有可生成的追踪表行' }, { status: 400 })
  }
  // 大纲表按形态分派：无任务书 / 含任务书模板（任务书块整块省略 = 用户裁定动态表头）；
  // 行数据是前端列配置投影后的形态，列序 = 行内 cells 序，按此组装渲染对象
  let vars: string[]
  let tmplName: string
  if (body.traceType === 'outline') {
    // 任务书模板按列配置含 taskBookChapter 判定；未传配置时按行数据列数与两套全量精确匹配
    const colsIn = Array.isArray(body.cols) && body.cols.length > 0 ? body.cols.filter(v => v === 'no' || OUTLINE_TASK_VARS.includes(v)) : null
    const hasTaskCol = colsIn !== null ? colsIn.includes('taskBookChapter') : rows[0].cells.length === OUTLINE_TASK_VARS.length
    const full = hasTaskCol ? OUTLINE_TASK_VARS : OUTLINE_VARS
    vars = colsIn !== null ? colsIn.filter(v => full.includes(v)) : full
    tmplName = hasTaskCol ? OUTLINE_TASK_TEMPLATE : OUTLINE_TEMPLATE
    if (vars.length === 0) {
      return Response.json({ ok: false, error: '列配置为空，请至少保留一列' }, { status: 400 })
    }
    if (colsIn === null && rows[0].cells.length !== full.length) {
      return Response.json({ ok: false, error: '追踪表行数据与列数不符，请回到第 1 步重新解析' }, { status: 400 })
    }
  } else {
    // 前端传了列配置 → 按配置序投影全量 vars（列显隐/顺序，2026-11-28 同事需求）；
    // 未传（老前端）→ 行列数与全量 vars 等长校验后原样使用
    const full = TYPE_VARS[body.traceType]
    tmplName = TRACE_TEMPLATE_NAMES[body.traceType]
    if (Array.isArray(body.cols) && body.cols.length > 0) {
      vars = body.cols.filter(v => full.includes(v))
    } else {
      if (rows[0].cells.length !== full.length) {
        return Response.json({ ok: false, error: '追踪表行数据与列数不符，请回到第 1 步重新解析' }, { status: 400 })
      }
      vars = full
    }
    if (vars.length === 0) {
      return Response.json({ ok: false, error: '列配置为空，请至少保留一列' }, { status: 400 })
    }
  }
  const fullVars = body.traceType === 'outline' ? (tmplName === OUTLINE_TASK_TEMPLATE ? OUTLINE_TASK_VARS : OUTLINE_VARS) : TYPE_VARS[body.traceType]
  // 行数据形态兼容（2026-11-30 用户实测"提示有错误但不能下载"真 bug）：前端送的是全量 rows
  // + cols 投影清单 → 按 fullVars→vars 下标映射投影行（cells/span 同步重排）；已投影形态原样；
  // 两者都不是才是真不匹配。投影后再校验，别让列设置用户被 400 拦死（错误只提示，产物照给）
  if (rows[0].cells.length !== vars.length) {
    if (rows[0].cells.length !== fullVars.length) {
      return Response.json({ ok: false, error: '追踪表行数据与列数不符，请回到第 1 步重新解析' }, { status: 400 })
    }
    const order = vars.map(v => fullVars.indexOf(v))
    if (order.some(i => i < 0)) {
      return Response.json({ ok: false, error: '追踪表行数据与列数不符，请回到第 1 步重新解析' }, { status: 400 })
    }
    for (const r of rows) {
      r.cells = order.map(i => r.cells[i] ?? '')
      r.span = order.map(i => r.span[i] ?? 1)
    }
  }
  for (const r of rows) {
    if (!Array.isArray(r.cells) || r.cells.length !== vars.length) {
      return Response.json({ ok: false, error: '追踪表行数据与列数不符，请回到第 1 步重新解析' }, { status: 400 })
    }
  }
  const data = rows.map(r => {
    const o: Record<string, string> = {}
    vars.forEach((v, i) => (o[v] = r.cells[i]))
    return o
  })
  // 题注 configName 服务端从设置取（追踪工具无参数卡，12 v2 起前端不传）
  const settings = loadSettings()
  const configName = body.configName ?? settings.params?.configName ?? ''
  const t0 = Date.now()
  // 列配置 ≠ 全量原序 → 模板按投影后列序重塑（循环行/子列行/组行/tblGrid 四层同步）；
  // 组名按上游文档实际书名覆写（docName，2026-12-07）
  const headsBase = body.traceType === 'outline' ? (tmplName === OUTLINE_TASK_TEMPLATE ? HEADS_OUTLINE_TASK : HEADS_OUTLINE) : ({ spec: HEADS_SPEC, report: HEADS_REPORT, returnSpec: HEADS_RETURNSPEC } as const)[body.traceType]
  const heads = withSysDocName(headsBase, body.docName)
  let tmpl = templateFile(tmplName)
  if (!fullVars.every((v, i) => v === vars[i]) || (body.docName !== undefined && body.docName !== '' && body.docName !== '系统规格说明')) {
    const leafHeads = heads.flatMap(g => g.cols)
    const groupsOf: string[] = []
    const widthsOf: number[] = []
    for (const g of heads) {
      for (const _c of g.cols) {
        groupsOf.push(g.group)
        void _c
      }
    }
    // 组行宽度 = 叶宽和；模板原叶子宽 = 模板 gridCol（生成时按比例分摊）
    const tmplGrid = readTemplateGrid(tmplName)
    const total = tmplGrid.reduce((a, b) => a + b, 0)
    const nominal = leafHeads.map((_, i) => 700 + i * 40)
    const f = total / nominal.reduce((a, b) => a + b, 0)
    for (let i = 0; i < vars.length; i++) {
      const at = fullVars.indexOf(vars[i])
      widthsOf.push(at >= 0 ? Math.max(60, Math.round(nominal[at] * f)) : Math.max(60, Math.round(700 * f)))
    }
    tmpl = reshapeTraceTemplate(tmpl, {
      fromVars: fullVars,
      toVars: vars,
      toGroups: vars.map(v => groupsOf[fullVars.indexOf(v)] ?? ''),
      toSubHeads: vars.map(v => leafHeads[fullVars.indexOf(v)] ?? v),
      toWidths: widthsOf
    })
  }
  const buf0 = rows.length > BATCH_RENDER_THRESHOLD
    ? renderTemplateBatched(tmpl, { traceRows: data, configName }, TRACE_LOOPS)
    : stripAnchorMarks(renderTemplate(tmpl, { traceRows: data, configName }))
  // vMerge 后处理：按 span 标记对数据行做纵向合并（双层表头 = 2 行）
  const buf = applyVmergeToDocx(buf0, rows, 2)
  const elapsed = Date.now() - t0

  // 落盘交付（10-大文档处理 5.3 规则沿用）：写 数据/生成/<项目id12>/，≤10MB 附 base64 下载
  const id12 = body.primary.hash ? projectId(body.primary.hash) : null
  const name = '追踪文档-生成.docx'
  let files: Array<{ name: string; sizeKB: string; path: string }> = []
  if (id12) {
    const dir = join(dataRoot(), '生成', id12)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, name), buf)
    files.push({ name: name, sizeKB: (buf.length / 1024).toFixed(1), path: join(dir, name) })
  }
  const batched = rows.length > BATCH_RENDER_THRESHOLD
  const mode = batched ? `分批渲染（${Math.ceil(rows.length / 1000)} 批追踪行）` : '整体渲染'
  appendLog(`生成追踪文档[${body.traceType}]：${body.primary.name}，${rows.length} 行，${mode} ${elapsed}ms${id12 ? '，已落盘 数据/生成/' + id12 : ''}`)
  if (body.primary.hash) recordGenerated(body.primary.hash)
  return Response.json({
    ok: true,
    name: name,
    sizeKB: (buf.length / 1024).toFixed(1),
    files: files,
    // ≤10MB 保留下载双轨（习惯延续）；大文档只给落盘路径，免浏览器大内存
    ...(buf.length <= 10 * 1024 * 1024 ? { doc: buf.toString('base64') } : {})
  })
}

/**
 * 回归测试说明工具（工具三）：配对大纲（项目库或上传）→ 全量解析大纲测试项
 * （13-回归测试说明工具：需要 ParsedOutline 的原文五字段，不能走 trace 的转换行通道）。
 */
async function resolveOutlineForRegress(
  hash: string,
  file: File | null
): Promise<{ parsed: ParsedOutline; info: { name: string; hash: string } } | { err: string }> {
  if (hash !== '') {
    const p = loadProject(hash.slice(0, 12))
    if (p === null || !p.meta.hasSource) return { err: '所选大纲项目无效或没有源文件副本，请重新选择或上传' }
    if (sourceTypeOf(p.meta) !== 'outline') return { err: '配对文档请选择测试大纲项目（回归测试说明需要大纲的测试项原文）' }
    const ob = new Uint8Array(readFileSync(sourceFileOf(p.meta.id, 'outline')))
    const iss = new IssueCollector()
    return { parsed: extractOutline(readDocx(ob), iss), info: { name: p.meta.name, hash: p.meta.hash } }
  }
  if (file !== null) {
    const ob = new Uint8Array(await file.arrayBuffer())
    const oh = sha132(ob)
    const n = file.name || '测试大纲.docx'
    const iss = new IssueCollector()
    try {
      const parsed = extractOutline(readDocx(ob), iss)
      recordParse(n, oh, ob, parsed.stats, 'outline')
      return { parsed, info: { name: n, hash: oh } }
    } catch {
      return { err: '配对文档不是测试大纲（未找到「测试项及方法」章节），请确认后重新上传' }
    }
  }
  return { err: '请提供测试大纲（从项目库选择或上传）' }
}

/** 回归解析：上传测试记录（或从项目库打开记录项目）+ 配对大纲 → 不通过用例草稿（13） */
async function apiRegressParse(req: Request): Promise<Response> {
  logUploadStart(req, '回归')
  const form = await req.formData()
  const file = form.get('file')
  const recordHash = String(form.get('recordHash') ?? '')
  let name: string
  let rb: Uint8Array
  let hash: string
  let freshUpload = false
  if (file instanceof File) {
    name = fixFileName(file.name || '未命名.docx')
    rb = new Uint8Array(await file.arrayBuffer())
    // 上传抵达日志（取证 2026-11-21）：日志里有这条 = 记录请求已达服务
    appendLog(`上传抵达：${name}，${(rb.length / 1048576).toFixed(1)}MB（回归记录）`)
    hash = sha132(rb)
    freshUpload = true
  } else if (recordHash !== '') {
    // 从项目库打开记录（35MB 级真实记录不该每次重传）
    const p = loadProject(recordHash.slice(0, 12))
    if (p === null || !p.meta.hasSource || sourceTypeOf(p.meta) !== 'record') {
      return Response.json({ ok: false, error: '记录项目无效或没有源文件副本，请重新上传' }, { status: 400 })
    }
    name = p.meta.name
    hash = p.meta.hash
    rb = new Uint8Array(readFileSync(sourceFileOf(p.meta.id, 'record')))
  } else {
    return Response.json({ ok: false, error: '缺少上传的测试记录' }, { status: 400 })
  }
  try {
    const issues = new IssueCollector()
    const outlineFile = form.get('outlineFile')
    const outline = await resolveOutlineForRegress(
      String(form.get('outlineHash') ?? ''),
      outlineFile instanceof File ? outlineFile : null
    )
    if ('err' in outline) {
      return Response.json({ ok: false, error: outline.err }, { status: 400 })
    }
    const records = extractRecordCases(readDocx(rb), issues)
    if (records.length === 0) {
      return Response.json({ ok: false, error: issues.issues.find(i => i.level === 'error')?.message ?? '未识别到用例记录表' }, { status: 400 })
    }
    const draft = selectRegressCases(outline.parsed, records, DEFAULT_PARAMS)
    const stats = { items: outline.parsed.stats.items, cases: records.length, steps: records.reduce((a, r) => a + r.stepCount, 0) }
    if (freshUpload) recordParse(name, hash, rb, stats, 'record', outline.info.hash)
    appendLog(
      `回归解析：记录 ${name}（用例表 ${records.length}，不通过 ${draft.stats.failed}，命中 ${draft.stats.matched}），配对大纲 ${outline.info.name}` +
      (draft.stats.failed === 0 ? '，记录中无不通过用例' : '')
    )
    return Response.json({
      ok: true,
      draft: draft,
      issues: issues.issues,
      outline: outline.info,
      primary: { name: name, hash: hash },
      stats: stats
    })
  } catch (e) {
    return Response.json({ ok: false, error: e instanceof Error ? e.message : String(e) }, { status: 400 })
  }
}

/** 回归生成：勾选用例 → 渲染回归测试说明（13：只出 4.1/5/6 三章，其余章仅标题） */
async function apiRegressGenerate(req: Request): Promise<Response> {
  const body = (await req.json()) as {
    outline: { name: string; hash: string }
    record: { name: string; hash: string }
    selected: string[]
    params: GlobalParams
  }
  if (!Array.isArray(body.selected) || body.selected.length === 0) {
    return Response.json({ ok: false, error: '没有勾选任何用例，无法生成' }, { status: 400 })
  }
  const params: GlobalParams = { ...DEFAULT_PARAMS, ...(body.params ?? {}) }
  // 服务端必填兜底（2026-11-22 用户拍板"没填不能进下一步"）：人员与测试时间范围缺一不可
  if (params.tester.trim() === '' || params.monitor.trim() === '') {
    return Response.json({ ok: false, error: '测试人员与监测人员为必填项，请在第一屏填写后再生成' }, { status: 400 })
  }
  if ((params.timeStart ?? '').trim() === '' || (params.timeEnd ?? '').trim() === '') {
    return Response.json({ ok: false, error: '测试时间范围（起止日期）为必填项，请在第一屏填写后再生成' }, { status: 400 })
  }
  if (params.timeStart! > params.timeEnd!) {
    return Response.json({ ok: false, error: '测试时间范围有误：止期不能早于起期' }, { status: 400 })
  }
  try {
    const op = loadProject(projectId(body.outline.hash))
    if (op === null || !op.meta.hasSource || sourceTypeOf(op.meta) !== 'outline') {
      return Response.json({ ok: false, error: '大纲项目无效，请重新配对上传' }, { status: 400 })
    }
    const rp = loadProject(projectId(body.record.hash))
    if (rp === null || !rp.meta.hasSource || sourceTypeOf(rp.meta) !== 'record') {
      return Response.json({ ok: false, error: '记录项目无效，请重新配对上传' }, { status: 400 })
    }
    const issues = new IssueCollector()
    const parsed = extractOutline(readDocx(new Uint8Array(readFileSync(sourceFileOf(op.meta.id, 'outline')))), issues)
    const records = extractRecordCases(readDocx(new Uint8Array(readFileSync(sourceFileOf(rp.meta.id, 'record')))), issues)
    if (records.length === 0) {
      return Response.json({ ok: false, error: '测试记录中没有用例记录表' }, { status: 400 })
    }
    const data = buildRegressData(parsed, records, body.selected, params)
    if (data.stats.cases === 0) {
      return Response.json({ ok: false, error: '勾选的用例均未匹配到大纲用例，无法生成' }, { status: 400 })
    }
    const t0 = Date.now()
    // 双产物（2026-11-22 用户需求"两个一起"）：回归测试说明（渲染后处理）+ 回归测试记录（预填通过/期望入实测/时间范围铺开）
    const specDocBuf = regressPost(renderTemplate(templateFile('回归测试说明模板.docx'), {
      regItems: data.regItems,
      regRows: data.regRows,
      regCases: data.regCases
    }))
    const recDocBuf = renderTemplate(templateFile('回归测试记录模板.docx'), {
      regItems: data.regItems,
      regRows: data.regRows,
      regCases: data.regCases
    })
    const elapsed = Date.now() - t0
    // 落盘交付（10-大文档处理 5.3 规则沿用）：写 数据/生成/<大纲项目id12>/，≤10MB 附 base64 下载
    const id12 = projectId(body.outline.hash)
    const dir = join(dataRoot(), '生成', id12)
    mkdirSync(dir, { recursive: true })
    const outputs = [
      { name: '回归测试说明-生成.docx', buf: specDocBuf },
      { name: '回归测试记录-生成.docx', buf: recDocBuf }
    ]
    const files = outputs.map(o => {
      const fpath = join(dir, o.name)
      writeFileSync(fpath, o.buf)
      return {
        name: o.name,
        sizeKB: (o.buf.length / 1024).toFixed(1),
        path: fpath,
        // ≤10MB 附 base64 供浏览器直接下载；超大产物走 path 提示
        ...(o.buf.length <= 10 * 1024 * 1024 ? { doc: o.buf.toString('base64') } : {})
      }
    })
    appendLog(
      `生成回归测试文档：${body.outline.name} + ${body.record.name}，${data.stats.cases} 例 / ${data.stats.items} 项需求，${elapsed}ms，双产物已落盘 数据/生成/${id12}`
    )
    recordGenerated(body.outline.hash)
    recordGenerated(body.record.hash)
    return Response.json({
      ok: true,
      files,
      stats: data.stats,
      issues: data.issues
    })
  } catch (e) {
    return Response.json({ ok: false, error: e instanceof Error ? e.message : String(e) }, { status: 400 })
  }
}

/** 工具四生成（14）：大纲 + 首轮记录（项目库或现场上传）+ 回归记录（可选上传）→ 表38 需求符合性对照。
 *  v1 范围（用户拍板"重点是需求符合性，先做一版"）：只生成表38，其余批注位置留原文，看效果后铺开 */
async function apiReportGenerate(req: Request): Promise<Response> {
  logUploadStart(req, '报告')
  const form = await req.formData()
  const outlineFile = form.get('outlineFile')
  const outline = await resolveOutlineForRegress(String(form.get('outlineHash') ?? ''), outlineFile instanceof File ? outlineFile : null)
  if ('err' in outline) return Response.json({ ok: false, error: outline.err }, { status: 400 })

  // 首轮记录：项目库 hash 或现场上传（现场上传自动建档，之后可从项目库直开）
  const rfile = form.get('recordFile')
  const recordHash = String(form.get('recordHash') ?? '')
  let rname = ''
  let rb: Uint8Array
  let rhash = ''
  let freshUpload = false
  if (rfile instanceof File) {
    rname = fixFileName(rfile.name || '未命名.docx')
    rb = new Uint8Array(await rfile.arrayBuffer())
    appendLog(`上传抵达：${rname}，${(rb.length / 1048576).toFixed(1)}MB（首轮记录）`)
    rhash = sha132(rb)
    freshUpload = true
  } else if (recordHash !== '') {
    const p = loadProject(recordHash.slice(0, 12))
    if (p === null || !p.meta.hasSource || sourceTypeOf(p.meta) !== 'record') {
      return Response.json({ ok: false, error: '首轮记录项目无效或没有源文件副本，请重新选择或上传' }, { status: 400 })
    }
    rname = p.meta.name
    rhash = p.meta.hash
    rb = new Uint8Array(readFileSync(sourceFileOf(p.meta.id, 'record')))
  } else {
    return Response.json({ ok: false, error: '缺少首轮测试记录（从项目库选择或上传）' }, { status: 400 })
  }

  // 回归记录：可选，仅现场上传（不入项目库，避免混进工具三的「最近测试记录」列表）
  const gfile = form.get('regFile')
  let gb: Uint8Array | null = null
  let gname = ''
  if (gfile instanceof File) {
    gname = fixFileName(gfile.name || '回归测试记录.docx')
    gb = new Uint8Array(await gfile.arrayBuffer())
    appendLog(`上传抵达：${gname}，${(gb.length / 1048576).toFixed(1)}MB（回归记录）`)
  }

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
    const descModeRaw = String(form.get('descMode') ?? '')
    const descMode: DescMode = descModeRaw === 'clip' || descModeRaw === 'full' || descModeRaw === 'smart' ? descModeRaw : 'brief'
    const data = buildConfData(outline.parsed, records, regRecords, DEFAULT_PARAMS, descMode)
    const t0 = Date.now()
    // v2（2026-11-22 用户七点反馈）：段落统计 + 表26/33/34 + 表38 全量渲染
    const docBuf = reportPost(renderTemplate(templateFile('报告模板.docx'), {
      confRows: data.rows,
      t26Rows: data.t26Rows,
      ...data.vars
    }))
    // 落盘交付沿用工具三规则：数据/生成/<大纲项目id12>/，≤10MB 附 base64 下载
    const id12 = projectId(outline.info.hash)
    const dir = join(dataRoot(), '生成', id12)
    mkdirSync(dir, { recursive: true })
    const fpath = join(dir, '软件测评报告-生成.docx')
    writeFileSync(fpath, docBuf)
    if (freshUpload) {
      const rstats = { items: outline.parsed.stats.items, cases: records.length, steps: records.reduce((a, r) => a + r.stepCount, 0) }
      recordParse(rname, rhash, rb, rstats, 'record', outline.info.hash)
    }
    appendLog(
      `生成报告：${outline.info.name} + ${rname}` + (gb !== null ? ` + ${gname}` : '') +
      `，表38 ${data.rows.length} 行（首轮通过 ${data.stats.firstPass} / 回归通过 ${data.stats.regPass} / 未通过 ${data.stats.firstFail + data.stats.regFail} / 未测试 ${data.stats.untested}），${Date.now() - t0}ms`
    )
    recordGenerated(outline.info.hash)
    if (!freshUpload && recordHash !== '') recordGenerated(rhash)
    return Response.json({
      ok: true,
      files: [{
        name: '软件测评报告-生成.docx',
        sizeKB: (docBuf.length / 1024).toFixed(1),
        path: fpath,
        ...(docBuf.length <= 10 * 1024 * 1024 ? { doc: docBuf.toString('base64') } : {})
      }],
      stats: data.stats,
      issues: [...issues.issues, ...data.issues]
    })
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    appendLog('ERROR ' + msg)
    return Response.json({ ok: false, error: msg }, { status: 400 })
  }
}

/* ------------------------------------------------------------------ *
 * 小工具集合（工具五，15-小工具集合）：无状态，上传 → 处理 → 下载，不落盘不进项目库
 * ------------------------------------------------------------------ */

/** 小工具产物直出 base64 的体积上限（无落盘通道，超限明确拒绝而不是让浏览器扛大 JSON） */
const TOOLS_MAX_DOC_MB = 64
const TOOLS_MAX_DOC_BYTES = TOOLS_MAX_DOC_MB * 1024 * 1024

/** 说明→记录 / 记录→说明：解析文档用例表 → 模板数据行 → 现有渲染管线 */
async function apiToolsConvert(req: Request, mode: 'spec2rec' | 'rec2spec'): Promise<Response> {
  const tag = mode === 'spec2rec' ? '小工具·说明→记录' : '小工具·记录→说明'
  logUploadStart(req, tag)
  const form = await req.formData()
  const file = form.get('file')
  if (!(file instanceof File)) {
    return Response.json({ ok: false, error: '缺少上传文件' }, { status: 400 })
  }
  const name = fixFileName(file.name || '未命名.docx')
  const bytes = new Uint8Array(await file.arrayBuffer())
  appendLog(`上传抵达：${name}，${(bytes.length / 1048576).toFixed(1)}MB（${tag}）`)

  let params: GlobalParams = { ...DEFAULT_PARAMS }
  const raw = String(form.get('params') ?? '')
  if (raw !== '') {
    try {
      params = { ...DEFAULT_PARAMS, ...(JSON.parse(raw) as Partial<GlobalParams>) }
    } catch {
      return Response.json({ ok: false, error: '参数格式错误' }, { status: 400 })
    }
  }
  // 说明→记录的人员必填沿用工具一口径（前端闸门可被旧缓存绕过，服务端兜底）
  if (mode === 'spec2rec') {
    const tester = String(params.tester ?? '').trim()
    const monitor = String(params.monitor ?? '').trim()
    if (!tester || !monitor) {
      return Response.json({ ok: false, error: '请先填写测试人员与监测人员' }, { status: 400 })
    }
    params = { ...params, tester, monitor }
  }

  try {
    const issues = new IssueCollector()
    const srcBuf = Buffer.from(bytes)
    const scan = extractDocCases(srcBuf, params, issues)
    const cases = scan.cases
    if (cases.length === 0) {
      const msg = issues.issues.find(i => i.level === 'error')?.message ?? '未识别到用例表'
      return Response.json({ ok: false, error: msg }, { status: 400 })
    }
    // 传错文档形态（把记录当说明转 / 把说明当记录转）：照常转换但点名，避免用户以为产物是对的
    const kind = detectDocKind(srcBuf)
    if (mode === 'spec2rec' && kind === 'record') {
      issues.warning('TOOLS_WRONG_DOC', '这份文档带「执行状态 / 通过与否」，看起来已经是测试记录；仍按说明→记录转换，执行列会重新留空')
    } else if (mode === 'rec2spec' && kind === 'spec') {
      issues.warning('TOOLS_WRONG_DOC', '这份文档带「终止条件 / 设计人员」，看起来已经是测试说明；仍按记录→说明转换')
    }
    if (mode === 'spec2rec' && cases.length > RECORD_CASE_LIMIT) {
      return Response.json({
        ok: false,
        error: `用例数 ${cases.length} 超出测试记录文档的 Word 可用范围（上限 ${RECORD_CASE_LIMIT} 例），请按测试类型拆分后分批转换`
      }, { status: 400 })
    }
    const caselist = cases.map((c, i) => ({ no: i + 1, mingcheng: c.mingcheng, caseId: c.caseId, summary: c.summary }))
    const traceRows = cases.map((c, i) => ({
      no: i + 1,
      srsChapter: c.srsChapter,
      srsDesc: c.srsDesc,
      outlineChapter: c.chapter,
      itemName: c.itemName,
      itemItemId: c.itemItemId,
      caseName: c.mingcheng,
      caseId: c.caseId
    }))
    const batched = cases.length > BATCH_RENDER_THRESHOLD
    const t0 = Date.now()
    // 目标模板整篇渲染一次，只为拿到同构的用例表（清单表/追踪表/审查单等一概不取）
    const rendered = mode === 'rec2spec'
      ? (batched
          ? renderTemplateBatched(templateFile('测试说明模板.docx'), { cases, caselist, traceRows, configName: params.configName }, SPEC_LOOPS)
          : stripAnchorMarks(renderTemplate(templateFile('测试说明模板.docx'), { cases, caselist, traceRows, configName: params.configName })))
      : (batched
          ? renderTemplateBatched(templateFile('测试记录模板.docx'), { cases, configName: params.configName }, REC_LOOPS)
          : stripAnchorMarks(renderTemplate(templateFile('测试记录模板.docx'), { cases, configName: params.configName })))
    // 原地换表：只把用例表换进源文档，封面/标题/章节号/其他表逐字节不变
    const swapped = swapCaseTables(srcBuf, scan, rendered, mode)
    if (swapped.doc.length > TOOLS_MAX_DOC_BYTES) {
      return Response.json({
        ok: false,
        error: `产物 ${(swapped.doc.length / 1048576).toFixed(1)}MB 超过 ${TOOLS_MAX_DOC_MB}MB 上限，请按测试类型拆分后分批转换`
      }, { status: 400 })
    }
    const steps = cases.reduce((a, c) => a + c.steps.length, 0)
    appendLog(`${tag}：${name}，原地替换 ${swapped.swapped} 张用例表（${cases.length} 例 / ${steps} 步），${Date.now() - t0}ms`)
    return Response.json({
      ok: true,
      doc: swapped.doc.toString('base64'),
      name: mode === 'rec2spec' ? '测试说明-转换.docx' : '测试记录-转换.docx',
      stats: { cases: cases.length, steps, tables: swapped.swapped },
      issues: issues.issues
    })
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    appendLog(`ERROR ${tag} ${name}：${msg}`)
    return Response.json({ ok: false, error: msg }, { status: 400 })
  }
}

/** 单元格填充 / 清空 / 提取（定位规则与老工具一致，见 15-小工具集合第五、六节） */
async function apiToolsCells(req: Request, op: 'fill' | 'clear' | 'extract'): Promise<Response> {
  logUploadStart(req, '小工具·单元格')
  const form = await req.formData()
  const file = form.get('file')
  if (!(file instanceof File)) {
    return Response.json({ ok: false, error: '缺少上传文件' }, { status: 400 })
  }
  const name = fixFileName(file.name || '未命名.docx')
  const bytes = new Uint8Array(await file.arrayBuffer())
  appendLog(`上传抵达：${name}，${(bytes.length / 1048576).toFixed(1)}MB（小工具·单元格 ${op}）`)

  try {
    // 格式/加密校验由 cells 层 readDocXml 统一做（友好文案），这里不再整篇解包
    if (op === 'extract') {
      let labels: string[] = []
      const raw = String(form.get('labels') ?? '')
      try {
        const parsed: unknown = JSON.parse(raw === '' ? '[]' : raw)
        if (Array.isArray(parsed)) labels = parsed.map(x => String(x ?? '').trim()).filter(x => x !== '')
      } catch {
        return Response.json({ ok: false, error: '参数格式错误' }, { status: 400 })
      }
      if (labels.length === 0) {
        return Response.json({ ok: false, error: '请至少填写一个要提取的单元格标题' }, { status: 400 })
      }
      const r = extractCells(Buffer.from(bytes), { labels: labels.slice(0, 3) })
      appendLog(`小工具·提取：${name}，${r.tableCount} 张表 / ${r.rows.length} 行`)
      return Response.json({ ok: true, rows: r.rows, tableCount: r.tableCount })
    }

    const label = String(form.get('label') ?? '').trim()
    if (label === '') {
      return Response.json({ ok: false, error: '请填写单元格标题' }, { status: 400 })
    }
    if (op === 'fill') {
      const value = String(form.get('value') ?? '')
      if (value.trim() === '') {
        return Response.json({ ok: false, error: '填充内容为空相当于清空，请改用「清空」' }, { status: 400 })
      }
      const limitRaw = String(form.get('limit') ?? '').trim()
      const limit = /^\d+$/.test(limitRaw) ? Number(limitRaw) : 0
      const r = fillCells(Buffer.from(bytes), { label, value, ...(limit > 0 ? { limit } : {}) })
      appendLog(`小工具·填充：${name}，命中 ${r.hit} 表 / 写入 ${r.filled} 格`)
      return Response.json({ ok: true, doc: r.doc.toString('base64'), hit: r.hit, filled: r.filled })
    }
    const r = clearCells(Buffer.from(bytes), { label })
    appendLog(`小工具·清空：${name}，命中 ${r.hit} 表 / 清空 ${r.cleared} 格`)
    return Response.json({ ok: true, doc: r.doc.toString('base64'), hit: r.hit, cleared: r.cleared })
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    appendLog(`ERROR 小工具·单元格 ${op} ${name}：${msg}`)
    return Response.json({ ok: false, error: msg }, { status: 400 })
  }
}

/** 记录交付体检（15-小工具集合 tab5）：测试记录交付前检查，只读不落盘 */
async function apiToolsCheckup(req: Request): Promise<Response> {
  logUploadStart(req, '小工具·记录交付体检')
  const form = await req.formData()
  const file = form.get('file')
  if (!(file instanceof File)) {
    return Response.json({ ok: false, error: '缺少上传文件' }, { status: 400 })
  }
  const name = fixFileName(file.name || '未命名.docx')
  const bytes = new Uint8Array(await file.arrayBuffer())
  appendLog(`上传抵达：${name}，${(bytes.length / 1048576).toFixed(1)}MB（小工具·记录交付体检）`)

  try {
    const buf = Buffer.from(bytes)
    if (detectDocKind(buf) === 'spec') {
      return Response.json({
        ok: false,
        error: '这份文档带「终止条件 / 设计人员」，看起来是测试说明；记录交付体检只查测试记录'
      }, { status: 400 })
    }
    const issues = new IssueCollector()
    const report = checkRecord(buf, issues)
    if (report.cases === 0) {
      const msg = issues.issues.find(i => i.level === 'error')?.message ?? '未识别到用例记录表'
      return Response.json({ ok: false, error: msg }, { status: 400 })
    }
    appendLog(`小工具·记录交付体检：${name}，${report.cases} 例 / ${report.steps} 步，问题 ${report.problems.length} 条`)
    return Response.json({ ok: true, report: report, issues: issues.issues })
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    appendLog(`ERROR 小工具·记录交付体检 ${name}：${msg}`)
    return Response.json({ ok: false, error: msg }, { status: 400 })
  }
}

/** 外发清理（15-小工具集合 tab6）：接受修订 / 清批注 / 清属性，三项可多选，产物直出 base64 */
async function apiToolsCleanup(req: Request): Promise<Response> {
  logUploadStart(req, '小工具·外发清理')
  const form = await req.formData()
  const file = form.get('file')
  if (!(file instanceof File)) {
    return Response.json({ ok: false, error: '缺少上传文件' }, { status: 400 })
  }
  const name = fixFileName(file.name || '未命名.docx')
  const bytes = new Uint8Array(await file.arrayBuffer())
  appendLog(`上传抵达：${name}，${(bytes.length / 1048576).toFixed(1)}MB（小工具·外发清理）`)

  let opts = { acceptRevisions: false, clearComments: false, clearProps: false }
  const raw = String(form.get('options') ?? '')
  if (raw !== '') {
    try {
      const parsed = JSON.parse(raw) as Partial<typeof opts>
      opts = {
        acceptRevisions: parsed.acceptRevisions === true,
        clearComments: parsed.clearComments === true,
        clearProps: parsed.clearProps === true
      }
    } catch {
      return Response.json({ ok: false, error: '参数格式错误' }, { status: 400 })
    }
  }
  if (!opts.acceptRevisions && !opts.clearComments && !opts.clearProps) {
    return Response.json({ ok: false, error: '请至少勾选一项清理内容' }, { status: 400 })
  }

  try {
    const issues = new IssueCollector()
    const r = cleanupDocx(Buffer.from(bytes), opts)
    if (r.stats.cellMarks > 0) {
      issues.warning('CLEANUP_CELL_MARKS', `有 ${r.stats.cellMarks} 处单元格插入/删除修订只剥掉了标记、单元格结构保持原样，请人工确认`)
    }
    appendLog(`小工具·外发清理：${name}，修订 ${r.stats.revisions} 处 / 批注 ${r.stats.comments} 条 / 属性 ${r.stats.props} 项`)
    return Response.json({
      ok: true,
      doc: r.doc.toString('base64'),
      name: '已清理-' + name,
      stats: r.stats,
      issues: issues.issues
    })
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    appendLog(`ERROR 小工具·外发清理 ${name}：${msg}`)
    return Response.json({ ok: false, error: msg }, { status: 400 })
  }
}

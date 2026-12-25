/**
 * 小工具集合（工具五，15）：无状态，不进项目库；产物 ≤10MB 直出 base64，大产物落盘 数据/生成/小工具-<hash>/。
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { extractDocCases, detectDocKind } from '../../core/tools/doc2doc.ts'
import { swapCaseTables } from '../../core/tools/swap.ts'
import { fillCells, clearCells, extractCells } from '../../core/tools/cells.ts'
import { checkRecord } from '../../core/tools/checkup.ts'
import { cleanupDocx } from '../../core/tools/cleanup.ts'
import { countDocStats } from '../../core/tools/stats.ts'
import { renderTemplate, renderTemplateBatched, stripAnchorMarks } from '../../core/render/docx.ts'
import { IssueCollector, DEFAULT_PARAMS, type GlobalParams } from '../../core/domain.ts'
import { sha132 } from '../../core/persistence.ts'
import { appendLog } from '../log.ts'
import { dataRoot } from '../store.ts'
import { templateFile, fixFileName, logUploadStart, BATCH_RENDER_THRESHOLD, RECORD_CASE_LIMIT, SPEC_LOOPS, REC_LOOPS, TOOLS_INLINE_MAX_BYTES } from './shared.ts'

/* ------------------------------------------------------------------ *
 * 小工具集合（工具五，15-小工具集合）：无状态，不进项目库；≤10MB 直出 base64，>10MB 落盘 数据/生成/小工具-<hash>/
 * ------------------------------------------------------------------ */

/** 落盘文件名兜底：剥离路径、替换非法字符，防构造文件名把产物写出 数据/生成/小工具-<hash>/ */
function safeBaseName(name: string): string {
  const base = name.replace(/^.*[\\/]/, '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim()
  return base === '' || base === '.' || base === '..' ? '文档.docx' : base
}

/**
 * 小工具产物交付（2026-12-24 大文档落盘交付，15 §18）：≤10MB 直出 base64 供浏览器下载；
 * >10MB 写 数据/生成/小工具-<源文档哈希12>/ 只回路径；写盘失败给明确报错（不静默、不返回半成品）
 */
function deliverToolDoc(srcBuf: Buffer, outBuf: Buffer, outName: string): { delivery: { doc: string } | { path: string }; sizeKB: string; savedTo: string } {
  const sizeKB = (outBuf.length / 1024).toFixed(1)
  if (outBuf.length <= TOOLS_INLINE_MAX_BYTES) {
    return { delivery: { doc: outBuf.toString('base64') }, sizeKB, savedTo: '' }
  }
  const id12 = sha132(srcBuf).slice(0, 12)
  const dir = join(dataRoot(), '生成', '小工具-' + id12)
  const outPath = join(dir, outName)
  try {
    mkdirSync(dir, { recursive: true })
    writeFileSync(outPath, outBuf)
  } catch (e) {
    throw new Error(`产物 ${sizeKB}KB 写入数据目录失败（请确认数据目录可写、磁盘空间充足）：` + (e instanceof Error ? e.message : String(e)))
  }
  return { delivery: { path: outPath }, sizeKB, savedTo: '，已落盘 数据/生成/小工具-' + id12 }
}

/** 说明→记录 / 记录→说明：解析文档用例表 → 模板数据行 → 现有渲染管线 */
export async function apiToolsConvert(req: Request, mode: 'spec2rec' | 'rec2spec'): Promise<Response> {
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
    const steps = cases.reduce((a, c) => a + c.steps.length, 0)
    const outName = mode === 'rec2spec' ? '测试说明-转换.docx' : '测试记录-转换.docx'
    const { delivery, sizeKB, savedTo } = deliverToolDoc(srcBuf, swapped.doc, outName)
    appendLog(`${tag}：${name}，原地替换 ${swapped.swapped} 张用例表（${cases.length} 例 / ${steps} 步），${(swapped.doc.length / 1048576).toFixed(1)}MB，${Date.now() - t0}ms${savedTo}`)
    return Response.json({
      ok: true,
      ...delivery,
      name: outName,
      sizeKB,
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
export async function apiToolsCells(req: Request, op: 'fill' | 'clear' | 'extract'): Promise<Response> {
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
    const srcBuf = Buffer.from(bytes)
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
      const r = extractCells(srcBuf, { labels: labels.slice(0, 3) })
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
      const r = fillCells(srcBuf, { label, value, ...(limit > 0 ? { limit } : {}) })
      const outName = '已填充-' + safeBaseName(name)
      const { delivery, sizeKB, savedTo } = deliverToolDoc(srcBuf, r.doc, outName)
      appendLog(`小工具·填充：${name}，命中 ${r.hit} 表 / 写入 ${r.filled} 格，${(r.doc.length / 1048576).toFixed(1)}MB${savedTo}`)
      return Response.json({ ok: true, ...delivery, sizeKB, hit: r.hit, filled: r.filled })
    }
    const r = clearCells(srcBuf, { label })
    const outName = '已清空-' + safeBaseName(name)
    const { delivery, sizeKB, savedTo } = deliverToolDoc(srcBuf, r.doc, outName)
    appendLog(`小工具·清空：${name}，命中 ${r.hit} 表 / 清空 ${r.cleared} 格，${(r.doc.length / 1048576).toFixed(1)}MB${savedTo}`)
    return Response.json({ ok: true, ...delivery, sizeKB, hit: r.hit, cleared: r.cleared })
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    appendLog(`ERROR 小工具·单元格 ${op} ${name}：${msg}`)
    return Response.json({ ok: false, error: msg }, { status: 400 })
  }
}

/** 记录交付体检（15-小工具集合 tab5）：测试记录交付前检查，只读不落盘 */
export async function apiToolsCheckup(req: Request): Promise<Response> {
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

/** 外发清理（15-小工具集合 tab6）：接受修订 / 清批注 / 清属性，三项可多选，产物交付同其余工具 */
export async function apiToolsCleanup(req: Request): Promise<Response> {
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
    const srcBuf = Buffer.from(bytes)
    const issues = new IssueCollector()
    const r = cleanupDocx(srcBuf, opts)
    if (r.stats.cellMarks > 0) {
      issues.warning('CLEANUP_CELL_MARKS', `有 ${r.stats.cellMarks} 处单元格插入/删除修订只剥掉了标记、单元格结构保持原样，请人工确认`)
    }
    const outName = '已清理-' + safeBaseName(name)
    const { delivery, sizeKB, savedTo } = deliverToolDoc(srcBuf, r.doc, outName)
    appendLog(`小工具·外发清理：${name}，修订 ${r.stats.revisions} 处 / 批注 ${r.stats.comments} 条 / 属性 ${r.stats.props} 项，${(r.doc.length / 1048576).toFixed(1)}MB${savedTo}`)
    return Response.json({
      ok: true,
      ...delivery,
      name: outName,
      sizeKB,
      stats: r.stats,
      issues: issues.issues
    })
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    appendLog(`ERROR 小工具·外发清理 ${name}：${msg}`)
    return Response.json({ ok: false, error: msg }, { status: 400 })
  }
}

/** 测试项与用例统计（15-小工具集合 tab7）：只读，不改文档、不落盘 */
export async function apiToolsStats(req: Request): Promise<Response> {
  logUploadStart(req, '小工具·测试项与用例统计')
  const form = await req.formData()
  const file = form.get('file')
  if (!(file instanceof File)) {
    return Response.json({ ok: false, error: '缺少上传文件' }, { status: 400 })
  }
  const name = fixFileName(file.name || '未命名.docx')
  const bytes = new Uint8Array(await file.arrayBuffer())
  appendLog(`上传抵达：${name}，${(bytes.length / 1048576).toFixed(1)}MB（小工具·测试项与用例统计）`)

  const round = form.get('round') === 'regress' ? 'regress' : 'first'
  try {
    const issues = new IssueCollector()
    const stats = countDocStats(Buffer.from(bytes), round, issues)
    appendLog(`小工具·测试项与用例统计：${name}，${stats.kind === 'outline' ? '测试大纲' : '说明/记录'}，用例 ${stats.cases.total}（步骤行口径 ${stats.stepCases.total}）`)
    return Response.json({ ok: true, stats: stats, issues: issues.issues })
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    appendLog(`ERROR 小工具·测试项与用例统计 ${name}：${msg}`)
    return Response.json({ ok: false, error: msg }, { status: 400 })
  }
}

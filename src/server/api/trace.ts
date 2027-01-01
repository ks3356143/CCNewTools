/**
 * 工具二 · 追踪文档（12）：/api/trace/parse、/api/trace/open、/api/trace/generate。
 */
import { readFileSync } from 'node:fs'
import { readDocx } from '../../core/parse/docx.ts'
import { extractRecordCases, hasRecordCaseTable } from '../../core/parse/record.ts'
import { extractReturnSpec, type ReturnSpecData } from '../../core/parse/returnspec.ts'
import type { CaseRow } from '../../core/convert/rows.ts'
import { applyVmergeToDocx } from '../../core/render/vmerge.ts'
import { buildTraceTable, TYPE_VARS, TRACE_TEMPLATE_NAMES, OUTLINE_VARS, OUTLINE_TASK_VARS, OUTLINE_TEMPLATE, OUTLINE_TASK_TEMPLATE, HEADS_OUTLINE, HEADS_OUTLINE_TASK, HEADS_SPEC, HEADS_REPORT, HEADS_RETURNSPEC, withSysDocName } from '../../core/trace/build.ts'
import { reshapeTraceTemplate } from '../../core/render/tracecols.ts'
import type { TraceRowVM, TraceTable } from '../../core/trace/table.ts'
import { IssueCollector } from '../../core/domain.ts'
import { sha132 } from '../../core/persistence.ts'
import { loadSettings } from '../store.ts'
import { loadProject, recordParse, recordGenerated, projectId, sourceFileOf, sourceTypeOf, isProjectId, setProjectSourceType } from '../projects.ts'
import { appendLog } from '../log.ts'
import { templateFile, readTemplateGrid, fixFileName, logUploadStart, BATCH_RENDER_THRESHOLD, TRACE_LOOPS, TRACE_MODES, errMsg, readUpload, renderDocTask, trySaveGenerated, type TraceMode } from './shared.ts'
import { begin, isCancelled, phase, taskOf } from './task.ts'
import { parseOutlineCases } from './parse.ts'

/**
 * 配对文档解析（12 v2.1：自动识别大纲/说明）。
 * 大纲：SRS/大纲章节号/项名/项标识/类型全有；说明：SRS 没有（留空人工补），其余取用例表追踪关系行。
 * 项目库 hash 按建档类型分派；上传文件先按大纲解析、失败转说明解析。
 */
async function resolveAlign(
  outlineHash: string,
  outlineFile: File | null
): Promise<{ kind: 'outline'; cases: CaseRow[]; sysDocName?: string; info: { name: string; hash: string } } | { kind: 'spec'; rs: ReturnSpecData; info: { name: string; hash: string } } | { err: string; migrated?: boolean }> {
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
      const office = readDocx(ob)
      if (hasRecordCaseTable(office)) {
        // 修复前把测试记录存成了说明项目：改归记录类（源副本文件名不变），从「报告追踪」的最近项目里打开
        setProjectSourceType(p.meta.id, 'record')
        return { err: '所选配对项目是测试记录，已改归「报告追踪」；配对文档请选测试大纲或测试说明', migrated: true }
      }
      const rs = extractReturnSpec(office, iss)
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
    const n = fixFileName(outlineFile.name || '文档.docx')
    // 自动识别：先按大纲解析（找「测试项及方法」章），失败转说明解析
    try {
      const r = parseOutlineCases(n, oh, ob)
      recordParse(n, oh, ob, r.stats, 'outline')
      return { kind: 'outline', cases: r.cases, sysDocName: r.sysDocName, info: { name: n, hash: oh } }
    } catch {
      const iss = new IssueCollector()
      const office = readDocx(ob)
      if (hasRecordCaseTable(office)) {
        return { err: '配对文档是测试记录（需要测试大纲或测试说明）' }
      }
      const rs = extractReturnSpec(office, iss)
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
export async function apiTraceParse(req: Request): Promise<Response> {
  logUploadStart(req, '追踪')
  const t = taskOf(req)
  await begin(t, '正在接收上传…')
  const form = await req.formData()
  const mode = String(form.get('mode') ?? '') as TraceMode
  if (!TRACE_MODES.includes(mode)) {
    return Response.json({ ok: false, error: '未知追踪类型 ' + mode }, { status: 400 })
  }
  const up = await readUpload(form, 'file', '追踪[' + mode + ']')
  if (up === null) {
    return Response.json({ ok: false, error: '缺少上传文件' }, { status: 400 })
  }
  const { name, bytes } = up
  const hash = sha132(bytes)
  try {
    const issues = new IssueCollector()
    const needOutline = mode === 'report' || mode === 'returnSpec'
    // 接收上传 +（配对文档）+ 主文档（大纲一步；记录 / 回归说明分读取与解析两步）+ 建表 + 保存
    if (t !== null) t.steps = needOutline ? 6 : 4

    // 配对文档（report 必须配大纲或说明；回归说明仍只配大纲）。自动识别：大纲/说明二选一
    let alignCases: CaseRow[] = []
    let alignSpec: ReturnSpecData | null = null
    let alignSysDocName: string | undefined
    let outlineInfo: { name: string; hash: string } | null = null
    let alignKind: 'outline' | 'spec' | null = null
    if (needOutline) {
      const outlineFile = form.get('outlineFile')
      const aligned = await phase(t, '正在解析配对文档…', () => resolveAlign(String(form.get('outlineHash') ?? ''), outlineFile instanceof File ? outlineFile : null))
      if ('err' in aligned) {
        return Response.json({ ok: false, error: aligned.err, ...(aligned.migrated === true ? { migrated: true } : {}) }, { status: 400 })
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
        r = await phase(t, '正在解析主文档…', () => parseOutlineCases(name, hash, bytes))
      } catch (e) {
        if (isCancelled(e)) throw e
        const office = readDocx(bytes)
        if (hasRecordCaseTable(office)) {
          return Response.json({ ok: false, error: mode === 'spec' ? '说明追踪需要测试说明或测试大纲（识别到的是测试记录，请切到「报告追踪」）' : '大纲追踪需要测试大纲（识别到的是测试记录，请切到「报告追踪」）' }, { status: 400 })
        }
        const rs = extractReturnSpec(office, issues)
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
        spec = await phase(t, '正在构建追踪表…', () => buildTraceTable({ type: 'spec', specAlign: specAlign! }, issues))
      } else {
        spec = await phase(t, '正在构建追踪表…', () => buildTraceTable({ type: mode, outlineCases: r.cases, sysDocName: r.sysDocName }, issues))
      }
      await phase(t, '正在保存项目…', () => recordParse(name, hash, bytes, r.stats, parsedAs))
      outlineInfo = { name: name, hash: hash }
    } else if (mode === 'report') {
      const office = await phase(t, '正在读取主文档…', () => readDocx(bytes))
      const records = await phase(t, '正在解析用例记录表…', () => extractRecordCases(office, issues))
      if (records.length === 0) {
        return Response.json({ ok: false, error: issues.issues.find(i => i.level === 'error')?.message ?? '未识别到用例记录表' }, { status: 400 })
      }
      const stats = { items: records.length, cases: records.length, steps: records.reduce((a, r) => a + r.stepCount, 0) }
      primaryStats = stats
      await phase(t, '正在保存项目…', () => recordParse(name, hash, bytes, stats, 'record', outlineInfo?.hash))
      spec = await phase(t, '正在构建追踪表…', () => buildTraceTable(
        alignKind === 'spec'
          ? { type: 'report', specAlign: alignSpec!, records: records }
          : { type: 'report', outlineCases: alignCases, records: records, sysDocName: alignSysDocName },
        issues
      ))
    } else {
      const office = await phase(t, '正在读取主文档…', () => readDocx(bytes))
      const rs = await phase(t, '正在解析测试项与用例表…', () => extractReturnSpec(office, issues))
      if (rs.cases.length === 0 && rs.items.length === 0) {
        return Response.json({ ok: false, error: issues.issues.find(i => i.level === 'error')?.message ?? '未识别到回归说明的测试项与用例表' }, { status: 400 })
      }
      const stats = { items: rs.items.length, cases: rs.cases.length, steps: 0 }
      primaryStats = stats
      await phase(t, '正在保存项目…', () => recordParse(name, hash, bytes, stats, 'returnSpec', outlineInfo?.hash))
      spec = await phase(t, '正在构建追踪表…', () => buildTraceTable({ type: 'returnSpec', outlineCases: alignCases, returnSpec: rs, sysDocName: alignSysDocName }, issues))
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
    if (isCancelled(e)) throw e
    const msg = errMsg(e)
    appendLog(`追踪解析[${mode}] ${name}（${(bytes.length / 1048576).toFixed(1)}MB）失败：${msg}`)
    return Response.json({ ok: false, error: msg }, { status: 400 })
  }
}

/**
 * 追踪工具打开最近项目（12 v2）：按项目 sourceType 分派重建追踪表。
 * outline 项目按 mode（outline/spec）重建；record/returnSpec 用 meta.alignHash
 * （或请求指定）从项目库重配大纲。
 */
export async function apiTraceOpen(req: Request): Promise<Response> {
  const t = taskOf(req)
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
        const office = readDocx(buf)
        if (hasRecordCaseTable(office)) {
          // 修复前把测试记录存成了说明项目：改归记录类（源副本文件名不变），下次从「报告追踪」打开
          setProjectSourceType(p.meta.id, 'record')
          return Response.json({ ok: false, migrated: true, error: '该项目是测试记录，已改归「报告追踪」；请到报告追踪页签选好配对大纲后重新上传这份记录' }, { status: 400 })
        }
        const rs = extractReturnSpec(office, iss)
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
      const r = await phase(t, '正在解析大纲…', () => parseOutlineCases(p.meta.name, p.meta.hash, buf))
      const spec = await phase(t, '正在构建追踪表…', () => buildTraceTable({ type: mode, outlineCases: r.cases, sysDocName: r.sysDocName }, issues))
      appendLog(`追踪打开[${mode}] ` + p.meta.name)
      return Response.json({
        ok: true, traceType: mode, spec: spec, issues: issues.issues, stats: r.stats,
        alignKind: 'outline',
        outline: { name: p.meta.name, hash: p.meta.hash }, primary: { name: p.meta.name, hash: p.meta.hash }
      })
    }
    const aligned = await phase(t, '正在解析配对文档…', () => resolveAlign(body.alignHash ?? p.meta.alignHash ?? '', null))
    if ('err' in aligned) {
      return Response.json({ ok: false, alignMissing: true, error: '打开该项目需要重新配对文档：' + aligned.err, ...(aligned.migrated === true ? { migrated: true } : {}) }, { status: 400 })
    }
    let spec: TraceTable
    let stats: { items: number; cases: number; steps: number }
    if (st === 'record') {
      const office = await phase(t, '正在读取测试记录…', () => readDocx(buf))
      const records = await phase(t, '正在解析用例记录表…', () => extractRecordCases(office, issues))
      if (records.length === 0) {
        return Response.json({ ok: false, error: '未识别到用例记录表，请重新上传测试记录' }, { status: 400 })
      }
      stats = { items: records.length, cases: records.length, steps: records.reduce((a, r) => a + r.stepCount, 0) }
      spec = await phase(t, '正在构建追踪表…', () => buildTraceTable(
        aligned.kind === 'spec'
          ? { type: 'report', specAlign: aligned.rs, records: records }
          : { type: 'report', outlineCases: aligned.cases, records: records, sysDocName: aligned.sysDocName },
        issues
      ))
    } else {
      const office = await phase(t, '正在读取回归说明…', () => readDocx(buf))
      const rs = await phase(t, '正在解析测试项与用例表…', () => extractReturnSpec(office, issues))
      stats = { items: rs.items.length, cases: rs.cases.length, steps: 0 }
      spec = await phase(t, '正在构建追踪表…', () => buildTraceTable({ type: 'returnSpec', outlineCases: aligned.kind === 'outline' ? aligned.cases : [], returnSpec: rs, sysDocName: aligned.kind === 'outline' ? aligned.sysDocName : undefined }, issues))
    }
    appendLog(`追踪打开[${st}] ` + p.meta.name + '，配对' + (aligned.kind === 'spec' ? '说明' : '大纲') + ' ' + aligned.info.name)
    return Response.json({
      ok: true, traceType: st === 'record' ? 'report' : st, spec: spec, issues: issues.issues, stats: stats,
      alignKind: aligned.kind,
      outline: aligned.info, primary: { name: p.meta.name, hash: p.meta.hash }
    })
  } catch (e) {
    if (isCancelled(e)) throw e
    const msg = errMsg(e)
    appendLog('ERROR 追踪打开失败 ' + msg)
    return Response.json({ ok: false, error: msg }, { status: 400 })
  }
}

/**
 * 追踪文档生成（12-追踪文档工具 v2）：前端送来编辑后的 rows（执行结果列可改），
 * 按类型选四套模板渲染 + vMerge 后处理。
 */
export async function apiTraceGenerate(req: Request): Promise<Response> {
  const t = taskOf(req, 3)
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
  // 项目 id 来自请求，先判合法再拿去拼落盘路径（2026-12-26 复查：以前能把产物写到数据目录之外）
  const id12 = body.primary.hash ? projectId(body.primary.hash) : null
  if (id12 !== null && !isProjectId(id12)) {
    return Response.json({ ok: false, error: '项目标识无效' }, { status: 400 })
  }
  // 大纲表按形态分派：无任务书 / 含任务书模板（任务书块整块省略 = 用户裁定动态表头）；
  // 行数据是前端列配置投影后的形态，列序 = 行内 cells 序，按此组装渲染对象
  const colsIn = Array.isArray(body.cols) && body.cols.length > 0 ? body.cols : null
  let fullVars: string[]
  let tmplName: string
  if (body.traceType === 'outline') {
    // 任务书模板按列配置含 taskBookChapter 判定；未传配置时按行数据列数与两套全量精确匹配
    const known = colsIn !== null ? colsIn.filter(v => v === 'no' || OUTLINE_TASK_VARS.includes(v)) : null
    const hasTaskCol = known !== null ? known.includes('taskBookChapter') : rows[0].cells.length === OUTLINE_TASK_VARS.length
    fullVars = hasTaskCol ? OUTLINE_TASK_VARS : OUTLINE_VARS
    tmplName = hasTaskCol ? OUTLINE_TASK_TEMPLATE : OUTLINE_TEMPLATE
  } else {
    fullVars = TYPE_VARS[body.traceType]
    tmplName = TRACE_TEMPLATE_NAMES[body.traceType]
  }
  // 前端传了列配置 → 按配置序投影全量 vars（列显隐/顺序，2026-11-28 同事需求）；未传（老前端）→ 全量原序
  const vars = colsIn !== null ? colsIn.filter(v => fullVars.includes(v)) : fullVars
  if (vars.length === 0) {
    return Response.json({ ok: false, error: '列配置为空，请至少保留一列' }, { status: 400 })
  }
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
      groupsOf.push(...g.cols.map(() => g.group))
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
  const batched = rows.length > BATCH_RENDER_THRESHOLD
  const buf0 = await renderDocTask(t, '正在渲染追踪表…', tmpl, { traceRows: data, configName }, TRACE_LOOPS, batched)
  // vMerge 后处理：按 span 标记对数据行做纵向合并（双层表头 = 2 行）
  const buf = await phase(t, '正在合并单元格…', () => applyVmergeToDocx(buf0, rows, 2))
  const elapsed = Date.now() - t0

  // 落盘副本 + 浏览器下载双通道（2026-12-28 取消 10MB 阈值）：一律附 base64 供浏览器直接下载
  const name = '追踪文档-生成.docx'
  const saved = await phase(t, '正在保存产物…', () => {
    const s = id12 !== null ? trySaveGenerated(id12, name, buf) : null
    if (body.primary.hash) recordGenerated(body.primary.hash)
    return s
  })
  const files = saved !== null ? [saved.info] : []
  const mode = batched ? `分批渲染（${Math.ceil(rows.length / 1000)} 批追踪行）` : '整体渲染'
  appendLog(`生成追踪文档[${body.traceType}]：${body.primary.name}，${rows.length} 行，${mode} ${elapsed}ms${id12 !== null ? '，已落盘 数据/生成/' + id12 : ''}`)
  return Response.json({
    ok: true,
    name: name,
    sizeKB: (buf.length / 1024).toFixed(1),
    files: files,
    ...(saved?.note ? { saveNote: saved.note } : {}),
    // 浏览器下载（所有大小均附）
    doc: buf.toString('base64')
  })
}

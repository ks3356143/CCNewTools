/**
 * 工具三 · 回归测试说明（13）：/api/regress/parse、/api/regress/generate。
 */
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { readDocx } from '../../core/parse/docx.ts'
import { extractOutline } from '../../core/parse/outline.ts'
import { extractRecordCases } from '../../core/parse/record.ts'
import type { ParsedOutline } from '../../core/domain.ts'
import { IssueCollector, DEFAULT_PARAMS, type GlobalParams } from '../../core/domain.ts'
import { selectRegressCases, buildRegressData } from '../../core/regress/build.ts'
import { regressPost } from '../../core/regress/post.ts'
import { renderTemplate } from '../../core/render/docx.ts'
import { sha132 } from '../../core/persistence.ts'
import { loadProject, recordParse, recordGenerated, projectId, sourceFileOf, sourceTypeOf } from '../projects.ts'
import { dataRoot } from '../store.ts'
import { appendLog } from '../log.ts'
import { templateFile, fixFileName, logUploadStart } from './shared.ts'

/**
 * 回归测试说明工具（工具三）：配对大纲（项目库或上传）→ 全量解析大纲测试项
 * （13-回归测试说明工具：需要 ParsedOutline 的原文五字段，不能走 trace 的转换行通道）。
 */
export async function resolveOutlineForRegress(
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
      return { err: '配对文档不是测试大纲（未找到「测试项及方法」或「测试内容及方法」章节），请确认后重新上传' }
    }
  }
  return { err: '请提供测试大纲（从项目库选择或上传）' }
}

/** 回归解析：上传测试记录（或从项目库打开记录项目）+ 配对大纲 → 不通过用例草稿（13） */
export async function apiRegressParse(req: Request): Promise<Response> {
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
export async function apiRegressGenerate(req: Request): Promise<Response> {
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

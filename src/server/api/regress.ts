/**
 * 工具三 · 回归测试说明（13）：/api/regress/parse、/api/regress/generate。
 */
import { readDocx } from '../../core/parse/docx.ts'
import { extractOutline } from '../../core/parse/outline.ts'
import { extractRecordCases } from '../../core/parse/record.ts'
import type { ParsedOutline } from '../../core/domain.ts'
import { IssueCollector, DEFAULT_PARAMS, type GlobalParams } from '../../core/domain.ts'
import { selectRegressCases, buildRegressData } from '../../core/regress/build.ts'
import { regressPost } from '../../core/regress/post.ts'
import { renderTemplate } from '../../core/render/docx.ts'
import { sha132 } from '../../core/persistence.ts'
import { recordParse, recordGenerated, projectId, readProjectSource, loadProject, sourceTypeOf } from '../projects.ts'
import { appendLog } from '../log.ts'
import { templateFile, fixFileName, logUploadStart, INLINE_MAX_BYTES, errMsg, readUpload, trySaveGenerated } from './shared.ts'

/**
 * 回归测试说明工具（工具三）：配对大纲（项目库或上传）→ 全量解析大纲测试项
 * （13-回归测试说明工具：需要 ParsedOutline 的原文五字段，不能走 trace 的转换行通道）。
 */
export async function resolveOutlineForRegress(
  hash: string,
  file: File | null
): Promise<{ parsed: ParsedOutline; info: { name: string; hash: string } } | { err: string }> {
  if (hash !== '') {
    const src = readProjectSource(hash, 'outline')
    if (src === null) {
      const p = loadProject(projectId(hash))
      if (p !== null && sourceTypeOf(p.meta) !== 'outline') {
        return { err: '所选配对项目不是测试大纲（当前是' + (sourceTypeOf(p.meta) === 'record' ? '测试记录' : sourceTypeOf(p.meta) === 'spec' ? '测试说明' : '回归说明') + '项目），请换选大纲项目或上传大纲文件' }
      }
      return { err: '所选大纲项目无效或没有源文件副本，请重新选择或上传' }
    }
    const iss = new IssueCollector()
    return { parsed: extractOutline(readDocx(src.bytes), iss), info: { name: src.meta.name, hash: src.meta.hash } }
  }
  if (file !== null) {
    const ob = new Uint8Array(await file.arrayBuffer())
    const oh = sha132(ob)
    const n = fixFileName(file.name || '测试大纲.docx')
    const iss = new IssueCollector()
    let parsed: ParsedOutline
    try {
      parsed = extractOutline(readDocx(ob), iss)
    } catch {
      return { err: '配对文档不是测试大纲（未找到「测试项及方法」或「测试内容及方法」章节），请确认后重新上传' }
    }
    // 建档写盘放在解析判定之后：写盘失败要报真实原因，不能被「不是测试大纲」盖住
    recordParse(n, oh, ob, parsed.stats, 'outline')
    return { parsed, info: { name: n, hash: oh } }
  }
  return { err: '请提供测试大纲（从项目库选择或上传）' }
}

/** 回归解析：上传测试记录（或从项目库打开记录项目）+ 配对大纲 → 不通过用例草稿（13） */
export async function apiRegressParse(req: Request): Promise<Response> {
  logUploadStart(req, '回归')
  const form = await req.formData()
  const recordHash = String(form.get('recordHash') ?? '')
  let name: string
  let rb: Uint8Array
  let hash: string
  let freshUpload = false
  const up = await readUpload(form, 'file', '回归记录')
  if (up !== null) {
    name = up.name
    rb = up.bytes
    hash = sha132(rb)
    freshUpload = true
  } else if (recordHash !== '') {
    // 从项目库打开记录（35MB 级真实记录不该每次重传）
    const src = readProjectSource(recordHash, 'record')
    if (src === null) {
      return Response.json({ ok: false, error: '记录项目无效或没有源文件副本，请重新上传' }, { status: 400 })
    }
    name = src.meta.name
    hash = src.meta.hash
    rb = src.bytes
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
    const msg = errMsg(e)
    appendLog(`ERROR 回归解析 ${name}：${msg}`)
    return Response.json({ ok: false, error: msg }, { status: 400 })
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
    const os = readProjectSource(body.outline.hash, 'outline')
    if (os === null) {
      return Response.json({ ok: false, error: '大纲项目无效，请重新配对上传' }, { status: 400 })
    }
    const rs = readProjectSource(body.record.hash, 'record')
    if (rs === null) {
      return Response.json({ ok: false, error: '记录项目无效，请重新配对上传' }, { status: 400 })
    }
    const issues = new IssueCollector()
    const parsed = extractOutline(readDocx(os.bytes), issues)
    const records = extractRecordCases(readDocx(rs.bytes), issues)
    if (records.length === 0) {
      return Response.json({ ok: false, error: '测试记录中没有用例记录表' }, { status: 400 })
    }
    const data = buildRegressData(parsed, body.selected, params)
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
    const saveNotes: string[] = []
    const files = [
      { name: '回归测试说明-生成.docx', buf: specDocBuf },
      { name: '回归测试记录-生成.docx', buf: recDocBuf }
    ].map(o => {
      const sr = trySaveGenerated(id12, o.name, o.buf)
      if (sr.note) saveNotes.push(sr.note)
      return {
        ...sr.info,
        // ≤10MB 附 base64 供浏览器直接下载；超大产物走 path 提示
        ...(o.buf.length <= INLINE_MAX_BYTES ? { doc: o.buf.toString('base64') } : {})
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
      ...(saveNotes.length > 0 ? { saveNote: saveNotes.join('\n') } : {}),
      stats: data.stats,
      issues: data.issues
    })
  } catch (e) {
    const msg = errMsg(e)
    appendLog('ERROR 回归生成 ' + msg)
    return Response.json({ ok: false, error: msg }, { status: 400 })
  }
}

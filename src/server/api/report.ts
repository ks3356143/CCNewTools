/**
 * 工具四 · 报告统计与需求符合性（14）：/api/report/generate。
 */
import { readDocx } from '../../core/parse/docx.ts'
import { extractRecordCases } from '../../core/parse/record.ts'
import { buildConfData } from '../../core/report/build.ts'
import type { DescMode } from '../../core/report/trim.ts'
import type { ProofMode } from '../../core/report/proof.ts'
import { reportPost } from '../../core/report/post.ts'
import { renderTemplate } from '../../core/render/docx.ts'
import { IssueCollector, DEFAULT_PARAMS } from '../../core/domain.ts'
import { sha132 } from '../../core/persistence.ts'
import { recordParse, recordGenerated, projectId, readProjectSource } from '../projects.ts'
import { appendLog } from '../log.ts'
import { templateFile, logUploadStart, INLINE_MAX_BYTES, errMsg, readUpload, trySaveGenerated } from './shared.ts'
import { resolveOutlineForRegress } from './regress.ts'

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
    const descModeRaw = String(form.get('descMode') ?? '')
    const descMode: DescMode = descModeRaw === 'clip' || descModeRaw === 'full' || descModeRaw === 'smart' ? descModeRaw : 'brief'
    // 测评结果写法（2026-12-25）：lines=逐子项分行（默认）；merged=同骨架合并 + 相近要点聚类并成一段
    const proofMode: ProofMode = String(form.get('proofMode') ?? '') === 'merged' ? 'merged' : 'lines'
    const data = buildConfData(outline.parsed, records, regRecords, DEFAULT_PARAMS, descMode, proofMode)
    const t0 = Date.now()
    // v2（2026-11-22 用户七点反馈）：段落统计 + 表26/33/34 + 表38 全量渲染
    const docBuf = reportPost(renderTemplate(templateFile('报告模板.docx'), {
      confRows: data.rows,
      t26Rows: data.t26Rows,
      ...data.vars
    }))
    // 落盘交付沿用工具三规则：数据/生成/<大纲项目id12>/，≤10MB 附 base64 下载
    const sr = trySaveGenerated(projectId(outline.info.hash), '软件测评报告-生成.docx', docBuf)
    const saved = sr.info
    if (freshUpload) {
      const rstats = { items: outline.parsed.stats.items, cases: records.length, steps: records.reduce((a, r) => a + r.stepCount, 0) }
      recordParse(rname, rhash, rb, rstats, 'record', outline.info.hash)
    }
    appendLog(
      `生成报告：${outline.info.name} + ${rname}` + (gb !== null ? ` + ${gname}` : '') +
      `，表38 ${data.rows.length} 行（首轮通过 ${data.stats.firstPass} / 回归通过 ${data.stats.regPass} / 待回归核验 ${data.stats.firstFail + data.stats.regFail} / 未测试 ${data.stats.untested}），${Date.now() - t0}ms`
    )
    recordGenerated(outline.info.hash)
    if (!freshUpload && recordHash !== '') recordGenerated(rhash)
    return Response.json({
      ok: true,
      ...(sr.note ? { saveNote: sr.note } : {}),
      files: [{
        ...saved,
        ...(docBuf.length <= INLINE_MAX_BYTES ? { doc: docBuf.toString('base64') } : {})
      }],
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

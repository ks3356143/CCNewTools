/**
 * 工具一 · 生成（F2/F3）：/api/generate —— 测试说明 + 测试记录双产物。
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { CaseRow } from '../../core/convert/rows.ts'
import { renderTemplate, renderTemplateBatched, stripAnchorMarks } from '../../core/render/docx.ts'
import { DEFAULT_PARAMS, type GlobalParams } from '../../core/domain.ts'
import { projectId, recordGenerated } from '../projects.ts'
import { dataRoot } from '../store.ts'
import { appendLog } from '../log.ts'
import { templateFile, BATCH_RENDER_THRESHOLD, RECORD_CASE_LIMIT, SPEC_LOOPS, REC_LOOPS } from './shared.ts'

export async function apiGenerate(req: Request): Promise<Response> {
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

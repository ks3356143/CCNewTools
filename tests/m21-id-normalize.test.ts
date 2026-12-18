import { describe, test, expect } from 'bun:test'
import { buildDocxBuffer, DESC, METHOD, type Cell, type DocSpec } from './helpers/ooxml.ts'
import { readDocx } from '../src/core/parse/docx.ts'
import { extractOutline } from '../src/core/parse/outline.ts'
import { convertToTemplateData } from '../src/core/convert/index.ts'
import { selectRegressCases } from '../src/core/regress/build.ts'
import { buildConfData } from '../src/core/report/build.ts'
import { buildTraceTable } from '../src/core/trace/build.ts'
import { checkRecord } from '../src/core/tools/checkup.ts'
import { DEFAULT_PARAMS, IssueCollector, type GlobalParams } from '../src/core/domain.ts'
import type { RecordCase } from '../src/core/parse/record.ts'

/** M21 标识归一：大小写与中间空格（2026-12-17 用户拍板）——手打标识手滑不再对不上 */

const PARAMS: GlobalParams = { ...DEFAULT_PARAMS, tester: '张三', monitor: '李四', timeStart: '2026-12-01', timeEnd: '2026-12-05' }

function itemTable(name: string, itemId: string, caseTitle: string): Cell[][] {
  return [
    [{ text: '测试项名称' }, { text: name }, { text: '测试项标识' }, { text: itemId }, { text: '优先级' }, { text: '高' }],
    [{ text: '追踪关系' }, { text: '《某需求规格说明》4.4 ' + name }],
    [{ text: '需求描述' }, { text: name + '需求描述' }],
    [DESC, '1.' + caseTitle + '（' + itemId + '001）\n' + caseTitle + '综述。'],
    [METHOD, '1.' + caseTitle + '（' + itemId + '001）\n1）执行操作，查看结果是否正确；']
  ]
}

function outline(itemIds: string[]): DocSpec {
  const content: DocSpec['content'] = [
    { kind: 'p', para: { text: '测试项及方法', heading: 2, numId: 1, ilvl: 1 } },
    { kind: 'p', para: { text: '功能测试', heading: 4, numId: 1, ilvl: 3 } }
  ]
  itemIds.forEach((id, i) => content.push({ kind: 'tbl', rows: itemTable('项' + (i + 1), id, '用例' + (i + 1)) }))
  return { content }
}

function parsedOf(spec: DocSpec) {
  return extractOutline(readDocx(new Uint8Array(buildDocxBuffer(spec))), new IssueCollector())
}

const rec = (over: Partial<RecordCase>): RecordCase => ({
  caseName: '用例1', caseId: 'YL_A_B_001', traceChapter: '', traceItemName: '', traceItemId: '',
  stepCount: 1, stepResults: ['未通过'], stepExpects: [], stepActuals: [], executed: '已执行', problemId: '/', typeName: '功能测试',
  ...over
} as RecordCase)

/* ---------------- 工具二 · 追踪 ---------------- */

describe('工具二：标识大小写与空格', () => {
  test('记录标识全小写 → 仍能对上大纲', () => {
    const rows = convertToTemplateData(parsedOf(outline(['XQ_A_B'])), PARAMS).cases
    const issues = new IssueCollector()
    const t = buildTraceTable({
      type: 'report',
      outlineCases: rows,
      records: [rec({ caseId: 'yl_a_b_001' })]
    }, issues)
    expect(t.rows[0].cells[5]).toBe(rows[0].chapter)
    expect(issues.issues.some(i => i.code === 'TRACE_ALIGN_MISS')).toBe(false)
  })

  test('记录标识中间带空格 → 仍能对上', () => {
    const rows = convertToTemplateData(parsedOf(outline(['XQ_A_B'])), PARAMS).cases
    const issues = new IssueCollector()
    const t = buildTraceTable({
      type: 'report',
      outlineCases: rows,
      records: [rec({ caseId: 'YL _A_B_001' })]
    }, issues)
    expect(t.rows[0].cells[5]).toBe(rows[0].chapter)
    expect(issues.issues.some(i => i.code === 'TRACE_ALIGN_MISS')).toBe(false)
  })

  test('记录追踪行的测试项标识小写 → 测试项级兜底也能对上', () => {
    const rows = convertToTemplateData(parsedOf(outline(['XQ_A_B'])), PARAMS).cases
    const issues = new IssueCollector()
    const t = buildTraceTable({
      type: 'report',
      outlineCases: rows,
      records: [rec({ caseId: 'YL_ZZ_001', traceItemId: 'xq_a_b' })]
    }, issues)
    expect(t.rows[0].cells[5]).toBe(rows[0].chapter)
  })

  test('大小写不同但归一后相同的两个测试项 → 测试项级按撞号处理（按序配对 + 告警，不静默取第一个）', () => {
    const rows = convertToTemplateData(parsedOf(outline(['XQ_A_B', 'xq_a_b'])), PARAMS).cases
    expect(rows.length).toBe(2)
    const issues = new IssueCollector()
    // 用例标识对不上（走测试项级兜底），测试项标识归一后相同 → 两个候选 → 按出现顺序配对
    const t = buildTraceTable({
      type: 'report',
      outlineCases: rows,
      records: [
        rec({ caseId: 'YL_ZZ_001', caseName: '甲', traceItemId: 'XQ_A_B' }),
        rec({ caseId: 'YL_ZZ_001', caseName: '乙', traceItemId: 'xq_a_b' })
      ]
    }, issues)
    expect(t.rows[0].cells[7]).toBe(rows[0].itemItemId)
    expect(t.rows[1].cells[7]).toBe(rows[1].itemItemId)
    expect(issues.issues.some(i => i.code === 'TRACE_ALIGN_DUP')).toBe(true)
  })
})

/* ---------------- 工具三 / 工具四 ---------------- */

describe('工具三/四：标识大小写与空格', () => {
  test('回归草稿：记录标识小写 → 匹配上，不进未匹配', () => {
    const parsed = parsedOf(outline(['XQ_A_B']))
    const draft = selectRegressCases(parsed, [rec({ caseId: 'yl_a_b_001' })], PARAMS)
    expect(draft.stats.matched).toBe(1)
    expect(draft.unmatched.length).toBe(0)
  })

  test('回归草稿：记录标识中间带空格 → 匹配上', () => {
    const parsed = parsedOf(outline(['XQ_A_B']))
    const draft = selectRegressCases(parsed, [rec({ caseId: 'YL _A_B_001' })], PARAMS)
    expect(draft.stats.matched).toBe(1)
    expect(draft.unmatched.length).toBe(0)
  })

  test('报告统计：记录标识小写 → 不出现「标识对不上」类告警', () => {
    const parsed = parsedOf(outline(['XQ_A_B']))
    const data = buildConfData(parsed, [rec({ caseId: 'yl_a_b_001' })], [], PARAMS)
    expect(data.issues.some(i => i.code === 'REPORT_CASE_NO_RECORD')).toBe(false)
  })
})

/* ---------------- 体检口径不变 ---------------- */

describe('交付体检口径不变', () => {
  test('小写标识仍报「格式不是 YL_xxx_NNN」', () => {
    const buf = buildDocxBuffer({
      content: [{
        kind: 'tbl',
        rows: [
          [{ text: '测试用例名称' }, { text: '用例甲' }, { text: '标识' }, { text: 'yl_a_001' }],
          [{ text: '追踪关系' }, { text: '软件测试依据：软件测评大纲\n测试需求分析：6.2.1.1 项甲\n测试需求标识：XQ_A' }],
          [{ text: '序号' }, { text: '输入及操作' }, { text: '期望结果与评估标准' }, { text: '实测结果' }, { text: '通过与否' }],
          [{ text: '1' }, { text: '执行操作' }, { text: '结果正确' }, { text: '正常' }, { text: '通过' }],
          [{ text: '执行状态' }, { text: '已执行' }, { text: '测试时间' }, { text: '2026-12-01' }, { text: '测试人员' }, { text: '张三' }, { text: '监测人员' }, { text: '李四' }, { text: '问题单标识' }, { text: '/' }]
        ]
      }]
    })
    const report = checkRecord(buf, new IssueCollector())
    expect(report.problems.some(p => p.kind === 'id' && p.detail.includes('格式'))).toBe(true)
  })
})

import { describe, test, expect } from 'bun:test'
import { buildTraceTable } from '../src/core/trace/build.ts'
import { IssueCollector } from '../src/core/domain.ts'
import type { CaseRow } from '../src/core/convert/rows.ts'
import type { RecordCase } from '../src/core/parse/record.ts'
import type { ReturnSpecData } from '../src/core/parse/returnspec.ts'

/** M17 追踪对齐：配对文档里标识重复时按出现顺序配对（2026-12-17 用户反馈） */

const mkCase = (over: Partial<CaseRow>): CaseRow => ({
  head2: null, head3: null, head4: null, head5: null, head6: null, head7: null, head8: null, head9: null,
  path: [], typeName: '功能测试', groupName: null, itemName: '项A', chapter: '6.2.1.1',
  itemId: 'XQ_A', caseId: 'YL_A_001', mingcheng: '用例', summary: '', init: '', constraint: '',
  steps: [], designer: '', testTime: '', tester: '', monitor: '', trace: '', itemItemId: 'XQ_A',
  srsChapter: '/', srsDesc: '/', sysChapter: '/', sysName: '/', taskBookChapter: '/', taskBookName: '/', expectSource: '方法切分', suspectCount: 0,
  reviewed: false, excluded: false, dismissedSuspects: [],
  ...over
} as CaseRow)

const mkRec = (over: Partial<RecordCase>): RecordCase => ({
  caseName: '用例', caseId: 'YL_A_001', traceChapter: '', traceItemName: '', traceItemId: '',
  stepCount: 1, stepResults: ['通过'], stepExpects: [], stepActuals: [], executed: '已执行', problemId: '/', typeName: '',
  ...over
} as RecordCase)

/** 两个测试项标识写成一样（测试人员疏忽）→ 用例标识也随之重复 */
const dupCases = (): CaseRow[] => [
  mkCase({ caseId: 'YL_A_001', itemItemId: 'XQ_A', itemName: '项A1', chapter: '6.2.1.1', srsChapter: '3.1', srsDesc: '参数' }),
  mkCase({ caseId: 'YL_A_001', itemItemId: 'XQ_A', itemName: '项A2', chapter: '6.2.1.2', srsChapter: '3.2', srsDesc: '查询' })
]

describe('报告追踪：标识重复按出现顺序配对', () => {
  test('两个测试项同标识 → 记录两行分别落到两个项', () => {
    const issues = new IssueCollector()
    const t = buildTraceTable({
      type: 'report',
      outlineCases: dupCases(),
      records: [mkRec({ caseId: 'YL_A_001', caseName: '记录一' }), mkRec({ caseId: 'YL_A_001', caseName: '记录二' })]
    }, issues)
    // 报告表列序：0 序号 / 1-2 系统规格说明 / 3-4 SRS / 5 大纲章节号 / 6 项名 / 7 项标识 / 8 类型 / 9 记录标识 / 10 记录用例名 / 11 执行结果 / 12 备注
    expect(t.rows[0].cells[5]).toBe('6.2.1.1')
    expect(t.rows[0].cells[6]).toBe('项A1')
    expect(t.rows[0].cells[3]).toBe('3.1')
    expect(t.rows[1].cells[5]).toBe('6.2.1.2')
    expect(t.rows[1].cells[6]).toBe('项A2')
    expect(t.rows[1].cells[3]).toBe('3.2')
    // 重复要提示，且不误报「未找到」
    expect(issues.issues.some(i => i.code === 'TRACE_ALIGN_DUP')).toBe(true)
    expect(issues.issues.some(i => i.code === 'TRACE_ALIGN_MISS')).toBe(false)
  })

  test('记录行比候选多 → 多出的行需求列留空 + 溢出告警（不报未找到）', () => {
    const issues = new IssueCollector()
    const t = buildTraceTable({
      type: 'report',
      outlineCases: dupCases(),
      records: [
        mkRec({ caseId: 'YL_A_001', caseName: '记录一' }),
        mkRec({ caseId: 'YL_A_001', caseName: '记录二' }),
        mkRec({ caseId: 'YL_A_001', caseName: '记录三' })
      ]
    }, issues)
    expect(t.rows[0].cells[6]).toBe('项A1')
    expect(t.rows[1].cells[6]).toBe('项A2')
    expect(t.rows[2].cells[5]).toBe('')
    expect(t.rows[2].cells[6]).toBe('')
    expect(t.rows[2].cells[9]).toBe('YL_A_001')
    expect(issues.issues.some(i => i.code === 'TRACE_ALIGN_DUP_OVERFLOW')).toBe(true)
    expect(issues.issues.some(i => i.code === 'TRACE_ALIGN_MISS')).toBe(false)
  })

  test('配对文档无重复 → 行为不变（同一标识多行记录仍都落到该用例）', () => {
    const issues = new IssueCollector()
    const t = buildTraceTable({
      type: 'report',
      outlineCases: [mkCase({ caseId: 'YL_A_001', itemName: '项A', chapter: '6.2.1.1' })],
      records: [mkRec({ caseId: 'YL_A_001' }), mkRec({ caseId: 'YL_A_001' })]
    }, issues)
    expect(t.rows[0].cells[6]).toBe('项A')
    expect(t.rows[1].cells[6]).toBe('项A')
    expect(issues.issues.some(i => i.code === 'TRACE_ALIGN_DUP')).toBe(false)
    expect(issues.issues.some(i => i.code === 'TRACE_ALIGN_DUP_OVERFLOW')).toBe(false)
  })

  test('无标识的记录行不受影响', () => {
    const issues = new IssueCollector()
    const t = buildTraceTable({
      type: 'report',
      outlineCases: dupCases(),
      records: [mkRec({ caseId: '', caseName: '没标识' })]
    }, issues)
    expect(t.rows[0].cells[5]).toBe('')
    expect(t.rows[0].cells[10]).toBe('没标识')
  })
})

describe('回归说明追踪：标识重复按出现顺序配对', () => {
  const rs = (): ReturnSpecData => ({
    items: [],
    cases: [
      { caseName: '回归用例一', caseId: 'YL_A_001', caseChapter: '6.1.1', traceChapter: '', traceItemName: '', traceItemId: '', typeName: '功能测试' },
      { caseName: '回归用例二', caseId: 'YL_A_001', caseChapter: '6.1.2', traceChapter: '', traceItemName: '', traceItemId: '', typeName: '功能测试' }
    ]
  })

  test('两行分别落到两个大纲测试项', () => {
    const issues = new IssueCollector()
    const t = buildTraceTable({ type: 'returnSpec', outlineCases: dupCases(), returnSpec: rs() }, issues)
    // 回归表列序：0 序号 / 1-2 系统规格说明 / 3-4 SRS / 5 大纲章节号 / 6 项名 / 7 项标识 / 8 类型 / 9 用例章节号 / 10 用例名 / 11 标识
    expect(t.rows[0].cells[5]).toBe('6.2.1.1')
    expect(t.rows[0].cells[6]).toBe('项A1')
    expect(t.rows[1].cells[5]).toBe('6.2.1.2')
    expect(t.rows[1].cells[6]).toBe('项A2')
    expect(issues.issues.some(i => i.code === 'TRACE_ALIGN_DUP')).toBe(true)
  })

  test('记录行多于候选 → 多出的行留空 + 溢出告警', () => {
    const data = rs()
    data.cases.push({ caseName: '回归用例三', caseId: 'YL_A_001', caseChapter: '6.1.3', traceChapter: '', traceItemName: '', traceItemId: '', typeName: '功能测试' })
    const issues = new IssueCollector()
    const t = buildTraceTable({ type: 'returnSpec', outlineCases: dupCases(), returnSpec: data }, issues)
    expect(t.rows[2].cells[5]).toBe('')
    expect(t.rows[2].cells[6]).toBe('')
    expect(issues.issues.some(i => i.code === 'TRACE_ALIGN_DUP_OVERFLOW')).toBe(true)
  })
})

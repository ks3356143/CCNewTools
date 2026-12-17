import { describe, test, expect, beforeAll } from 'bun:test'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildDocxBuffer, DESC, METHOD, type Cell, type DocSpec } from './helpers/ooxml.ts'
import { readDocx } from '../src/core/parse/docx.ts'
import { extractOutline } from '../src/core/parse/outline.ts'
import { extractRecordCases } from '../src/core/parse/record.ts'
import { convertToTemplateData } from '../src/core/convert/index.ts'
import { selectRegressCases, buildRegressData, matchRow, newMatchCursor, rowKeyOf } from '../src/core/regress/build.ts'
import { buildConfData } from '../src/core/report/build.ts'
import { buildTraceTable } from '../src/core/trace/build.ts'
import { DEFAULT_PARAMS, IssueCollector, type GlobalParams } from '../src/core/domain.ts'
import type { RecordCase } from '../src/core/parse/record.ts'
import type { ReturnSpecData } from '../src/core/parse/returnspec.ts'

/** M18 跨文档对齐的重复键问题（2026-12-17 全面排查）：工具三/工具四按出现顺序配对、勾选按行、撞键告警 */

beforeAll(() => {
  process.env.CC_DATA_DIR = mkdtempSync(join(tmpdir(), 'cc-m18-'))
})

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

/** 两个测试项标识写成一样（测试人员疏忽），分处两个章节 → 用例标识随之重复 */
function dupOutline(): DocSpec {
  return {
    content: [
      { kind: 'p', para: { text: '测试项及方法', heading: 2, numId: 1, ilvl: 1 } },
      { kind: 'p', para: { text: '功能测试', heading: 4, numId: 1, ilvl: 3 } },
      { kind: 'tbl', rows: itemTable('项一', 'XQ_A_B', '用例甲') },
      { kind: 'p', para: { text: '性能测试', heading: 4, numId: 1, ilvl: 3 } },
      { kind: 'tbl', rows: itemTable('项二', 'XQ_A_B', '用例乙') }
    ]
  }
}

/** 两个测试项标识一样、且挂在同一个标题下（章节号也相同）→ itemId+章节 撞键 */
function collideOutline(): DocSpec {
  return {
    content: [
      { kind: 'p', para: { text: '测试项及方法', heading: 2, numId: 1, ilvl: 1 } },
      { kind: 'p', para: { text: '功能测试', heading: 4, numId: 1, ilvl: 3 } },
      { kind: 'tbl', rows: itemTable('项一', 'XQ_A_B', '用例甲') },
      { kind: 'tbl', rows: itemTable('项二', 'XQ_A_B', '用例乙') }
    ]
  }
}

function parsedOf(spec: DocSpec) {
  return extractOutline(readDocx(new Uint8Array(buildDocxBuffer(spec))), new IssueCollector())
}

const rec = (over: Partial<RecordCase>): RecordCase => ({
  caseName: '记录里的名字', caseId: 'YL_A_B_001', traceChapter: '', traceItemName: '', traceItemId: '',
  stepCount: 1, stepResults: ['未通过'], stepExpects: [], stepActuals: [], executed: '已执行', problemId: '/', typeName: '功能测试',
  ...over
} as RecordCase)

/* ---------------- matchRow 顺序配对 ---------------- */

describe('matchRow：同标识多候选按出现顺序配对', () => {
  test('名称消歧失败时，第 k 个记录行落到第 k 个大纲候选', () => {
    const rows = convertToTemplateData(parsedOf(dupOutline()), PARAMS).cases
    const cursor = newMatchCursor()
    const m1 = matchRow(rows, rec({ caseName: '对不上甲' }), cursor)
    const m2 = matchRow(rows, rec({ caseName: '对不上乙' }), cursor)
    expect(m1).not.toBeNull()
    expect(m2).not.toBeNull()
    expect(m1!.row).not.toBe(m2!.row)
    expect(m1!.row.chapter).not.toBe(m2!.row.chapter)
    expect(cursor.dups.size).toBe(1)
    expect(cursor.overflow.length).toBe(0)
  })

  test('候选用完 → 返回 null 并记溢出', () => {
    const rows = convertToTemplateData(parsedOf(dupOutline()), PARAMS).cases
    const cursor = newMatchCursor()
    matchRow(rows, rec({ caseName: '甲' }), cursor)
    matchRow(rows, rec({ caseName: '乙' }), cursor)
    const m3 = matchRow(rows, rec({ caseName: '丙' }), cursor)
    expect(m3).toBeNull()
    expect(cursor.overflow.length).toBe(1)
  })

  test('名称能消歧时仍按名称（行为不变）', () => {
    const rows = convertToTemplateData(parsedOf(dupOutline()), PARAMS).cases
    const cursor = newMatchCursor()
    const m = matchRow(rows, rec({ caseName: '用例乙' }), cursor)
    expect(m).not.toBeNull()
    expect(m!.byName).toBe(true)
  })

  test('无重复时行为不变（不传游标也不受影响）', () => {
    const rows = convertToTemplateData(parsedOf(dupOutline()), PARAMS).cases
    const only = rows.filter(r => r.chapter === rows[0].chapter)
    const m = matchRow(only, rec({ caseId: only[0].caseId, caseName: '随便' }))
    expect(m).not.toBeNull()
    expect(m!.row).toBe(only[0])
  })
})

/* ---------------- 工具三：草稿与勾选 ---------------- */

describe('工具三：撞号草稿与按行勾选', () => {
  test('两条记录命中两个不同大纲行，不再误判「重复匹配」', () => {
    const parsed = parsedOf(dupOutline())
    const draft = selectRegressCases(parsed, [rec({ caseName: '记录甲' }), rec({ caseName: '记录乙' })], PARAMS)
    expect(draft.stats.matched).toBe(2)
    expect(draft.unmatched.length).toBe(0)
    expect(draft.issues.some(i => i.code === 'REGRESS_DUP_MATCH')).toBe(false)
    expect(draft.issues.some(i => i.code === 'REGRESS_ALIGN_DUP')).toBe(true)
  })

  test('记录行多于候选 → 多出的进未匹配 + 溢出告警', () => {
    const parsed = parsedOf(dupOutline())
    const draft = selectRegressCases(parsed, [rec({ caseName: '甲' }), rec({ caseName: '乙' }), rec({ caseName: '丙' })], PARAMS)
    expect(draft.stats.matched).toBe(2)
    expect(draft.unmatched.length).toBe(1)
    expect(draft.issues.some(i => i.code === 'REGRESS_ALIGN_DUP_OVERFLOW')).toBe(true)
  })

  test('草稿行带 rowKey，勾选按行不按标识', () => {
    const parsed = parsedOf(dupOutline())
    const draft = selectRegressCases(parsed, [rec({ caseName: '甲' }), rec({ caseName: '乙' })], PARAMS)
    const keys = draft.types.flatMap(t => t.cases.map(c => c.rowKey))
    expect(keys.length).toBe(2)
    expect(new Set(keys).size).toBe(2)
    // 只勾第二个 → 产物只含那一行
    const data = buildRegressData(parsed, [], [keys[1]], PARAMS)
    expect(data.regCases.length).toBe(1)
    expect(data.regCases[0].caseId).toBe('YL_A_B_001')
  })

  test('旧前端传纯标识仍可用（勾全部同号行 + 提示）', () => {
    const parsed = parsedOf(dupOutline())
    const data = buildRegressData(parsed, [], ['YL_A_B_001'], PARAMS)
    expect(data.regCases.length).toBe(2)
    expect(data.issues.some(i => i.code === 'REGRESS_LEGACY_SELECT')).toBe(true)
  })
})

/* ---------------- 工具四 ---------------- */

describe('工具四：撞号按顺序配对', () => {
  test('两条记录分别落到两个测试项，并出重复提示', () => {
    const parsed = parsedOf(dupOutline())
    const data = buildConfData(parsed, [rec({ caseName: '甲' }), rec({ caseName: '乙' })], [], PARAMS)
    expect(data.issues.some(i => i.code === 'REPORT_ALIGN_DUP')).toBe(true)
    // 逐行仍点名配到了哪个项（措辞已改为「按出现顺序」）
    expect(data.issues.some(i => i.code === 'REPORT_DUP_CASEID' && i.message.includes('出现顺序'))).toBe(true)
  })

  test('候选用完 → 溢出告警', () => {
    const parsed = parsedOf(dupOutline())
    const data = buildConfData(parsed, [rec({ caseName: '甲' }), rec({ caseName: '乙' }), rec({ caseName: '丙' })], [], PARAMS)
    expect(data.issues.some(i => i.code === 'REPORT_ALIGN_DUP_OVERFLOW')).toBe(true)
  })
})

/* ---------------- 追踪：回归说明 SRS 按顺序 ---------------- */

describe('追踪：回归说明 SRS 按出现顺序取', () => {
  test('两个同标识测试项各自拿到自己的 SRS', () => {
    const parsed = parsedOf(dupOutline())
    const rows = convertToTemplateData(parsed, PARAMS).cases
    const rs: ReturnSpecData = {
      items: [
        { name: '项一', itemId: 'XQ_A_B', srsChapter: '3.1', srsDesc: '项一需求' },
        { name: '项二', itemId: 'XQ_A_B', srsChapter: '3.2', srsDesc: '项二需求' }
      ],
      cases: [
        { caseName: '回归甲', caseId: 'YL_A_B_001', caseChapter: '6.1.1', traceChapter: '', traceItemName: '', traceItemId: '', typeName: '功能测试' },
        { caseName: '回归乙', caseId: 'YL_A_B_001', caseChapter: '6.1.2', traceChapter: '', traceItemName: '', traceItemId: '', typeName: '性能测试' }
      ]
    }
    const t = buildTraceTable({ type: 'returnSpec', outlineCases: rows, returnSpec: rs }, new IssueCollector())
    expect(t.rows[0].cells[3]).toBe('3.1')
    expect(t.rows[0].cells[4]).toBe('项一需求')
    expect(t.rows[1].cells[3]).toBe('3.2')
    expect(t.rows[1].cells[4]).toBe('项二需求')
  })
})

/* ---------------- 测试项级兜底路径的撞号 ---------------- */

describe('测试项级兜底（标识对不上时）撞号也按顺序', () => {
  test('追踪：两条记录按出现顺序落到两个同标识测试项', () => {
    const rows = convertToTemplateData(parsedOf(dupOutline()), PARAMS).cases
    expect(rows.length).toBe(2)
    expect(rows[0].chapter).not.toBe(rows[1].chapter)
    const issues = new IssueCollector()
    const t = buildTraceTable({
      type: 'report',
      outlineCases: rows,
      records: [
        // 记录标识与大纲完全对不上（类型码不同），只能走测试项级兜底
        rec({ caseId: 'YL_ZZ_001', caseName: '记录甲', traceItemId: 'XQ_A_B' }),
        rec({ caseId: 'YL_ZZ_001', caseName: '记录乙', traceItemId: 'XQ_A_B' })
      ]
    }, issues)
    expect(t.rows[0].cells[5]).toBe(rows[0].chapter)
    expect(t.rows[1].cells[5]).toBe(rows[1].chapter)
    expect(issues.issues.some(i => i.code === 'TRACE_ALIGN_DUP')).toBe(true)
    expect(issues.issues.some(i => i.code === 'TRACE_ALIGN_MISS')).toBe(false)
  })

  test('追踪：候选用完 → 留空 + 溢出告警', () => {
    const rows = convertToTemplateData(parsedOf(dupOutline()), PARAMS).cases
    const issues = new IssueCollector()
    const t = buildTraceTable({
      type: 'report',
      outlineCases: rows,
      records: [
        rec({ caseId: 'YL_ZZ_001', caseName: '甲', traceItemId: 'XQ_A_B' }),
        rec({ caseId: 'YL_ZZ_001', caseName: '乙', traceItemId: 'XQ_A_B' }),
        rec({ caseId: 'YL_ZZ_001', caseName: '丙', traceItemId: 'XQ_A_B' })
      ]
    }, issues)
    expect(t.rows[0].cells[5]).toBe(rows[0].chapter)
    expect(t.rows[1].cells[5]).toBe(rows[1].chapter)
    expect(t.rows[2].cells[5]).toBe('')
    expect(issues.issues.some(i => i.code === 'TRACE_ALIGN_DUP_OVERFLOW')).toBe(true)
  })

  test('追踪：项内多用例（无撞号）仍按子项号序数落位，行为不变', () => {
    const rows = convertToTemplateData(parsedOf(dupOutline()), PARAMS).cases
    const only = rows.filter(r => r.itemItemId === 'XQ_A_B' && r.chapter === rows[0].chapter)
    expect(only.length).toBeGreaterThan(0)
    const issues = new IssueCollector()
    const t = buildTraceTable({
      type: 'report',
      outlineCases: only,
      records: [rec({ caseId: 'YL_ZZ_001', caseName: '对不上', traceItemId: 'XQ_A_B' })]
    }, issues)
    // 单项内只有一个用例 → 单例兜底命中
    expect(t.rows[0].cells[5]).toBe(only[0].chapter)
  })

  test('工具三：记录追踪行的测试项标识撞号 → 按出现顺序配对', () => {
    const parsed = parsedOf(dupOutline())
    const rows = convertToTemplateData(parsed, PARAMS).cases
    const draft = selectRegressCases(parsed, [
      rec({ caseId: 'YL_ZZ_001', caseName: '记录甲', traceItemId: 'XQ_A_B' }),
      rec({ caseId: 'YL_ZZ_001', caseName: '记录乙', traceItemId: 'XQ_A_B' })
    ], PARAMS)
    const chapters = draft.types.flatMap(t => t.cases.map(c => c.chapter))
    expect(chapters).toEqual([rows[0].chapter, rows[1].chapter])
    expect(draft.unmatched.length).toBe(0)
  })
})

/* ---------------- 撞键与重复标签告警 ---------------- */

describe('撞键与重复标签只加告警', () => {
  test('itemId+章节撞键 → 回归与报告各出一条告警', () => {
    const parsed = parsedOf(collideOutline())
    const rows = convertToTemplateData(parsed, PARAMS).cases
    const data = buildRegressData(parsed, [], rows.map(r => rowKeyOf(r)), PARAMS)
    expect(data.issues.some(i => i.code === 'REGRESS_ITEM_KEY_DUP')).toBe(true)
    const conf = buildConfData(parsed, [rec({})], [], PARAMS)
    expect(conf.issues.some(i => i.code === 'REPORT_ITEM_KEY_DUP')).toBe(true)
  })

  test('大纲追踪表按 章节+项标识 去重丢行 → 告警', () => {
    const rows = convertToTemplateData(parsedOf(collideOutline()), PARAMS).cases
    const issues = new IssueCollector()
    buildTraceTable({ type: 'outline', outlineCases: rows }, issues)
    expect(issues.issues.some(i => i.code === 'TRACE_OUTLINE_ITEM_DUP')).toBe(true)
  })

  test('记录表两行「追踪关系」→ 告警（仍取第一条）', () => {
    const buf = buildDocxBuffer({
      content: [{
        kind: 'tbl',
        rows: [
          [{ text: '测试用例名称' }, { text: '用例甲' }, { text: '标识' }, { text: 'YL_A_001' }],
          [{ text: '追踪关系' }, { text: '软件测试依据：软件测评大纲\n测试需求分析：6.2.1.1 项甲\n测试需求标识：XQ_A' }],
          [{ text: '追踪关系' }, { text: '软件测试依据：软件测评大纲\n测试需求分析：6.2.9.9 项乙\n测试需求标识：XQ_B' }],
          [{ text: '序号' }, { text: '输入及操作' }, { text: '期望结果与评估标准' }, { text: '实测结果' }, { text: '通过与否' }],
          [{ text: '1' }, { text: '执行操作' }, { text: '结果正确' }, { text: '正常' }, { text: '通过' }]
        ]
      }]
    })
    const issues = new IssueCollector()
    const cases = extractRecordCases(readDocx(new Uint8Array(buf)), issues)
    expect(cases.length).toBe(1)
    expect(cases[0].traceChapter).toBe('6.2.1.1')
    expect(issues.issues.some(i => i.code === 'RECORD_DUP_LABEL')).toBe(true)
  })

  test('测试项表两行「追踪关系」→ 告警（仍取最后一条）', () => {
    const spec: DocSpec = {
      content: [
        { kind: 'p', para: { text: '测试项及方法', heading: 2, numId: 1, ilvl: 1 } },
        { kind: 'p', para: { text: '功能测试', heading: 4, numId: 1, ilvl: 3 } },
        {
          kind: 'tbl',
          rows: [
            [{ text: '测试项名称' }, { text: '项一' }, { text: '测试项标识' }, { text: 'XQ_A' }, { text: '优先级' }, { text: '高' }],
            [{ text: '追踪关系' }, { text: '《某需求规格说明》4.1 第一条' }],
            [{ text: '追踪关系' }, { text: '《某需求规格说明》4.2 第二条' }],
            [DESC, '1.用例甲（XQ_A001）\n综述。'],
            [METHOD, '1.用例甲（XQ_A001）\n1）执行操作，查看结果是否正确；']
          ]
        }
      ]
    }
    const issues = new IssueCollector()
    extractOutline(readDocx(new Uint8Array(buildDocxBuffer(spec))), issues)
    expect(issues.issues.some(i => i.code === 'ITEM_DUP_LABEL')).toBe(true)
  })
})

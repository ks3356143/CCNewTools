import { describe, test, expect } from 'bun:test'
import { buildDocx, itemTable, recordTable, DESC, METHOD, type Cell, type DocSpec } from './helpers/ooxml.ts'
import { extractOutline } from '../src/core/parse/outline.ts'
import { extractRecordCases } from '../src/core/parse/record.ts'
import { convertToTemplateData } from '../src/core/convert/index.ts'
import { matchRow, newMatchCursor, idNear } from '../src/core/regress/build.ts'
import { buildConfData } from '../src/core/report/build.ts'
import { buildTraceTable } from '../src/core/trace/build.ts'
import { IssueCollector, DEFAULT_PARAMS } from '../src/core/domain.ts'

/** M32 记录子项号段少写末尾字母（GUI01 → GU01，2026-12-29 用户内网实测）：近似匹配、歧义不猜、点名核对 */

const NL = String.fromCharCode(10)

function rowsOf(spec: DocSpec): ReturnType<typeof convertToTemplateData>['cases'] {
  return convertToTemplateData(extractOutline(buildDocx(spec), new IssueCollector()), DEFAULT_PARAMS).cases
}
function recOf(tables: Array<{ kind: 'tbl'; rows: Cell[][] }>): ReturnType<typeof extractRecordCases> {
  return extractRecordCases(buildDocx({ content: [{ kind: 'p', para: { text: '测试记录', heading: 1 } }, ...tables] }), new IssueCollector())
}

/** 一个测试项两个子项（GUI01 / GUI02），用例标识 YL_GUI_RJJH_001 / _002 */
const guiSpec = (): DocSpec => ({
  content: [
    { kind: 'p', para: { text: '测试项及方法', heading: 2, numId: 1, ilvl: 1 } },
    { kind: 'p', para: { text: '人机交互界面测试', heading: 4, numId: 1, ilvl: 3 } },
    {
      kind: 'tbl',
      rows: itemTable('人机交互界面', 'XQ_GUI_RJJH', [
        [{ text: '追踪关系' }, { text: '《某需求规格说明》3.1 人机交互界面' }],
        [{ text: '需求描述' }, { text: '界面需求描述。' }],
        [DESC, '1.界面布局检查（XQ_GUI_RJJH_GUI01）' + NL + '布局综述。' + NL + '2.界面操作检查（XQ_GUI_RJJH_GUI02）' + NL + '操作综述。'],
        [METHOD, '1.界面布局检查（XQ_GUI_RJJH_GUI01）' + NL + '1）检查布局，查看显示是否正确；' + NL + '2.界面操作检查（XQ_GUI_RJJH_GUI02）' + NL + '1）执行操作，查看结果是否正确；']
      ])
    }
  ]
})

/** 同事把子项号 GUI01 写成 GU01 的记录表（用例名也对不上） */
const typoRec = () => recOf([recordTable({ caseId: 'YL_GUI_RJJH_GU01-001~005', caseName: '同事随手写的名字', traceItemId: 'XQ_GUI_RJJH', traceName: '人机交互界面', results: ['通过'] })])

describe('记录子项号段少写字母', () => {
  test('idNear：字母前缀且 ≥2 位、数字相同才算近似', () => {
    expect(idNear('YL_GUI_RJJH_GU01_001', 'YL_GUI_RJJH_GUI01_001')).toBe(true)
    expect(idNear('YL_GUI_RJJH_GU02_001', 'YL_GUI_RJJH_GUI01_001')).toBe(false)
    expect(idNear('YL_GUI_RJJH_G01_001', 'YL_GUI_RJJH_GUI01_001')).toBe(false)
    expect(idNear('YL_GUI_RJJH_GU01', 'YL_GUI_RJJH')).toBe(false)
    expect(idNear('YL_GUI_RJJH_GUI01_001', 'YL_GUI_RJJH_GUI01_001')).toBe(true)
  })

  test('按子项标识近似落到正确用例（大纲用例标识不带子项段）', () => {
    const m = matchRow(rowsOf(guiSpec()), typoRec()[0], newMatchCursor())
    expect(m?.row.caseId).toBe('YL_GUI_RJJH_001')
    expect(m?.kind).toBe('segdrop')
    expect(m?.near).toBe(true)
  })

  test('大纲用例标识带子项段时按整条标识近似', () => {
    const rows = rowsOf({
      content: [
        { kind: 'p', para: { text: '测试项及方法', heading: 2, numId: 1, ilvl: 1 } },
        { kind: 'p', para: { text: '人机交互界面测试', heading: 4, numId: 1, ilvl: 3 } },
        {
          kind: 'tbl',
          rows: itemTable('人机交互界面', 'XQ_GUI_RJJH_GUI01', [
            [{ text: '追踪关系' }, { text: '《某需求规格说明》3.1 人机交互界面' }],
            [{ text: '需求描述' }, { text: '界面需求描述。' }],
            [DESC, '1.界面布局检查（XQ_GUI_RJJH_GUI01）' + NL + '布局综述。'],
            [METHOD, '1.界面布局检查（XQ_GUI_RJJH_GUI01）' + NL + '1）检查布局，查看显示是否正确；']
          ])
        }
      ]
    })
    const m = matchRow(rows, typoRec()[0], newMatchCursor())
    expect(m?.row.caseId).toBe('YL_GUI_RJJH_GUI01_001')
    expect(m?.kind).toBe('exact')
    expect(m?.near).toBe(true)
  })

  test('两个候选都近似且用例名对不上：不猜', () => {
    const rows = rowsOf({
      content: [
        { kind: 'p', para: { text: '测试项及方法', heading: 2, numId: 1, ilvl: 1 } },
        { kind: 'p', para: { text: '功能测试', heading: 4, numId: 1, ilvl: 3 } },
        { kind: 'tbl', rows: itemTable('项甲', 'XQ_A_BC01', [[DESC, '1.用例甲（XQ_A_BC01）' + NL + '甲综述。'], [METHOD, '1.用例甲（XQ_A_BC01）' + NL + '1）执行甲；']]) },
        { kind: 'tbl', rows: itemTable('项乙', 'XQ_A_BD01', [[DESC, '1.用例乙（XQ_A_BD01）' + NL + '乙综述。'], [METHOD, '1.用例乙（XQ_A_BD01）' + NL + '1）执行乙；']]) }
      ]
    })
    const rec = recOf([recordTable({ caseId: 'YL_A_B01_001', caseName: '甲', traceItemId: '', results: ['通过'] })])[0]
    expect(matchRow(rows, rec, newMatchCursor())).toBeNull()
  })

  test('报告：计入通过并点名近似；追踪：子项标识近似也认', () => {
    const rows = rowsOf(guiSpec())
    const first = typoRec()
    const data = buildConfData(extractOutline(buildDocx(guiSpec()), new IssueCollector()), first, [], DEFAULT_PARAMS)
    expect(data.stats.firstPass).toBe(1)
    expect(data.issues.some(i => i.code === 'REPORT_ID_NEAR' && i.message.includes('YL_GUI_RJJH_GUI01'))).toBe(true)
    expect(data.issues.some(i => i.code === 'REPORT_SEG_MATCH')).toBe(false)
    const t = buildTraceTable({ type: 'report', outlineCases: rows, records: first }, new IssueCollector())
    expect(t.rows[0].cells[6]).toBe('人机交互界面测试')
  })
})

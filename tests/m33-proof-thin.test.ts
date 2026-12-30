import { describe, test, expect } from 'bun:test'
import { buildDocx, recordTable, DESC, METHOD, type Cell, type DocSpec } from './helpers/ooxml.ts'
import { extractOutline } from '../src/core/parse/outline.ts'
import { extractRecordCases } from '../src/core/parse/record.ts'
import { buildConfData } from '../src/core/report/build.ts'
import { proofText } from '../src/core/report/proof.ts'
import { DEFAULT_PARAMS, IssueCollector } from '../src/core/domain.ts'
import type { TestItem } from '../src/core/domain.ts'
import type { CaseRow } from '../src/core/convert/rows.ts'

/** M33 表38 列4 偏薄行补实测数据（2026-12-29 用户反馈：只有指标、没有实测值的结论太空） */

const REQ = '车载站用户的传输速率（明文）要求支持30M代码上下行并发最大传输速率不小于50Mbps'
const MEASURED = '测试66s，上行速率最小值为142Mbps，测试165s下行速率最小值为149Mbps，即上下行并发最大传输速率为291Mbps'
const SEP = String.fromCharCode(1)

/** 直接调 proofText：一条子项、记录期望与实测结果由参数给 */
function proofOf(stepExpect: string, expects: string[], actuals: string[], mode: 'lines' | 'merged'): string {
  const it = {
    name: '传输速率', itemId: 'XQ_E', chapter: '6.1', typeName: '性能测试',
    description: { shared: null, entries: [{ itemId: 'XQ_E', summary: REQ }] }
  } as unknown as TestItem
  const row = {
    caseId: 'YL_E_001', itemId: 'XQ_E', mingcheng: '用例戊', summary: '',
    steps: [{ no: 1, action: '执行传输', expect: stepExpect, actual: '', result: '通过' }]
  } as unknown as CaseRow
  const f = {
    passedCases: new Map([['k', new Set(['YL_E_001'])]]),
    failedCases: new Map(),
    caseRecs: new Map([['k' + SEP + 'YL_E_001', { exec: 1, fail: 0, expects, actuals }]])
  }
  return proofText(it, [row], 'k', f, mode)
}

describe('M33 列4 偏薄行补实测数据', () => {
  test('实测结果列里的实测数据补进偏薄行（逐子项一行 / 合并成段）', () => {
    expect(proofOf('传输速率不小于50Mbps', ['传输速率不小于50Mbps'], [MEASURED], 'lines'))
      .toBe('用例戊：传输速率不小于50Mbps，' + MEASURED)
    expect(proofOf('传输速率不小于50Mbps', ['传输速率不小于50Mbps'], [MEASURED], 'merged'))
      .toBe('传输速率不小于50Mbps，' + MEASURED)
  })

  test('记录期望列就是实测数据时原样写出；合并成段不把实测数字拼坏', () => {
    expect(proofOf('', [MEASURED], [], 'lines')).toBe('用例戊：' + MEASURED)
    expect(proofOf('', [MEASURED], [], 'merged')).toBe(MEASURED)
  })

  test('实测结果里的套话与截图说明不补', () => {
    expect(proofOf('传输速率不小于50Mbps', [], ['与期望结果一致', '见图3'], 'lines')).toBe('用例戊：传输速率不小于50Mbps')
    expect(proofOf('传输速率不小于50Mbps', [], ['与期望结果一致', '见图3'], 'merged')).toBe('传输速率不小于50Mbps')
  })

  test('端到端：记录表实测结果列 → 表38 列4', () => {
    const spec: DocSpec = {
      content: [
        { kind: 'p', para: { text: '测试项及方法', heading: 2, numId: 1, ilvl: 1 } },
        { kind: 'p', para: { text: '性能测试', heading: 4, numId: 1, ilvl: 3 } },
        {
          kind: 'tbl',
          rows: [
            [{ text: '测试项名称' }, { text: '传输速率' }, { text: '测试项标识' }, { text: 'XQ_E' }, { text: '优先级' }, { text: '高' }],
            [{ text: '追踪关系' }, { text: '《某需求规格说明》3.5 传输速率' }],
            [{ text: '需求描述' }, { text: REQ }],
            [DESC, '1.用例戊（XQ_E001）\n用例戊综述。'],
            [METHOD, '1.用例戊（XQ_E001）\n1）执行传输，查看传输速率是否不小于50Mbps；']
          ] as Cell[][]
        }
      ]
    }
    const outline = extractOutline(buildDocx(spec), new IssueCollector())
    const first = extractRecordCases(buildDocx({
      content: [
        { kind: 'p', para: { text: '测试记录', heading: 1 } },
        recordTable({ caseId: 'YL_E_001', caseName: '用例戊', traceItemId: 'XQ_E', results: ['通过'], expects: '传输速率不小于50Mbps', actual: MEASURED, traceName: '传输速率' })
      ]
    }), new IssueCollector())
    const data = buildConfData(outline, first, [], DEFAULT_PARAMS)
    expect(data.rows[0].result).toBe('用例戊：传输速率不小于50Mbps，' + MEASURED + '\n经过测试，符合需求')
  })

  test('端到端：未执行的记录不误报「改名嫌疑」（追踪标识就是本项标识）', () => {
    const spec: DocSpec = {
      content: [
        { kind: 'p', para: { text: '测试项及方法', heading: 2, numId: 1, ilvl: 1 } },
        { kind: 'p', para: { text: '功能测试', heading: 4, numId: 1, ilvl: 3 } },
        {
          kind: 'tbl',
          rows: [
            [{ text: '测试项名称' }, { text: '参数管理' }, { text: '测试项标识' }, { text: 'XQ_A' }, { text: '优先级' }, { text: '高' }],
            [{ text: '追踪关系' }, { text: '《某需求规格说明》3.1 参数管理' }],
            [{ text: '需求描述' }, { text: '系统应支持参数新增。' }],
            [DESC, '1.参数新增正常功能（XQ_A001）\n通过人工新增参数，查看参数是否正确新增。'],
            [METHOD, '1.参数新增正常功能（XQ_A001）\n1）点击新增，查看参数是否正确新增；']
          ] as Cell[][]
        }
      ]
    }
    const outline = extractOutline(buildDocx(spec), new IssueCollector())
    const first = extractRecordCases(buildDocx({
      content: [
        { kind: 'p', para: { text: '测试记录', heading: 1 } },
        recordTable({ caseId: 'YL_A_001', caseName: '参数新增正常功能', traceItemId: 'XQ_A', traceName: '参数管理', results: ['通过'], expects: '参数正确新增', executed: '未执行' })
      ]
    }), new IssueCollector())
    const data = buildConfData(outline, first, [], DEFAULT_PARAMS)
    expect(data.issues.some(i => i.code === 'REPORT_REC_NO_RESULT')).toBe(true)
    expect(data.issues.some(i => i.code === 'REPORT_RENAME_SUSPECT')).toBe(false)
  })
})

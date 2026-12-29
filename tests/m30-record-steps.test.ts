import { describe, test, expect } from 'bun:test'
import { buildDocx, recordTable, DESC, METHOD, type Cell } from './helpers/ooxml.ts'
import { extractOutline } from '../src/core/parse/outline.ts'
import { extractRecordCases, type RecordCase } from '../src/core/parse/record.ts'
import { buildConfData } from '../src/core/report/build.ts'
import { DEFAULT_PARAMS, IssueCollector } from '../src/core/domain.ts'

/** M30 记录表步骤判定识别（2026-12-28 内网实测「每行都写了通过/未通过却报未识别」）：表头回车、序号写法、原因点名 */

function baseRows(results: string[]): Cell[][] {
  return recordTable({ caseId: 'YL_A_001', caseName: '用例甲', traceItemId: 'XQ_A', results }).rows
}

function recOf(rows: Cell[][]): RecordCase {
  return extractRecordCases(buildDocx({ content: [{ kind: 'p', para: { text: '测试记录', heading: 1 } }, { kind: 'tbl', rows }] }), new IssueCollector())[0]
}

describe('记录表步骤判定识别', () => {
  test('表头「通过与否」中间有回车 / 全角空格 / 零宽字符：判定照常读到', () => {
    const ZW = String.fromCharCode(0x200b)
    const variants: Cell[] = [
      { textParts: ['通过', '与否'] },
      [{ text: '通过' }, { text: '与否' }],
      { text: '通过　与否' },
      { text: '通过' + ZW + '与否' }
    ]
    for (const cell of variants) {
      const rows = baseRows(['通过', '未通过'])
      rows[4][4] = cell
      expect(recOf(rows).stepResults).toEqual(['通过', '未通过'])
    }
  })

  test('序号格为空（Word 自动编号）：按步骤行读到判定', () => {
    const rows = baseRows(['通过', '未通过'])
    rows[5][0] = { text: '' }
    rows[6][0] = { text: '' }
    const rec = recOf(rows)
    expect(rec.stepResults).toEqual(['通过', '未通过'])
    expect(rec.resultNote).toBe('')
  })

  test('序号带顿号 / 全角数字：读到判定', () => {
    const rows = baseRows(['通过', '未通过'])
    rows[5][0] = { text: '1、' }
    rows[6][0] = { text: '２' }
    expect(recOf(rows).stepResults).toEqual(['通过', '未通过'])
  })

  test('表头写「操作步骤」：读到判定', () => {
    const rows = baseRows(['通过'])
    rows[4][1] = { text: '操作步骤' }
    expect(recOf(rows).stepResults).toEqual(['通过'])
  })

  test('自动编号行后面首格为空但含「执行状态」标签：不当步骤', () => {
    const rows = baseRows(['通过'])
    rows[5][0] = { text: '' }
    rows.splice(6, 0, [{ text: '' }, { text: '执行状态' }, { text: '已执行' }, { text: '测试时间' }, { text: '2026-08-18' }])
    expect(recOf(rows).stepResults).toEqual(['通过'])
  })

  test('结果列表头写成「测试结果」：读不到，点名实际列名', () => {
    const rows = baseRows(['通过'])
    rows[4][4] = { text: '测试结果' }
    const rec = recOf(rows)
    expect(rec.stepResults.every(s => s === '')).toBe(true)
    expect(rec.resultNote).toContain('没有「通过与否」列')
    expect(rec.resultNote).toContain('测试结果')
    expect(rec.resultNote).toContain('输入及操作')
  })

  test('报告：自动编号的记录计入通过；认不出时告警带上原因', () => {
    const outline = extractOutline(buildDocx({
      content: [
        { kind: 'p', para: { text: '测试项及方法', heading: 2, numId: 1, ilvl: 1 } },
        { kind: 'p', para: { text: '功能测试', heading: 4, numId: 1, ilvl: 3 } },
        {
          kind: 'tbl',
          rows: [
            [{ text: '测试项名称' }, { text: '项乙' }, { text: '测试项标识' }, { text: 'XQ_B' }, { text: '优先级' }, { text: '高' }],
            [{ text: '追踪关系' }, { text: '《某需求规格说明》3.2 功能乙' }],
            [{ text: '需求描述' }, { text: '功能乙需求描述原文。' }],
            [DESC, '1.用例乙（XQ_B001）\n用例乙综述。'],
            [METHOD, '1.用例乙（XQ_B001）\n1）执行操作乙，查看结果是否正确；']
          ]
        }
      ]
    }), new IssueCollector())
    const mk = (head: string): RecordCase[] => {
      const rows = recordTable({ caseId: 'YL_B_001', caseName: '用例乙', traceItemId: 'XQ_B', results: ['通过'], traceName: '项乙' }).rows
      rows[4][4] = { text: head }
      rows[5][0] = { text: '' }
      return extractRecordCases(buildDocx({ content: [{ kind: 'p', para: { text: '测试记录', heading: 1 } }, { kind: 'tbl', rows }] }), new IssueCollector())
    }
    const ok = buildConfData(outline, mk('通过与否'), [], DEFAULT_PARAMS)
    expect([ok.stats.firstPass, ok.stats.untested]).toEqual([1, 0])
    expect(ok.issues.some(i => i.code === 'REPORT_REC_NO_RESULT')).toBe(false)

    const bad = buildConfData(outline, mk('测试结果'), [], DEFAULT_PARAMS)
    expect(bad.stats.untested).toBe(1)
    const warn = bad.issues.find(i => i.code === 'REPORT_REC_NO_RESULT')
    expect(warn?.message).toContain('步骤表表头行没有「通过与否」列')
    expect(warn?.message).toContain('测试结果')
  })
})

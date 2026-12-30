import { describe, test, expect } from 'bun:test'
import { buildDocx, recordTable, DESC, METHOD } from './helpers/ooxml.ts'
import { extractOutline } from '../src/core/parse/outline.ts'
import { extractRecordCases } from '../src/core/parse/record.ts'
import { buildConfData } from '../src/core/report/build.ts'
import { stripClaimMarks } from '../src/core/report/proof.ts'
import { DEFAULT_PARAMS, IssueCollector } from '../src/core/domain.ts'

/** M31 表38 列4 结论不留条目/步骤编号（2026-12-28 用户口径：结论里出现「a）」「步骤一：」看着不舒服） */

const NL = String.fromCharCode(10)
const END = NL + '经过测试，符合需求'

function outline() {
  return extractOutline(buildDocx({
    content: [
      { kind: 'p', para: { text: '测试项及方法', heading: 2, numId: 1, ilvl: 1 } },
      { kind: 'p', para: { text: '功能测试', heading: 4, numId: 1, ilvl: 3 } },
      {
        kind: 'tbl',
        rows: [
          [{ text: '测试项名称' }, { text: '项乙' }, { text: '测试项标识' }, { text: 'XQ_B' }, { text: '优先级' }, { text: '高' }],
          [{ text: '追踪关系' }, { text: '《某需求规格说明》3.2 功能乙' }],
          [{ text: '需求描述' }, { text: '功能乙需求描述原文。' }],
          [DESC, '1.用例乙（XQ_B001）' + NL + '用例乙综述。'],
          [METHOD, '1.用例乙（XQ_B001）' + NL + '1）执行操作乙，查看结果是否正确；']
        ]
      }
    ]
  }), new IssueCollector())
}

/** 记录期望写成 expects 时的表38 列4 结论 */
function conclusionOf(expects: string[]): string {
  const first = extractRecordCases(buildDocx({
    content: [
      { kind: 'p', para: { text: '测试记录', heading: 1 } },
      recordTable({ caseId: 'YL_B_001', caseName: '用例乙', traceItemId: 'XQ_B', results: expects.map(() => '通过'), expects, traceName: '项乙' })
    ]
  }), new IssueCollector())
  return buildConfData(outline(), first, [], DEFAULT_PARAMS).rows[0].result
}

describe('表38 列4 结论不留编号', () => {
  test('a）b）条目编号：结论里只剩内容', () => {
    expect(conclusionOf(['a）软件界面正确显示新增结果；b）数据成功保存并记录日志']))
      .toBe('用例乙：软件界面正确显示新增结果，数据成功保存并记录日志' + END)
  })

  test('步骤一：步骤二：：结论里只剩内容', () => {
    expect(conclusionOf(['步骤一：软件正确显示登录成功' + NL + '步骤二：软件正确加载主界面']))
      .toBe('用例乙：软件正确显示登录成功，软件正确加载主界面' + END)
  })

  test('同一格里并排写的编号：换成顿号并列', () => {
    expect(conclusionOf(['a）新增 b）修改 均成功'])).toBe('用例乙：新增、修改均成功' + END)
  })

  test('同一格里连写的步骤编号全部剥掉；夹在文字中间带冒号的换成逗号断开', () => {
    expect(conclusionOf(['步骤一：点击新增，提示成功步骤二：点击修改，提示成功步骤三：点击删除，提示成功']))
      .toBe('用例乙：点击新增，提示成功，点击修改，提示成功，点击删除，提示成功' + END)
  })

  test('中英文冒号、逗号跟在编号后都剥干净；「步骤一般」「第一步骤」这类正常词不碰', () => {
    expect(stripClaimMarks('步骤三: 软件正确显示')).toBe('软件正确显示')
    expect(stripClaimMarks('步骤二，软件正确显示')).toBe('软件正确显示')
    expect(stripClaimMarks('（步骤三：软件正确显示）')).toBe('（软件正确显示）')
    expect(stripClaimMarks('步骤：软件正确显示')).toBe('软件正确显示')
    expect(stripClaimMarks('步骤一般流程正确')).toBe('步骤一般流程正确')
    expect(stripClaimMarks('第一步骤完成后软件正确显示')).toBe('第一步骤完成后软件正确显示')
  })

  test('括号数字编号连排整段删掉、字母编号保留作并列项；版本号不剥（数字字母旁的空格去掉）', () => {
    expect(stripClaimMarks('（1）、（2）均正确显示')).toBe('均正确显示')
    expect(stripClaimMarks('（A）、（B）两种模式均支持')).toBe('A、B两种模式均支持')
    expect(stripClaimMarks('软件支持 A.1 格式，3.5 秒内响应')).toBe('软件支持A.1格式，3.5秒内响应')
    expect(stripClaimMarks('步骤一完成后软件正确显示')).toBe('步骤一完成后软件正确显示')
  })
})

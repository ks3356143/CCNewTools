import { describe, test, expect } from 'bun:test'
import { buildDocxBuffer, type Cell } from './helpers/ooxml.ts'
import { IssueCollector, DEFAULT_PARAMS } from '../src/core/domain.ts'
import { extractDocCases } from '../src/core/tools/doc2doc.ts'

/** M20 步骤行「序号」格为空（Word 自动编号）时仍要解析出步骤（2026-12-17 真实说明文档实测） */

const PARAMS = { ...DEFAULT_PARAMS, tester: '张三', monitor: '李四' }

function rows(o: { steps: Cell[][]; tail?: Cell[][] }): Cell[][] {
  return [
    [{ text: '测试用例名称' }, { text: '用例甲' }, { text: '标识' }, { text: 'YL_A_001' }],
    [{ text: '追踪关系' }, { text: '软件测试依据：软件测评大纲\n测试需求分析：6.2.1.1 项甲\n测试需求标识：XQ_A' }],
    [{ text: '测试用例综述' }, { text: '综述。' }],
    [{ text: '序号' }, { text: '输入及操作' }, { text: '期望结果与评估标准' }],
    ...o.steps,
    ...(o.tail ?? [
      [{ text: '终止条件' }, { text: '全部步骤执行' }],
      [{ text: '设计人员' }, { text: '张三' }]
    ])
  ]
}

function scanOf(tableRows: Cell[][]) {
  const issues = new IssueCollector()
  const buf = buildDocxBuffer({
    content: [
      { kind: 'p', para: { text: '测试说明', heading: 1 } },
      { kind: 'tbl', rows: tableRows }
    ]
  })
  return { cases: extractDocCases(buf, PARAMS, issues).cases, issues }
}

describe('步骤行序号格为空（自动编号）', () => {
  test('仍解析出步骤，序号按出现顺序 1..N', () => {
    const { cases, issues } = scanOf(rows({
      steps: [
        [{ text: '' }, { text: '执行操作一' }, { text: '结果一' }],
        [{ text: '' }, { text: '执行操作二' }, { text: '结果二' }]
      ]
    }))
    expect(cases.length).toBe(1)
    expect(cases[0].steps.length).toBe(2)
    expect(cases[0].steps[0].no).toBe(1)
    expect(cases[0].steps[0].action).toBe('执行操作一')
    expect(cases[0].steps[0].expect).toBe('结果一')
    expect(cases[0].steps[1].no).toBe(2)
    expect(cases[0].steps[1].action).toBe('执行操作二')
    expect(issues.issues.some(i => i.code === 'TOOLS_NO_STEPS')).toBe(false)
  })

  test('有数字序号的行与空序号行混排 → 各自按规则取号', () => {
    const { cases } = scanOf(rows({
      steps: [
        [{ text: '1' }, { text: '执行操作一' }, { text: '结果一' }],
        [{ text: '' }, { text: '执行操作二' }, { text: '结果二' }],
        [{ text: '3' }, { text: '执行操作三' }, { text: '结果三' }]
      ]
    }))
    expect(cases[0].steps.map(s => s.no)).toEqual([1, 2, 3])
    expect(cases[0].steps.map(s => s.action)).toEqual(['执行操作一', '执行操作二', '执行操作三'])
  })

  test('表头后遇到标签行（首格非空非数字）→ 停止，不把标签行当步骤', () => {
    const { cases } = scanOf(rows({
      steps: [[{ text: '' }, { text: '执行操作一' }, { text: '结果一' }]],
      tail: [
        [{ text: '终止条件' }, { text: '全部步骤执行' }, { text: '备注列' }],
        [{ text: '设计人员' }, { text: '张三' }]
      ]
    }))
    expect(cases[0].steps.length).toBe(1)
    expect(cases[0].steps[0].action).toBe('执行操作一')
  })

  test('空首格但格数与表头不同 → 不当步骤', () => {
    const { cases, issues } = scanOf(rows({
      steps: [[{ text: '' }, { text: '只有两格' }]]
    }))
    expect(cases[0].steps.length).toBe(0)
    expect(issues.issues.some(i => i.code === 'TOOLS_NO_STEPS')).toBe(true)
  })

  test('空首格且操作/期望都为空 → 不当步骤', () => {
    const { cases } = scanOf(rows({
      steps: [[{ text: '' }, { text: '' }, { text: '' }]]
    }))
    expect(cases[0].steps.length).toBe(0)
  })
})

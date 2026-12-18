import { describe, test, expect } from 'bun:test'
import { buildDocxBuffer, DESC, METHOD, type Cell, type DocSpec } from './helpers/ooxml.ts'
import { countDocStats } from '../src/core/tools/stats.ts'
import { IssueCollector } from '../src/core/domain.ts'
import { handle } from '../src/server/app.ts'

/** M22 测试项与用例统计（小工具 tab7）
 *  三档数（全部 / 剔除静态类型 / 各类型）× 两种用例口径（一张用例表算 1 个 / 一步骤行算 1 个） */

const 静态类型 = '文档审查'

/** 大纲的一张测试项表 = 一个测试项；DESC/METHOD 里 1 个用例 + stepCount 个步骤 */
function itemTable(name: string, itemId: string, stepCount: number): Cell[][] {
  const steps = Array.from({ length: stepCount }, (_, i) => (i + 1) + '）执行操作' + (i + 1) + '，查看结果是否正确；').join('\n')
  const caseTitle = name + '用例'
  return [
    [{ text: '测试项名称' }, { text: name }, { text: '测试项标识' }, { text: itemId }, { text: '优先级' }, { text: '高' }],
    [{ text: '追踪关系' }, { text: '《某需求规格说明》4.4 ' + name }],
    [{ text: '需求描述' }, { text: name + '需求描述' }],
    [DESC, '1.' + caseTitle + '（' + itemId + '001）\n' + caseTitle + '综述。'],
    [METHOD, '1.' + caseTitle + '（' + itemId + '001）\n' + steps]
  ]
}

/** 大纲：按类型分章，每章若干测试项 */
function outlineDoc(parts: Array<{ type: string; items: Array<{ name: string; id: string; steps: number }> }>): Buffer {
  const content: DocSpec['content'] = [{ kind: 'p', para: { text: '测试项及方法', heading: 2, numId: 1, ilvl: 1 } }]
  for (const part of parts) {
    content.push({ kind: 'p', para: { text: part.type, heading: 4, numId: 1, ilvl: 3 } })
    for (const it of part.items) content.push({ kind: 'tbl', rows: itemTable(it.name, it.id, it.steps) })
  }
  return buildDocxBuffer({ content })
}

/** 说明/记录的一张用例表（parseCaseRecordTable 可识别的最小形态）+ stepCount 个步骤行 */
function docCaseTable(name: string, id: string, stepCount: number): Cell[][] {
  const rows: Cell[][] = [
    [{ text: '测试用例名称' }, { text: name }, { text: '标识' }, { text: id }],
    [{ text: '追踪关系' }, { text: '软件测试依据：软件测评大纲\n测试需求分析：6.2.1.1 项甲\n测试需求标识：XQ_A' }],
    [{ text: '测试用例综述' }, { text: '综述。' }],
    [{ text: '序号' }, { text: '输入及操作' }, { text: '期望结果与评估标准' }]
  ]
  for (let i = 1; i <= stepCount; i++) rows.push([{ text: String(i) }, { text: '执行操作' + i }, { text: '结果正确' }])
  return rows
}

const 大纲 = outlineDoc([
  { type: '功能测试', items: [{ name: '项甲', id: 'XQ_A', steps: 2 }, { name: '项乙', id: 'XQ_B', steps: 1 }] },
  { type: 静态类型, items: [{ name: '项丙', id: 'XQ_C', steps: 3 }] }
])

/* ---------------- 测试大纲 ---------------- */

describe('统计：测试大纲', () => {
  test('识别为测试大纲', () => {
    expect(countDocStats(大纲, 'first', new IssueCollector()).kind).toBe('outline')
  })

  test('测试项给三档：全部 / 剔除静态 / 各类型', () => {
    const s = countDocStats(大纲, 'first', new IssueCollector())
    expect(s.items).not.toBeNull()
    expect(s.items!.total).toBe(3)
    expect(s.items!.dynamic).toBe(2)
    expect(s.items!.byType).toEqual([
      { typeName: '功能测试', count: 2 },
      { typeName: 静态类型, count: 1 }
    ])
  })

  test('用例表格口径与步骤行口径是两个数', () => {
    const s = countDocStats(大纲, 'first', new IssueCollector())
    // 表格口径：3 张用例表（静态 1 张）
    expect(s.cases.total).toBe(3)
    expect(s.cases.dynamic).toBe(2)
    // 步骤行口径：2 + 1 + 3 = 6 行（静态 3 行）
    expect(s.stepCases.total).toBe(6)
    expect(s.stepCases.dynamic).toBe(3)
  })

  test('步骤行口径的各类型明细按文档出现顺序', () => {
    const s = countDocStats(大纲, 'first', new IssueCollector())
    expect(s.stepCases.byType).toEqual([
      { typeName: '功能测试', count: 3 },
      { typeName: 静态类型, count: 3 }
    ])
  })
})

/* ---------------- 说明 / 记录 ---------------- */

const 带类型 = buildDocxBuffer({
  content: [
    { kind: 'p', para: { text: '功能测试', heading: 2 } },
    { kind: 'tbl', rows: docCaseTable('用例甲', 'YL_A_001', 2) },
    { kind: 'p', para: { text: 静态类型, heading: 2 } },
    { kind: 'tbl', rows: docCaseTable('用例乙', 'YL_B_001', 1) }
  ]
})

describe('统计：说明 / 记录', () => {

  test('识别为说明/记录，且没有测试项这一组', () => {
    const s = countDocStats(带类型, 'first', new IssueCollector())
    expect(s.kind).toBe('doc')
    expect(s.items).toBeNull()
  })

  test('用例三档 + 两种口径', () => {
    const s = countDocStats(带类型, 'first', new IssueCollector())
    expect(s.cases.total).toBe(2)
    expect(s.cases.dynamic).toBe(1)
    expect(s.cases.byType).toEqual([
      { typeName: '功能测试', count: 1 },
      { typeName: 静态类型, count: 1 }
    ])
    expect(s.stepCases.total).toBe(3)
    expect(s.stepCases.dynamic).toBe(2)
  })

  test('类型名取不到 → 归「未识别类型」桶并出告警，不静默丢', () => {
    const 无类型 = buildDocxBuffer({
      content: [{ kind: 'tbl', rows: docCaseTable('用例丙', 'YL_C_001', 1) }]
    })
    const issues = new IssueCollector()
    const s = countDocStats(无类型, 'first', issues)
    expect(s.cases.total).toBe(1)
    expect(s.cases.byType).toEqual([{ typeName: '未识别类型', count: 1 }])
    expect(s.unknownTypeCount).toBe(1)
    expect(issues.issues.some(i => i.code === 'STATS_UNKNOWN_TYPE')).toBe(true)
  })

  test('轮次原样带出（首轮 / 回归）', () => {
    expect(countDocStats(带类型, 'first', new IssueCollector()).round).toBe('first')
    expect(countDocStats(带类型, 'regress', new IssueCollector()).round).toBe('regress')
  })
})

/* ---------------- 异常 ---------------- */

describe('统计：异常', () => {
  test('既没有测试项也没有用例表 → 抛错不产出', () => {
    const 空文档 = buildDocxBuffer({
      content: [
        { kind: 'p', para: { text: '随便一份文档' } },
        { kind: 'tbl', rows: [[{ text: '甲' }, { text: '乙' }]] }
      ]
    })
    expect(() => countDocStats(空文档, 'first', new IssueCollector())).toThrow()
  })
})

/* ---------------- 接口 ---------------- */

describe('/api/tools/stats', () => {
  const server = Bun.serve({ port: 0, fetch: handle })
  const base = server.url.toString().replace(/\/$/, '')

  function fd(buf: Buffer | null, name: string, round?: string): FormData {
    const form = new FormData()
    if (buf !== null) form.append('file', new File([new Uint8Array(buf)], name))
    if (round !== undefined) form.append('round', round)
    return form
  }

  test('上传大纲 → 返回测试项 + 两种用例口径', async () => {
    const r = await (await fetch(base + '/api/tools/stats', {
      method: 'POST',
      body: fd(大纲, '大纲.docx')
    })).json() as { ok: boolean; stats: any }
    expect(r.ok).toBe(true)
    expect(r.stats.kind).toBe('outline')
    expect(r.stats.items.total).toBe(3)
    expect(r.stats.items.dynamic).toBe(2)
    expect(r.stats.cases.total).toBe(3)
    expect(r.stats.stepCases.total).toBe(6)
  })

  test('上传说明/记录 → 只有用例两组，无测试项', async () => {
    const r = await (await fetch(base + '/api/tools/stats', {
      method: 'POST',
      body: fd(带类型, '记录.docx')
    })).json() as { ok: boolean; stats: any }
    expect(r.ok).toBe(true)
    expect(r.stats.kind).toBe('doc')
    expect(r.stats.items).toBeNull()
    expect(r.stats.cases.total).toBe(2)
    expect(r.stats.stepCases.total).toBe(3)
  })

  test('轮次随表单带出，不传默认首轮', async () => {
    const 回归 = await (await fetch(base + '/api/tools/stats', {
      method: 'POST',
      body: fd(带类型, '回归记录.docx', 'regress')
    })).json() as { stats: any }
    expect(回归.stats.round).toBe('regress')
    const 默认 = await (await fetch(base + '/api/tools/stats', {
      method: 'POST',
      body: fd(带类型, '记录.docx')
    })).json() as { stats: any }
    expect(默认.stats.round).toBe('first')
  })

  test('缺 file 字段 → 400', async () => {
    const r = await fetch(base + '/api/tools/stats', { method: 'POST', body: fd(null, '') })
    expect(r.status).toBe(400)
  })

  test('非 docx → 400 且文案点名 docx', async () => {
    const r = await fetch(base + '/api/tools/stats', { method: 'POST', body: fd(Buffer.from('这不是 docx'), 'x.docx') })
    expect(r.status).toBe(400)
    const j = await r.json() as { error: string }
    expect(j.error).toContain('docx')
  })

  test('既无测试项也无用例表 → 400', async () => {
    const 空文档 = buildDocxBuffer({
      content: [{ kind: 'tbl', rows: [[{ text: '甲' }, { text: '乙' }]] }]
    })
    const r = await fetch(base + '/api/tools/stats', { method: 'POST', body: fd(空文档, 'x.docx') })
    expect(r.status).toBe(400)
  })
})

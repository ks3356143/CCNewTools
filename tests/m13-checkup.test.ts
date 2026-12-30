import { describe, test, expect, beforeAll } from 'bun:test'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildDocxBuffer, type Cell } from './helpers/ooxml.ts'
import { handle } from '../src/server/app.ts'
import { IssueCollector } from '../src/core/domain.ts'
import { checkRecord, type CheckupProblem, type CheckupReport } from '../src/core/tools/checkup.ts'

/** M13 记录交付体检（15-小工具集合新增 tab5）：只查测试记录，报告不落盘、不改文档 */

beforeAll(() => {
  process.env.CC_DATA_DIR = mkdtempSync(join(tmpdir(), 'cc-m13-'))
})

/* ---------------- 夹具 ---------------- */

interface StepSpec {
  no: string
  op?: string
  expect?: string
  actual?: string
  result?: string
}

function recRows(o: {
  name?: string
  id?: string
  idLabel?: boolean
  trace?: string
  steps?: StepSpec[]
  tail?: Cell[]
}): Cell[][] {
  const head: Cell[] = [{ text: '测试用例名称' }, { text: o.name ?? '用例甲' }]
  if (o.idLabel !== false) head.push({ text: '标识' }, { text: o.id ?? 'YL_A_001' })
  const steps = o.steps ?? [{ no: '1', op: '执行操作', expect: '结果正确', actual: '实测正常', result: '通过' }]
  return [
    head,
    [{ text: '追踪关系' }, { text: o.trace ?? '软件测试依据：软件测评大纲\n测试需求分析：6.2.1.1 项甲\n测试需求标识：XQ_A_001' }],
    [{ text: '测试用例综述' }, { text: '综述。' }],
    [{ text: '序号' }, { text: '输入及操作' }, { text: '期望结果与评估标准' }, { text: '实测结果' }, { text: '通过与否' }],
    ...steps.map(s => [
      { text: s.no },
      { text: s.op ?? '执行操作' },
      { text: s.expect ?? '结果正确' },
      { text: s.actual ?? '实测正常' },
      { text: s.result ?? '通过' }
    ]),
    o.tail ?? [
      { text: '执行状态' }, { text: '已执行' },
      { text: '测试时间' }, { text: '2026-01-01' },
      { text: '测试人员' }, { text: '张三' },
      { text: '监测人员' }, { text: '李四' },
      { text: '问题单标识' }, { text: '/' }
    ]
  ]
}

/** 一份记录文档：可带多个用例表与标题 */
function recDoc(tables: Cell[][][], heads: Array<{ text: string; level: number }> = []): Buffer {
  const content: Array<{ kind: 'p'; para: { text: string; heading: number } } | { kind: 'tbl'; rows: Cell[][] }> = []
  for (const h of heads) content.push({ kind: 'p', para: { text: h.text, heading: h.level } })
  for (const rows of tables) content.push({ kind: 'tbl', rows })
  return buildDocxBuffer({ content })
}

function run(buf: Buffer): { report: CheckupReport; issues: IssueCollector } {
  const issues = new IssueCollector()
  return { report: checkRecord(buf, issues), issues }
}

function ofKind(problems: CheckupProblem[], kind: CheckupProblem['kind']): CheckupProblem[] {
  return problems.filter(p => p.kind === kind)
}

/* ---------------- 全绿 ---------------- */

describe('体检：全部合格', () => {
  test('填全的记录 → 零问题、判定通过', () => {
    const { report } = run(recDoc([recRows({})]))
    expect(report.cases).toBe(1)
    expect(report.steps).toBe(1)
    expect(report.problems.length).toBe(0)
    expect(report.passed).toBe(true)
    expect(report.counts).toEqual({ exec: 0, people: 0, id: 0, problem: 0 })
  })

  test('「无」不算占位（监测人员确实没有时不误报）', () => {
    const { report } = run(recDoc([recRows({
      tail: [
        { text: '执行状态' }, { text: '已执行' },
        { text: '测试时间' }, { text: '2026-01-01' },
        { text: '测试人员' }, { text: '张三' },
        { text: '监测人员' }, { text: '无' },
        { text: '问题单标识' }, { text: '/' }
      ]
    })]))
    expect(ofKind(report.problems, 'people').length).toBe(0)
  })
})

/* ---------------- 执行列 ---------------- */

describe('体检：执行列未填', () => {
  test('步骤「实测结果」为空 → 报出是哪一步', () => {
    const { report } = run(recDoc([recRows({
      steps: [
        { no: '1', actual: '实测正常', result: '通过' },
        { no: '2', actual: '', result: '通过' }
      ]
    })]))
    const p = ofKind(report.problems, 'exec')
    expect(p.length).toBe(1)
    expect(p[0].level).toBe('error')
    expect(p[0].caseId).toBe('YL_A_001')
    expect(p[0].detail).toContain('第 2 步')
    expect(p[0].detail).toContain('实测结果')
  })

  test('步骤「通过与否」为空 → 报出问题', () => {
    const { report } = run(recDoc([recRows({ steps: [{ no: '1', actual: '实测正常', result: '' }] })]))
    const p = ofKind(report.problems, 'exec')
    expect(p.length).toBe(1)
    expect(p[0].detail).toContain('通过与否')
  })

  test('「执行状态」不是已执行 → 报出问题（含未填）', () => {
    const r1 = run(recDoc([recRows({
      tail: [{ text: '执行状态' }, { text: '未执行' }, { text: '测试时间' }, { text: '2026-01-01' }, { text: '测试人员' }, { text: '张三' }, { text: '监测人员' }, { text: '李四' }]
    })])).report
    expect(ofKind(r1.problems, 'exec').some(p => p.detail.includes('执行状态'))).toBe(true)

    const r2 = run(recDoc([recRows({
      tail: [{ text: '执行状态' }, { text: '' }, { text: '测试时间' }, { text: '2026-01-01' }, { text: '测试人员' }, { text: '张三' }, { text: '监测人员' }, { text: '李四' }]
    })])).report
    expect(ofKind(r2.problems, 'exec').some(p => p.detail.includes('执行状态'))).toBe(true)
  })

  test('「通过与否」填了预期外的值 → 提示级问题', () => {
    const { report } = run(recDoc([recRows({ steps: [{ no: '1', result: '部分通过' }] })]))
    const p = ofKind(report.problems, 'exec')
    expect(p.length).toBe(1)
    expect(p[0].level).toBe('warning')
    expect(p[0].detail).toContain('部分通过')
  })

  test('解析不到步骤行 → 只报一条「未解析到步骤行」，不逐行刷空值', () => {
    const rows = recRows({ steps: [] })
    const { report } = run(recDoc([rows]))
    const p = ofKind(report.problems, 'exec')
    expect(p.length).toBe(1)
    expect(p[0].detail).toContain('未解析到步骤行')
  })
})

/* ---------------- 人员时间 ---------------- */

describe('体检：人员时间未填', () => {
  test('测试时间 / 测试人员 / 监测人员为空或占位 → 各报一条', () => {
    const { report } = run(recDoc([recRows({
      tail: [
        { text: '执行状态' }, { text: '已执行' },
        { text: '测试时间' }, { text: '' },
        { text: '测试人员' }, { text: '/' },
        { text: '监测人员' }, { text: 'XXXX' },
        { text: '问题单标识' }, { text: '/' }
      ]
    })]))
    const p = ofKind(report.problems, 'people')
    expect(p.length).toBe(3)
    expect(p.map(x => x.detail).join('|')).toContain('测试时间')
    expect(p.map(x => x.detail).join('|')).toContain('测试人员')
    expect(p.map(x => x.detail).join('|')).toContain('监测人员')
    expect(p.every(x => x.level === 'error')).toBe(true)
  })

  test('占位词表覆盖 - — 待填 ____', () => {
    for (const word of ['-', '—', '待填', '____']) {
      const { report } = run(recDoc([recRows({
        tail: [
          { text: '执行状态' }, { text: '已执行' },
          { text: '测试时间' }, { text: '2026-01-01' },
          { text: '测试人员' }, { text: word },
          { text: '监测人员' }, { text: '李四' },
          { text: '问题单标识' }, { text: '/' }
        ]
      })]))
      expect(ofKind(report.problems, 'people').length).toBe(1)
    }
  })

  test('记录表根本没有「测试人员」标签 → 也算未填', () => {
    const { report } = run(recDoc([recRows({
      tail: [{ text: '执行状态' }, { text: '已执行' }, { text: '测试时间' }, { text: '2026-01-01' }]
    })]))
    const p = ofKind(report.problems, 'people')
    expect(p.length).toBe(2)
    expect(p.map(x => x.detail).join('|')).toContain('测试人员')
    expect(p.map(x => x.detail).join('|')).toContain('监测人员')
  })
})

/* ---------------- 编号与追踪 ---------------- */

describe('体检：编号与追踪异常', () => {
  test('标识为空 → 报错', () => {
    const { report } = run(recDoc([recRows({ id: '' })]))
    expect(ofKind(report.problems, 'id').some(p => p.level === 'error' && p.detail.includes('标识'))).toBe(true)
  })

  test('标识重复 → 两张表各报一条', () => {
    const { report } = run(recDoc([recRows({ id: 'YL_A_001' }), recRows({ id: 'YL_A_001', name: '用例乙' })]))
    const dup = ofKind(report.problems, 'id').filter(p => p.detail.includes('重复'))
    expect(dup.length).toBe(2)
    expect(report.cases).toBe(2)
  })

  test('标识格式不是 YL_xxx_NNN → 提示级问题', () => {
    const { report } = run(recDoc([recRows({ id: '用例-1' })]))
    const p = ofKind(report.problems, 'id').filter(x => x.detail.includes('格式'))
    expect(p.length).toBe(1)
    expect(p[0].level).toBe('warning')
  })

  test('标识放宽（2026-12-30）：多段前缀 / 尾段非三位 / 「起~止」范围都算合规', () => {
    const { report } = run(recDoc([
      recRows({ id: 'YL_SU_KZPL_SU01_001' }),
      recRows({ id: 'YL_SU_KZPL_SU01_002', name: '用例乙' }),
      recRows({ id: 'YL_AA_1', name: '用例丙' }),
      recRows({ id: 'YL_AA_2', name: '用例丁' }),
      recRows({ id: 'YL_BB_CC_1 ~ YL_BB_CC_16', name: '用例戊' }),
      recRows({ id: 'YL_BB_CC_17～YL_BB_CC_20', name: '用例己' })
    ]))
    expect(ofKind(report.problems, 'id').filter(x => x.detail.includes('格式')).length).toBe(0)
    expect(ofKind(report.problems, 'id').filter(x => x.detail.includes('跳号')).length).toBe(0)
    expect(report.cases).toBe(6)
  })

  test('标识放宽后仍报：没有数字尾段 / 范围两端前缀不同', () => {
    const { report } = run(recDoc([
      recRows({ id: 'YL_OTHER' }),
      recRows({ id: 'YL_AA_1 ~ YL_BB_9', name: '用例乙' })
    ]))
    expect(ofKind(report.problems, 'id').filter(x => x.detail.includes('格式')).length).toBe(2)
  })

  test('尾段不是三位时跳号按实际位数点名', () => {
    const { report } = run(recDoc([
      recRows({ id: 'YL_A_1' }),
      recRows({ id: 'YL_A_3', name: '用例乙' })
    ]))
    const p = ofKind(report.problems, 'id').filter(x => x.detail.includes('跳号'))
    expect(p.length).toBe(1)
    expect(p[0].detail).toContain('缺 2')
    expect(p[0].detail).not.toContain('002')
  })

  test('同测试项内跳号 → 提示级问题并点名缺的序号', () => {
    const { report } = run(recDoc([
      recRows({ id: 'YL_A_001' }),
      recRows({ id: 'YL_A_003', name: '用例乙' })
    ]))
    const p = ofKind(report.problems, 'id').filter(x => x.detail.includes('跳号'))
    expect(p.length).toBe(1)
    expect(p[0].level).toBe('warning')
    expect(p[0].detail).toContain('002')
  })

  test('不同测试项各自从 001 开始 → 不算跳号', () => {
    const { report } = run(recDoc([
      recRows({ id: 'YL_A_001' }),
      recRows({ id: 'YL_B_001', name: '用例乙' })
    ]))
    expect(ofKind(report.problems, 'id').filter(x => x.detail.includes('跳号')).length).toBe(0)
  })

  test('追踪关系缺章节号 → 报错', () => {
    const { report } = run(recDoc([recRows({ trace: '软件测试依据：软件测评大纲\n测试需求标识：XQ_A_001' })]))
    expect(ofKind(report.problems, 'id').some(p => p.level === 'error' && p.detail.includes('测试需求分析'))).toBe(true)
  })

  test('追踪关系缺测试需求标识 → 报错', () => {
    const { report } = run(recDoc([recRows({ trace: '软件测试依据：软件测评大纲\n测试需求分析：6.2.1.1 项甲' })]))
    expect(ofKind(report.problems, 'id').some(p => p.level === 'error' && p.detail.includes('测试需求标识'))).toBe(true)
  })
})

/* ---------------- 未通过无问题单 ---------------- */

describe('体检：未通过无问题单', () => {
  test('有步骤未通过但问题单标识是 / → 报错', () => {
    const { report } = run(recDoc([recRows({
      steps: [{ no: '1', result: '未通过' }],
      tail: [
        { text: '执行状态' }, { text: '已执行' },
        { text: '测试时间' }, { text: '2026-01-01' },
        { text: '测试人员' }, { text: '张三' },
        { text: '监测人员' }, { text: '李四' },
        { text: '问题单标识' }, { text: '/' }
      ]
    })]))
    const p = ofKind(report.problems, 'problem')
    expect(p.length).toBe(1)
    expect(p[0].level).toBe('error')
    expect(p[0].detail).toContain('问题单标识')
  })

  test('「不通过」同样算未通过', () => {
    const { report } = run(recDoc([recRows({
      steps: [{ no: '1', result: '不通过' }],
      tail: [
        { text: '执行状态' }, { text: '已执行' },
        { text: '测试时间' }, { text: '2026-01-01' },
        { text: '测试人员' }, { text: '张三' },
        { text: '监测人员' }, { text: '李四' },
        { text: '问题单标识' }, { text: '' }
      ]
    })]))
    expect(ofKind(report.problems, 'problem').length).toBe(1)
  })

  test('未通过且已填问题单标识 → 不报', () => {
    const { report } = run(recDoc([recRows({
      steps: [{ no: '1', result: '未通过' }],
      tail: [
        { text: '执行状态' }, { text: '已执行' },
        { text: '测试时间' }, { text: '2026-01-01' },
        { text: '测试人员' }, { text: '张三' },
        { text: '监测人员' }, { text: '李四' },
        { text: '问题单标识' }, { text: 'WT-2026-001' }
      ]
    })]))
    expect(ofKind(report.problems, 'problem').length).toBe(0)
  })

  test('填了问题单标识但没有未通过步骤 → 提示级问题', () => {
    const { report } = run(recDoc([recRows({
      tail: [
        { text: '执行状态' }, { text: '已执行' },
        { text: '测试时间' }, { text: '2026-01-01' },
        { text: '测试人员' }, { text: '张三' },
        { text: '监测人员' }, { text: '李四' },
        { text: '问题单标识' }, { text: 'WT-2026-001' }
      ]
    })]))
    const p = ofKind(report.problems, 'problem')
    expect(p.length).toBe(1)
    expect(p[0].level).toBe('warning')
  })
})

/* ---------------- 漏检与定位 ---------------- */

describe('体检：不静默漏检、问题可定位', () => {
  test('像用例表但缺「标识」标签 → 点名报出，不计入用例数', () => {
    const { report } = run(recDoc([recRows({ idLabel: false })]))
    expect(report.cases).toBe(0)
    expect(report.problems.some(p => p.detail.includes('未纳入体检'))).toBe(true)
  })

  test('问题带所在章节标题路径，方便回文档定位', () => {
    const { report } = run(recDoc(
      [recRows({ steps: [{ no: '1', actual: '', result: '通过' }] })],
      [{ text: '测试记录', level: 1 }, { text: '文档审查', level: 2 }, { text: '项甲', level: 3 }]
    ))
    const p = report.problems[0]
    expect(p.where).toContain('文档审查')
    expect(p.where).toContain('项甲')
    expect(p.caseName).toBe('用例甲')
  })

  test('文档里没有用例记录表 → 报错而不是空报告', () => {
    const buf = buildDocxBuffer({ content: [{ kind: 'p', para: { text: '这不是记录' } }] })
    const { report, issues } = run(buf)
    expect(report.cases).toBe(0)
    expect(issues.issues.some(i => i.code === 'NO_RECORD_TABLES' && i.level === 'error')).toBe(true)
  })

  test('只有提示级问题时判定仍为通过', () => {
    const { report } = run(recDoc([recRows({ id: '用例-1' })]))
    expect(report.passed).toBe(true)
    expect(report.problems.length).toBeGreaterThan(0)
  })

  test('有报错级问题时判定不通过', () => {
    const { report } = run(recDoc([recRows({ steps: [{ no: '1', actual: '', result: '' }] })]))
    expect(report.passed).toBe(false)
  })

  test('多张用例表的统计与问题数正确', () => {
    const { report } = run(recDoc([
      recRows({ id: 'YL_A_001' }),
      recRows({ id: 'YL_A_002', name: '用例乙', steps: [{ no: '1', actual: '', result: '通过' }, { no: '2', actual: '' }] })
    ]))
    expect(report.cases).toBe(2)
    expect(report.steps).toBe(3)
    expect(report.counts.exec).toBe(2)
  })
})

/* ---------------- 接口 ---------------- */

describe('/api/tools/checkup', () => {
  const server = Bun.serve({ port: 0, fetch: handle })
  const base = server.url.toString().replace(/\/$/, '')

  function fd(buf: Buffer | null, name: string): FormData {
    const form = new FormData()
    if (buf !== null) form.append('file', new File([new Uint8Array(buf)], name))
    return form
  }

  test('正常记录 → 返回体检报告', async () => {
    const r = await (await fetch(base + '/api/tools/checkup', {
      method: 'POST',
      body: fd(recDoc([recRows({ steps: [{ no: '1', actual: '', result: '通过' }] })]), '记录.docx')
    })).json() as { ok: boolean; report: CheckupReport }
    expect(r.ok).toBe(true)
    expect(r.report.cases).toBe(1)
    expect(r.report.passed).toBe(false)
    expect(r.report.problems[0].kind).toBe('exec')
  })

  test('缺 file 字段 → 400', async () => {
    const r = await fetch(base + '/api/tools/checkup', { method: 'POST', body: fd(null, '') })
    expect(r.status).toBe(400)
  })

  test('非 docx → 400 且文案点名 docx', async () => {
    const r = await fetch(base + '/api/tools/checkup', { method: 'POST', body: fd(Buffer.from('这不是 docx'), 'x.docx') })
    expect(r.status).toBe(400)
    const j = await r.json() as { error: string }
    expect(j.error).toContain('docx')
  })

  test('传测试说明 → 400 并说明体检只查测试记录', async () => {
    const spec = buildDocxBuffer({
      content: [{ kind: 'tbl', rows: [
        [{ text: '测试用例名称' }, { text: '用例甲' }, { text: '标识' }, { text: 'YL_A_001' }],
        [{ text: '终止条件' }, { text: '全部步骤执行' }],
        [{ text: '设计人员' }, { text: '张三' }],
        [{ text: '序号' }, { text: '输入及操作' }, { text: '期望结果与评估标准' }],
        [{ text: '1' }, { text: '执行操作' }, { text: '结果正确' }]
      ] }]
    })
    const r = await fetch(base + '/api/tools/checkup', { method: 'POST', body: fd(spec, '说明.docx') })
    expect(r.status).toBe(400)
    const j = await r.json() as { error: string }
    expect(j.error).toContain('测试记录')
  })

  test('没有用例表的文档 → 400', async () => {
    const buf = buildDocxBuffer({ content: [{ kind: 'p', para: { text: '空文档' } }] })
    const r = await fetch(base + '/api/tools/checkup', { method: 'POST', body: fd(buf, 'x.docx') })
    expect(r.status).toBe(400)
  })
})

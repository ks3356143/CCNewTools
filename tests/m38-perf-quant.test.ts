import { describe, test, expect } from 'bun:test'
import { buildDocx, recordTable, DESC, METHOD, type Cell, type DocSpec } from './helpers/ooxml.ts'
import { extractOutline } from '../src/core/parse/outline.ts'
import { extractRecordCases } from '../src/core/parse/record.ts'
import { buildConfData } from '../src/core/report/build.ts'
import { proofText, stripClaimMarks } from '../src/core/report/proof.ts'
import { DEFAULT_PARAMS, IssueCollector } from '../src/core/domain.ts'
import type { TestItem } from '../src/core/domain.ts'
import type { CaseRow } from '../src/core/convert/rows.ts'

/** M38 表38 性能类（性能 / 余量 / 强度）列4 量化写法 + 列3 需求描述为空兜底取测试项描述（2026-12-30 用户口径） */

const SEP = String.fromCharCode(1)

interface Sub {
  name: string
  desc?: string
  steps?: string[]
  expects?: string[]
  actuals?: string[]
  noRecord?: boolean
  failed?: boolean
}

/** 直接调 proofText：一条测试项下若干子项，返回 { lines, merged }（不含末行结论） */
function proofOf(typeName: string, subs: Sub[], shared?: string): { lines: string; merged: string } {
  const it = {
    name: '某测试项', itemId: 'XQ_T', chapter: '6.1', typeName,
    description: { shared: shared ?? null, entries: subs.map((s, i) => ({ itemId: 'XQ_T' + (i + 1), summary: s.desc ?? '' })) }
  } as unknown as TestItem
  const rows = subs.map((s, i) => ({
    caseId: 'YL_T_' + (i + 1), itemId: 'XQ_T' + (i + 1), mingcheng: s.name, summary: '',
    steps: (s.steps ?? []).map((e, k) => ({ no: k + 1, action: '', expect: e, actual: '', result: '通过' }))
  })) as unknown as CaseRow[]
  const ids = subs.map((_, i) => 'YL_T_' + (i + 1))
  const passed = new Set(subs.map((s, i) => s.noRecord || s.failed ? null : ids[i]).filter((x): x is string => x !== null))
  const failed = new Set(subs.map((s, i) => s.failed ? ids[i] : null).filter((x): x is string => x !== null))
  const caseRecs = new Map(subs.map((s, i) => [s, i] as const).filter(([s]) => !s.noRecord)
    .map(([s, i]) => ['k' + SEP + ids[i], { exec: 1, fail: s.failed ? 1 : 0, expects: s.expects ?? [], actuals: s.actuals ?? [] }] as const))
  const f = { passedCases: new Map([['k', passed]]), failedCases: new Map([['k', failed]]), caseRecs }
  return { lines: proofText(it, rows, 'k', f, 'lines'), merged: proofText(it, rows, 'k', f, 'merged') }
}

const JIA = '5次查看软件的甲指标余量为93.3%、92.2%、91.1%、94.4%、94.4%，最小余量91.1%，大于30%'

describe('M38 性能类列4 量化写法', () => {
  test('余量测试：实测结果里的量化内容全部写出（整格带上下文），重复只留一份，复述期望的不写', () => {
    const r = proofOf('余量测试', [{
      name: '甲指标余量测试',
      expects: ['可以查看到甲指标使用率', '甲指标余量不小于30%', '甲指标余量均不小于30%'],
      actuals: [JIA, '甲指标余量均不小于30%', '甲指标余量均不小于30%']
    }])
    expect(r.lines).toBe('甲指标余量：' + JIA)
    expect(r.merged).toBe('甲指标余量：' + JIA)
  })

  test('用户样例句式：整句带上下文写出，不拆成只带数字的分句', () => {
    const s = '在软件运行时候，间隔查看乙指标占用分别为，20.11%、20.12%、20.13%，测试10次均为超过80%，测试通过'
    expect(proofOf('余量测试', [{ name: '乙指标余量测试', actuals: [s] }]).lines).toBe('乙指标余量：' + s)
  })

  test('多个子项各写各的量化实测；合并成段用分号隔开', () => {
    const r = proofOf('性能测试', [
      { name: '传输速率', actuals: ['上行速率最小值为142Mbps'] },
      { name: '响应时间', actuals: ['平均响应时间0.8s，最大1.2s'] }
    ])
    expect(r.lines).toBe('传输速率：上行速率最小值为142Mbps\n响应时间：平均响应时间0.8s，最大1.2s')
    expect(r.merged).toBe('传输速率：上行速率最小值为142Mbps；响应时间：平均响应时间0.8s，最大1.2s')
  })

  test('同一句式的多次实测并成一条：句式留一次，最后一个实测值列出全部；步骤位置短语不写（2026-12-31 用户）', () => {
    const cell = (t1: number, t2: number, d: number): string => `在第1步中，起始时刻t1为${t1}ms到达时刻t2为${t2}mst2-t1的值为${d}ms`
    const r = proofOf('性能测试', [{
      name: '通道时延性能',
      actuals: [cell(1700000000101, 1700000000103, 2), cell(1700000000201, 1700000000203, 2), cell(1700000000301, 1700000000303, 1)]
    }])
    // 前缀只留结果短语（上一个数值之后、最后一个数值之前的文字），不带着 t1、t2 的原值
    expect(r.lines).toBe('通道时延性能：t2-t1的值分别为2ms、2ms、1ms')
    // 上一个数值是另一句的结果（跨了分句）：不缩前缀
    const two = proofOf('性能测试', [{ name: '速率', actuals: ['最大值为5Mbps，最小值为3Mbps', '最大值为6Mbps，最小值为4Mbps', '最大值为4Mbps，最小值为2Mbps'] }])
    expect(two.lines).toBe('速率：最大值为5Mbps，最小值分别为3Mbps、4Mbps、2Mbps')
    // 「第1次查看乙指标占用为30.1%」：剥掉序数词，前缀留「查看乙指标占用」
    const ord = proofOf('余量测试', [{ name: '乙指标余量', actuals: ['第1次查看乙指标占用为30.1%', '第2次查看乙指标占用为30.2%', '第3次查看乙指标占用为30.3%'] }])
    expect(ord.lines).toBe('乙指标余量：查看乙指标占用分别为30.1%、30.2%、30.3%')
    // 两条不做合并，照旧各写
    expect(proofOf('性能测试', [{ name: '响应时间', actuals: ['响应时间0.8s', '响应时间1.2s'] }]).lines).toBe('响应时间：响应时间0.8s，响应时间1.2s')
  })

  test('取不到量化内容时兜底：测试项描述 → 记录期望；套话、纯日期、截图说明不算量化', () => {
    const desc = '通过在服务器上运行软件并施加最大业务负载，使用系统监控工具查看乙指标占用率，验证软件在最大业务负载下乙指标余量不小于30%。'
    // 整项都没有实测值：退到记录期望（描述给不出「查看…是否X」从句）
    const none = proofOf('余量测试', [{ name: '乙指标余量测试', desc: desc, expects: ['乙指标余量不小于30%'], actuals: ['与期望结果一致', '2026年12月29日', '见图3'] }])
    expect(none.lines).toBe('乙指标余量：乙指标余量不小于30%')
    // 有实测值的子项只写实测值；截图分句剥掉
    const some = proofOf('余量测试', [
      { name: '乙指标余量测试', desc: desc, expects: ['乙指标余量不小于30%'], actuals: ['与期望结果一致', '如图3所示，乙指标余量71.19%'] },
      { name: '甲指标余量测试', desc: desc, expects: ['甲指标余量不小于30%'], actuals: ['与期望结果一致'] }
    ])
    expect(some.lines).toBe('乙指标余量：乙指标余量71.19%\n甲指标余量：甲指标余量不小于30%')
  })

  test('描述格有验证从句时兜底取测试项描述', () => {
    const r = proofOf('性能测试', [{
      name: '丙指标达标率性能测试',
      desc: '通过使用软件遍历生成所有类型的指令，对每条指令判断正确性，检查丙指标达标率能否达到100%。',
      actuals: ['与期望结果一致']
    }])
    expect(r.lines).toBe('丙指标达标率性能：丙指标达标率达到100%')
  })

  test('首轮有不通过步骤的子项不写实测结果（失败那一轮的数据）；没匹配到记录的按大纲子项描述写出', () => {
    const r = proofOf('性能测试', [
      { name: '达标率', failed: true, actuals: ['达标率为86.5%'] },
      { name: '响应时间', noRecord: true, desc: '检查响应时间是否不超过2s。' }
    ])
    expect(r.lines).toBe('达标率测试已执行\n响应时间：检查响应时间是否不超过2s')
  })

  test('只对性能 / 余量 / 强度生效：功能测试与恢复性测试仍走原来的规则写法', () => {
    const subs: Sub[] = [{ name: '用例甲', expects: ['查询结果正确'], actuals: ['响应时间0.8s'] }]
    expect(proofOf('功能测试', subs).lines).toBe('用例甲：查询结果正确，响应时间0.8s')
    expect(proofOf('恢复性测试', subs).lines).toBe('用例甲：查询结果正确，响应时间0.8s')
    expect(proofOf('强度测试', subs).lines).toBe('用例甲：响应时间0.8s')
  })
})

/** 端到端：合成大纲（余量测试，需求描述「--」）+ 记录 */
function outlineOf(typeName: string, reqDesc: string): DocSpec {
  return {
    content: [
      { kind: 'p', para: { text: '测试项及方法', heading: 2, numId: 1, ilvl: 1 } },
      { kind: 'p', para: { text: typeName, heading: 4, numId: 1, ilvl: 3 } },
      {
        kind: 'tbl',
        rows: [
          [{ text: '测试项名称' }, { text: '甲指标余量测试' }, { text: '测试项标识' }, { text: 'XQ_AT' }, { text: '优先级' }, { text: '高' }],
          [{ text: '追踪关系' }, { text: '隐含需求' }],
          [{ text: '需求描述' }, { text: reqDesc }],
          [DESC, '通过在服务器上运行软件并施加最大业务负载，使用系统监控工具查看甲指标占用率，验证软件在最大业务负载下甲指标余量不小于30%。'],
          [METHOD, '1.甲指标余量测试（XQ_AT001）\n1）施加最大业务负载，查看甲指标余量是否不小于30%；']
        ] as Cell[][]
      }
    ]
  }
}
const RECORD = buildDocx({
  content: [
    { kind: 'p', para: { text: '测试记录', heading: 1 } },
    recordTable({
      caseId: 'YL_AT_001', caseName: '甲指标余量测试', traceItemId: 'XQ_AT', traceName: '甲指标余量测试', results: ['通过'],
      expects: ['甲指标余量不小于30%'], actual: JIA
    })
  ]
})

describe('M38 端到端', () => {
  test('列3 需求描述为空兜底取测试项描述；列4 写量化实测 + 结论', () => {
    const outline = extractOutline(buildDocx(outlineOf('余量测试', '--')), new IssueCollector())
    const first = extractRecordCases(RECORD, new IssueCollector())
    const data = buildConfData(outline, first, [], DEFAULT_PARAMS)
    expect(data.rows[0].metric).toBe('通过在服务器上运行软件并施加最大业务负载，使用系统监控工具查看甲指标占用率，验证软件在最大业务负载下甲指标余量不小于30%。')
    expect(data.rows[0].result).toBe('甲指标余量：' + JIA + '\n经过测试，符合需求')
    const merged = buildConfData(outline, first, [], DEFAULT_PARAMS, 'brief', 'merged')
    expect(merged.rows[0].result).toBe('甲指标余量：' + JIA + '；经过测试，符合需求')
    // 兜底出来的描述不算「被精简」，不出 REPORT_DESC_LONG
    expect(data.issues.some(i => i.code === 'REPORT_DESC_LONG')).toBe(false)
  })

  test('需求描述有原文时列3 不变', () => {
    const outline = extractOutline(buildDocx(outlineOf('余量测试', '甲指标余量不小于30%。')), new IssueCollector())
    expect(buildConfData(outline, extractRecordCases(RECORD, new IssueCollector()), [], DEFAULT_PARAMS).rows[0].metric).toBe('甲指标余量不小于30%。')
  })
})

/** 多行实测流水（2026-12-31 用户：未用大模型时列4 把整格粘出来——「111.11mcore槽4」粘成一行、公式照抄、
 *  「槽 2、槽 4、槽 5、槽 6」被剥成「槽，槽，槽，槽6」）。样例文字均为虚构。 */
describe('M38 多行实测流水整理', () => {
  const DUMP = [
    '在第 1 步中，加装于甲设备的处理机槽 2、槽 4、槽 5、槽 6 的 甲指标使用情况如下：',
    '槽 2：111.11mcore',
    '槽 4：2222.22mcore',
    '槽 5：3333.33mcore',
    '槽 6：444.44mcore',
    '余量如下：',
    '槽 2：1-（111.11/1000/8）*100%=98.61113%',
    '槽 4:1-（2222.22/1000/8）*100%=72.22225%',
    '槽 5：1-（3333.33/1000/8）*100%=58.33338%',
    '槽 6:1-（444.44/1000/8）*100%=94.44450%'
  ].join('\n')
  const WANT = '甲指标余量：加装于甲设备的处理机槽2、槽4、槽5、槽6的甲指标使用情况分别为111.11mcore、2222.22mcore、3333.33mcore、444.44mcore，槽2、槽4、槽5、槽6的余量分别为98.61113%、72.22225%、58.33338%、94.4445%'

  test('整格多行「名称：数值」：名称里的编号不被剥掉，同句式并成「分别为」，公式只留结果', () => {
    const r = proofOf('余量测试', [{ name: '甲指标余量测试', actuals: [DUMP] }])
    expect(r.lines).toBe(WANT)
    expect(r.merged).toBe(WANT)
  })

  test('行文里的公式只留结果', () => {
    expect(proofOf('余量测试', [{ name: '甲指标余量测试', actuals: ['加装于甲设备的处理机槽3的甲指标使用量为5.5555%，余量为1-5.5555%=94.4445%'] }]).lines)
      .toBe('甲指标余量：加装于甲设备的处理机槽3的甲指标使用量为5.5555%，余量为94.4445%')
  })

  test('没有说明行 / 说明行没列名称', () => {
    expect(proofOf('余量测试', [{ name: '乙指标余量测试', actuals: ['槽 2：111.11MiB\n槽 4：2222.22MiB\n槽 5：3333.33MiB'] }]).lines)
      .toBe('乙指标余量：槽2、槽4、槽5分别为111.11MiB、2222.22MiB、3333.33MiB')
    expect(proofOf('余量测试', [{ name: '乙指标余量测试', actuals: ['各处理机槽的乙指标使用情况如下：\n槽 2：111.11MiB\n槽 4：2222.22MiB\n槽 5：3333.33MiB'] }]).lines)
      .toBe('乙指标余量：各处理机槽的乙指标使用情况：槽2、槽4、槽5分别为111.11MiB、2222.22MiB、3333.33MiB')
  })

  test('「名词 + 编号」的并列不是条目编号；条目编号照旧剥', () => {
    expect(stripClaimMarks('加装于甲设备的处理机槽 2、槽 4、槽 5、槽 6 的 甲指标使用情况如下')).toBe('加装于甲设备的处理机槽2、槽4、槽5、槽6的甲指标使用情况如下')
    expect(stripClaimMarks('1、查询结果正确 2、修改结果正确')).toBe('查询结果正确、修改结果正确')
  })
})

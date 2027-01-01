import { describe, test, expect } from 'bun:test'
import { buildDocx, recordTable, DESC, METHOD, type Cell, type DocSpec } from './helpers/ooxml.ts'
import { extractOutline } from '../src/core/parse/outline.ts'
import { extractRecordCases } from '../src/core/parse/record.ts'
import { buildConfData } from '../src/core/report/build.ts'
import { proofText } from '../src/core/report/proof.ts'
import { matchPerfIndicator } from '../src/core/report/proof/quant.ts'
import { DEFAULT_PARAMS, IssueCollector, type PerfIndicator, type TestItem } from '../src/core/domain.ts'
import type { CaseRow } from '../src/core/convert/rows.ts'

/**
 * M44 性能类专用模板·最小版（2027-01-01）：表38 性能类行的列4 开头补「要求值：…；实测：…」，
 * 要求值取大纲「性能指标列表」里对得上测试项的那一条；对不上、歧义、或列4 不是纯量化实测时保持现状。
 * 样例文字均为虚构。
 */

const SEP = String.fromCharCode(1)
const JIA = '5次查看甲指标余量为91.1%、92.2%、93.3%，最小余量93.3%，大于20%'
const I = (text: string): PerfIndicator => ({ text, source: '--' })

/** 「性能指标列表」表：序号 | 性能指标 | 指标来源 */
const indicatorTable = (list: Array<[string, string]>): Cell[][] => [
  [{ text: '序号' }, { text: '性能指标' }, { text: '指标来源' }],
  ...list.map(([t, s], i) => [{ text: String(i + 1) }, { text: t }, { text: s }])
]

/** 一个余量测试项（名称可换）的测试项表格 */
const itemRows = (name: string, itemId: string): Cell[][] => [
  [{ text: '测试项名称' }, { text: name }, { text: '测试项标识' }, { text: itemId }, { text: '优先级' }, { text: '高' }],
  [{ text: '追踪关系' }, { text: '隐含需求' }],
  [{ text: '需求描述' }, { text: '--' }],
  [DESC, '通过在服务器上运行软件并施加最大业务负载，查看甲指标占用率，验证甲指标余量不小于20%。'],
  [METHOD, '1.' + name + '（' + itemId + '001）\n1）施加最大业务负载，查看甲指标余量是否不小于20%；']
]

describe('M44 大纲「性能指标列表」解析', () => {
  test('节前、节后的指标表都取到；别的表不当成指标表；重复行只留一份', () => {
    const spec: DocSpec = {
      content: [
        { kind: 'p', para: { text: '测试对象及环境', heading: 1, numId: 1, ilvl: 0 } },
        { kind: 'tbl', rows: indicatorTable([['甲指标余量不小于20%', '--'], ['乙指标余量不小于20%', '--'], ['甲指标余量不小于20%', '--']]) },
        { kind: 'tbl', rows: [[{ text: '名称' }, { text: '值' }], [{ text: '甲' }, { text: '乙' }]] },
        { kind: 'p', para: { text: '测试项及方法', heading: 2, numId: 1, ilvl: 1 } },
        { kind: 'p', para: { text: '余量测试', heading: 4, numId: 1, ilvl: 3 } },
        { kind: 'tbl', rows: itemRows('甲指标余量测试', 'XQ_AT') },
        { kind: 'p', para: { text: '附录', heading: 1, numId: 1, ilvl: 0 } },
        { kind: 'tbl', rows: indicatorTable([['响应时间不超过2s', '某需求规格说明4.4节']]) }
      ]
    }
    const parsed = extractOutline(buildDocx(spec), new IssueCollector())
    expect(parsed.items.length).toBe(1)
    expect(parsed.perfIndicators).toEqual([
      { text: '甲指标余量不小于20%', source: '--' },
      { text: '乙指标余量不小于20%', source: '--' },
      { text: '响应时间不超过2s', source: '某需求规格说明4.4节' }
    ])
  })

  test('没有指标表 → 空数组', () => {
    const spec: DocSpec = {
      content: [
        { kind: 'p', para: { text: '测试项及方法', heading: 2, numId: 1, ilvl: 1 } },
        { kind: 'p', para: { text: '余量测试', heading: 4, numId: 1, ilvl: 3 } },
        { kind: 'tbl', rows: itemRows('甲指标余量测试', 'XQ_AT') }
      ]
    }
    expect(extractOutline(buildDocx(spec), new IssueCollector()).perfIndicators).toEqual([])
  })
})

describe('M44 指标与测试项的匹配', () => {
  const item = (name: string): TestItem => ({ name, itemId: 'XQ_T', chapter: '6.1', typeName: '余量测试' } as unknown as TestItem)

  test('名称核心相同或公共片段够长 → 对上；歧义 / 对不上 / 没有指标 → 不加', () => {
    expect(matchPerfIndicator(item('甲指标余量测试'), [I('甲指标余量不小于20%'), I('乙指标余量不小于20%')])).toBe('甲指标余量不小于20%')
    expect(matchPerfIndicator(item('乙指标余量测试'), [I('甲指标余量不小于20%'), I('乙指标余量不小于20%')])).toBe('乙指标余量不小于20%')
    // 指标名比测试项名长（带前缀）：公共片段「命令生成准确率」占短的一边 7/10
    expect(matchPerfIndicator(item('乙软件命令生成准确率测试'), [I('甲设备命令生成准确率100％')])).toBe('甲设备命令生成准确率100％')
    // 两条都对上 → 歧义，不加
    expect(matchPerfIndicator(item('甲指标余量测试'), [I('甲指标余量不小于20%'), I('甲指标余量不低于15%')])).toBeNull()
    // 名字对不上
    expect(matchPerfIndicator(item('长时间运行稳定性测试'), [I('丙设备连续运行时间不小于30小时')])).toBeNull()
    expect(matchPerfIndicator(item('甲指标余量测试'), [])).toBeNull()
  })

  test('名称对不上时按指标来源章节对追踪关系章节；来源是「--」或两条同章节 → 不加；名称对得上时名称优先', () => {
    const it = { name: '长时间运行稳定性测试', itemId: 'XQ_T', chapter: '6.1', typeName: '强度测试', traceSrs: { chapter: '4.4', desc: '某项' } } as unknown as TestItem
    const byName = { text: '长时间运行稳定性不小于30小时', source: '--' }
    const bySrcNone = { text: '丙设备连续运行时间不小于30小时', source: '--' }
    const bySrc = { text: '丙设备连续运行时间不小于30小时', source: '某需求规格说明4.4节' }
    expect(matchPerfIndicator(it, [bySrcNone])).toBeNull()
    expect(matchPerfIndicator(it, [bySrc])).toBe('丙设备连续运行时间不小于30小时')
    expect(matchPerfIndicator(it, [bySrc, { text: '丁设备恢复时间不大于5s', source: '某需求规格说明4.4节' }])).toBeNull()
    expect(matchPerfIndicator(it, [byName, bySrc])).toBe('长时间运行稳定性不小于30小时')
  })
})

interface Sub {
  name: string
  desc?: string
  actuals?: string[]
  noRecord?: boolean
}

/** 直接调 proofText：一条测试项下若干子项（不含末行结论） */
function proofOf(typeName: string, itemName: string, subs: Sub[], indicators: PerfIndicator[] = [], mode: 'lines' | 'merged' = 'lines'): string {
  const it = {
    name: itemName, itemId: 'XQ_T', chapter: '6.1', typeName,
    description: { shared: null, entries: subs.map((s, i) => ({ itemId: 'XQ_T' + (i + 1), summary: s.desc ?? '' })) }
  } as unknown as TestItem
  const rows = subs.map((s, i) => ({
    caseId: 'YL_T_' + (i + 1), itemId: 'XQ_T' + (i + 1), mingcheng: s.name, summary: '', steps: []
  })) as unknown as CaseRow[]
  const ids = subs.map((_, i) => 'YL_T_' + (i + 1))
  const passed = new Set(subs.map((s, i) => s.noRecord ? null : ids[i]).filter((x): x is string => x !== null))
  const caseRecs = new Map<string, { exec: number; fail: number; expects: string[]; actuals: string[] }>()
  subs.forEach((s, i) => { if (!s.noRecord) caseRecs.set('k' + SEP + ids[i], { exec: 1, fail: 0, expects: [], actuals: s.actuals ?? [] }) })
  const f = { passedCases: new Map([['k', passed]]), failedCases: new Map([['k', new Set<string>()]]), caseRecs }
  return proofText(it, rows, 'k', f, mode, indicators)
}

describe('M44 列4 开头的要求值', () => {
  const IND = [I('甲指标余量不小于20%'), I('乙指标余量不小于20%')]
  const quant: Sub[] = [{ name: '甲指标余量测试', actuals: [JIA] }]

  test('对上且各行都是量化实测 → 开头补「要求值：…；实测：…」（逐子项分行与合并成段都加）', () => {
    const base = proofOf('余量测试', '甲指标余量测试', quant)
    expect(base).toContain('91.1%')
    expect(base).not.toContain('要求值')
    expect(proofOf('余量测试', '甲指标余量测试', quant, IND)).toBe('要求值：甲指标余量不小于20%；实测：' + base)
    const merged = proofOf('余量测试', '甲指标余量测试', quant, IND, 'merged')
    expect(merged).toBe('要求值：甲指标余量不小于20%；实测：' + proofOf('余量测试', '甲指标余量测试', quant, [], 'merged'))
  })

  test('对不上 / 没有指标表 → 保持现状', () => {
    expect(proofOf('余量测试', '长时间运行稳定性测试', [{ name: '长时间运行', actuals: ['连续运行不少于7*24小时'] }], IND))
      .toBe(proofOf('余量测试', '长时间运行稳定性测试', [{ name: '长时间运行', actuals: ['连续运行不少于7*24小时'] }]))
    expect(proofOf('余量测试', '甲指标余量测试', quant)).toBe(proofOf('余量测试', '甲指标余量测试', quant, []))
  })

  test('对得上但列4 不是纯量化实测（兜底文字 / 有子项没记录）→ 只写要求值，不写「实测：」', () => {
    const fallback: Sub[] = [{ name: '甲指标余量测试', desc: '验证甲指标余量不小于20%。', actuals: ['与期望结果一致'] }]
    expect(proofOf('余量测试', '甲指标余量测试', fallback, IND)).toBe('要求值：甲指标余量不小于20%；' + proofOf('余量测试', '甲指标余量测试', fallback))
    const mixed: Sub[] = [quant[0], { name: '乙指标余量测试', noRecord: true, desc: '查看乙指标余量。' }]
    expect(proofOf('余量测试', '甲指标余量测试', mixed, IND)).toBe('要求值：甲指标余量不小于20%；' + proofOf('余量测试', '甲指标余量测试', mixed))
  })

  test('非性能类不受影响', () => {
    const r = proofOf('功能测试', '甲指标余量测试', [{ name: '用例甲', actuals: ['响应时间0.8s'] }], IND)
    expect(r).not.toContain('要求值')
  })
})

describe('M44 端到端', () => {
  const RECORD = buildDocx({
    content: [
      { kind: 'p', para: { text: '测试记录', heading: 1 } },
      recordTable({
        caseId: 'YL_AT_001', caseName: '甲指标余量测试', traceItemId: 'XQ_AT', traceName: '甲指标余量测试', results: ['通过'],
        expects: ['甲指标余量不小于20%'], actual: JIA
      })
    ]
  })
  const outlineOf = (withIndicators: boolean): DocSpec => ({
    content: [
      ...(withIndicators ? [{ kind: 'p' as const, para: { text: '测试对象及环境', heading: 1, numId: 1, ilvl: 0 } }, { kind: 'tbl' as const, rows: indicatorTable([['甲指标余量不小于20%', '--'], ['乙指标余量不小于20%', '--']]) }] : []),
      { kind: 'p', para: { text: '测试项及方法', heading: 2, numId: 1, ilvl: 1 } },
      { kind: 'p', para: { text: '余量测试', heading: 4, numId: 1, ilvl: 3 } },
      { kind: 'tbl', rows: itemRows('甲指标余量测试', 'XQ_AT') }
    ]
  })

  test('有指标表：列4 = 要求值 + 实测 + 结论；没有指标表：与原来一致', () => {
    const first = extractRecordCases(RECORD, new IssueCollector())
    const withInd = buildConfData(extractOutline(buildDocx(outlineOf(true)), new IssueCollector()), first, [], DEFAULT_PARAMS)
    expect(withInd.rows[0].result).toBe('要求值：甲指标余量不小于20%；实测：甲指标余量：' + JIA + '\n经过测试，符合需求')
    const without = buildConfData(extractOutline(buildDocx(outlineOf(false)), new IssueCollector()), first, [], DEFAULT_PARAMS)
    expect(without.rows[0].result).toBe('甲指标余量：' + JIA + '\n经过测试，符合需求')
    const merged = buildConfData(extractOutline(buildDocx(outlineOf(true)), new IssueCollector()), first, [], DEFAULT_PARAMS, 'brief', 'merged')
    expect(merged.rows[0].result).toBe('要求值：甲指标余量不小于20%；实测：甲指标余量：' + JIA + '；经过测试，符合需求')
  })
})

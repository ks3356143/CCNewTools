import { describe, test, expect } from 'bun:test'
import { proofText } from '../src/core/report/proof.ts'
import { metricOf, stripRefPrefix } from '../src/core/report/trim.ts'
import { buildConfData } from '../src/core/report/build.ts'
import { extractOutline } from '../src/core/parse/outline.ts'
import { DEFAULT_PARAMS, IssueCollector, type TestItem } from '../src/core/domain.ts'
import type { CaseRow } from '../src/core/convert/rows.ts'
import { buildDocx, DESC, METHOD, type Cell, type DocSpec } from './helpers/ooxml.ts'

/** M40 无大模型生成两处优化（2026-12-31 用户口径）：
 *  列3 剥掉开头的出处前缀（「软件需求规格说明3.2.1.1节」「需求规格说明3.2.1.1」），功能性能指标只留指标内容；
 *  列4 用例特别复杂、特别多（有记录的子项 ≥5 个或记录步骤行 ≥20 行）时优先用测试项描述归纳成一段：
 *  去掉「是否 / 能否」与「验证…正确性」，多个子项归纳，重复说词合并。样例文字均为虚构。 */

const SEP = String.fromCharCode(1)

interface Sub {
  name: string
  /** 大纲「测试项描述」格里该子项的描述 */
  desc?: string
  /** 记录步骤行数（判断「用例特别复杂」用） */
  exec?: number
  /** 记录「期望结果与评估标准」列 */
  expects?: string[]
  /** 该子项没有匹配到记录 */
  noRecord?: boolean
}

/** 直接调 proofText：一条测试项下若干子项，返回列4 正文（不含末行结论） */
function proofOf(subs: Sub[], mode: 'lines' | 'merged' = 'lines'): string {
  const it = {
    name: '某测试项', itemId: 'XQ_T', chapter: '6.1', typeName: '功能测试',
    description: { shared: null, entries: subs.map((s, i) => ({ itemId: 'XQ_T' + (i + 1), summary: s.desc ?? '' })) }
  } as unknown as TestItem
  const rows = subs.map((s, i) => ({
    caseId: 'YL_T_' + (i + 1), itemId: 'XQ_T' + (i + 1), mingcheng: s.name, summary: '', steps: []
  })) as unknown as CaseRow[]
  const ids = subs.map((_, i) => 'YL_T_' + (i + 1))
  const passed = new Set(subs.map((s, i) => s.noRecord ? null : ids[i]).filter((x): x is string => x !== null))
  const caseRecs = new Map(subs.map((s, i) => [s, i] as const).filter(([s]) => !s.noRecord)
    .map(([s, i]) => ['k' + SEP + ids[i], { exec: s.exec ?? 1, fail: 0, expects: s.expects ?? [], actuals: [] as string[] }] as const))
  return proofText(it, rows, 'k', { passedCases: new Map([['k', passed]]), failedCases: new Map([['k', new Set<string>()]]), caseRecs }, mode)
}

/** 合成大纲（一个功能测试项，需求描述为参数）→ buildConfData */
function confOf(reqDesc: string, mode: 'brief' | 'full' = 'brief', desc = '1.用例甲（XQ_A001）\n甲综述。') {
  const outline = extractOutline(buildDocx({
    content: [
      { kind: 'p', para: { text: '测试项及方法', heading: 2, numId: 1, ilvl: 1 } },
      { kind: 'p', para: { text: '功能测试', heading: 4, numId: 1, ilvl: 3 } },
      {
        kind: 'tbl',
        rows: [
          [{ text: '测试项名称' }, { text: '项甲' }, { text: '测试项标识' }, { text: 'XQ_A' }, { text: '优先级' }, { text: '高' }],
          [{ text: '追踪关系' }, { text: '《某需求规格说明》3.1 甲' }],
          [{ text: '需求描述' }, { text: reqDesc }],
          [DESC, desc],
          [METHOD, '1.用例甲（XQ_A001）\n1）执行操作甲；']
        ] as Cell[][]
      }
    ]
  } as DocSpec), new IssueCollector())
  return buildConfData(outline, [], [], DEFAULT_PARAMS, mode)
}

describe('M40 列3 出处前缀', () => {
  test('开头的「软件需求规格说明3.2.1.1节」「需求规格说明3.2.1.1」剥掉，只留指标内容（四种模式都剥）', () => {
    expect(metricOf('软件需求规格说明3.2.1.1节软件应支持通道注册。', 'full')).toBe('软件应支持通道注册。')
    expect(metricOf('需求规格说明3.2.1.1 软件应支持通道注册。', 'brief')).toBe('软件应支持通道注册。')
    expect(metricOf('需求规格说明 3.2.1.1：软件应支持通道注册。', 'smart')).toBe('软件应支持通道注册。')
    expect(metricOf('《某软件需求规格说明》3.2.1.1节、软件应支持通道注册。', 'clip')).toBe('软件应支持通道注册。')
  })

  test('不误伤：只有出处没有内容时原样保留；句中不带冒号的是句子成分不剥；别的书名不剥', () => {
    expect(stripRefPrefix('软件需求规格说明3.2.1.1节')).toBe('软件需求规格说明3.2.1.1节')
    expect(metricOf('软件应符合需求规格说明3.2.1.1节的要求。', 'full')).toBe('软件应符合需求规格说明3.2.1.1节的要求。')
    expect(metricOf('《某标准》3.2.1.1节软件应支持通道注册。', 'full')).toBe('《某标准》3.2.1.1节软件应支持通道注册。')
  })

  test('一段里分几处写、每处前面带出处的：句首的和带冒号的都剥（2026-12-31 用户：列2 已经写了章节和名称）', () => {
    expect(metricOf('甲接口用于对外发布消息。软件需求规格说明3.3.3节：乙接口用于订阅消息。', 'full')).toBe('甲接口用于对外发布消息。乙接口用于订阅消息。')
    expect(metricOf('甲接口用于对外发布消息。\n需求规格说明3.3.3节 乙接口用于订阅消息。', 'full')).toBe('甲接口用于对外发布消息。\n乙接口用于订阅消息。')
    expect(metricOf('甲接口用于对外发布消息，软件需求规格说明3.3.3节：乙接口用于订阅消息。', 'full')).toBe('甲接口用于对外发布消息，乙接口用于订阅消息。')
    expect(metricOf('甲接口用于对外发布消息。《某软件需求规格说明》3.3.3节、乙接口用于订阅消息。', 'full')).toBe('甲接口用于对外发布消息。乙接口用于订阅消息。')
    // 剥掉句首出处不算「描述太多被精简」
    const d = confOf('甲接口用于对外发布消息。软件需求规格说明3.3.3节：乙接口用于订阅消息。')
    expect(d.rows[0].metric).toBe('甲接口用于对外发布消息。乙接口用于订阅消息。')
    expect(d.issues.some(i => i.code === 'REPORT_DESC_LONG')).toBe(false)
    expect(d.evidence.get(d.rows[0].key)?.item.trimmed).toBe(false)
  })

  test('只剥出处前缀不算「描述太多被精简」：不出 REPORT_DESC_LONG，大模型也不为它摘列3', () => {
    const d = confOf('软件需求规格说明3.2.1.1节软件应支持通道注册。')
    expect(d.rows[0].metric).toBe('软件应支持通道注册。')
    expect(d.issues.some(i => i.code === 'REPORT_DESC_LONG')).toBe(false)
    expect(d.evidence.get(d.rows[0].key)?.item.trimmed).toBe(false)
  })

  test('需求描述写「/」（隐含需求）：列3 是子项内容的小结而不是「/」；标记 reqEmpty 供大模型总结', () => {
    const d = confOf('/', 'brief', '1.用例甲（XQ_A001）\n验证配置文件数据的完整性和格式正确性。')
    expect(d.rows[0].metric).toBe('配置文件数据的完整性和格式正确性。')
    expect(d.evidence.get(d.rows[0].key)?.item.reqEmpty).toBe(true)
    expect(d.issues.some(i => i.code === 'REPORT_DESC_LONG')).toBe(false)
  })

  test('小结写需求口吻：「通过测试…能否…」「对…进行测试」这类测试用语不进指标列（2026-12-31 用户）', () => {
    const of = (desc: string): string => confOf('/', 'brief', '1.用例甲（XQ_A001）\n' + desc).rows[0].metric
    expect(of('通过测试软件在常规作业流程中能否支持各通道之间互相数据传输，对软件常规作业流程进行测试'))
      .toBe('软件在常规作业流程中支持各通道之间互相数据传输。')
    expect(of('测试软件是否支持通道的新增、修改和删除')).toBe('软件支持通道的新增、修改和删除。')
    expect(of('通过人工在通道管理页面点击新增按钮，查看通道是否新增成功，验证软件通道新增功能实现的正确性')).toBe('通道新增成功。')
    expect(of('通道管理功能测试')).toBe('通道管理功能。')
    expect(of('对软件进行功能测试')).toBe('/')   // 整句只是测试过程：没有可写的指标
  })
})

describe('M40 列4 复杂行优先用测试项描述', () => {
  const D = '通过在配置文件中配置正常的通道名称信息和端口编号信息，查看发送程序和接收程序直接通信是否正常，验证软件通道注册功能实现的正确性'

  test('单个子项步骤特别多（≥20 步）：描述归纳成「操作 + 结果」；步骤不多时仍是逐子项一行、只写结果', () => {
    expect(proofOf([{ name: '通道注册', desc: D, exec: 25 }])).toBe('在配置文件中配置正确的通道名称和端口编号信息，发送程序和接收程序直接通信正常')
    expect(proofOf([{ name: '通道注册', desc: D, exec: 3 }])).toBe('通道注册：发送程序和接收程序直接通信正常')
  })

  test('有记录的子项 ≥5 个：归纳成一段；界面点击过程不写；记录里的期望不补', () => {
    const subs: Sub[] = ['新增', '修改', '删除', '查询', '导出'].map((n, i) => ({
      name: '通道' + n, exec: 2,
      desc: '通过人工在通道管理页面点击' + n + '按钮，查看通道是否' + n + '成功，验证软件通道' + n + '功能实现的正确性',
      expects: ['通道' + n + '成功并记录日志，通道编号为 CH-0' + (i + 1)]
    }))
    expect(proofOf(subs)).toBe('通道新增、修改、删除、查询、导出均成功')
    expect(proofOf(subs, 'merged')).toBe('通道新增、修改、删除、查询、导出均成功')
  })

  test('多个子项的描述换个顺序说同一件事：操作分句只留一条，结果相近的并成一条', () => {
    const D2 = '通过在配置文件中配置正常的端口编号信息和通道名称信息，查看接收程序和发送程序直接通信是否正常，验证软件通道订阅功能实现的正确性'
    const subs: Sub[] = [
      { name: '通道注册', desc: D },
      { name: '通道订阅', desc: D2 },
      { name: '通道查询', desc: '通过人工在通道管理页面输入关键字，查看查询结果是否正确，验证软件通道查询功能实现的正确性' },
      { name: '通道修改', desc: '通过人工在通道管理页面修改通道，查看修改是否成功，验证软件通道修改功能实现的正确性' },
      { name: '通道删除', desc: '通过人工在通道管理页面删除通道，查看删除是否成功，验证软件通道删除功能实现的正确性' }
    ]
    expect(proofOf(subs)).toBe('在配置文件中配置正确的通道名称和端口编号信息，发送程序和接收程序直接通信正常，通道查询、修改、删除均正确')
  })

  test('没匹配到记录的子项照旧按描述原文列出', () => {
    const subs: Sub[] = ['新增', '修改', '删除', '查询', '导出'].map(n => ({
      name: '通道' + n, exec: 2, desc: '通过人工在通道管理页面点击' + n + '按钮，查看通道是否' + n + '成功，验证软件通道' + n + '功能实现的正确性'
    }))
    subs.push({ name: '通道导入', noRecord: true, desc: '通过人工在通道管理页面点击导入按钮，查看导入是否成功，验证软件通道导入功能实现的正确性。' })
    const r = proofOf(subs)
    expect(r.split('\n')[0]).toBe('通道新增、修改、删除、查询、导出均成功')
    expect(r.split('\n')[1]).toBe('通道导入：通过人工在通道管理页面点击导入按钮，查看导入是否成功，验证软件通道导入功能实现的正确性')
  })

  test('阈值边界：4 个子项共 16 步不算复杂（逐子项分行）；共 20 步算复杂（归纳成一段）', () => {
    const mk = (exec: number): Sub[] => ['新增', '修改', '删除', '查询'].map(n => ({
      name: '通道' + n, exec, desc: '通过人工在通道管理页面点击' + n + '按钮，查看通道是否' + n + '成功，验证软件通道' + n + '功能实现的正确性'
    }))
    expect(proofOf(mk(4)).split('\n')).toEqual(['通道新增：通道新增成功', '通道修改：通道修改成功', '通道删除：通道删除成功', '通道查询：通道查询成功'])
    expect(proofOf(mk(5))).toBe('通道新增、修改、删除、查询均成功')
  })
})

describe('M40 列4 补内容不留残片（2026-12-31 用户实测：列4 出现「并提示"（对象2」这种残缺的引号）', () => {
  const D = '通过人工在软件界面输入数据，查看软件是否对输入数据进行校验，验证软件数据安全性满足软件需求规格说明的要求。'
  const MSG = '软件能够正常发布数据，并提示"数据校验失败"（对象2）'
  const OPEN = MSG.indexOf('"')
  const CLOSE = MSG.lastIndexOf('"')
  const intact = (t: string): boolean =>
    (t.match(/"/g) ?? []).length % 2 === 0 && (t.match(/[（(]/g) ?? []).length === (t.match(/[）)]/g) ?? []).length

  test('记录文字完整：整句补进结论，子项名「数据校验」不会把消息吞掉', () => {
    expect(proofOf([{ name: '数据校验', desc: D, expects: [MSG] }], 'merged')).toContain('软件能够正常发布数据，并提示"数据校验失败"（对象2）')
  })

  test('任意位置折行（软换行）：不切成两半，输出里没有残缺的引号或括号', () => {
    for (let i = 0; i <= MSG.length; i++) {
      const raw = MSG.slice(0, i) + '\n' + MSG.slice(i)
      for (const mode of ['lines', 'merged'] as const) {
        const out = proofOf([{ name: '数据校验', desc: D, expects: [raw] }], mode)
        expect(intact(out)).toBe(true)
        if (i > OPEN && i <= CLOSE) expect(out).toContain('软件能够正常发布数据，并提示"数据校验失败"')   // 引号内的折行：整句都在
        else if (i > CLOSE && i < MSG.length) expect(out).not.toContain('（对象2）')                // 引号后的折行：括号标注不单独进结论（末尾折行不算）
        else expect(out).toContain('"数据校验失败"（对象2）')                                              // 引号前的折行：后半句是完整的一句
      }
    }
  })

  test('两句记录：前一句正常，后一句带消息', () => {
    const out = proofOf([{ name: '数据校验', desc: '', expects: ['软件能够识别异常并提示异常信息', MSG] }], 'merged')
    expect(out).toContain('软件能够识别异常并提示异常信息')
    expect(out).toContain('并提示"数据校验失败"（对象2）')
  })
})

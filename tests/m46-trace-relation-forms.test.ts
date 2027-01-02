import { describe, test, expect } from 'bun:test'
import { parseTraceRel, extractOutline } from '../src/core/parse/outline.ts'
import { IssueCollector } from '../src/core/domain.ts'
import { buildDocx, DESC, METHOD } from './helpers/ooxml.ts'

/** M46 追踪关系异常写法（2026-11-28 遗留低危瑕疵清单收尾，2027-01-02）：
 *  尾点 / 尾字母 / 第X章 / 同书双章节 / 裸双章节 / 纯书名无章节号 / 描述里的标签提及不重复认 */

describe('M46 追踪关系解析：章节号写法', () => {
  test('章节号尾点剥掉（「3.1.」→ 3.1），不进描述', () => {
    expect(parseTraceRel('《X需求规格说明》3.1. 功能甲').srs).toEqual({ chapter: '3.1', desc: '功能甲' })
  })

  test('章节号尾字母并回章节号（「3.1a」→ 3.1a，「3.1.a」→ 3.1a），不切进描述', () => {
    expect(parseTraceRel('《X需求规格说明》3.1a 功能甲').srs).toEqual({ chapter: '3.1a', desc: '功能甲' })
    expect(parseTraceRel('《X需求规格说明》3.1.a 功能甲').srs).toEqual({ chapter: '3.1a', desc: '功能甲' })
  })

  test('「第3章」的「章」不进描述；「第X节」照旧剥；无「第」时「3.1 节目管理」不被误剥', () => {
    expect(parseTraceRel('《X需求规格说明》第3章 功能甲').srs).toEqual({ chapter: '3', desc: '功能甲' })
    expect(parseTraceRel('《X需求规格说明》第3.2.1节 功能甲').srs).toEqual({ chapter: '3.2.1', desc: '功能甲' })
    expect(parseTraceRel('《X需求规格说明》3.2节 功能甲').srs).toEqual({ chapter: '3.2', desc: '功能甲' })
    expect(parseTraceRel('《X需求规格说明》3.1 节目管理').srs).toEqual({ chapter: '3.1', desc: '节目管理' })
  })
})

describe('M46 追踪关系解析：多处引用', () => {
  test('同书双章节：第二引用不再丢弃，章节号 / 描述各自顿号连接', () => {
    const r = parseTraceRel('《XX需求规格说明》3.1 功能甲；《XX需求规格说明》3.2 功能乙')
    expect(r.srs).toEqual({ chapter: '3.1、3.2', desc: '功能甲、功能乙' })
    const n = parseTraceRel('《XX需求规格说明》3.1 功能甲\n《XX需求规格说明》3.2 功能乙')
    expect(n.srs).toEqual({ chapter: '3.1、3.2', desc: '功能甲、功能乙' })
  })

  test('同书双章节（系统规格说明块）同样合并', () => {
    const r = parseTraceRel('《XX系统规格说明》4.1 甲；《XX系统规格说明》4.2 乙')
    expect(r.sys).toEqual({ chapter: '4.1、4.2', desc: '甲、乙' })
    expect(r.srs.chapter).toBe('/')
  })

  test('裸双章节（无书名）：各自成条合并，描述截在下一章节号前（分号 / 空格 / 同书多书名）', () => {
    expect(parseTraceRel('4.3.1.2 功能甲；4.3.1.3 功能乙').srs).toEqual({ chapter: '4.3.1.2、4.3.1.3', desc: '功能甲、功能乙' })
    expect(parseTraceRel('4.3.1.2 功能甲 4.3.1.3 功能乙').srs).toEqual({ chapter: '4.3.1.2、4.3.1.3', desc: '功能甲、功能乙' })
    expect(parseTraceRel('《某标准》4.3.1.2 功能甲；《某标准》4.3.1.3 功能乙').srs)
      .toEqual({ chapter: '4.3.1.2、4.3.1.3', desc: '功能甲、功能乙' })
  })

  test('裸文本里的「版本 1.0」不当章节号拆', () => {
    expect(parseTraceRel('依据版本 1.0 的说明').srs.chapter).toBe('/')
  })

  test('描述里提到的书名标签不重复认成引用', () => {
    const r = parseTraceRel('《XX需求规格说明》3.1 功能甲；《XX需求规格说明》说明')
    expect(r.srs).toEqual({ chapter: '3.1', desc: '功能甲' })
  })
})

describe('M46 追踪关系解析：纯书名无章节号', () => {
  test('纯书名给描述、章节号留 /，不再整项全空', () => {
    expect(parseTraceRel('《XX需求规格说明》').srs).toEqual({ chapter: '/', desc: '《XX需求规格说明》' })
    expect(parseTraceRel('《XX需求规格说明》功能要求').srs).toEqual({ chapter: '/', desc: '功能要求' })
  })

  test('大纲解析：纯书名不进 TRACE_REL_UNPARSED 告警，完全认不出的文本照旧告警', () => {
    const table = (name: string, itemId: string, trace: string) => ([
      [{ text: '测试项名称' }, { text: name }, { text: '测试项标识' }, { text: itemId }, { text: '优先级' }, { text: '高' }],
      [{ text: '追踪关系' }, { text: trace }],
      [DESC, '1.用例（' + itemId + '001）\n用例综述。'],
      [METHOD, '1.用例（' + itemId + '001）\n1）执行操作，查看结果是否正确；']
    ])
    const iss = new IssueCollector()
    const outline = extractOutline(buildDocx({
      content: [
        { kind: 'p', para: { text: '测试项及方法', heading: 2, numId: 1, ilvl: 1 } },
        { kind: 'p', para: { text: '功能测试', heading: 4, numId: 1, ilvl: 3 } },
        { kind: 'tbl', rows: table('书本引用项', 'XQ_A', '《XX需求规格说明》') },
        { kind: 'p', para: { text: '功能测试', heading: 4, numId: 1, ilvl: 3 } },
        { kind: 'tbl', rows: table('认不出项', 'XQ_B', '详见设计文件相关章节') }
      ]
    }), iss)
    expect(outline.items[0].traceSrs).toEqual({ chapter: '/', desc: '《XX需求规格说明》' })
    const warns = iss.issues.filter(i => i.code === 'TRACE_REL_UNPARSED')
    expect(warns.length).toBe(1)
    expect(warns[0].message).toContain('认不出项')
  })
})

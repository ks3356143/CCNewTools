import { describe, test, expect } from 'bun:test'
import { buildDocx, itemTable, DESC, METHOD, type Cell, type DocSpec } from './helpers/ooxml.ts'
import { extractOutline } from '../src/core/parse/outline.ts'
import { extractRecordCases } from '../src/core/parse/record.ts'
import { convertToTemplateData } from '../src/core/convert/index.ts'
import { buildTraceTable } from '../src/core/trace/build.ts'
import { IssueCollector, DEFAULT_PARAMS } from '../src/core/domain.ts'

/**
 * M25 工具二（追踪文档）追加的对齐能力（2026-12-26 用户：只加异常/风格处理，不破坏现有识别）：
 * ① 标识写范围「起~止」时用起头的标识再走一遍既有路线；② 既有路线全落空后的兜底四层。
 * 既有路线（精确/去尾号/删段/测试项兜底）的用例一并回归，行为不变。
 */

function recTable(caseId: string, caseName: string, traceItemId: string, traceName = ''): { kind: 'tbl'; rows: Cell[][] } {
  return {
    kind: 'tbl',
    rows: [
      [{ text: '' }],
      [{ text: '测试用例名称' }, { text: caseName }, { text: '标   识' }, { text: caseId }],
      [{ text: '追踪关系' }, { text: '软件测试依据：软件测评大纲\n测试需求分析：1.1.1.1' + (traceName === '' ? '' : ' ' + traceName) + '\n测试需求标识：' + traceItemId }],
      [{ text: '测试步骤' }],
      [{ text: '序号' }, { text: '输入及操作' }, { text: '期望结果与评估标准' }, { text: '实测结果' }, { text: '通过与否' }],
      [{ text: '1' }, { text: '执行操作' }, { text: '结果正确' }, { text: '结果正确' }, { text: '通过' }],
      [{ text: '执行状态' }, { text: '已执行' }, { text: '测试时间' }, { text: '2026-08-18' }],
      [{ text: '测试人员' }, { text: '张三' }, { text: '监测人员' }, { text: '李四' }],
      [{ text: '问题单标识' }, { text: '/' }],
      [{ text: '备注' }, { text: '/' }]
    ]
  }
}

/** 三子项测试项（指令管理）+ 单用例测试项（PLJG 速度精度） */
const outlineSpec = (): DocSpec => ({
  content: [
    { kind: 'p', para: { text: '测试项及方法', heading: 2, numId: 1, ilvl: 1 } },
    { kind: 'p', para: { text: '功能测试', heading: 4, numId: 1, ilvl: 3 } },
    { kind: 'p', para: { text: '指令管理', heading: 6, numId: 1, ilvl: 5 } },
    {
      kind: 'tbl',
      rows: itemTable('指令管理', 'XQ_KZ', [
        [{ text: '追踪关系' }, { text: '《某需求规格说明》3.1 指令管理' }],
        [{ text: '需求描述' }, { text: '指令管理需求描述。' }],
        [DESC, '1.指令正常功能测试（XQ_KZ_SU01）\n指令正常综述。\n2.指令异常功能测试（XQ_KZ_SU02）\n指令异常综述。\n3.指令导出功能测试（XQ_KZ_SU03）\n指令导出综述。'],
        [METHOD, '1.指令正常功能测试（XQ_KZ_SU01）\n1）执行正常操作，查看结果是否正确；\n2.指令异常功能测试（XQ_KZ_SU02）\n1）执行异常操作，查看结果是否正确；\n3.指令导出功能测试（XQ_KZ_SU03）\n1）执行导出操作，查看结果是否正确；']
      ])
    },
    { kind: 'p', para: { text: '性能测试', heading: 4, numId: 1, ilvl: 3 } },
    { kind: 'p', para: { text: 'PLJG 速度精度性能测试', heading: 6, numId: 1, ilvl: 5 } },
    {
      kind: 'tbl',
      rows: itemTable('PLJG 速度精度性能测试', 'XQ_AC_SDJD', [
        [{ text: '追踪关系' }, { text: '《某需求规格说明》3.2 PLJG 速度精度' }],
        [{ text: '需求描述' }, { text: 'PLJG 速度精度需求描述。' }],
        [DESC, '1.PLJG 速度精度性能测试（XQ_AC_SDJD_001）\n速度精度综述。'],
        [METHOD, '1.PLJG 速度精度性能测试（XQ_AC_SDJD_001）\n1）执行速度精度测试，查看结果是否正确；']
      ])
    }
  ]
})

const outlineCases = convertToTemplateData(extractOutline(buildDocx(outlineSpec()), new IssueCollector()), DEFAULT_PARAMS).cases

function run(tables: Array<{ kind: 'tbl'; rows: Cell[][] }>): { cells: string[][]; issues: IssueCollector } {
  const records = extractRecordCases(buildDocx({ content: [{ kind: 'p', para: { text: '测试记录', heading: 1 } }, ...tables] }), new IssueCollector())
  const issues = new IssueCollector()
  const t = buildTraceTable({ type: 'report', outlineCases, records }, issues)
  return { cells: t.rows.map(r => r.cells), issues }
}
const has = (issues: IssueCollector, code: string): boolean => issues.issues.some(i => i.code === code)
const looseMsg = (issues: IssueCollector): string => issues.issues.find(i => i.code === 'TRACE_MATCH_LOOSE')?.message ?? ''

describe('M25 工具二：既有路线不变（回归）', () => {
  test('大纲行基线：4 行', () => {
    expect(outlineCases.map(r => r.caseId)).toEqual(['YL_KZ_001', 'YL_KZ_002', 'YL_KZ_003', 'YL_AC_SDJD_001'])
  })

  test('精确 / 删段 / 测试项兜底照旧命中，且不出兜底提示', () => {
    const { cells, issues } = run([
      recTable('YL_KZ_001', '指令正常功能测试', 'XQ_KZ'),
      recTable('YL_KZ_SU01_1', '指令正常功能测试', 'XQ_KZ_SU01'),
      recTable('YL_KZ2_001', '指令正常功能测试', 'XQ_KZ2', '指令管理')
    ])
    expect(cells.every(c => c[6] !== '')).toBe(true)
    expect(has(issues, 'TRACE_ALIGN_MISS')).toBe(false)
    expect(has(issues, 'TRACE_MATCH_LOOSE')).toBe(false)
    expect(has(issues, 'TRACE_MATCH_BY_SEG')).toBe(true)
    expect(has(issues, 'TRACE_MATCH_BY_ITEM')).toBe(true)
  })

  test('对不上的仍留空并告警（不猜）', () => {
    const { cells, issues } = run([recTable('YL_NOPE_009', '完全不同的用例', 'XQ_NOPE')])
    expect(cells[0][6]).toBe('')
    expect(has(issues, 'TRACE_ALIGN_MISS')).toBe(true)
    expect(has(issues, 'TRACE_MATCH_LOOSE')).toBe(false)
  })
})

describe('M25 工具二：范围标识（起~止）', () => {
  test('起头的标识走既有删段路线命中', () => {
    const { cells, issues } = run([recTable('YL_KZ_SU01_1 ~ YL_KZ_SU01_16', '指令正常功能测试', 'XQ_KZ_SU01')])
    expect(cells[0][6]).toBe('指令管理')
    expect(has(issues, 'TRACE_ALIGN_MISS')).toBe(false)
    expect(has(issues, 'TRACE_MATCH_BY_SEG')).toBe(true)
    expect(has(issues, 'TRACE_MATCH_LOOSE')).toBe(false)
  })

  test('全角波浪与短尾写法同样命中', () => {
    const { cells, issues } = run([recTable('YL_KZ_SU02_1～24', '指令异常功能测试', 'XQ_KZ_SU02')])
    expect(cells[0][6]).toBe('指令管理')
    expect(has(issues, 'TRACE_ALIGN_MISS')).toBe(false)
  })
})

describe('M25 工具二：兜底四层（既有路线全落空才走）', () => {
  const cases: Array<{ 写法: string; id: string; name: string; tid: string; want: string | null }> = [
    { 写法: '记录用 XQ_ 前缀', id: 'XQ_KZ_SU01_1', name: '指令正常功能测试', tid: 'XQ_KZ_SU01', want: 'YL_KZ_001' },
    { 写法: '标识无关 + 追踪项标识就是子项标识', id: 'YL_ZZ_OTHER_1', name: '随手写的名', tid: 'XQ_KZ_SU01', want: 'YL_KZ_001' },
    { 写法: '标识无关 + 追踪项标识子项级 + 同名', id: 'YL_ZZ_OTHER_1', name: '指令异常功能测试', tid: 'XQ_KZ_OTHER', want: 'YL_KZ_002' },
    { 写法: '单用例项 + 追踪项标识子项级 + 异名', id: 'YL_ZZ_OTHER_1', name: '随手写的名', tid: 'XQ_AC_SDJD_SUB', want: 'YL_AC_SDJD_001' },
    { 写法: '标识无关 + 无追踪 + 用例名唯一相等', id: 'YL_ZZ_OTHER_1', name: '指令导出功能测试', tid: '', want: 'YL_KZ_003' },
    { 写法: '标识无关 + 无追踪 + 少写「功能」', id: 'YL_ZZ_OTHER_1', name: '指令导出测试', tid: '', want: 'YL_KZ_003' },
    { 写法: '标识无关 + 无追踪 + 用例名带尾部序号', id: 'YL_ZZ_OTHER_1', name: '指令导出功能测试3', tid: '', want: 'YL_KZ_003' },
    { 写法: '名称是泛称 → 不猜', id: 'YL_ZZ_OTHER_1', name: '指令功能测试', tid: '', want: null },
    { 写法: '名称过短 → 不猜', id: 'YL_ZZ_OTHER_1', name: '导出', tid: '', want: null },
    { 写法: '标识、追踪、名称都无关 → 不猜', id: 'YL_ZZ_OTHER_1', name: '完全不同的用例', tid: '', want: null }
  ]
  for (const c of cases) {
    test(c.写法 + ' → ' + (c.want ?? '留空'), () => {
      const { cells, issues } = run([recTable(c.id, c.name, c.tid)])
      if (c.want === null) {
        expect(cells[0][6]).toBe('')
        expect(has(issues, 'TRACE_ALIGN_MISS')).toBe(true)
        expect(has(issues, 'TRACE_MATCH_LOOSE')).toBe(false)
        return
      }
      expect(cells[0][6]).not.toBe('')
      expect(has(issues, 'TRACE_ALIGN_MISS')).toBe(false)
      expect(looseMsg(issues)).toContain(c.want)
    })
  }

  test('同一批记录里既有路线与兜底并存：只对兜底的那几条出提示', () => {
    const { cells, issues } = run([
      recTable('YL_KZ_001', '指令正常功能测试', 'XQ_KZ'),
      recTable('YL_ZZ_OTHER_1', '指令导出测试', '')
    ])
    expect(cells.every(c => c[6] !== '')).toBe(true)
    expect(looseMsg(issues)).toContain('1 个用例')
    expect(looseMsg(issues)).toContain('YL_KZ_003')
  })
})

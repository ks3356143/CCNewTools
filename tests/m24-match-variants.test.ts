import { describe, test, expect } from 'bun:test'
import { buildDocx, itemTable, recordTable, DESC, METHOD, type Cell, type DocSpec } from './helpers/ooxml.ts'
import { extractOutline } from '../src/core/parse/outline.ts'
import { extractRecordCases } from '../src/core/parse/record.ts'
import { convertToTemplateData } from '../src/core/convert/index.ts'
import { matchRow, newMatchCursor, type MatchResult } from '../src/core/regress/build.ts'
import { matchCaseTitle } from '../src/core/parse/cases.ts'
import { buildConfData } from '../src/core/report/build.ts'
import { IssueCollector, DEFAULT_PARAMS } from '../src/core/domain.ts'

/**
 * M24 匹配写法矩阵（2026-12-26 用户「各种写法都要保障」）：
 * 一份大纲 + 一批写法各异的记录表，逐条断言落到哪个大纲用例（或不匹配）。
 * 覆盖：标识（尾号位数/分隔符/全角/零宽/范围/多一段子项号/前缀/类型码漂移）、追踪行（项级/子项级/空）、
 * 用例名（标点/尾部序号/通用词差异/互含/泛称）、多表对一子项、单用例测试项；歧义与泛称必须不匹配。
 */

const recTable = (caseId: string, caseName: string, traceItemId: string, traceName = '') => recordTable({ caseId, caseName, traceItemId, traceName, actual: '结果正确' })

function rowsOf(spec: DocSpec): ReturnType<typeof convertToTemplateData>['cases'] {
  return convertToTemplateData(extractOutline(buildDocx(spec), new IssueCollector()), DEFAULT_PARAMS).cases
}
function recOf(tables: Array<{ kind: 'tbl'; rows: Cell[][] }>): ReturnType<typeof extractRecordCases> {
  return extractRecordCases(buildDocx({ content: [{ kind: 'p', para: { text: '测试记录', heading: 1 } }, ...tables] }), new IssueCollector())
}

/** 三子项测试项：命令正常 / 命令异常 / 命令导出 */
const multiSpec = (): DocSpec => ({
  content: [
    { kind: 'p', para: { text: '测试项及方法', heading: 2, numId: 1, ilvl: 1 } },
    { kind: 'p', para: { text: '功能测试', heading: 4, numId: 1, ilvl: 3 } },
    { kind: 'p', para: { text: '命令管理', heading: 6, numId: 1, ilvl: 5 } },
    {
      kind: 'tbl',
      rows: itemTable('命令管理', 'XQ_KZ', [
        [{ text: '追踪关系' }, { text: '《某需求规格说明》3.1 命令管理' }],
        [{ text: '需求描述' }, { text: '命令管理需求描述。' }],
        [DESC, '1.命令正常功能测试（XQ_KZ_SU01）\n命令正常综述。\n2.命令异常功能测试（XQ_KZ_SU02）\n命令异常综述。\n3.命令导出功能测试（XQ_KZ_SU03）\n命令导出综述。'],
        [METHOD, '1.命令正常功能测试（XQ_KZ_SU01）\n1）执行正常操作，查看结果是否正确；\n2.命令异常功能测试（XQ_KZ_SU02）\n1）执行异常操作，查看结果是否正确；\n3.命令导出功能测试（XQ_KZ_SU03）\n1）执行导出操作，查看结果是否正确；']
      ])
    }
  ]
})

/** 单用例测试项（性能测试常见形态：只有一个大概描述） */
const singleSpec = (): DocSpec => ({
  content: [
    { kind: 'p', para: { text: '测试项及方法', heading: 2, numId: 1, ilvl: 1 } },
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

interface Variant {
  写法: string
  id: string
  name: string
  tid?: string
  tname?: string
  /** 期望落到的大纲用例标识；null = 必须不匹配 */
  want: string | null
  kind?: MatchResult['kind']
  route?: MatchResult['looseRoute']
}

const ZW = String.fromCharCode(0x200b)

const VARIANTS: Variant[] = [
  { 写法: '标识完全一致', id: 'YL_KZ_001', name: '命令正常功能测试', tid: 'XQ_KZ', want: 'YL_KZ_001', kind: 'exact' },
  { 写法: '一位尾号', id: 'YL_KZ_1', name: '命令正常功能测试', tid: 'XQ_KZ', want: 'YL_KZ_001', kind: 'base' },
  { 写法: '两位尾号', id: 'YL_KZ_01', name: '命令正常功能测试', tid: 'XQ_KZ', want: 'YL_KZ_001', kind: 'base' },
  { 写法: '小写加连字符', id: 'yl-kz-001', name: '命令正常功能测试', tid: 'XQ_KZ', want: 'YL_KZ_001', kind: 'exact' },
  { 写法: '全角字母数字下划线', id: 'ＹＬ＿ＫＺ＿００１', name: '命令正常功能测试', tid: 'XQ_KZ', want: 'YL_KZ_001', kind: 'exact' },
  { 写法: '零宽字符混在标识与用例名里', id: 'YL' + ZW + '_KZ_001', name: '命令' + ZW + '正常功能测试', tid: 'XQ_KZ', want: 'YL_KZ_001', kind: 'exact' },
  { 写法: '子项段+三位尾号', id: 'YL_KZ_SU01_001', name: '命令正常功能测试', tid: 'XQ_KZ_SU01', want: 'YL_KZ_001', kind: 'segdrop' },
  { 写法: '子项段+一位尾号', id: 'YL_KZ_SU01_1', name: '命令正常功能测试', tid: 'XQ_KZ_SU01', want: 'YL_KZ_001', kind: 'segdrop' },
  { 写法: '子项段+两位尾号', id: 'YL_KZ_SU01_16', name: '命令正常功能测试', tid: 'XQ_KZ_SU01', want: 'YL_KZ_001', kind: 'segdrop' },
  { 写法: '子项段用连字符', id: 'YL_KZ-SU01_1', name: '命令正常功能测试', tid: 'XQ_KZ-SU01', want: 'YL_KZ_001', kind: 'segdrop' },
  { 写法: '范围（起~止）', id: 'YL_KZ_SU01_1 ~ YL_KZ_SU01_16', name: '命令正常功能测试', tid: 'XQ_KZ_SU01', want: 'YL_KZ_001', kind: 'segdrop' },
  { 写法: '范围（起~短尾）', id: 'YL_KZ_SU01_1~16', name: '命令正常功能测试', tid: 'XQ_KZ_SU01', want: 'YL_KZ_001', kind: 'segdrop' },
  { 写法: '范围（全角波浪）', id: 'YL_KZ_SU01_1～16', name: '命令正常功能测试', tid: 'XQ_KZ_SU01', want: 'YL_KZ_001', kind: 'segdrop' },
  { 写法: '子项段与大纲不同+同名', id: 'YL_KZ_XN001_1', name: '命令正常功能测试', tid: 'XQ_KZ_XN001', want: 'YL_KZ_001', kind: 'segdrop' },
  { 写法: '子项段与大纲不同+异名（子项号序数）', id: 'YL_KZ_XN002_1', name: '随手写的名', tid: 'XQ_KZ_XN002', want: 'YL_KZ_002', kind: 'segdrop' },
  { 写法: '类型码漂移+追踪项名称', id: 'YL_KZ2_001', name: '命令正常功能测试', tid: 'XQ_KZ2', tname: '命令管理', want: 'YL_KZ_001', kind: 'item' },
  { 写法: '用例名带标点差异', id: 'YL_KZ_001', name: '命令正常功能测试（第一轮）', tid: 'XQ_KZ', want: 'YL_KZ_001', kind: 'exact' },
  { 写法: '记录用 XQ_ 前缀', id: 'XQ_KZ_SU01_1', name: '命令正常功能测试', tid: 'XQ_KZ_SU01', want: 'YL_KZ_001', kind: 'loose', route: 'idPrefix' },
  { 写法: '标识无关+追踪项标识就是子项标识', id: 'YL_ZZ_OTHER_1', name: '随手写的名', tid: 'XQ_KZ_SU01', want: 'YL_KZ_001', kind: 'loose', route: 'traceSub' },
  { 写法: '标识无关+追踪项标识子项级+同名', id: 'YL_ZZ_OTHER_1', name: '命令异常功能测试', tid: 'XQ_KZ_OTHER', want: 'YL_KZ_002', kind: 'loose', route: 'traceSub' },
  { 写法: '标识无关+无追踪+用例名唯一相等', id: 'YL_ZZ_OTHER_1', name: '命令导出功能测试', want: 'YL_KZ_003', kind: 'loose', route: 'name' },
  { 写法: '标识无关+无追踪+少写「功能」', id: 'YL_ZZ_OTHER_1', name: '命令导出测试', want: 'YL_KZ_003', kind: 'loose', route: 'core' },
  { 写法: '标识无关+无追踪+多写前缀', id: 'YL_ZZ_OTHER_1', name: 'KZ 命令导出功能测试', want: 'YL_KZ_003', kind: 'loose', route: 'core' },
  { 写法: '标识无关+无追踪+用例名带尾部序号', id: 'YL_ZZ_OTHER_1', name: '命令导出功能测试3', want: 'YL_KZ_003', kind: 'loose', route: 'core' },
  // —— 必须不匹配 ——
  { 写法: '名称是泛称（剥通用词后过短）', id: 'YL_ZZ_OTHER_1', name: '命令功能测试', want: null },
  { 写法: '名称过短', id: 'YL_ZZ_OTHER_1', name: '导出', want: null },
  { 写法: '标识、追踪、名称都无关', id: 'YL_ZZ_OTHER_1', name: '完全不同的用例', want: null }
]

/** 软件名段写法（2026-12-31 用户）：需求标识写 XQ+软件名+_项码（XQABC_DT），记录用例写 YL_项码（YL_DT）；
 *  子项号另起一段并带范围（需求 XQABC_SU_DEMO_SU01 ↔ 用例 YL_SU_DEMO_SU01-001~037） */
const softSpec = (): DocSpec => ({
  content: [
    { kind: 'p', para: { text: '测试项及方法', heading: 2, numId: 1, ilvl: 1 } },
    { kind: 'p', para: { text: '功能测试', heading: 4, numId: 1, ilvl: 3 } },
    {
      kind: 'tbl',
      rows: itemTable('数据校验', 'XQABC_DT', [
        [{ text: '追踪关系' }, { text: '隐含需求' }],
        [{ text: '需求描述' }, { text: '/' }],
        [DESC, '1.数据校验（XQABC_DT_DT01）\n数据校验综述。'],
        [METHOD, '1.数据校验（XQABC_DT_DT01）\n1）执行操作，查看结果是否正确；']
      ])
    },
    {
      kind: 'tbl',
      rows: itemTable('事件登记功能测试', 'XQABC_SU_DEMO', [
        [{ text: '追踪关系' }, { text: '隐含需求' }],
        [{ text: '需求描述' }, { text: '/' }],
        [DESC, '1.事件登记功能测试（XQABC_SU_DEMO_SU01）\n事件登记综述。'],
        [METHOD, '1.事件登记功能测试（XQABC_SU_DEMO_SU01）\n1）执行操作，查看结果是否正确；']
      ])
    }
  ]
})

describe('M24 软件名段写法（需求 XQABC_DT ↔ 用例 YL_DT）', () => {
  test('基线：大纲用例 YLABC_DT_001 / YLABC_SU_DEMO_001；子项标题（软件名粘在前缀后）能认出来', () => {
    expect(rowsOf(softSpec()).map(r => r.caseId)).toEqual(['YLABC_DT_001', 'YLABC_SU_DEMO_001'])
    expect(matchCaseTitle('1.配置文件数据校验（XQABC_DT_DT01）')).toEqual({ name: '配置文件数据校验', itemId: 'XQABC_DT_DT01' })
    expect(matchCaseTitle('1.事件登记功能测试（XQABC_SU_DEMO_SU01）')).toEqual({ name: '事件登记功能测试', itemId: 'XQABC_SU_DEMO_SU01' })
    expect(matchCaseTitle('1.命令正常功能测试（XQ_KZ_SU01）')).toEqual({ name: '命令正常功能测试', itemId: 'XQ_KZ_SU01' })
    expect(matchCaseTitle('验证配置文件数据的完整性和格式正确性。')).toBeNull()
  })

  test('记录 YL_DT（不带尾号）与 YL_DT-001 → 数据校验；YL_SU_DEMO_SU01-001~037 与 -002 → 事件登记（多一段子项号 + 范围）', () => {
    const rows = rowsOf(softSpec())
    const recs = recOf([
      recTable('YL_DT', '数据校验', ''),
      recTable('YL_DT-001', '数据校验', ''),
      recTable('YL_SU_DEMO_SU01-001~037', '事件登记功能测试', ''),
      recTable('YL_SU_DEMO_SU01-002', '事件登记功能测试', '')
    ])
    for (const rec of recs) {
      const m = matchRow(rows, rec)
      expect(m?.row.caseId).toBe(rec.caseId.startsWith('YL_DT') ? 'YLABC_DT_001' : 'YLABC_SU_DEMO_001')
      expect(m?.softName).toBe(true)
    }
  })

  test('不误伤：第一段不是 YL / XQ 的不认（YLXX_DT_001 对 YLABC_DT_001）', () => {
    const rows = rowsOf(softSpec())
    expect(matchRow(rows, recOf([recTable('YLXX_DT_001', '别的名字', '')])[0])).toBeNull()
  })

  test('端到端：两个测试项都脱离「未测试」；软件名段匹配不出提示（2026-12-31 用户：只有一位同事这样写，能识别就行）', () => {
    const outline = extractOutline(buildDocx(softSpec()), new IssueCollector())
    const recs = extractRecordCases(buildDocx({
      content: [
        { kind: 'p', para: { text: '测试记录', heading: 1 } },
        recTable('YL_DT', '数据校验', ''),
        recTable('YL_SU_DEMO_SU01-001~037', '事件登记功能测试', '')
      ]
    }), new IssueCollector())
    const data = buildConfData(outline, recs, [], DEFAULT_PARAMS)
    expect(data.stats.untested).toBe(0)
    expect(data.stats.firstPass).toBe(2)
    expect(data.issues.some(i => i.code === 'REPORT_SOFT_NAME')).toBe(false)
  })
})

describe('M24 匹配写法矩阵：三子项测试项', () => {
  const rows = rowsOf(multiSpec())

  test('大纲行基线：3 个子项 YL_KZ_001/002/003', () => {
    expect(rows.map(r => r.caseId)).toEqual(['YL_KZ_001', 'YL_KZ_002', 'YL_KZ_003'])
    expect(rows.map(r => r.mingcheng)).toEqual(['命令正常功能测试', '命令异常功能测试', '命令导出功能测试'])
  })

  for (const v of VARIANTS) {
    test(v.写法 + ' → ' + (v.want ?? '不匹配'), () => {
      const rec = recOf([recTable(v.id, v.name, v.tid ?? '', v.tname ?? '')])[0]
      const m = matchRow(rows, rec, newMatchCursor())
      if (v.want === null) {
        expect(m).toBeNull()
        return
      }
      expect(m).not.toBeNull()
      expect(m!.row.caseId).toBe(v.want)
      if (v.kind !== undefined) expect(m!.kind).toBe(v.kind)
      if (v.route !== undefined) expect(m!.looseRoute).toBe(v.route)
    })
  }

  test('多张表落到同一子项（一个子项多张用例表）', () => {
    const recs = recOf([
      recTable('YL_KZ_SU01_1', '命令正常功能测试', 'XQ_KZ_SU01'),
      recTable('YL_KZ_SU01_2', '命令正常功能测试', 'XQ_KZ_SU01'),
      recTable('YL_KZ_SU01_3 ~ YL_KZ_SU01_16', '命令正常功能测试', 'XQ_KZ_SU01')
    ])
    const cursor = newMatchCursor()
    expect(recs.map(r => matchRow(rows, r, cursor)?.row.caseId)).toEqual(['YL_KZ_001', 'YL_KZ_001', 'YL_KZ_001'])
  })

  test('名称在两个子项里都出现时不猜（歧义不匹配）', () => {
    const m = matchRow(rows, recOf([recTable('YL_ZZ_OTHER_1', '命令功能', '')])[0], newMatchCursor())
    expect(m).toBeNull()
  })

  test('标识、名称都空的记录表不构成用例（解析层就不收）', () => {
    expect(recOf([recTable('', '', '')])).toEqual([])
  })
})

describe('M24 匹配写法矩阵：单用例测试项', () => {
  const rows = rowsOf(singleSpec())

  test('基线：单个用例 YL_AC_SDJD_001', () => {
    expect(rows.map(r => r.caseId)).toEqual(['YL_AC_SDJD_001'])
  })

  const cases: Variant[] = [
    { 写法: '项基形+一位尾号+异名', id: 'YL_AC_SDJD_1', name: '随手写的名', tid: 'XQ_AC_SDJD', want: 'YL_AC_SDJD_001', kind: 'base' },
    { 写法: '项基形+子项段+一位尾号+异名', id: 'YL_AC_SDJD_XN001_1', name: '随手写的名', tid: 'XQ_AC_SDJD_XN001', want: 'YL_AC_SDJD_001', kind: 'segdrop' },
    { 写法: '标识无关+追踪项标识子项级+异名（单用例兜底）', id: 'YL_ZZ_OTHER_1', name: '随手写的名', tid: 'XQ_AC_SDJD_SUB', want: 'YL_AC_SDJD_001', kind: 'loose', route: 'traceSub' },
    { 写法: '标识无关+无追踪+少写「性能」', id: 'YL_ZZ_OTHER_1', name: 'PLJG 速度精度测试', want: 'YL_AC_SDJD_001', kind: 'loose', route: 'core' },
    { 写法: '标识无关+无追踪+名称完全无关（单用例也不猜）', id: 'YL_ZZ_OTHER_1', name: '完全不同的用例', want: null }
  ]
  for (const v of cases) {
    test(v.写法 + ' → ' + (v.want ?? '不匹配'), () => {
      const rec = recOf([recTable(v.id, v.name, v.tid ?? '', v.tname ?? '')])[0]
      const m = matchRow(rows, rec, newMatchCursor())
      if (v.want === null) {
        expect(m).toBeNull()
        return
      }
      expect(m).not.toBeNull()
      expect(m!.row.caseId).toBe(v.want)
      if (v.kind !== undefined) expect(m!.kind).toBe(v.kind)
      if (v.route !== undefined) expect(m!.looseRoute).toBe(v.route)
    })
  }
})

describe('M24 端到端：写法各异的记录都能让测试项脱离「未测试」', () => {
  test('一份记录里混用 6 种写法 → 未测试项 0；近似匹配要点名', () => {
    const outline = extractOutline(buildDocx(multiSpec()), new IssueCollector())
    const first = recOf([
      recTable('YL_KZ_SU01_1 ~ YL_KZ_SU01_16', '命令正常功能测试', 'XQ_KZ_SU01'),
      recTable('yl-kz-2', '命令异常功能测试', 'XQ_KZ'),
      recTable('YL_KZ_XN003_1', '命令导出功能测试', 'XQ_KZ_XN003')
    ])
    const data = buildConfData(outline, first, [], DEFAULT_PARAMS)
    expect(data.stats.untested).toBe(0)
    expect(data.rows[0].result.endsWith('经过测试，符合需求')).toBe(true)

    const loose = recOf([
      recTable('YL_ZZ_A_1', '命令正常测试', ''),
      recTable('YL_ZZ_B_1', '命令异常功能测试', ''),
      recTable('YL_ZZ_C_1', 'KZ 命令导出', '')
    ])
    const d2 = buildConfData(outline, loose, [], DEFAULT_PARAMS)
    expect(d2.stats.untested).toBe(0)
    expect(d2.issues.filter(i => i.code === 'REPORT_LOOSE_MATCH').length).toBe(2)
  })

  test('怎么都对不上的记录仍显示「未测试」，诊断面板点名同项记录', () => {
    const outline = extractOutline(buildDocx(multiSpec()), new IssueCollector())
    const first = recOf([recTable('YL_ZZ_OTHER_1', '完全不同的用例', 'XQ_KZ_SUB')])
    const data = buildConfData(outline, first, [], DEFAULT_PARAMS)
    expect(data.stats.untested).toBe(1)
    expect(data.rows[0].result.endsWith('未测试')).toBe(true)
    expect(data.untestedDiag[0].hints.some(h => h.includes('记录里挂在本项下的用例 1 个') && h.includes('YL_ZZ_OTHER_1'))).toBe(true)
  })
})

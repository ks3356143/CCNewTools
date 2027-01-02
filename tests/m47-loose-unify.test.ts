import { describe, test, expect } from 'bun:test'
import { looseMatch, baseId, matchRow, type LooseRow } from '../src/core/match/index.ts'
import type { CaseRow } from '../src/core/convert/rows.ts'
import type { RecordCase } from '../src/core/parse/record.ts'

/** M47 兜底匹配统一（2027-01-02）：追踪工具 alignLoose 与回归/报告 matchRow 共用 looseMatch，四层证据不变 */

const rows: Array<LooseRow & { id: number }> = [
  { id: 1, itemId: 'XQ_KZ_SU01', caseId: 'YL_KZ_001', caseName: '命令正常功能测试', itemItemId: 'XQ_KZ', itemName: '命令管理', chapter: '6.1' },
  { id: 2, itemId: '', caseId: 'YL_PZ_002', caseName: '命令异常功能测试', itemItemId: 'XQ_KZ', itemName: '命令管理', chapter: '6.1' },
  { id: 3, itemId: '', caseId: 'YL_AC_SDJD_001', caseName: 'PLJG 速度精度性能测试', itemItemId: 'XQ_AC_SDJD', itemName: 'PLJG 速度精度性能测试', chapter: '6.2' },
  { id: 4, itemId: '', caseId: 'YL_MM_001', caseName: '模板新增功能测试', itemItemId: 'XQ_MM', itemName: '模板管理', chapter: '6.3' },
  { id: 5, itemId: '', caseId: 'YL_MM_002', caseName: '模板删除功能测试', itemItemId: 'XQ_MM', itemName: '模板管理', chapter: '6.3' }
]
const toRow = (r: LooseRow & { id: number }): LooseRow => r

function loose(caseId: string, caseName: string, traceItemId = ''): { id: number; route: string; byName: boolean } | null {
  const hit = looseMatch(rows, toRow, { caseName: caseName, traceItemId: traceItemId }, baseId(caseId.replace(/\s+/g, '').toUpperCase()))
  return hit === null ? null : { id: hit.hit.id, route: hit.route, byName: hit.byName }
}

describe('M47 looseMatch 四层', () => {
  test('① 标识前缀不同（XQ_ / YL_ 视作同种）：硬键命中 byName=true', () => {
    expect(loose('XQ_KZ_SU01_1', '别名')).toEqual({ id: 1, route: 'idPrefix', byName: true })
  })

  test('① 基形单候选落位是猜测性：byName=false（调用方要点名告警）', () => {
    expect(loose('XQ_PZ_002', '随手写的名')).toEqual({ id: 2, route: 'idPrefix', byName: false })
  })

  test('① 基形多候选按用例名消歧；对不上不猜', () => {
    expect(loose('XQ_MM_001', '模板新增功能测试')).toEqual({ id: 4, route: 'idPrefix', byName: true })
    expect(loose('XQ_MM_001', '完全对不上')).toBeNull()
  })

  test('② 追踪项标识是子项级：同名落位 / 单用例项落位', () => {
    expect(loose('YL_ZZ_OTHER_1', '命令异常功能测试', 'XQ_KZ_OTHER')).toEqual({ id: 2, route: 'traceSub', byName: true })
    expect(loose('YL_ZZ_OTHER_1', '随手写的名', 'XQ_AC_SDJD_SUB')).toEqual({ id: 3, route: 'traceSub', byName: false })
  })

  test('③④ 用例名相等 → name；核心名（少写通用词/尾部序号）→ core；泛称与过短不猜', () => {
    expect(loose('YL_ZZ_OTHER_1', '命令异常功能测试')).toEqual({ id: 2, route: 'name', byName: true })
    expect(loose('YL_ZZ_OTHER_1', '命令异常测试')).toEqual({ id: 2, route: 'core', byName: true })
    expect(loose('YL_ZZ_OTHER_1', '命令功能测试')).toBeNull()
    expect(loose('YL_ZZ_OTHER_1', '导出')).toBeNull()
  })

  test('matchRow 经同一实现保持原有 byName 语义（回归/报告的 LOOSE_MATCH 告警口径不变）', () => {
    const rec = (caseId: string, caseName: string, traceItemId = ''): RecordCase => ({
      caseId, caseName, traceItemId, traceItemName: '', traceChapter: '', typeName: '', stepCount: 0,
      stepResults: [], stepExpects: [], stepActuals: [], executed: '', problemId: ''
    })
    const cases: CaseRow[] = rows.map(r => ({ ...r, mingcheng: r.caseName } as unknown as CaseRow))
    expect(matchRow(cases, rec('XQ_PZ_002', '随手写的名'))).toMatchObject({ kind: 'loose', looseRoute: 'idPrefix', byName: false })
    expect(matchRow(cases, rec('YL_ZZ_OTHER', '随手写的名', 'XQ_AC_SDJD_SUB'))).toMatchObject({ kind: 'loose', looseRoute: 'traceSub', byName: false })
    expect(matchRow(cases, rec('YL_ZZ_OTHER', '命令异常测试'))).toMatchObject({ kind: 'loose', looseRoute: 'core', byName: true })
  })
})

/**
 * 工具四「报告统计与需求符合性」核心（SRS/设计/14）：
 * 大纲 + 首轮测试记录 +（可选）回归测试记录 → 报告批注位置渲染数据。
 *  - 用例数口径 = 步骤行数；静态四类（文档审查/静态分析/代码审查/代码走查）不进动态统计与表38；
 *  - 问题数 = 首轮不通过步骤行数（等级按「一般问题」、类型按「其他问题」默认归类并告警）；
 *  - 表26 按动态类型逐行统计 + 小计；表33/34 按默认归类填数；
 *  - 表38 = 需求符合性对照：列3 需求描述精简见 trim.ts，列4 证明文字见 proof.ts。
 */
import type { ParsedOutline, GlobalParams, Issue, TestItem } from '../domain.ts'
import { IssueCollector, STATIC_TYPES } from '../domain.ts'
import { convertToTemplateData } from '../convert/index.ts'
import type { CaseRow } from '../convert/rows.ts'
import type { RecordCase } from '../parse/record.ts'
import { FAIL_RE, matchRow, newMatchCursor, rowKeyOf, segDropVariants, softNameHit, nameHit, normId, normText, baseId, expandRangeIds } from '../regress/build.ts'
import { metricOf, stripEnumMarks, stripRefPrefix, isEmptyDesc, type DescMode } from './trim.ts'
import { proofText, shortSubName, subItemSummary, type ProofMode } from './proof.ts'

/** 图片引用识别（2026-11-24 用户反馈"大纲/记录常引用如图，报告无图导致文字不符合逻辑"）：
 *  如图 / 见图 / 下图 / 示图 / 截图 / 图+编号（图3-1、（图2）） */
const FIG_RE = /如图|见图|下图|示图|截图|图\s*[\d（(]/

/** 表38 一行 */
export interface ConfRow {
  no: number
  /** 行键（测试项标识 + 章节号，撞键时加序号）：人工编辑按它挂载，跨轮次稳定 */
  key: string
  /** 功能性能指标来源：大纲「追踪关系」格原文 */
  source: string
  /** 功能性能指标：大纲「需求描述」格原文（过长截断） */
  metric: string
  /** 测评结果及符合情况：首轮通过的记录文字；首轮有不通过 → 「经过测试符合要求」 */
  result: string
}

/** 表26 一行（动态测试类型；用例数 = 步骤行数） */
export interface T26Row {
  t26Type: string
  t26Total: number
  t26Exec: number
  t26Unexec: number
  t26Pass: number
  t26Fail: number
}

/** 结果页统计数目文字展示（用户拍板"统计不仅生成文档，结果页面还要有数目文字"） */
export interface ConfStats {
  /** 大纲测试项（需求条目）数 = 表38 行数 */
  items: number
  /** 大纲用例表数与步骤行数（步骤行 = 用例） */
  outlineCases: number
  outlineSteps: number
  recordCases: number
  /** 首轮执行/不通过步骤行数 */
  executedSteps: number
  failedSteps: number
  /** 回归记录用例表数（0 = 未上传）与回归归零/遗留步骤数 */
  regCases: number
  regZero: number
  regLeft: number
  /** 表38 判定（按需求项） */
  firstPass: number
  regPass: number
  firstFail: number
  regFail: number
  untested: number
}

/** 未测试项诊断：为什么这个测试项没匹配上记录（2026-12-25 用户内网实测「有结果却显示未测试」、内容无法外发） */
export interface UntestedDiag {
  /** 表38 行号 */
  no: number
  /** 测试项名称 */
  name: string
  /** 大纲用例（标识 + 名称） */
  cases: string[]
  /** 记录侧最接近的候选与差异 */
  hints: string[]
}

/** 大模型生成列4 的依据材料（2026-12-30 用户口径：依据大纲测试项表格、测试记录和回归记录，先对应再精炼） */
export interface ConfEvidence {
  /** 大纲测试项表格原文；reqEmpty = 需求描述为空（「/」「--」），列3 由测试子项内容总结 */
  item: { name: string; itemId: string; typeName: string; trace: string; reqDesc: string; desc: string; method: string; criteria: string; trimmed: boolean; reqEmpty?: boolean }
  /** 各子项的记录证据（没匹配到记录的子项 expects / actuals 为空）；reg = 回归记录，有才有 */
  cases: Array<{ name: string; caseId: string; expects: string[]; actuals: string[]; fail: number; reg?: { expects: string[]; actuals: string[]; fail: number } }>
}

export interface ConfData {
  rows: ConfRow[]
  /** 行键 → 依据材料（只给大模型用，不进报告产物） */
  evidence: Map<string, ConfEvidence>
  /** 功能性能展示（2027-01-01）：大纲里的功能测试项与「性能指标列表」，渲染在表38 之前的两张小表 */
  fpFuncRows: Array<{ fpNo: string; fpName: string; fpNote: string }>
  fpPerfRows: Array<{ ppNo: string; ppText: string; ppSource: string }>
  t26Rows: T26Row[]
  /** 未测试项逐项诊断（结果页展示） */
  untestedDiag: UntestedDiag[]
  /** 段落统计与表33/34 单元格变量（docxtemplater 直接取值） */
  vars: Record<string, string | number>
  stats: ConfStats
  issues: Issue[]
}

/** 测试项键：标识 + 章节号双键（与工具三撞号处理同约定） */
const keyOf = (itemId: string, chapter: string): string => itemId + '\0' + chapter

/** 一轮记录按容差匹配挂到大纲转换行：按测试项聚合判定 + 按类型聚步骤数 */
interface RoundAgg {
  /** 项键 → 未通过用例 caseId 集合（用例=步骤行，未通过步骤行数另计） */
  failedCases: Map<string, Set<string>>
  passedCases: Map<string, Set<string>>
  /** 未通过步骤行数（按类型分桶） */
  failStepsByType: Map<string, number>
  /** 执行步骤行数（按类型分桶；「通过与否」列非空即执行） */
  execStepsByType: Map<string, number>
  /** 通过步骤行数（按类型分桶） */
  passStepsByType: Map<string, number>
  /** 「测试项 + 用例」→ 该子项的记录证据（执行/不通过步数 + 步骤期望 + 实测结果；列4 证明要点用）。
   *  键带测试项：撞号大纲（不同章节同 itemId → 同 caseId）下证据不串项 */
  caseRecs: Map<string, { exec: number; fail: number; expects: string[]; actuals: string[] }>
  /** 「测试项 + 用例」→ 首轮不通过步骤行数（归零/遗留按步骤行口径算，与问题数 N 同单位） */
  failStepsByCase: Map<string, number>
  matched: number
  /** 记录表序号 → 匹配到的大纲用例行（未匹配项诊断用：候选记录是否已挂到别处） */
  rowOfRec: Map<number, CaseRow>
}

/** 一轮记录按容差匹配挂到大纲转换行：按测试项聚合判定 + 按类型聚步骤数。
 *  智能漂移消歧（2026-11-22 用户"把程序做智能点"）：记录表标识配到的项名与记录追踪名对不上、
 *  而按「追踪项名 + 用例名」能唯一锁定另一行时，重定位过去并出告警——大纲改版改名/改号的形态。 */
function aggregate(
  rows: CaseRow[],
  records: RecordCase[],
  itemByKey: Map<string, ParsedOutline['items'][number]>,
  issues: IssueCollector
): RoundAgg {
  const agg: RoundAgg = {
    failedCases: new Map(), passedCases: new Map(),
    failStepsByType: new Map(), execStepsByType: new Map(), passStepsByType: new Map(),
    caseRecs: new Map(), failStepsByCase: new Map(), matched: 0, rowOfRec: new Map()
  }
  const cursor = newMatchCursor()
  let recIdx = -1
  /** 主匹配已证明的「项键\u0001caseId」集合：范围补充不得覆盖或抢走精确匹配 */
  const primaryProven = new Set<string>()
  /** 有效判定且可展开出多个标识的范围记录，留待主循环结束后补充覆盖范围内未单独出表的子项 */
  const rangeRecs: Array<{ rec: RecordCase; ids: string[]; startCaseId: string }> = []
  /** 按用例名重定位的记录表：同一「原行 → 目标行」合并成一条提示（2026-12-26 内网实测：同一现象逐表刷屏） */
  const relocByCase = new Map<string, { from: CaseRow; to: CaseRow; ids: string[] }>()
  for (const rec of records) {
    recIdx++
    const overflowBefore = cursor.overflow.length
    let m = matchRow(rows, rec, cursor)
    const rangeIds = expandRangeIds(rec.caseId)
    // 范围写法起头落空时，依次用展开出的其余标识重试主匹配（尽量识别，不猜模糊规则）
    if (m === null && rangeIds !== null) {
      for (const altId of rangeIds.slice(1)) {
        const ovAlt = cursor.overflow.length
        const mAlt = matchRow(rows, { ...rec, caseId: altId }, cursor)
        if (mAlt !== null) {
          m = mAlt
          issues.info('REPORT_RANGE_MATCH', '记录表范围标识「' + rec.caseId + '」起头未命中，已按范围内标识「' + altId + '」匹配到子项「' + mAlt.row.mingcheng + '」（' + mAlt.row.caseId + '），请人工核对', rec.caseName)
          break
        }
        if (cursor.overflow.length > ovAlt) break
      }
    }
    if (m === null) {
      if (cursor.overflow.length > overflowBefore) {
        issues.warning('REPORT_ALIGN_DUP_OVERFLOW', '记录表 ' + rec.caseId + '（' + rec.caseName + '）的标识在大纲中重复且候选已用完，未匹配，对应测试项将显示「未测试」，请人工补齐', rec.caseName)
      }
      continue
    }
    let row = m.row
    let relocated = false
    // 用例级改版漂移（2026-12-25 输出审查发现）：标识配到的子项名与记录用例名对不上，而同一测试项内按用例名
    // 能唯一锁定另一行 → 重定位过去并出告警（真实文档里记录 YL_SU_ZLMB_014「指令导出」原本挂在大纲「指令复制新增」上，证据错位）
    if (rec.caseName.trim() !== '' && row.mingcheng.replace(/\s+/g, '') !== rec.caseName.replace(/\s+/g, '')) {
      const byName = rows.filter(r =>
        r.itemItemId === row.itemItemId && r.chapter === row.chapter &&
        r.mingcheng.replace(/\s+/g, '') === rec.caseName.replace(/\s+/g, ''))
      if (byName.length === 1 && byName[0] !== row) {
        const k = rowKeyOf(row) + '>' + rowKeyOf(byName[0])
        const g = relocByCase.get(k)
        if (g === undefined) relocByCase.set(k, { from: row, to: byName[0], ids: [rec.caseId] })
        else g.ids.push(rec.caseId)
        row = byName[0]
        relocated = true
      }
    }
    if (rec.traceItemName !== '') {
      const matchedItem = itemByKey.get(keyOf(m.row.itemItemId, m.row.chapter))
      // 标识配到的项与追踪名不符 → 全大纲找「项名=追踪名 且 用例名=记录用例名」的唯一行，重定位
      if (matchedItem !== undefined && !nameHit(matchedItem.name, rec.traceItemName)) {
        const cands = rows.filter(r => {
          if (r.mingcheng.replace(/\s+/g, '') !== rec.caseName.replace(/\s+/g, '')) return false
          const it = itemByKey.get(keyOf(r.itemItemId, r.chapter))
          return it !== undefined && nameHit(it.name, rec.traceItemName)
        })
        if (cands.length === 1) {
          const toItem = itemByKey.get(keyOf(cands[0].itemItemId, cands[0].chapter))!
          issues.info('REPORT_MATCH_BY_NAME',
            '记录表 ' + rec.caseId + '（' + rec.caseName + '）标识指向测试项「' + matchedItem.name + '」但追踪名为「' + rec.traceItemName +
            '」，已按追踪名+用例名重定位到「' + toItem.name + '」（' + cands[0].caseId + '）——大纲可能改版改号，请人工核对')
          row = cands[0]
          relocated = true
        }
      }
    }
    // 撞号消歧回退（2026-11-24 同事反馈排查出的静默盲区）：名称对不上且未重定位 → 结果记到回退行头上，
    // 被挤掉的那个项会凭空「未测试」，必须点名请人工核对（工具三 REGRESS_DUP_CASEID 的对等口径）
    if (!relocated && m.baseCount > 1 && !m.byName) {
      if (m.kind === 'segdrop') {
        // 段级对齐的猜测性落位（子项号序数或回退首个）点名请核对
        issues.warning(
          'REPORT_SEG_MATCH',
          '记录表 ' + rec.caseId + '（' + rec.caseName + '）比大纲用例标识多一段子项号「' + (m.segNote ?? '') + '」且用例名称对不上，已按' +
            (m.segOrdinal !== undefined ? '子项号序数对应到该测试项第 ' + m.segOrdinal + ' 个用例' : '第一个匹配') +
            '（' + row.caseId + '）处理，请人工核对',
          rec.caseName
        )
      } else if (m.kind === 'item' && m.itemRoute === 'ord') {
        // 测试项名称兜底的序数落位是猜测性，点名请核对；名称/剥序号名命中是强证据不点名
        issues.warning(
          'REPORT_ITEM_MATCH',
          '记录表 ' + rec.caseId + '（' + rec.caseName + '）的标识类型码与大纲不同，已按追踪行测试项「' + rec.traceItemName +
            '」的子项号序数对应到该测试项第 ' + m.itemOrdinal + ' 个用例（' + row.caseId + '），请人工核对',
          rec.caseName
        )
      } else {
        // CaseRow.itemName 是挂载标题而非表内项名（真实大纲恰好同名，合成夹具才见分野）——取解析层项名最准
        const firstName = itemByKey.get(keyOf(m.row.itemItemId, m.row.chapter))?.name ?? m.row.itemName
        issues.warning('REPORT_DUP_CASEID',
          '记录表 ' + rec.caseId + '（' + rec.caseName + '）的标识在大纲中有 ' + m.baseCount + ' 行且用例名称对不上，已按出现顺序配对到（' + firstName + '），请人工核对章节归属——其余同标识测试项可能因此显示「未测试」',
          rec.caseName)
      }
    }
    if (m.kind === 'loose' && !relocated && (m.looseRoute === 'core' || (m.looseRoute === 'traceSub' && !m.byName))) {
      issues.warning('REPORT_LOOSE_MATCH',
        '记录表 ' + rec.caseId + '（' + rec.caseName + '）的标识与大纲对不上，已按' + (m.looseRoute === 'core' ? '用例名近似' : '追踪项标识') +
        '匹配到「' + row.mingcheng + '」（' + row.caseId + '），请人工核对', rec.caseName)
    }
    agg.matched++
    agg.rowOfRec.set(recIdx, row)
    if (m.near && m.softName !== true) {
      issues.info('REPORT_ID_NEAR', '记录表 ' + rec.caseId + '（' + rec.caseName + '）的标识与大纲「' + (m.nearOf ?? row.caseId) + '」只差子项号段的字母（记录少写），已按近似匹配，请人工核对', rec.caseName)
    }
    // 异常处理（2026-12-26 复查）：整表没有判定、或执行状态不是「已执行」的记录不能算通过——
    // 以前会静默计入通过，报告里凭空多出「符合需求」。这类表只登记已匹配，不计入判定，并点名请人工核对
    const noResult = rec.stepResults.every(s => s.trim() === '')
    const notExecuted = rec.executed.trim() !== '' && !rec.executed.includes('已执行')
    if (noResult || notExecuted) {
      issues.warning('REPORT_REC_NO_RESULT',
        '记录表 ' + rec.caseId + '（' + rec.caseName + '）' + (noResult ? '未识别到「通过与否」判定' + (rec.resultNote ? '：' + rec.resultNote : '') : '执行状态为「' + rec.executed + '」') +
        '，不计入通过/不通过，请人工核对', rec.caseName)
      continue
    }
    const key = keyOf(row.itemItemId, row.chapter)
    const failed = rec.stepResults.some(s => FAIL_RE.test(s))
    const bucket = failed ? agg.failedCases : agg.passedCases
    if (!bucket.has(key)) bucket.set(key, new Set())
    bucket.get(key)!.add(row.caseId)
    primaryProven.add(key + '\u0001' + row.caseId)
    if (rangeIds !== null) rangeRecs.push({ rec, ids: rangeIds, startCaseId: row.caseId })
    // 步骤行口径：非空判定 = 执行；未通过判定 = 不通过用例
    const exec = rec.stepResults.filter(s => s.trim() !== '').length
    const fail = rec.stepResults.filter(s => FAIL_RE.test(s)).length
    const type = row.typeName
    agg.execStepsByType.set(type, (agg.execStepsByType.get(type) ?? 0) + exec)
    agg.failStepsByType.set(type, (agg.failStepsByType.get(type) ?? 0) + fail)
    agg.passStepsByType.set(type, (agg.passStepsByType.get(type) ?? 0) + (exec - fail))
    // 每子项证据：执行/不通过步数 + 步骤期望（列4 证明要点用）
    const ck = key + '\u0001' + row.caseId
    if (fail > 0) agg.failStepsByCase.set(ck, (agg.failStepsByCase.get(ck) ?? 0) + fail)
    if (exec > 0) {
      const expects = rec.stepExpects.map(s => s.trim()).filter(s => s !== '')
      const actuals = rec.stepActuals.map(s => s.trim()).filter(s => s !== '')
      const prev = agg.caseRecs.get(ck)
      if (prev === undefined) {
        agg.caseRecs.set(ck, { exec, fail, expects, actuals })
      } else {
        prev.exec += exec
        prev.fail += fail
        for (const e of expects) if (!prev.expects.includes(e)) prev.expects.push(e)
        for (const a of actuals) if (!prev.actuals.includes(a)) prev.actuals.push(a)
      }
    }
  }
  // —— 范围记录补充识别（2026-12-28 用户「范围标识目标就是尽量能识别」）：记录标识写 A_001～A_016 时，
  //  除主匹配落点外，范围内展开后精确等于大纲 caseId 且尚无专属记录证明的子项，共享该记录的判定与列4 证明素材。
  //  只补大纲侧覆盖与证据，不重复累加执行/不通过步骤行（一张范围表不能算成 16 张表的执行量），也不抢精确匹配。
  if (rangeRecs.length > 0) {
    const byNormId = new Map<string, CaseRow[]>()
    for (const r of rows) {
      const k = normId(r.caseId)
      const list = byNormId.get(k) ?? []
      list.push(r)
      byNormId.set(k, list)
    }
    const extraProven = new Set<string>()
    const examples: string[] = []
    let covered = 0
    for (const { rec, ids } of rangeRecs) {
      const failed = rec.stepResults.some(s => FAIL_RE.test(s))
      const exec = rec.stepResults.filter(s => s.trim() !== '').length
      const expects = rec.stepExpects.map(s => s.trim()).filter(s => s !== '')
      const actuals = rec.stepActuals.map(s => s.trim()).filter(s => s !== '')
      for (const id of ids) {
        const hit = byNormId.get(id)
        if (hit === undefined || hit.length !== 1) continue
        const er = hit[0]
        const k = keyOf(er.itemItemId, er.chapter)
        const ck = k + '\u0001' + er.caseId
        if (primaryProven.has(ck) || extraProven.has(ck)) continue
        extraProven.add(ck)
        const bucket = failed ? agg.failedCases : agg.passedCases
        if (!bucket.has(k)) bucket.set(k, new Set())
        bucket.get(k)!.add(er.caseId)
        if (exec > 0) {
          const prev = agg.caseRecs.get(ck)
          if (prev === undefined) agg.caseRecs.set(ck, { exec, fail: rec.stepResults.filter(s => FAIL_RE.test(s)).length, expects: [...expects], actuals: [...actuals] })
          else {
            for (const e of expects) if (!prev.expects.includes(e)) prev.expects.push(e)
            for (const a of actuals) if (!prev.actuals.includes(a)) prev.actuals.push(a)
          }
        }
        covered++
        if (examples.length < 5) examples.push(rec.caseId + '→' + er.caseId)
      }
    }
    if (covered > 0) {
      issues.info('REPORT_RANGE_COVER',
        '范围写法标识的记录额外覆盖到 ' + covered + ' 个未单独出表的大纲子项（如 ' + examples.join('；') + (covered > examples.length ? ' 等' : '') +
        '），其列4 证明与判定已关联该记录（执行步骤统计仍按记录表实表计算未重复累加），请人工核对范围对应关系')
    }
  }
  for (const g of relocByCase.values()) {
    const list = g.ids.length > 3 ? g.ids.slice(0, 3).join('、') + ' 等 ' + g.ids.length + ' 张' : g.ids.join('、')
    issues.info('REPORT_MATCH_BY_CASE_NAME',
      '记录表 ' + list + '（用例名「' + g.to.mingcheng + '」）的标识指向子项「' + g.from.mingcheng + '」但用例名对不上，已按用例名重定位到「' +
      g.to.mingcheng + '」（' + g.to.caseId + '）——大纲可能改版改号，请人工核对', g.to.mingcheng)
  }
  if (cursor.dups.size > 0) {
    issues.warning(
      'REPORT_ALIGN_DUP',
      '大纲里有 ' + cursor.dups.size + ' 个用例标识重复（如「' + [...cursor.dups][0] + '」），已按出现顺序配对，请人工核对',
      '用例标识'
    )
  }
  return agg
}


/** 未测试项诊断：逐个大纲用例找记录里同名 / 同基形的候选，说明差在哪（标识尾号、多一段、类型码、追踪项）以及候选是否已挂到别处 */
function diagnoseUntested(it: TestItem, myRows: CaseRow[], records: RecordCase[], agg: RoundAgg): { cases: string[]; hints: string[] } {
  const clean = normText
  /** 用例名是否同一个：归一后相等或互含（≥4 字）；一个带「异常」一个不带的不算 */
  const sameName = (a: string, b: string): boolean => {
    const x = clean(a)
    const y = clean(b)
    if (x === y) return true
    if (x.length < 4 || y.length < 4) return false
    if (x.includes('异常') !== y.includes('异常')) return false
    return x.includes(y) || y.includes(x)
  }
  const norm = normId
  const base = (id: string): string => baseId(normId(id))
  const where = (i: number): string => {
    const row = agg.rowOfRec.get(i)
    return row === undefined ? '该记录未匹配' : '该记录已匹配到「' + row.mingcheng + '」（' + row.caseId + '）'
  }
  const hints: string[] = []
  const add = (h: string): void => { if (hints.length < 9 && !hints.includes(h)) hints.push(h) }
  if (records.length === 0) add('记录文档没有解析出任何用例表')
  if (myRows.length === 0) add('大纲里该测试项没有用例行')
  for (const r of myRows) {
    const all = records.map((rec, i) => ({ rec, i }))
    const byName = all.filter(x => sameName(x.rec.caseName, r.mingcheng))
    for (const { rec, i } of byName.slice(0, 2)) {
      let diff: string
      if (norm(rec.caseId) === norm(r.caseId)) diff = '标识相同'
      else if (base(rec.caseId) === base(r.caseId)) diff = '标识尾号不同（记录 ' + rec.caseId + ' / 大纲 ' + r.caseId + '）'
      else {
        const extra = segDropVariants(base(rec.caseId)).find(v => v.variant === base(r.caseId))
        diff = extra !== undefined
          ? '记录标识比大纲多一段「' + extra.dropped + '」（记录 ' + rec.caseId + ' / 大纲 ' + r.caseId + '）'
          : '标识不同（记录 ' + rec.caseId + ' / 大纲 ' + r.caseId + '）'
      }
      add('大纲用例「' + r.mingcheng + '」：记录里有同名用例，' + diff + '；记录追踪项「' + (rec.traceItemName || '空') + '」（' + (rec.traceItemId || '空') + '），' + where(i))
    }
    if (byName.length > 0) continue
    const sameBase = all.filter(x => base(x.rec.caseId) === base(r.caseId) || segDropVariants(base(x.rec.caseId)).some(v => v.variant === base(r.caseId) || (v.index > 0 && softNameHit(v.variant, base(r.caseId)))) || softNameHit(base(x.rec.caseId), base(r.caseId)))
    for (const { rec, i } of sameBase.slice(0, 2)) {
      add('大纲用例「' + r.mingcheng + '」（' + r.caseId + '）：记录里有同基形用例 ' + rec.caseId + '「' + rec.caseName + '」，但用例名不同，' + where(i))
    }
    if (sameBase.length === 0) add('大纲用例「' + r.mingcheng + '」（' + r.caseId + '）：记录里没有同名或同基形的用例')
  }
  const sameItem = records.filter(rec => rec.traceItemName !== '' && clean(rec.traceItemName) === clean(it.name) && norm(rec.traceItemId) !== norm(it.itemId))
  if (sameItem.length > 0) {
    add('记录里有测试项名相同的用例 ' + sameItem.length + ' 个（追踪项标识 ' + [...new Set(sameItem.map(rec => rec.traceItemId || '空'))].slice(0, 3).join('、') + '，大纲为 ' + it.itemId + '）')
  }
  // 记录里挂在本测试项下的用例（标识或追踪项标识以本项标识开头）：区分「没记录」与「写法不同对不上」
  const itemBase = 'YL_' + norm(it.itemId).replace(/^XQ_/, '')
  const traceBase = norm(it.itemId)
  const inItem = records.filter(rec => {
    const rb = base(rec.caseId)
    return rb === itemBase || rb.startsWith(itemBase + '_') || norm(rec.traceItemId) === traceBase || norm(rec.traceItemId).startsWith(traceBase + '_')
  })
  if (inItem.length > 0) {
    add('记录里挂在本项下的用例 ' + inItem.length + ' 个：' + inItem.slice(0, 4).map(rec => rec.caseId + '「' + rec.caseName + '」').join('；') + (inItem.length > 4 ? ' …' : ''))
  }
  return { cases: myRows.map(r => r.caseId + ' ' + r.mingcheng), hints }
}

/** 表34 的左侧固定类型列（2026-12-29 用户口径：文档审查/静态分析/代码审查/动态测试，动态测试列汇总全部动态类型；
 *  模板底部为各列合计行、无总计列；没有对应列的类型（代码走查）计入右侧归零/遗留列并告警） */
const T34_COLS = ['文档审查', '静态分析', '代码审查', '动态测试']

export function buildConfData(parsed: ParsedOutline, first: RecordCase[], reg: RecordCase[], params: GlobalParams, descMode: DescMode = 'brief', proofMode: ProofMode = 'lines'): ConfData {
  const issues = new IssueCollector()
  const rows = convertToTemplateData(parsed, params).cases
  const itemByKey = new Map<string, ParsedOutline['items'][number]>()
  for (const it of parsed.items) {
    const k = keyOf(it.itemId, it.chapter)
    if (itemByKey.has(k)) {
      issues.warning('REPORT_ITEM_KEY_DUP', '大纲里测试项标识 ' + it.itemId + ' 在章节 ' + (it.chapter || '（无章节号）') + ' 下重复出现，报告按最后一个取项名，请人工核对', it.name)
    }
    itemByKey.set(k, it)
  }
  // 记录覆盖率防线（2026-11-24 同事反馈排查出的盲区）：记录表被解析层漏识别时完全静默，
  // 只有表数差能显性提示——对应项会显示「未测试」，请用户核对记录是否完整
  if (first.length < rows.length) {
    issues.info('REPORT_COVERAGE',
      '大纲共 ' + rows.length + ' 个用例，记录只有 ' + first.length + ' 张用例表，可能有用例未执行、未记录或记录表未被识别——对应测试项将显示「未测试」，请核对记录是否完整')
  }
  const f = aggregate(rows, first, itemByKey, issues)
  const g = reg.length > 0 ? aggregate(rows, reg, itemByKey, issues) : null

  const rowsOfKey = new Map<string, CaseRow[]>()
  /** 类型出现序 + 每类型设计步骤行数（大纲侧） */
  const typeOrder: string[] = []
  const designedStepsByType = new Map<string, number>()
  let outlineSteps = 0
  for (const r of rows) {
    const k = keyOf(r.itemItemId, r.chapter)
    if (!rowsOfKey.has(k)) rowsOfKey.set(k, [])
    rowsOfKey.get(k)!.push(r)
    if (!designedStepsByType.has(r.typeName)) { designedStepsByType.set(r.typeName, 0); typeOrder.push(r.typeName) }
    designedStepsByType.set(r.typeName, designedStepsByType.get(r.typeName)! + r.steps.length)
    outlineSteps += r.steps.length
  }
  const dynamicTypes = typeOrder.filter(t => !STATIC_TYPES.has(t))

  // —— 表26：动态类型逐行（设计步骤行 vs 首轮执行/通过/未通过步骤行）——
  const t26Rows: T26Row[] = dynamicTypes.map(t => {
    const total = designedStepsByType.get(t) ?? 0
    const exec = f.execStepsByType.get(t) ?? 0
    const fail = f.failStepsByType.get(t) ?? 0
    // 记录步骤多于大纲是常态（大纲是指导，2026-12-29 用户口径）：未执行钳到 0，不提示
    return { t26Type: t, t26Total: total, t26Exec: exec, t26Unexec: Math.max(0, total - exec), t26Pass: (f.passStepsByType.get(t) ?? 0), t26Fail: fail }
  })
  const t26S = t26Rows.reduce((a, r) => ({
    total: a.total + r.t26Total, exec: a.exec + r.t26Exec, unexec: a.unexec + r.t26Unexec,
    pass: a.pass + r.t26Pass, fail: a.fail + r.t26Fail
  }), { total: 0, exec: 0, unexec: 0, pass: 0, fail: 0 })

  // —— 问题口径（2026-11-22 拍板）：按首轮不通过统计，用例 = 步骤行 ——
  const N = [...f.failStepsByType.values()].reduce((a, b) => a + b, 0)
  // 归零/遗留：回归记录里这些用例通过 → 归零；未上传回归 → 全部遗留待人工核验
  // （2026-12-26 复查：以前按「用例数」累加，与 N 的步骤行口径不同单位——一个用例 3 个不通过步骤、
  //  回归后通过会算成归零 1、遗留 2；改为按该用例的首轮不通过步数累加）
  let regZero = 0
  if (g !== null) {
    for (const [ck, steps] of f.failStepsByCase) {
      const at = ck.indexOf('\u0001')
      const key = ck.slice(0, at)
      const id = ck.slice(at + 1)
      const gPassed = g.passedCases.get(key) ?? new Set<string>()
      const gFailed = g.failedCases.get(key) ?? new Set<string>()
      if (gPassed.has(id) && !gFailed.has(id)) regZero += steps
    }
  }
  const regLeft = N - regZero

  // —— 表33（等级×问题类型交叉）：等级/类型无字段，按默认归类并告警 ——
  // 等级全计入「一般问题」（样例报告惯例"均为一般问题"）、类型全计入「其他问题」
  const q33: Record<string, number> = {}
  const LEVELS = ['Major', 'Severe', 'General', 'Suggest'] as const
  const TYPE_COLS33 = ['Req', 'Design', 'Doc', 'Code', 'Data', 'Other'] as const
  for (const lv of LEVELS) {
    for (const c of TYPE_COLS33) q33['q33' + lv + c] = 0
    q33['q33' + lv + 'Zero'] = 0
    q33['q33' + lv + 'Left'] = 0
  }
  for (const c of TYPE_COLS33) q33['q33Sum' + c] = 0
  q33.q33SumZero = 0
  q33.q33SumLeft = 0
  if (N > 0) {
    q33.q33GeneralOther = N
    q33.q33GeneralZero = regZero
    q33.q33GeneralLeft = regLeft
    q33.q33SumOther = N
    q33.q33SumZero = regZero
    q33.q33SumLeft = regLeft
  }

  // —— 表34（等级×测试类型交叉）：固定四类型列，其余类型只进总计并告警 ——
  const q34: Record<string, number> = {}
  const T34_KEYS = ['Doc', 'Func', 'Perf', 'Hmi'] as const
  for (const lv of LEVELS) {
    for (const c of T34_KEYS) q34['q34' + lv + c] = 0
    q34['q34' + lv + 'Zero'] = 0
    q34['q34' + lv + 'Left'] = 0
  }
  for (const c of T34_KEYS) q34['q34Sum' + c] = 0
  q34.q34SumZero = 0
  q34.q34SumLeft = 0
  if (N > 0) {
    const unmatched34: string[] = []
    for (const [type, n] of f.failStepsByType) {
      if (n === 0) continue
      const idx = STATIC_TYPES.has(type) ? T34_COLS.indexOf(type) : T34_COLS.indexOf('动态测试')
      if (idx >= 0) q34['q34General' + T34_KEYS[idx]] += n
      else unmatched34.push(type + ' ' + n + ' 个')
    }
    q34.q34GeneralZero = regZero
    q34.q34GeneralLeft = regLeft
    for (const c of T34_KEYS) q34['q34Sum' + c] = q34['q34General' + c]
    q34.q34SumZero = regZero
    q34.q34SumLeft = regLeft
    if (unmatched34.length > 0) {
      issues.warning('REPORT_T34_UNMATCHED', '表34 左侧类型列固定为文档审查/静态分析/代码审查/动态测试四种，以下测试类型的未通过步骤未单列到类型列（已计入右侧归零/遗留问题数列）：' + unmatched34.join('、'))
    }
  }
  if (N > 0) {
    issues.warning('REPORT_LEVEL_ASSUMED',
      '共 ' + N + ' 个问题按首轮不通过统计（用例=步骤行）。记录问题单未提供等级与类型字段，已按「一般问题 / 其他问题」默认归类（样例报告惯例），请按实际分布人工核对 2.1 综述与表33/表34')
  }

  // 动态导语未执行数按净差额算：超执行时各行未执行钳到 0 但小计 exec 更大，避免导语出现 3+1>2
  const t26NetUnexec = Math.max(0, t26S.total - t26S.exec)
  // —— 表38：静态四类不进表；列4 = 逐子项证明行 + 「经过测试，符合需求」；无记录「未测试」——
  const out: ConfRow[] = []
  const stats: ConfStats = {
    items: parsed.items.filter(it => !STATIC_TYPES.has(it.typeName)).length, outlineCases: rows.length, outlineSteps,
    recordCases: first.length, executedSteps: [...f.execStepsByType.values()].reduce((a, b) => a + b, 0),
    failedSteps: N, regCases: reg.length, regZero, regLeft,
    firstPass: 0, regPass: 0, firstFail: 0, regFail: 0, untested: 0
  }
  const regMissing: string[] = []
  const regFailNames: string[] = []
  const untestedNames: string[] = []
  const untestedItems: typeof parsed.items = []
  const untestedDiag: UntestedDiag[] = []
  const noRecord: string[] = []
  // 图片引用（表38 不含图）：需求描述带「如图/见图」等，文字会与图相关内容脱节
  const figReqNames: string[] = []
  // 需求描述实际被精简的行（含短描述：有流程段即砍——不能只按 >400 提示，生成后逐项点名）
  const changedDescs: Array<{ name: string; len: number }> = []
  // 需求描述超长（>400 字）：full 模式下的篇幅提示
  const longDescs = parsed.items.filter(it => it.reqDesc !== '--' && it.reqDesc.length > 400)
  /** 与 smart/clip 同口径归一的原文（空白差异不算「被精简」） */
  const normDesc = (raw: string): string => {
    const t = raw === '--' ? '' : raw
    return t.split('\n').map(p => p.trim()).filter(p => p !== '').join('\n')
  }

  const seenRowKeys = new Set<string>()
  const evidence = new Map<string, ConfEvidence>()
  for (const it of parsed.items) {
    // 静态四类（文档审查/静态分析/代码审查/代码走查）不进需求符合性表（2026-12-25 用户口径）
    if (STATIC_TYPES.has(it.typeName)) continue
    const key = keyOf(it.itemId, it.chapter)
    const rowKey = seenRowKeys.has(key) ? key + '\0#' + (out.length + 1) : key
    seenRowKeys.add(key)
    const myRows = rowsOfKey.get(key) ?? []
    const failed = f.failedCases.get(key) ?? new Set<string>()
    const passed = f.passedCases.get(key) ?? new Set<string>()
    if (FIG_RE.test(it.reqDesc)) figReqNames.push(it.name)
    let result: string
    /** 列4 = 逐子项证明行 + 结论「经过测试，符合需求」（2026-12-25 韩总口径 + 用户看样后口径） */
    const proof = proofText(it, myRows, key, f, proofMode, parsed.perfIndicators)
    const ending = proofMode === 'merged' ? '；经过测试，符合需求' : '\n经过测试，符合需求'
    // 有记录的项一律输出证明文字 + 结论（用户硬性口径：不能只剩「经过测试，符合需求」）；证明取不到时退到项名
    const body = proof !== '' ? proof : shortSubName(it.name) + '测试已执行'
    if (failed.size > 0) {
      // 首轮有不通过步骤：符合性照样通过；没传回归或回归仍未过照旧告警点名
      result = body + ending
      if (g === null) {
        stats.firstFail++
        regMissing.push(it.name)
      } else {
        const gFailed = g.failedCases.get(key) ?? new Set<string>()
        const gPassed = g.passedCases.get(key) ?? new Set<string>()
        const still = [...failed].filter(id => !gPassed.has(id))
        if (still.length === 0 && gFailed.size === 0) stats.regPass++
        else { stats.regFail++; regFailNames.push(it.name) }
      }
    } else if (passed.size === 0) {
      // 整项没匹配到记录：按大纲子项描述写出（2026-12-26 用户口径），末行仍标「未测试」
      result = proof === '' ? '未测试' : proof + '\n未测试'
      stats.untested++
      untestedNames.push(it.name)
      untestedItems.push(it)
      untestedDiag.push({ no: out.length + 1, name: it.name, ...diagnoseUntested(it, myRows, first, f) })
    } else {
      result = body + ending
      stats.firstPass++
      if (myRows.length > passed.size) noRecord.push(it.name + '（' + (myRows.length - passed.size) + ' 例未见记录）')
    }
    // 列3 功能性能指标 = 需求描述精简（批注59 口径不变；记录证明进列4 不进列3）；
    // 需求描述为空（「--」「/」）时兜底：把测试项描述的各子项稍微总结一下（2026-12-30 兜底取测试项描述；12-31 用户：不能留「/」，没有大模型也要稍微总结）
    const emptyDesc = isEmptyDesc(it.reqDesc)
    const rawDesc = emptyDesc
      ? subItemSummary(it.description.entries.map(e => e.summary), it.description.shared ?? '')
      : it.reqDesc
    const metric = metricOf(rawDesc, descMode)
    /** 列3 被规则精简过（描述太多）：大模型生成时给这一行摘出概括句（剥掉的出处前缀不算精简；空描述的兜底总结也不算） */
    const trimmed = !emptyDesc && descMode !== 'full' && metric !== normDesc(stripEnumMarks(stripRefPrefix(rawDesc)))
    if (trimmed) {
      changedDescs.push({ name: it.name, len: rawDesc.length })
    }
    evidence.set(rowKey, {
      item: {
        name: it.name, itemId: it.itemId, typeName: it.typeName, trace: it.traceRaw,
        reqDesc: it.reqDesc, desc: it.descRaw, method: it.methodRaw, criteria: it.criteriaRaw, trimmed: trimmed, reqEmpty: emptyDesc
      },
      cases: myRows.map(r => {
        const rec = f.caseRecs.get(key + '\u0001' + r.caseId)
        const grec = g?.caseRecs.get(key + '\u0001' + r.caseId)
        const base = { name: r.mingcheng, caseId: r.caseId, expects: rec?.expects ?? [], actuals: rec?.actuals ?? [], fail: rec?.fail ?? 0 }
        return grec === undefined ? base : { ...base, reg: { expects: grec.expects, actuals: grec.actuals, fail: grec.fail } }
      })
    })
    // 空单元格不留白：来源/需求描述为空时填「/」（2026-12-25 用户看样后口径）
    const source = it.traceRaw.trim()
    out.push({
      no: out.length + 1,
      key: rowKey,
      source: source === '' ? '/' : source,
      metric: metric === '' ? '/' : metric,
      result
    })
  }

  // —— 配套性告警（与工具三同原则：告警不拦路，差异亮出来由人核对）——
  if (regMissing.length > 0) {
    issues.warning('REPORT_REG_MISSING',
      '首轮存在不通过步骤的测试项 ' + regMissing.length + ' 个（' + joinNames(regMissing) + '），未上传回归测试记录；表38 对应行已按「经过测试，符合需求」填写，建议上传回归测试记录后重新生成以核验归零情况')
  }
  if (regFailNames.length > 0) {
    issues.warning('REPORT_REG_FAIL',
      '回归后仍有不通过步骤的测试项 ' + regFailNames.length + ' 个（' + joinNames(regFailNames) + '），表38 已按「经过测试，符合需求」填写，请人工核对回归结果')
  }
  if (untestedNames.length > 0) {
    issues.warning('REPORT_ITEM_UNTESTED',
      untestedNames.length + ' 个测试项的用例在首轮记录中均未找到（' + joinNames(untestedNames) + '），对应行填「未测试」，请人工核对')
  }
  // 需求描述精简提示（2026-11-24 二轮口径）：按「实际被精简的行」点名（含短描述），full 模式只提示篇幅
  if (descMode === 'full') {
    if (longDescs.length > 0) {
      const maxLen = Math.max(...longDescs.map(it => it.reqDesc.length))
      issues.info('REPORT_DESC_LONG',
        longDescs.length + ' 个测试项的需求描述较长（最长 ' + maxLen + ' 字），已按选项全文保留，表38 篇幅将显著增大，请人工核对', joinNames(longDescs.map(it => it.name)))
    }
  } else if (changedDescs.length > 0) {
    const maxLen = Math.max(...changedDescs.map(d => d.len))
    const text = descMode === 'smart'
      ? changedDescs.length + ' 个测试项的需求描述已按「智能精简」提取关键内容、省略处理流程等部分（原文最长 ' + maxLen + ' 字）；如需全文可在页面「需求描述较长时」切换后重新生成'
      : descMode === 'brief'
        ? changedDescs.length + ' 个测试项的需求描述已按「关键精简」只保留需求关键句（每项约 120 字以内，原文最长 ' + maxLen + ' 字）；如需更完整可切换「智能精简」或「全文保留」后重新生成'
        : changedDescs.length + ' 个测试项的需求描述较长，已按约 400 字截断（原文最长 ' + maxLen + ' 字）；可切换「智能精简」或「全文保留」后重新生成'
    issues.info('REPORT_DESC_LONG', text, joinNames(changedDescs.map(d => d.name)))
  }
  // 图片引用（2026-11-24 用户反馈）：大纲/记录原文常写「如图X」，表38 无图时文字可能不连贯
  if (figReqNames.length > 0) {
    issues.info('REPORT_FIG_REQ',
      figReqNames.length + ' 个测试项的需求描述引用了图片（如「如图」），表38 不含图片，对应「功能性能指标」文字可能与图相关内容不连贯，请人工核对', joinNames(figReqNames))
  }
  // 改名嫌疑（2026-11-22 用户质疑"28 项肯定能找到"探针实证）：记录里存在同名用例但所属标识不同
  // → 大纲改版改名（如 关键词检索 XQ_SU_GCRT ↔ 记录旧标识 XQ_SU_PJRT），点名提示人工核对；不做自动改配（同名跨多项有歧义）
  const renameSuspects: string[] = []
  for (const it of untestedItems) {
    const names = new Set((rowsOfKey.get(keyOf(it.itemId, it.chapter)) ?? []).map(r => r.mingcheng.replace(/\s+/g, '')))
    const hits: string[] = []
    for (const rec of first) {
      if (!names.has(rec.caseName.replace(/\s+/g, ''))) continue
      // 追踪标识就是本项标识的记录不算「改名嫌疑」：它只是未执行或没读到判定（已由 REPORT_REC_NO_RESULT 点名），
      // 报「测试项标识不同」是假话（2026-12-29 整表测试发现）
      if (normId(rec.traceItemId) === normId(it.itemId)) continue
      hits.push(rec.caseId + '（追踪标识 ' + (rec.traceItemId || '空') + '）')
      if (hits.length >= 2) break
    }
    if (hits.length > 0) renameSuspects.push(it.name + ' ← 记录同名 ' + hits.join('、'))
  }
  if (renameSuspects.length > 0) {
    issues.warning('REPORT_RENAME_SUSPECT',
      renameSuspects.length + ' 个「未测试」项在记录中存在**同名用例但测试项标识不同**，疑似大纲改版改名而非未执行，请人工核对：' + joinNames(renameSuspects))
  }
  if (noRecord.length > 0) {
    issues.info('REPORT_CASE_NO_RECORD',
      noRecord.length + ' 个测试项有用例未见首轮记录（' + joinNames(noRecord) + '），对应行按已记录用例判定；未见记录的子项在列4 按大纲子项描述写出')
  }
  const ghostFirst = first.length - f.matched
  if (ghostFirst > 0) {
    issues.info('REPORT_NO_MATCH', '首轮记录中 ' + ghostFirst + ' 张用例表未匹配到大纲用例，不参与判定，请人工核对')
  }
  if (g !== null) {
    const ghostReg = reg.length - g.matched
    if (ghostReg > 0) {
      issues.info('REPORT_NO_MATCH', '回归记录中 ' + ghostReg + ' 张用例表未匹配到大纲用例，不参与判定，请人工核对')
    }
  }

  // —— 段落统计变量（批注铺开；用例数 = 步骤行，测试项数同口径按样例 4582=4582）——
  const allTypesText = typeOrder.join('、')
  const dynamicTypesText = dynamicTypes.join('、')
  const docDesigned = designedStepsByType.get('文档审查') ?? 0
  const docExec = f.execStepsByType.get('文档审查') ?? 0
  const docFail = f.failStepsByType.get('文档审查') ?? 0
  const vars: Record<string, string | number> = {
    // 1.7.3：全量类型清单 + 类型数 + 测试项个数（字面「测试项」按真实测试项数，2026-12-28 用户拍板修正；1.7.4 用例数保持步骤行口径）
    p173Types: allTypesText,
    p173TypeCount: typeOrder.length,
    p173Items: parsed.items.length,
    // 1.7.4：设计用例数（步骤行）
    p174Cases: outlineSteps,
    // 2.1 综述：问题按首轮不通过统计，等级/类型默认归类
    p21Total: N, p21Major: 0, p21Severe: 0, p21General: N, p21Suggest: 0,
    p21Req: 0, p21Design: 0, p21Doc: 0, p21Code: 0, p21Data: 0, p21Other: N,
    // 2.2.4.1.1 文档审查（静态）
    p221Designed: docDesigned, p221Exec: docExec, p221Failed: docFail,
    // 2.2.4.4.1 动态测试（不含静态四类）
    p244Cases: t26S.total,
    p244ExecPhrase: t26NetUnexec === 0 ? '全部执行完成' : '执行' + (t26S.total - t26NetUnexec) + '个、未执行' + t26NetUnexec + '个',
    p244Types: dynamicTypesText,
    p244TypeCount: dynamicTypes.length,
    // 2.3 b/c：需求分析/设计阶段——b 填动态测试项个数（与动态类型清单一致），c 填动态用例步骤行数（与 2.2.4.4.1/表26 小计一致）
    p23bTypes: dynamicTypesText,
    p23bTypeCount: dynamicTypes.length,
    p23bItems: parsed.items.filter(it => !STATIC_TYPES.has(it.typeName)).length,
    p23cCases: t26S.total,
    p23cTypes: dynamicTypesText,
    p23cTypeCount: dynamicTypes.length,
    // 2.3 d：问题数（首轮不通过步骤行）
    p23dProblems: N,
    // 表26 小计
    t26STotal: t26S.total, t26SExec: t26S.exec, t26SUnexec: t26S.unexec, t26SPass: t26S.pass, t26SFail: t26S.fail,
    // 表26 后导语：全执行完成才写「无未执行测试用例」
    p26NoUnexecText: t26S.unexec === 0 ? '无未执行测试用例。' : '另有 ' + t26S.unexec + ' 个用例未执行，见上表未执行列。',
    ...q33,
    ...q34
  }

  // 功能性能展示：功能列表取大纲的功能测试项（用途与说明 = 需求描述精简，没有就写「—」），性能指标取大纲「性能指标列表」
  const fpFuncRows = parsed.items
    .filter(it => it.typeName === '功能测试')
    .map((it, i) => ({ fpNo: String(i + 1), fpName: it.name, fpNote: metricOf(it.reqDesc, 'brief') || '—' }))
  const fpPerfRows = (parsed.perfIndicators ?? []).map((p, i) => ({ ppNo: String(i + 1), ppText: p.text, ppSource: p.source === '' ? '—' : p.source }))
  return { rows: out, t26Rows, vars, stats, issues: issues.issues, untestedDiag, evidence, fpFuncRows, fpPerfRows }
}

/** 告警里的人名列表：全量太长，前 6 个 + 「等 N 项」 */
function joinNames(names: string[]): string {
  const head = names.slice(0, 6).join('、')
  return names.length > 6 ? head + ' 等 ' + names.length + ' 项' : head
}

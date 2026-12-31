/** 回归测试说明工具核心（SRS/设计/13）：
 * 记录不通过用例 → 大纲转换行三级容差匹配 → 4.1 回归测试需求 / 5 概述 / 6 用例 渲染数据。
 * 不通过口径（2026-11-20 用户拍板）：只认步骤「通过与否」含 未通过/不通过，不看问题单标识。
 * 匹配原语（标识归一 / 段级对齐 / matchRow 等）已挪到 core/match/index.ts，这里转出，工具二/四沿用原导入路径。
 */
import type { ParsedOutline, GlobalParams, Issue, PathEntry } from '../domain.ts'
import { IssueCollector } from '../domain.ts'
import { convertToTemplateData } from '../convert/index.ts'
import type { CaseRow } from '../convert/rows.ts'
import type { RecordCase } from '../parse/record.ts'
import { FAIL_RE, matchRow, newMatchCursor, rowKeyOf, normId, normText } from '../match/index.ts'

export * from '../match/index.ts'

/** 记录中一个不通过用例（含匹配结果），界面草稿行 */
export interface RegFailCase {
  /** 记录用例表「标识」格原值（YL_…，静态用例可能无尾号） */
  recordCaseId: string
  recordCaseName: string
  /** 大纲转换行 caseId（YL_…_001 形态）；未匹配为空串 */
  caseId: string
  /** 大纲行的选择键（标识+项标识+章节；撞号时唯一）；未匹配为空串 */
  rowKey: string
  mingcheng: string
  summary: string
  stepCount: number
  /** 不通过步骤的 1 基序号 */
  failSteps: number[]
  problemId: string
  executed: string
  /** 记录表所在类型名（未匹配时归组显示用） */
  recordTypeName: string
  matched: boolean
  /** 命中后的大纲归属信息 */
  typeName: string
  itemName: string
  itemId: string
  chapter: string
  /** 该用例类型在产物 4.1.x 的章节号（命中后由类型序推出） */
  reqChapter: string
}

export interface RegressDraft {
  /** 命中用例按大纲类型出现序分组（reqChapter = 4.1.x 与 6.x 同序对号） */
  types: Array<{ typeName: string; reqChapter: string; cases: RegFailCase[] }>
  /** 记录中不通过但对不上大纲的用例（默认不生成，界面可见） */
  unmatched: RegFailCase[]
  issues: Issue[]
  stats: { recordCases: number; failed: number; matched: number }
}

/** 全量草稿：记录全部用例表 → 不通过筛出 → 匹配 → 按大纲序归组（预览屏数据源）。
 *  配套性纠错（2026-11-20 用户需求"大纲和记录标识不对应要智能识别"）：
 *  判定列缺失/未执行全表扫描 + 每用例五项比对（测试项标识/大纲章节号/用例名/步骤数/无尾号歧义）
 *  + 大纲侧字段空缺 + 记录覆盖率，全部进 issues（界面告警区）。 */
export function selectRegressCases(parsed: ParsedOutline, records: RecordCase[], params: GlobalParams): RegressDraft {
  const issues = new IssueCollector()
  const rows = convertToTemplateData(parsed, params).cases

  // —— 全表健康扫描（不限于不通过表）：判定列缺失会静默漏判，必须显式提醒 ——
  for (const rec of records) {
    if (rec.stepResults.length > 0 && rec.stepResults.every(s => s.trim() === '')) {
      issues.warning('REGRESS_NO_RESULT', '用例表 ' + (rec.caseId || rec.caseName) + ' 未识别到「通过与否」判定，无法确认该用例是否通过，请人工核对', rec.caseName)
    }
    if (rec.executed.trim() !== '' && !rec.executed.includes('已执行')) {
      issues.info('REGRESS_NOT_EXECUTED', '用例 ' + (rec.caseId || rec.caseName) + ' 执行状态为「' + rec.executed + '」', rec.caseName)
    }
  }
  if (records.length < rows.length) {
    issues.info('REGRESS_COVERAGE', '大纲共 ' + rows.length + ' 个用例，记录只有 ' + records.length + ' 张用例表，可能有用例未执行或未记录')
  }

  const failing = records.filter(r => r.stepResults.some(s => FAIL_RE.test(s)))
  const draft: RegressDraft = { types: [], unmatched: [], issues: issues.issues, stats: { recordCases: records.length, failed: failing.length, matched: 0 } }
  // 撞号时同标识可能对应多条大纲行：按行去重（按 caseId 会把第二条误判成「重复匹配」丢掉）
  const usedRows = new Set<CaseRow>()
  const cursor = newMatchCursor()
  // 类型序按大纲转换行顺序（= 大纲测试项顺序）；reqChapter 与产物 4.1.x/6.x 的自动编号同序对号
  const typeOrder: string[] = []
  const typeIdx = new Map<string, number>()
  const typeBucket = new Map<string, RegFailCase[]>()
  /** 命中用例所属测试项键（结束后按大纲序做字段空缺检查） */
  const hitItemKeys = new Set<string>()

  for (const rec of failing) {
    const overflowBefore = cursor.overflow.length
    const m = matchRow(rows, rec, cursor)
    const failSteps: number[] = []
    rec.stepResults.forEach((s, i) => { if (FAIL_RE.test(s)) failSteps.push(i + 1) })
    if (m === null) {
      const overflowed = cursor.overflow.length > overflowBefore
      const fcGhost: RegFailCase = {
        recordCaseId: rec.caseId,
        recordCaseName: rec.caseName,
        caseId: '',
        rowKey: '',
        mingcheng: rec.caseName,
        summary: '',
        stepCount: rec.stepResults.length,
        failSteps,
        problemId: rec.problemId,
        executed: rec.executed,
        recordTypeName: rec.typeName,
        matched: false,
        typeName: '',
        itemName: '',
        itemId: '',
        chapter: '',
        reqChapter: ''
      }
      if (overflowed) {
        issues.warning('REGRESS_ALIGN_DUP_OVERFLOW', '记录用例 ' + rec.caseId + '（' + rec.caseName + '）的标识在大纲中重复且候选已用完，未匹配，请人工补齐', rec.typeName)
      } else {
        issues.warning('REGRESS_NO_MATCH', '记录用例 ' + rec.caseId + '（' + rec.caseName + '）在测试大纲中未找到对应用例，默认不生成，请人工核对', rec.typeName)
      }
      draft.unmatched.push(fcGhost)
      continue
    }
    const row = m.row
    const fc: RegFailCase = {
      recordCaseId: rec.caseId,
      recordCaseName: rec.caseName,
      caseId: row.caseId,
      rowKey: rowKeyOf(row),
      mingcheng: row.mingcheng,
      summary: row.summary,
      stepCount: rec.stepResults.length,
      failSteps,
      problemId: rec.problemId,
      executed: rec.executed,
      recordTypeName: rec.typeName,
      matched: !usedRows.has(row),
      typeName: row.typeName,
      itemName: row.itemName,
      itemId: row.itemItemId,
      chapter: row.chapter,
      reqChapter: ''
    }
    if (usedRows.has(row)) {
      issues.warning('REGRESS_DUP_MATCH', '记录中多个用例表（' + rec.caseId + '）匹配到大纲同一用例 ' + row.caseId + '，仅生成一次', rec.caseName)
      fc.matched = false
      draft.unmatched.push(fc)
      continue
    }
    usedRows.add(row)
    hitItemKeys.add(row.itemItemId + '\0' + row.chapter)
    draft.stats.matched++
    if (m.near) {
      issues.info('REGRESS_ID_NEAR', '记录用例 ' + rec.caseId + '（' + rec.caseName + '）的标识与大纲「' + (m.nearOf ?? row.caseId) + '」只差子项号段的字母（记录少写），已按近似匹配，请人工核对', rec.caseName)
    }
    // —— 配套性比对（每命中一条不通过用例做五项核对）——
    if (m.kind === 'exact' && m.baseCount > 1) {
      issues.warning('REGRESS_DUP_CASEID', '大纲中 ' + m.baseCount + ' 个用例共用标识 ' + rec.caseId + '（跨测试项重名），已按' + (m.byName ? '用例名称' : '出现顺序') + '配对，请人工核对章节归属', rec.caseName)
    }
    if (m.kind === 'segdrop' && m.baseCount > 1 && !m.byName) {
      // 段级对齐的猜测性落位（序数或按出现顺序）必须点名，别让人猜程序怎么对的
      issues.warning(
        'REGRESS_SEG_MATCH',
        '记录标识 ' + rec.caseId + ' 比大纲用例标识多一段子项号「' + (m.segNote ?? '') + '」且用例名称对不上，已按' +
          (m.segOrdinal !== undefined ? '子项号序数对应到该测试项第 ' + m.segOrdinal + ' 个用例' : '出现顺序') +
          '（' + row.caseId + '）处理，请人工核对',
        rec.caseName
      )
    } else if (m.kind === 'item' && m.itemRoute === 'ord') {
      // 测试项名称兜底的序数落位是猜测性，必须点名；名称/剥序号名命中是强证据不点名
      issues.warning(
        'REGRESS_ITEM_MATCH',
        '记录标识 ' + rec.caseId + ' 的类型码与大纲不同，已按追踪行测试项「' + rec.traceItemName + '」的子项号序数对应到第 ' +
          m.itemOrdinal + ' 个用例（' + row.caseId + '），请人工核对',
        rec.caseName
      )
    } else if (m.kind !== 'exact' && m.kind !== 'segdrop' && m.kind !== 'item' && m.baseCount > 1) {
      issues.warning('REGRESS_ID_AMBIG', '记录标识 ' + rec.caseId + ' 无用例尾号，对应测试项下有 ' + m.baseCount + ' 个用例，已按出现顺序取到（' + row.caseId + '），请人工核对', rec.caseName)
    }
    if (m.kind === 'loose' && (m.looseRoute === 'core' || (m.looseRoute === 'traceSub' && !m.byName))) {
      issues.warning('REGRESS_LOOSE_MATCH', '记录用例 ' + rec.caseId + '（' + rec.caseName + '）的标识与大纲对不上，已按' + (m.looseRoute === 'core' ? '用例名近似' : '追踪项标识') + '匹配到「' + row.mingcheng + '」（' + row.caseId + '），请人工核对', rec.caseName)
    }
    if (rec.traceItemId !== '' && row.itemItemId !== '' && m.kind !== 'item') {
      // 记录「测试需求标识」可写测试项级（XQ_SU_MCPM）也可写用例级（XQ_SU_MCPM_SU03，WQ 记录习惯）——
      // 用例级派生（测试项标识_尾号 / 恰等于本用例需求标识）是合法形态，不算不一致（2026-11-21 误报修正）；
      // item 路由（按测试项名称兜底）本就是标识对不上才走的，不再报不一致
      // 比对走归一（大小写/空格手滑不算不一致，2026-12-17）
      const recItem = normId(rec.traceItemId)
      const rowItem = normId(row.itemItemId)
      const legal = recItem === rowItem ||
        recItem.startsWith(rowItem + '_') ||
        recItem === normId(row.itemId)
      if (!legal) {
        issues.warning('REGRESS_ITEM_ID_MISMATCH', '记录表「测试需求标识」' + rec.traceItemId + ' 与大纲测试项标识 ' + row.itemItemId + ' 不一致，大纲可能改版或记录配错了测试项', rec.caseName)
      }
    }
    if (rec.traceChapter !== '' && row.chapter !== '' && rec.traceChapter !== row.chapter) {
      issues.warning('REGRESS_CHAPTER_MISMATCH', '记录追踪关系中的大纲章节号 ' + rec.traceChapter + ' 与大纲实际章节号 ' + row.chapter + ' 不一致，大纲可能改版', rec.caseName)
    }
    // 名称差异核对只对精确/去尾号/单用例三类强匹配有效——segdrop/item 路由的名称差异已在落位告警里点名
    if (rec.caseName !== '' && row.mingcheng !== '' && normText(rec.caseName) !== normText(row.mingcheng) &&
        (m.kind === 'exact' || m.kind === 'base' || m.kind === 'single')) {
      issues.warning('REGRESS_NAME_MISMATCH', '用例名称不一致：记录「' + rec.caseName + '」 vs 大纲「' + row.mingcheng + '」，大纲可能改版', rec.caseName)
    }
    if (!typeIdx.has(row.typeName)) {
      typeIdx.set(row.typeName, typeOrder.length)
      typeOrder.push(row.typeName)
      typeBucket.set(row.typeName, [])
    }
    fc.reqChapter = '4.1.' + (typeIdx.get(row.typeName)! + 1)
    typeBucket.get(row.typeName)!.push(fc)
  }
  if (cursor.dups.size > 0) {
    issues.warning(
      'REGRESS_ALIGN_DUP',
      '大纲里有 ' + cursor.dups.size + ' 个用例标识重复（如「' + [...cursor.dups][0] + '」），已按出现顺序配对，请人工核对',
      '用例标识'
    )
  }
  for (const t of typeOrder) {
    draft.types.push({ typeName: t, reqChapter: '4.1.' + (typeIdx.get(t)! + 1), cases: typeBucket.get(t)! })
  }
  // —— 大纲侧字段空缺（4.1 需求表对应格会空着，提前告知）——
  for (const it of parsed.items) {
    if (!hitItemKeys.has(it.itemId + '\0' + it.chapter)) continue
    const missing: string[] = []
    if (it.priority === '') missing.push('优先级')
    if (it.traceRaw === '') missing.push('追踪关系')
    if (it.reqDesc === '') missing.push('需求描述')
    if (missing.length > 0) {
      issues.info('REGRESS_ITEM_FIELD_EMPTY', '大纲测试项「' + it.name + '」未写' + missing.join('、') + '，4.1 需求表对应格为空', it.name)
    }
  }
  return draft
}

/** 大纲测试项定位键（同标识撞号时以章节号区分，与转换行一致） */
const itemKey = (itemId: string, chapter: string): string => itemId + '\0' + chapter

export interface RegressData {
  /** 4.1 逐测试项需求表行（大纲序；标题镜像槽位 h3~h9 非空时先出对应层小节标题，编号由模板样式链自动生成）；
   *  v2（2026-11-21 用户拍板"原样拷贝大纲"）：需求表带全测试项描述/测试方法/充分性要求/通过准则原文 */
  regItems: Array<{ typeName: string; name: string; itemId: string; priority: string; traceRaw: string; reqDesc: string; descRaw: string; methodRaw: string; sufficientRaw: string; criteriaRaw: string } & MirrorSlots>
  /** 5 概述表行（用例属性固定「继承」，写死在模板里） */
  regRows: Array<{ no: number; mingcheng: string; caseId: string; summary: string }>
  /** 6 逐用例表数据（标题镜像槽位 h3~h9 非空时先出对应层小节标题，6.x 编号由模板样式链自动生成）；追踪行「测试需求分析：{reqChapter} {regTypeName}」= 大纲原章节号 + 项名（2026-11-22 拍板原封不动） */
  regCases: Array<{ typeName: string; regTypeName: string; reqChapter: string; mingcheng: string; caseId: string; itemId: string; summary: string; init: string; constraint: string; designer: string; tester: string; monitor: string; testTime: string; steps: Array<{ no: number; action: string; expect: string }> } & MirrorSlots>
  stats: { items: number; cases: number; steps: number }
  issues: Issue[]
}

/**
 * 生成数据：selectedCaseIds = 草稿里勾选的大纲 caseId 集合。
 * regItems/regRows/regCases 均按大纲原文顺序；4.1.x 与 6.x 类型序一致（标题编号由模板样式自动生成）。
 * 用例表追踪行「测试需求分析：{reqChapter} {regTypeName}」= 大纲原章节号 + 项名（2026-11-22 用户拍板「章节原封不动」，不再用重编的 4.1.x）。
 */
/** 标题镜像槽位（h3~h9，模板编号由样式链自动生成）：与说明文档 head 槽位同规则，层级平移一档（path[s] → h{3+s}，4.1 占第 2 级） */
interface MirrorSlots { h3: string; h4: string; h5: string; h6: string; h7: string; h8: string; h9: string }

/** 按选中序列走 path：共前缀抑制 + 相邻同名去重（静态类型项名=类型名时表格直挂类型层）；
 *  path 超 7 层丢最浅层（与说明 PATH_TOO_DEEP 同语义，槽位只有 h3~h9 七档） */
export function mirrorSlots(path: PathEntry[], state: { prev: string[] }): MirrorSlots {
  const p = path.length > 7 ? path.slice(path.length - 7) : path
  const out: MirrorSlots = { h3: '', h4: '', h5: '', h6: '', h7: '', h8: '', h9: '' }
  const keys: (keyof MirrorSlots)[] = ['h3', 'h4', 'h5', 'h6', 'h7', 'h8', 'h9']
  for (let s = 0; s < p.length; s++) {
    if (s > 0 && p[s].text === p[s - 1].text) continue
    const prefix = p.slice(0, s + 1).map(x => x.text).join('\u0000')
    if (prefix === state.prev[s]) continue
    out[keys[s]] = p[s].text
    state.prev[s] = prefix
  }
  return out
}

/** 回归测试记录的测试时间（2026-11-22 用户拍板）：用户填起止范围，工具在用例间均匀铺开；
 *  范围缺失时回退 testTime 单值（服务端生成入口会拦截缺失，此处只是兜底不抛错） */
function spreadTestTime(i: number, n: number, params: GlobalParams): string {
  const s = Date.parse(params.timeStart ?? '')
  const e = Date.parse(params.timeEnd ?? '')
  if (isNaN(s) || isNaN(e)) return params.testTime
  const spanDays = Math.max(0, Math.round((e - s) / 86400000))
  const d = n <= 1 ? s : s + Math.round((spanDays * i) / (n - 1)) * 86400000
  const dt = new Date(d)
  const pad = (x: number): string => String(x).padStart(2, '0')
  return dt.getFullYear() + '-' + pad(dt.getMonth() + 1) + '-' + pad(dt.getDate())
}

export function buildRegressData(parsed: ParsedOutline, selectedCaseIds: string[], params: GlobalParams): RegressData {
  const issues = new IssueCollector()
  const rows = convertToTemplateData(parsed, params).cases
  const selected = new Set(selectedCaseIds)
  // 勾选按行键（标识+项标识+章节）；旧前端传纯用例标识时兼容按标识勾选，撞号会勾中全部同号用例
  const legacy = new Set(selectedCaseIds.filter(k => !k.includes('\u0000')))
  const picked = rows.filter(r => selected.has(rowKeyOf(r)) || legacy.has(r.caseId))
  if (legacy.size > 0) {
    issues.info('REGRESS_LEGACY_SELECT', '收到旧格式的勾选（按用例标识），标识重复时会勾中全部同号用例，建议刷新页面后重新勾选', '用例标识')
  }
  if (picked.length === 0) issues.error('REGRESS_EMPTY', '没有勾选任何用例，无法生成回归测试说明')

  // 大纲项速查：追踪行要用项的原章节号与项名（原封不动）。
  //  键 = 标识+章节号（与说明工具同约定）：同标识撞号的多个项以章节号区分，按 itemId 单键会取错项（2026-11-22 鲁棒性审查）
  const itemByKey = new Map<string, (typeof parsed.items)[number]>()
  for (const it of parsed.items) {
    const k = itemKey(it.itemId, it.chapter)
    if (itemByKey.has(k)) {
      issues.warning('REGRESS_ITEM_KEY_DUP', '大纲里测试项标识 ' + it.itemId + ' 在章节 ' + (it.chapter || '（无章节号）') + ' 下重复出现，回归说明按最后一个取项名，请人工核对', it.name)
    }
    itemByKey.set(k, it)
  }
  // 类型序（与草稿一致：picked 的大纲序即类型首现序）；4.1.x/6.x 标题编号由模板样式自动生成
  const typeIdx = new Map<string, number>()
  // 4.1 与 6 章各自独立的标题镜像状态（共前缀抑制按各自序列走）；超深路径告警去重
  const mirrorState4 = { prev: ['', '', '', '', '', '', ''] }
  const mirrorState6 = { prev: ['', '', '', '', '', '', ''] }
  const warnedDeep = new Set<string>()
  const data: RegressData = { regItems: [], regRows: [], regCases: [], stats: { items: 0, cases: 0, steps: 0 }, issues: issues.issues }
  let caseIdx = 0
  for (const r of picked) {
    if (!typeIdx.has(r.typeName)) typeIdx.set(r.typeName, typeIdx.size)
    const item = itemByKey.get(itemKey(r.itemItemId, r.chapter))
    if (item != null && item.path.length > 7 && !warnedDeep.has(item.itemId)) {
      warnedDeep.add(item.itemId)
      issues.warning('REGRESS_PATH_TOO_DEEP', '测试项「' + item.name + '」的标题层级超过 7 层，4.1/6 章只镜像最深 7 层，最浅层未体现', item.name)
    }
    data.regCases.push({
      ...mirrorSlots(item?.path ?? [], mirrorState6),
      typeName: r.typeName,
      regTypeName: item?.name ?? r.typeName,
      reqChapter: item?.chapter ?? '4.1.' + (typeIdx.get(r.typeName)! + 1),
      mingcheng: r.mingcheng,
      caseId: r.caseId,
      itemId: r.itemItemId,
      summary: r.summary,
      init: params.init,
      constraint: params.constraint,
      designer: params.designer,
      tester: params.tester,
      monitor: params.monitor,
      testTime: spreadTestTime(caseIdx, picked.length, params),
      steps: r.steps.map(s => ({ no: s.no, action: s.action, expect: s.expect }))
    })
    data.regRows.push({ no: data.regRows.length + 1, mingcheng: r.mingcheng, caseId: r.caseId, summary: r.summary })
    data.stats.cases++
    caseIdx++
    data.stats.steps += r.steps.length
  }

  // 4.1 需求表：按大纲测试项序取「拥有勾选用例」的测试项，五字段全部原文照抄；标题镜像按选中序列走
  const pickedItems = new Set(picked.map(r => itemKey(r.itemItemId, r.chapter)))
  for (const it of parsed.items) {
    if (!pickedItems.has(itemKey(it.itemId, it.chapter))) continue
    const typeName = picked.find(r => itemKey(r.itemItemId, r.chapter) === itemKey(it.itemId, it.chapter))?.typeName ?? it.typeName
    if (it.path.length > 7 && !warnedDeep.has(it.itemId)) {
      warnedDeep.add(it.itemId)
      issues.warning('REGRESS_PATH_TOO_DEEP', '测试项「' + it.name + '」的标题层级超过 7 层，4.1/6 章只镜像最深 7 层，最浅层未体现', it.name)
    }
    data.regItems.push({
      ...mirrorSlots(it.path, mirrorState4),
      typeName,
      name: it.name,
      itemId: it.itemId,
      priority: it.priority,
      traceRaw: it.traceRaw,
      reqDesc: it.reqDesc,
      descRaw: it.descRaw,
      methodRaw: it.methodRaw,
      sufficientRaw: it.sufficientRaw,
      criteriaRaw: it.criteriaRaw
    })
    data.stats.items++
  }
  return data
}

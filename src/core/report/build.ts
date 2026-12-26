/**
 * 工具四「报告统计与需求符合性」核心（SRS/设计/14）：
 * 大纲 + 首轮测试记录 +（可选）回归测试记录 → 报告批注位置渲染数据。
 * v2（2026-11-22 用户七点反馈）：
 *  ① 用例数口径 = 大纲/记录用例表的**步骤行数**（每个步骤行算一个用例）；
 *  ② 静态类型 = 文档审查/静态分析/代码审查/代码走查，其余为动态测试（2.2.4.4.1 与表26 只算动态）；
 *  ③ 2.1 综述问题按首轮不通过统计：总数 = 首轮不通过步骤行数，等级按「一般问题」、类型按「其他问题」
 *     默认归类（记录问题单无等级/类型字段，出告警请人工核对）；
 *  ④ 表38 列4 = 子项分解证明（2026-12-25 韩总口径：语义重点=测试项描述，逐子项给结果要点 + 记录验证规模）；
 *     首轮不通过取回归轮次（回归闭环写「首轮发现 n 个问题、回归验证已闭环，符合」），没传回归或回归仍未过写「经过测试符合要求」；
 *  ⑤ 表26 按动态类型逐行统计 + 小计；表33/34 按上述默认归类填数。
 */
import type { ParsedOutline, GlobalParams, Issue, TestItem } from '../domain.ts'
import { IssueCollector } from '../domain.ts'
import { convertToTemplateData } from '../convert/index.ts'
import type { CaseRow } from '../convert/rows.ts'
import type { RecordCase } from '../parse/record.ts'
import { FAIL_RE, matchRow, newMatchCursor, rowKeyOf, segDropVariants } from '../regress/build.ts'

/** 用户定义的静态测试类型（2026-11-22 拍板），其余全部按动态测试统计 */
export const STATIC_TYPES = new Set(['文档审查', '静态分析', '代码审查', '代码走查'])

/** 表38 列3「功能性能指标」（需求描述）超长处理模式（2026-11-24 用户需求；2026-11-29 加 brief 默认档）：
 *  brief = 精简（默认）：句级提取后只保留累计 ≤120 字的需求关键句——「需求也不需要那么多内容」；
 *  smart = 智能精简：砍流程段+句级提取（不设 120 字上限）；clip = 400 字截断；full = 全文照排 */
export type DescMode = 'brief' | 'smart' | 'clip' | 'full'

/* —— 流程段识别（2026-11-24 真实大纲 128 个超长描述校准 + 全量过度截断审计修正）——
 *  真实主流形态是「『项名』的处理流程：」（带项名前缀的短段+冒号结尾），其次「流程：」「处理流程如下：」
 *  「处理流程需求：」，以及无段头直接开讲的「流程从…开始」；图题句「主要流程如下图所示：」「工作流程如图所示。」
 *  同为流程起点（表38 无图，指向图的句子悬空正是不符合逻辑的来源）；段内步骤混写由 MID 兜底。
 *  PROCESS 必须**整段纯段头**（行尾锚定）——不锚定会把「流程管理功能应支持…」这类以流程开头的
 *  需求段误判成段头；冒号可选以覆盖裸行段头（真实形态「处理流程需求」无任何标点）；
 *  「段头+步骤同段」形态交给 MID 从段头字起点截。 */
const PROCESS_HEAD_RE = /^[\s\d一二三四五六七八九十()（）、.．]*(?:主要|具体|业务|操作|处理|执行|实现|工作)*(?:流程|过程|界面元素)(?:需求|如下所示|如下图所示|如图所示|下图所示|如下|说明|描述)?\s*[：:]?\s*$/
/** 「『项名』的处理流程：」「界面元素：」——前缀 ≤24 字（不含句读，避免吞掉整段混排句）、冒号收尾的短段头 */
const SECTION_HEAD_RE = /^[^。！？；!?;]{0,24}?(?:的)?(?:处理|操作|业务|执行|工作)?(?:流程|过程|界面元素)(?:如下所示|如下图所示|如图所示|下图所示|如下|说明|描述)?\s*[：:]\s*$/
/** 无段头的过程叙述段：「流程从…开始」「其流程为…」 */
const FLOW_NARRATIVE_RE = /^其?(?:业务|操作|处理)?流程(?:从|为|是|分为|包括|开始|描述)/
/** 图题/指针句（句号或冒号收尾）：「该功能主要流程如下图所示：」「…的工作流程如图所示。」「具体处理过程如图所示。」 */
const FLOW_POINT_RE = /^(?:[^。！？；!?;]{0,20})(?:工作|业务|处理|操作)?(?:流程|过程)(?:如|如下图|如图|下图)所示[。：]\s*$/
/** 需求情态句（关键部分）：能力/要求开头的句子必须保留，情态词兜底 */
const REQ_SENT_START_RE = /^(?:能|可|支持|应|应当|须|必须|不得|包括|提供|对|给定|基于)/
const REQ_SENT_HAS_RE = /不少于|至少|不得|必须|支持|用于|旨在/
/** 过程叙述句：首先/若/随后/系统直接…等时间线或条件推进，且不带需求情态 */
const PROC_SENT_START_RE = /^(?:其?首先|随后|接着|然后|其次|最后|最终|若|如果|当|此时|流程|界面|用户|系统直接|其后|之后|直至|该功能首先|该模块首先)/
const PROC_SENT_HINT_RE = /首先|随后|接着|直至|结束流程/

/** 图片引用识别（2026-11-24 用户反馈"大纲/记录常引用如图，报告无图导致文字不符合逻辑"）：
 *  如图 / 见图 / 下图 / 示图 / 截图 / 图+编号（图3-1、（图2）） */
const FIG_RE = /如图|见图|下图|示图|截图|图\s*[\d（(]/

/** 表38 一行 */
export interface ConfRow {
  no: number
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

export interface ConfData {
  rows: ConfRow[]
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
  /** 大纲用例行 caseId → 该子项的记录证据（执行/不通过步数 + 步骤期望；列4 证明要点用） */
  caseRecs: Map<string, { exec: number; fail: number; expects: string[] }>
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
    caseRecs: new Map(), matched: 0, rowOfRec: new Map()
  }
  const cursor = newMatchCursor()
  /** 项名与追踪名归一比对：去空白后互含（关键词检索 ↔ 关键词检索测试项），长度 ≥3 防误配 */
  const nameHit = (itemName: string, traceName: string): boolean => {
    const a = itemName.replace(/\s+/g, '')
    const b = traceName.replace(/\s+/g, '')
    return a.length >= 3 && b.length >= 3 && (a.includes(b) || b.includes(a))
  }
  let recIdx = -1
  /** 按用例名重定位的记录表：同一「原行 → 目标行」合并成一条提示（2026-12-26 内网实测：同一现象逐表刷屏） */
  const relocByCase = new Map<string, { from: CaseRow; to: CaseRow; ids: string[] }>()
  for (const rec of records) {
    recIdx++
    const overflowBefore = cursor.overflow.length
    const m = matchRow(rows, rec, cursor)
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
    // 异常处理（2026-12-26 复查）：整表没有判定、或执行状态不是「已执行」的记录不能算通过——
    // 以前会静默计入通过，报告里凭空多出「符合需求」。这类表只登记已匹配，不计入判定，并点名请人工核对
    const noResult = rec.stepResults.every(s => s.trim() === '')
    const notExecuted = rec.executed.trim() !== '' && !rec.executed.includes('已执行')
    if (noResult || notExecuted) {
      issues.warning('REPORT_REC_NO_RESULT',
        '记录表 ' + rec.caseId + '（' + rec.caseName + '）' + (noResult ? '未识别到「通过与否」判定' : '执行状态为「' + rec.executed + '」') +
        '，不计入通过/不通过，请人工核对', rec.caseName)
      continue
    }
    const key = keyOf(row.itemItemId, row.chapter)
    const failed = rec.stepResults.some(s => FAIL_RE.test(s))
    const bucket = failed ? agg.failedCases : agg.passedCases
    if (!bucket.has(key)) bucket.set(key, new Set())
    bucket.get(key)!.add(row.caseId)
    // 步骤行口径：非空判定 = 执行；未通过判定 = 不通过用例
    const exec = rec.stepResults.filter(s => s.trim() !== '').length
    const fail = rec.stepResults.filter(s => FAIL_RE.test(s)).length
    const type = row.typeName
    agg.execStepsByType.set(type, (agg.execStepsByType.get(type) ?? 0) + exec)
    agg.failStepsByType.set(type, (agg.failStepsByType.get(type) ?? 0) + fail)
    agg.passStepsByType.set(type, (agg.passStepsByType.get(type) ?? 0) + (exec - fail))
    // 每子项证据：执行/不通过步数 + 步骤期望（列4 证明要点用）
    if (exec > 0) {
      const expects = rec.stepExpects.map(s => s.trim()).filter(s => s !== '')
      const prev = agg.caseRecs.get(row.caseId)
      if (prev === undefined) {
        agg.caseRecs.set(row.caseId, { exec, fail, expects })
      } else {
        prev.exec += exec
        prev.fail += fail
        for (const e of expects) if (!prev.expects.includes(e)) prev.expects.push(e)
      }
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

/** 长文精简（列3/列4 同规则）：≤400 字原样，超出按段落边界截到约 360~420 字并标记省略 */
function clipLong(text: string): string {
  const paras = text.split('\n').map(p => p.trim()).filter(p => p !== '')
  if (paras.length === 0) return ''
  if (paras.join('\n').length <= 400) return paras.join('\n')
  const out: string[] = []
  let n = 0
  for (const p of paras) {
    if (n >= 360) break
    if (n > 0 && n + p.length > 420) break
    if (p.length > 400) {
      out.push(p.slice(0, 400) + '……')
      n += 400
      break
    }
    out.push(p)
    n += p.length
  }
  return out.join('\n') + '\n……（内容过长，已截断，详见需求规格说明）'
}

/** 句子切分：保留原句（含句读），join('') 可无损还原 */
function splitSentences(para: string): string[] {
  return para.split(/(?<=[。！？；!?;])/).map(s => s.trim()).filter(s => s !== '')
}

/** 句级提取：保留需求情态句/能力句（能/支持/应/给定…），剔除纯过程叙述句（首先/若/随后…）；
 *  判不出来的保守保留——误删需求内容比多留一句流水账代价大 */
function trimToKeySentences(text: string): { kept: string; dropped: boolean } {
  const sentences = text.split('\n').flatMap(splitSentences)
  if (sentences.length === 0) return { kept: '', dropped: false }
  const out: string[] = []
  let dropped = false
  for (const s of sentences) {
    if (REQ_SENT_START_RE.test(s) || REQ_SENT_HAS_RE.test(s)) { out.push(s); continue }
    if (PROC_SENT_START_RE.test(s) || PROC_SENT_HINT_RE.test(s)) { dropped = true; continue }
    out.push(s)
  }
  if (out.length === 0) return { kept: '', dropped: true }
  return { kept: out.join(''), dropped }
}

/** 段内任意位置段头（真实形态：英文前缀超长、与上文同句混排，如「…信息Privilege Escalation战术语义规范的处理流程：(1)…」）；
 *  前缀上限 40 且不含句读 → 不会跨句误配，命中即从段头起点截断；图题尾缀让「主要流程如下图所示：」也算段头 */
const MID_HEADER_RE = /[^。！？；!?;]{0,40}(?:的)?(?:处理|操作|业务|执行|工作)?(?:流程|过程)(?:如下所示|如下图所示|如图所示|下图所示|如下|说明|描述)?[：:]/

/** 智能精简（smart 模式，真实大纲 128 个超长描述校准的「只描述需求关键部分」）：
 *  ①定位流程起点——整段段头 / 段内段头句 / 「流程从…」开讲段，从起点起整块砍掉；
 *  ②剩余部分句级提取需求关键句（无流程段但超长时同样做句级提取）；
 *  ③仍超 400 字按段落边界截断兜底；首段即流程头或一句不剩 → 保守回退截断，绝不产出空格 */
function smartTrim(text: string): string {
  const paras = text.split('\n').map(p => p.trim()).filter(p => p !== '')
  if (paras.length === 0) return ''
  const joined = paras.join('\n')
  // 流程起点：整段段头 / 段内任意位置段头（含句中混排）/「流程从…」开讲句
  let cutPara = -1
  let cutOff = -1
  outer: for (let pi = 0; pi < paras.length; pi++) {
    const p = paras[pi]
    if (PROCESS_HEAD_RE.test(p) || SECTION_HEAD_RE.test(p) || FLOW_NARRATIVE_RE.test(p)) { cutPara = pi; cutOff = 0; break }
    const mid = MID_HEADER_RE.exec(p)
    if (mid !== null) {
      // 截点优先回退到句读（。！？；）；混排长句没有句读时，回退到段头名的起点
      // （CJK→拉丁字母边界，如「…源码形态信息**P**rivilege Escalation战术语义规范的处理流程：」），保住需求枚举
      const absFlow = mid.index + (/流程|过程/.exec(mid[0]) ?? { index: 0 }).index
      const w = p.slice(0, absFlow)
      let b = -1
      for (const ch of ['。', '！', '？', '；']) { const k = w.lastIndexOf(ch); if (k > b) b = k }
      let cut: number
      if (b >= 0) cut = b + 1
      else {
        let nameStart = -1
        for (let i = w.length - 2; i >= Math.max(0, w.length - 34); i--) {
          if (/[一-龥]/.test(w[i]!) && /[A-Za-z0-9]/.test(w[i + 1]!)) { nameStart = i + 1; break }
        }
        if (nameStart > 0) cut = nameStart
        else {
          let e = -1
          for (const ch of ['，', '、']) { const k = w.lastIndexOf(ch); if (k > e) e = k }
          cut = e >= 0 ? e + 1 : mid.index
        }
      }
      cutPara = pi
      cutOff = cut
      break
    }
    for (const s of splitSentences(p)) {
      if (FLOW_NARRATIVE_RE.test(s) || FLOW_POINT_RE.test(s)) { cutPara = pi; cutOff = p.indexOf(s); break outer }
    }
  }
  const hasFlow = cutPara !== -1
  if (joined.length <= 400 && !hasFlow) return joined
  if (cutPara === 0 && cutOff === 0) return clipLong(joined)
  const body = hasFlow
    ? (paras.slice(0, cutPara).join('\n') + '\n' + paras[cutPara].slice(0, cutOff)).trim().replace(/[，、]\s*$/, '。').replace(/[：:]\s*$/, '。')
    : joined
  // 句读回退可能把句子截在词尾（如「…源码形态信息」）——补句号收口，表38 里不悬空
  const closedBody = /[一-龥A-Za-z0-9）)]$/.test(body) ? body + '。' : body
  if (closedBody === '') return clipLong(joined)
  const t = trimToKeySentences(closedBody)
  if (t.kept === '') {
    // 句级判定一句不剩（需求句本身以「用户/系统」等叙述开头，真实形态「交互管理功能测试」）——
    // 保住流程截断后的主体原文，绝不回退到含流程的整段
    if (hasFlow) {
      return closedBody.length > 400
        ? clipLong(closedBody)
        : closedBody + '\n……（已省略处理流程等内容，保留需求关键描述，全文详见需求规格说明）'
    }
    return clipLong(joined)
  }
  let out = t.kept
  if (out.length > 400) return clipLong(out)
  if (hasFlow || t.dropped) {
    return out + '\n……（已省略处理流程等内容，保留需求关键描述，全文详见需求规格说明）'
  }
  return out
}

/** 证明文字（列4 测评证明）定稿：句级累计 ≤120 字（金标准体量 30~90），超限截断并附出处标记；
 *  行内无句读的步骤期望补「；」分隔（金标准分号枚举句式），句读结尾的原样 */
const CLAIM_LEAD_RE = /^(?:查看|检查|确认|观察)/

/** 子项名精简：剥掉「正常功能/功能测试/测试/功能」后缀（「异常功能」保留「异常」） */
function shortSubName(name: string): string {
  const t = name.replace(/\s+/g, '')
  const s = t.replace(/(异常)功能$/, '$1').replace(/正常功能$/, '').replace(/功能测试$/, '').replace(/测试$/, '').replace(/功能$/, '')
  return s === '' ? t : s
}

/** 子项描述 → 结果要点：剥「通过人工」「验证…正确性」外壳，取「查看/检查…是否X」起的从句并去掉查看/是否/能否；
 *  描述里没有这类验证从句（整段共用、清单式）时返回空串，交给记录期望 */
function claimOf(summary: string): string {
  const s = summary.replace(/\s+/g, ' ').trim()
    .replace(/^通过人工/, '').replace(/^通过/, '')
    .replace(/[，,。；;]\s*验证[^，,。；]*?正确性[。.；;]*/g, '')
    .replace(/[。.；;]+$/, '')
  const clauses = s.split(/[，,]/).map(c => c.trim()).filter(c => c !== '')
  const from = clauses.findIndex(c => CLAIM_LEAD_RE.test(c))
  if (from < 0) return ''
  return affirmative(clauses.slice(from)
    .map(c => c.replace(CLAIM_LEAD_RE, '').trim())
    .filter(c => c !== '')
    .join('，'))
}

/** 记录期望 → 结果要点：取前两条不重复的期望句（描述格给不出子项要点时用） */
/** 记录期望 → 结果要点：取前两条不重复的期望句（描述格给不出子项要点时用）。
 *  去重按「去掉句首软件与句尾标点」后的文本算，互为子串算同一条并取更完整的那条（2026-12-25 逐行审读：同一句只差句首「软件」时原样重复） */
function claimFromExpects(expects: string[]): string {
  const out: string[] = []
  const keyOf = (t: string): string => t.replace(/^软件/, '').replace(/[，,。.；;、\s]+$/, '')
  for (const e of expects) {
    for (const c of e.split(/[。；;\n]/).map(s => s.trim()).filter(s => keyOf(s) !== '')) {
      const k = keyOf(c)
      const at = out.findIndex(o => { const ok = keyOf(o); return ok === k || ok.includes(k) || k.includes(ok) })
      if (at < 0) {
        if (out.length >= 2) return affirmative(out.join('，'))
        out.push(c)
      } else if (k.length > keyOf(out[at]).length) {
        out[at] = c
      }
    }
  }
  return affirmative(out.join('，'))
}

/** 肯定化（2026-12-25 用户口径）：证明文字必须是断言句——剥掉疑问词（是否/能否）与「验证…正确性」元陈述；
 *  裸「验证+结果词」只留结果（「验证帧校验正确」→「帧校验正确」） */
/** 断言谓词：片段里没有这些词且以「情况」结尾 → 名词化残句，补「具备」成句（文本简化「非句子→句子」思路，2026-12-25 逐行审读） */
const ASSERT_RE = /正确|成功|正常|一致|完整|达到|符合|通过|满足|失败|不能|不会|未出现|已|可以|能够|能|入库/

/** 逐分句修整：剥「的情况」；以「情况」结尾且没有断言谓词的名词化残句 → 剥「情况」并补「具备」 */
function tidyClauses(text: string): string {
  return text.split(/[，,]/).map(c => {
    let t = c.trim().replace(/的情况$/, '')
    if (t.endsWith('情况')) {
      t = t.slice(0, -2)
      if (t === '') return ''
      if (!ASSERT_RE.test(t)) t = '具备' + t.replace(/^软件/, '')
    }
    // 「具备错误提示及阻止」不是句子（名词 + 动词硬并列）→ 「软件给出错误提示并阻止操作」
    return t.replace(/^具备(.{2,10}?提示)及(阻止|拦截|拒绝)$/, '软件给出$1并$2操作')
  }).filter(t => t !== '').join('，')
}

function affirmative(text: string): string {
  return tidyClauses(text
    .replace(/是否|能否/g, '')   // 先剥疑问词：后面的「验证…成功」判断要看到结果词（2026-12-25 复查发现顺序错了）
    .replace(/验证[^，,。；;]*?正确性[。.；;]*/g, '')
    // 裸「验证」只在两种结构里删：句首的「验证…正确/成功/正常/一致/有效」；「入库/保存/安装…验证成功」这类动宾结构。
    // 名词性的「身份验证」「比对验证」不动（2026-12-25 复查：旧规则把「通过身份验证并正常进入」误删成「通过身份并正常进入」）
    .replace(/(^|[，,。；;]\s*)验证(?=[^，,。；;]{0,40}?(?:正确|成功|正常|一致|有效))/g, '$1')
    .replace(/(?:入库|保存|安装|部署|运行|启动|登录|配置|连接|通信|测试|重启)验证(?=成功|正确|正常|一致|有效)/g, m => m.slice(0, -2))
    // 虚化动词直接删（「进行比对检查」→「比对检查」）
    .replace(/(?:进行|加以|予以|作出)(?=比对|检查|验证|分析|处理|管理|统计|查询|更新|删除|添加|修改|记录|显示|生成|保存|发送|接收|提示|校验|测试|评估|确认|监控|跟踪|控制|优化|调整|配置|部署|安装|运行|执行|计算|判断|识别|转换|解析|导出|导入|上传|下载)/g, '')
    // 句中的「查看」后面就是结果时，「查看」只是动作外壳（「发送完成后查看指令发控状态更新为已发控」→「发送完成后指令发控状态更新为已发控」）
    .replace(/查看(?!到|了|过)(?=[^，,。；;]{0,40}(?:正确|成功|正常|一致|有效|完整|达到|符合|满足|失败|不能|不会|未出现|已|显示|更新|置为|建立|弹出|提示|拒绝|阻止|拦截|终止|发送|恢复|清空|加载|保存))/, '')
    // 原文漏逗号留下的「发送记录发送…」会被读成名词「发送记录」→「发送并记录发送…」
    .replace(/发送记录(?=发送)/, '发送并记录')
    // 原文常见的不通顺写法（2026-12-25 功能行逐行优化）
    .replace(/生成相对应正确的/, '正确生成相应的')                       // 生成相对应正确的指令码 → 正确生成相应的指令码
    .replace(/和(?=[^，,。；;]{0,8}中一致)/, '与')                         // 和文档中一致 → 与文档中一致
    .replace(/读取(?=显示)/, '读取并')                                       // 通过数据库读取显示在软件中 → 读取并显示在软件中
    .replace(/(通过[^，,。；;]{2,10}?校验)和(?=逻辑|功能|性能|格式|参数|业务)/, '$1与')   // 通过完整性校验和逻辑验证（「校验和」是名词，会读岔）
    .replace(/(^|[，,])((?:日志|操作)?记录)存在(?=[^，,。；;]{2,}记录)/g, (_m, sep: string) => sep + '存在')   // 日志记录存在删除日志记录 → 存在删除日志记录
    .replace(/(?<![功性])能(给出|正确|成功|正常|完整|有效)/g, '$1'))       // 软件能正确给出错误提示 → 软件正确给出错误提示（断言句）
    .replace(/[，,]{2,}/g, '，')
    .replace(/^[，,。.；;]+/, '')
    .replace(/[，,。.；;]+$/, '')
}

/** 列4 写法：lines=逐子项一行（默认）；merged=同骨架合并 + 相近要点聚类后并成一段（2026-12-25 用户需求） */
export type ProofMode = 'lines' | 'merged'

interface ProofLine { names: string[]; claim: string }

/** 两串最长公共子串 */
function lcs2(a: string, b: string): string {
  let best = ''
  let end = 0
  let prev = new Int32Array(b.length + 1)
  let cur = new Int32Array(b.length + 1)
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      cur[j] = a[i - 1] === b[j - 1] ? prev[j - 1] + 1 : 0
      if (cur[j] > end) { end = cur[j]; best = a.slice(i - end, i) }
    }
    const t = prev; prev = cur; cur = t
  }
  return best
}

/** 多串最长公共子串：取两两 LCS 中最长且出现在每一串里的那个 */
function lcsAll(list: string[]): string {
  let best = ''
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      const c = lcs2(list[i], list[j])
      if (c.length > best.length && list.every(x => x.includes(c))) best = c
    }
  }
  return best
}

/** 差异片段禁入词：含动词/谓词/否定/结果词的片段说明差异在谓语而不是对象，合并会改意思（2026-12-25 逐行审读发现病句后加严） */
const VARIANT_BLOCK_RE = /已|未|不|无|并|且|被|把|将|为|是|能|会|可|删除|修改|新增|添加|查询|显示|记录|生成|保存|发送|接收|提示|阻止|拦截|校验|加载|执行|进入|返回|更新|移除|解除|绑定|入库|正确|成功|失败|正常|一致|完整|情况|结果|数量|完成|建立|弹出|给出|查看|检查|确认|停止|等待|点击|输入|选择|打开|关闭|输出/

/** 同骨架合并：谓语骨架相同、只换对象的要点并成一条。
 *  骨架 = 全体共有的最长子串 S（≥6 字、各串唯一出现）+ 余下部分的共有子串 T（≥2 字）；
 *  差异片段（对象）不得含标点、≤12 字、不得含动词/谓词/否定词（VARIANT_BLOCK_RE），且已由子项名说明的不再重复；尾部附加语不同则按子项名如实单列。
 *  任何一条不满足就放弃合并（宁可不合并，也不能把没验证的说成验证了）。 */
function mergeSkeleton(lines: ProofLine[]): ProofLine | null {
  const claims = lines.map(l => l.claim)
  const names = lines.flatMap(l => l.names)
  const S = lcsAll(claims)
  if (S.length < 6 || claims.some(c => c.indexOf(S) !== c.lastIndexOf(S))) return null
  const heads = claims.map(c => c.slice(0, c.indexOf(S)))
  const rests = claims.map(c => c.slice(c.indexOf(S) + S.length))
  const T = lcsAll(rests)
  if (T.length < 2 || rests.some(r => r.indexOf(T) !== r.lastIndexOf(T))) return null
  const objs = rests.map(r => r.slice(0, r.indexOf(T)))
  const tails = rests.map(r => r.slice(r.indexOf(T) + T.length))
  if (S.length + T.length < 6 || S.length + T.length < Math.min(...claims.map(c => c.length)) * 0.5) return null
  const variants = [...heads, ...objs]
  if (variants.some(v => v !== '' && (v.length > 12 || /[，,。；;、\s]/.test(v) || VARIANT_BLOCK_RE.test(v)))) return null
  const pick = (vs: string[]): string => {
    const kept: string[] = []
    for (const v of vs) {
      if (v === '' || names.some(nm => nm.includes(v))) continue
      if (!kept.includes(v)) kept.push(v)
    }
    return kept.join('、')
  }
  let tail = ''
  const uniq = [...new Set(tails)]
  if (uniq.length === 1) {
    tail = uniq[0]
  } else {
    const nonEmpty = uniq.filter(t => t !== '')
    const inPlace = nonEmpty.every(t => t.length <= 8) && !/[，,。；;、]$/.test(T) &&
      nonEmpty.every(t => !nonEmpty.some(o => o !== t && o.startsWith(t.slice(0, 2))))
    if (inPlace) {
      tail = nonEmpty.join('、')
    } else {
      const byTail = new Map<string, string[]>()
      lines.forEach((l, i) => {
        const t = tails[i]
        if (t === '') return
        if (!byTail.has(t)) byTail.set(t, [])
        byTail.get(t)!.push(...l.names)
      })
      tail = '，其中' + [...byTail].map(([t, ns]) => ns.join('、') + t.replace(/^并/, '')).join('，')
    }
  }
  return { names, claim: pick(heads) + S + pick(objs) + T + tail }
}

/** 字符二元组集合 / Jaccard 相似度（去标点空白后） */
function bigrams(text: string): Set<string> {
  const t = text.replace(/[\s，,。；;、（）()]/g, '')
  const set = new Set<string>()
  for (let i = 0; i + 1 < t.length; i++) set.add(t.slice(i, i + 2))
  return set
}
function jaccard(a: Set<string>, b: Set<string>): number {
  let inter = 0
  for (const x of a) if (b.has(x)) inter++
  const uni = a.size + b.size - inter
  return uni === 0 ? 0 : inter / uni
}

/** 相近要点聚类：两条要点几乎一样（互为子串或二元组 Jaccard ≥0.85）才并成一条，代表句取组内平均相似度最高的一条 */
function clusterSimilar(lines: ProofLine[]): ProofLine[] {
  const n = lines.length
  const grams = lines.map(l => bigrams(l.claim))
  const parent = lines.map((_, i) => i)
  const find = (i: number): number => {
    while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i] }
    return i
  }
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      if (lines[i].claim === '' || lines[j].claim === '') continue
      const a = lines[i].claim
      const b = lines[j].claim
      if (a.includes(b) || b.includes(a) || jaccard(grams[i], grams[j]) >= 0.85) parent[find(i)] = find(j)
    }
  }
  const groups = new Map<number, number[]>()
  for (let i = 0; i < n; i++) {
    const r = find(i)
    if (!groups.has(r)) groups.set(r, [])
    groups.get(r)!.push(i)
  }
  const out: ProofLine[] = []
  for (const idxs of [...groups.values()].sort((x, y) => x[0] - y[0])) {
    if (idxs.length === 1) { out.push(lines[idxs[0]]); continue }
    let rep = idxs[0]
    let best = -1
    for (const i of idxs) {
      let sum = 0
      for (const j of idxs) if (j !== i) sum += jaccard(grams[i], grams[j])
      const score = sum / (idxs.length - 1) + (lines[i].claim.length > lines[rep].claim.length ? 0.01 : 0)
      if (score > best) { best = score; rep = i }
    }
    out.push({ names: idxs.flatMap(i => lines[i].names), claim: lines[rep].claim })
  }
  return out
}

/** 合并成段：先同骨架合并（原序贪心），剩下的再做相近要点聚类 */
function mergeLines(lines: ProofLine[]): ProofLine[] {
  const used = new Array<boolean>(lines.length).fill(false)
  const step1: ProofLine[] = []
  for (let i = 0; i < lines.length; i++) {
    if (used[i]) continue
    let group = [lines[i]]
    let merged: ProofLine | null = null
    for (let j = i + 1; j < lines.length; j++) {
      if (used[j] || lines[j].claim === '' || lines[i].claim === '') continue
      const m = mergeSkeleton([...group, lines[j]])
      if (m !== null) { group = [...group, lines[j]]; merged = m; used[j] = true }
    }
    if (merged !== null) { used[i] = true; step1.push(merged) } else step1.push(lines[i])
  }
  return clusterSimilar(step1)
}

/** 一个子项的证明素材：名称 + 三级要点来源（描述 → 记录期望 → 大纲步骤期望） */
interface ProofSub { name: string; rawName: string; desc: string; expects: string[][] }

/** 大纲子项描述原文（没匹配到记录的子项按它写出）：去换行与句末标点 */
const plainDesc = (t: string): string => t.replace(/\s+/g, ' ').replace(/[。.；;，,]+$/, '').trim()

/** 列4 证明正文（2026-12-25 韩总口径：语义重点=测试项描述的子项描述）：
 *  lines=逐子项一行「子项名：结果要点」；merged=合并成段（见 mergedText）。
 *  描述给不出要点时取记录期望，再取大纲步骤期望；不编号、不写导语与计数。无子项返回空串。
 *  没匹配到记录的子项不进证明文字（2026-12-25 口径）→ 2026-12-26 用户改口：按大纲子项描述原文写出。 */
function proofText(it: TestItem, myRows: CaseRow[], key: string, f: RoundAgg, mode: ProofMode): string {
  if (myRows.length === 0) return ''
  const passed = f.passedCases.get(key) ?? new Set<string>()
  const failed = f.failedCases.get(key) ?? new Set<string>()
  const descById = new Map(it.description.entries.map(e => [e.itemId, e.summary]))
  const subs: ProofSub[] = []
  const noRec: ProofSub[] = []
  for (const r of myRows) {
    const rec = f.caseRecs.get(r.caseId)
    const sub: ProofSub = {
      // 用例标题缺失（方法格没有标题行、整格按单个用例处理）时用测试项名顶上，避免出现「：要点」这种缺主语的行
      name: shortSubName(r.mingcheng) || shortSubName(it.name) || it.name,
      rawName: r.mingcheng,
      desc: descById.get(r.itemId) ?? '',
      expects: [rec?.expects ?? [], r.steps.map(st => st.expect)]
    }
    if (!passed.has(r.caseId) && !failed.has(r.caseId)) { noRec.push(sub); continue }
    subs.push(sub)
  }
  // 没匹配到记录的子项：子项名 + 大纲子项描述原文；描述也没有的填「/」（空不留白）；重复行去重
  const noRecText = [...new Set(noRec.map(s => {
    const d = plainDesc(s.desc !== '' ? s.desc : it.description.shared ?? '')
    if (d !== '') return s.name + '：' + d
    return s.name === '' ? '/' : s.name + '：/'
  }))]
  // 接口测试固定口径：说明异常场景下也能正确丢弃或处理（2026-12-25 用户口径；大纲/记录里已有异常子项时不重复）；
  // 一个子项都没匹配到记录时不加——没有记录支撑的断言不能写进报告
  const ifaceNote = subs.length > 0 && it.typeName === '接口测试' && !subs.some(s => ABNORMAL_NAME_RE.test(s.rawName))
  if (mode === 'lines') {
    const groups: ProofLine[] = []
    const groupOf: number[] = []
    for (const s of subs) {
      const claim = mergedClaim(s)
      const last = groups[groups.length - 1]
      if (last !== undefined && last.claim === claim) { last.names.push(s.name); groupOf.push(groups.length - 1); continue }
      groups.push({ names: [s.name], claim })
      groupOf.push(groups.length - 1)
    }
    const lines = groups.map(grp => {
      const names = grp.names.join('、')
      return names + (grp.claim === '' || names === '' ? '' : '：' + grp.claim)
    })
    const all = ifaceNote ? [...lines, IFACE_NOTE] : lines
    if (all.join('').length + 10 < THIN_LEN) {
      const byGroup = new Map<number, string[]>()
      for (const p of pickExtras(subs, all)) {
        if (!byGroup.has(groupOf[p.sub])) byGroup.set(groupOf[p.sub], [])
        byGroup.get(groupOf[p.sub])!.push(p.text)
      }
      for (const [g, ex] of byGroup) lines[g] += (groups[g].claim === '' ? '：' : '，') + mergeByPrefix(ex).join('，')
    }
    const text = lines.join('\n')
    const head = text === '' || !ifaceNote ? text : text + '\n' + IFACE_NOTE
    return noRecText.length === 0 ? head : (head === '' ? '' : head + '\n') + noRecText.join('\n')
  }
  const head = mergedText(subs, ifaceNote)
  return noRecText.length === 0 ? head : (head === '' ? '' : head + '；') + noRecText.join('；')
}

/** 结果谓词：分句里有这些词才算说了结果（没有而只有「查看/比对检查」的是操作过程，不是结果） */
const RESULT_RE = /正确|成功|正常|一致|有效(?!载荷)|完整|达到|符合|满足|失败|不能|不会|无法|未出现|未发生|已|通过|完成|入库|显示|置为|建立|弹出|提示|拒绝|阻止|拦截|终止|发送|恢复|清空|加载|保存/

/** 纯操作分句（只说做了什么、没说结果）：末尾是检查动作且全句无结果谓词；或主干是「查看/核实/确认/观察 X」且 X 里无结果谓词。
 *  「可以查看…」「…和…查看」这类查看不是主干，不算。 */
function isActionOnly(c: string): boolean {
  if (/(?:可以|能够|能|可)(?:查看|检查|核实|确认|观察)/.test(c)) return false
  if (/(?:比对检查|检查|比对|查看|核实|确认|观察|编制|测试|验证)$/.test(c)) return !RESULT_RE.test(c)
  const m = [...c.matchAll(/(?<![和及与或、的])(?:查看|核实|确认|观察)|(?:^|[后时再并且先])检查/g)].pop()
  return m !== undefined && !RESULT_RE.test(c.slice(m.index + m[0].length))
}

/** 合并成段的要点：按 描述 → 记录期望 → 大纲步骤 取第一份「有结果」的内容；全是操作过程时返回空串 */
function mergedClaim(s: ProofSub): string {
  for (const src of [claimOf(s.desc), claimFromExpects(s.expects[0]), claimFromExpects(s.expects[1])]) {
    const kept = src.split(/[，,]/).map(c => c.trim()).filter(c => c !== '' && !isActionOnly(c)).join('，')
    if (kept === '') continue
    // 记录期望常以「检查/查看…」开头，后半句才是结果 → 剥掉开头的检查动作
    return kept.replace(/^(?:查看|检查|确认|观察)(?=.{2,30}(?:正确|成功|正常|一致|有效|完整|达到|符合|满足|失败|不能|不会|未出现|已))/, '')
  }
  return ''
}

/** 偏薄的行补内容（2026-12-25 用户拍板：只补偏薄的行）：证明文字不到 80 字时，从记录期望里取没被覆盖的要点，全行最多 3 条 */
const THIN_LEN = 80
const MAX_EXTRA = 3

/** 记录期望 → 全部要点（逐条肯定化、筛掉纯操作分句；去重按「去句首软件 + 去句尾标点」互为子串算同一条） */
function expectPoints(expects: string[]): string[] {
  const keyOf = (t: string): string => t.replace(/^软件/, '').replace(/[，,。.；;、\s]+$/, '')
  const seen: string[] = []
  const out: string[] = []
  for (const e of expects) {
    for (const c of e.split(/[。；;\n]/).map(s => s.trim()).filter(s => keyOf(s) !== '')) {
      const k = keyOf(c)
      if (seen.some(o => { const ok = keyOf(o); return ok === k || ok.includes(k) || k.includes(ok) })) continue
      seen.push(c)
      const t = affirmative(c).split(/[，,]/).map(x => x.trim()).filter(x => x !== '' && !isActionOnly(x)).join('，')
        .replace(/^(?:查看|检查|确认|观察)(?=.{2,30}(?:正确|成功|正常|一致|有效|完整|达到|符合|满足|失败|不能|不会|未出现|已))/, '')
      if (t.length >= 6) out.push(t)
    }
  }
  return out
}

const coverKey = (t: string): string => t.replace(/[\s，,。.；;、（）()]/g, '').replace(/^软件/, '')
/** 两条要点是否重复：去标点后互含；或二元组相似度 ≥0.5 且不是「同一主体 + 不同对象」的并列事实 */
function isDuplicate(a: string, b: string): boolean {
  const k = coverKey(a)
  const pk = coverKey(b)
  if (k.includes(pk) || pk.includes(k)) return true
  if (jaccard(bigrams(a.replace(/^软件/, '')), bigrams(b.replace(/^软件/, ''))) < 0.5) return false
  let cp = 0
  while (cp < k.length && cp < pk.length && k[cp] === pk[cp]) cp++
  return cp < 6 || k.slice(cp).includes(pk.slice(cp)) || pk.slice(cp).includes(k.slice(cp))
}

/** 记录期望要点是否已被现有证明覆盖：去标点后互含（去掉「均/都/全部」这类总括词后也算）、与某条要点重复，
 *  或与某条要点同一「主体 + 谓语」开头（≥8 字，泛称已包含具体对象） */
function isCovered(extra: string, pieces: string[]): boolean {
  const k = coverKey(extra)
  const all = coverKey(pieces.join(''))
  if (all.includes(k)) return true
  const k2 = k.replace(/均|都|全部|所有|各|每/g, '')
  if (k2 !== k && all.includes(k2)) return true
  for (const p of pieces) {
    for (const c of p.split(/[，,]/)) {
      const pk = coverKey(c)
      if (pk.length < 4) continue
      let cp = 0
      while (cp < k.length && cp < pk.length && k[cp] === pk[cp]) cp++
      if (cp >= 8 || isDuplicate(extra, c)) return true
    }
  }
  return false
}

/** 按子项顺序取没被现有证明覆盖的记录期望要点，全行最多 MAX_EXTRA 条（absorbed = 已并进操作枚举/异常归并的要点） */
function pickExtras(subs: ProofSub[], pieces: string[], absorbed: string[] = []): Array<{ sub: number; text: string }> {
  const out: Array<{ sub: number; text: string }> = []
  for (let i = 0; i < subs.length && out.length < MAX_EXTRA; i++) {
    for (const e of expectPoints(subs[i].expects[0])) {
      if (out.length >= MAX_EXTRA) break
      if (isCovered(e, pieces) || absorbed.some(a => isCovered(e, [a])) || out.some(p => isDuplicate(e, p.text))) continue
      out.push({ sub: i, text: e })
    }
  }
  return out
}

/** 共有前缀合并：同一「主体 + 正确接收到/正确显示/成功导出/正确生成」后面跟不同的短对象（名词，无标点无连词）时，
 *  对象并成顿号列举（被测软件正确接收到 A、B、C）；对象共有的前缀只留第一项，剥完不足 4 字的还原；对象互相包含的不合并 */
const PREFIX_MERGE_RE = /^(.*(?:正确接收到|正确显示|成功导出|正确生成))([^，,。；;、并|且|或|及|和|与]{2,16})$/
function mergeByPrefix(lines: string[]): string[] {
  const groups = new Map<string, string[]>()
  for (const l of lines) {
    const m = PREFIX_MERGE_RE.exec(l)
    if (m === null) continue
    if (!groups.has(m[1])) groups.set(m[1], [])
    groups.get(m[1])!.push(m[2])
  }
  const merged = new Map<string, string>()
  for (const [prefix, objs] of groups) {
    if (objs.length < 2) continue
    let pre = ''
    const minLen = Math.min(...objs.map(o => o.length))
    for (let len = 2; len < minLen; len++) if (objs.every(o => o.startsWith(objs[0].slice(0, len)))) pre = objs[0].slice(0, len)
    const out = objs.map((o, i) => (i === 0 || pre === '' || !o.startsWith(pre) || o.length - pre.length < 4) ? o : o.slice(pre.length))
    if (out.some((o, i) => out.some((u, j) => j !== i && (u.includes(o) || o.includes(u))))) continue
    const text = prefix + out.join('、')
    for (const o of objs) merged.set(prefix + o, text)
  }
  const res: string[] = []
  for (const l of lines) {
    const t = merged.get(l) ?? l
    if (!res.includes(t)) res.push(t)
  }
  return res
}

/** 通用结论型要点：整句只是「对象 + 正确/成功/正常（+ 记录日志/入库…）」，操作本身要靠子项名说明 */
const GENERIC_RE = /^(.{0,10}?)(?:正确|成功|正常)?(并记录日志|入库并记录日志|记录日志|并入库|入库|并保存|保存)$/
const GENERIC_END_RE = /^(.{0,10}?)(?:正确|成功|正常)(?:显示)?$/
const GENERIC3_RE = /^(成功|正确|正常)(.{0,10})$/
const GENERIC_BAD_RE = /[，,、。；;未不无非]|失败|错误|异常|正确|成功|正常/

function genericTail(claim: string): string | null {
  if (/[，,]/.test(claim)) return null
  const m = GENERIC_RE.exec(claim)
  if (m !== null && !GENERIC_BAD_RE.test(m[1])) return m[2]
  const e = GENERIC_END_RE.exec(claim)
  if (e !== null && !GENERIC_BAD_RE.test(e[1])) return ''
  const m3 = GENERIC3_RE.exec(claim)
  if (m3 !== null && !GENERIC_BAD_RE.test(m3[2])) return ''
  return null
}

/** 子项名枚举：取「-」后的具体操作；多数共有的前缀只留在第一项（参数新增、修改、删除），
 *  剥完与别的项重名或互含的还原（指令删除、模板删除不能并成「删除、模板删除」）。去重后不足两项返回 null（「均」要有并列项） */
function enumNames(names: string[]): string | null {
  const list = names.map(n => { const i = n.lastIndexOf('-'); return (i >= 0 ? n.slice(i + 1) : n).replace(/模版/g, '模板') })
  const count = new Map<string, number>()
  for (const n of list) for (let len = 2; len < n.length; len++) { const p = n.slice(0, len); count.set(p, (count.get(p) ?? 0) + 1) }
  let prefix = ''
  for (const [p, c] of count) if (c >= 2 && c * 3 >= list.length * 2 && p.length > prefix.length) prefix = p
  const out = list.map((n, i) => (i === 0 || prefix === '' || !n.startsWith(prefix)) ? n : n.slice(prefix.length))
  for (let i = 1; i < out.length; i++) {
    if (out[i] !== list[i] && out.some((u, j) => j !== i && (u.includes(out[i]) || out[i].includes(u)))) out[i] = list[i]
  }
  const uniq = [...new Set(out)]
  return uniq.length >= 2 ? uniq.join('、') : null
}

/** 同一子项内的并列分句先做同骨架合并（软件提示输入非法并拒绝保存，软件提示输入超长并拒绝保存 → 软件提示输入非法、超长并拒绝保存） */
function mergeClauses(claim: string): string {
  const parts = claim.split('，')
  if (parts.length < 2) return claim
  return mergeLines(parts.map(c => ({ names: [], claim: c }))).map(m => m.claim).join('，')
}

/** 异常场景类：子项名带「异常/边界」，且要点是「操作未生效/被拒绝」的单句 */
const ABNORMAL_NAME_RE = /异常|边界/
const BLOCK_RE = /拒绝|阻止|拦截|终止|不入库|未入库|未保存|未创建|未删除|未修改|未新增|未添加|失败|不能|无法|停止/
const NO_RESULT_RE = /未查询到|查询不到|无查询结果/
const ABNORMAL_CUE_RE = /提示|拒绝|阻止|拦截|终止|不入库|未入库|未保存|未创建|未删除|未修改|未新增|未添加|失败|不能|无法|停止|未查询到|查询不到/
const NEGATIVE_RE = /失败|未(?!出现|发生)|不能|无法/
/** 接口测试固定补的一句（大纲/记录里没有异常子项时用） */
const IFACE_NOTE = '异常场景下也能正确丢弃或处理'

/** 合并成段（2026-12-25 用户看样后口径 + 三轮逐行审读）：抽取 → 筛除 → 归类 → 合并
 *  1. 筛掉只说操作过程的分句；整句取不到结果时退到记录期望/大纲步骤；
 *  2. 通用结论型要点（「查询结果正确」「修改成功并记录日志」）并成一句「操作枚举均正确/成功」，不逐条罗列；
 *  3. 异常场景要点不写「新增失败并弹出错误提示」这类像故障的话，统一成「异常操作均被正确拦截（并给出错误提示）」，
 *     混有「未查询到结果」这类没有被拦截的预期结果时用「异常操作均得到正确处理」；
 *  4. 其余具体要点同骨架合并 + 相近聚类后，按 GB/T 15834 标点层次连成一段。 */
function mergedText(subs: ProofSub[], ifaceNote = false): string {
  const items = subs.map(s => ({ ...s, claim: mergedClaim(s), abnormal: ABNORMAL_NAME_RE.test(s.rawName) }))
  const generic = items.filter(x => !x.abnormal && genericTail(x.claim) !== null)
  const abnSum = items.filter(x => x.abnormal && !/[，,]/.test(x.claim) && x.claim.length <= 24 && (BLOCK_RE.test(x.claim) || NO_RESULT_RE.test(x.claim)))
  let enumText: string | null = null
  if (generic.length >= 2) {
    const tails = new Set(generic.map(g => genericTail(g.claim) ?? ''))
    const tail = tails.size === 1 && !tails.has('') ? [...tails][0] : ''
    const verdict = generic.every(g => g.claim.includes('成功')) ? '均成功' : '均正确'
    const names = enumNames(generic.map(g => g.name))
    enumText = names === null ? null : names + verdict + tail
  }
  const listed = enumText !== null
  let enumPos = -1
  // 异常要点归并成一句的条件：≥2 条，或单条但写法像故障（失败/未…/「具备…」残句）
  const abnMerged = abnSum.length >= 2 || (abnSum.length === 1 && (NEGATIVE_RE.test(abnSum[0].claim) || /^具备/.test(abnSum[0].claim)))
  const rest: ProofLine[] = []
  const restSub: number[] = []
  const abnOthers: string[] = []
  const abnOtherSubs: number[] = []
  items.forEach((x, i) => {
    if (listed && generic.includes(x)) { if (enumPos < 0) enumPos = rest.length; return }
    if (abnMerged && abnSum.includes(x)) return
    if (x.claim === '') { rest.push({ names: [x.name], claim: '' }); restSub.push(i); return }
    // 异常场景的要点单独留着时必须点明场景，否则会被读成前面正常操作的结果。
    // 只给「有错误提示/被拒绝/未生效」这类异常结果的要点加；要点里已写明「异常」的不重复加；
    // 名字带「异常」但内容是正常流程结果的（绑定入库并记录日志）不加
    if (x.abnormal) {
      abnOthers.push(ABNORMAL_CUE_RE.test(x.claim) && !x.claim.includes('异常') ? '异常场景下，' + x.claim : x.claim)
      abnOtherSubs.push(i)
      return
    }
    // 「具备…」没有主语（省略不当即主语残缺）→ 补上子项名
    const claim = /^(?:具备|具有|支持)/.test(x.claim) ? x.name + x.claim : x.claim
    rest.push({ names: [x.name], claim: mergeClauses(claim) })
    restSub.push(i)
  })
  // 一个要点都取不到的子项只写子项名（保证每格都有实质内容，不只剩结论）
  const textOf = (grp: ProofLine): string => grp.claim === '' ? grp.names.join('、') + '测试已执行' : grp.claim
  /** 标点层次按 GB/T 15834—2011：分句内部没有逗号 → 分句间用逗号；分句内部已有逗号、用逗号分不清层次 → 用分号 */
  const joinPieces = (list: string[]): string => {
    let text = ''
    let prev = ''
    for (const piece of list) {
      if (text === '') text = piece
      else text += (prev.includes('，') || piece.includes('，') ? '；' : '，') + piece
      prev = piece
    }
    return text
  }
  const assemble = (looseNormal: string[], abnExtra: Map<number, string[]>, byName: Map<string, string>): string[] => {
    const out: string[] = []
    const push = (text: string): void => {
      if (!out.some(x => x.replace(/^软件/, '') === text.replace(/^软件/, ''))) out.push(text)
    }
    // 补充要点接在各自子项的要点后面（合并成一条的子项接在合并后的要点后面）
    const withExtra = (grp: ProofLine): string => {
      const ex = grp.names.map(n => byName.get(n)).filter((t): t is string => t !== undefined).join('，')
      return textOf(grp).replace(/[，,。.；;、]+$/, '') + (ex === '' ? '' : '，' + ex)
    }
    const cut = listed ? enumPos : rest.length
    for (const grp of mergeLines(rest.slice(0, cut))) push(withExtra(grp))
    if (enumText !== null) push(enumText)
    for (const grp of mergeLines(rest.slice(cut))) push(withExtra(grp))
    out.push(...looseNormal)
    out.push(...abnOthers.map((t, i) => { const ex = abnExtra.get(abnOtherSubs[i]); return ex !== undefined ? t + '，' + ex.join('，') : t }))
    if (ifaceNote && abnSum.length === 0 && abnOthers.length === 0) out.push(IFACE_NOTE)
    if (abnMerged) {
      const head = abnSum.length >= 2 ? '异常操作均' : '异常操作'
      out.push(abnSum.every(x => BLOCK_RE.test(x.claim))
        ? head + '被正确拦截' + (abnSum.every(x => x.claim.includes('提示')) ? '并给出错误提示' : '')
        : head + '得到正确处理')
    }
    return out
  }
  let pieces = assemble([], new Map(), new Map())
  // 偏薄的行补内容：整格字数（含结论）不到 80 字时，从记录期望里取没被覆盖的要点，全行最多 3 条；
  // 接在各自子项的要点后面（已并进操作枚举或已归并成一句的异常子项不补）
  if (joinPieces(pieces).length + 10 < THIN_LEN) {
    const absorbed = [...(listed ? generic : []), ...(abnMerged ? abnSum : [])].map(x => x.claim)
    const bySub = new Map<number, string[]>()
    for (const p of pickExtras(subs, pieces, absorbed)) {
      if (!bySub.has(p.sub)) bySub.set(p.sub, [])
      bySub.get(p.sub)!.push(p.text)
    }
    const byName = new Map<string, string>()
    const looseNormal: string[] = []
    const abnExtra = new Map<number, string[]>()
    for (const [sub, list] of bySub) {
      const text = mergeByPrefix(list).join('，')
      if (restSub.includes(sub)) byName.set(subs[sub].name, text)
      else if (abnOtherSubs.includes(sub)) abnExtra.set(sub, [text])
      else if (!items[sub].abnormal) looseNormal.push(text)
    }
    pieces = assemble(mergeByPrefix(looseNormal), abnExtra, byName)
  }
  return joinPieces(pieces)
}

/** 需求描述里的条目编号（a）b）c）/ 1）2）/（1）/ ① / 一、…）：列3 只留内容，编号出现在句首或分句开头时剥掉
 *  （2026-12-26 用户：同事写大纲需求喜欢用 a）这种编号）。数字后带小数点的不碰（3.5 秒不是编号）；
 *  编号前后的空白只认空格/制表符，不吃换行——换行是段落结构，丢了会让精简档把整段当成一句。 */
const ENUM_MARK_RE = /(^|[\n。；;！？!?，,、:：])[ \t　]*(?:[（(][ \t　]*(?:[a-zA-Z]{1,3}|[0-9]{1,2})[ \t　]*[）)]|[a-zA-Z]{1,3}[ \t　]*[）).．、]|[0-9]{1,2}[ \t　]*[）)、]|[①②③④⑤⑥⑦⑧⑨⑩⑪⑫]|[一二三四五六七八九十]{1,3}、)[ \t　]*/g
const stripEnumMarks = (t: string): string => t.replace(ENUM_MARK_RE, '$1')

/** 表38 列3 取文（按模式）：'--' 占位与空串一律置空 */
function metricOf(raw: string, mode: DescMode): string {
  const t = stripEnumMarks(raw === '--' ? '' : raw)
  if (mode === 'full') return t.trim() === '' ? '' : t
  if (mode === 'brief') return briefTrim(t)
  return mode === 'smart' ? smartTrim(t) : clipLong(t)
}

/** 精简档（2026-11-29 用户口径「需求也不需要那么多内容」默认档）：句级提取后再只保留累计
 *  ≤120 字的需求关键句（句子完整保留，超限即停并附省略标记）——表38 一行的体量级 */
function briefTrim(text: string): string {
  const base = smartTrim(text)
  const body = base.split('\n').filter(l => !l.startsWith('……（')).join('\n')
  if (body === '') return body
  const sentences = splitSentences(body)
  const out: string[] = []
  let n = 0
  for (const s of sentences) {
    if (n + s.length > 120 && out.length > 0) break
    out.push(s)
    n += s.length
    if (n >= 120) break
  }
  if (out.length === 0) return body.length > 120 ? body.slice(0, 120) + '……' : body
  let joined = out.join('')
  // 单句超 120 且无句读切不开时（长枚举段），整体硬截兜底：优先在 120 字内最后一个分句边界收尾，不在词中间断
  if (joined.length > 124) {
    const cut = joined.slice(0, 120)
    const at = Math.max(cut.lastIndexOf('，'), cut.lastIndexOf('；'), cut.lastIndexOf('、'))
    if (at >= 72) {
      joined = cut.slice(0, at + 1) + '……'
    } else {
      // 没有可用的分句边界：不在数字/英文词中间断开（2026-12-26 复查：硬截会把标识、英文词劈成两半）
      let end = cut.length
      while (end > 0 && /[A-Za-z0-9.]/.test(cut[end - 1]) && /[A-Za-z0-9.]/.test(joined[end] ?? '')) end--
      joined = cut.slice(0, end) + '……'
    }
  }
  return n >= 120 && body.length > n ? joined + '\n……（详见需求规格说明）' : joined
}

/** 未测试项诊断：逐个大纲用例找记录里同名 / 同基形的候选，说明差在哪（标识尾号、多一段、类型码、追踪项）以及候选是否已挂到别处 */
function diagnoseUntested(it: TestItem, myRows: CaseRow[], records: RecordCase[], agg: RoundAgg): { cases: string[]; hints: string[] } {
  const clean = (t: string): string => t.replace(/[\s\u200b-\u200d\u2060]/g, '')
  /** 用例名是否同一个：归一后相等或互含（≥4 字）；一个带「异常」一个不带的不算 */
  const sameName = (a: string, b: string): boolean => {
    const x = clean(a)
    const y = clean(b)
    if (x === y) return true
    if (x.length < 4 || y.length < 4) return false
    if (x.includes('异常') !== y.includes('异常')) return false
    return x.includes(y) || y.includes(x)
  }
  const norm = (id: string): string => clean(id).replace(/-/g, '_').toUpperCase()
  const base = (id: string): string => norm(id).replace(/_\d+$/, '')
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
    const sameBase = all.filter(x => base(x.rec.caseId) === base(r.caseId) || segDropVariants(base(x.rec.caseId)).some(v => v.variant === base(r.caseId)))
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

/** 表34 的固定类型列（模板形状固定，其余类型只进总计并告警） */
const T34_COLS = ['文档审查', '功能测试', '性能测试', '人机交互界面测试']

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
    return { t26Type: t, t26Total: total, t26Exec: exec, t26Unexec: total - exec, t26Pass: (f.passStepsByType.get(t) ?? 0), t26Fail: fail }
  })
  const t26S = t26Rows.reduce((a, r) => ({
    total: a.total + r.t26Total, exec: a.exec + r.t26Exec, unexec: a.unexec + r.t26Unexec,
    pass: a.pass + r.t26Pass, fail: a.fail + r.t26Fail
  }), { total: 0, exec: 0, unexec: 0, pass: 0, fail: 0 })

  // —— 问题口径（2026-11-22 拍板）：按首轮不通过统计，用例 = 步骤行 ——
  const N = [...f.failStepsByType.values()].reduce((a, b) => a + b, 0)
  // 归零/遗留：回归记录里这些用例通过 → 归零；未上传回归 → 全部遗留待人工核验
  let regZero = 0
  if (g !== null) {
    for (const [key, caseIds] of f.failedCases) {
      const gPassed = g.passedCases.get(key) ?? new Set<string>()
      const gFailed = g.failedCases.get(key) ?? new Set<string>()
      for (const id of caseIds) {
        if (gPassed.has(id) && !gFailed.has(id)) regZero++
      }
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
      const idx = T34_COLS.indexOf(type)
      if (idx >= 0) q34['q34General' + T34_KEYS[idx]] = n
      else unmatched34.push(type + ' ' + n + ' 个')
    }
    q34.q34GeneralZero = regZero
    q34.q34GeneralLeft = regLeft
    for (const c of T34_KEYS) q34['q34Sum' + c] = q34['q34General' + c]
    q34.q34SumZero = regZero
    q34.q34SumLeft = regLeft
    if (unmatched34.length > 0) {
      issues.info('REPORT_T34_UNMATCHED', '表34 类型列为固定四种，以下测试类型的未通过用例只计入总计行：' + unmatched34.join('、'))
    }
  }
  if (N > 0) {
    issues.warning('REPORT_LEVEL_ASSUMED',
      '共 ' + N + ' 个问题按首轮不通过统计（用例=步骤行）。记录问题单未提供等级与类型字段，已按「一般问题 / 其他问题」默认归类（样例报告惯例），请按实际分布人工核对 2.1 综述与表33/表34')
  }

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

  for (const it of parsed.items) {
    // 静态四类（文档审查/静态分析/代码审查/代码走查）不进需求符合性表（2026-12-25 用户口径）
    if (STATIC_TYPES.has(it.typeName)) continue
    const key = keyOf(it.itemId, it.chapter)
    const myRows = rowsOfKey.get(key) ?? []
    const failed = f.failedCases.get(key) ?? new Set<string>()
    const passed = f.passedCases.get(key) ?? new Set<string>()
    if (FIG_RE.test(it.reqDesc)) figReqNames.push(it.name)
    let result: string
    /** 列4 = 逐子项证明行 + 结论「经过测试，符合需求」（2026-12-25 韩总口径 + 用户看样后口径） */
    const proof = proofText(it, myRows, key, f, proofMode)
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
    // 列3 功能性能指标 = 需求描述精简（批注59 口径不变；记录证明进列4 不进列3）
    const metric = metricOf(it.reqDesc, descMode)
    if (descMode !== 'full' && metric !== normDesc(stripEnumMarks(it.reqDesc))) {
      changedDescs.push({ name: it.name, len: it.reqDesc.length })
    }
    // 空单元格不留白：来源/需求描述为空时填「/」（2026-12-25 用户看样后口径）
    const source = it.traceRaw.trim()
    out.push({
      no: out.length + 1,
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
      ? changedDescs.length + ' 个测试项的需求描述已按「智能精简」提取关键内容、省略处理流程等部分（原文最长 ' + maxLen + ' 字），表38 对应行已附省略标记；如需全文可在页面「需求描述较长时」切换后重新生成'
      : descMode === 'brief'
        ? changedDescs.length + ' 个测试项的需求描述已按「关键精简」只保留需求关键句（每项约 120 字以内，原文最长 ' + maxLen + ' 字），表38 对应行已附省略标记；如需更完整可切换「智能精简」或「全文保留」后重新生成'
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
    // 1.7.3：全量类型清单 + 类型数 + 测试项数（步骤行口径）
    p173Types: allTypesText,
    p173TypeCount: typeOrder.length,
    p173Items: outlineSteps,
    // 1.7.4：设计用例数（步骤行）
    p174Cases: outlineSteps,
    // 2.1 综述：问题按首轮不通过统计，等级/类型默认归类
    p21Total: N, p21Major: 0, p21Severe: 0, p21General: N, p21Suggest: 0,
    p21Req: 0, p21Design: 0, p21Doc: 0, p21Code: 0, p21Data: 0, p21Other: N,
    // 2.2.4.1.1 文档审查（静态）
    p221Designed: docDesigned, p221Exec: docExec, p221Failed: docFail,
    // 2.2.4.4.1 动态测试（不含静态四类）
    p244Cases: t26S.total,
    p244ExecPhrase: t26S.unexec === 0 ? '全部执行完成' : '执行' + t26S.exec + '个、未执行' + t26S.unexec + '个',
    p244Types: dynamicTypesText,
    p244TypeCount: dynamicTypes.length,
    // 2.3 b/c：需求分析/设计阶段（动态类型清单 + 步骤行数）
    p23bTypes: dynamicTypesText,
    p23bTypeCount: dynamicTypes.length,
    p23bItems: outlineSteps,
    p23cCases: outlineSteps,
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

  return { rows: out, t26Rows, vars, stats, issues: issues.issues, untestedDiag }
}

/** 告警里的人名列表：全量太长，前 6 个 + 「等 N 项」 */
function joinNames(names: string[]): string {
  const head = names.slice(0, 6).join('、')
  return names.length > 6 ? head + ' 等 ' + names.length + ' 项' : head
}


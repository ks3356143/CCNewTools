/**
 * 工具四「报告统计与需求符合性」核心（SRS/设计/14）：
 * 大纲 + 首轮测试记录 +（可选）回归测试记录 → 报告批注位置渲染数据。
 * v2（2026-11-22 用户七点反馈）：
 *  ① 用例数口径 = 大纲/记录用例表的**步骤行数**（每个步骤行算一个用例）；
 *  ② 静态类型 = 文档审查/静态分析/代码审查/代码走查，其余为动态测试（2.2.4.4.1 与表26 只算动态）；
 *  ③ 2.1 综述问题按首轮不通过统计：总数 = 首轮不通过步骤行数，等级按「一般问题」、类型按「其他问题」
 *     默认归类（记录问题单无等级/类型字段，出告警请人工核对）；
 *  ④ 表38 列4 = 首轮记录用例的「期望结果与评估标准」文字（不含图片，解析层只读文字）；
 *     首轮有不通过的行写「经过测试符合要求」（不写未通过），界面提示尽量上传回归记录；
 *  ⑤ 表26 按动态类型逐行统计 + 小计；表33/34 按上述默认归类填数。
 */
import type { ParsedOutline, GlobalParams, Issue } from '../domain.ts'
import { IssueCollector } from '../domain.ts'
import { convertToTemplateData } from '../convert/index.ts'
import type { CaseRow } from '../convert/rows.ts'
import type { RecordCase } from '../parse/record.ts'
import { FAIL_RE, matchRow, newMatchCursor } from '../regress/build.ts'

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

export interface ConfData {
  rows: ConfRow[]
  t26Rows: T26Row[]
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
  /** 项键 → 各用例表证明（用例名+执行步数，按记录出现序；列4「每用例一条」用） */
  caseProofs: Map<string, Array<{ name: string; steps: number }>>
  /** 项键 → 各用例表的步骤期望全文（列3「测评结果」提炼原料，2026-11-29 BCD星金标准口径） */
  caseExpects: Map<string, string[]>
  matched: number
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
    caseProofs: new Map(), caseExpects: new Map(), matched: 0
  }
  const cursor = newMatchCursor()
  /** 项名与追踪名归一比对：去空白后互含（关键词检索 ↔ 关键词检索测试项），长度 ≥3 防误配 */
  const nameHit = (itemName: string, traceName: string): boolean => {
    const a = itemName.replace(/\s+/g, '')
    const b = traceName.replace(/\s+/g, '')
    return a.length >= 3 && b.length >= 3 && (a.includes(b) || b.includes(a))
  }
  for (const rec of records) {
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
    agg.matched++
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
    // 每用例表证明材料：用例名+步数（列4 汇总用）+ 全部步骤期望（列3「操作+结果」提炼原料）
    if (exec > 0) {
      if (!agg.caseProofs.has(key)) agg.caseProofs.set(key, [])
      agg.caseProofs.get(key)!.push({ name: rec.caseName, steps: exec })
      if (!agg.caseExpects.has(key)) agg.caseExpects.set(key, [])
      agg.caseExpects.get(key)!.push(rec.stepExpects.map(s => s.trim()).filter(s => s !== '').join('\n'))
    }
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
function dedupeProof(text: string): string {
  const sentences = text.split('\n').flatMap(splitSentences)
  const out: string[] = []
  let n = 0
  for (const s of sentences) {
    if (n + s.length > 120 && out.length > 0) break
    out.push(s)
    n += s.length
    if (n >= 120) break
  }
  for (let i = 0; i < out.length - 1; i++) {
    if (!/[。！？；!?;]$/.test(out[i]!)) out[i] = out[i]!.replace(/$/, '；')
  }
  const joined = out.join('')
  if (joined.length > 124) return joined.slice(0, 120) + '……'
  return n >= 120 && text.length > n ? joined + '\n……（详见测试记录）' : joined
}

/** 表38 列3 取文（按模式）：'--' 占位与空串一律置空 */
function metricOf(raw: string, mode: DescMode): string {
  const t = raw === '--' ? '' : raw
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
  // 单句超 120 且无句读切不开时（长枚举段），整体硬截兜底
  if (joined.length > 124) joined = joined.slice(0, 120) + '……'
  return n >= 120 && body.length > n ? joined + '\n……（详见需求规格说明）' : joined
}

/** 表34 的固定类型列（模板形状固定，其余类型只进总计并告警） */
const T34_COLS = ['文档审查', '功能测试', '性能测试', '人机交互界面测试']

export function buildConfData(parsed: ParsedOutline, first: RecordCase[], reg: RecordCase[], params: GlobalParams, descMode: DescMode = 'brief'): ConfData {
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

  // —— 表38 列4：首轮全通过 → 记录用例文字（期望结果与评估标准，无图）；首轮有不通过 → 「经过测试符合要求」——
  const out: ConfRow[] = []
  const stats: ConfStats = {
    items: parsed.items.length, outlineCases: rows.length, outlineSteps,
    recordCases: first.length, executedSteps: [...f.execStepsByType.values()].reduce((a, b) => a + b, 0),
    failedSteps: N, regCases: reg.length, regZero, regLeft,
    firstPass: 0, regPass: 0, firstFail: 0, regFail: 0, untested: 0
  }
  const regMissing: string[] = []
  const regFailNames: string[] = []
  const untestedNames: string[] = []
  const untestedItems: typeof parsed.items = []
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
    const key = keyOf(it.itemId, it.chapter)
    const myRows = rowsOfKey.get(key) ?? []
    const failed = f.failedCases.get(key) ?? new Set<string>()
    const passed = f.passedCases.get(key) ?? new Set<string>()
    if (FIG_RE.test(it.reqDesc)) figReqNames.push(it.name)
    let result: string
    /** 列4 证明部分 = 该项通过用例的步骤期望提炼（金标准 = BCD星报告表23 列3「测评结果」：
     *  「执行<操作>，<结果要点>正确/正常」的浓缩叙述 30~90 字——非用例名+步数，
     *  用户「也不是一句话，你太片面了」二轮纠正）。多表期望去重后句级累计 ≤120 字。 */
    const proofOf = (agg: RoundAgg | null): string => {
      if (agg === null) return ''
      const exps = agg.caseExpects.get(key) ?? []
      const seen = new Set<string>()
      const lines: string[] = []
      for (const e of exps) for (const l of e.split('\n')) {
        const t = l.trim()
        if (t !== '' && !seen.has(t)) { seen.add(t); lines.push(t) }
      }
      if (lines.length === 0) return ''
      return dedupeProof(lines.join('\n'))
    }
    if (failed.size > 0) {
      // 用户拍板（2026-11-22）维持：不写未通过——「经过测试符合要求」整列（证明只属于
      // 通过行，批注60「这里就是首轮的通过的记录」；不通过行措辞等真实样例再调）
      result = '经过测试符合要求'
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
      result = '未测试'
      stats.untested++
      untestedNames.push(it.name)
      untestedItems.push(it)
    } else {
      // 首轮全通过 → 列4 = 期望提炼证明 + 符合结论（一列承载金标准的列3+列4）
      const proof = proofOf(f)
      result = proof !== '' ? proof + '，符合' : '经过测试符合要求'
      stats.firstPass++
      if (myRows.length > passed.size) noRecord.push(it.name + '（' + (myRows.length - passed.size) + ' 例未见记录）')
    }
    // 列3 功能性能指标 = 需求描述精简（批注59 口径不变；记录证明进列4 不进列3）
    const metric = metricOf(it.reqDesc, descMode)
    if (descMode !== 'full' && metric !== normDesc(it.reqDesc)) {
      changedDescs.push({ name: it.name, len: it.reqDesc.length })
    }
    out.push({
      no: out.length + 1,
      source: it.traceRaw.trim(),
      metric,
      result
    })
  }

  // —— 配套性告警（与工具三同原则：告警不拦路，差异亮出来由人核对）——
  if (regMissing.length > 0) {
    issues.warning('REPORT_REG_MISSING',
      '首轮存在未通过的测试项 ' + regMissing.length + ' 个（' + joinNames(regMissing) + '），未上传回归测试记录；表38 对应行已按「经过测试符合要求」填写，建议上传回归测试记录后重新生成以核验归零情况')
  }
  if (regFailNames.length > 0) {
    issues.warning('REPORT_REG_FAIL',
      '回归后仍未通过的测试项 ' + regFailNames.length + ' 个（' + joinNames(regFailNames) + '），表38 已按「经过测试符合要求」填写，请人工核对回归结果')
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
      noRecord.length + ' 个测试项有用例未见首轮记录（' + joinNames(noRecord) + '），对应行按已记录用例判定')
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

  return { rows: out, t26Rows, vars, stats, issues: issues.issues }
}

/** 告警里的人名列表：全量太长，前 6 个 + 「等 N 项」 */
function joinNames(names: string[]): string {
  const head = names.slice(0, 6).join('、')
  return names.length > 6 ? head + ' 等 ' + names.length + ' 项' : head
}

/**
 * 表38 列3「功能性能指标」取文：需求描述按模式精简（brief 关键精简 / smart 智能精简 / clip 400 字截断 / full 全文），
 * 并剥掉 a）b）c）这类条目编号。纯 string → string，不依赖用例行与聚合结果。
 */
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

/** 硬截后收口：结尾是分句标点就换成句号，否则补句号（2026-12-30 用户：真实提交的表格不留省略号、不留悬空的逗号） */
const closeCut = (t: string): string => /[。！？.!?]$/.test(t) ? t : t.replace(/[，,、；;：:]+$/, '') + '。'

/** 长文精简（列3/列4 同规则）：≤400 字原样，超出按段落边界截到约 360~420 字 */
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
      out.push(closeCut(p.slice(0, 400)))
      n += 400
      break
    }
    out.push(p)
    n += p.length
  }
  return out.join('\n')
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
        : closedBody
    }
    return clipLong(joined)
  }
  let out = t.kept
  if (out.length > 400) return clipLong(out)
  if (hasFlow || t.dropped) {
    return out
  }
  return out
}


/** 需求描述里的条目编号（a）b）c）/ 1）2）/（1）/ ① / 一、…）：列3 只留内容，编号出现在句首或分句开头时剥掉
 *  （2026-12-26 用户：同事写大纲需求喜欢用 a）这种编号）。数字后带小数点的不碰（3.5 秒不是编号）；
 *  编号前后的空白只认空格/制表符，不吃换行——换行是段落结构，丢了会让精简档把整段当成一句。 */
// 前导不认顿号（避免「（A）、（B）」连吃）、括号编号后紧跟顿号视为并列枚举不剥；字母+顿号仅在后接汉字时当编号剥
// （「c、丙」照剥，「A、B、C」「I、II」顿号后是字母不剥）；点号后紧跟数字（版本号 A.1）不剥。
const ENUM_MARK_RE = /(^|[\n。；;！？!?，,:：])[ \t　]*(?:[（(][ \t　]*(?:[a-zA-Z]{1,3}|[0-9]{1,2})[ \t　]*[）)](?!、)|[a-zA-Z]{1,3}[ \t　]*(?:[）)]|[.．](?![0-9])|、(?=[\u4e00-\u9fa5]))|[0-9]{1,2}[ \t　]*[）)、]|[①②③④⑤⑥⑦⑧⑨⑩⑪⑫]|[一二三四五六七八九十]{1,3}、)[ \t　]*/g
export const stripEnumMarks = (t: string): string => t.replace(ENUM_MARK_RE, '$1')

/** 列3 里的出处（「软件需求规格说明3.2.1.1节」「需求规格说明3.2.1.1」）：功能性能指标只留指标内容
 *  （2026-12-31 用户口径：同事写需求描述喜欢加上出处，列2 已经写了章节和名称）。
 *  开头的、句首的（前面是句末标点或换行）一律剥；句中带冒号的也剥（同一段里分几处写、每处前面带「…节：」）。
 *  句中不带冒号的（「软件应符合需求规格说明3.2.1.1节的要求」）是句子成分，不剥——剥了句子会断。
 *  只剥出处 + 章节号（可带「节」和分隔标点）；剥完没有内容就原样保留，不产出空格。 */
const REF_HEAD = '(?:《[^》\\n]{0,40}需求规格说明》|(?:软件)?需求规格说明)[ \\t　]*[0-9０-９]+(?:[.．][0-9０-９]+)*[ \\t　]*节?[ \\t　]*'
const REF_RE = new RegExp('(^|[。；;！!？?\\n])[ \\t　]*' + REF_HEAD + '[、，,：:；;。.]?[ \\t　]*|' + REF_HEAD + '[：:][ \\t　]*', 'g')
export function stripRefPrefix(raw: string): string {
  const rest = raw.replace(REF_RE, '$1')
  return rest.trim() === '' ? raw : rest
}

/** 需求描述为空的各种写法：空串、「--」、「/」（2026-12-31 用户：同事写「隐含需求」时需求描述常写「/」） */
export function isEmptyDesc(raw: string): boolean {
  const t = raw.trim()
  return t === '' || t === '--' || t === '/' || t === '／'
}

/** 表38 列3 取文（按模式）：'--' 占位与空串一律置空 */
export function metricOf(raw: string, mode: DescMode): string {
  const t = stripEnumMarks(stripRefPrefix(isEmptyDesc(raw) ? '' : raw))
  if (mode === 'full') return t.trim() === '' ? '' : t
  const out = mode === 'brief' ? briefTrim(t) : mode === 'smart' ? smartTrim(t) : clipLong(t)
  // 被截断的文本结尾停在分句标点上（；，、：）时换成句号收口，不留悬空的标点
  return out.replace(/[，,、；;：:]+$/, '。')
}

/** 精简档（2026-11-29 用户口径「需求也不需要那么多内容」默认档）：句级提取后再只保留累计
 *  ≤120 字的需求关键句（句子完整保留，超限即停）——表38 一行的体量级。
 *  2026-12-30 用户：需求符合性是真实提交的表格，不写「……（详见需求规格说明）」这类说明，也不写省略号（硬截处按分句边界收口补句号） */
function briefTrim(text: string): string {
  const base = smartTrim(text)
  const body = base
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
  if (out.length === 0) return body.length > 120 ? closeCut(body.slice(0, 120)) : body
  let joined = out.join('')
  // 单句超 120 且无句读切不开时（长枚举段），整体硬截兜底：优先在 120 字内最后一个分句边界收尾，不在词中间断
  if (joined.length > 124) {
    const cut = joined.slice(0, 120)
    const at = Math.max(cut.lastIndexOf('，'), cut.lastIndexOf('；'), cut.lastIndexOf('、'))
    if (at >= 72) {
      joined = closeCut(cut.slice(0, at + 1))
    } else {
      // 没有可用的分句边界：不在数字/英文词中间断开（2026-12-26 复查：硬截会把标识、英文词劈成两半）
      let end = cut.length
      // 至少保底留 72 字符：句首是超长英文/URL 时避免一路退到 0 只剩省略号
      while (end > 72 && /[A-Za-z0-9.]/.test(cut[end - 1]) && /[A-Za-z0-9.]/.test(joined[end] ?? '')) end--
      joined = closeCut(cut.slice(0, end))
    }
  }
  return joined
}

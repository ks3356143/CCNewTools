/**
 * 表38 列4「测评结果」证明文字：子项描述 / 记录期望 / 大纲步骤 → 肯定化要点 → 逐子项分行（lines）或合并成段（merged）。
 * 纯文本处理：输入是测试项、子项行与记录证据，不碰统计与落盘。
 */
import type { TestItem } from '../domain.ts'
import type { CaseRow } from '../convert/rows.ts'

/** proofText 需要的聚合结果（build.ts 的 RoundAgg 满足） */
export interface ProofEvidence {
  passedCases: Map<string, Set<string>>
  failedCases: Map<string, Set<string>>
  caseRecs: Map<string, { exec: number; fail: number; expects: string[] }>
}

/** 证明文字（列4 测评证明）定稿：句级累计 ≤120 字（金标准体量 30~90），超限截断并附出处标记；
 *  行内无句读的步骤期望补「；」分隔（金标准分号枚举句式），句读结尾的原样 */
const CLAIM_LEAD_RE = /^(?:查看|检查|确认|观察)/

/** 结论里不留条目/步骤编号（2026-12-28 用户口径：列4 是结论，不该出现「a）」「步骤一：」这类字眼）。
 *  句首或标点后的编号直接删；前面是空白（同一格里并排写 a）… b）…）的换成顿号并列 */
const STEP_NO = '(?:[0-9０-９]{1,3}|[一二三四五六七八九十]{1,3})'
const CLAIM_MARK_RE = new RegExp(
  '(^|[\\s，,。；;！？!?：:、])' +
  '(?:' +
    '(?:第[ \\t]*' + STEP_NO + '[ \\t]*步|步骤)[ \\t]*(?:[（(][ \\t]*' + STEP_NO + '[ \\t]*[）)]|' + STEP_NO + ')?[ \\t]*(?:[：:、.．)）]|(?=\\s))' +
    '|[（(][ \\t]*(?:[a-zA-Z]{1,3}|[0-9０-９]{1,2})[ \\t]*[）)](?!、)' +
    '|[a-zA-Z]{1,3}[ \\t]*(?:[）)]|[.．](?![0-9])|、(?=[一-龥]))' +
    '|[0-9０-９]{1,2}[ \\t]*[）)]|[0-9０-９]{1,2}[ \\t]*、(?=[一-龥])' +
    '|[①②③④⑤⑥⑦⑧⑨⑩⑪⑫]' +
    '|[一二三四五六七八九十]{1,3}、' +
  ')[ \\t　]*', 'g')
/** 括号编号连排（（1）、（2）/（a）（b））：只去括号，编号作为并列项保留（「1、2 均正确」不能只剩「均正确」） */
const PAREN_ONE_RE = /[（(][ \t]*([a-zA-Z]{1,3}|[0-9０-９]{1,2})[ \t]*[）)]/g
const PAREN_RUN_RE = /(?:[（(][ \t]*(?:[a-zA-Z]{1,3}|[0-9０-９]{1,2})[ \t]*[）)][ \t]*[、,，]?[ \t]*){2,}/g

export function stripClaimMarks(t: string): string {
  return t.replace(PAREN_RUN_RE, m => [...m.matchAll(PAREN_ONE_RE)].map(x => x[1]).join('、'))
    .replace(CLAIM_MARK_RE, (_m: string, b: string) => b === '' || /[，,。；;！？!?：:、]/.test(b) ? b : '、')
    .replace(/、{2,}/g, '、')
    .replace(/、(?=[，,。；;：:！？!?])/g, '')
    .replace(/([一-龥])[ \t　]+(?=[一-龥])/g, '$1')
    .replace(/^[、\s]+/, '')
    .replace(/、+$/, '')
}

/** 子项名精简：剥掉「正常功能/功能测试/测试/功能」后缀（「异常功能」保留「异常」） */
export function shortSubName(name: string): string {
  const t = name.replace(/\s+/g, '')
  const s = t.replace(/(异常)功能$/, '$1').replace(/正常功能$/, '').replace(/功能测试$/, '').replace(/测试$/, '').replace(/功能$/, '')
  return s === '' ? t : s
}

/** 子项描述 → 结果要点：剥「通过人工」「验证…正确性」外壳，取「查看/检查…是否X」起的从句并去掉查看/是否/能否；
 *  描述里没有这类验证从句（整段共用、清单式）时返回空串，交给记录期望 */
function claimOf(summary: string): string {
  const s = stripClaimMarks(summary).replace(/\s+/g, ' ').trim()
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
    for (const c of e.split(/[。；;\n]/).map(s => stripClaimMarks(s).trim()).filter(s => keyOf(s) !== '')) {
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
const plainDesc = (t: string): string => stripClaimMarks(t).replace(/\s+/g, ' ').replace(/[。.；;，,]+$/, '').trim()

/** 列4 证明正文（2026-12-25 韩总口径：语义重点=测试项描述的子项描述）：
 *  lines=逐子项一行「子项名：结果要点」；merged=合并成段（见 mergedText）。
 *  描述给不出要点时取记录期望，再取大纲步骤期望；不编号、不写导语与计数。无子项返回空串。
 *  没匹配到记录的子项不进证明文字（2026-12-25 口径）→ 2026-12-26 用户改口：按大纲子项描述原文写出。 */
export function proofText(it: TestItem, myRows: CaseRow[], key: string, f: ProofEvidence, mode: ProofMode): string {
  if (myRows.length === 0) return ''
  const passed = f.passedCases.get(key) ?? new Set<string>()
  const failed = f.failedCases.get(key) ?? new Set<string>()
  const descById = new Map(it.description.entries.map(e => [e.itemId.toUpperCase(), e.summary]))
  const subs: ProofSub[] = []
  const noRec: ProofSub[] = []
  for (const r of myRows) {
    const rec = f.caseRecs.get(key + '\u0001' + r.caseId)
    const sub: ProofSub = {
      // 用例标题缺失（方法格没有标题行、整格按单个用例处理）时用测试项名顶上，避免出现「：要点」这种缺主语的行
      name: shortSubName(r.mingcheng) || shortSubName(it.name) || it.name,
      rawName: r.mingcheng,
      desc: descById.get(r.itemId.toUpperCase()) || r.summary || '',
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
    for (const c of e.split(/[。；;\n]/).map(s => stripClaimMarks(s).trim()).filter(s => keyOf(s) !== '')) {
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

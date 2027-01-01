/** 列4 证明文字 · 相似度原语、同骨架合并、相近聚类与通用/异常结论归并。 */

/** 两条要点是不是同一条：相等；或互为子串（短的那条至少 6 字）且数字、否定词个数相同（「软件未保存数据」不是「软件保存数据」，2026-12-29） */
export const sameText = (a: string, b: string): boolean => a === b ||
  (Math.min(a.length, b.length) >= 6 && (a.includes(b) || b.includes(a)) && polarityOf(a) === polarityOf(b) && numbersOf(a) === numbersOf(b))

export interface ProofLine { names: string[]; claim: string; own?: string[]; src?: string[] }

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
const VARIANT_BLOCK_RE = /已|未|不|无|没|非空|并|且|被|把|将|为|是|能|会|可|删除|修改|新增|添加|查询|显示|记录|生成|保存|发送|接收|提示|阻止|拦截|校验|加载|执行|进入|返回|更新|移除|解除|绑定|入库|正确|成功|失败|正常|一致|完整|情况|结果|数量|完成|建立|弹出|给出|查看|检查|确认|停止|等待|点击|输入|选择|打开|关闭|输出/
/** 「其中」单列的尾巴必须以谓语/连词开头（并支持导出、已发控）；骨架 T 不能停在半句上（并记录、状态为）——2026-12-29 */
const TAIL_START_RE = /^(?:并|且|也|还|均|都|已|未|不|无|非|支持|具备|具有|可|可以|能|能够|会|为|是|有|状态|正确|成功|正常|失败|完成|通过|显示|提示|记录|保存|入库|生成|导出|及|和|与|或|以|对|在|从|按|将|把|被)/
const T_DANGLING_RE = /(?:为|是|记录|显示|生成|保存|发送|接收|提示|给出|进入|打开|关闭|更新|删除|新增|修改|添加|执行|运行|启动|停止|完成|通过|支持|具备|具有|包含|包括|提供|返回|输出|导出|导入|入库|加载|清空|恢复|建立|置为|并|且|及|和|与|或|的|地|得|在|对|按|从|将|把|被|以|于)$/

/** 同骨架合并：谓语骨架相同、只换对象的要点并成一条。
 *  骨架 = 全体共有的最长子串 S（≥6 字、各串唯一出现）+ 余下部分的共有子串 T（≥2 字）；
 *  差异片段（对象）不得含标点、≤12 字、不得含动词/谓词/否定词（VARIANT_BLOCK_RE），且已由子项名说明的不再重复；尾部附加语不同则按子项名如实单列。
 *  任何一条不满足就放弃合并（宁可不合并，也不能把没验证的说成验证了）。 */
function mergeSkeleton(lines: ProofLine[], strict = false): ProofLine | null {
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
  if (/^[0-9０-９]/.test(T)) return null   // 骨架尾巴以数字开头（A142 / B142）会读成「B142」
  const variants = [...heads, ...objs]
  // 严格模式（分句级归纳）：差异片段只认短对象，并列连词说明差异不在对象上（「发送程序和接收」对「接收程序和发送」），不合并
  if (strict && variants.some(v => v !== '' && (v.length > 8 || /[和与及或]/.test(v)))) return null
  if (variants.some(v => v !== '' && (v.length > 12 || /[，,。；;、\s]/.test(v) || VARIANT_BLOCK_RE.test(v)))) return null
  // 差异片段是数字（实测值、中文数字）时不合并：142Mbps 与 149Mbps 会被拼成「142、9Mbps」，一条与两条日志会被拼成「一、两条日志」（2026-12-29）
  if ([...variants, ...tails].some(v => /[0-9０-９一二三四五六七八九十两]/.test(v))) return null
  // 已由子项名说明的对象不再重复——只在剥掉后句子还读得通时才省：单字变体（上/下）不省；
  // 骨架里没有各子项名共有的词（告警/报警）也不省（2026-12-29：省掉会剩「软件正确接收到行指令」这种半个词）
  const skel = bigrams(S + T)
  const told = (v: string): boolean => v.length >= 2 && names.length > 0 && names.some(nm => nm.includes(v)) && names.every(nm => [...skel].some(b => nm.includes(b)))
  const pick = (vs: string[]): string => {
    const kept: string[] = []
    for (const v of vs) {
      if (v === '' || told(v)) continue
      if (!kept.includes(v)) kept.push(v)
    }
    return kept.join('、')
  }
  // 两个多字变体只在末字相同（告警 / 报警）时并成「告、报警」是半个词，不合并
  const picked = [...pick(heads).split('、').filter(x => x !== ''), ...pick(objs).split('、').filter(x => x !== '')]
  if (picked.some((a, i) => picked.some((b, j) => j > i && a !== b && a.length >= 2 && b.length >= 2 && a.endsWith(b.slice(-1)) && b.endsWith(a.slice(-1))))) return null
  // 只差首字的一对同义词（告警 / 报警）骨架从词中间开始（告|报 + 警…），并成「告、报警信息」是半个词，不合并（2026-12-30）
  const synSplit = (vs: string[], next: string): boolean => {
    const set = new Set(vs.filter(v => v !== ''))
    return set.size === 2 && set.has('告') && set.has('报') && next.startsWith('警')
  }
  if (synSplit(heads, S) || synSplit(objs, T)) return null
  let tail = ''
  const uniq = [...new Set(tails)]
  if (uniq.length === 1) {
    tail = uniq[0]
  } else {
    const nonEmpty = uniq.filter(t => t !== '')
    // 尾巴是短名词（无谓语/否定词）才原地并列；含「已/未/成功/失败」的并列会读成同一对象同时处于两种状态
    const inPlace = nonEmpty.every(t => t.length <= 8 && !VARIANT_BLOCK_RE.test(t)) && !/[，,。；;、]$/.test(T) &&
      nonEmpty.every(t => !nonEmpty.some(o => o !== t && o.startsWith(t.slice(0, 2))))
    if (inPlace) {
      tail = nonEmpty.join('、')
    } else if (names.length > 0 && nonEmpty.every(t => TAIL_START_RE.test(t)) && !T_DANGLING_RE.test(T)) {
      // 尾巴不同时按子项名单列（「，其中 A 支持导出，B 支持导出和指令详情查看」）；骨架或尾巴停在半句上（并记录 / 日志）合出来是病句，不合并
      const byTail = new Map<string, string[]>()
      lines.forEach((l, i) => {
        const t = tails[i]
        if (t === '') return
        if (!byTail.has(t)) byTail.set(t, [])
        byTail.get(t)!.push(...l.names)
      })
      tail = '，其中' + [...byTail].map(([t, ns]) => ns.join('、') + t.replace(/^并/, '')).join('，')
    } else return null
  }
  return { names, claim: pick(heads) + S + pick(objs) + T + tail, src: claims }
}

/** 字符二元组集合 / Jaccard 相似度（去标点空白后） */
export function bigrams(text: string): Set<string> {
  const t = text.replace(/[\s，,。；;、（）()]/g, '')
  const set = new Set<string>()
  for (let i = 0; i + 1 < t.length; i++) set.add(t.slice(i, i + 2))
  return set
}
export function jaccard(a: Set<string>, b: Set<string>): number {
  let inter = 0
  for (const x of a) if (b.has(x)) inter++
  const uni = a.size + b.size - inter
  return uni === 0 ? 0 : inter / uni
}

/** 相近要点聚类：两条要点几乎一样（互为子串或二元组 Jaccard ≥0.85）才并成一条，代表句取组内平均相似度最高的一条。
 *  数字或否定词个数不同（142 与 149、已发控与未发控）不并——并了会丢实测值，或把肯定结果换成否定句（2026-12-29）。
 *  adjacentOnly = 只并相邻两条（同一子项内的并列分句：「点击新增，提示成功，点击修改，提示成功」里的两条「提示成功」不相邻，不并）。 */
function clusterSimilar(lines: ProofLine[], adjacentOnly = false): ProofLine[] {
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
      if (adjacentOnly && j !== i + 1) continue
      const a = lines[i].claim
      const b = lines[j].claim
      if (a === b) { parent[find(i)] = find(j); continue }
      if (numbersOf(a) !== numbersOf(b) || polarityOf(a) !== polarityOf(b)) continue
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
    // own = 代表句自己的子项名：补充要点只接代表句的，别把另一条子项的实测值挂到它后面
    out.push({ names: idxs.flatMap(i => lines[i].names), claim: lines[rep].claim, own: lines[rep].names, src: idxs.map(i => lines[i].claim) })
  }
  return out
}

/** 合并成段：先同骨架合并（原序贪心），剩下的再做相近要点聚类 */
export function mergeLines(lines: ProofLine[], adjacentOnly = false, strict = false): ProofLine[] {
  const used = new Array<boolean>(lines.length).fill(false)
  const step1: ProofLine[] = []
  for (let i = 0; i < lines.length; i++) {
    if (used[i]) continue
    let group = [lines[i]]
    let merged: ProofLine | null = null
    for (let j = i + 1; j < lines.length; j++) {
      if (used[j] || lines[j].claim === '' || lines[i].claim === '') continue
      const m = mergeSkeleton([...group, lines[j]], strict)
      if (m !== null) { group = [...group, lines[j]]; merged = m; used[j] = true }
    }
    if (merged !== null) { used[i] = true; step1.push(merged) } else step1.push(lines[i])
  }
  return clusterSimilar(step1, adjacentOnly)
}

/** 一个子项的证明素材：名称 + 三级要点来源（描述 → 记录期望 → 大纲步骤期望） */
export interface ProofSub { name: string; rawName: string; desc: string; expects: string[][]; actuals: string[] }

/** 数字与否定词个数：两条要点的数字不同（142 与 149）或否定词个数不同（已发控与未发控）就不是同一条（2026-12-29：上下行两条实测值曾被当成同一条） */
export const numbersOf = (t: string): string => (t.match(/[0-9０-９]+(?:[.．][0-9０-９]+)?/g) ?? []).join(',')
export const polarityOf = (t: string): number => (t.match(/不|未(?!出现|发生)|没|无(?!异常|错误|误)|非|失败/g) ?? []).length

/** 通用结论型要点：整句只是「对象 + 正确/成功/正常（+ 记录日志/入库…）」，操作本身要靠子项名说明 */
const GENERIC_RE = /^(.{0,10}?)(?:正确|成功|正常)?(并记录日志|并记录流水|入库并记录日志|入库并记录流水|记录日志|记录流水|并入库|入库|并保存|保存)$/
const GENERIC_END_RE = /^(.{0,10}?)(?:正确|成功|正常)(?:显示)?$/
/** 只留「正确/成功/正常 + 轻动词」的光杆结论；「正确拒绝保存」「正确生成相应的指令码」有具体动作，不算通用结论（2026-12-29） */
const GENERIC3_RE = /^(成功|正确|正常)(?:显示|执行|完成|响应|保存|入库|记录)?$/
/** 否定/拦截词进黑名单：「软件拒绝保存」不是「保存成功」，并成「均正确保存」意思就反了（2026-12-29） */
const GENERIC_BAD_RE = /[，,、。；;未不无非]|失败|错误|异常|正确|成功|正常|拒绝|阻止|拦截|终止|禁止|丢弃|取消/

export function genericTail(claim: string): string | null {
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
export function enumNames(names: string[]): string[] | null {
  const list = names.map(n => {
    const i = n.lastIndexOf('-')
    const tail = i >= 0 ? n.slice(i + 1) : n
    // 「-正常功能」「-异常」不是操作名，用整名
    return (/^(?:正常|异常)(?:功能)?$/.test(tail) ? n : tail).replace(/模版/g, '模板')
  })
  if (list.some(n => n === '')) return null
  const count = new Map<string, number>()
  // 前缀按「含整个名字」计：否则「日志查询 + 日志查询导出」只认到「日志查」，剥出「询导出」（2026-12-29）
  for (const n of list) for (let len = 2; len <= n.length; len++) { const p = n.slice(0, len); count.set(p, (count.get(p) ?? 0) + 1) }
  let prefix = ''
  for (const [p, c] of count) if (c >= 2 && c * 3 >= list.length * 2 && p.length > prefix.length) prefix = p
  const out = list.map((n, i) => (i === 0 || prefix === '' || !n.startsWith(prefix)) ? n : n.slice(prefix.length))
  for (let i = 1; i < out.length; i++) {
    // 剥完只剩一个字或以数字开头（通道1 / 通道2）、与别的项重名或互含的还原
    if (out[i] !== list[i] && (out[i].length < 2 || /^[0-9０-９]/.test(out[i]) || out.some((u, j) => j !== i && (u.includes(out[i]) || out[i].includes(u))))) out[i] = list[i]
  }
  return new Set(out).size >= 2 ? out : null
}

/** 同一子项内的并列分句先做同骨架合并（软件提示输入非法并拒绝保存，软件提示输入超长并拒绝保存 → 软件提示输入非法、超长并拒绝保存） */
export function mergeClauses(claim: string, strict = false): string {
  const parts = claim.split('，')
  if (parts.length < 2) return claim
  return mergeLines(parts.map(c => ({ names: [], claim: c })), true, strict).map(m => m.claim).join('，')
}

/** 异常场景类：子项名带「异常/边界」，且要点是「操作未生效/被拒绝」的单句 */
export const ABNORMAL_NAME_RE = /异常|边界/
/** 被拦截/未生效类结果。「无法」「停止」不算拦截（「软件无法连接服务器」「软件停止发送并恢复正常」写成「被正确拦截」是改意思，2026-12-29） */
export const BLOCK_RE = /拒绝|阻止|拦截|终止|不入库|未入库|未保存|未创建|未删除|未修改|未新增|未添加|失败|不能/
export const NO_RESULT_RE = /未查询到|查询不到|无查询结果/
export const ABNORMAL_CUE_RE = /提示|拒绝|阻止|拦截|终止|不入库|未入库|未保存|未创建|未删除|未修改|未新增|未添加|失败|不能|无法|停止|未查询到|查询不到/
export const NEGATIVE_RE = /失败|未(?!出现|发生)|不能|无法/
/** 接口测试固定补的一句（大纲/记录里没有异常子项时用） */
export const IFACE_NOTE = '异常场景下也能正确丢弃或处理'

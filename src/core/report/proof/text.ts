/** 列4 证明文字 · 编排：逐子项分行（lines）与合并成段（merged）。 */
import type { PerfIndicator, TestItem } from '../../domain.ts'
import type { CaseRow } from '../../convert/rows.ts'
import type { ProofEvidence, ProofMode } from '../proof.ts'
import { shortSubName, plainDesc, CLAIM_LEAD_RE } from './marks.ts'
import { sameText, mergeLines, mergeClauses, genericTail, enumNames, ABNORMAL_NAME_RE, BLOCK_RE, NO_RESULT_RE, ABNORMAL_CUE_RE, NEGATIVE_RE, IFACE_NOTE, type ProofLine, type ProofSub } from './merge.ts'
import { shell, clausesOf, claimOf, isFigureRef, mergedClaim, recordPoints, uncovered, isDuplicate, pickExtras, mergeByPrefix, THIN_LEN, LINE_THIN, MAX_LINE_EXTRA, ENDING_LEN } from './claim.ts'
import { quantText, QUANT_TYPES } from './quant.ts'

/** 一行：子项名：要点，补充内容接在后面；取不到要点时写「××测试已执行」（与合并成段一致，2026-12-29） */
function lineOf(names: string[], claim: string, extra = ''): string {
  const head = names.join('、').replace(/[：:]/g, '、')
  if (head === '') return (claim + (extra === '' ? '' : '，' + extra)).replace(/[：:，,；;]+$/, '')
  if (claim === '' && extra === '') return head + '测试已执行'
  return (head + '：' + (claim === '' ? extra : claim + (extra === '' ? '' : '，' + extra))).replace(/[：:，,；;]+$/, '')
}

/** 用例特别复杂、特别多的阈值（2026-12-31 用户口径）：有记录的子项 ≥5 个，或记录步骤行 ≥20 行。
 *  这类行不从记录逐条拼要点，优先用测试项描述归纳成一段。 */
const COMPLEX_SUBS = 5
const COMPLEX_STEPS = 20
/** 操作分句总字数上限：超过就只留结果（「通过人工在…点击…设置…并保存」这类过程太细） */
const OP_MAX = 24
/** 跨子项归纳后操作分句的总字数上限：超过就不写操作，只留结果 */
const OPS_TOTAL_MAX = 48
/** 操作分句里的界面点击路径（点击 / 勾选 / 选择 / 页面 / 弹窗 / 输入框…）是过程细节，不进归纳 */
const UI_STEP_RE = /点击|双击|右键|拖动|勾选|选中|按下|选择|打开|进入|切换|返回|按钮|菜单|下拉框|页面|界面|弹窗|窗口|对话框|输入框|搜索栏|工具栏|tab页/i

/** 合并重复说词：「A和B」两项末尾共有的词（≥2 字）只留后一项的 ——「甲通道信息和乙通道信息」→「甲通道和乙通道信息」；
 *  两项只差一个占位序数（甲/乙/丙…，只起区分作用、不带内容）时再并一步，只留共享后缀——
 *  「配置正确的甲通道信息和乙通道信息」→「配置正确的通道信息」（共享后缀以类/型/号/级等量词字开头时不并：
 *  「甲类数据和乙类数据」并成「类数据」读不成词）。sort = 并列两项按字序排（只用于比对：同一组并列项换个顺序算同一条） */
const ENUM_LABEL_RE = /[甲乙丙丁戊己庚辛壬癸]/
const SUFFIX_CLASSIFIER_RE = /^[类型号级等种位方项条个台套份]/
function reducePairs(c: string, sort = false): string {
  return c.replace(/([^，,。；;、和与及]+)([和与及])([^，,。；;、和与及]+)/g, (m: string, a: string, sep: string, b: string) => {
    let k = 0
    while (k < a.length && k < b.length && a[a.length - 1 - k] === b[b.length - 1 - k]) k++
    if (k < 2 || k >= a.length) return m
    const pa = a.slice(0, a.length - k)
    const pb = b.slice(0, b.length - k)
    const suffix = a.slice(a.length - k)
    if (pa.length >= 1 && pb.length === 1 && ENUM_LABEL_RE.test(pa.slice(-1)) && ENUM_LABEL_RE.test(pb) && !SUFFIX_CLASSIFIER_RE.test(suffix)) {
      return pa.slice(0, -1) + suffix
    }
    return (sort && pb < pa ? pb + sep + pa : pa + sep + pb) + suffix
  })
}

/** 子项描述 → 归纳用的「操作 + 结果」分句：剥「通过 / 查看…是否 / 验证…正确性」外壳；
 *  验证从句之前的是操作分句（不剥「是否」——可能是字段名），短的保留、长的丢掉；描述里没有验证从句时返回 null，交给记录 */
function condenseDesc(summary: string): { ops: string[]; res: string[] } | null {
  const s = shell(summary)
  const clauses = clausesOf(s)
  const from = clauses.findIndex(c => CLAIM_LEAD_RE.test(c))
  if (from < 0) return null
  const res = claimOf(summary)
  if (res === '') return null
  const ops = clauses.slice(0, from).filter(c => !isFigureRef(c) && !UI_STEP_RE.test(c))
    // 「配置正常的信息」读着别扭：被配置的内容用「正确」（2026-12-31 用户样例）
    .map(c => c.replace(/(配置|设置|填写|输入)正常的/g, '$1正确的'))
  return { ops: ops.join('').length <= OP_MAX ? ops : [], res: res.split('，').filter(c => c !== '') }
}

/** 两条分句是不是同一条：现有 sameText；或去掉两句共有的开头后，并列两项按字序排完相同（同一组并列项换个顺序算同一条：
 *  「…配置正确的甲通道信息和乙通道信息」与「…配置正确的乙通道信息和甲通道信息」） */
function sameClause(x: string, y: string): boolean {
  if (sameText(x, y)) return true
  let p = 0
  while (p < x.length && p < y.length && x[p] === y[p]) p++
  return reducePairs(x.slice(p), true) === reducePairs(y.slice(p), true)
}

/** 归纳一组分句：合并重复说词 → 重复的只留一条（并列两项换个顺序算同一条）→ 同骨架的并成一条（严格：差异片段只认短对象） */
function foldClauses(list: string[]): string[] {
  const out: string[] = []    // 展示用（已合并重复说词）
  const raws: string[] = []   // 原始分句（比对用：合并前才看得出并列两项共有的尾词）
  for (const raw of list) {
    const at = raws.findIndex(o => sameClause(o, raw))
    const text = reducePairs(raw)
    if (at < 0) { raws.push(raw); out.push(text) }
    else if (text.length > out[at].length) out[at] = text
  }
  return mergeLines(out.map(c => ({ names: [], claim: c })), false, true).map(m => m.claim).filter(c => c !== '')
}

/** 需求描述为空（「/」「--」）时列3 的兜底：把各子项描述稍微总结一下（2026-12-31 用户：不能留「/」，没有大模型也要稍微总结）。
 *  指标列写需求口吻：剥掉「通过（人工/测试）」「能否/是否」「测试/验证/检查…」「对…进行测试」这类测试用语与界面点击过程，重复的并成一条；
 *  没有子项描述时用共用描述 */
export function subItemSummary(summaries: string[], shared: string): string {
  const parts: string[] = []
  for (const raw of summaries) {
    const s = shell(raw)
    for (const c of clausesOf(s).filter(x => !isFigureRef(x) && !UI_STEP_RE.test(x))) {
      const t = c.replace(/被测软件/g, '软件')
        .replace(/^通过(?:测试|验证|检查)?/, '')            // 「通过测试软件…」→「软件…」
        .replace(/通过(?:测试|验证|检查)/g, '')
        .replace(/^(?:测试|验证|检查|确认|查看|观察)/, '')   // 「测试软件是否…」「验证X的正确性」→ 去掉开头的测试动词
        .replace(/是否(?!定)|能否(?!认)/g, '')
        .trim()
      // 句尾的「（进行）测试 / 验证 / 检查」是测试过程：「对…进行测试」整句不要，「X功能测试」留「X功能」
      const noTest = t.replace(/(?:进行|开展|实施|执行)?(?:测试|验证|检查|核对)$/, '').trim()
      if (noTest === '' || (noTest !== t && /^(?:对|针对|按照|依据)/.test(t))) continue
      parts.push(noTest)
    }
  }
  const out = foldClauses(parts).join('，')
  return out !== '' ? out + '。' : shared.trim()
}

/** 复杂行的列4：测试项描述里的操作分句跨子项归纳后写在前面（重复的只留一条、同骨架的并成一条），
 *  结果部分照「合并成段」的归并（描述优先，通用结论并成操作枚举、异常归并），不再从记录补要点。
 *  描述给不出要点的子项仍按记录取；分句间标点按 GB/T 15834：分句内有逗号就用分号隔 */
function complexText(subs: ProofSub[], ifaceNote: boolean): string {
  const ops: string[] = []
  for (const s of subs) {
    const c = condenseDesc(s.desc)
    if (c !== null) ops.push(...c.ops)
  }
  const body = mergedText(subs, ifaceNote, true, true)
  if (body === '') return ''
  const head = foldClauses(ops).join('，')
  return head === '' || head.length > OPS_TOTAL_MAX ? body : head + '，' + body
}

/** 列4 证明正文（2026-12-25 韩总口径：语义重点=测试项描述的子项描述）：
 *  lines=逐子项一行「子项名：结果要点」；merged=合并成段（见 mergedText）。
 *  描述给不出要点时取记录期望，再取大纲步骤期望；不编号、不写导语与计数。无子项返回空串。
 *  没匹配到记录的子项不进证明文字（2026-12-25 口径）→ 2026-12-26 用户改口：按大纲子项描述原文写出。 */
export function proofText(it: TestItem, myRows: CaseRow[], key: string, f: ProofEvidence, mode: ProofMode, indicators: readonly PerfIndicator[] = []): string {
  if (myRows.length === 0) return ''
  if (QUANT_TYPES.has(it.typeName)) return quantText(it, myRows, key, f, mode, indicators)
  const passed = f.passedCases.get(key) ?? new Set<string>()
  const failed = f.failedCases.get(key) ?? new Set<string>()
  const descById = new Map(it.description.entries.map(e => [e.itemId.toUpperCase(), e.summary]))
  const subs: ProofSub[] = []
  const noRec: ProofSub[] = []
  /** 有记录的子项的记录步骤行数（判断「用例特别复杂」用） */
  let recSteps = 0
  /** 按大纲顺序排的子项（含没匹配到记录的）：逐子项一行时按这个顺序输出，不因「有无记录」重排 */
  const entries: Array<{ sub: ProofSub; rec: boolean }> = []
  for (const r of myRows) {
    const rec = f.caseRecs.get(key + '\u0001' + r.caseId)
    const sub: ProofSub = {
      // 用例标题缺失（方法格没有标题行、整格按单个用例处理）时用测试项名顶上，避免出现「：要点」这种缺主语的行
      name: shortSubName(r.mingcheng) || shortSubName(it.name) || it.name,
      rawName: r.mingcheng,
      desc: descById.get(r.itemId.toUpperCase()) || r.summary || '',
      expects: [rec?.expects ?? [], r.steps.map(st => st.expect)],
      // 首轮有不通过步骤的子项：实测结果写的是失败那一轮的数据，不补进「符合需求」的结论（2026-12-29）
      actuals: rec !== undefined && rec.fail === 0 ? rec.actuals : []
    }
    const hasRec = passed.has(r.caseId) || failed.has(r.caseId)
    entries.push({ sub, rec: hasRec })
    if (hasRec) { subs.push(sub); recSteps += rec?.exec ?? 0 } else noRec.push(sub)
  }
  // 没匹配到记录的子项：子项名 + 大纲子项描述原文；描述也没有的填「/」（空不留白）；合并成段时重复行去重
  const noRecDesc = (s: ProofSub): string => {
    const d = plainDesc(s.desc !== '' ? s.desc : it.description.shared ?? '')
    return d !== '' ? d : '/'
  }
  const noRecLine = (s: ProofSub): string => s.name === '' ? noRecDesc(s) : s.name + '：' + noRecDesc(s)
  const noRecText = [...new Set(noRec.map(noRecLine))]
  // 接口测试固定口径：说明异常场景下也能正确丢弃或处理（2026-12-25 用户口径；大纲里已有异常子项时不重复——
  // 没匹配到记录的异常子项也算，否则会写进一句没有记录支撑的断言）；一个子项都没匹配到记录时不加
  const ifaceNote = subs.length > 0 && it.typeName === '接口测试' && !entries.some(e => ABNORMAL_NAME_RE.test(e.sub.rawName))
  // 用例特别复杂、特别多：优先用测试项描述归纳成一段，不再从记录逐条补要点（2026-12-31 用户口径）
  if (subs.length >= COMPLEX_SUBS || recSteps >= COMPLEX_STEPS) {
    const head = complexText(subs, ifaceNote)
    if (head !== '') return noRecText.length === 0 ? head : head + (mode === 'merged' ? '；' : '\n') + noRecText.join(mode === 'merged' ? '；' : '\n')
  }
  if (mode === 'lines') {
    const claims = subs.map(s => mergedClaim(s))
    const base = subs.map((s, i) => lineOf([s.name], claims[i]))
    const all = [...base, ...noRecText, ...(ifaceNote ? [IFACE_NOTE] : [])]
    const cellThin = all.join('').length + ENDING_LEN < THIN_LEN
    // 整格偏薄或本行偏薄（整行不到 LINE_THIN 字）：从本子项记录补没被覆盖的要点——先期望结果，后实测结果里的实测数据。
    // 实测数据不同的子项不并成一行（否则「A、B：…，0.8s，1.2s」分不清谁是谁）
    const rowsOf = subs.map((s, i) => {
      if (!cellThin && base[i].length >= LINE_THIN) return { claim: claims[i], extra: '' }
      const got: string[] = []
      for (const [points, strict] of [[recordPoints(s.expects[0], false), false], [recordPoints(s.actuals, true), true]] as const) {
        for (const p of points) {
          if (got.length >= MAX_LINE_EXTRA) break
          const u = uncovered(p, all, strict)
          if (u === '' || got.some(g => isDuplicate(u, g))) continue
          got.push(u)
        }
      }
      // 要点与补充要点同一「主体 + 正确接收到/正确显示…」时并成顿号列举（软件正确接收到指令码、遥测数据）
      const joined = claims[i] === '' ? null : mergeByPrefix([claims[i], ...got])
      return joined !== null && joined.length < got.length + 1
        ? { claim: joined[0], extra: joined.slice(1).join('，') }
        : { claim: claims[i], extra: mergeByPrefix(got).join('，') }
    })
    // 相邻且要点、补充内容都相同的子项并成一行；没匹配到记录的子项按大纲顺序夹在中间
    const out: Array<{ names: string[]; claim: string; extra: string; norec?: string }> = []
    let last = -1
    let ri = 0
    for (const e of entries) {
      if (!e.rec) {
        const d = noRecDesc(e.sub)
        const prev = last >= 0 ? out[last] : undefined
        // 相邻且描述相同的无记录子项并成一行（「A、B：描述原文」），不各抄一遍
        if (prev !== undefined && prev.norec === d) { prev.names.push(e.sub.name); continue }
        out.push({ names: [e.sub.name], claim: d, extra: '', norec: d }); last = out.length - 1; continue
      }
      const cur = { names: [e.sub.name], claim: rowsOf[ri].claim, extra: rowsOf[ri].extra }
      ri++
      if (last >= 0 && out[last].norec === undefined && out[last].claim === cur.claim && out[last].extra === cur.extra) out[last].names.push(e.sub.name)
      else { out.push(cur); last = out.length - 1 }
    }
    const lines = out.map(r => {
      const names = [...new Set(r.names.filter(n => n !== ''))]
      if (r.norec === undefined) return lineOf(names, r.claim, r.extra)
      return names.length === 0 ? r.claim : names.join('、') + '：' + r.claim
    })
    return lines.join('\n') + (ifaceNote && lines.length > 0 ? '\n' + IFACE_NOTE : '')
  }
  const head = mergedText(subs, ifaceNote)
  return noRecText.length === 0 ? head : (head === '' ? '' : head + '；') + noRecText.join('；')
}

/** 合并成段（2026-12-25 用户看样后口径 + 三轮逐行审读）：抽取 → 筛除 → 归类 → 合并
 *  1. 筛掉只说操作过程的分句；整句取不到结果时退到记录期望/大纲步骤；
 *  2. 通用结论型要点（「查询结果正确」「修改成功并记录日志」）并成一句「操作枚举均正确/成功」，不逐条罗列；
 *  3. 异常场景要点不写「新增失败并弹出错误提示」这类像故障的话，统一成「异常操作均被正确拦截（并给出错误提示）」，
 *     混有「未查询到结果」这类没有被拦截的预期结果时用「异常操作均得到正确处理」；
 *  4. 其余具体要点同骨架合并 + 相近聚类后，按 GB/T 15834 标点层次连成一段。 */
function mergedText(subs: ProofSub[], ifaceNote = false, noExtra = false, strict = false): string {
  const items = subs.map(s => ({ ...s, claim: mergedClaim(s), abnormal: ABNORMAL_NAME_RE.test(s.rawName) }))
  const generic = items.filter(x => !x.abnormal && genericTail(x.claim) !== null)
  // 异常要点可归并：整句有「被拒绝/未生效」类结果，且每个分句都是这类结果或错误提示（带逗号、超过 24 字的也算；
  // 「软件停止发送数据并恢复正常」这种含恢复行为的不是）
  const ABNORMAL_CLAUSE_RE = new RegExp(BLOCK_RE.source + '|' + NO_RESULT_RE.source + '|提示|错误|非法|无效|超长|越界|为空|不合法|不存在|异常')
  const abnSum = items.filter(x => x.abnormal && (BLOCK_RE.test(x.claim) || NO_RESULT_RE.test(x.claim)) && x.claim.split(/[，,]/).every(c => ABNORMAL_CLAUSE_RE.test(c)))
  let enumText: string | null = null
  if (generic.length >= 2) {
    const verdict = generic.every(g => g.claim.includes('成功')) ? '均成功' : '均正确'
    const short = enumNames(generic.map(g => g.name))
    if (short !== null) {
      // 尾巴（并记录日志/并入库…）都相同就直接接在后面；不同则按子项名单列，不丢掉（2026-12-29）
      const byTail = new Map<string, string[]>()
      generic.forEach((g, i) => {
        const t = genericTail(g.claim) ?? ''
        if (t === '') return
        if (!byTail.has(t)) byTail.set(t, [])
        if (!byTail.get(t)!.includes(short[i])) byTail.get(t)!.push(short[i])
      })
      const tails = [...byTail]
      const tail = tails.length === 0 ? '' : tails.length === 1 && byTail.get(tails[0][0])!.length === new Set(generic.map(g => g.name)).size
        ? tails[0][0]
        : '，其中' + tails.map(([t, ns]) => ns.join('、') + t).join('，')
      enumText = [...new Set(short)].join('、') + verdict + tail
    }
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
    rest.push({ names: [x.name], claim: mergeClauses(claim, strict) })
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
  const assemble = (looseNormal: string[], abnExtra: Map<number, string[]>, byName: Map<string, string[]>): string[] => {
    const out: string[] = []
    const push = (text: string): void => {
      if (!out.some(x => x.replace(/^软件/, '') === text.replace(/^软件/, ''))) out.push(text)
    }
    // 补充要点接在各自子项的要点后面（合并成一条的子项接在合并后的要点后面）
    const withExtra = (grp: ProofLine): string => {
      // 聚类归并的句子只接代表句自己的补充要点；同名的子项各取各的，重复的只留一份
      const ex = [...new Set((grp.own ?? grp.names).flatMap(n => byName.get(n) ?? []))].join('，')
      return textOf(grp).replace(/[，,。.；;、]+$/, '') + (ex === '' ? '' : '，' + ex)
    }
    for (const grp of mergeLines(rest.slice(0, cut), false, strict)) push(withExtra(grp))
    if (enumText !== null) push(enumText)
    for (const grp of mergeLines(rest.slice(cut), false, strict)) push(withExtra(grp))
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
  const cut = listed ? enumPos : rest.length
  // 被同骨架合并/聚类吸收的原句：补内容时不要再把原句补回来（合并句「…日志、告警信息，其中告警查询未保存」已经说了）
  const mergedSrc = [...mergeLines(rest.slice(0, cut), false, strict), ...mergeLines(rest.slice(cut), false, strict)].flatMap(g => g.src ?? []).map(claim => ({ claim }))
  let pieces = assemble([], new Map(), new Map())
  // 偏薄的行补内容：整格字数（含结论）不到 80 字时，从记录期望里取没被覆盖的要点，全行最多 3 条；
  // 接在各自子项的要点后面（已并进操作枚举或已归并成一句的异常子项不补）；复杂行优先用描述，不补（noExtra）
  if (!noExtra && joinPieces(pieces).length + 10 < THIN_LEN) {
    const absorbed = [...(listed ? generic : []), ...(abnMerged ? abnSum : []), ...mergedSrc].map(x => x.claim)
    const bySub = new Map<number, string[]>()
    for (const p of pickExtras(subs, pieces, absorbed)) {
      if (!bySub.has(p.sub)) bySub.set(p.sub, [])
      bySub.get(p.sub)!.push(p.text)
    }
    const byName = new Map<string, string[]>()
    const looseNormal: string[] = []
    const abnExtra = new Map<number, string[]>()
    for (const [sub, list] of bySub) {
      const text = mergeByPrefix(list).join('，')
      if (restSub.includes(sub)) byName.set(subs[sub].name, [...(byName.get(subs[sub].name) ?? []), text])
      else if (abnOtherSubs.includes(sub)) abnExtra.set(sub, [text])
      else if (!items[sub].abnormal) looseNormal.push(text)
    }
    pieces = assemble(mergeByPrefix(looseNormal), abnExtra, byName)
  }
  return joinPieces(pieces)
}

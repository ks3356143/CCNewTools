/** 列4 证明文字 · 性能类（性能/余量/强度）量化实测整理。 */
import type { PerfIndicator, TestItem } from '../../domain.ts'
import type { CaseRow } from '../../convert/rows.ts'
import type { ProofEvidence, ProofMode } from '../proof.ts'
import { stripClaimMarks, shortSubName, plainDesc } from './marks.ts'
import { affirmative, coverKey, isFigureRef, mergedClaim, pickExtras } from './claim.ts'
import type { ProofSub } from './merge.ts'

/** 性能类测试项（2026-12-30 用户口径）：列4 把记录实测结果里的量化内容全部写出；取不到量化内容的子项按测试项描述兜底 */
export const QUANT_TYPES: ReadonlySet<string> = new Set(['性能测试', '余量测试', '强度测试'])

/** 公式（1-（954.16/1000/8）*100%=88.07300%、1-7.57134%=92.42866%）只留等号后的结果；小数末尾的 0 去掉（值不变） */
function formulaResult(v: string): string {
  const eq = /=\s*(-?[0-9０-９]+(?:[.．][0-9０-９]+)?\s*[%％A-Za-zμµΩ°℃‰]*)\s*$/.exec(v)
  const t = (eq !== null ? eq[1] : v).trim()
  return t.replace(/([.．]\d*?[1-9])0+(?=\D|$)/g, '$1').replace(/[.．]0+(?=\D|$)/, '')
}
/** 行文里的公式（「余量为1-7.57134%=92.42866%」「余量：1-（…）*100%=88.07%」）：等号左边带运算符才认，只留结果 */
const INLINE_FORMULA_RE = /((?:为|是|等于|[：:]|^)\s*)[^\s，,。；;：:]{0,30}?[+\-*/×÷）)][^\s，,。；;：:]{0,30}?=\s*(-?[0-9０-９]+(?:[.．][0-9０-９]+)?\s*[%％A-Za-zμµΩ°℃‰]*)(?=$|[，,。；;：:\s])/g
const DUMP_DATA_RE = /^([^：:，。；;]{1,24})[：:]\s*(.+)$/
const DUMP_NUM_RE = /[0-9０-９]+(?:[.．][0-9０-９]+)?/g

/** 性能类实测结果整格是「说明行 + 多行「名称：数值」」的流水时（2026-12-31 用户：列4 直接把整格粘出来，
 *  「954.16mcore槽4」粘成一行、公式也照抄）：按说明行分段，同句式的多行数值并成「…分别为…、…」，
 *  公式只留等号后的结果；说明行里已经列了这些名称就不再重复 */
function tidyDump(raw: string): string {
  const lines = raw.split('\n').map(l => l.trim()).filter(l => l !== '')
  const isData = (l: string): boolean => {
    const m = DUMP_DATA_RE.exec(l)
    return m !== null && /[0-9０-９]/.test(m[2]) && m[2].length <= 60
  }
  if (lines.length < 3 || lines.filter(isData).length < 2) return raw
  const out: string[] = []
  let lead = ''
  let parts: string[] = []
  const flush = (): void => {
    if (parts.length === 0) { if (lead !== '') out.push(lead) } else out.push(lead + parts.join('，'))
    lead = ''
    parts = []
  }
  let i = 0
  while (i < lines.length) {
    const l = lines[i]
    if (!isData(l)) {
      flush()
      lead = l.replace(/如下(?:所示)?[：:]?$/, '')
      i++
      continue
    }
    const groups = new Map<string, Array<{ label: string; value: string }>>()
    while (i < lines.length && isData(lines[i])) {
      const m = DUMP_DATA_RE.exec(lines[i]) as RegExpExecArray
      const v = formulaResult(m[2])
      const shape = v.replace(DUMP_NUM_RE, '#')
      if (!groups.has(shape)) groups.set(shape, [])
      groups.get(shape)!.push({ label: m[1].trim(), value: v })
      i++
    }
    for (const g of groups.values()) {
      if (g.length < 2) { parts.push(g[0].label + '：' + g[0].value); continue }
      const labels = [...new Set(g.map(b => b.label))].join('、')
      const values = g.map(b => b.value).join('、')
      // 说明行里已经列了这些名称：直接接「分别为」；短说明（「余量」）写成「各名称的余量分别为」；长的用冒号隔开
      const told = g.every(b => lead.includes(b.label))
      if (parts.length > 0 || lead === '') parts.push((told ? '' : labels) + '分别为' + values)
      else if (told) parts.push('分别为' + values)
      else if (lead.length <= 8) { parts.push(labels + '的' + lead + '分别为' + values); lead = '' }
      else parts.push('：' + labels + '分别为' + values)
    }
  }
  flush()
  return out.join('，')
}

/** 实测结果整格文字里带数字（日期不算）才算量化；与期望原文相同的只是复述，不算实测 */
function quantCells(actuals: string[], expects: string[]): string[] {
  const out: string[] = []
  for (const a of actuals) {
    const t = affirmative(tidyDump(stripClaimMarks(a)).replace(INLINE_FORMULA_RE, (_m: string, pre: string, res: string) => pre + formulaResult(res))
      .split(/[，,]/).filter(c => !isFigureRef(c)).join('，').replace(/\s+/g, ' ').trim()).replace(/[，,。.；;]+$/, '')
    if (t === '' || !/[0-9０-９]/.test(t.replace(/[0-9]{4}年[0-9]{1,2}月([0-9]{1,2}日)?/g, ''))) continue
    const k = coverKey(t)
    if (expects.some(e => coverKey(e) === k) || out.some(o => coverKey(o) === k)) continue
    out.push(t)
  }
  return out
}

/** 同一句式的多次实测（≥3 条、只有数字不同）并成一条：句式留一次，最后一个实测值列出全部
 *  （2026-12-31 用户：「起始时刻t1为…t2为…t2-t1的值为2ms」重复十几遍 → 「…t2-t1的值分别为2ms、2ms、1ms、…」） */
function condenseQuant(cells: string[]): string[] {
  // 标识里的数字（t1、t2、A3）不算数值位
  const NUM_RE = /(?<![A-Za-z])[0-9０-９]+(?:[.．][0-9０-９]+)?/g
  /** 数值后面的单位（长的在前） */
  const UNIT_RE = /^(?:毫秒|分钟|小时|千米|公斤|字节|Kbps|Mbps|Gbps|kHz|MHz|GHz|KB|MB|GB|TB|bps|ms|us|ns|min|Hz|秒|兆|米|克|%|％|°C|℃|‰|s|h|m)+/
  const shapeOf = (t: string): string => t.replace(NUM_RE, '#')
  const groups = new Map<string, number[]>()
  cells.forEach((c, i) => { const g = groups.get(shapeOf(c)); if (g === undefined) groups.set(shapeOf(c), [i]); else g.push(i) })
  const out: string[] = []
  const used = new Set<number>()
  for (let i = 0; i < cells.length; i++) {
    if (used.has(i)) continue
    const idx = groups.get(shapeOf(cells[i])) as number[]
    const first = cells[idx[0]]
    const nums = [...first.matchAll(NUM_RE)]
    if (idx.length < 3 || nums.length === 0) { out.push(cells[i]); continue }
    const last = nums[nums.length - 1]
    const lastStart = last.index ?? 0
    let prefix = first.slice(0, lastStart).replace(/[为是等于=:：]\s*$/, '')
    if (nums.length >= 2) {
      // 前缀只留结果短语：上一个数值（连同单位）之后、最后一个数值之前的文字（「…t2-t1的值」）；
      // 跨了分句的不缩（上一个数值是另一句的结果，如「最大值为5Mbps，最小值为3Mbps」）
      const prev = nums[nums.length - 2]
      const prevStart = prev.index ?? 0
      const prevEnd = prevStart + prev[0].length
      const unit = UNIT_RE.exec(first.slice(prevEnd, lastStart))
      let from = prevEnd + (unit !== null ? unit[0].length : 0)
      if (first[prevStart - 1] === '第') {
        const mw = /^(?:次|个|条|项|步|遍|回|轮)/.exec(first.slice(from, lastStart))
        if (mw !== null) from += mw[0].length
      }
      const between = first.slice(from, lastStart).trim()
      const short = between.replace(/[为是等于=:：]\s*$/, '')
      if (short.length >= 2 && !/^[，,。；;、：:]/.test(between)) prefix = short
    }
    const values = idx.map(k => {
      const ms = [...cells[k].matchAll(NUM_RE)]
      const m = ms[ms.length - 1]
      const u = /^[A-Za-z%％°℃‰]+/.exec(cells[k].slice((m.index ?? 0) + m[0].length))?.[0] ?? ''
      return m[0] + u
    })
    out.push(prefix + '分别为' + values.join('、'))
    for (const k of idx) used.add(k)
  }
  return out
}

const REQUIRE_RE = /不小于|不大于|不超过|不低于|不高于|不少于|小于|大于|等于|达到|满足|≥|≤|＞|＜|>|<|=/
/** 指标名核心：剥掉要求值部分（「不小于20%」「100％」…），没有要求值短语就整条 */
function indicatorCore(text: string): string {
  const i = text.search(REQUIRE_RE)
  if (i > 0) return text.slice(0, i)
  const j = text.search(/[0-9０-９]/)
  return j > 0 ? text.slice(0, j) : text
}
const normKey = (s: string): string => s.replace(/[\s\u3000·・,，。；;：:、（）()【】[\]《》"“”\-—_]/g, '').toLowerCase()
/** 最长公共连续片段的长度 */
function lcsLen(a: string, b: string): number {
  let best = 0
  const dp = new Array<number>(b.length + 1).fill(0)
  for (let i = 1; i <= a.length; i++) {
    let prev = 0
    for (let j = 1; j <= b.length; j++) {
      const cur = dp[j]
      dp[j] = a[i - 1] === b[j - 1] ? prev + 1 : 0
      if (dp[j] > best) best = dp[j]
      prev = cur
    }
  }
  return best
}

/** 指标来源里的章节号（「软件需求规格说明4.4节」→ 4.4；「--」→ 空） */
function sourceChapter(src: string): string {
  const m = /(\d+(?:\.\d+)+)/.exec(src)
  return m !== null ? m[1].replace(/\.+$/, '') : ''
}

/**
 * 性能类专用模板·最小版（2027-01-01）：大纲「性能指标列表」里对得上这个测试项的那一条（要求值）。
 * ① 名称：指标名核心与测试项名（去掉末尾「测试」）的最长公共片段 ≥4 字且占短的一边 60% 以上；对上多条取最长的一条，一样长算歧义。
 * ② 名称对不上或歧义时，按指标来源的章节号对测试项追踪关系的章节号，两边都有且唯一才算。
 * 都对不上 → null（列4 保持现状）。
 */
export function matchPerfIndicator(it: TestItem, indicators: readonly PerfIndicator[]): string | null {
  if (indicators.length === 0) return null
  const clean = (t: string): string => t.replace(/[；;。]+$/, '')
  const item = normKey(it.name.replace(/测试$/, ''))
  const scored = item.length < 3 ? [] : indicators.map(p => ({ p: p, ind: normKey(indicatorCore(p.text)) }))
    .filter(x => x.ind.length >= 3)
    .map(x => ({ p: x.p, n: lcsLen(item, x.ind), floor: Math.min(item.length, x.ind.length) * 0.6 }))
    .filter(x => x.n >= 4 && x.n >= x.floor)
    .sort((a, b) => b.n - a.n)
  if (scored.length > 0 && (scored.length === 1 || scored[0].n > scored[1].n)) return clean(scored[0].p.text)
  // 同书双章节的章节号以「、」合并（如「3.1、3.2」）——拆开后任一章对上即算
  const chapters = new Set([it.traceSrs?.chapter, it.traceSys?.chapter, it.traceTask?.chapter]
    .flatMap(c => (c ?? '').split('、'))
    .map(c => c.replace(/\.+$/, '')).filter(c => c.split('.').length >= 2))
  const bySrc = indicators.filter(p => { const c = sourceChapter(p.source); return c !== '' && chapters.has(c) })
  return bySrc.length === 1 ? clean(bySrc[0].text) : null
}

/** 性能类列4：逐子项「子项名：量化实测」；量化取不到时按 测试项描述 → 记录期望 → 大纲步骤 兜底；没匹配到记录的按大纲子项描述写出。
 *  指标列表里有对得上的要求值时开头补「要求值：…」；各行都是量化实测才接着写「实测：」，否则只写要求值（最小版专用模板） */
export function quantText(it: TestItem, myRows: CaseRow[], key: string, f: ProofEvidence, mode: ProofMode, indicators: readonly PerfIndicator[] = []): string {
  const passed = f.passedCases.get(key) ?? new Set<string>()
  const failed = f.failedCases.get(key) ?? new Set<string>()
  const descById = new Map(it.description.entries.map(e => [e.itemId.toUpperCase(), e.summary]))
  const lines: string[] = []
  /** 各行是否都是量化实测（没记录 / 首轮不通过 / 取不到量化而走兜底的行不算） */
  let allQuant = true
  for (const r of myRows) {
    const name = shortSubName(r.mingcheng) || shortSubName(it.name) || it.name
    const desc = descById.get(r.itemId.toUpperCase()) || r.summary || ''
    const rec = f.caseRecs.get(key + '\u0001' + r.caseId)
    let body: string
    if (!passed.has(r.caseId) && !failed.has(r.caseId)) {
      const d = plainDesc(desc !== '' ? desc : it.description.shared ?? '')
      body = d !== '' ? d : '/'
      allQuant = false
    } else {
      const sub: ProofSub = { name: name, rawName: r.mingcheng, desc: desc, expects: [rec?.expects ?? [], r.steps.map(st => st.expect)], actuals: [] }
      // 首轮有不通过步骤的子项：实测结果是失败那一轮的数据，不写进「符合需求」的结论
      const cells = rec !== undefined && rec.fail === 0 ? quantCells(rec.actuals, rec.expects) : []
      if (cells.length === 0) allQuant = false
      const base = cells.length > 0 ? condenseQuant(cells).join('，') : mergedClaim(sub)
      body = cells.length > 0 ? base : [base, ...pickExtras([sub], [base]).map(p => p.text)].join('，')
      // 取不到任何要点：只写子项名（与功能行一致，不重复成「子项名：子项名测试已执行」）
      if (body === '') { allQuant = false; lines.push(name + '测试已执行'); continue }
    }
    lines.push(name === '' ? body : name + '：' + body)
  }
  const body = [...new Set(lines)].join(mode === 'merged' ? '；' : '\n')
  const req = lines.length > 0 ? matchPerfIndicator(it, indicators) : null
  if (req === null) return body
  return allQuant ? '要求值：' + req + '；实测：' + body : '要求值：' + req + '；' + body
}

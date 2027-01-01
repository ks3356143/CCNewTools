/**
 * 测试项与用例统计（15-小工具集合 tab7）
 *
 * 只读：复用解析层（大纲 extractOutline、说明/记录 extractDocCases），解析层零改动；不改文档、不落盘。
 * 三档数：全部 / 剔除静态类型 / 各类型明细（按文档出现顺序）；
 * 用例两种口径：一张用例表算 1 个（表格口径）、一步骤行算 1 个（步骤行口径，评审凑数用）。
 */
import { readDocx } from '../parse/docx.ts'
import { extractOutline } from '../parse/outline.ts'
import { extractDocCases } from './doc2doc.ts'
import { STATIC_TYPES } from '../domain.ts'
import { DEFAULT_PARAMS, type IssueCollector, type ParsedOutline } from '../domain.ts'

export type StatsRound = 'first' | 'regress'

export interface TypeCount {
  typeName: string
  count: number
}

export interface CountBlock {
  /** 全部数目 */
  total: number
  /** 剔除静态类型后的数目 */
  dynamic: number
  /** 各类型明细（按文档出现顺序；类型名取不到的归「未识别类型」） */
  byType: TypeCount[]
}

export interface DocStats {
  /** outline = 测试大纲；doc = 说明 / 记录 */
  kind: 'outline' | 'doc'
  round: StatsRound
  /** 测试项（仅大纲有；说明/记录为 null） */
  items: CountBlock | null
  /** 用例 · 表格口径（一张用例表算 1 个） */
  cases: CountBlock
  /** 用例 · 步骤行口径（一步骤行算 1 个） */
  stepCases: CountBlock
  /** 类型名取不到的用例表数 */
  unknownTypeCount: number
}

const UNKNOWN_TYPE = '未识别类型'

function blockOf(entries: Array<{ typeName: string; count: number }>): CountBlock {
  const order: string[] = []
  const byName = new Map<string, number>()
  let total = 0
  let dynamic = 0
  for (const e of entries) {
    const name = e.typeName === '' ? UNKNOWN_TYPE : e.typeName
    if (!byName.has(name)) order.push(name)
    byName.set(name, (byName.get(name) ?? 0) + e.count)
    total += e.count
    if (!STATIC_TYPES.has(e.typeName)) dynamic += e.count
  }
  return { total: total, dynamic: dynamic, byType: order.map(n => ({ typeName: n, count: byName.get(n)! })) }
}

function* statsStages(buf: Buffer, round: StatsRound, issues: IssueCollector): Generator<string, DocStats> {
  yield '正在试解析大纲…'
  // 非大纲文档没有「测试项及方法」章节，extractOutline 会抛错；抛错前不写任何告警（表格分支受 inSection 限制），
  // 所以直接用真实收集器试一次即可，不必二次解析
  let parsed: ParsedOutline | null = null
  try {
    parsed = extractOutline(readDocx(new Uint8Array(buf)), issues)
  } catch {
    parsed = null
  }

  if (parsed !== null && parsed.items.length > 0) {
    const itemEntries = parsed.items.map(it => ({ typeName: it.typeName, count: 1 }))
    const caseEntries: Array<{ typeName: string; count: number }> = []
    const stepEntries: Array<{ typeName: string; count: number }> = []
    for (const it of parsed.items) {
      for (const c of it.cases) {
        caseEntries.push({ typeName: it.typeName, count: 1 })
        stepEntries.push({ typeName: it.typeName, count: c.steps.length })
      }
    }
    return finish('outline', round, blockOf(itemEntries), blockOf(caseEntries), blockOf(stepEntries), caseEntries, issues)
  }

  yield '正在解析用例表…'
  const scan = extractDocCases(buf, DEFAULT_PARAMS, issues)
  if (scan.cases.length === 0) {
    throw new Error('未识别到测试项或用例表，请确认上传的是测试大纲 / 测试说明 / 测试记录')
  }
  const caseEntries = scan.cases.map(r => ({ typeName: r.typeName, count: 1 }))
  const stepEntries = scan.cases.map(r => ({ typeName: r.typeName, count: r.steps.length }))
  yield '正在统计…'
  return finish('doc', round, null, blockOf(caseEntries), blockOf(stepEntries), caseEntries, issues)
}

export function countDocStats(buf: Buffer, round: StatsRound, issues: IssueCollector): DocStats {
  const it = statsStages(buf, round, issues)
  for (;;) {
    const r = it.next()
    if (r.done) return r.value
  }
}

/** 分阶段版：每个子步骤之前 await between（服务端据此让出事件循环、查取消、换阶段文字）；结果与同步版相同 */
export async function countDocStatsStaged(buf: Buffer, round: StatsRound, issues: IssueCollector, between: (text: string) => Promise<void>): Promise<DocStats> {
  const it = statsStages(buf, round, issues)
  for (;;) {
    const r = it.next()
    if (r.done) return r.value
    await between(r.value)
  }
}

function finish(
  kind: DocStats['kind'],
  round: StatsRound,
  items: CountBlock | null,
  cases: CountBlock,
  stepCases: CountBlock,
  caseEntries: Array<{ typeName: string; count: number }>,
  issues: IssueCollector
): DocStats {
  const unknownTypeCount = caseEntries.filter(e => e.typeName === '').length
  if (unknownTypeCount > 0) {
    issues.warning(
      'STATS_UNKNOWN_TYPE',
      '有 ' + unknownTypeCount + ' 张用例表取不到测试类型（所在章节标题不在已知类型清单里），已归入「未识别类型」，请人工核对',
      UNKNOWN_TYPE
    )
  }
  return { kind: kind, round: round, items: items, cases: cases, stepCases: stepCases, unknownTypeCount: unknownTypeCount }
}

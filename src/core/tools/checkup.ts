/**
 * 记录交付体检（15-小工具集合 tab5）：测试记录交付前检查。
 *
 * 只读：复用解析层 `parseCaseRecordTable` / `parseRecordTrace`，解析层零改动；
 * 不改文档、不落盘。检查四类：
 *   exec    执行列未填（实测结果 / 通过与否 / 执行状态）
 *   people  人员时间未填（测试时间 / 测试人员 / 监测人员）
 *   id      编号与追踪异常（标识空/重复/格式/跳号、追踪关系缺段）
 *   problem 未通过但没填问题单标识
 * 只判「填没填、格式对不对、自洽不自洽」，不判内容对错。
 */
import { readDocx, bodyElements, localName, textOf } from '../parse/docx.ts'
import { parseStyles, headingLevel } from '../parse/styles.ts'
import { parseCaseRecordTable, parseRecordTrace } from '../parse/record.ts'
import type { IssueCollector } from '../domain.ts'

export type CheckupKind = 'exec' | 'people' | 'id' | 'problem'
export type CheckupLevel = 'error' | 'warning'

export interface CheckupProblem {
  kind: CheckupKind
  level: CheckupLevel
  caseId: string
  caseName: string
  /** 所在章节标题路径，便于回文档定位 */
  where: string
  detail: string
}

export interface CheckupReport {
  cases: number
  steps: number
  problems: CheckupProblem[]
  counts: Record<CheckupKind, number>
  /** 无 error 级问题即判定通过（提示级不算） */
  passed: boolean
}

/** 占位词：填了等于没填。刻意不含「无」——监测人员确实没有时不误报 */
const PLACEHOLDERS = new Set(['/', '-', '—', '–', '待填', '待填写', 'XXXX', 'XXX', '____', '（空）', '(空)', '空白', '?', '？'])

/** 「通过与否」列的合法取值 */
const RESULT_VALUES = new Set(['通过', '未通过', '不通过'])

/** 标识格式：YL_ + 任意段前缀（可含下划线与数字）+ _ + 数字尾段；也接受「起 ~ 止」范围写法（两端前缀相同）。
 *  2026-12-30 放宽：原规则只认「YL_单段_三位数字」，真实记录的前缀常是多段（如 YL_AA_AAAA_###），109 个用例全被误报 */
const CASE_ID_RE = /^YL_((?:[A-Za-z0-9]+_)*[A-Za-z0-9]+)_(\d+)$/
const CASE_ID_RANGE_RE = /^YL_((?:[A-Za-z0-9]+_)*[A-Za-z0-9]+)_(\d+)\s*[~～〜]\s*YL_\1_(\d+)$/
const 标识合规 = (id: string): boolean => CASE_ID_RE.test(id) || CASE_ID_RANGE_RE.test(id)

function isBlank(v: string): boolean {
  const s = v.replace(/\s+/g, '')
  return s === '' || PLACEHOLDERS.has(s.toUpperCase())
}

function isFailed(v: string): boolean {
  return /未通过|不通过/.test(v)
}

interface ScannedCase {
  tableNo: number
  caseId: string
  caseName: string
  where: string
  labels: Map<string, string>
  stepResults: string[]
  stepActuals: string[]
}

export function checkRecord(buf: Buffer, issues: IssueCollector): CheckupReport {
  const office = readDocx(new Uint8Array(buf))
  const styles = parseStyles(office.styles)
  const stack: Array<{ level: number; text: string }> = []
  const scanned: ScannedCase[] = []
  const problems: CheckupProblem[] = []
  let tableNo = 0

  for (const node of bodyElements(office)) {
    const tag = localName(node)
    if (tag === 'p') {
      const lvl = headingLevel(node, styles)
      if (lvl === null) continue
      const text = textOf(node).replace(/\n/g, '').trim()
      if (text === '') continue
      while (stack.length > 0 && stack[stack.length - 1].level >= lvl) stack.pop()
      stack.push({ level: lvl, text: text })
      continue
    }
    if (tag !== 'tbl') continue
    tableNo++
    const where = stack.map(h => h.text).join(' / ')
    const rec = parseCaseRecordTable(node)
    if (rec === null) {
      // 看着像用例表却被解析层拒绝（缺「标识」标签 / 名称为空）：点名报出，不能静默漏检
      if (textOf(node).replace(/\s+/g, '').includes('测试用例名称')) {
        problems.push({
          kind: 'id', level: 'error', caseId: '', caseName: '', where: where,
          detail: `第 ${tableNo} 张表有「测试用例名称」但缺「标识」标签或名称为空，未纳入体检`
        })
      }
      continue
    }
    scanned.push({
      tableNo: tableNo,
      caseId: (rec.labels.get('标识') ?? '').replace(/\s+/g, ''),
      caseName: rec.labels.get('测试用例名称') ?? '',
      where: where,
      labels: rec.labels,
      stepResults: rec.stepResults,
      stepActuals: rec.stepActuals
    })
  }

  for (const c of scanned) {
    const push = (kind: CheckupKind, level: CheckupLevel, detail: string): void => {
      problems.push({ kind: kind, level: level, caseId: c.caseId, caseName: c.caseName, where: c.where, detail: detail })
    }

    /* 执行列 */
    if (c.stepResults.length === 0) {
      push('exec', 'error', '未解析到步骤行（表头需含「输入及操作」），该用例的步骤未纳入体检')
    } else {
      for (let i = 0; i < c.stepResults.length; i++) {
        const no = i + 1
        if (c.stepActuals[i] === undefined || c.stepActuals[i].trim() === '') {
          push('exec', 'error', `第 ${no} 步「实测结果」为空`)
        }
        const res = (c.stepResults[i] ?? '').replace(/\s+/g, '')
        if (res === '') {
          push('exec', 'error', `第 ${no} 步「通过与否」为空`)
        } else if (!RESULT_VALUES.has(res)) {
          push('exec', 'warning', `第 ${no} 步「通过与否」填的是「${res}」，既不是「通过」也不是「未通过」`)
        }
      }
    }
    const executed = (c.labels.get('执行状态') ?? '').replace(/\s+/g, '')
    if (executed !== '已执行') {
      push('exec', 'error', executed === '' ? '「执行状态」未填' : `「执行状态」是「${executed}」，应为「已执行」`)
    }

    /* 人员时间 */
    for (const label of ['测试时间', '测试人员', '监测人员']) {
      const v = c.labels.get(label) ?? ''
      if (isBlank(v)) {
        const cur = v.trim()
        push('people', 'error', cur === '' ? `「${label}」未填` : `「${label}」未填（当前是「${cur}」）`)
      }
    }

    /* 编号与追踪（单表部分） */
    if (c.caseId === '') {
      push('id', 'error', '用例没有「标识」，无法与大纲对齐')
    } else if (!标识合规(c.caseId)) {
      push('id', 'warning', `标识「${c.caseId}」格式不是 YL_xxx_NNN（前缀可多段，尾段为数字；也可写「起~止」范围）`)
    }
    const trace = parseRecordTrace(c.labels.get('追踪关系') ?? '')
    if (trace.chapter === '') {
      push('id', 'error', '追踪关系里没有「测试需求分析：章节号 项名」')
    }
    if (trace.itemId === '') {
      push('id', 'error', '追踪关系里没有「测试需求标识：XQ_…」')
    }

    /* 未通过无问题单 */
    const failedNos: number[] = []
    for (let i = 0; i < c.stepResults.length; i++) {
      if (isFailed(c.stepResults[i] ?? '')) failedNos.push(i + 1)
    }
    const pid = (c.labels.get('问题单标识') ?? '').replace(/\s+/g, '')
    const noPid = isBlank(pid) || pid === '无'
    if (failedNos.length > 0 && noPid) {
      push('problem', 'error', `第 ${failedNos.join('、')} 步未通过，但「问题单标识」未填`)
    } else if (failedNos.length === 0 && !noPid) {
      push('problem', 'warning', `填了问题单标识「${pid}」，但没有未通过的步骤`)
    }
  }

  /* 编号：重复（跨表） */
  const byId = new Map<string, ScannedCase[]>()
  for (const c of scanned) {
    if (c.caseId === '') continue
    const list = byId.get(c.caseId)
    if (list === undefined) byId.set(c.caseId, [c])
    else list.push(c)
  }
  for (const [id, list] of byId) {
    if (list.length < 2) continue
    for (const c of list) {
      problems.push({
        kind: 'id', level: 'error', caseId: c.caseId, caseName: c.caseName, where: c.where,
        detail: `标识「${id}」重复（另有 ${list.length - 1} 张用例表用了同一标识）`
      })
    }
  }

  /* 编号：同测试项内跳号（范围写法不参与；缺的序号按该组尾段实际位数补零） */
  const groups = new Map<string, { nums: Set<number>; width: number; first: ScannedCase }>()
  for (const c of scanned) {
    const m = CASE_ID_RE.exec(c.caseId)
    if (m === null) continue
    const prefix = m[1]
    const g = groups.get(prefix)
    if (g === undefined) groups.set(prefix, { nums: new Set([Number(m[2])]), width: m[2].length, first: c })
    else {
      g.nums.add(Number(m[2]))
      g.width = Math.max(g.width, m[2].length)
    }
  }
  for (const [prefix, g] of groups) {
    const max = Math.max(...g.nums)
    const missing: string[] = []
    for (let n = 1; n <= max; n++) {
      if (!g.nums.has(n)) missing.push(String(n).padStart(g.width, '0'))
    }
    if (missing.length === 0) continue
    problems.push({
      kind: 'id', level: 'warning', caseId: g.first.caseId, caseName: g.first.caseName, where: g.first.where,
      detail: `同测试项 YL_${prefix} 序号跳号，缺 ${missing.join('、')}`
    })
  }

  if (scanned.length === 0) {
    issues.error('NO_RECORD_TABLES', '未识别到用例记录表（表内应有「测试用例名称」「标识」行），请确认导入的是测试记录')
  }

  const counts: Record<CheckupKind, number> = { exec: 0, people: 0, id: 0, problem: 0 }
  for (const p of problems) counts[p.kind]++
  const steps = scanned.reduce((a, c) => a + c.stepResults.length, 0)

  return {
    cases: scanned.length,
    steps: steps,
    problems: problems,
    counts: counts,
    passed: !problems.some(p => p.level === 'error')
  }
}

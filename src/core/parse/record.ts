/**
 * 测试记录解析器（12-追踪文档工具 v2，报告追踪表数据源）。
 * 每张用例记录表以「测试用例名称」标签格识别，行形态为「标签|值|标签|值」，
 * 按标签匹配取值；「通过与否/执行状态/问题单标识」是执行结果与备注列的自动来源。
 */
import { bodyElements, children, localName, textOf, W, type OfficeFile } from './docx.ts'
import { parseStyles, headingLevel } from './styles.ts'
import { KNOWN_TYPE_NAMES, type IssueCollector } from '../domain.ts'

/** 一张用例记录表解析出的用例信息 */
export interface RecordCase {
  /** 用例名（「测试用例名称」格） */
  caseName: string
  /** 用例标识（「标识」格，YL_*） */
  caseId: string
  /** 大纲章节号（追踪关系行「测试需求分析：6.2.1.1 文档审查」的章节号） */
  traceChapter: string
  /** 测试项名（追踪关系行同句的名称部分） */
  traceItemName: string
  /** 测试项标识（追踪关系行「测试需求标识：XQ_DC」） */
  traceItemId: string
  /** 步骤行数（用例标识步骤范围写法 -001~00N） */
  stepCount: number
  /** 各步骤「通过与否」列的值 */
  stepResults: string[]
  /** 各步骤「期望结果与评估标准」列文字（工具四表38 列4 用例文字来源；旧格式无该列 → 空串数组） */
  stepExpects: string[]
  /** 各步骤「实测结果」列文字 */
  stepActuals: string[]
  /** 一格判定都没读到时的原因（报告告警点名用） */
  resultNote?: string
  /** 「执行状态」格值（已执行/未执行…） */
  executed: string
  /** 「问题单标识」格值（"/"或空 = 无问题单） */
  problemId: string
  /** 记录表所在最近的已知类型名 */
  typeName: string
}

/** 行内标签集合（匹配时去全部空白；"标   识" → "标识"） */
const LABELS = new Set([
  '测试用例名称', '标识', '追踪关系', '测试项综述', '测试用例综述', '用例初始化', '前提和约束',
  '执行状态', '测试时间', '测试人员', '监测人员', '问题单标识', '备注',
  '测试项名称', '测试项标识', '优先级', '测试项描述'
])

/** 格文本归一：去全部空白与零宽字符后精确比对（"标   识"、"通过⏎与否" → "标识"、"通过与否"） */
function normLabel(s: string): string {
  return s.replace(/[\s\u200b-\u200f\u2060]/g, '')
}

/** 步骤序号：半角/全角数字，允许尾随 、.．)）（与说明文档解析同一口径） */
export const STEP_NO_RE = /^[0-9０-９]+\s*[、.．)）]?$/

/**
 * 行内的标签→值对提取。标签格的值 = 其后第一个非空且非标签的格
 * （colspan 变体下格数浮动，按格文本匹配比按下标稳）。
 */
function labelPairs(rowCells: Element[]): Map<string, string> {
  const out = new Map<string, string>()
  for (let i = 0; i < rowCells.length; i++) {
    const label = normLabel(textOf(rowCells[i]).trim())
    if (!LABELS.has(label)) continue
    let value = ''
    for (let j = i + 1; j < rowCells.length; j++) {
      if (LABELS.has(normLabel(textOf(rowCells[j]).trim()))) break
      const t = textOf(rowCells[j]).trim()
      if (t !== '') {
        value = t
        break
      }
    }
    if (!out.has(label)) out.set(label, value)
  }
  return out
}

/** 追踪关系行三段文本解析：测试需求分析：章节号+项名 / 测试需求标识：项标识 */
export function parseRecordTrace(text: string): { chapter: string; itemName: string; itemId: string } {
  const chapter = /测试需求分析[:：]\s*([\d.]+)/.exec(text)?.[1] ?? ''
  const itemId = /测试需求标识[:：]\s*(\S+)/.exec(text)?.[1] ?? ''
  let itemName = ''
  if (chapter !== '') {
    const after = text.split(/测试需求分析[:：]/)[1] ?? ''
    itemName = (after.split('测试需求标识')[0] ?? '').replace(/^[\d.]+\s*/, '').trim()
  }
  return { chapter: chapter, itemName: itemName, itemId: itemId }
}

/** 一张用例记录表的结构化提取结果 */
export interface CaseRecordTable {
  /** 标签→值（测试用例名称/标识/追踪关系/执行状态/问题单标识/备注…） */
  labels: Map<string, string>
  /** 重复出现的标签（取值只取第一处，点名告警用） */
  dupLabels: string[]
  /** 步骤行数 */
  stepCount: number
  /** 各步骤「通过与否」列的值 */
  stepResults: string[]
  /** 各步骤「期望结果与评估标准」列文字（工具四表38 列4 用例文字来源；旧格式无该列 → 空） */
  stepExpects: string[]
  /** 各步骤「实测结果」列文字（同上，通常空或为截图说明文字） */
  stepActuals: string[]
  /** 一格判定都没读到时的原因（空串 = 读到了或无需说明） */
  resultNote: string
  /** 步骤表表头带「通过与否 / 实测结果」列（记录形态的标志，格值为空也算） */
  hasResultCols: boolean
}

/**
 * 单张用例记录表提取（记录文档与回归说明的用例表同构，两解析器共用）。
 * 命中条件：表内出现「测试用例名称」标签格且值非空。未命中返回 null。
 */
export function parseCaseRecordTable(tbl: Element): CaseRecordTable | null {
  const rows = children(tbl, W, 'tr')
  if (rows.length === 0) return null
  const labelRows = rows.map(r => children(r, W, 'tc'))
  // 命中判定：存在「测试用例名称 | 值 | 标识 | 值」同行特征。
  // 只认"测试用例名称"单格会把说明/追溯表的子列头（同格还有"测试用例标识"列）误判为用例表
  const hasCaseRow = labelRows.some(cells => {
    const labs = cells.map(c => normLabel(textOf(c).trim()))
    return labs.includes('测试用例名称') && labs.includes('标识')
  })
  if (!hasCaseRow) return null

  const labels = new Map<string, string>()
  const dupLabels: string[] = []
  for (const cells of labelRows) {
    for (const [k, v] of labelPairs(cells)) {
      if (labels.has(k)) {
        if (!dupLabels.includes(k)) dupLabels.push(k)
        continue
      }
      labels.set(k, v)
    }
  }
  if ((labels.get('测试用例名称') ?? '') === '') return null

  // 步骤行：表头行 = 首格「序号」或含「输入及操作 / 操作步骤」；其后首格为序号的行，直到标签行（执行状态）为止
  const headIdx = labelRows.findIndex(cells => {
    const labs = cells.map(c => normLabel(textOf(c).trim()))
    return labs[0] === '序号' || labs.some(l => l === '输入及操作' || l === '操作步骤')
  })
  const stepResults: string[] = []
  const stepExpects: string[] = []
  const stepActuals: string[] = []
  let hasResultCols = false
  /** 一格判定都没读到时的原因（报告告警点名用，避免只说「未识别到」让人无从查起） */
  let resultNote = ''
  if (headIdx >= 0) {
    const headCells = labelRows[headIdx]
    // 「通过与否」列 = 表头行中该标签格的下标（步骤行 tc 布局与表头一致）；
    // 期望/实测列同法定位（工具四表38 列4 的用例文字来源）
    const pIdx = headCells.findIndex(c => normLabel(textOf(c).trim()) === '通过与否')
    const eIdx = headCells.findIndex(c => normLabel(textOf(c).trim()) === '期望结果与评估标准')
    const aIdx = headCells.findIndex(c => normLabel(textOf(c).trim()) === '实测结果')
    hasResultCols = pIdx >= 0 || aIdx >= 0
    for (let r = headIdx + 1; r < labelRows.length; r++) {
      const cells = labelRows[r]
      if (cells.length === 0) continue
      const first = textOf(cells[0]).trim()
      const filled = cells.some((c, i) => i > 0 && normLabel(textOf(c)) !== '')
      if (first === '' && !filled && cells.length === headCells.length) continue // 全空行
      // 序号格为空 = Word 自动编号（2026-12-17 真实说明文档实测）：格数与表头一致、其余格有内容且不含标签格才算步骤行
      const isStep = STEP_NO_RE.test(first) ||
        (first === '' && filled && cells.length === headCells.length && !cells.some(c => LABELS.has(normLabel(textOf(c).trim()))))
      if (!isStep) break
      let res = ''
      if (pIdx >= 0 && pIdx < cells.length) res = textOf(cells[pIdx]).trim()
      let exp = ''
      if (eIdx >= 0 && eIdx < cells.length) exp = textOf(cells[eIdx]).trim()
      let act = ''
      if (aIdx >= 0 && aIdx < cells.length) act = textOf(cells[aIdx]).trim()
      stepResults.push(res)
      stepExpects.push(exp)
      stepActuals.push(act)
    }
    if (stepResults.every(s => s.trim() === '')) {
      const headNames = headCells.map(c => normLabel(textOf(c)).slice(0, 14)).filter(t => t !== '').join(' | ').slice(0, 160)
      const next = labelRows[headIdx + 1]
      const nextFirst = next === undefined ? '' : normLabel(textOf(next[0])).slice(0, 14)
      if (pIdx < 0) resultNote = '步骤表表头行没有「通过与否」列（该行实际列名：' + headNames + '）'
      else if (stepResults.length === 0) resultNote = '表头「通过与否」在第 ' + (pIdx + 1) + ' 列，但后面没有步骤行（' + (nextFirst === '' ? '后面没有数据行' : '下一行第一格是「' + nextFirst + '」') + '）'
      else resultNote = '表头「通过与否」在第 ' + (pIdx + 1) + ' 列，但 ' + stepResults.length + ' 个步骤行的这一格都是空的' +
        ((labelRows[headIdx + 1]?.length ?? 0) <= pIdx ? '（步骤行只有 ' + (labelRows[headIdx + 1]?.length ?? 0) + ' 格）' : '')
    }
  } else {
    resultNote = '没有找到步骤表表头行（需要首格为「序号」或含「输入及操作」的行）'
  }
  return {
    labels: labels,
    dupLabels: dupLabels,
    stepCount: stepResults.length,
    stepResults: stepResults,
    stepExpects: stepExpects,
    stepActuals: stepActuals,
    hasResultCols: hasResultCols,
    resultNote: resultNote
  }
}

/**
 * 文档里是否有「记录」形态的用例表：表内有「执行状态」行，或步骤表表头带「通过与否 / 实测结果」列（格值为空也算）。
 * 说明 / 回归说明的用例表同构但没有这些；追踪工具用它拦下「把测试记录传到说明 / 大纲 / 配对位置」。
 */
export function hasRecordCaseTable(office: OfficeFile): boolean {
  for (const node of bodyElements(office)) {
    if (localName(node) !== 'tbl') continue
    const rec = parseCaseRecordTable(node)
    if (rec === null) continue
    if (rec.labels.has('执行状态') || rec.hasResultCols) return true
  }
  return false
}

/** heading 栈节点（记录/回归说明解析共用：带层级与文本） */
interface HeadNode {
  level: number
  text: string
}

/** 栈里最靠前（最外层）的已知类型名；无命中返回空串 */
export function stackTypeName(stack: Array<{ text: string }>): string {
  for (const h of stack) {
    if (KNOWN_TYPE_NAMES.includes(h.text)) return h.text
  }
  return ''
}

/**
 * 解析测试记录文档：扫全部用例记录表 + heading 类型上下文。
 * 不定位特定章节（记录文档的用例表分布在「测试记录」章下，扫描全文档即可）。
 */
export function extractRecordCases(office: OfficeFile, issues: IssueCollector): RecordCase[] {
  const styles = parseStyles(office.styles)
  const out: RecordCase[] = []
  const stack: HeadNode[] = []
  for (const node of bodyElements(office)) {
    const tag = localName(node)
    if (tag === 'p') {
      const lvl = headingLevel(node, styles)
      if (lvl === null) continue
      const text = textOf(node).replace(/\n/g, '').trim()
      if (text === '') continue
      while (stack.length > 0 && stack[stack.length - 1].level >= lvl) stack.pop()
      stack.push({ level: lvl, text: text })
    } else if (tag === 'tbl') {
      const rec = parseCaseRecordTable(node)
      if (rec === null) continue
      const trace = parseRecordTrace(rec.labels.get('追踪关系') ?? '')
      const caseName = rec.labels.get('测试用例名称') ?? ''
      if (rec.dupLabels.length > 0) {
        issues.warning('RECORD_DUP_LABEL', '用例「' + caseName + '」的记录表里标签「' + rec.dupLabels.join('、') + '」重复出现，已取第一处，请人工核对', caseName)
      }
      out.push({
        caseName: rec.labels.get('测试用例名称') ?? '',
        caseId: rec.labels.get('标识') ?? '',
        traceChapter: trace.chapter,
        traceItemName: trace.itemName,
        traceItemId: trace.itemId,
        stepCount: rec.stepCount,
        stepResults: rec.stepResults,
        stepExpects: rec.stepExpects,
        stepActuals: rec.stepActuals,
        resultNote: rec.resultNote,
        executed: rec.labels.get('执行状态') ?? '',
        problemId: rec.labels.get('问题单标识') ?? '',
        typeName: stackTypeName(stack),
      })
    }
  }
  if (out.length === 0) {
    issues.error('NO_RECORD_TABLES', '未识别到用例记录表（表内应有「测试用例名称」「标识」行），请确认导入的是测试记录')
  }
  // 用例标识缺失的记录表（用户漏写标识格）：点名告警，行照常生成（标识留空不参与对齐）
  for (const c of out) {
    if (c.caseId === '') {
      issues.warning('RECORD_CASE_NO_ID', '用例「' + c.caseName + '」没有标识，无法与大纲对齐，需求列将留空', c.caseName)
    }
  }
  return out
}

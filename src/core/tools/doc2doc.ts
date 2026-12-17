/**
 * 小工具集合（15-小工具集合）：说明 / 记录文档 → 用例数据 + 用例表区间。
 *
 * 扫描源文档的顶层元素，逐块 DOM 化（用完即弃），命中的用例表产出两样东西：
 * ① 模板数据行 CaseRow（供目标模板渲染新表）；② 该表在 document.xml 里的原文区间（供原位替换）。
 * 两者的顺序一一对应——渲染出的新表按同序换回源文档，其余正文一个字节都不动。
 *
 * 字段来源：用例表标签格（名称/标识/综述/初始化/前提）+ 步骤行三列（操作/期望/序号）
 * + 追踪关系格（大纲章节号/项名/用例级需求标识）+ 标题栈（章节层级镜像）。
 * 说明/记录用例表里没有的字段（测试项标识、需求规格说明两列）留空或写 '/'。
 *
 * 异常口径（2026-12-16 边角验证）：步骤解析比解析层宽松（全角数字/带标点序号/异名表头），
 * 解析不出步骤、追踪关系解析失败、像用例表却被解析层拒绝的表，一律点名告警，绝不静默丢内容。
 */
import { DOMParser } from '@xmldom/xmldom'
import { localName, textOf, numPrOf, W, children } from '../parse/docx.ts'
import { parseNumbering, createChapterCounter } from '../parse/numbering.ts'
import { parseStyles, headingLevel, styleNumPr } from '../parse/styles.ts'
import { parseCaseRecordTable, parseRecordTrace } from '../parse/record.ts'
import { KNOWN_TYPE_NAMES, type GlobalParams, type IssueCollector, type PathEntry } from '../domain.ts'
import type { CaseRow } from '../convert/rows.ts'
import { readDocXml, partDoc, bodyChunks, isTableChunk, chunkElement } from './xmlio.ts'
import { cellText } from './celltext.ts'

/** 标题栈节点 */
interface HeadNode {
  level: number
  num: string
  text: string
}

export interface DocScan {
  /** 命中的用例（文档顺序） */
  cases: CaseRow[]
  /** 命中用例表在 document.xml 里的原文区间（与 cases 一一对应） */
  ranges: Array<{ from: number; to: number }>
}

/** 步骤序号：半角/全角数字，允许尾随 、.．)） */
const STEP_NO_RE = /^[0-9０-９]+\s*[、.．)）]?$/

function normCell(el: Element | undefined): string {
  return el === undefined ? '' : textOf(el).replace(/\s+/g, '')
}

/** 追踪关系格原文（按标签格定位，取其右侧第一个非同名格） */
function traceTextOf(tbl: Element): string {
  for (const tr of children(tbl, W, 'tr')) {
    const tcs = children(tr, W, 'tc')
    for (let i = 0; i < tcs.length; i++) {
      if (textOf(tcs[i]).replace(/\s+/g, '') !== '追踪关系') continue
      for (let j = i + 1; j < tcs.length; j++) {
        if (textOf(tcs[j]).replace(/\s+/g, '') === '追踪关系') continue
        return cellText(tcs[j]).trim()
      }
      return ''
    }
  }
  return ''
}

/**
 * 步骤行提取（宽松版，解析层严格版之外的兜底）：
 * - 表头行 = 首格「序号」或行内含「输入及操作 / 操作步骤」；操作列按表头含「操作」、期望列含「期望」定位
 * - 序号接受全角数字与尾随标点；表头之后遇到非步骤行即止
 * - **序号列用 Word 自动编号时单元格文本是空的**（2026-12-17 真实说明文档实测）：表头之后格数与表头一致、
 *   首格为空且操作/期望有内容的行按出现顺序当步骤行（序号接着上一个往后编）
 */
function extractSteps(tbl: Element): Array<{ no: number; action: string; expect: string }> {
  const rows = children(tbl, W, 'tr').map(tr => children(tr, W, 'tc'))
  let headIdx = -1
  for (let i = 0; i < rows.length; i++) {
    const labels = rows[i].map(normCell)
    if (labels.length === 0) continue
    if (labels[0] === '序号' || labels.some(l => l === '输入及操作' || l === '操作步骤')) {
      headIdx = i
      break
    }
  }
  let opIdx = 1
  let expIdx = 2
  if (headIdx >= 0) {
    const labels = rows[headIdx].map(normCell)
    const o = labels.findIndex(l => l.includes('操作'))
    const e = labels.findIndex(l => l.includes('期望'))
    if (o > 0) opIdx = o
    if (e > 0) expIdx = e
  }
  const headCells = headIdx >= 0 ? rows[headIdx].length : 0
  const out: Array<{ no: number; action: string; expect: string }> = []
  for (let i = headIdx >= 0 ? headIdx + 1 : 0; i < rows.length; i++) {
    const cells = rows[i]
    if (cells.length === 0) continue
    const first = textOf(cells[0]).trim()
    let no = Number.NaN
    if (STEP_NO_RE.test(first)) {
      const digits = first.replace(/[０-９]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xfee0)).replace(/[、.．)）]\s*$/, '')
      no = Number(digits)
    } else if (headIdx >= 0 && first === '' && cells.length === headCells) {
      // 自动编号的序号格为空：操作/期望都有内容才算步骤行；全空的行直接跳过（可能是空行）
      const hasContent =
        (opIdx < cells.length && normCell(cells[opIdx]) !== '') ||
        (expIdx < cells.length && normCell(cells[expIdx]) !== '')
      if (!hasContent) continue
      no = out.length + 1
    } else {
      if (headIdx >= 0) break
      continue
    }
    out.push({
      no: Number.isFinite(no) ? no : out.length + 1,
      action: opIdx < cells.length ? textOf(cells[opIdx]).trim() : '',
      expect: expIdx < cells.length ? textOf(cells[expIdx]).trim() : ''
    })
  }
  return out
}

/** 看起来是用例表（有「测试用例名称」且带追踪关系/综述/步骤表头之一）——用于点名被解析层拒绝的表 */
function looksLikeCaseTable(tbl: Element): boolean {
  const flat = textOf(tbl).replace(/\s+/g, '')
  if (!flat.includes('测试用例名称')) return false
  return flat.includes('追踪关系') || flat.includes('测试用例综述') || flat.includes('输入及操作') || flat.includes('操作步骤')
}

function labelValue(labels: Map<string, string>, ...names: string[]): string {
  for (const n of names) {
    const v = labels.get(n)
    if (v !== undefined && v !== '') return v
  }
  return ''
}

/** 文档形态识别：带执行状态/通过与否 → 记录；带终止条件/设计人员 → 说明；两者都有或都没有 → unknown */
export function detectDocKind(buf: Buffer): 'spec' | 'record' | 'unknown' {
  const { xml } = readDocXml(buf)
  const { docOpen, ranges } = bodyChunks(xml)
  const parser = new DOMParser()
  let rec = false
  let spec = false
  for (const r of ranges) {
    const chunk = xml.slice(r.from, r.to)
    if (!isTableChunk(chunk)) continue
    const c = chunkElement(parser, docOpen, chunk)
    if (c === null) continue
    const flat = textOf(c.el).replace(/\s+/g, '')
    if (flat.includes('执行状态') || flat.includes('通过与否')) rec = true
    if (flat.includes('终止条件') || flat.includes('设计人员')) spec = true
    if (rec && spec) break
  }
  if (rec === spec) return 'unknown'
  return rec ? 'record' : 'spec'
}

/**
 * 说明/记录文档 → 用例数据 + 用例表区间。
 * 章节槽位按标题栈（2 级及以下，产物骨架章节是 1 级）逐级映射 head2~head9，
 * 路径前缀与上一行不同才出标题；超过 8 层截断保留最后 8 层并告警。
 */
export function extractDocCases(buf: Buffer, params: GlobalParams, issues: IssueCollector): DocScan {
  const { zip, xml } = readDocXml(buf)
  const styles = parseStyles(partDoc(zip, 'word/styles.xml'))
  const counters = createChapterCounter(parseNumbering(partDoc(zip, 'word/numbering.xml')))
  const parser = new DOMParser()
  const { docOpen, ranges } = bodyChunks(xml)

  const stack: HeadNode[] = []
  const cases: CaseRow[] = []
  const hitRanges: Array<{ from: number; to: number }> = []
  // 各槽（head2~head9）上一行输出过的路径前缀
  const prevPrefix: string[] = ['', '', '', '', '', '', '', '']
  let warnedDeep = ''
  let tableNo = 0

  for (const r of ranges) {
    const chunk = xml.slice(r.from, r.to)
    const c = chunkElement(parser, docOpen, chunk)
    if (c === null) continue
    const node = c.el
    const tag = localName(node)
    if (tag === 'p') {
      const lvl = headingLevel(node, styles)
      if (lvl === null) continue
      const text = textOf(node).replace(/\n/g, '').trim()
      if (text === '') continue
      while (stack.length > 0 && stack[stack.length - 1].level >= lvl) stack.pop()
      const np = numPrOf(node) ?? styleNumPr(node, styles)
      stack.push({ level: lvl, num: np !== null ? counters.advance(np.numId, np.ilvl) : '', text: text })
      continue
    }
    if (tag !== 'tbl') continue
    tableNo++
    const rec = parseCaseRecordTable(node)
    if (rec === null) {
      if (looksLikeCaseTable(node)) {
        issues.warning('TOOLS_SKIPPED_TABLE', '第 ' + tableNo + ' 张表有「测试用例名称」但缺「标识」标签或名称为空，已跳过未转换', '第 ' + tableNo + ' 张表')
      }
      continue
    }

    const traceRaw = traceTextOf(node)
    const trace = parseRecordTrace(traceRaw)
    const pathAll: PathEntry[] = stack.filter(h => h.level >= 2).map(h => ({ level: h.level, text: h.text }))
    let path = pathAll
    if (pathAll.length > 8) {
      path = pathAll.slice(pathAll.length - 8)
      if (pathAll[0].text !== warnedDeep) {
        warnedDeep = pathAll[0].text
        issues.warning('PATH_TOO_DEEP', '标题层级超过 8 层，最浅的「' + pathAll[0].text + '」层未在生成文档中体现', pathAll[0].text)
      }
    }
    const typeName = stack.find(h => KNOWN_TYPE_NAMES.includes(h.text))?.text ?? ''
    const caseName = rec.labels.get('测试用例名称') ?? ''

    const rawSteps = extractSteps(node)
    if (rawSteps.length === 0) {
      issues.warning('TOOLS_NO_STEPS', '用例「' + caseName + '」没有识别到测试步骤行（表头需含「序号」或「输入及操作」），该用例步骤为空', caseName)
    }
    if (trace.chapter === '') {
      issues.warning('TOOLS_TRACE_UNPARSED', '用例「' + caseName + '」的追踪关系里没有「测试需求分析：章节号 项名」，转换后按原文整格保留', caseName)
    }

    const steps = rawSteps.map(s => ({
      no: s.no,
      action: s.action,
      expect: s.expect,
      // 执行列留空待填（说明→记录）；说明模板不用这两列
      actual: '',
      result: ''
    }))

    const row: CaseRow = {
      head2: null, head3: null, head4: null, head5: null, head6: null, head7: null, head8: null, head9: null,
      path: path,
      typeName: typeName,
      groupName: null,
      itemName: trace.itemName,
      chapter: trace.chapter,
      itemId: trace.itemId,
      caseId: rec.labels.get('标识') ?? '',
      mingcheng: caseName,
      summary: labelValue(rec.labels, '测试用例综述', '测试项综述'),
      init: labelValue(rec.labels, '用例初始化') !== '' ? labelValue(rec.labels, '用例初始化') : params.init,
      constraint: labelValue(rec.labels, '前提和约束') !== '' ? labelValue(rec.labels, '前提和约束') : params.constraint,
      steps: steps,
      designer: params.designer,
      testTime: params.testTime,
      tester: params.tester,
      monitor: params.monitor,
      trace: traceRaw,
      // 说明/记录的用例表里没有测试项标识与上游需求信息
      itemItemId: '',
      srsChapter: '/',
      srsDesc: '/',
      sysChapter: '/',
      sysName: '/',
      taskBookChapter: '/',
      taskBookName: '/',
      expectSource: '文档转换',
      suspectCount: 0,
      reviewed: false,
      excluded: false,
      dismissedSuspects: []
    }

    // 槽位分配：路径序号 → head2~head9，前缀变化才出标题，相邻同名层去重
    for (let s = 0; s < path.length; s++) {
      if (s > 0 && path[s].text === path[s - 1].text) continue
      const prefix = path.slice(0, s + 1).map(p => p.text).join('\u0000')
      if (prefix === prevPrefix[s]) continue
      if (s === 0) row.head2 = path[s].text
      else if (s === 1) row.head3 = path[s].text
      else if (s === 2) row.head4 = path[s].text
      else if (s === 3) row.head5 = path[s].text
      else if (s === 4) row.head6 = path[s].text
      else if (s === 5) row.head7 = path[s].text
      else if (s === 6) row.head8 = path[s].text
      else row.head9 = path[s].text
      prevPrefix[s] = prefix
    }

    cases.push(row)
    hitRanges.push(r)
  }

  if (cases.length === 0) {
    issues.error('NO_DOC_CASES', '未识别到用例表（表内应有「测试用例名称」「标识」行），请确认导入的是测试说明或测试记录')
  }
  return { cases: cases, ranges: hitRanges }
}

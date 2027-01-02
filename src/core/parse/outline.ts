import { textOf, numPrOf, localName, bodyElements, children, W, INVISIBLE_RE, type OfficeFile } from './docx.ts'
import { parseNumbering, createChapterCounter } from './numbering.ts'
import { parseStyles, headingLevel, styleNumPr } from './styles.ts'
import { extractItemTable } from './table.ts'
import { parseMethod, expandSoftBreaks } from './cases.ts'
import { parseDescription, resolveSummaries } from './describe.ts'
import { parseCriteriaCell, resolveCriteria } from './criteria.ts'
import { IssueCollector, KNOWN_TYPE_NAMES, STATIC_TYPE_NAMES, type ParsedOutline, type TestItem, type PathEntry, type PerfIndicator } from '../domain.ts'

export interface HeadingRef {
  level: number
  num: string
  text: string
  /** 本标题为栈顶时挂过测试项表格 */
  sawTable?: boolean
  /** 本标题之下出现过更深层标题（容器形态：配置项/功能测试等） */
  hasChild?: boolean
  /** 本标题为栈顶时出现过表格（含未能识别为测试项表格的） */
  sawTblAny?: boolean
}

/** 被顶掉/残留的标题裁决：无表无子标题 = 悬空；有表但表不是测试项表格 = 另一种告警 */
function warnIfDropped(h: HeadingRef, issues: IssueCollector): void {
  if (h.sawTable || h.hasChild) return
  const label = '「' + (h.num !== '' ? h.num + ' ' : '') + h.text + '」'
  if (h.sawTblAny) {
    issues.warning('TABLE_NOT_ITEM', '标题' + label + '下的表格不是测试项表格（首行应为「测试项名称」），已忽略', '测试项及方法')
  } else {
    issues.warning('HEADING_NO_TABLE', '标题' + label + '下没有测试项表格（可能写漏），该标题无测试项产出', '测试项及方法')
  }
}

/**
 * 解析大纲：定位「测试项及方法」节，产出领域模型（01 数据流）。
 * 不含业务规则（用例标识生成、动作/期望拆分都在转换层）。
 */
/** 「性能指标列表」表（序号 | 性能指标 | 指标来源）：整篇大纲里找，不限章节；报告性能类行的「要求值」取这里 */
function collectPerfIndicators(tbl: Element, out: PerfIndicator[]): void {
  const rows = children(tbl, W, 'tr')
  if (rows.length < 2) return
  const head = children(rows[0], W, 'tc').map(c => textOf(c).replace(/\s+/g, ''))
  const iText = head.findIndex(h => h.includes('性能指标'))
  const iSrc = head.findIndex(h => h.includes('指标来源'))
  if (iText < 0 || iSrc < 0) return
  for (let i = 1; i < rows.length; i++) {
    const cells = children(rows[i], W, 'tc')
    if (cells.length <= Math.max(iText, iSrc)) continue
    const text = textOf(cells[iText]).replace(/\s+/g, ' ').trim()
    const source = textOf(cells[iSrc]).replace(/\s+/g, ' ').trim()
    if (text === '' || text === '--') continue
    if (!out.some(o => o.text === text && o.source === source)) out.push({ text, source })
  }
}

export function extractOutline(office: OfficeFile, issues: IssueCollector): ParsedOutline {
  const counters = createChapterCounter(parseNumbering(office.numbering))
  const styles = parseStyles(office.styles)

  const stack: HeadingRef[] = []
  const items: TestItem[] = []
  let inSection = false
  let sectionLevel = 0
  let sawTable = false
  let manualChapterCount = 0
  // 「测试项及方法」节结束后不再收测试项表，但后面还可能有性能指标列表，所以继续扫完整篇
  let sectionDone = false
  const perfIndicators: PerfIndicator[] = []

  // body 顶层元素序列（≤20MB 整份 DOM / >20MB 分块即用即弃，对消费者同构——10-大文档处理 4.3）
  for (const node of bodyElements(office)) {
    const tag = localName(node)
    if (tag === 'p') {
      const lvl = headingLevel(node, styles)
      if (lvl === null) continue
      // 标题内的软换行（br）视为同一标题的排版断行，直接删除——层名参与类型匹配，
      // "功能\n测试" 不能因断行而识别失败；零宽字符一并剥离（WPS 编辑常残留
      // U+200B/U+FEFF 等不可见字符，会让"同名"容器在前缀去重里判异）
      const text = textOf(node).replace(/\n/g, '').replace(INVISIBLE_RE, '').trim()
      // 空标题（只挂编号没写文字）不进栈：进栈会以空名参与类型/组判定
      if (text === '') continue
      // 编号可能在段落直接格式或标题样式定义里（真实大纲：heading1-9 样式各带 numId+ilvl）
      const np = numPrOf(node) ?? styleNumPr(node, styles)
      let num = ''
      let hText = text
      if (np !== null) {
        num = counters.advance(np.numId, np.ilvl)
      } else {
        // 手打编号回退（2026-10-01）：标题无自动编号而正文自带「6.2.1.4.1 名称」式编号 →
        // 编号还原为章节号、文字剥掉编号前缀；有自动编号的正常大纲不受影响
        const m = /^(\d{1,3}(?:\.\d{1,3})+)[\s　]?(.*)$/.exec(text)
        if (m !== null) {
          num = m[1]
          hText = m[2].trim()
          manualChapterCount++
        }
      }

      if (!inSection) {
        if (/测试(?:项|内容)及方法/.test(text.replace(/\s+/g, ''))) {
          inSection = true
          sectionLevel = lvl
          stack.length = 0
        }
        continue
      }
      // 被顶掉的标题若无表也无子标题 = 悬空（用户写漏测试项表，2026-10-01 用户要求显式告警）。
      // 先弹栈检查再判节终止：本节最后一个悬空标题由终结本节的同级标题顶掉，不能漏
      if (sectionDone) continue
      while (stack.length > 0 && stack[stack.length - 1].level >= lvl) {
        warnIfDropped(stack.pop()!, issues)
      }
      if (lvl <= sectionLevel) { sectionDone = true; continue }
      for (const h of stack) h.hasChild = true
      stack.push({ level: lvl, num: num, text: hText })
    } else if (tag === 'tbl') {
      if (!inSection || sectionDone) {
        collectPerfIndicators(node, perfIndicators)
        continue
      }
      const top = stack[stack.length - 1]
      if (top) top.sawTblAny = true
      const t = extractItemTable(node)
      if (t === null) continue
      if (t.dupLabels.length > 0) {
        issues.warning('ITEM_DUP_LABEL', '测试项「' + t.name + '」的表里标签「' + t.dupLabels.join('、') + '」重复出现，已取最后一处，请人工核对', t.name)
      }
      sawTable = true
      if (top) top.sawTable = true
      const item = assembleItem(t, stack, issues)
      if (item !== null) items.push(item)
    }
  }

  if (!inSection) {
    throw new Error('未找到「测试项及方法」或「测试内容及方法」章节，请确认导入的是测试大纲')
  }
  // 文档在节内直接结束（无同级标题终结）的兜底：栈里残留的悬空标题也要告警
  while (stack.length > 0) warnIfDropped(stack.pop()!, issues)
  if (manualChapterCount > 0) {
    issues.info('MANUAL_CHAPTER_NUM', manualChapterCount + ' 个标题没有自动编号，已按正文手打编号还原章节号', '测试项及方法')
  }
  if (!sawTable) {
    issues.error('NO_TABLES', '「测试项及方法 / 测试内容及方法」章节内没有测试项表格')
  }

  let caseCount = 0
  let stepCount = 0
  for (const it of items) {
    caseCount += it.cases.length
    for (const c of it.cases) stepCount += c.steps.length
  }
  return { items: items, issues: issues.issues, stats: { items: items.length, cases: caseCount, steps: stepCount }, perfIndicators: perfIndicators }
}

function assembleItem(
  t: import('./table.ts').ItemTable,
  stack: HeadingRef[],
  issues: IssueCollector
): TestItem | null {
  const ctx = t.name || '未命名测试项'
  const head = stack[stack.length - 1]
  if (!head) {
    issues.error('TABLE_NO_HEADING', '测试项表格之前没有标题', ctx)
    return null
  }

  // 完整路径 = 栈中全部标题（栈顶即挂载点/项标题，栈是从节下第一级到挂载点的祖先链，
  // 容器/分系统等中间容器只是路径节点）。层级结构判断不再依赖固定的 level-4/5
  // ——生成文档按 path 序号逐级出标题，镜像大纲层级（2026-10-01 用户定稿）
  const path: PathEntry[] = stack.map(h => ({ level: h.level, text: h.text }))

  // 兼容字段（树导航/静态识别沿用旧语义）：
  // typeName = 从路径最深层往上第一个命中已知类型清单的层（含项标题自身——静态类型项名即类型名）；
  // 清单未覆盖的新类型回退「测试/审查/分析结尾的最深层」，再退首层
  let typeName = ''
  for (let i = path.length - 1; i >= 0; i--) {
    if (KNOWN_TYPE_NAMES.includes(path[i].text)) { typeName = path[i].text; break }
  }
  if (typeName === '') {
    for (let i = path.length - 1; i >= 0; i--) {
      if (/(测试|审查|分析)$/.test(path[i].text)) { typeName = path[i].text; break }
    }
  }
  if (typeName === '') typeName = path[0].text
  // groupName = 类型层之后、项标题之前的所有层（一层时原名，多层拼接；相邻时 null）。
  // 类型层取最后一次出现（静态「文档审查→文档审查」时命中项标题自身，中间层为空）
  let typeIdx = 0
  for (let i = path.length - 1; i >= 0; i--) {
    if (path[i].text === typeName) { typeIdx = i; break }
  }
  const middles = path.slice(typeIdx + 1, -1)
  const groupName = middles.length === 0 ? null : middles.map(m => m.text).join(' · ')

  // 软换行展开（2026-10-08 新变种）：三个内容格统一按 br 拆行/标题保真处理后再进切分
  const cases = parseMethod(expandSoftBreaks(t.method), issues, ctx)
  const desc = parseDescription(expandSoftBreaks(t.description), issues, ctx)
  const critCell = parseCriteriaCell(expandSoftBreaks(t.criteria), issues, ctx)
  const traceRel = parseTraceRelEx(t.traceText)
  const item: TestItem = {
    name: t.name,
    itemId: t.itemId,
    chapter: head.num,
    path: path,
    typeName: typeName,
    groupName: groupName,
    itemName: head.text,
    description: desc,
    cases: cases,
    criteriaCases: critCell.entries,
    criteriaOrphans: critCell.orphanItems,
    traceSrs: traceRel.srs,
    traceSys: traceRel.sys,
    traceTask: traceRel.task,
    traceSysDoc: traceRel.sysDocName,
    traceRaw: t.traceText,
    priority: t.priority,
    reqDesc: t.reqDesc,
    descRaw: t.descRaw,
    methodRaw: t.methodRaw,
    sufficientRaw: t.sufficientRaw,
    criteriaRaw: t.criteriaRaw
  }
  resolveCriteria(item, issues)
  resolveSummaries(item, issues)

  // 静态类测试项（文档审查/静态分析/代码审查/代码走查）的追踪关系常无外部文档引用：
  // 章节号填 / 名称填「隐含需求」（用户口径 2026-11-28）；格里写了真引用则按解析结果，不动
  if ((STATIC_TYPE_NAMES.includes(typeName) || typeName === '代码走查') &&
      traceRel.task.chapter === '/' && traceRel.sys.chapter === '/' && traceRel.srs.chapter === '/' &&
      (t.traceText.trim() === '' || t.traceText.trim() === '/' || t.traceText.trim() === '／')) {
    item.traceSrs = { chapter: '/', desc: '隐含需求' }
  }

  if (item.itemId === '') {
    issues.error('ITEM_ID_MISSING', '测试项「' + item.name + '」缺少测试项标识', ctx)
  }

  // 追踪关系有字但三类文档一块都没认出来（章节号与描述全空）→ 点名告警（此前静默 '--'，同事反馈才发现）；
  // 「隐含需求」与纯书名引用（描述列已如实写书名）是能认出来的合法形态，不在此列
  if (traceRel.task.chapter === '/' && traceRel.sys.chapter === '/' && traceRel.srs.chapter === '/' &&
      traceRel.task.desc === '/' && traceRel.sys.desc === '/' && traceRel.srs.desc === '/') {
    const raw = t.traceText.trim()
    if (raw !== '' && raw !== '/' && raw !== '／') {
      const brief = raw.length > 40 ? raw.slice(0, 40) + '…' : raw
      issues.warning('TRACE_REL_UNPARSED', '测试项「' + item.name + '」的追踪关系「' + brief + '」未能识别出文档章节号，追踪表对应列将为空，请人工核查该格写法', ctx)
    }
  }

  // 标识一致性（02 第八节）：测试项标识 vs 用例需求标识前缀
  let mismatchWarned = false
  for (const c of item.cases) {
    if (c.itemId === '' || item.itemId === '' || mismatchWarned) continue
    const cPrefix = c.itemId.split('_').slice(0, -1).join('_')
    if (cPrefix !== item.itemId) {
      issues.warning('ID_MISMATCH', '测试项标识 ' + item.itemId + ' 与用例需求标识 ' + c.itemId + ' 不一致，已按用例标题中的标识处理', ctx)
      mismatchWarned = true
    }
  }

  return item
}

/**
 * 追踪关系格 → 研制任务书 + 系统规格说明 + 需求规格说明三块（2026-11-27 报告追踪两列需求）。
 * 格内多行常是软换行（w:br 被拼成一行），按文档标签切分而非按行。
 * 现实格式容错（同事反馈"某些行没有内容"）：先剥不可见字符、全角数字归半角；
 * 标签到章节号之间容忍书名号/空格/标点/「第」「的」/括号等噪声；无标签裸文本兜底老写法
 * "4.3.1.2 章节名称"（整段当 SRS，与旧版一致）；"/"或空 → 三块双斜杠。
 */
export interface TraceDocRef { chapter: string; desc: string }

/** 文档标签（下一引用起点用）：截断上一条描述、多引用里跳过描述中的标签提及 */
const NEXT_DOC_RE = /(?:《[^《》]*)?(?:研制)?任务书|(?:《[^《》]*)?系统规格说明|(?:《[^《》]*)?(?:软件)?需求规格说明|(?:《[^《》]*)?(?:研制)?总要求|(?:《[^《》]*)?(?:试验)?总案|(?:《[^《》]*)?技术要求/

/** 章节号归一：尾点剥掉、尾字母并回章节号（「3.1.」→3.1；「3.1a」→3.1a；「3.1.a」→3.1a） */
function normChapter(raw: string): string {
  let c = raw
  let letter = ''
  if (/[A-Za-z]$/.test(c)) {
    letter = c.slice(-1)
    c = c.slice(0, -1)
  }
  return c.replace(/\.+$/, '') + letter
}

/** 从标签落点解析「章节号 + 描述」；标签在但后面没有章节号：
 *  标签是《…》书名里的（纯书名引用）→ 认作 chapter '/'、描述取书名或书名后的文字（不再整项全空）；裸标签 → null */
function traceDocOf(t: string, labelRe: RegExp, from = 0): { ref: TraceDocRef; next: number } | null {
  const re = new RegExp(labelRe.source, 'g')
  re.lastIndex = from
  const lm = re.exec(t)
  if (lm === null) return null
  const labelEnd = lm.index + lm[0].length
  const after = t.slice(labelEnd)
  // 尾字母只认孤立的一个（「3.1a」）；连着多个字母是紧随的英文词/占位（「3.2.6.1.1XXX发布能力」）不能吃
  const nm = /^([\s》〉）)】〕\]:：、，,；;第的]*)([（(【\[]?)\s*([0-9][0-9.]*(?:[A-Za-z](?![A-Za-z]))?)/.exec(after)
  if (nm === null) {
    const open = t.lastIndexOf('《', lm.index)
    if (open < 0 || open < t.lastIndexOf('》', lm.index)) return null
    const close = t.indexOf('》', labelEnd)
    if (close < 0) return null
    const book = t.slice(open, close + 1)
    const rest = t.slice(close + 1)
    const next = NEXT_DOC_RE.exec(rest)
    const desc = (next !== null ? rest.slice(0, next.index) : rest)
      .replace(/^[\s、，,。.;；:：]+/, '').replace(/[；;，,、。\s]+$/, '').trim()
    return { ref: { chapter: '/', desc: desc !== '' ? desc : book }, next: next !== null ? close + 1 + next.index : t.length }
  }
  const chapter = normChapter(nm[3]!)
  const raw = after.slice(nm[0].length)
  const next = NEXT_DOC_RE.exec(raw)
  let desc = (next !== null ? raw.slice(0, next.index) : raw)
    .replace(/^\s*[）)】\]]\s*/, '')
  // 「第X章」「第X节」的章 / 节紧跟数字不算描述；无「第」时只剥紧贴数字的「节」（「3.2节 名称」，不动「3.1 节目管理」）
  if (nm[1]!.includes('第')) desc = desc.replace(/^\s*[节章]\s*/, '')
  else desc = desc.replace(/^节\s*/, '')
  desc = desc.trim().replace(/[；;，,、。\s]+$/, '')
  return { ref: { chapter: chapter, desc: desc !== '' ? desc : '/' }, next: next !== null ? labelEnd + nm[0].length + next.index : t.length }
}

/** 同一标签的全部引用（同书双章节等）：跳进下一条文档标签继续往后找，描述里的标签提及不重复认 */
function traceDocHits(t: string, labelRe: RegExp): { index: number; ref: TraceDocRef }[] {
  const out: { index: number; ref: TraceDocRef }[] = []
  let from = 0
  while (from < t.length) {
    const re = new RegExp(labelRe.source, 'g')
    re.lastIndex = from
    const lm = re.exec(t)
    if (lm === null) break
    const hit = traceDocOf(t, labelRe, from)
    if (hit === null) {
      from = lm.index + lm[0].length
      continue
    }
    out.push({ index: lm.index, ref: hit.ref })
    from = Math.max(hit.next, lm.index + lm[0].length)
  }
  return out
}

/** 同书多引用合并：章节号 / 描述各自去重后顿号连接；有真章节号的引用优先（纯书名 '/' 不挤进章节号） */
function mergeTraceRefs(list: TraceDocRef[]): TraceDocRef | null {
  const real = list.filter(r => r.chapter !== '/')
  const use = real.length > 0 ? real : list
  if (use.length === 0) return null
  if (use.length === 1) return use[0]
  const chapters = [...new Set(use.map(r => r.chapter))].join('、')
  const descs = [...new Set(use.map(r => r.desc).filter(d => d !== '/'))].join('、')
  return { chapter: chapters, desc: descs !== '' ? descs : '/' }
}

/** 无标签裸文本引用（《某标准》4.3.1.2 名称 / 4.3.1.2 名称）：章节号 + 到下一引用为止的描述。
 *  多处引用（同书双章节、裸双章节）各自成条合并；章节号统一走 normChapter（尾点、尾字母）。 */
function bareTraceRefs(t: string): TraceDocRef[] {
  const starts: Array<{ at: number; end: number; chapter: string }> = []
  for (const m of t.matchAll(/》\s*([0-9][0-9.]*(?:[A-Za-z](?![A-Za-z]))?)/g)) {
    // 引用起点算到《为止：上一条描述截在下一本书名之前（「功能甲；《某标准》4.3…」不留残尾）
    const open = t.lastIndexOf('《', m.index!)
    starts.push({ at: open >= 0 ? open : m.index!, end: m.index! + m[0].length, chapter: normChapter(m[1]!) })
  }
  if (starts.length === 0) {
    for (const m of t.matchAll(/(^|[；;，,。\n\s])\s*([0-9][0-9.]*(?:[A-Za-z](?![A-Za-z]))?)/g)) {
      const ch = normChapter(m[2]!)
      // 中段只认带点的章节号（「版本 1.0」不算）；空格分隔的章节号要求 ≥2 个点（「4.3.1.3」）
      if (m.index > 0 && (!ch.includes('.') || (m[1]! === ' ' || m[1]! === '\t') && (ch.match(/\./g) ?? []).length < 2)) continue
      starts.push({ at: m.index! + m[0].length - m[2]!.length, end: m.index! + m[0].length, chapter: ch })
    }
  }
  return starts.map((s, i) => {
    const stop = i + 1 < starts.length ? starts[i + 1].at : t.length
    const desc = t.slice(s.end, stop).replace(/^[\s、，,。.;；:：]+/, '').replace(/[；;，,、。\s]+$/, '').trim()
    return { chapter: s.chapter, desc: desc !== '' ? desc : '/' }
  })
}

/** 上游需求文档的书名集合：组名/归类按它判（2026-12-07 内网反馈——追踪的不一定是系统规格说明，
 *  也可能是研制总要求/试验总案/技术要求等，按实际书名展示）。顺序即判定优先级。 */
const SYS_DOC_NAMES = ['系统规格说明', '研制总要求', '试验总案', '技术要求'] as const

/** 追踪格文本 → { 三块解析, sys 块实际书名 }。书名优先归类：
 *  《X》引用按 X 含的关键词分块（任务书/需求规格说明/其余上游文档→sys），多引用各归各位；
 *  裸标签（无书名号）老路径兜底。sysDocName = sys 块实际书名（无 → undefined，表头用默认名）。 */
export function parseTraceRelEx(text: string): { task: TraceDocRef; sys: TraceDocRef; srs: TraceDocRef; sysDocName?: string } {
  const r: { task: TraceDocRef; sys: TraceDocRef; srs: TraceDocRef; sysDocName?: string } = parseTraceRel(text)
  // 书名抽取：《某文档》后跟章节号（允许「第X节」噪声）——逐个书名归类
  const re = /《([^《》]+)》[^《》]*?([0-9][0-9.]*)/g
  for (const m of text.matchAll(re)) {
    const name = m[1]!.replace(/\s+/g, '')
    if (name.includes('需求规格说明')) continue // srs 块已有同名归属
    if (name.includes('任务书')) continue
    const key = SYS_DOC_NAMES.find(k => name.includes(k))
    if (key !== undefined) {
      r.sysDocName = key // 组名用短名（《XX系统规格说明》→「系统规格说明」，不带项目前缀）
      break
    }
  }
  return r
}

export function parseTraceRel(text: string): { task: TraceDocRef; sys: TraceDocRef; srs: TraceDocRef } {
  const dash = (): TraceDocRef => ({ chapter: '/', desc: '/' })
  // 零宽字符会卡断「需求规格说明」与章节号之间的匹配；全角数字进不了 [0-9] —— 都先归一
  const t = text
    .replace(INVISIBLE_RE, '')
    .replace(/[０-９]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0))
    .replace(/．/g, '.')
    .trim()
  if (t === '' || t === '/' || t === '／') return { task: dash(), sys: dash(), srs: dash() }
  // 「隐含需求」= 无外部文档引用的合法形态（2026-11-28 同事大纲实证 15 处全为此写法）：描述如实保留，不算解析失败
  if (t === '隐含需求') return { task: dash(), sys: dash(), srs: { chapter: '/', desc: '隐含需求' } }
  const task = mergeTraceRefs(traceDocHits(t, /(?:研制)?任务书/).map(h => h.ref)) ?? dash()
  // sys 位置 = 上游需求文档（系统规格说明/研制总要求/试验总案/技术要求，2026-12-07 内网反馈扩容）；
  // 书名号格式《研制总要求》4.2.1 的标签文本本身命中正则，闭合书名号由 nm 的前导字符类吃掉；
  // 多上游引用时取**文本中最靠前出现**的（与书名抽取的"第一个上游"一致），不按标签优先级
  const sysGroups = [ /系统规格说明/, /(?:研制)?总要求/, /(?:试验)?总案/, /技术要求/ ]
    .map(re => traceDocHits(t, re))
    .filter(hs => hs.length > 0)
    .sort((a, b) => a[0].index - b[0].index)
  const sys = sysGroups.length > 0 ? mergeTraceRefs(sysGroups[0].map(h => h.ref)) ?? dash() : dash()
  const srs = mergeTraceRefs(traceDocHits(t, /(?:软件)?需求规格说明/).map(h => h.ref)) ?? dash()
  // 无标签裸文本兜底：老写法"4.3.1.2 章节名称"整段当 SRS（与旧版逐字节一致）；多处引用各自成条合并
  if (task.chapter === '/' && sys.chapter === '/' && srs.chapter === '/' &&
      task.desc === '/' && sys.desc === '/' && srs.desc === '/') {
    const bare = mergeTraceRefs(bareTraceRefs(t))
    if (bare !== null) return { task, sys, srs: bare }
  }
  return { task, sys, srs }
}

/** 追踪关系格 → 需求规格说明的章节号与描述（说明/回归表的追踪行解析沿用）。"/"或空 → 两条斜杠。 */
export function parseSrsTrace(text: string): { chapter: string; desc: string } {
  return parseTraceRel(text).srs
}

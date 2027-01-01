/**
 * 外发清理（15-小工具集合 tab6）：接受全部修订 / 清空批注 / 清文档属性。
 *
 * 三项各自独立开关，可一次做完。文档正文按顶层元素分块处理：只有含标记的块才重新序列化，
 * 其余正文逐字节不变（沿用小工具的替换纪律）。
 *
 * 接受修订的口径：插入（w:ins）与移入（w:moveTo）保留内容；删除（w:del）与移出（w:moveFrom）丢弃内容；
 * 格式/编号变更记录（*Change）剥除、只留最终格式；行删除标记（w:trPr/w:del）删整行。
 * 单元格插入/删除标记（w:cellIns / w:cellDel）**只剥标记、不动单元格结构**——删单元格会改表格网格，
 * 风险高于收益，这类修订计数后交人工确认。
 */
import { DOMParser, XMLSerializer } from '@xmldom/xmldom'
import { localName } from '../parse/docx.ts'
import { readDocXml, bodyChunks, chunkElement, serializeEl, applyReplacements, putPart, writeDocXml, type Replacement } from './xmlio.ts'

export interface CleanupOptions {
  acceptRevisions: boolean
  clearComments: boolean
  clearProps: boolean
}

export interface CleanupStats {
  /** 处理掉的修订处数（插入/删除/移动/属性变更/行删除/单元格标记） */
  revisions: number
  /** 清掉的批注条数 */
  comments: number
  /** 清掉的属性项数 */
  props: number
  /** 单元格修订标记数（只剥标记，需人工确认） */
  cellMarks: number
  /** 含修订/批注但解析失败、没能处理的块/部件数：产物里可能残留，调用方必须提示人工核对 */
  unparsed: number
}

export interface CleanupResult {
  doc: Buffer
  stats: CleanupStats
}

/** 丢弃内容的元素 */
const DROP = new Set(['del', 'moveFrom'])
/** 保留内容（解包）的元素 */
const UNWRAP = new Set(['ins', 'moveTo'])
/** 修订范围标记（无内容，直接删） */
const RANGE_MARKS = new Set([
  'moveFromRangeStart', 'moveFromRangeEnd', 'moveToRangeStart', 'moveToRangeEnd',
  'customXmlInsRangeStart', 'customXmlInsRangeEnd', 'customXmlDelRangeStart', 'customXmlDelRangeEnd',
  'customXmlMoveFromRangeStart', 'customXmlMoveFromRangeEnd', 'customXmlMoveToRangeStart', 'customXmlMoveToRangeEnd'
])
/** 属性变更记录（接受 = 剥掉记录，只留当前属性） */
const PROP_CHANGES = new Set([
  'rPrChange', 'pPrChange', 'tblPrChange', 'tcPrChange', 'trPrChange', 'sectPrChange',
  'tblGridChange', 'tblPrExChange', 'numberingChange'
])
const CELL_INS = 'cellIns'
const CELL_DEL = 'cellDel'
const COMMENT_TAGS = new Set(['commentRangeStart', 'commentRangeEnd', 'commentReference'])

const REV_MARK = /<w:(ins|del|moveFrom|moveTo|cellIns|cellDel|rPrChange|pPrChange|tblPrChange|tcPrChange|trPrChange|sectPrChange|tblGridChange|tblPrExChange|numberingChange|moveFromRangeStart|moveFromRangeEnd|moveToRangeStart|moveToRangeEnd|customXmlInsRangeStart|customXmlInsRangeEnd|customXmlDelRangeStart|customXmlDelRangeEnd|customXmlMoveFromRangeStart|customXmlMoveFromRangeEnd|customXmlMoveToRangeStart|customXmlMoveToRangeEnd)[\s/>]/
const CMT_MARK = /<w:comment(RangeStart|RangeEnd|Reference)[\s/>]/

const COMMENT_PARTS = ['word/comments.xml', 'word/commentsExtended.xml', 'word/commentsIds.xml', 'word/commentsExtensible.xml']
const COMMENT_REL_TYPES = ['comments', 'commentsExtended', 'commentsIds', 'commentsExtensible']

/** 删掉整棵子树并计数 */
function dropNode(el: Element, stats: CleanupStats, count = true): void {
  el.parentNode?.removeChild(el)
  if (count) stats.revisions++
}

/** 解包：把子节点提到父级后删掉自己 */
function unwrapNode(el: Element, stats: CleanupStats): void {
  const parent = el.parentNode
  if (parent === null) return
  while (el.firstChild !== null) parent.insertBefore(el.firstChild, el)
  parent.removeChild(el)
  stats.revisions++
}
function childElements(el: Element): Element[] {
  const out: Element[] = []
  for (let i = 0; i < el.childNodes.length; i++) {
    const n = el.childNodes.item(i)
    if (n !== null && n.nodeType === 1) out.push(n as Element)
  }
  return out
}

/** 整行删除标记（w:trPr/w:del）→ 删整行 */
function dropDeletedRows(root: Element, stats: CleanupStats): void {
  const walk = (el: Element): void => {
    for (const child of childElements(el)) {
      if (localName(child) === 'tr') {
        const trPr = childElements(child).find(c => localName(c) === 'trPr')
        if (trPr !== undefined && childElements(trPr).some(c => localName(c) === 'del')) {
          child.parentNode?.removeChild(child)
          stats.revisions++
          continue
        }
      }
      walk(child)
    }
  }
  walk(root)
}

function acceptRevisionsIn(root: Element, stats: CleanupStats): void {
  dropDeletedRows(root, stats)
  const handle = (node: Element): void => {
    const name = localName(node)
    if (DROP.has(name)) {
      dropNode(node, stats)
      return
    }
    if (UNWRAP.has(name)) {
      // 解包后子节点升到父级，这些新节点本身也要继续处理（插入里套删除/插入）
      const promoted = childElements(node)
      unwrapNode(node, stats)
      for (const p of promoted) handle(p)
      return
    }
    if (RANGE_MARKS.has(name) || PROP_CHANGES.has(name) || name === CELL_INS) {
      dropNode(node, stats)
      return
    }
    if (name === CELL_DEL) {
      node.parentNode?.removeChild(node)
      stats.cellMarks++
      stats.revisions++
      return
    }
    for (const child of childElements(node)) handle(child)
  }
  for (const child of childElements(root)) handle(child)
}

function clearCommentsIn(root: Element, stats: CleanupStats): void {
  const walk = (el: Element): void => {
    for (const child of childElements(el)) {
      if (COMMENT_TAGS.has(localName(child))) {
        child.parentNode?.removeChild(child)
        if (localName(child) === 'commentReference') stats.comments++
        continue
      }
      walk(child)
    }
  }
  walk(root)
}

/** 从小部件 XML 里删掉指定标签（自闭合或成对），返回命中数 */
function stripTags(xml: string, tags: string[]): { xml: string; hit: number } {
  let out = xml
  let hit = 0
  for (const tag of tags) {
    const re = new RegExp('<' + tag.replace(':', '\\:') + '(?:\\s[^>]*)?(?:/>|>[\\s\\S]*?</' + tag.replace(':', '\\:') + '>)', 'g')
    out = out.replace(re, () => {
      hit++
      return ''
    })
  }
  return { xml: out, hit }
}

function partText(zip: ReturnType<typeof readDocXml>['zip'], name: string): string | null {
  const f = zip.file(name)
  return f === null ? null : f.asText()
}

/** xmldom 序列化器收自家 Node 类型，与全局 Document 类型不一致——边界就地取参数类型 */
type XmlDomNode = Parameters<XMLSerializer['serializeToString']>[0]

const STORY_PART = /^word\/(header\d*|footer\d*|footnotes|endnotes)\.xml$/

/** 页眉/页脚/脚注/尾注整份处理（部件小，不做分块）。
 *  next 为 null 表示无标记不用动；failed 表示解析失败——该部件原样留在产物里，调用方要计数提示 */
function processStoryPart(text: string, opts: CleanupOptions, stats: CleanupStats): { next: string | null; failed: boolean } {
  const needRev = opts.acceptRevisions && REV_MARK.test(text)
  const needCmt = opts.clearComments && CMT_MARK.test(text)
  if (!needRev && !needCmt) return { next: null, failed: false }
  let doc: Document | null = null
  try {
    doc = new DOMParser().parseFromString(text, 'application/xml') as unknown as Document
  } catch {
    return { next: null, failed: true }
  }
  if (doc === null || !doc.documentElement) return { next: null, failed: true }
  const root = doc.documentElement
  if (needRev) acceptRevisionsIn(root, stats)
  if (needCmt) clearCommentsIn(root, stats)
  const body = new XMLSerializer().serializeToString(root as unknown as XmlDomNode)
  return { next: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' + body, failed: false }
}

function* cleanupStages(buf: Buffer, opts: CleanupOptions): Generator<string, CleanupResult> {
  yield '正在读取文档…'
  const { zip, xml } = readDocXml(buf)
  let docXml = xml
  const stats: CleanupStats = { revisions: 0, comments: 0, props: 0, cellMarks: 0, unparsed: 0 }

  yield '正在处理正文…'
  /* ① 正文：按顶层块处理，只重序列化含标记的块 */
  if (opts.acceptRevisions || opts.clearComments) {
    const parser = new DOMParser()
    const { docOpen, ranges } = bodyChunks(xml)
    const reps: Replacement[] = []
    for (const r of ranges) {
      const chunk = xml.slice(r.from, r.to)
      const needRev = opts.acceptRevisions && REV_MARK.test(chunk)
      const needCmt = opts.clearComments && CMT_MARK.test(chunk)
      if (!needRev && !needCmt) continue
      const c = chunkElement(parser, docOpen, chunk)
      if (c === null) {
        // 解析失败的块原样留在产物里（修订/批注没清掉）——计数，调用方提示人工核对，不能静默
        stats.unparsed++
        continue
      }
      if (needRev) acceptRevisionsIn(c.el, stats)
      if (needCmt) clearCommentsIn(c.el, stats)
      reps.push({ from: r.from, to: r.to, xml: serializeEl(c.el, docOpen) })
      if (reps.length % 500 === 0) yield '正在处理正文…'
    }
    if (reps.length > 0) docXml = applyReplacements(xml, reps)
  }

  yield '正在处理页眉页脚与批注…'
  /* ①-b 页眉/页脚/脚注/尾注：整份解析（部件小），含标记才重写 */
  if (opts.acceptRevisions || opts.clearComments) {
    for (const name of Object.keys(zip.files)) {
      if (!STORY_PART.test(name)) continue
      const text = partText(zip, name)
      if (text === null) continue
      const r = processStoryPart(text, opts, stats)
      if (r.failed) stats.unparsed++
      else if (r.next !== null) putPart(zip, name, r.next)
    }
  }

  /* ①-c 接受修订后关闭修订记录，否则对方打开还会继续记录新修订 */
  if (opts.acceptRevisions) {
    const settings = partText(zip, 'word/settings.xml')
    if (settings !== null && settings.includes('trackChanges')) {
      putPart(zip, 'word/settings.xml', settings
        .replace(/<w:trackChanges\s*\/>/g, '')
        .replace(/<w:trackChanges\b[^>]*>[\s\S]*?<\/w:trackChanges>/g, ''))
    }
  }

  /* ② 批注部件、关系与内容类型 */
  if (opts.clearComments) {
    const part = partText(zip, 'word/comments.xml')
    if (part !== null && stats.comments === 0) {
      // 正文里没有锚点但部件里有批注（异常文档）：按部件里的条数计数
      stats.comments = (part.match(/<w:comment[\s>]/g) ?? []).length
    }
    for (const name of COMMENT_PARTS) {
      if (zip.file(name) !== null) zip.remove(name)
    }
    const rels = partText(zip, 'word/_rels/document.xml.rels')
    if (rels !== null) {
      const re = new RegExp('<Relationship\\b[^>]*Type="[^"]*/(?:' + COMMENT_REL_TYPES.join('|') + ')"[^>]*/>', 'g')
      putPart(zip, 'word/_rels/document.xml.rels', rels.replace(re, ''))
    }
    const ct = partText(zip, '[Content_Types].xml')
    if (ct !== null) {
      putPart(zip, '[Content_Types].xml', ct.replace(/<Override\b[^>]*PartName="\/word\/comments[^"]*"[^>]*\/>/g, ''))
    }
  }

  yield '正在清理文档属性…'
  /* ③ 文档属性：作者、最后修改者、修订次数、公司、管理者（标题/主题/关键词保留） */
  if (opts.clearProps) {
    const core = partText(zip, 'docProps/core.xml')
    if (core !== null) {
      const r = stripTags(core, ['dc:creator', 'cp:lastModifiedBy', 'cp:revision'])
      stats.props += r.hit
      putPart(zip, 'docProps/core.xml', r.xml)
    }
    const app = partText(zip, 'docProps/app.xml')
    if (app !== null) {
      const r = stripTags(app, ['Company', 'Manager'])
      stats.props += r.hit
      putPart(zip, 'docProps/app.xml', r.xml)
    }
  }

  yield '正在打包…'
  return { doc: writeDocXml(zip, docXml), stats: stats }
}

export function cleanupDocx(buf: Buffer, opts: CleanupOptions): CleanupResult {
  const it = cleanupStages(buf, opts)
  for (;;) {
    const r = it.next()
    if (r.done) return r.value
  }
}

/** 分阶段版：每个子步骤之前 await between（服务端据此让出事件循环、查取消、换阶段文字）；产物与同步版逐字节相同 */
export async function cleanupDocxStaged(buf: Buffer, opts: CleanupOptions, between: (text: string) => Promise<void>): Promise<CleanupResult> {
  const it = cleanupStages(buf, opts)
  for (;;) {
    const r = it.next()
    if (r.done) return r.value
    await between(r.value)
  }
}

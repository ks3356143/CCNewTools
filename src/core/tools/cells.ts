/**
 * 小工具集合（15-小工具集合）：单元格填充 / 清空 / 提取。
 *
 * 定位规则与老工具一致：遍历正文顶层表格的每一行，找文本等于「单元格标题」的格，
 * 向右跳过连续的同名格，取第一个非同名格作为目标格；每张表只处理第一处命中。
 *
 * 与老工具的两处不同（2026-12-16 边角验证）：
 * ① **原位替换**：按顶层元素偏移只换命中的表格，其余正文逐字节不动；逐表 DOM 化、用完即弃，
 *    不整篇 DOM 化（250MB 记录整篇 DOM 实测爆内存）。
 * ② **不误删内容**：目标格里的图片 / 嵌入对象 / 书签 / 超链接一律保留；
 *    文本为空但含图片的格视为非空，填充不覆盖（老工具 python-docx 直接重置整格会删图）。
 */
import PizZip from 'pizzip'
import { DOMParser, XMLSerializer } from '@xmldom/xmldom'
import { W, children, textOf, firstDeep, INVISIBLE_RE, bodyRangeOf, topLevelRanges } from '../parse/docx.ts'

/** xmldom 序列化器收自家 Node 类型，与全局 Document 类型不一致——边界就地取参数类型 */
type XmlDomNode = Parameters<XMLSerializer['serializeToString']>[0]

const DOC = 'word/document.xml'
const XML_NS = 'http://www.w3.org/XML/1998/namespace'

/** 归一：剥零宽字符 + 去首尾空白（Word/WPS 粘贴常残留零宽，标题匹配前一律剥离） */
function norm(s: string): string {
  return s.replace(INVISIBLE_RE, '').trim()
}

/** 格文本：段落间补换行 */
function cellText(tc: Element): string {
  const paras = children(tc, W, 'p')
  if (paras.length === 0) return textOf(tc)
  return paras.map(p => textOf(p)).join('\n')
}

/** 含图片 / 嵌入对象（视觉内容，文本为空也不等于空格） */
function hasVisual(el: Element): boolean {
  return el.getElementsByTagNameNS(W, 'drawing').length > 0 ||
    el.getElementsByTagNameNS(W, 'pict').length > 0 ||
    el.getElementsByTagNameNS(W, 'object').length > 0
}

/** 标签格右侧第一个非同名格；本行没有可用目标格时继续看下一行 */
function findTarget(tbl: Element, label: string): Element | null {
  const want = norm(label)
  for (const tr of children(tbl, W, 'tr')) {
    const tcs = children(tr, W, 'tc')
    for (let i = 0; i < tcs.length; i++) {
      if (norm(cellText(tcs[i])) !== want) continue
      for (let j = i + 1; j < tcs.length; j++) {
        if (norm(cellText(tcs[j])) === want) continue
        return tcs[j]
      }
      break
    }
  }
  return null
}

/** 去掉文本 run（保留纯图片 run、书签、超链接等受保护节点） */
function stripTextRuns(root: Element): void {
  const runs = Array.from(root.getElementsByTagNameNS(W, 'r')) as Element[]
  for (const r of runs) {
    if (r.getElementsByTagNameNS(W, 't').length === 0) continue
    if (hasVisual(r)) continue
    r.parentNode?.removeChild(r)
  }
}

function appendRun(doc: Document, p: Element, text: string, rPr: Element | null): void {
  const r = doc.createElementNS(W, 'w:r')
  if (rPr !== null) r.appendChild(rPr.cloneNode(true))
  const t = doc.createElementNS(W, 'w:t')
  t.setAttributeNS(XML_NS, 'xml:space', 'preserve')
  t.textContent = text
  r.appendChild(t)
  p.appendChild(r)
}

/** 写目标格：保留首个文本 run 的 rPr 与首段 pPr；多行文本按换行拆成真段落；图片/书签不动 */
function writeCell(doc: Document, tc: Element, value: string): void {
  const paras = children(tc, W, 'p')
  let base = paras[0]
  if (base === undefined) {
    base = doc.createElementNS(W, 'w:p')
    tc.appendChild(base)
  }
  const firstRun = firstDeep(base, W, 'r')
  const rPr = firstRun !== null ? firstDeep(firstRun, W, 'rPr') : null
  const rPrClone = rPr !== null ? (rPr.cloneNode(true) as Element) : null

  for (let i = 1; i < paras.length; i++) {
    const p = paras[i]
    if (hasVisual(p) || p.getElementsByTagNameNS(W, 'bookmarkStart').length > 0) {
      stripTextRuns(p) // 保留带受保护内容的段落壳
    } else {
      p.parentNode?.removeChild(p)
    }
  }
  stripTextRuns(base)

  const lines = value.split('\n')
  appendRun(doc, base, lines[0], rPrClone)
  let prev = base
  for (let i = 1; i < lines.length; i++) {
    const np = base.cloneNode(false) as Element
    const pPr = children(base, W, 'pPr')[0]
    if (pPr !== undefined) np.appendChild(pPr.cloneNode(true))
    appendRun(doc, np, lines[i], rPrClone)
    prev.parentNode?.insertBefore(np, prev.nextSibling)
    prev = np
  }
}

function readDocXml(buf: Buffer): { zip: PizZip; xml: string } {
  const zip = new PizZip(buf)
  const file = zip.file(DOC)
  if (file === null) throw new Error('文件损坏：缺少 word/document.xml，请确认是 Word 文档')
  return { zip: zip, xml: file.asText() }
}

function isTableChunk(chunk: string): boolean {
  if (!chunk.startsWith('<w:tbl')) return false
  const c = chunk[6]
  return c === '>' || c === ' ' || c === '/'
}

/** 单块表格 DOM 化（复用根开标签的 xmlns 声明，与整份解析一致） */
function tableOf(parser: DOMParser, docOpen: string, chunk: string): { doc: Document; tbl: Element } | null {
  let d: Document | null = null
  try {
    const parsed = parser.parseFromString(docOpen + chunk + '</w:document>', 'application/xml') as unknown as Document
    if (parsed.documentElement) d = parsed
  } catch {
    d = null
  }
  if (d === null || !d.documentElement) return null
  const root = d.documentElement
  for (let i = 0; i < root.childNodes.length; i++) {
    const n = root.childNodes.item(i)
    if (n.nodeType === 1) return { doc: d, tbl: n as Element }
  }
  return null
}

function serializeTable(tbl: Element, docOpen: string): string {
  let out = new XMLSerializer().serializeToString(tbl as unknown as XmlDomNode)
  out = out.replace(/^\s*<\?xml[^>]*\?>\s*/, '')
  // 克隆段落会带上重复的 paraId/textId，整表剥掉由 Word 重新分配
  out = out.replace(/ w14:(?:paraId|textId)="[^"]*"/g, '')
  // 单独序列化会把作用域内 xmlns 声明全挂到根元素上；插回原文档时根已声明，只剥重复的那部分
  const declared = new Set<string>()
  for (const m of docOpen.matchAll(/\sxmlns:([A-Za-z0-9]+)="[^"]*"/g)) declared.add(m[1])
  out = out.replace(/^<w:tbl\b[^>]*>/, tag =>
    tag.replace(/\s+xmlns:([A-Za-z0-9]+)="[^"]*"/g, (whole, prefix: string) => (declared.has(prefix) ? '' : whole)))
  return out
}

function applyReplacements(xml: string, reps: Array<{ from: number; to: number; xml: string }>): string {
  let out = xml
  for (const r of [...reps].sort((a, b) => b.from - a.from)) {
    out = out.slice(0, r.from) + r.xml + out.slice(r.to)
  }
  return out
}

interface Replacement { from: number; to: number; xml: string }

/** 填充：只写空目标格（文本空且无图片）；limit 给出时写满该数量即停 */
export function fillCells(
  buf: Buffer,
  opts: { label: string; value: string; limit?: number }
): { doc: Buffer; hit: number; filled: number } {
  const { zip, xml } = readDocXml(buf)
  const { docOpen, start, end } = bodyRangeOf(xml)
  const parser = new DOMParser()
  const reps: Replacement[] = []
  let hit = 0
  let filled = 0
  for (const r of topLevelRanges(xml, start, end)) {
    const chunk = xml.slice(r.from, r.to)
    if (!isTableChunk(chunk)) continue
    const t = tableOf(parser, docOpen, chunk)
    if (t === null) continue
    const target = findTarget(t.tbl, opts.label)
    if (target === null) continue
    hit++
    if (norm(cellText(target)) !== '' || hasVisual(target)) continue
    writeCell(t.doc, target, opts.value)
    filled++
    reps.push({ from: r.from, to: r.to, xml: serializeTable(t.tbl, docOpen) })
    if (opts.limit !== undefined && opts.limit > 0 && filled >= opts.limit) break
  }
  if (reps.length === 0) return { doc: buf, hit, filled }
  zip.file(DOC, applyReplacements(xml, reps))
  return { doc: zip.generate({ type: 'nodebuffer', compression: 'DEFLATE' }) as Buffer, hit, filled }
}

/** 清空：目标格文本清空（图片、书签、超链接保留） */
export function clearCells(buf: Buffer, opts: { label: string }): { doc: Buffer; hit: number; cleared: number } {
  const { zip, xml } = readDocXml(buf)
  const { docOpen, start, end } = bodyRangeOf(xml)
  const parser = new DOMParser()
  const reps: Replacement[] = []
  let hit = 0
  let cleared = 0
  for (const r of topLevelRanges(xml, start, end)) {
    const chunk = xml.slice(r.from, r.to)
    if (!isTableChunk(chunk)) continue
    const t = tableOf(parser, docOpen, chunk)
    if (t === null) continue
    const target = findTarget(t.tbl, opts.label)
    if (target === null) continue
    hit++
    writeCell(t.doc, target, '')
    cleared++
    reps.push({ from: r.from, to: r.to, xml: serializeTable(t.tbl, docOpen) })
  }
  if (reps.length === 0) return { doc: buf, hit, cleared }
  zip.file(DOC, applyReplacements(xml, reps))
  return { doc: zip.generate({ type: 'nodebuffer', compression: 'DEFLATE' }) as Buffer, hit, cleared }
}

/** 提取：每张表一行，每个标题一列（表内第一处命中；未命中留空） */
export function extractCells(buf: Buffer, opts: { labels: string[] }): { rows: string[][]; tableCount: number } {
  const { xml } = readDocXml(buf)
  const { docOpen, start, end } = bodyRangeOf(xml)
  const parser = new DOMParser()
  const rows: string[][] = []
  let tableCount = 0
  for (const r of topLevelRanges(xml, start, end)) {
    const chunk = xml.slice(r.from, r.to)
    if (!isTableChunk(chunk)) continue
    const t = tableOf(parser, docOpen, chunk)
    if (t === null) continue
    tableCount++
    rows.push(opts.labels.map(label => {
      if (label === '') return ''
      const target = findTarget(t.tbl, label)
      return target === null ? '' : norm(cellText(target))
    }))
  }
  return { rows, tableCount }
}

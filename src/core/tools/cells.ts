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
import { DOMParser } from '@xmldom/xmldom'
import { readDocXml, bodyChunks, isTableChunk, chunkElement, serializeEl, applyReplacements, writeDocXml, type Replacement } from './xmlio.ts'
import { norm, cellText, hasVisual, findTarget, writeCellText } from './celltext.ts'

/** 顶层表格逐块处理（块级 DOM 用完即弃）：fn 返回要原位替换的 XML（null = 这张表不动），t.stop = true 提前结束。
 *  没有任何替换时原样返回入参 buf（其余正文逐字节不变）。 */
function eachTable(
  buf: Buffer,
  fn: (t: { doc: Document; el: Element; from: number; to: number; docOpen: string; stop: boolean }) => string | null
): Buffer {
  const { zip, xml } = readDocXml(buf)
  const { docOpen, ranges } = bodyChunks(xml)
  const parser = new DOMParser()
  const reps: Replacement[] = []
  for (const r of ranges) {
    const chunk = xml.slice(r.from, r.to)
    if (!isTableChunk(chunk)) continue
    const c = chunkElement(parser, docOpen, chunk)
    if (c === null) continue
    const t = { doc: c.doc, el: c.el, from: r.from, to: r.to, docOpen: docOpen, stop: false }
    const out = fn(t)
    if (out !== null) reps.push({ from: r.from, to: r.to, xml: out })
    if (t.stop) break
  }
  return reps.length === 0 ? buf : writeDocXml(zip, applyReplacements(xml, reps))
}

/** 填充：只写空目标格（文本空且无图片）；limit 给出时写满该数量即停 */
export function fillCells(
  buf: Buffer,
  opts: { label: string; value: string; limit?: number }
): { doc: Buffer; hit: number; filled: number } {
  let hit = 0
  let filled = 0
  const doc = eachTable(buf, t => {
    const target = findTarget(t.el, opts.label)
    if (target === null) return null
    hit++
    if (norm(cellText(target)) !== '' || hasVisual(target)) return null
    writeCellText(t.doc, target, opts.value)
    filled++
    t.stop = opts.limit !== undefined && opts.limit > 0 && filled >= opts.limit
    return serializeEl(t.el, t.docOpen)
  })
  return { doc: doc, hit: hit, filled: filled }
}

/** 清空：目标格文本清空（图片、书签、超链接保留） */
export function clearCells(buf: Buffer, opts: { label: string }): { doc: Buffer; hit: number; cleared: number } {
  let hit = 0
  let cleared = 0
  const doc = eachTable(buf, t => {
    const target = findTarget(t.el, opts.label)
    if (target === null) return null
    hit++
    writeCellText(t.doc, target, '')
    cleared++
    return serializeEl(t.el, t.docOpen)
  })
  return { doc: doc, hit: hit, cleared: cleared }
}

/** 提取：每张表一行，每个标题一列（表内第一处命中；未命中留空） */
export function extractCells(buf: Buffer, opts: { labels: string[] }): { rows: string[][]; tableCount: number } {
  const rows: string[][] = []
  let tableCount = 0
  eachTable(buf, t => {
    tableCount++
    rows.push(opts.labels.map(label => {
      if (label === '') return ''
      const target = findTarget(t.el, label)
      return target === null ? '' : norm(cellText(target))
    }))
    return null
  })
  return { rows: rows, tableCount: tableCount }
}

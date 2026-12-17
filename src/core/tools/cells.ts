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

/** 填充：只写空目标格（文本空且无图片）；limit 给出时写满该数量即停 */
export function fillCells(
  buf: Buffer,
  opts: { label: string; value: string; limit?: number }
): { doc: Buffer; hit: number; filled: number } {
  const { zip, xml } = readDocXml(buf)
  const { docOpen, ranges } = bodyChunks(xml)
  const parser = new DOMParser()
  const reps: Replacement[] = []
  let hit = 0
  let filled = 0
  for (const r of ranges) {
    const chunk = xml.slice(r.from, r.to)
    if (!isTableChunk(chunk)) continue
    const c = chunkElement(parser, docOpen, chunk)
    if (c === null) continue
    const target = findTarget(c.el, opts.label)
    if (target === null) continue
    hit++
    if (norm(cellText(target)) !== '' || hasVisual(target)) continue
    writeCellText(c.doc, target, opts.value)
    filled++
    reps.push({ from: r.from, to: r.to, xml: serializeEl(c.el, docOpen) })
    if (opts.limit !== undefined && opts.limit > 0 && filled >= opts.limit) break
  }
  if (reps.length === 0) return { doc: buf, hit, filled }
  return { doc: writeDocXml(zip, applyReplacements(xml, reps)), hit, filled }
}

/** 清空：目标格文本清空（图片、书签、超链接保留） */
export function clearCells(buf: Buffer, opts: { label: string }): { doc: Buffer; hit: number; cleared: number } {
  const { zip, xml } = readDocXml(buf)
  const { docOpen, ranges } = bodyChunks(xml)
  const parser = new DOMParser()
  const reps: Replacement[] = []
  let hit = 0
  let cleared = 0
  for (const r of ranges) {
    const chunk = xml.slice(r.from, r.to)
    if (!isTableChunk(chunk)) continue
    const c = chunkElement(parser, docOpen, chunk)
    if (c === null) continue
    const target = findTarget(c.el, opts.label)
    if (target === null) continue
    hit++
    writeCellText(c.doc, target, '')
    cleared++
    reps.push({ from: r.from, to: r.to, xml: serializeEl(c.el, docOpen) })
  }
  if (reps.length === 0) return { doc: buf, hit, cleared }
  return { doc: writeDocXml(zip, applyReplacements(xml, reps)), hit, cleared }
}

/** 提取：每张表一行，每个标题一列（表内第一处命中；未命中留空） */
export function extractCells(buf: Buffer, opts: { labels: string[] }): { rows: string[][]; tableCount: number } {
  const { xml } = readDocXml(buf)
  const { docOpen, ranges } = bodyChunks(xml)
  const parser = new DOMParser()
  const rows: string[][] = []
  let tableCount = 0
  for (const r of ranges) {
    const chunk = xml.slice(r.from, r.to)
    if (!isTableChunk(chunk)) continue
    const c = chunkElement(parser, docOpen, chunk)
    if (c === null) continue
    tableCount++
    rows.push(opts.labels.map(label => {
      if (label === '') return ''
      const target = findTarget(c.el, label)
      return target === null ? '' : norm(cellText(target))
    }))
  }
  return { rows, tableCount }
}

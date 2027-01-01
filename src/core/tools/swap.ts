/**
 * 小工具集合（15-小工具集合 第四节）：原地换表。
 *
 * 目标模板整篇渲染一次 → 取出其中全部用例表 → 按序原位替换源文档命中的用例表。
 * 源文档其余正文（封面、标题与章节号、概述、用例清单表、需求追踪表、审查单、图片、页眉页脚）
 * **逐字节不变**——替换按顶层元素偏移进行，不整篇序列化。
 *
 * 两条拍板（2026-12-16）：
 * - 记录表的「执行状态」保持模板写死的「已执行」，不做任何处理；
 * - 记录→说明 时追踪关系解析不出章节号（`chapter === ''`）→ 整格保留源文档原文，不按模板三段填。
 *
 * 性能（2026-12-17）：xmldom 解析渲染产物是整条链路最慢的一段（600 例约 2.6 秒）。
 * 现在：判定先只看表头几行（标签行通常就在表头），命中即认、没命中再整表兜底；
 * 不需要写单元格的表**直接用原文**（只剥书签 / w14 段落标识 / 补源文档缺的命名空间声明），
 * 只有记录→说明 的追踪兜底那几张表才整表 DOM 化。
 */
import { DOMParser } from '@xmldom/xmldom'
import { W, tagEnd, topLevelRanges } from '../parse/docx.ts'
import { parseCaseRecordTable } from '../parse/record.ts'
import { readDocXml, bodyChunks, isTableChunk, chunkElement, serializeEl, applyReplacements, writeDocXml, type Replacement } from './xmlio.ts'
import { findTarget, writeCellText } from './celltext.ts'
import type { DocScan } from './doc2doc.ts'

export interface SwapResult {
  doc: Buffer
  /** 实际替换的用例表数 */
  swapped: number
}

/** 表头判定行数：标签行（测试用例名称 + 标识）通常在第一行，留几行余量 */
const HEAD_ROWS = 3

/** 新表里的书签 id 可能与源文档已有书签冲突，整表剥离（表内书签对目录无意义） */
function stripBookmarks(el: Element): void {
  for (const name of ['bookmarkStart', 'bookmarkEnd']) {
    const nodes = Array.from(el.getElementsByTagNameNS(W, name)) as Element[]
    for (const n of nodes) n.parentNode?.removeChild(n)
  }
}

/** 取表的前 k 个直接子行，拼成一个只含表头的最小表（判定用，省掉整表解析） */
function headTableXml(chunk: string, k: number): string | null {
  const openEnd = tagEnd(chunk, 0) + 1   // tagEnd 返回 '>' 的下标
  const closeStart = chunk.lastIndexOf('</w:tbl>')
  if (openEnd <= 0 || closeStart <= openEnd) return null
  const rows: string[] = []
  for (const r of topLevelRanges(chunk, openEnd, closeStart)) {
    const piece = chunk.slice(r.from, r.to)
    if (!piece.startsWith('<w:tr')) continue
    rows.push(piece)
    if (rows.length >= k) break
  }
  if (rows.length === 0) return null
  return '<w:tbl>' + rows.join('') + '</w:tbl>'
}

/**
 * 这张渲染表是不是用例表（与 parseCaseRecordTable 的命中规则等价）：
 * 表头命中即认——命中规则只看「某一行同时有『测试用例名称』和『标识』标签格且名称值非空」，
 * 这一行在表头里也在整表里，所以表头命中 ⟹ 整表命中，不会误判；表头没命中再整表兜底。
 */
function isCaseTableChunk(parser: DOMParser, docOpen: string, chunk: string): boolean {
  const head = headTableXml(chunk, HEAD_ROWS)
  if (head !== null) {
    const c = chunkElement(parser, docOpen, head)
    if (c !== null && parseCaseRecordTable(c.el) !== null) return true
  }
  const full = chunkElement(parser, docOpen, chunk)
  return full !== null && parseCaseRecordTable(full.el) !== null
}

/** 原文直出前的清理：剥书签、剥 w14 段落标识、剥与源根重复的 xmlns、补源根缺的 xmlns */
function prepareRawTable(chunk: string, renderedOpen: string, srcOpen: string): string {
  let out = chunk
    .replace(/<w:bookmarkStart\b[^>]*\/>/g, '')
    .replace(/<w:bookmarkEnd\b[^>]*\/>/g, '')
    .replace(/<w:bookmarkStart\b[^>]*>[\s\S]*?<\/w:bookmarkStart>/g, '')
    .replace(/<w:bookmarkEnd\b[^>]*>[\s\S]*?<\/w:bookmarkEnd>/g, '')
    .replace(/ w14:(?:paraId|textId)="[^"]*"/g, '')

  const srcDeclared = new Set<string>()
  for (const m of srcOpen.matchAll(/\sxmlns:([A-Za-z0-9]+)="[^"]*"/g)) srcDeclared.add(m[1])

  // 表根上与源文档根重复的声明剥掉（与旧序列化口径一致，避免冗余）
  const openEnd = tagEnd(out, 0) + 1
  if (openEnd > 0) {
    const head = out.slice(0, openEnd)
    const cleaned = head.replace(/\s+xmlns:([A-Za-z0-9]+)="[^"]*"/g, (whole, prefix: string) => (srcDeclared.has(prefix) ? '' : whole))
    out = cleaned + out.slice(openEnd)
  }

  // 表里用到、源文档根没声明的前缀：从渲染产物根取 URI 补到表根上，否则换进去就是坏 XML
  const used = new Set<string>()
  for (const m of out.matchAll(/<\/?([A-Za-z0-9]+):/g)) used.add(m[1])
  for (const m of out.matchAll(/\s([A-Za-z0-9]+):[A-Za-z0-9]+="/g)) used.add(m[1])
  used.delete('xml')
  used.delete('xmlns')
  const missing = [...used].filter(p => !srcDeclared.has(p))
  if (missing.length === 0) return out
  const uriOf = new Map<string, string>()
  for (const m of renderedOpen.matchAll(/\sxmlns:([A-Za-z0-9]+)="([^"]*)"/g)) uriOf.set(m[1], m[2])
  const add = missing.filter(p => uriOf.has(p)).map(p => ` xmlns:${p}="${uriOf.get(p)}"`).join('')
  if (add === '') return out
  const end = tagEnd(out, 0) + 1
  if (end <= 0) return out
  return out.slice(0, end - 1) + add + out.slice(end - 1)
}

/**
 * 把渲染产物里的用例表按序换进源文档。
 * 渲染表数与源文档命中表数不一致时**直接抛错**——宁可明确失败，不可错位替换（06 哲学）。
 */
function* swapStages(
  srcBuf: Buffer,
  scan: DocScan,
  renderedBuf: Buffer,
  mode: 'spec2rec' | 'rec2spec'
): Generator<string, SwapResult> {
  yield '正在读取源文档…'
  const src = readDocXml(srcBuf)
  const srcChunks = bodyChunks(src.xml)
  yield '正在读取渲染产物…'
  const rendered = readDocXml(renderedBuf)
  const renderedChunks = bodyChunks(rendered.xml)
  const parser = new DOMParser()

  const tables: string[] = []
  for (const r of renderedChunks.ranges) {
    const chunk = rendered.xml.slice(r.from, r.to)
    if (!isTableChunk(chunk)) continue
    if (!isCaseTableChunk(parser, renderedChunks.docOpen, chunk)) continue
    tables.push(chunk)
    if (tables.length % 500 === 0) yield '正在读取渲染产物…'
  }

  if (tables.length !== scan.ranges.length) {
    throw new Error(
      '内部错误：渲染出的用例表数量（' + tables.length + '）与源文档命中的用例表数量（' +
      scan.ranges.length + '）不一致，已中止以免错位替换'
    )
  }

  yield '正在逐表替换…'
  const reps: Replacement[] = []
  for (let i = 0; i < tables.length; i++) {
    if (i > 0 && i % 500 === 0) yield '正在逐表替换…'
    const srcCase = scan.cases[i]
    let xml = ''
    if (mode === 'rec2spec' && srcCase.chapter === '') {
      // 解析不出「测试需求分析：章节号 项名」→ 整格保留源原文（用户拍板 B）：这张表要写格，走 DOM
      const c = chunkElement(parser, renderedChunks.docOpen, tables[i])
      if (c !== null) {
        const cell = findTarget(c.el, '追踪关系')
        if (cell !== null) writeCellText(c.doc, cell, srcCase.trace)
        stripBookmarks(c.el)
        xml = serializeEl(c.el, srcChunks.docOpen)
      }
    }
    if (xml === '') xml = prepareRawTable(tables[i], renderedChunks.docOpen, srcChunks.docOpen)
    reps.push({ from: scan.ranges[i].from, to: scan.ranges[i].to, xml: xml })
  }

  yield '正在写回并打包…'
  return { doc: writeDocXml(src.zip, applyReplacements(src.xml, reps)), swapped: reps.length }
}

export function swapCaseTables(srcBuf: Buffer, scan: DocScan, renderedBuf: Buffer, mode: 'spec2rec' | 'rec2spec'): SwapResult {
  const it = swapStages(srcBuf, scan, renderedBuf, mode)
  for (;;) {
    const r = it.next()
    if (r.done) return r.value
  }
}

/** 分阶段版：每个子步骤之前 await between（服务端据此让出事件循环、查取消、换阶段文字）；产物与同步版逐字节相同 */
export async function swapCaseTablesStaged(
  srcBuf: Buffer,
  scan: DocScan,
  renderedBuf: Buffer,
  mode: 'spec2rec' | 'rec2spec',
  between: (text: string) => Promise<void>
): Promise<SwapResult> {
  const it = swapStages(srcBuf, scan, renderedBuf, mode)
  for (;;) {
    const r = it.next()
    if (r.done) return r.value
    await between(r.value)
  }
}

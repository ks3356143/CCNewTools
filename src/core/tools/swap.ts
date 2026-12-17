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
 */
import { DOMParser } from '@xmldom/xmldom'
import { W } from '../parse/docx.ts'
import { parseCaseRecordTable } from '../parse/record.ts'
import { readDocXml, bodyChunks, isTableChunk, chunkElement, serializeEl, applyReplacements, writeDocXml, type Replacement } from './xmlio.ts'
import { findTarget, writeCellText } from './celltext.ts'
import type { DocScan } from './doc2doc.ts'

export interface SwapResult {
  doc: Buffer
  /** 实际替换的用例表数 */
  swapped: number
}

/** 新表里的书签 id 可能与源文档已有书签冲突，整表剥离（表内书签对目录无意义） */
function stripBookmarks(el: Element): void {
  for (const name of ['bookmarkStart', 'bookmarkEnd']) {
    const nodes = Array.from(el.getElementsByTagNameNS(W, name)) as Element[]
    for (const n of nodes) n.parentNode?.removeChild(n)
  }
}

/**
 * 把渲染产物里的用例表按序换进源文档。
 * 渲染表数与源文档命中表数不一致时**直接抛错**——宁可明确失败，不可错位替换（06 哲学）。
 */
export function swapCaseTables(
  srcBuf: Buffer,
  scan: DocScan,
  renderedBuf: Buffer,
  mode: 'spec2rec' | 'rec2spec'
): SwapResult {
  const src = readDocXml(srcBuf)
  const srcChunks = bodyChunks(src.xml)
  const rendered = readDocXml(renderedBuf)
  const renderedChunks = bodyChunks(rendered.xml)
  const parser = new DOMParser()

  // 逐块 DOM 化（用完即弃）：整份解析在千级用例下反而更慢，且内存峰值高
  const tables: Array<{ doc: Document; el: Element }> = []
  for (const r of renderedChunks.ranges) {
    const chunk = rendered.xml.slice(r.from, r.to)
    if (!isTableChunk(chunk)) continue
    const c = chunkElement(parser, renderedChunks.docOpen, chunk)
    if (c === null) continue
    if (parseCaseRecordTable(c.el) === null) continue
    tables.push(c)
  }

  if (tables.length !== scan.ranges.length) {
    throw new Error(
      '内部错误：渲染出的用例表数量（' + tables.length + '）与源文档命中的用例表数量（' +
      scan.ranges.length + '）不一致，已中止以免错位替换'
    )
  }

  const reps: Replacement[] = []
  for (let i = 0; i < tables.length; i++) {
    const t = tables[i]
    const srcCase = scan.cases[i]
    if (mode === 'rec2spec' && srcCase.chapter === '') {
      // 解析不出「测试需求分析：章节号 项名」→ 整格保留源原文（用户拍板 B）
      const cell = findTarget(t.el, '追踪关系')
      if (cell !== null) writeCellText(t.doc, cell, srcCase.trace)
    }
    stripBookmarks(t.el)
    // 用源文档根的声明集剥冗余 xmlns：源文档没声明的前缀留在表根上，插入后自洽
    reps.push({ from: scan.ranges[i].from, to: scan.ranges[i].to, xml: serializeEl(t.el, srcChunks.docOpen) })
  }

  return { doc: writeDocXml(src.zip, applyReplacements(src.xml, reps)), swapped: reps.length }
}

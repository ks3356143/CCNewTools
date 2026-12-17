/**
 * 小工具集合：单元格文本归一、定位与写入（cells.ts 与 swap.ts 共用）。
 *
 * 纪律（2026-12-16 边角验证）：不误删内容——目标格里的图片 / 嵌入对象 / 书签 / 超链接一律保留；
 * 标题与格文本都先剥零宽字符再比对。
 */
import { W, children, textOf, firstDeep, INVISIBLE_RE } from '../parse/docx.ts'
import { XML_NS } from './xmlio.ts'

/** 归一：剥零宽字符 + 去首尾空白（Word/WPS 粘贴常残留零宽，标题匹配前一律剥离） */
export function norm(s: string): string {
  return s.replace(INVISIBLE_RE, '').trim()
}

/** 格文本：段落间补换行 */
export function cellText(tc: Element): string {
  const paras = children(tc, W, 'p')
  if (paras.length === 0) return textOf(tc)
  return paras.map(p => textOf(p)).join('\n')
}

/** 含图片 / 嵌入对象（视觉内容，文本为空也不等于空格） */
export function hasVisual(el: Element): boolean {
  return el.getElementsByTagNameNS(W, 'drawing').length > 0 ||
    el.getElementsByTagNameNS(W, 'pict').length > 0 ||
    el.getElementsByTagNameNS(W, 'object').length > 0
}

/** 标签格右侧第一个非同名格；本行没有可用目标格时继续看下一行 */
export function findTarget(tbl: Element, label: string): Element | null {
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
export function stripTextRuns(root: Element): void {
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
export function writeCellText(doc: Document, tc: Element, value: string): void {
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

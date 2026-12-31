/**
 * 工具四报告产物渲染后处理：
 * 表38（需求符合性情况对照表）值格里渲染器按 \n 生成的 <w:br/> 软换行
 * → 拆成真正的多个 <w:p>（与工具三第五轮用户拍板「换行用真回车」同规则）。
 */
import { bodyElements, textOf, W } from '../parse/docx.ts'
import { rewriteDocXml, splitBrParagraph } from '../regress/post.ts'

/** 表38 表头连排文字（去空白比对，避免空白差异漏识别） */
const TBL_HEAD = '序号功能性能指标来源功能性能指标测评结果及符合情况'

export function reportPost(buf: Buffer): Buffer {
  return rewriteDocXml(buf, office => {
    const doc = office.doc
    if (doc === null) return false
    let touched = false
    for (const el of bodyElements(office)) {
      if (el.localName !== 'tbl') continue
      if (!textOf(el).replace(/\s+/g, '').startsWith(TBL_HEAD)) continue
      for (const p of Array.from(el.getElementsByTagNameNS(W, 'p')) as Element[]) {
        if (p.getElementsByTagNameNS(W, 'br').length === 0) continue
        splitBrParagraph(doc, p, false)
        touched = true
      }
    }
    return touched
  })
}

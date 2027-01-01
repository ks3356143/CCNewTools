/**
 * 小工具集合底层：docx 的 zip / document.xml 读写与「按顶层元素原位替换」。
 *
 * 两条纪律（15-小工具集合）：
 * ① 只动命中的片段，其余正文逐字节不变（按偏移替换，不整篇序列化）；
 * ② 逐块 DOM 化、用完即弃——250MB 记录整篇 DOM 实测爆内存。
 */
import PizZip from 'pizzip'
import { DOMParser, XMLSerializer } from '@xmldom/xmldom'
import { bodyRangeOf, topLevelRanges } from '../parse/docx.ts'

/** xmldom 序列化器收自家 Node 类型，与全局 Document 类型不一致——边界就地取参数类型 */
type XmlDomNode = Parameters<XMLSerializer['serializeToString']>[0]

const DOC_PART = 'word/document.xml'
export const XML_NS = 'http://www.w3.org/XML/1998/namespace'

/** 入口格式校验（沿用 readDocx 的友好文案；不整篇解包，250MB 记录也只读文件头） */
function assertDocx(buf: Buffer): void {
  if (buf.length === 0) throw new Error('文件为空，请确认选择的是要处理的 Word 文档')
  const m = [buf[0], buf[1], buf[2], buf[3]]
  if (m[0] === 0xd0 && m[1] === 0xcf && m[2] === 0x11 && m[3] === 0xe0) {
    throw new Error('这是旧版 .doc 格式（或已加密的文档），请用 Word 另存为 .docx 后再导入')
  }
  if (!(m[0] === 0x50 && m[1] === 0x4b)) {
    throw new Error('不是有效的 .docx 文件（缺少 zip 文件头）')
  }
}

/** 读 zip 与 document.xml 原文（不 DOM 化） */
export function readDocXml(buf: Buffer): { zip: PizZip; xml: string } {
  assertDocx(buf)
  let zip: PizZip
  try {
    zip = new PizZip(buf)
  } catch {
    throw new Error('文件损坏或不是有效的 Word 文档（zip 解析失败）')
  }
  if (zip.files['EncryptionInfo'] || zip.files['EncryptedPackage']) {
    throw new Error('文档已加密，请解密后重新另存为 .docx 再导入')
  }
  const file = zip.file(DOC_PART)
  if (file === null) throw new Error('文件损坏：缺少 word/document.xml，请确认是 Word 文档')
  return { zip: zip, xml: file.asText() }
}

/** 取某个 part 的 DOM（styles/numbering 这类小部件；缺失返回 null） */
export function partDoc(zip: PizZip, name: string): Document | null {
  const f = zip.file(name)
  if (f === null) return null
  try {
    const d = new DOMParser().parseFromString(f.asText(), 'application/xml') as unknown as Document
    return d.documentElement ? d : null
  } catch {
    return null
  }
}

/** 顶层元素区间（body 内容） */
export function bodyChunks(xml: string): { docOpen: string; ranges: Array<{ from: number; to: number }> } {
  const { docOpen, start, end } = bodyRangeOf(xml)
  return { docOpen: docOpen, ranges: [...topLevelRanges(xml, start, end)] }
}

/** 该片段是不是顶层表格（<w:tbl> / <w:tbl ...>） */
export function isTableChunk(chunk: string): boolean {
  if (!chunk.startsWith('<w:tbl')) return false
  const c = chunk[6]
  return c === '>' || c === ' ' || c === '/'
}

/** 单块 DOM 化（复用根开标签的 xmlns 声明，与整份解析一致）；返回该块的根元素 */
export function chunkElement(parser: DOMParser, docOpen: string, chunk: string): { doc: Document; el: Element } | null {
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
    if (n.nodeType === 1) return { doc: d, el: n as Element }
  }
  return null
}

/** 序列化单个元素（剥自带声明、重复的 paraId/textId、文档根已声明的冗余 xmlns） */
export function serializeEl(el: Element, docOpen: string): string {
  let out = new XMLSerializer().serializeToString(el as unknown as XmlDomNode)
  out = out.replace(/^\s*<\?xml[^>]*\?>\s*/, '')
  // 克隆段落会带上重复的 paraId/textId，整块剥掉由 Word 重新分配
  out = out.replace(/ w14:(?:paraId|textId)="[^"]*"/g, '')
  const declared = new Set<string>()
  for (const m of docOpen.matchAll(/\sxmlns:([A-Za-z0-9]+)="[^"]*"/g)) declared.add(m[1])
  const tagName = el.tagName
  const head = new RegExp('^<' + tagName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b[^>]*>')
  out = out.replace(head, tag =>
    tag.replace(/\s+xmlns:([A-Za-z0-9]+)="[^"]*"/g, (whole, prefix: string) => (declared.has(prefix) ? '' : whole)))
  return out
}

export interface Replacement { from: number; to: number; xml: string }

/** 按偏移替换（区间互不重叠）：单趟拼接，避免「每替换一次就整篇切片」的 O(n·m) 复制 */
export function applyReplacements(xml: string, reps: Replacement[]): string {
  if (reps.length === 0) return xml
  const sorted = [...reps].sort((a, b) => a.from - b.from)
  const parts: string[] = []
  let pos = 0
  for (const r of sorted) {
    parts.push(xml.slice(pos, r.from), r.xml)
    pos = r.to
  }
  parts.push(xml.slice(pos))
  return parts.join('')
}

/** 替换 zip 里的一个 part，保留原条目的修改时间（不传 date 时 PizZip 取当前时间，同一份输入隔一个 2 秒边界再处理一次字节就不同） */
export function putPart(zip: PizZip, name: string, data: string): void {
  const old = zip.file(name)
  zip.file(name, data, old !== null ? { date: old.date } : {})
}

/** 把改好的 document.xml 写回 zip 并打包 */
export function writeDocXml(zip: PizZip, xml: string): Buffer {
  putPart(zip, DOC_PART, xml)
  return zip.generate({ type: 'nodebuffer', compression: 'DEFLATE' }) as Buffer
}

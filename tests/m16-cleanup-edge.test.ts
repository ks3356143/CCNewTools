import { describe, test, expect, beforeAll } from 'bun:test'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { zipSync, strToU8 } from 'fflate'
import PizZip from 'pizzip'
import { cleanupDocx, type CleanupOptions } from '../src/core/tools/cleanup.ts'

/** M16 外发清理的异常与边角：漏处理、误删内容、幂等、结构合法 */

beforeAll(() => {
  process.env.CC_DATA_DIR = mkdtempSync(join(tmpdir(), 'cc-m16-'))
})

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'

/* ---------------- 夹具：任意部件 ---------------- */

const CT_MAP: Record<string, string> = {
  'word/document.xml': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml',
  'word/comments.xml': 'application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml',
  'word/settings.xml': 'application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml',
  'word/footnotes.xml': 'application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml',
  'word/endnotes.xml': 'application/vnd.openxmlformats-officedocument.wordprocessingml.endnotes+xml',
  'docProps/core.xml': 'application/vnd.openxmlformats-package.core-properties+xml',
  'docProps/app.xml': 'application/vnd.openxmlformats-officedocument.extended-properties+xml'
}

const REL_MAP: Record<string, string> = {
  'word/comments.xml': 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments',
  'word/settings.xml': 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings',
  'word/footnotes.xml': 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/footnotes',
  'word/endnotes.xml': 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/endnotes'
}

function contentTypeOf(name: string): string {
  if (CT_MAP[name] !== undefined) return CT_MAP[name]
  if (name.startsWith('word/header')) return 'application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml'
  if (name.startsWith('word/footer')) return 'application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml'
  return ''
}

function relTypeOf(name: string): string {
  if (REL_MAP[name] !== undefined) return REL_MAP[name]
  if (name.startsWith('word/header')) return 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/header'
  if (name.startsWith('word/footer')) return 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer'
  return ''
}

/** parts 里给正文以外的部件内容；正文默认一段普通段落 */
function buildDoc(parts: Record<string, string>): Buffer {
  const all: Record<string, string> = {
    'word/document.xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="${W}"><w:body>${parts['word/document.xml'] ?? '<w:p><w:r><w:t>正文</w:t></w:r></w:p>'}</w:body></w:document>`,
    ...parts
  }
  delete all['word/document.xml']
  all['word/document.xml'] = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="${W}"><w:body>${parts['word/document.xml'] ?? '<w:p><w:r><w:t>正文</w:t></w:r></w:p>'}</w:body></w:document>`

  const overrides: string[] = []
  const docRels: string[] = []
  const pkgRels: string[] = [
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>'
  ]
  let rid = 1
  for (const name of Object.keys(all)) {
    const ct = contentTypeOf(name)
    if (ct !== '') overrides.push(`<Override PartName="/${name}" ContentType="${ct}"/>`)
    const rel = relTypeOf(name)
    if (rel !== '') docRels.push(`<Relationship Id="rIdX${rid++}" Type="${rel}" Target="${name.replace('word/', '')}"/>`)
    if (name === 'docProps/core.xml') pkgRels.push('<Relationship Id="rIdP1" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>')
    if (name === 'docProps/app.xml') pkgRels.push('<Relationship Id="rIdP2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>')
  }

  const files: Record<string, Uint8Array> = {
    '[Content_Types].xml': strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
${overrides.join('\n')}
</Types>`),
    '_rels/.rels': strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
${pkgRels.join('\n')}
</Relationships>`),
    'word/_rels/document.xml.rels': strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
${docRels.join('\n')}
</Relationships>`)
  }
  for (const [name, content] of Object.entries(all)) files[name] = strToU8(content)
  return zipSync(files) as Buffer
}

function part(buf: Buffer, name: string): string | null {
  const f = new PizZip(buf).file(name)
  return f === null ? null : f.asText()
}

const REV: CleanupOptions = { acceptRevisions: true, clearComments: false, clearProps: false }
const CMT: CleanupOptions = { acceptRevisions: false, clearComments: true, clearProps: false }

/* ---------------- 漏处理：页眉页脚脚注尾注 ---------------- */

describe('页眉/页脚/脚注/尾注里的修订与批注', () => {
  const header = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:hdr xmlns:w="${W}"><w:p><w:ins w:id="1"><w:r><w:t>页眉插入</w:t></w:r></w:ins><w:del w:id="2"><w:r><w:delText>页眉删除</w:delText></w:r></w:del></w:p></w:hdr>`
  const footer = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:ftr xmlns:w="${W}"><w:p><w:del w:id="3"><w:r><w:delText>页脚删除</w:delText></w:r></w:del></w:p></w:ftr>`
  const footnotes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:footnotes xmlns:w="${W}"><w:footnote w:id="1"><w:p><w:ins w:id="4"><w:r><w:t>脚注插入</w:t></w:r></w:ins></w:p></w:footnote></w:footnotes>`

  test('页眉/页脚/脚注里的修订一并接受', () => {
    const r = cleanupDocx(buildDoc({ 'word/header1.xml': header, 'word/footer1.xml': footer, 'word/footnotes.xml': footnotes }), REV)
    const h = part(r.doc, 'word/header1.xml')!
    const f = part(r.doc, 'word/footer1.xml')!
    const n = part(r.doc, 'word/footnotes.xml')!
    expect(h).toContain('页眉插入')
    expect(h).not.toContain('页眉删除')
    expect(h).not.toContain('<w:del')
    expect(f).not.toContain('页脚删除')
    expect(n).toContain('脚注插入')
    expect(n).not.toContain('<w:ins')
    expect(r.stats.revisions).toBe(4)
  })

  test('页眉里的批注锚点也要清（否则批注部件已删、锚点悬空）', () => {
    const hdr = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:hdr xmlns:w="${W}"><w:p><w:commentRangeStart w:id="0"/><w:r><w:t>页眉被批注</w:t></w:r><w:commentRangeEnd w:id="0"/><w:r><w:commentReference w:id="0"/></w:r></w:p></w:hdr>`
    const comments = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:comments xmlns:w="${W}"><w:comment w:id="0"><w:p><w:r><w:t>批注</w:t></w:r></w:p></w:comment></w:comments>`
    const r = cleanupDocx(buildDoc({ 'word/header1.xml': hdr, 'word/comments.xml': comments }), CMT)
    const h = part(r.doc, 'word/header1.xml')!
    expect(h).toContain('页眉被批注')
    expect(h).not.toContain('commentReference')
    expect(part(r.doc, 'word/comments.xml')).toBeNull()
    expect(r.stats.comments).toBe(1)
  })
})

/* ---------------- 嵌套修订 ---------------- */

describe('嵌套修订', () => {
  test('插入里套删除 → 内层删除内容也要丢', () => {
    const body = '<w:p><w:ins w:id="1"><w:r><w:t>插入保留</w:t></w:r><w:del w:id="2"><w:r><w:delText>内层删除</w:delText></w:r></w:del></w:ins></w:p>'
    const r = cleanupDocx(buildDoc({ 'word/document.xml': body }), REV)
    const xml = part(r.doc, 'word/document.xml')!
    expect(xml).toContain('插入保留')
    expect(xml).not.toContain('内层删除')
    expect(xml).not.toContain('<w:del')
  })

  test('删除里套插入 → 整块丢弃，不留内层插入', () => {
    const body = '<w:p><w:del w:id="1"><w:r><w:delText>外层删除</w:delText></w:r><w:ins w:id="2"><w:r><w:t>内层插入</w:t></w:r></w:ins></w:del></w:p>'
    const r = cleanupDocx(buildDoc({ 'word/document.xml': body }), REV)
    const xml = part(r.doc, 'word/document.xml')!
    expect(xml).not.toContain('外层删除')
    expect(xml).not.toContain('内层插入')
  })

  test('保留内容里的图片与书签不丢', () => {
    const body =
      '<w:p><w:ins w:id="1"><w:r><w:drawing><wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><wp:extent cx="100" cy="100"/></wp:inline></w:drawing></w:r>' +
      '<w:bookmarkStart w:id="1" w:name="bm1"/><w:r><w:t>带图</w:t></w:r><w:bookmarkEnd w:id="1"/></w:ins></w:p>'
    const r = cleanupDocx(buildDoc({ 'word/document.xml': body }), REV)
    const xml = part(r.doc, 'word/document.xml')!
    expect(xml).toContain('<w:drawing>')
    expect(xml).toContain('bookmarkStart')
    expect(xml).toContain('带图')
  })
})

/* ---------------- 幂等与重复处理 ---------------- */

describe('幂等', () => {
  test('连跑两次：第二次 0 处、产物与第一次一致', () => {
    const body =
      '<w:p><w:ins w:id="1"><w:r><w:t>插入</w:t></w:r></w:ins><w:del w:id="2"><w:r><w:delText>删除</w:delText></w:r></w:del></w:p>' +
      '<w:p><w:commentRangeStart w:id="0"/><w:r><w:t>被批注</w:t></w:r><w:commentRangeEnd w:id="0"/><w:r><w:commentReference w:id="0"/></w:r></w:p>'
    const comments = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:comments xmlns:w="${W}"><w:comment w:id="0"><w:p><w:r><w:t>批注</w:t></w:r></w:p></w:comment></w:comments>`
    const src = buildDoc({ 'word/document.xml': body, 'word/comments.xml': comments })
    const first = cleanupDocx(src, { acceptRevisions: true, clearComments: true, clearProps: false })
    const second = cleanupDocx(first.doc, { acceptRevisions: true, clearComments: true, clearProps: false })
    expect(second.stats.revisions).toBe(0)
    expect(second.stats.comments).toBe(0)
    expect(part(second.doc, 'word/document.xml')).toBe(part(first.doc, 'word/document.xml'))
  })
})

/* ---------------- 修订记录开关 ---------------- */

describe('接受修订后关闭修订记录', () => {
  test('settings.xml 里的 w:trackChanges 移除', () => {
    const settings = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:settings xmlns:w="${W}"><w:trackChanges/><w:zoom w:percent="100"/></w:settings>`
    const r = cleanupDocx(buildDoc({ 'word/settings.xml': settings }), REV)
    const s = part(r.doc, 'word/settings.xml')!
    expect(s).not.toContain('trackChanges')
    expect(s).toContain('w:zoom')
  })

  test('没开接受修订 → 不动 trackChanges', () => {
    const settings = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:settings xmlns:w="${W}"><w:trackChanges/></w:settings>`
    const r = cleanupDocx(buildDoc({ 'word/settings.xml': settings }), { acceptRevisions: false, clearComments: false, clearProps: false })
    expect(part(r.doc, 'word/settings.xml')!).toContain('trackChanges')
  })
})

/* ---------------- 残缺与异常输入 ---------------- */

describe('残缺标记与异常输入', () => {
  test('批注锚点不成对（只有 RangeStart）→ 也清掉', () => {
    const body = '<w:p><w:commentRangeStart w:id="0"/><w:r><w:t>残缺锚点</w:t></w:r></w:p>'
    const r = cleanupDocx(buildDoc({ 'word/document.xml': body }), CMT)
    const xml = part(r.doc, 'word/document.xml')!
    expect(xml).not.toContain('commentRangeStart')
    expect(xml).toContain('残缺锚点')
  })

  test('删除内容里带批注锚点 → 批注部件照样清掉，不留悬空', () => {
    const body = '<w:p><w:del w:id="1"><w:r><w:delText>删除</w:delText></w:r><w:commentReference w:id="0"/></w:del></w:p>'
    const comments = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:comments xmlns:w="${W}"><w:comment w:id="0"><w:p><w:r><w:t>批注</w:t></w:r></w:p></w:comment></w:comments>`
    const r = cleanupDocx(buildDoc({ 'word/document.xml': body, 'word/comments.xml': comments }), { acceptRevisions: true, clearComments: true, clearProps: false })
    expect(part(r.doc, 'word/comments.xml')).toBeNull()
    expect(part(r.doc, 'word/document.xml')!).not.toContain('commentReference')
  })

  test('旧版 .doc / 加密包 / 缺 document.xml → 抛错不产出', () => {
    expect(() => cleanupDocx(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0x00]), REV)).toThrow()
    expect(() => cleanupDocx(Buffer.from('这不是 docx'), REV)).toThrow()
    const noDoc = zipSync({ '[Content_Types].xml': strToU8('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>') }) as Buffer
    expect(() => cleanupDocx(noDoc, REV)).toThrow()
  })

  test('大文档（正文 >20MB）里的修订照常处理', () => {
    const filler = '填'.repeat(25 * 1024 * 1024)
    const body =
      '<w:p><w:ins w:id="1"><w:r><w:t>大文档插入</w:t></w:r></w:ins><w:del w:id="2"><w:r><w:delText>大文档删除</w:delText></w:r></w:del></w:p>' +
      `<w:p><w:r><w:t>${filler}</w:t></w:r></w:p>`
    const r = cleanupDocx(buildDoc({ 'word/document.xml': body }), REV)
    const xml = part(r.doc, 'word/document.xml')!
    expect(xml).toContain('大文档插入')
    expect(xml).not.toContain('大文档删除')
    expect(r.stats.revisions).toBe(2)
  }, 300000)
})

import { describe, test, expect, beforeAll } from 'bun:test'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { zipSync, strToU8 } from 'fflate'
import PizZip from 'pizzip'
import { handle } from '../src/server/app.ts'
import { cleanupDocx, type CleanupOptions } from '../src/core/tools/cleanup.ts'

/** M15 外发清理（15-小工具集合 tab6）：接受修订 / 清批注 / 清文档属性 */

beforeAll(() => {
  process.env.CC_DATA_DIR = mkdtempSync(join(tmpdir(), 'cc-m15-'))
})

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'

/* ---------------- 夹具 ---------------- */

interface DocParts {
  body: string
  comments?: string[]
  core?: string
  app?: string
}

function buildDoc(o: DocParts): Buffer {
  const overrides = [
    '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
  ]
  if (o.comments) overrides.push('<Override PartName="/word/comments.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml"/>')
  if (o.core) overrides.push('<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>')
  if (o.app) overrides.push('<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>')

  const ct = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
${overrides.join('\n')}
</Types>`

  const pkgRels = [
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>'
  ]
  if (o.core) pkgRels.push('<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>')
  if (o.app) pkgRels.push('<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>')
  const rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
${pkgRels.join('\n')}
</Relationships>`

  const docRelsItems = o.comments
    ? '<Relationship Id="rIdC1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="comments.xml"/>'
    : ''
  const docRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${docRelsItems}</Relationships>`

  const files: Record<string, Uint8Array> = {
    '[Content_Types].xml': strToU8(ct),
    '_rels/.rels': strToU8(rels),
    'word/_rels/document.xml.rels': strToU8(docRels),
    'word/document.xml': strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="${W}"><w:body>${o.body}</w:body></w:document>`)
  }
  if (o.comments) {
    const items = o.comments.map((t, i) => `<w:comment w:id="${i}" w:author="张三"><w:p><w:r><w:t>${t}</w:t></w:r></w:p></w:comment>`).join('')
    files['word/comments.xml'] = strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:comments xmlns:w="${W}">${items}</w:comments>`)
  }
  if (o.core) files['docProps/core.xml'] = strToU8(o.core)
  if (o.app) files['docProps/app.xml'] = strToU8(o.app)
  return zipSync(files) as Buffer
}

function part(buf: Buffer, name: string): string | null {
  const f = new PizZip(buf).file(name)
  return f === null ? null : f.asText()
}

function has(buf: Buffer, name: string): boolean {
  return new PizZip(buf).file(name) !== null
}

const ALL: CleanupOptions = { acceptRevisions: true, clearComments: true, clearProps: true }

/** 一段带插入/删除/属性变更/行删除/单元格删除修订的正文 */
const REV_BODY =
  '<w:p><w:r><w:t>原文段落</w:t></w:r></w:p>' +
  '<w:p><w:ins w:id="1" w:author="张三"><w:r><w:t>插入内容</w:t></w:r></w:ins>' +
  '<w:del w:id="2" w:author="张三"><w:r><w:delText>删除内容</w:delText></w:r></w:del></w:p>' +
  '<w:p><w:pPr><w:pPrChange w:id="3" w:author="张三"><w:pPr/></w:pPrChange></w:pPr><w:r><w:t>格式变更段落</w:t></w:r></w:p>' +
  '<w:tbl><w:tr><w:trPr><w:del w:id="4" w:author="张三"/></w:trPr><w:tc><w:p><w:r><w:t>被删的行</w:t></w:r></w:p></w:tc></w:tr>' +
  '<w:tr><w:tc><w:tcPr><w:cellDel w:id="5" w:author="张三"/></w:tcPr><w:p><w:r><w:t>单元格删除标记</w:t></w:r></w:p></w:tc></w:tr></w:tbl>'

/* ---------------- 接受修订 ---------------- */

describe('接受全部修订', () => {
  test('插入保留、删除丢弃、属性变更剥除', () => {
    const r = cleanupDocx(buildDoc({ body: REV_BODY }), { acceptRevisions: true, clearComments: false, clearProps: false })
    const xml = part(r.doc, 'word/document.xml')!
    expect(xml).toContain('插入内容')
    expect(xml).not.toContain('删除内容')
    expect(xml).not.toContain('<w:ins')
    expect(xml).not.toContain('<w:del')
    expect(xml).not.toContain('pPrChange')
    expect(r.stats.revisions).toBeGreaterThan(0)
  })

  test('行删除标记 → 整行移除', () => {
    const r = cleanupDocx(buildDoc({ body: REV_BODY }), { acceptRevisions: true, clearComments: false, clearProps: false })
    const xml = part(r.doc, 'word/document.xml')!
    expect(xml).not.toContain('被删的行')
  })

  test('单元格删除标记 → 只剥标记、不删单元格，并点名计数', () => {
    const r = cleanupDocx(buildDoc({ body: REV_BODY }), { acceptRevisions: true, clearComments: false, clearProps: false })
    const xml = part(r.doc, 'word/document.xml')!
    expect(xml).toContain('单元格删除标记')
    expect(xml).not.toContain('cellDel')
    expect(r.stats.cellMarks).toBe(1)
  })

  test('移动修订：moveTo 保留、moveFrom 丢弃、范围标记剥除', () => {
    const body =
      '<w:p><w:moveFromRangeStart w:id="1" w:name="m1"/><w:moveFrom w:id="2"><w:r><w:t>移走内容</w:t></w:r></w:moveFrom>' +
      '<w:moveFromRangeEnd w:id="1"/><w:moveTo w:id="3"><w:r><w:t>移入内容</w:t></w:r></w:moveTo></w:p>'
    const r = cleanupDocx(buildDoc({ body }), { acceptRevisions: true, clearComments: false, clearProps: false })
    const xml = part(r.doc, 'word/document.xml')!
    expect(xml).toContain('移入内容')
    expect(xml).not.toContain('移走内容')
    expect(xml).not.toContain('moveFrom')
    expect(xml).not.toContain('moveToRangeStart')
  })

  test('没有修订的段落逐字节不变', () => {
    const r = cleanupDocx(buildDoc({ body: REV_BODY }), { acceptRevisions: true, clearComments: false, clearProps: false })
    const xml = part(r.doc, 'word/document.xml')!
    expect(xml).toContain('<w:p><w:r><w:t>原文段落</w:t></w:r></w:p>')
  })

  test('没开接受修订 → 修订原样保留', () => {
    const r = cleanupDocx(buildDoc({ body: REV_BODY }), { acceptRevisions: false, clearComments: false, clearProps: false })
    const xml = part(r.doc, 'word/document.xml')!
    expect(xml).toContain('<w:ins')
    expect(xml).toContain('删除内容')
    expect(r.stats.revisions).toBe(0)
  })
})

/* ---------------- 清批注 ---------------- */

describe('清空批注', () => {
  const body =
    '<w:p><w:commentRangeStart w:id="0"/><w:r><w:t>被批注的文字</w:t></w:r>' +
    '<w:commentRangeEnd w:id="0"/><w:r><w:commentReference w:id="0"/></w:r></w:p>'

  test('批注部件、关系与正文锚点一并清掉，正文文字保留', () => {
    const r = cleanupDocx(buildDoc({ body, comments: ['第一条批注'] }), { acceptRevisions: false, clearComments: true, clearProps: false })
    expect(has(r.doc, 'word/comments.xml')).toBe(false)
    expect(part(r.doc, 'word/_rels/document.xml.rels')!).not.toContain('comments.xml')
    expect(part(r.doc, '[Content_Types].xml')!).not.toContain('comments.xml')
    const xml = part(r.doc, 'word/document.xml')!
    expect(xml).toContain('被批注的文字')
    expect(xml).not.toContain('commentRangeStart')
    expect(xml).not.toContain('commentReference')
    expect(r.stats.comments).toBe(1)
  })

  test('没开清批注 → 批注原样保留', () => {
    const r = cleanupDocx(buildDoc({ body, comments: ['第一条批注'] }), { acceptRevisions: false, clearComments: false, clearProps: false })
    expect(has(r.doc, 'word/comments.xml')).toBe(true)
    expect(part(r.doc, 'word/document.xml')!).toContain('commentReference')
    expect(r.stats.comments).toBe(0)
  })

  test('没有批注的文档 → 计数 0，不报错', () => {
    const r = cleanupDocx(buildDoc({ body: '<w:p><w:r><w:t>无批注</w:t></w:r></w:p>' }), { acceptRevisions: false, clearComments: true, clearProps: false })
    expect(r.stats.comments).toBe(0)
    expect(part(r.doc, 'word/document.xml')!).toContain('无批注')
  })
})

/* ---------------- 清文档属性 ---------------- */

describe('清文档属性', () => {
  const core = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/">
<dc:title>保留标题</dc:title>
<dc:creator>张三</dc:creator>
<cp:lastModifiedBy>李四</cp:lastModifiedBy>
<cp:revision>12</cp:revision>
</cp:coreProperties>`
  const app = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties">
<Company>某某单位</Company>
<Manager>王五</Manager>
<Application>Microsoft Office Word</Application>
</Properties>`
  const body = '<w:p><w:r><w:t>正文</w:t></w:r></w:p>'

  test('作者/最后修改者/修订次数/公司/管理者清掉，标题与应用名保留', () => {
    const r = cleanupDocx(buildDoc({ body, core, app }), { acceptRevisions: false, clearComments: false, clearProps: true })
    const c = part(r.doc, 'docProps/core.xml')!
    const a = part(r.doc, 'docProps/app.xml')!
    expect(c).not.toContain('张三')
    expect(c).not.toContain('李四')
    expect(c).not.toContain('<cp:revision>12</cp:revision>')
    expect(c).toContain('保留标题')
    expect(a).not.toContain('某某单位')
    expect(a).not.toContain('王五')
    expect(a).toContain('Microsoft Office Word')
    expect(r.stats.props).toBe(5)
  })

  test('没开清属性 → 属性原样保留', () => {
    const r = cleanupDocx(buildDoc({ body, core, app }), { acceptRevisions: false, clearComments: false, clearProps: false })
    expect(part(r.doc, 'docProps/core.xml')!).toContain('张三')
    expect(r.stats.props).toBe(0)
  })

  test('没有 docProps 的文档 → 计数 0，不报错', () => {
    const r = cleanupDocx(buildDoc({ body }), { acceptRevisions: false, clearComments: false, clearProps: true })
    expect(r.stats.props).toBe(0)
  })
})

/* ---------------- 接口 ---------------- */

describe('/api/tools/cleanup', () => {
  const server = Bun.serve({ port: 0, fetch: handle })
  const base = server.url.toString().replace(/\/$/, '')

  function fd(buf: Buffer | null, opts?: Partial<CleanupOptions>): FormData {
    const form = new FormData()
    if (buf !== null) form.append('file', new File([new Uint8Array(buf)], '文档.docx'))
    if (opts !== undefined) form.append('options', JSON.stringify({ acceptRevisions: false, clearComments: false, clearProps: false, ...opts }))
    return form
  }

  test('三项全开 → 返回改好的文档与统计', async () => {
    const r = await (await fetch(base + '/api/tools/cleanup', {
      method: 'POST',
      body: fd(buildDoc({ body: REV_BODY, comments: ['批注'] }), ALL)
    })).json() as { ok: boolean; doc?: string; stats?: { revisions: number; comments: number; props: number } }
    expect(r.ok).toBe(true)
    expect(typeof r.doc).toBe('string')
    expect(r.stats!.revisions).toBeGreaterThan(0)
    expect(r.stats!.comments).toBe(1)
  })

  test('一项都没勾 → 400', async () => {
    const res = await fetch(base + '/api/tools/cleanup', { method: 'POST', body: fd(buildDoc({ body: '<w:p/>' }), {}) })
    expect(res.status).toBe(400)
    const j = await res.json() as { error: string }
    expect(j.error).toContain('勾选')
  })

  test('缺 file 字段 → 400', async () => {
    const res = await fetch(base + '/api/tools/cleanup', { method: 'POST', body: fd(null, ALL) })
    expect(res.status).toBe(400)
  })

  test('非 docx → 400 且文案点名 docx', async () => {
    const res = await fetch(base + '/api/tools/cleanup', { method: 'POST', body: fd(Buffer.from('这不是 docx'), ALL) })
    expect(res.status).toBe(400)
    const j = await res.json() as { error: string }
    expect(j.error).toContain('docx')
  })

  test('options JSON 非法 → 400', async () => {
    const form = new FormData()
    form.append('file', new File([new Uint8Array(buildDoc({ body: '<w:p/>' }))], '文档.docx'))
    form.append('options', '{不是 JSON')
    const res = await fetch(base + '/api/tools/cleanup', { method: 'POST', body: form })
    expect(res.status).toBe(400)
  })
})

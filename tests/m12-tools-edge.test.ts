import { describe, test, expect, beforeAll } from 'bun:test'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { zipSync, strToU8 } from 'fflate'
import PizZip from 'pizzip'
import { buildDocxBuffer, type Cell, type DocSpec } from './helpers/ooxml.ts'
import { handle } from '../src/server/app.ts'
import { DEFAULT_PARAMS, IssueCollector, type GlobalParams } from '../src/core/domain.ts'
import { extractDocCases, detectDocKind } from '../src/core/tools/doc2doc.ts'
import { fillCells, clearCells, extractCells } from '../src/core/tools/cells.ts'
import { readDocx, bodyElements, localName, textOf, W, children } from '../src/core/parse/docx.ts'

/** M12 小工具异常与边角（15-小工具集合）：静默丢数据 / 误删内容 / 边界输入 */

beforeAll(() => {
  process.env.CC_DATA_DIR = mkdtempSync(join(tmpdir(), 'cc-m12-'))
})

const PARAMS: GlobalParams = { ...DEFAULT_PARAMS, configName: '某软件配置项', tester: '张三', monitor: '李四', testTime: '2026-09-30' }

/* ---------------- 夹具 ---------------- */

function caseRows(o: {
  name?: string
  id?: string
  idLabel?: boolean
  trace?: string
  headOp?: string
  steps?: Array<{ no: string; op: string; expect: string }>
  extra?: Cell[][]
}): Cell[][] {
  const head: Cell[] = [{ text: '测试用例名称' }, { text: o.name ?? '用例甲' }]
  if (o.idLabel !== false) head.push({ text: '标识' }, { text: o.id ?? 'YL_A_001' })
  return [
    head,
    [{ text: '追踪关系' }, { text: o.trace ?? '软件测试依据：软件测评大纲\n测试需求分析：6.2.1.1 项甲\n测试需求标识：XQ_A_001' }],
    [{ text: '测试用例综述' }, { text: '综述。' }],
    [{ text: '序号' }, { text: o.headOp ?? '输入及操作' }, { text: '期望结果与评估标准' }],
    ...(o.steps ?? [{ no: '1', op: '执行操作', expect: '结果正确' }]).map(s => [{ text: s.no }, { text: s.op }, { text: s.expect }]),
    ...(o.extra ?? [])
  ]
}

function docWith(rows: Cell[][], heads: Array<{ text: string; level: number }> = []): Buffer {
  const content: DocSpec['content'] = []
  for (const h of heads) content.push({ kind: 'p', para: { text: h.text, heading: h.level } })
  content.push({ kind: 'tbl', rows })
  return buildDocxBuffer({ content })
}

const CONTENT_TYPES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`

const RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function tc(text: string): string {
  return '<w:tc><w:p><w:r><w:t xml:space="preserve">' + esc(text) + '</w:t></w:r></w:p></w:tc>'
}

function tcWithDrawing(text: string): string {
  return '<w:tc><w:p><w:r><w:t xml:space="preserve">' + esc(text) + '</w:t></w:r>' +
    '<w:r><w:drawing><wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><wp:extent cx="100" cy="100"/></wp:inline></w:drawing></w:r></w:p></w:tc>'
}

function tcWithBookmark(text: string): string {
  return '<w:tc><w:p><w:bookmarkStart w:id="1" w:name="bm1"/><w:r><w:t xml:space="preserve">' + esc(text) +
    '</w:t></w:r><w:bookmarkEnd w:id="1"/></w:p></w:tc>'
}

function rawDocx(bodyXml: string): Buffer {
  const document = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:document xmlns:w="' + W + '"><w:body>' + bodyXml + '</w:body></w:document>'
  return zipSync({
    '[Content_Types].xml': strToU8(CONTENT_TYPES),
    '_rels/.rels': strToU8(RELS),
    'word/document.xml': strToU8(document)
  }) as Buffer
}

function docXml(buf: Buffer): string {
  return new PizZip(buf).file('word/document.xml')!.asText()
}

function tables(buf: Buffer): string[][][] {
  const office = readDocx(new Uint8Array(buf))
  const out: string[][][] = []
  for (const node of bodyElements(office)) {
    if (localName(node) !== 'tbl') continue
    out.push(children(node, W, 'tr').map(tr => children(tr, W, 'tc').map(c => textOf(c))))
  }
  return out
}

/** 去掉全部顶层表格后的正文（用于断言"其余内容不变"） */
function nonTableXml(xml: string): string {
  return xml.replace(/<w:tbl>[\s\S]*?<\/w:tbl>/g, '')
}

/* ---------------- 转换：静默丢数据 ---------------- */

describe('转换异常：步骤与字段不能静默丢', () => {
  test('步骤序号是全角数字 → 仍要解析出步骤', () => {
    const buf = docWith(caseRows({ steps: [{ no: '１', op: '执行操作', expect: '结果正确' }] }))
    const issues = new IssueCollector()
    const cases = extractDocCases(readDocx(new Uint8Array(buf)), PARAMS, issues)
    expect(cases.length).toBe(1)
    expect(cases[0].steps.length).toBe(1)
    expect(cases[0].steps[0].action).toBe('执行操作')
  })

  test('步骤序号带标点（1、）→ 仍要解析出步骤', () => {
    const buf = docWith(caseRows({ steps: [{ no: '1、', op: '执行操作', expect: '结果正确' }] }))
    const cases = extractDocCases(readDocx(new Uint8Array(buf)), PARAMS, new IssueCollector())
    expect(cases[0].steps.length).toBe(1)
  })

  test('表头不叫「输入及操作」（写成「操作步骤」）→ 步骤不能静默丢', () => {
    const buf = docWith(caseRows({ headOp: '操作步骤' }))
    const cases = extractDocCases(readDocx(new Uint8Array(buf)), PARAMS, new IssueCollector())
    expect(cases.length).toBe(1)
    expect(cases[0].steps.length).toBe(1)
    expect(cases[0].steps[0].action).toBe('执行操作')
    expect(cases[0].steps[0].expect).toBe('结果正确')
  })

  test('用例表没有步骤行 → 点名告警而不是静默出空步骤', () => {
    const buf = docWith(caseRows({ steps: [] }))
    const issues = new IssueCollector()
    const cases = extractDocCases(readDocx(new Uint8Array(buf)), PARAMS, issues)
    expect(cases.length).toBe(1)
    expect(cases[0].steps.length).toBe(0)
    expect(issues.issues.some(i => i.code === 'TOOLS_NO_STEPS')).toBe(true)
  })

  test('追踪关系缺章节号 → 点名告警（说明模板追踪格会填不出）', () => {
    const buf = docWith(caseRows({ trace: '软件测试依据：软件测评大纲\n测试需求标识：XQ_A_001' }))
    const issues = new IssueCollector()
    const cases = extractDocCases(readDocx(new Uint8Array(buf)), PARAMS, issues)
    expect(cases[0].chapter).toBe('')
    expect(issues.issues.some(i => i.code === 'TOOLS_TRACE_UNPARSED')).toBe(true)
  })

  test('用例表缺「标识」标签 → 跳过但点名，不能笼统报"未识别到用例表"', () => {
    const buf = docWith(caseRows({ idLabel: false }))
    const issues = new IssueCollector()
    const cases = extractDocCases(readDocx(new Uint8Array(buf)), PARAMS, issues)
    expect(cases.length).toBe(0)
    expect(issues.issues.some(i => i.code === 'TOOLS_SKIPPED_TABLE')).toBe(true)
    expect(issues.issues.some(i => i.code === 'NO_DOC_CASES')).toBe(true)
  })

  test('用例表名称为空 → 跳过但点名', () => {
    const buf = docWith(caseRows({ name: '' }))
    const issues = new IssueCollector()
    extractDocCases(readDocx(new Uint8Array(buf)), PARAMS, issues)
    expect(issues.issues.some(i => i.code === 'TOOLS_SKIPPED_TABLE')).toBe(true)
  })

  test('文档形态识别：带执行状态/通过与否的是记录，带终止条件/设计人员的是说明', () => {
    const rec = docWith(caseRows({ extra: [[{ text: '执行状态' }, { text: '已执行' }, { text: '测试时间' }, { text: '2026-01-01' }]] }))
    const spec = docWith(caseRows({ extra: [[{ text: '终止条件' }, { text: '全部步骤执行' }], [{ text: '设计人员' }, { text: '张三' }]] }))
    expect(detectDocKind(readDocx(new Uint8Array(rec)))).toBe('record')
    expect(detectDocKind(readDocx(new Uint8Array(spec)))).toBe('spec')
  })
})

/* ---------------- 单元格：误删内容与匹配口径 ---------------- */

describe('单元格异常：不能误删内容', () => {
  test('标题格文本含零宽字符 → 仍要命中', () => {
    const buf = rawDocx('<w:tbl><w:tr>' + tc('设计人员') + tc('') + '</w:tr></w:tbl>')
    const r = fillCells(buf, { label: '设计人员', value: '王五' })
    expect(r.hit).toBe(1)
    expect(r.filled).toBe(1)
    expect(tables(r.doc)[0][0][1]).toBe('王五')
  })

  test('标签格在行末（右侧无格）→ 不崩，继续看下一行', () => {
    const buf = rawDocx('<w:tbl>' +
      '<w:tr>' + tc('设计人员') + '</w:tr>' +
      '<w:tr>' + tc('设计人员') + tc('') + '</w:tr>' +
      '</w:tbl>')
    const r = fillCells(buf, { label: '设计人员', value: '王五' })
    expect(r.hit).toBe(1)
    expect(r.filled).toBe(1)
  })

  test('标签格右侧连续同名格 → 取第一个非同名格', () => {
    const buf = rawDocx('<w:tbl><w:tr>' + tc('设计人员') + tc('设计人员') + tc('') + '</w:tr></w:tbl>')
    const r = fillCells(buf, { label: '设计人员', value: '王五' })
    expect(r.filled).toBe(1)
    expect(tables(r.doc)[0][0][2]).toBe('王五')
  })

  test('目标格文本为空但含图片 → 视为非空，不写入也不删图', () => {
    const buf = rawDocx('<w:tbl><w:tr>' + tc('设计人员') + tcWithDrawing('') + '</w:tr></w:tbl>')
    const r = fillCells(buf, { label: '设计人员', value: '王五' })
    expect(r.hit).toBe(1)
    expect(r.filled).toBe(0)
    expect(docXml(r.doc)).toContain('<w:drawing>')
  })

  test('清空目标格 → 文本清空但图片与书签保留', () => {
    const buf = rawDocx('<w:tbl><w:tr>' + tc('设计人员') + tcWithDrawing('张三') + '</w:tr>' +
      '<w:tr>' + tc('备注') + tcWithBookmark('甲') + '</w:tr></w:tbl>')
    const r = clearCells(buf, { label: '设计人员' })
    expect(r.cleared).toBe(1)
    expect(tables(r.doc)[0][0][1]).toBe('')
    expect(docXml(r.doc)).toContain('<w:drawing>')
    const r2 = clearCells(buf, { label: '备注' })
    expect(tables(r2.doc)[0][1][1]).toBe('')
    expect(docXml(r2.doc)).toContain('bookmarkStart')
  })

  test('嵌套表里的标签不参与（只扫顶层表）', () => {
    const inner = '<w:tbl><w:tr>' + tc('设计人员') + tc('') + '</w:tr></w:tbl>'
    const buf = rawDocx('<w:tbl><w:tr>' + tc('外层') + '<w:tc><w:p><w:r><w:t></w:t></w:r></w:p>' + inner + '</w:tc>' + '</w:tr></w:tbl>')
    const r = fillCells(buf, { label: '设计人员', value: '王五' })
    expect(r.hit).toBe(0)
    expect(r.filled).toBe(0)
  })

  test('除被改的表格外，其余正文逐字节不变', () => {
    const body = '<w:p><w:r><w:t xml:space="preserve">第一章 概述</w:t></w:r></w:p>' +
      '<w:tbl><w:tr>' + tc('设计人员') + tc('') + '</w:tr></w:tbl>' +
      '<w:p><w:r><w:t xml:space="preserve">附录 A</w:t></w:r></w:p>'
    const buf = rawDocx(body)
    const r = fillCells(buf, { label: '设计人员', value: '王五' })
    expect(nonTableXml(docXml(r.doc))).toBe(nonTableXml(docXml(buf)))
  })

  test('提取：标签在行末无右侧格 → 该列留空', () => {
    const buf = rawDocx('<w:tbl><w:tr>' + tc('设计人员') + '</w:tr></w:tbl>')
    const r = extractCells(buf, { labels: ['设计人员'] })
    expect(r.rows[0]).toEqual([''])
  })

  test('填充数量为 0 或非数字 → 视为全部表', () => {
    const buf = rawDocx('<w:tbl><w:tr>' + tc('设计人员') + tc('') + '</w:tr></w:tbl>' +
      '<w:tbl><w:tr>' + tc('设计人员') + tc('') + '</w:tr></w:tbl>')
    expect(fillCells(buf, { label: '设计人员', value: '王五', limit: 0 }).filled).toBe(2)
  })
})

/* ---------------- 接口边界 ---------------- */

describe('/api/tools 边界输入', () => {
  const server = Bun.serve({ port: 0, fetch: handle })
  const base = server.url.toString().replace(/\/$/, '')

  function fd(buf: Buffer | null, name: string, extra: Record<string, string> = {}): FormData {
    const form = new FormData()
    if (buf !== null) form.append('file', new File([new Uint8Array(buf)], name))
    for (const [k, v] of Object.entries(extra)) form.append(k, v)
    return form
  }

  test('缺 file 字段 → 400', async () => {
    const r = await fetch(base + '/api/tools/cells/clear', { method: 'POST', body: fd(null, '', { label: '设计人员' }) })
    expect(r.status).toBe(400)
  })

  test('非 docx / 空文件 / 旧 doc → 400 且文案不误导', async () => {
    const notZip = await fetch(base + '/api/tools/cells/clear', { method: 'POST', body: fd(Buffer.from('这不是 docx'), 'x.docx', { label: '甲' }) })
    expect(notZip.status).toBe(400)
    const empty = await fetch(base + '/api/tools/cells/clear', { method: 'POST', body: fd(Buffer.alloc(0), 'x.docx', { label: '甲' }) })
    expect(empty.status).toBe(400)
    const oldDoc = await fetch(base + '/api/tools/cells/clear', { method: 'POST', body: fd(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0x00]), 'x.doc', { label: '甲' }) })
    expect(oldDoc.status).toBe(400)
    const j = await (await fetch(base + '/api/tools/cells/clear', { method: 'POST', body: fd(Buffer.from('这不是 docx'), 'x.docx', { label: '甲' }) })).json() as { error: string }
    expect(j.error).toContain('docx')
  })

  test('params / labels JSON 非法 → 400', async () => {
    const buf = docWith(caseRows({}))
    const p = await fetch(base + '/api/tools/rec2spec', { method: 'POST', body: fd(buf, 'x.docx', { params: '{不是 JSON' }) })
    expect(p.status).toBe(400)
    const l = await fetch(base + '/api/tools/cells/extract', { method: 'POST', body: fd(rawDocx('<w:tbl><w:tr>' + tc('甲') + tc('乙') + '</w:tr></w:tbl>'), 'x.docx', { labels: '不是数组' }) })
    expect(l.status).toBe(400)
  })

  test('人员含首尾空格 → 去空白后生效', async () => {
    const buf = docWith(caseRows({}))
    const r = await (await fetch(base + '/api/tools/spec2rec', {
      method: 'POST',
      body: fd(buf, 'x.docx', { params: JSON.stringify({ ...PARAMS, tester: '  张三  ', monitor: ' 李四 ' }) })
    })).json() as { ok: boolean; doc: string }
    expect(r.ok).toBe(true)
    const xml = docXml(Buffer.from(r.doc, 'base64'))
    expect(xml).toContain('张三')
    expect(xml).not.toContain('  张三  ')
  })

  test('把记录当说明转 → 成功但点名告警（文档形态不符）', async () => {
    const rec = docWith(caseRows({ extra: [[{ text: '执行状态' }, { text: '已执行' }, { text: '测试时间' }, { text: '2026-01-01' }]] }))
    const r = await (await fetch(base + '/api/tools/spec2rec', {
      method: 'POST',
      body: fd(rec, '记录.docx', { params: JSON.stringify(PARAMS) })
    })).json() as { ok: boolean; issues: Array<{ code: string }> }
    expect(r.ok).toBe(true)
    expect(r.issues.some(i => i.code === 'TOOLS_WRONG_DOC')).toBe(true)
  })
})

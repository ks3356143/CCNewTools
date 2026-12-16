import { describe, test, expect, beforeAll } from 'bun:test'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { zipSync, strToU8 } from 'fflate'
import PizZip from 'pizzip'
import { buildDocxBuffer, type Cell, type DocSpec } from './helpers/ooxml.ts'
import { handle } from '../src/server/app.ts'
import { renderTemplate, stripAnchorMarks } from '../src/core/render/docx.ts'
import { convertToTemplateData } from '../src/core/convert/index.ts'
import { DEFAULT_PARAMS, IssueCollector, type GlobalParams, type ParsedOutline, type TestItem, type RawCase } from '../src/core/domain.ts'
import { extractDocCases } from '../src/core/tools/doc2doc.ts'
import { fillCells, clearCells, extractCells } from '../src/core/tools/cells.ts'
import { readDocx, bodyElements, localName, textOf, W, children } from '../src/core/parse/docx.ts'

/** M11 小工具集合（15 号设计）：说明↔记录转换 + 单元格填充/清空/提取 */

beforeAll(() => {
  process.env.CC_DATA_DIR = mkdtempSync(join(tmpdir(), 'cc-m11-'))
})

const TPL_DIR = join(import.meta.dir, '../模板')
const SPEC = readFileSync(join(TPL_DIR, '测试说明模板.docx'))
const REC = readFileSync(join(TPL_DIR, '测试记录模板.docx'))
const PARAMS: GlobalParams = {
  ...DEFAULT_PARAMS,
  configName: '某软件配置项',
  tester: '张三',
  monitor: '李四',
  testTime: '2026-09-30'
}

function makeOutline(): ParsedOutline {
  const c1: RawCase = {
    itemId: 'XQ_SU_ZLPA_SU01', name: '参数查询正常功能', summary: '查询综述。',
    steps: [
      { no: 1, text: '启动软件，进入参数管理界面。' },
      { no: 2, text: '输入参数标识，点击查询按钮，查看查询结果是否正确显示；' }
    ]
  }
  const c2: RawCase = {
    itemId: 'XQ_SU_ZLPA_SU02', name: '参数新增正常功能', summary: '新增综述。',
    steps: [{ no: 1, text: '点击新增按钮，查看新增参数是否显示；' }]
  }
  const base = {
    description: { shared: null, entries: [] }, criteriaCases: [],
    traceRaw: '', priority: '', reqDesc: '', descRaw: '', methodRaw: '', sufficientRaw: '', criteriaRaw: ''
  }
  const item1: TestItem = {
    ...base,
    name: 'A星指令参数管理', itemId: 'XQ_SU_ZLPA', chapter: '6.2.1.4.1.1',
    path: [
      { level: 4, text: '功能测试' },
      { level: 5, text: 'A星模板功能测试' },
      { level: 6, text: 'A星指令参数管理' }
    ],
    typeName: '功能测试', groupName: 'A星模板功能测试', itemName: 'A星指令参数管理',
    cases: [c1, c2], traceSrs: { chapter: '4.3.1.2', desc: 'A星指令参数管理' }
  }
  const item2: TestItem = {
    ...base,
    name: '文档审查', itemId: 'XQ_DC', chapter: '6.2.1.1',
    path: [{ level: 4, text: '文档审查' }],
    typeName: '文档审查', groupName: null, itemName: '文档审查',
    description: { shared: '文档审查综述。', entries: [] },
    cases: [{ itemId: 'XQ_DC_DC001', name: '软件文档审查', summary: '文档审查综述。', steps: [{ no: 1, text: '审查内容是否完整；' }] }],
    traceSrs: { chapter: '/', desc: '/' }
  }
  const item3: TestItem = {
    ...base,
    name: '指令边界测试', itemId: 'XQ_BJ_ZL', chapter: '6.2.1.7.1.1',
    path: [
      { level: 4, text: '边界测试' },
      { level: 5, text: '指令边界测试' }
    ],
    typeName: '边界测试', groupName: null, itemName: '指令边界测试',
    cases: [{ itemId: 'XQ_BJ_ZL001', name: '指令边界测试用例', summary: '边界综述。', steps: [{ no: 1, text: '输入超长指令，查看是否正确拦截；' }] }],
    traceSrs: { chapter: '4.3.2', desc: '指令边界测试' }
  }
  return { items: [item1, item2, item3], issues: [], stats: { items: 3, cases: 4, steps: 5 } }
}

/** 用真实模板渲染出一份说明产物与一份记录产物（小工具的输入夹具） */
function products(): { spec: Buffer; rec: Buffer } {
  const data = convertToTemplateData(makeOutline(), PARAMS)
  const caselist = data.cases.map((c, i) => ({ no: i + 1, mingcheng: c.mingcheng, caseId: c.caseId, summary: c.summary }))
  const traceRows = data.cases.map((c, i) => ({
    no: i + 1, srsChapter: c.srsChapter, srsDesc: c.srsDesc, outlineChapter: c.chapter,
    itemName: c.itemName, itemItemId: c.itemItemId, caseName: c.mingcheng, caseId: c.caseId
  }))
  const spec = stripAnchorMarks(renderTemplate(SPEC, { cases: data.cases, caselist, traceRows, configName: PARAMS.configName }))
  const rec = stripAnchorMarks(renderTemplate(REC, { cases: data.cases, configName: PARAMS.configName }))
  return { spec, rec }
}

function docXml(buf: Buffer): string {
  return new PizZip(buf).file('word/document.xml')!.asText()
}

function plainText(buf: Buffer): string {
  return docXml(buf).replace(/<[^>]+>/g, '')
}

/** 表格 → 行 → 格文本 */
function tables(buf: Buffer): string[][][] {
  const office = readDocx(new Uint8Array(buf))
  const out: string[][][] = []
  for (const node of bodyElements(office)) {
    if (localName(node) !== 'tbl') continue
    out.push(children(node, W, 'tr').map(tr => children(tr, W, 'tc').map(tc => textOf(tc))))
  }
  return out
}

/** 合成用例表（parseCaseRecordTable 可识别的最小形态） */
function caseTableRows(name: string, id: string, trace: string): Cell[][] {
  return [
    [{ text: '测试用例名称' }, { text: name }, { text: '标识' }, { text: id }],
    [{ text: '追踪关系' }, { text: trace }],
    [{ text: '测试用例综述' }, { text: '综述。' }],
    [{ text: '序号' }, { text: '输入及操作' }, { text: '期望结果与评估标准' }],
    [{ text: '1' }, { text: '执行操作' }, { text: '结果正确' }]
  ]
}

/** 不含用例表的文档（400 边界夹具） */
function buildEmptyDocx(): Buffer {
  return buildDocxBuffer({
    content: [
      { kind: 'p', para: { text: '随便一份文档' } },
      { kind: 'tbl', rows: [[{ text: '甲' }, { text: '乙' }]] }
    ]
  })
}

/* ---------------- 说明 ↔ 记录 转换 ---------------- */

describe('doc2doc：说明/记录文档 → 模板数据行', () => {
  test('说明产物：字段保真 + 章节槽位', () => {
    const { spec } = products()
    const issues = new IssueCollector()
    const cases = extractDocCases(readDocx(new Uint8Array(spec)), PARAMS, issues)
    expect(cases.length).toBe(4)

    expect(cases[0].mingcheng).toBe('参数查询正常功能')
    expect(cases[0].caseId).toBe('YL_SU_ZLPA_001')
    expect(cases[0].summary).toBe('查询综述。')
    expect(cases[0].init).toBe('外接设备或软件运行正常')
    expect(cases[0].constraint).toBe('软件正常工作，环境连接正常')
    expect(cases[0].chapter).toBe('6.2.1.4.1.1')
    expect(cases[0].itemName).toBe('A星指令参数管理')
    expect(cases[0].itemId).toBe('XQ_SU_ZLPA_SU01')
    expect(cases[0].path.map(p => p.text)).toEqual(['功能测试', 'A星模板功能测试', 'A星指令参数管理'])
    expect(cases[0].typeName).toBe('功能测试')
    expect(cases[0].head2).toBe('功能测试')
    expect(cases[0].head3).toBe('A星模板功能测试')
    expect(cases[0].head4).toBe('A星指令参数管理')
    expect(cases[0].head5).toBeNull()

    // 同测试项第二个用例：路径前缀相同，不再重复出标题
    expect(cases[1].head2).toBeNull()
    expect(cases[1].head3).toBeNull()
    expect(cases[1].head4).toBeNull()
    // 换测试项：只出新的层
    expect(cases[2].head2).toBe('文档审查')
    expect(cases[2].head3).toBeNull()
    expect(cases[3].head2).toBe('边界测试')
    expect(cases[3].head3).toBe('指令边界测试')

    // 步骤：操作/期望取自对应列，执行列留空
    expect(cases[0].steps.length).toBe(1)
    expect(cases[0].steps[0].no).toBe(1)
    expect(cases[0].steps[0].action).toContain('输入参数标识')
    expect(cases[0].steps[0].expect).toBe('查询结果正确显示')
    expect(cases[0].steps[0].actual).toBe('')
    expect(cases[0].steps[0].result).toBe('')
    expect(cases[2].steps.length).toBe(2)

    // 追踪关系原文保留三行
    expect(cases[0].trace.split('\n').length).toBe(3)
    expect(cases[0].trace).toContain('软件测试依据：软件测评大纲')
    // 说明/记录用例表里没有的字段
    expect(cases[0].srsChapter).toBe('/')
    expect(cases[0].itemItemId).toBe('')
    expect(issues.issues.filter(i => i.level === 'error').length).toBe(0)
  })

  test('记录产物：追踪原文带换行、路径同样还原', () => {
    const { rec } = products()
    const cases = extractDocCases(readDocx(new Uint8Array(rec)), PARAMS, new IssueCollector())
    expect(cases.length).toBe(4)
    expect(cases[0].trace).toContain('\n')
    expect(cases[0].chapter).toBe('6.2.1.4.1.1')
    expect(cases[0].path.map(p => p.text)).toEqual(['功能测试', 'A星模板功能测试', 'A星指令参数管理'])
    expect(cases[0].steps[0].expect).toBe('查询结果正确显示')
  })

  test('说明 → 记录：产物可渲染、执行列留空、无残留占位符', () => {
    const { spec } = products()
    const cases = extractDocCases(readDocx(new Uint8Array(spec)), PARAMS, new IssueCollector())
    const out = stripAnchorMarks(renderTemplate(REC, { cases, configName: PARAMS.configName }))
    const text = plainText(out)
    expect(/\{[#/a-zA-Z]/.test(text)).toBe(false)
    expect(text).toContain('参数查询正常功能')
    expect(text).toContain('YL_SU_ZLPA_001')
    expect(text).toContain('张三')
    const rows = tables(out)
    const caseTbl = rows.find(r => r.some(cells => cells.includes('测试用例名称')))!
    const head = caseTbl.find(cells => cells.some(c => c.replace(/\s+/g, '') === '输入及操作'))!
    const pIdx = head.findIndex(c => c.replace(/\s+/g, '') === '通过与否')
    const stepRow = caseTbl[caseTbl.indexOf(head) + 1]
    expect(stepRow[pIdx]).toBe('')
  })

  test('记录 → 说明：用例清单与追踪表推导、无残留占位符', () => {
    const { rec } = products()
    const cases = extractDocCases(readDocx(new Uint8Array(rec)), PARAMS, new IssueCollector())
    const caselist = cases.map((c, i) => ({ no: i + 1, mingcheng: c.mingcheng, caseId: c.caseId, summary: c.summary }))
    const traceRows = cases.map((c, i) => ({
      no: i + 1, srsChapter: c.srsChapter, srsDesc: c.srsDesc, outlineChapter: c.chapter,
      itemName: c.itemName, itemItemId: c.itemItemId, caseName: c.mingcheng, caseId: c.caseId
    }))
    const out = stripAnchorMarks(renderTemplate(SPEC, { cases, caselist, traceRows, configName: PARAMS.configName }))
    const text = plainText(out)
    expect(/\{[#/a-zA-Z]/.test(text)).toBe(false)
    expect(text).toContain('参数查询正常功能')
    expect(text).toContain('6.2.1.4.1.1')
    expect(text).toContain('A星指令参数管理')
    const rows = tables(out)
    const listTbl = rows.find(r => r.some(cells => cells.some(c => c.replace(/\s+/g, '') === '用例标识')))!
    expect(listTbl.length).toBeGreaterThanOrEqual(4)
  })

  test('未识别到用例表 → error 告警', () => {
    const issues = new IssueCollector()
    const cases = extractDocCases(readDocx(new Uint8Array(buildEmptyDocx())), PARAMS, issues)
    expect(cases.length).toBe(0)
    expect(issues.issues.some(i => i.level === 'error' && i.code === 'NO_DOC_CASES')).toBe(true)
  })

  test('路径超过 8 层 → 截断保留最后 8 层 + PATH_TOO_DEEP 告警', () => {
    const content: DocSpec['content'] = []
    for (let i = 0; i < 9; i++) content.push({ kind: 'p', para: { text: 'L' + (i + 1), heading: i + 2 } })
    content.push({ kind: 'tbl', rows: caseTableRows('深用例', 'YL_X_001', '测试需求分析：1.1 项名\n测试需求标识：XQ_X_001') })
    const issues = new IssueCollector()
    const cases = extractDocCases(readDocx(new Uint8Array(buildDocxBuffer({ content }))), PARAMS, issues)
    expect(cases.length).toBe(1)
    expect(cases[0].path.length).toBe(8)
    expect(cases[0].path[0].text).toBe('L2')
    expect(cases[0].head2).toBe('L2')
    expect(cases[0].head9).toBe('L9')
    expect(issues.issues.some(i => i.code === 'PATH_TOO_DEEP')).toBe(true)
  })
})

/* ---------------- 单元格填充 / 清空 / 提取 ---------------- */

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

function tc(text: string, bold = false): string {
  const rPr = bold ? '<w:rPr><w:b/></w:rPr>' : ''
  return '<w:tc><w:p><w:r>' + rPr + '<w:t xml:space="preserve">' + esc(text) + '</w:t></w:r></w:p></w:tc>'
}

function rawDocx(bodyXml: string): Buffer {
  const document = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:document xmlns:w="' + W + '"><w:body>' + bodyXml + '</w:body></w:document>'
  return zipSync({
    '[Content_Types].xml': strToU8(CONTENT_TYPES),
    '_rels/.rels': strToU8(RELS),
    'word/document.xml': strToU8(document)
  }) as Buffer
}

/** 两张表：表1 首行「设计人员」目标格为空且带加粗样式；次行「测试人员」已有值 */
function cellDocx(): Buffer {
  const t1 = '<w:tbl>' +
    '<w:tr>' + tc('设计人员') + tc('', true) + tc('备注') + tc('甲') + '</w:tr>' +
    '<w:tr>' + tc('测试人员') + tc('张三') + tc('备注') + tc('乙') + '</w:tr>' +
    '</w:tbl>'
  const t2 = '<w:tbl><w:tr>' + tc('设计人员') + tc('李四') + '</w:tr></w:tbl>'
  return rawDocx(t1 + t2)
}

/** 首张表首行「设计人员」右侧目标格的段落数 */
function targetParas(buf: Buffer): number {
  const office = readDocx(new Uint8Array(buf))
  for (const node of bodyElements(office)) {
    if (localName(node) !== 'tbl') continue
    const rows = children(node, W, 'tr')
    const tcs = children(rows[0], W, 'tc')
    if (textOf(tcs[0]).trim() === '设计人员') return children(tcs[1], W, 'p').length
  }
  return 0
}

describe('cells：单元格填充 / 清空 / 提取', () => {
  test('填充：只写空目标格，不覆盖已有内容，保留 run 样式', () => {
    const r = fillCells(cellDocx(), { label: '设计人员', value: '王五' })
    expect(r.hit).toBe(2)
    expect(r.filled).toBe(1)
    const t = tables(r.doc)
    expect(t[0][0][1]).toBe('王五')
    expect(t[1][0][1]).toBe('李四')
    expect(docXml(r.doc)).toContain('<w:b/>')
  })

  test('填充：数量上限', () => {
    const r = fillCells(cellDocx(), { label: '设计人员', value: '王五', limit: 1 })
    expect(r.filled).toBe(1)
    expect(tables(r.doc)[1][0][1]).toBe('李四')
  })

  test('填充：多段内容按换行拆段', () => {
    const r = fillCells(cellDocx(), { label: '设计人员', value: '第一行\n第二行' })
    expect(r.filled).toBe(1)
    expect(targetParas(r.doc)).toBe(2)
  })

  test('清空：目标格文本清空、同行其他格不动', () => {
    const r = clearCells(cellDocx(), { label: '测试人员' })
    expect(r.hit).toBe(1)
    expect(r.cleared).toBe(1)
    const t = tables(r.doc)
    expect(t[0][1][1]).toBe('')
    expect(t[0][1][3]).toBe('乙')
  })

  test('提取：每表一行、未命中留空', () => {
    const r = extractCells(cellDocx(), { labels: ['设计人员', '备注', '不存在的标题'] })
    expect(r.tableCount).toBe(2)
    expect(r.rows.length).toBe(2)
    expect(r.rows[0]).toEqual(['', '甲', ''])
    expect(r.rows[1]).toEqual(['李四', '', ''])
  })
})

/* ---------------- /api/tools 端到端 ---------------- */

describe('/api/tools 端到端', () => {
  const server = Bun.serve({ port: 0, fetch: handle })
  const base = server.url.toString().replace(/\/$/, '')

  function fd(buf: Buffer, name: string, extra: Record<string, string> = {}): FormData {
    const form = new FormData()
    form.append('file', new File([new Uint8Array(buf)], name))
    for (const [k, v] of Object.entries(extra)) form.append(k, v)
    return form
  }

  test('spec2rec：生成记录；人员为空 → 400', async () => {
    const { spec } = products()
    const res = await fetch(base + '/api/tools/spec2rec', {
      method: 'POST',
      body: fd(spec, '说明.docx', { params: JSON.stringify(PARAMS) })
    })
    const data = await res.json() as { ok: boolean; doc: string; stats: { cases: number; steps: number } }
    expect(data.ok).toBe(true)
    expect(data.stats.cases).toBe(4)
    expect(plainText(Buffer.from(data.doc, 'base64'))).toContain('参数查询正常功能')

    const bad = await fetch(base + '/api/tools/spec2rec', {
      method: 'POST',
      body: fd(spec, '说明.docx', { params: JSON.stringify({ ...PARAMS, tester: ' ', monitor: '' }) })
    })
    expect(bad.status).toBe(400)
  })

  test('rec2spec：生成说明', async () => {
    const { rec } = products()
    const res = await fetch(base + '/api/tools/rec2spec', {
      method: 'POST',
      body: fd(rec, '记录.docx', { params: JSON.stringify(PARAMS) })
    })
    const data = await res.json() as { ok: boolean; doc: string; issues: Array<{ code: string }> }
    expect(data.ok).toBe(true)
    const text = plainText(Buffer.from(data.doc, 'base64'))
    expect(text).toContain('参数查询正常功能')
    expect(text).toContain('6.2.1.4.1.1')
    // 追踪表「测试项标识」在记录里无来源 → 留空并点名
    expect(data.issues.some(i => i.code === 'TOOLS_NO_ITEM_ID')).toBe(true)
  })

  test('非用例表文档 → 400', async () => {
    const res = await fetch(base + '/api/tools/rec2spec', {
      method: 'POST',
      body: fd(buildEmptyDocx(), 'x.docx', { params: JSON.stringify(PARAMS) })
    })
    expect(res.status).toBe(400)
  })

  test('cells：fill / clear / extract + 400 边界', async () => {
    const fill = await (await fetch(base + '/api/tools/cells/fill', {
      method: 'POST',
      body: fd(cellDocx(), '表.docx', { label: '设计人员', value: '王五' })
    })).json() as { ok: boolean; doc: string; hit: number; filled: number }
    expect(fill.ok).toBe(true)
    expect(fill.hit).toBe(2)
    expect(fill.filled).toBe(1)
    expect(plainText(Buffer.from(fill.doc, 'base64'))).toContain('王五')

    const clear = await (await fetch(base + '/api/tools/cells/clear', {
      method: 'POST',
      body: fd(cellDocx(), '表.docx', { label: '测试人员' })
    })).json() as { ok: boolean; cleared: number }
    expect(clear.ok).toBe(true)
    expect(clear.cleared).toBe(1)

    const extract = await (await fetch(base + '/api/tools/cells/extract', {
      method: 'POST',
      body: fd(cellDocx(), '表.docx', { labels: JSON.stringify(['设计人员', '备注']) })
    })).json() as { ok: boolean; rows: string[][] }
    expect(extract.ok).toBe(true)
    expect(extract.rows[0]).toEqual(['', '甲'])

    const noLabel = await fetch(base + '/api/tools/cells/fill', {
      method: 'POST',
      body: fd(cellDocx(), '表.docx', { label: '  ', value: '王五' })
    })
    expect(noLabel.status).toBe(400)

    const noValue = await fetch(base + '/api/tools/cells/fill', {
      method: 'POST',
      body: fd(cellDocx(), '表.docx', { label: '设计人员', value: '' })
    })
    expect(noValue.status).toBe(400)

    const noLabels = await fetch(base + '/api/tools/cells/extract', {
      method: 'POST',
      body: fd(cellDocx(), '表.docx', { labels: JSON.stringify(['', '  ']) })
    })
    expect(noLabels.status).toBe(400)
  })
})

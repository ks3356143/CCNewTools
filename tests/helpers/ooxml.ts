import { zipSync, strToU8 } from 'fflate'
import { readDocx, type OfficeFile } from '../../src/core/parse/docx.ts'

/** 合成 .docx 的最小 OOXML 构造器（07 测试策略：脱敏样本，纯代码生成不依赖 Word） */

export interface ParaSpec {
  /** 段落文本；给出 textParts 时可省略 */
  text?: string
  /** 标题级别（1 基），以 outlineLvl 直接标注 */
  heading?: number
  /** 自动编号列表 */
  numId?: number
  ilvl?: number
  /**
   * 段内软换行（Shift+Enter，w:br）测试记号（2026-10-08 新变种）：给出时优先于 text，
   * 各片段以 <w:br/> 连接在同一 run 内——模拟单元格里用 br 分隔行的真实写法
   */
  textParts?: string[]
}

export type Cell = string | ParaSpec | ParaSpec[]

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

export function paraXml(spec: ParaSpec): string {
  let pPr = ''
  const props: string[] = []
  if (spec.heading !== undefined) props.push('<w:outlineLvl w:val="' + (spec.heading - 1) + '"/>')
  if (spec.numId !== undefined) {
    props.push('<w:numPr><w:ilvl w:val="' + (spec.ilvl ?? 0) + '"/><w:numId w:val="' + spec.numId + '"/></w:numPr>')
  }
  if (props.length > 0) pPr = '<w:pPr>' + props.join('') + '</w:pPr>'
  if (spec.textParts !== undefined) {
    const inner = spec.textParts.map(t => '<w:t xml:space="preserve">' + esc(t) + '</w:t>').join('<w:br/>')
    return '<w:p>' + pPr + '<w:r>' + inner + '</w:r></w:p>'
  }
  return '<w:p>' + pPr + '<w:r><w:t xml:space="preserve">' + esc(spec.text ?? '') + '</w:t></w:r></w:p>'
}

export function cellXml(spec: Cell): string {
  let list: ParaSpec[]
  if (typeof spec === 'string') {
    list = spec.split('\n').map(function (t) { return { text: t } })
  } else if (Array.isArray(spec)) {
    list = spec
  } else {
    list = [spec]
  }
  let xml = '<w:tc>'
  if (list.length === 0) list.push({ text: '' })
  for (const s of list) xml += paraXml(s)
  xml += '</w:tc>'
  return xml
}

export function tableXml(rows: Cell[][]): string {
  let xml = '<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr>'
  for (const row of rows) {
    xml += '<w:tr>'
    for (const c of row) xml += cellXml(c)
    xml += '</w:tr>'
  }
  xml += '</w:tbl>'
  return xml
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

function numberingXml(): string {
  let lvls = ''
  for (let i = 0; i < 9; i++) {
    lvls += '<w:lvl w:ilvl="' + i + '"><w:start w:val="1"/><w:numFmt w:val="decimal"/></w:lvl>'
  }
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:abstractNum w:abstractNumId="0">${lvls}</w:abstractNum>
<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>
</w:numbering>`
}

export interface DocSpec {
  /** 文档顺序内容 */
  content: Array<{ kind: 'p'; para: ParaSpec } | { kind: 'tbl'; rows: Cell[][] }>
  /** 是否包含 numbering.xml（默认含） */
  withNumbering?: boolean
}

export function buildDocxBuffer(spec: DocSpec): Buffer {
  let body = ''
  for (const part of spec.content) {
    if (part.kind === 'p') body += paraXml(part.para)
    else body += tableXml(part.rows)
  }
  const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`

  const files: Record<string, Uint8Array> = {
    '[Content_Types].xml': strToU8(CONTENT_TYPES),
    '_rels/.rels': strToU8(RELS),
    'word/document.xml': strToU8(document)
  }
  if (spec.withNumbering !== false) files['word/numbering.xml'] = strToU8(numberingXml())
  return zipSync(files) as Buffer
}

export function buildDocx(spec: DocSpec): OfficeFile {
  return readDocx(new Uint8Array(buildDocxBuffer(spec)))
}

/** 构造测试项表格（首行：测试项名称 | 名称 | 标识 | 标识值） */
export function itemTable(name: string, itemId: string, extraRows: Cell[][]): Cell[][] {
  return [
    [{ text: '测试项名称' }, { text: name }, { text: '标识' }, { text: itemId }],
    ...extraRows
  ]
}

export const DESC = '测试项描述'
export const METHOD = '测试方法'
export const CRITERIA = '通过准则'

/** 用例记录表构造参数（工具二/三/四的测试共用同一张表形状） */
export interface RecordTableOpts {
  caseId: string
  caseName: string
  /** 追踪行「测试需求标识」 */
  traceItemId: string
  /** 追踪行「测试需求分析」的章节号（默认 1.1.1.1） */
  chapter?: string
  /** 追踪行「测试需求分析」的测试项名；不给则只写章节号 */
  traceName?: string
  /** 各步「通过与否」判定（默认一步「通过」） */
  results?: string[]
  /** 各步「期望结果与评估标准」：一个字符串（各步相同）或逐条数组（默认「结果正确」） */
  expects?: string | string[]
  /** 各步「实测结果」（默认空） */
  actual?: string
  /** 执行状态（默认「已执行」） */
  executed?: string
  /** 问题单标识（默认「/」） */
  problemId?: string
}

/** 合成一张用例记录表：名称 + 标识 + 追踪行 + 步骤行 + 执行信息（标签匹配去空白，「标   识」与「标识」等价） */
export function recordTable(o: RecordTableOpts): { kind: 'tbl'; rows: Cell[][] } {
  const results = o.results ?? ['通过']
  const expectOf = (i: number): string => typeof o.expects === 'string' || o.expects === undefined ? (o.expects ?? '结果正确') : (o.expects[i] ?? '')
  return {
    kind: 'tbl',
    rows: [
      [{ text: '' }],
      [{ text: '测试用例名称' }, { text: o.caseName }, { text: '标   识' }, { text: o.caseId }],
      [{ text: '追踪关系' }, { text: '软件测试依据：软件测评大纲\n测试需求分析：' + (o.chapter ?? '1.1.1.1') + (o.traceName === undefined || o.traceName === '' ? '' : ' ' + o.traceName) + '\n测试需求标识：' + o.traceItemId }],
      [{ text: '测试步骤' }],
      [{ text: '序号' }, { text: '输入及操作' }, { text: '期望结果与评估标准' }, { text: '实测结果' }, { text: '通过与否' }],
      ...results.map((r, i) => [{ text: String(i + 1) }, { text: '执行操作' + (i + 1) }, { text: expectOf(i) }, { text: o.actual ?? '' }, { text: r }]),
      [{ text: '执行状态' }, { text: o.executed ?? '已执行' }, { text: '测试时间' }, { text: '2026-08-18' }],
      [{ text: '测试人员' }, { text: '张三' }, { text: '监测人员' }, { text: '李四' }],
      [{ text: '问题单标识' }, { text: o.problemId ?? '/' }],
      [{ text: '备注' }, { text: '/' }]
    ]
  }
}

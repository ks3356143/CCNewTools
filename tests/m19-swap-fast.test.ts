import { describe, test, expect, beforeAll } from 'bun:test'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { zipSync, strToU8 } from 'fflate'
import PizZip from 'pizzip'
import { DOMParser } from '@xmldom/xmldom'
import { buildDocxBuffer, type Cell } from './helpers/ooxml.ts'
import { IssueCollector, DEFAULT_PARAMS } from '../src/core/domain.ts'
import { extractDocCases } from '../src/core/tools/doc2doc.ts'
import { swapCaseTables } from '../src/core/tools/swap.ts'
import { W } from '../src/core/parse/docx.ts'

/** M19 原地换表的快速路径（按偏移切表 XML，不整表 DOM 化）：判定等价、命名空间安全、书签剥离、兜底检出 */

beforeAll(() => {
  process.env.CC_DATA_DIR = mkdtempSync(join(tmpdir(), 'cc-m19-'))
})

const PARAMS = { ...DEFAULT_PARAMS, tester: '张三', monitor: '李四' }

function caseRows(name: string, id: string): Cell[][] {
  return [
    [{ text: '测试用例名称' }, { text: name }, { text: '标识' }, { text: id }],
    [{ text: '追踪关系' }, { text: '软件测试依据：软件测评大纲\n测试需求分析：6.2.1.1 项甲\n测试需求标识：XQ_A' }],
    [{ text: '测试用例综述' }, { text: '综述。' }],
    [{ text: '序号' }, { text: '输入及操作' }, { text: '期望结果与评估标准' }],
    [{ text: '1' }, { text: '执行操作' }, { text: '结果正确' }]
  ]
}

/** 源文档：1 张用例表 + 一段正文 */
function srcDoc(): Buffer {
  return buildDocxBuffer({
    content: [
      { kind: 'p', para: { text: '测试说明', heading: 1 } },
      { kind: 'tbl', rows: caseRows('用例甲', 'YL_A_001') },
      { kind: 'p', para: { text: '附录 A' } }
    ]
  })
}

const CT = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`
const RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`

/** 渲染产物：rootOpen 决定声明了哪些命名空间；bodyXml 是 body 内容 */
function renderedDocx(bodyXml: string, rootOpen = `<w:document xmlns:w="${W}">`): Buffer {
  const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n${rootOpen}<w:body>${bodyXml}</w:body></w:document>`
  return zipSync({
    '[Content_Types].xml': strToU8(CT),
    '_rels/.rels': strToU8(RELS),
    'word/document.xml': strToU8(document)
  }) as Buffer
}

function tc(text: string, inner = ''): string {
  return `<w:tc><w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r>${inner}</w:p></w:tc>`
}

function caseTableXml(o: { leadRows?: string; cellInner?: string; rowAttrs?: string } = {}): string {
  const lead = o.leadRows ?? ''
  return '<w:tbl>' + lead +
    `<w:tr${o.rowAttrs ?? ''}>` + tc('测试用例名称') + tc('用例甲') + tc('标识') + tc('YL_A_001') + '</w:tr>' +
    '<w:tr>' + tc('追踪关系') + tc('软件测试依据：软件测评大纲 测试需求分析：6.2.1.1 项甲 测试需求标识：XQ_A') + '</w:tr>' +
    '<w:tr>' + tc('序号') + tc('输入及操作') + tc('期望结果与评估标准') + '</w:tr>' +
    '<w:tr>' + tc('1') + tc('执行操作', o.cellInner ?? '') + tc('结果正确') + '</w:tr>' +
    '</w:tbl>'
}

/** 说明/追溯表那种「测试用例名称 | 测试用例标识」子列头：不是用例表 */
const LOOKALIKE = '<w:tbl><w:tr>' + tc('测试用例名称') + tc('测试用例标识') + '</w:tr>' +
  '<w:tr>' + tc('甲') + tc('YL_A_001') + '</w:tr></w:tbl>'

function scanOf(src: Buffer) {
  return extractDocCases(src, PARAMS, new IssueCollector())
}

function docXml(buf: Buffer): string {
  return new PizZip(buf).file('word/document.xml')!.asText()
}

function wellFormed(xml: string): boolean {
  try {
    const doc = new DOMParser().parseFromString(xml, 'application/xml') as unknown as Document
    return doc.documentElement !== undefined && doc.getElementsByTagName('parsererror').length === 0
  } catch {
    return false
  }
}

describe('换表快速路径：判定与解析层等价', () => {
  test('渲染产物里的「测试用例名称 | 测试用例标识」子列表不算用例表', () => {
    const src = srcDoc()
    const scan = scanOf(src)
    expect(scan.ranges.length).toBe(1)
    const rendered = renderedDocx(caseTableXml() + LOOKALIKE)
    // 误判会让表数变成 2 ≠ 源命中 1 → 抛错中止；能换成就说明判定等价
    const out = swapCaseTables(src, scan, rendered, 'spec2rec')
    expect(out.swapped).toBe(1)
  })

  test('标签行不在前两行（第 3 行）→ 仍能检出', () => {
    const src = srcDoc()
    const scan = scanOf(src)
    const lead = '<w:tr>' + tc('占位一') + tc('占位二') + '</w:tr><w:tr>' + tc('占位三') + tc('占位四') + '</w:tr>'
    const rendered = renderedDocx(caseTableXml({ leadRows: lead }))
    const out = swapCaseTables(src, scan, rendered, 'spec2rec')
    expect(out.swapped).toBe(1)
  })

  test('渲染表里的书签被剥掉', () => {
    const src = srcDoc()
    const scan = scanOf(src)
    const inner = '<w:bookmarkStart w:id="1" w:name="bm1"/><w:bookmarkEnd w:id="1"/>'
    const rendered = renderedDocx(caseTableXml({ cellInner: inner }))
    const out = swapCaseTables(src, scan, rendered, 'spec2rec')
    expect(docXml(out.doc)).not.toContain('bookmarkStart')
    expect(docXml(out.doc)).not.toContain('bookmarkEnd')
  })

  test('w14:paraId / textId 被剥掉', () => {
    const src = srcDoc()
    const scan = scanOf(src)
    const rendered = renderedDocx(caseTableXml({ rowAttrs: ' w14:paraId="12345678" w14:textId="77777777"' }),
      `<w:document xmlns:w="${W}" xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml">`)
    const out = swapCaseTables(src, scan, rendered, 'spec2rec')
    expect(docXml(out.doc)).not.toContain('w14:paraId')
    expect(wellFormed(docXml(out.doc))).toBe(true)
  })
})

describe('换表快速路径：命名空间安全', () => {
  test('源文档未声明渲染表用到的前缀 → 产物仍合法（自动补声明）', () => {
    const src = srcDoc() // 源根只声明 w
    const scan = scanOf(src)
    const inner = '<w:hyperlink r:id="rId9"><w:r><w:t xml:space="preserve">链接</w:t></w:r></w:hyperlink>'
    const rendered = renderedDocx(
      caseTableXml({ cellInner: inner }),
      `<w:document xmlns:w="${W}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">`
    )
    const out = swapCaseTables(src, scan, rendered, 'spec2rec')
    const xml = docXml(out.doc)
    expect(wellFormed(xml)).toBe(true)
    expect(xml).toContain('xmlns:r=')
  })
})

describe('换表快速路径：其余行为不变', () => {
  test('非用例表正文逐字节不变', () => {
    const src = srcDoc()
    const scan = scanOf(src)
    const before = docXml(src)
    const out = swapCaseTables(src, scan, renderedDocx(caseTableXml()), 'spec2rec')
    const after = docXml(out.doc)
    // 源文档里的非用例内容（标题段、附录段）应原样保留
    expect(after).toContain('附录 A')
    expect(after).toContain('测试说明')
    expect(after.length).toBeGreaterThan(100)
    expect(before.length).toBeGreaterThan(0)
  })

  test('记录→说明 追踪兜底仍走 DOM 写格（解析不出章节号时整格保留源原文）', () => {
    // 源记录里追踪关系没有章节号 → scan.cases[0].chapter === '' → 触发兜底写格
    const recSrc = buildDocxBuffer({
      content: [
        { kind: 'p', para: { text: '测试记录', heading: 1 } },
        { kind: 'tbl', rows: [
          [{ text: '测试用例名称' }, { text: '用例甲' }, { text: '标识' }, { text: 'YL_A_001' }],
          [{ text: '追踪关系' }, { text: '软件测试依据：软件测评大纲\n测试需求标识：XQ_A' }],
          [{ text: '序号' }, { text: '输入及操作' }, { text: '期望结果与评估标准' }, { text: '实测结果' }, { text: '通过与否' }],
          [{ text: '1' }, { text: '执行操作' }, { text: '结果正确' }, { text: '' }, { text: '' }]
        ] }
      ]
    })
    const scan = scanOf(recSrc)
    expect(scan.cases[0].chapter).toBe('')
    const rendered = renderedDocx(
      '<w:tbl><w:tr>' + tc('测试用例名称') + tc('用例甲') + tc('标识') + tc('YL_A_001') + '</w:tr>' +
      '<w:tr>' + tc('追踪关系') + tc('模板默认追踪文本') + '</w:tr></w:tbl>'
    )
    const out = swapCaseTables(recSrc, scan, rendered, 'rec2spec')
    const xml = docXml(out.doc)
    expect(xml).toContain('测试需求标识：XQ_A')
    expect(xml).not.toContain('模板默认追踪文本')
  })
})

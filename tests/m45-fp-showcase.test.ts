import { describe, test, expect } from 'bun:test'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import PizZip from 'pizzip'
import { buildDocx, buildDocxBuffer, recordTable, DESC, METHOD, type Cell, type DocSpec } from './helpers/ooxml.ts'
import { extractOutline } from '../src/core/parse/outline.ts'
import { buildConfData } from '../src/core/report/build.ts'
import { handle } from '../src/server/app.ts'
import { DEFAULT_PARAMS, IssueCollector } from '../src/core/domain.ts'

/**
 * M45 功能性能展示（2027-01-01）：报告在表38 之前多两张小表——
 * 功能列表（大纲的功能测试项：序号 | 功能名称 | 用途与说明）与性能指标列表（大纲「性能指标列表」原样三列）。
 * 模板是涉密派生件、不入库：干净克隆缺文件时跳过依赖它的测试。样例文字均为虚构。
 */

const indicatorTable = (list: Array<[string, string]>): Cell[][] => [
  [{ text: '序号' }, { text: '性能指标' }, { text: '指标来源' }],
  ...list.map(([t, s], i) => [{ text: String(i + 1) }, { text: t }, { text: s }])
]

const itemRows = (name: string, itemId: string, reqDesc: string): Cell[][] => [
  [{ text: '测试项名称' }, { text: name }, { text: '测试项标识' }, { text: itemId }, { text: '优先级' }, { text: '高' }],
  [{ text: '追踪关系' }, { text: '隐含需求' }],
  [{ text: '需求描述' }, { text: reqDesc }],
  [DESC, `1.${name}用例（${itemId}001）\n${name}用例综述。`],
  [METHOD, `1.${name}用例（${itemId}001）\n1）执行操作，查看结果是否正确；`]
]

/** 大纲：可选的性能指标列表 + 功能测试一项 + 文档审查一项 + 余量测试一项（需求描述写「--」） */
const outlineSpec = (withIndicators: boolean, withFunc: boolean): DocSpec => ({
  content: [
    ...(withIndicators ? [{ kind: 'p' as const, para: { text: '测试对象及环境', heading: 1, numId: 1, ilvl: 0 } }, { kind: 'tbl' as const, rows: indicatorTable([['甲指标余量不小于30%', '--'], ['乙设备连续运行时间不小于30小时', '某需求规格说明4.4节']]) }] : []),
    { kind: 'p', para: { text: '测试项及方法', heading: 2, numId: 1, ilvl: 1 } },
    ...(withFunc ? [{ kind: 'p' as const, para: { text: '功能测试', heading: 4, numId: 1, ilvl: 3 } }, { kind: 'tbl' as const, rows: itemRows('项甲', 'XQ_A', '支持甲功能，满足任务书与需求规格说明对应指标要求。') }] : []),
    { kind: 'p', para: { text: '文档审查', heading: 4, numId: 1, ilvl: 3 } },
    { kind: 'tbl', rows: itemRows('项乙', 'XQ_B', '审查设计文档内容完整性与一致性。') },
    { kind: 'p', para: { text: '余量测试', heading: 4, numId: 1, ilvl: 3 } },
    { kind: 'tbl', rows: itemRows('项丙', 'XQ_C', '--') }
  ]
})

const recordSpec = (): DocSpec => ({
  content: [
    { kind: 'p', para: { text: '测试记录', heading: 1 } },
    recordTable({ caseId: 'XQ_A001', caseName: '项甲用例', traceItemId: 'XQ_A', traceName: '项甲', results: ['通过'], actual: '结果正确' })
  ]
})

describe('M45 功能性能展示的数据', () => {
  test('功能列表只取功能测试项；用途与说明取需求描述精简，没有写「—」；性能指标列表原样三列', () => {
    const parsed = extractOutline(buildDocx(outlineSpec(true, true)), new IssueCollector())
    const data = buildConfData(parsed, [], [], DEFAULT_PARAMS)
    expect(data.fpFuncRows).toEqual([{ fpNo: '1', fpName: '项甲', fpNote: '支持甲功能，满足任务书与需求规格说明对应指标要求。' }])
    expect(data.fpPerfRows).toEqual([
      { ppNo: '1', ppText: '甲指标余量不小于30%', ppSource: '--' },
      { ppNo: '2', ppText: '乙设备连续运行时间不小于30小时', ppSource: '某需求规格说明4.4节' }
    ])
  })

  test('没有功能测试项 / 没有指标表 → 两个空数组', () => {
    const parsed = extractOutline(buildDocx(outlineSpec(false, false)), new IssueCollector())
    const data = buildConfData(parsed, [], [], DEFAULT_PARAMS)
    expect(data.fpFuncRows).toEqual([])
    expect(data.fpPerfRows).toEqual([])
  })
})

const TPL = join(import.meta.dir, '../模板/报告模板.docx')
const HAS_TPL = existsSync(TPL)

describe.skipIf(!HAS_TPL)('M45 报告模板与端到端', () => {
  test('模板里有两张小表的条件块与行循环', () => {
    const xml = (PizZip as any)(require('node:fs').readFileSync(TPL)).file('word/document.xml').asText() as string
    for (const tag of ['{#showFuncList}', '{/showFuncList}', '{#fpFuncRows}{fpNo}', '{fpName}', '{fpNote}{/}', '{#showPerfList}', '{/showPerfList}', '{#fpPerfRows}{ppNo}', '{ppText}', '{ppSource}{/}']) {
      expect(xml).toContain(tag)
    }
  })

  test('生成：报告里出现功能列表与性能指标列表，没有残留占位符', async () => {
    const server = Bun.serve({ port: 0, fetch: handle })
    const base = server.url.toString().replace(/\/$/, '')
    try {
      const fd = new FormData()
      fd.append('outlineFile', new File([new Uint8Array(buildDocxBuffer(outlineSpec(true, true)))], '合成大纲.docx'))
      fd.append('recordFile', new File([new Uint8Array(buildDocxBuffer(recordSpec()))], '合成记录.docx'))
      const r = await (await fetch(base + '/api/report/generate', { method: 'POST', body: fd })).json() as any
      expect(r.ok).toBe(true)
      expect(r.fp).toEqual({ funcs: 1, perfs: 2 })
      const xml = ((PizZip as any)(Buffer.from(r.files[0].doc, 'base64'))).file('word/document.xml').asText() as string
      const text = xml.replace(/<[^>]+>/g, '')
      expect(text).toContain('功能列表')
      expect(text).toContain('功能名称用途与说明')
      expect(text).toContain('项甲支持甲功能，满足任务书与需求规格说明对应指标要求。')
      expect(text).toContain('性能指标列表')
      expect(text).toContain('甲指标余量不小于30%')
      expect(text).toContain('乙设备连续运行时间不小于30小时某需求规格说明4.4节')
      expect(/\{[#/a-zA-Z]/.test(text)).toBe(false)
      // 两张小表在表38 之前
      expect(text.indexOf('功能列表')).toBeLessThan(text.indexOf('表38 需求符合性情况对照表'))
      expect(text.indexOf('性能指标列表')).toBeLessThan(text.indexOf('表38 需求符合性情况对照表'))
    } finally {
      server.stop(true)
    }
  })

  test('生成：没有指标表与功能测试项时，两张小表整块不出现', async () => {
    const server = Bun.serve({ port: 0, fetch: handle })
    const base = server.url.toString().replace(/\/$/, '')
    try {
      const fd = new FormData()
      fd.append('outlineFile', new File([new Uint8Array(buildDocxBuffer(outlineSpec(false, false)))], '合成大纲.docx'))
      fd.append('recordFile', new File([new Uint8Array(buildDocxBuffer(recordSpec()))], '合成记录.docx'))
      const r = await (await fetch(base + '/api/report/generate', { method: 'POST', body: fd })).json() as any
      expect(r.ok).toBe(true)
      expect(r.fp).toEqual({ funcs: 0, perfs: 0 })
      const text = (((PizZip as any)(Buffer.from(r.files[0].doc, 'base64'))).file('word/document.xml').asText() as string).replace(/<[^>]+>/g, '')
      expect(text).not.toContain('功能列表')
      expect(text).not.toContain('性能指标列表')
      expect(/\{[#/a-zA-Z]/.test(text)).toBe(false)
    } finally {
      server.stop(true)
    }
  })
})

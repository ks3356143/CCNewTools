import { describe, test, expect } from 'bun:test'
import { zipSync, strToU8 } from 'fflate'
import { buildDocx, itemTable, recordTable, DESC, METHOD, type Cell, type DocSpec } from './helpers/ooxml.ts'
import { extractOutline } from '../src/core/parse/outline.ts'
import { extractRecordCases } from '../src/core/parse/record.ts'
import { convertToTemplateData } from '../src/core/convert/index.ts'
import { buildConfData } from '../src/core/report/build.ts'
import { buildTraceTable } from '../src/core/trace/build.ts'
import { cleanupDocx } from '../src/core/tools/cleanup.ts'
import { mergeRestored } from '../src/core/persistence.ts'
import { IssueCollector, DEFAULT_PARAMS } from '../src/core/domain.ts'

/**
 * M27 全项目复查修的缺陷（2026-12-26）：
 * ① 归零/遗留按步骤行口径（与问题数同单位）；② 追踪表执行结果「不通过」不再判成通过、无判定不算通过；
 * ③ 表26「未执行」不为负；④ 列4 证据按测试项隔离（撞号大纲不串项）；
 * ⑤ 恢复用例数按本用例判定；⑥ 外发清理遇到解析失败的块要点名。
 */

const recOf = (tables: Array<{ kind: 'tbl'; rows: Cell[][] }>): ReturnType<typeof extractRecordCases> =>
  extractRecordCases(buildDocx({ content: [{ kind: 'p', para: { text: '测试记录', heading: 1 } }, ...tables] }), new IssueCollector())
const parse = (spec: DocSpec): ReturnType<typeof extractOutline> => extractOutline(buildDocx(spec), new IssueCollector())

/** 一个功能测试项、两个子项（各 1 步） */
function twoCaseOutline(): ReturnType<typeof extractOutline> {
  return parse({
    content: [
      { kind: 'p', para: { text: '测试项及方法', heading: 2, numId: 1, ilvl: 1 } },
      { kind: 'p', para: { text: '功能测试', heading: 4, numId: 1, ilvl: 3 } },
      {
        kind: 'tbl',
        rows: itemTable('项乙', 'XQ_B', [
          [{ text: '需求描述' }, { text: '需求描述原文。' }],
          [DESC, '1.用例甲（XQ_B001）\n甲综述。\n2.用例乙（XQ_B002）\n乙综述。'],
          [METHOD, '1.用例甲（XQ_B001）\n1）执行操作甲；\n2.用例乙（XQ_B002）\n1）执行操作乙；']
        ])
      }
    ]
  })
}

describe('M27 归零/遗留按步骤行口径', () => {
  test('一个用例 2 个不通过步骤、回归后通过 → 归零 2、遗留 0', () => {
    const outline = twoCaseOutline()
    const first = recOf([
      recordTable({ caseId: 'YL_B_001', caseName: '用例甲', traceItemId: 'XQ_B', results: ['不通过', '未通过'], traceName: '项乙' }),
      recordTable({ caseId: 'YL_B_002', caseName: '用例乙', traceItemId: 'XQ_B', results: ['未通过'], traceName: '项乙' })
    ])
    const reg = recOf([
      recordTable({ caseId: 'YL_B_001', caseName: '用例甲', traceItemId: 'XQ_B', results: ['通过'], traceName: '项乙' }),
      recordTable({ caseId: 'YL_B_002', caseName: '用例乙', traceItemId: 'XQ_B', results: ['不通过'], traceName: '项乙' })
    ])
    const data = buildConfData(outline, first, reg, DEFAULT_PARAMS)
    expect(data.stats.failedSteps).toBe(3)
    expect(data.stats.regZero).toBe(2)
    expect(data.stats.regLeft).toBe(1)
  })
})

describe('M27 表26 未执行不为负', () => {
  test('记录步骤行多于大纲设计步骤行 → 未执行记 0，不提示', () => {
    const outline = twoCaseOutline()
    const first = recOf([
      recordTable({ caseId: 'YL_B_001', caseName: '用例甲', traceItemId: 'XQ_B', results: ['通过', '通过', '通过'], traceName: '项乙' })
    ])
    const data = buildConfData(outline, first, [], DEFAULT_PARAMS)
    const row = data.t26Rows.find(r => r.t26Type === '功能测试')!
    expect(row.t26Total).toBe(2)
    expect(row.t26Exec).toBe(3)
    expect(row.t26Unexec).toBe(0)
    expect(data.issues.some(i => i.code === 'REPORT_T26_OVEREXEC')).toBe(false)
  })
})

describe('M27 列4 证据按测试项隔离', () => {
  test('撞号大纲（不同章节同 itemId → 同 caseId）：各行只用自己项下的记录期望', () => {
    const outline = parse({
      content: [
        { kind: 'p', para: { text: '测试项及方法', heading: 2, numId: 1, ilvl: 1 } },
        { kind: 'p', para: { text: '功能测试', heading: 4, numId: 1, ilvl: 3 } },
        {
          kind: 'tbl',
          rows: itemTable('项甲', 'XQ_A', [
            [DESC, '1.用例名甲（XQ_A001）\n甲综述。'],
            [METHOD, '1.用例名甲（XQ_A001）\n1）执行操作甲；']
          ])
        },
        { kind: 'p', para: { text: '性能测试', heading: 4, numId: 1, ilvl: 3 } },
        {
          kind: 'tbl',
          rows: itemTable('项乙', 'XQ_A', [
            [DESC, '1.用例名乙（XQ_A001）\n乙综述。'],
            [METHOD, '1.用例名乙（XQ_A001）\n1）执行操作乙；']
          ])
        }
      ]
    })
    const first = recOf([
      recordTable({ caseId: 'YL_A_001', caseName: '用例名甲', traceItemId: 'XQ_A', expects: '期望甲' }),
      recordTable({ caseId: 'YL_A_001', caseName: '用例名乙', traceItemId: 'XQ_A', expects: '期望乙' })
    ])
    const data = buildConfData(outline, first, [], DEFAULT_PARAMS)
    expect(data.rows.map(r => r.result)).toEqual([
      '用例名甲：期望甲\n经过测试，符合需求',
      '用例名乙：期望乙\n经过测试，符合需求'
    ])
  })
})

describe('M27 追踪表执行结果推导', () => {
  const outlineCases = convertToTemplateData(twoCaseOutline(), DEFAULT_PARAMS).cases
  const resultOf = (results: string[]): string => {
    const records = recOf([recordTable({ caseId: 'YL_B_001', caseName: '用例甲', traceItemId: 'XQ_B', results, traceName: '项乙' })])
    const t = buildTraceTable({ type: 'report', outlineCases, records }, new IssueCollector())
    return t.rows[0].cells[11]
  }

  test('全通过 → 「通过」', () => {
    expect(resultOf(['通过'])).toBe('通过')
  })
  test('「不通过」→ 留空（以前只有「未通过」才留空）', () => {
    expect(resultOf(['不通过'])).toBe('')
  })
  test('无判定（全空）→ 留空，不写「通过」', () => {
    expect(resultOf([''])).toBe('')
  })
})

describe('M27 恢复用例数', () => {
  test('只有第一个用例的步骤被改过 → 恢复 1 例 1 步（以前后面每个有存档的用例都被计成已恢复）', () => {
    const fresh = ['YL_A_001', 'YL_A_002', 'YL_A_003'].map(caseId => ({
      caseId,
      reviewed: false,
      excluded: false,
      dismissedSuspects: [],
      steps: [{ no: 1, action: '操作', expect: '期望' }]
    })) as any[]
    const stored = ['YL_A_001', 'YL_A_002', 'YL_A_003'].map((caseId, i) => ({
      caseId,
      reviewed: false,
      excluded: false,
      dismissedSuspects: [],
      steps: [{ action: i === 0 ? '改过的操作' : '操作', expect: '期望' }]
    }))
    const r = mergeRestored(fresh, stored)
    expect(r.restoredCases).toBe(1)
    expect(r.restoredSteps).toBe(1)
  })
})

describe('M27 外发清理：解析失败的块要点名', () => {
  const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
  test('页眉部件含修订但 XML 不合法 → unparsed=1，产物里该部件原样保留', () => {
    const bad = `<w:hdr xmlns:w="${W}"><w:ins><w:p></w:hdr>`
    const buf = zipSync({
      '[Content_Types].xml': strToU8('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>'),
      'word/document.xml': strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="${W}"><w:body><w:p/></w:body></w:document>`),
      'word/header1.xml': strToU8(bad)
    }) as Buffer
    const r = cleanupDocx(buf, { acceptRevisions: true, clearComments: false, clearProps: false })
    expect(r.stats.unparsed).toBe(1)
    expect(r.stats.revisions).toBe(0)
  })

  test('正常文档 unparsed=0', () => {
    const buf = zipSync({
      '[Content_Types].xml': strToU8('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>'),
      'word/document.xml': strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="${W}"><w:body><w:p><w:ins><w:r><w:t>新增</w:t></w:r></w:ins></w:p></w:body></w:document>`)
    }) as Buffer
    const r = cleanupDocx(buf, { acceptRevisions: true, clearComments: false, clearProps: false })
    expect(r.stats.unparsed).toBe(0)
    expect(r.stats.revisions).toBe(1)
  })
})

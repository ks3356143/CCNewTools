import { describe, test, expect, beforeAll } from 'bun:test'
import { mkdtempSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { zipSync, strToU8 } from 'fflate'
import { buildDocxBuffer, recordTable, DESC, METHOD, type Cell, type DocSpec } from './helpers/ooxml.ts'
import { handle } from '../src/server/app.ts'

/** M35 工具四选文件预检（遗留复查）：选完立刻识别文档类型，选错就地拦下；只读不落盘 */

const DATA = mkdtempSync(join(tmpdir(), 'cc-m35-'))
beforeAll(() => {
  process.env.CC_DATA_DIR = DATA
})

function itemTableRows(name: string, itemId: string): Cell[][] {
  return [
    [{ text: '测试项名称' }, { text: name }, { text: '测试项标识' }, { text: itemId }, { text: '优先级' }, { text: '高' }],
    [{ text: '追踪关系' }, { text: '《某需求规格说明》3.2 功能乙' }],
    [{ text: '需求描述' }, { text: '功能乙需求描述原文。' }],
    [DESC, '1.用例乙（XQ_B001）\n用例乙综述。'],
    [METHOD, '1.用例乙（XQ_B001）\n1）执行操作乙，查看结果是否正确；']
  ]
}

const outlineSpec: DocSpec = {
  content: [
    { kind: 'p', para: { text: '测试项及方法', heading: 2, numId: 1, ilvl: 1 } },
    { kind: 'p', para: { text: '功能测试', heading: 4, numId: 1, ilvl: 3 } },
    { kind: 'tbl', rows: itemTableRows('项乙', 'XQ_B') }
  ]
}
const recordSpec: DocSpec = {
  content: [
    { kind: 'p', para: { text: '测试记录', heading: 1 } },
    recordTable({ caseId: 'YL_B_001', caseName: '用例乙', traceItemId: 'XQ_B', results: ['通过'] })
  ]
}
/** 说明：用例表形状与记录相同（会被记录解析器认出），但带「终止条件 / 设计人员」且没有执行列 */
const specSpec: DocSpec = {
  content: [
    { kind: 'p', para: { text: '测试说明', heading: 1 } },
    {
      kind: 'tbl',
      rows: [
        [{ text: '测试用例名称' }, { text: '用例乙' }, { text: '标识' }, { text: 'YL_B_001' }],
        [{ text: '测试步骤' }],
        [{ text: '序号' }, { text: '输入及操作' }, { text: '期望结果与评估标准' }],
        [{ text: '1' }, { text: '执行操作乙' }, { text: '结果正确' }],
        [{ text: '终止条件' }, { text: '无' }],
        [{ text: '设计人员' }, { text: '张三' }]
      ]
    }
  ]
}
const plainSpec: DocSpec = {
  content: [
    { kind: 'p', para: { text: '某会议纪要', heading: 1 } },
    { kind: 'p', para: { text: '正文一段。' } }
  ]
}
/** 只有「测试项及方法」章节、没有测试项表格：不是完整的大纲 */
const headingOnlySpec: DocSpec = {
  content: [
    { kind: 'p', para: { text: '测试项及方法', heading: 2, numId: 1, ilvl: 1 } },
    { kind: 'p', para: { text: '功能测试', heading: 4, numId: 1, ilvl: 3 } }
  ]
}
/** 表里带「通过与否」但不是用例记录表（没有「测试用例名称 + 标识」行） */
const fakeRecordSpec: DocSpec = {
  content: [
    { kind: 'p', para: { text: '测试记录', heading: 1 } },
    { kind: 'tbl', rows: [[{ text: '序号' }, { text: '操作' }, { text: '通过与否' }], [{ text: '1' }, { text: '操作一' }, { text: '通过' }]] }
  ]
}

interface PrecheckResult { status: number; body: { ok: boolean; kind?: string; match?: boolean; reason?: string; error?: string } }

describe('M35 /api/report/precheck', () => {
  const server = Bun.serve({ port: 0, fetch: handle })
  const base = server.url.toString().replace(/\/$/, '')

  async function precheck(spec: DocSpec | null, expectKind: string): Promise<PrecheckResult> {
    const fd = new FormData()
    if (spec !== null) fd.append('file', new File([new Uint8Array(buildDocxBuffer(spec))], 'x.docx'))
    fd.append('expect', expectKind)
    const res = await fetch(base + '/api/report/precheck', { method: 'POST', body: fd })
    return { status: res.status, body: (await res.json()) as PrecheckResult['body'] }
  }

  test('对的文件放对槽 → match', async () => {
    expect((await precheck(outlineSpec, 'outline')).body).toEqual({ ok: true, kind: 'outline', match: true })
    expect((await precheck(recordSpec, 'record')).body).toEqual({ ok: true, kind: 'record', match: true })
  })

  test('记录 / 说明 / 无关文档放进大纲槽 → 不匹配并说清是什么', async () => {
    expect((await precheck(recordSpec, 'outline')).body).toEqual({ ok: true, kind: 'record', match: false })
    expect((await precheck(specSpec, 'outline')).body).toEqual({ ok: true, kind: 'spec', match: false })
    expect((await precheck(plainSpec, 'outline')).body).toEqual({ ok: true, kind: 'unknown', match: false })
  })

  test('大纲 / 说明 / 无关文档放进记录槽 → 不匹配并说清是什么', async () => {
    expect((await precheck(outlineSpec, 'record')).body).toEqual({ ok: true, kind: 'outline', match: false })
    // 说明的用例表会被记录解析器认出，必须靠「终止条件 / 设计人员」先排除
    expect((await precheck(specSpec, 'record')).body).toEqual({ ok: true, kind: 'spec', match: false })
    expect((await precheck(plainSpec, 'record')).body).toEqual({ ok: true, kind: 'unknown', match: false })
  })

  test('只有章节没有测试项表格的大纲 → 判为大纲但不匹配并点名', async () => {
    expect((await precheck(headingOnlySpec, 'outline')).body).toEqual({ ok: true, kind: 'outline', match: false, reason: 'noTables' })
  })

  test('expect 传其他值按记录槽处理；带「通过与否」但不是用例记录表 → 不匹配', async () => {
    expect((await precheck(recordSpec, 'spec')).body).toEqual({ ok: true, kind: 'record', match: true })
    expect((await precheck(fakeRecordSpec, 'record')).body).toEqual({ ok: true, kind: 'record', match: false })
  })

  test('缺文件 / 不是 zip / 合法 zip 但不是 Word → 400 且不落盘', async () => {
    const missing = await precheck(null, 'outline')
    expect(missing.status).toBe(400)
    expect(missing.body.ok).toBe(false)

    const send = async (bytes: BlobPart): Promise<Response> => {
      const fd = new FormData()
      fd.append('file', new File([bytes], 'x.docx'))
      fd.append('expect', 'record')
      return fetch(base + '/api/report/precheck', { method: 'POST', body: fd })
    }
    const notZip = await send(new TextEncoder().encode('这不是 Word 文档'))
    expect(notZip.status).toBe(400)
    expect(((await notZip.json()) as PrecheckResult['body']).ok).toBe(false)

    const zipNotWord = await send(new Uint8Array(zipSync({ 'word/document.xml': strToU8('<x/>') })))
    expect(zipNotWord.status).toBe(400)
    expect(((await zipNotWord.json()) as PrecheckResult['body']).ok).toBe(false)

    expect(existsSync(join(DATA, '项目'))).toBe(false)
  })
})

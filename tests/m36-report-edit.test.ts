import { describe, test, expect, beforeAll } from 'bun:test'
import { mkdtempSync, existsSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import PizZip from 'pizzip'
import { buildDocxBuffer, recordTable, DESC, METHOD, type Cell, type DocSpec } from './helpers/ooxml.ts'
import { handle } from '../src/server/app.ts'

/** M36 工具四 V2 预览页人工编辑：编辑落盘与校验（不依赖报告模板）；生成返回预览行、导出按修改出报告、可逐列 / 整组恢复 */

const DATA = mkdtempSync(join(tmpdir(), 'cc-m36-'))
beforeAll(() => {
  process.env.CC_DATA_DIR = DATA
})

/** 报告模板是涉密派生件、不入库（.gitignore）：干净克隆（CI）缺文件时跳过依赖它的测试 */
const HAS_REPORT_TPL = existsSync(join(import.meta.dir, '../模板/报告模板.docx'))

function itemTableRows(name: string, itemId: string): Cell[][] {
  return [
    [{ text: '测试项名称' }, { text: name }, { text: '测试项标识' }, { text: itemId }, { text: '优先级' }, { text: '高' }],
    [{ text: '追踪关系' }, { text: '《某需求规格说明》3.2 ' + name }],
    [{ text: '需求描述' }, { text: name + '需求描述原文。' }],
    [DESC, '1.用例（' + itemId + '001）\n用例综述。'],
    [METHOD, '1.用例（' + itemId + '001）\n1）执行操作，查看结果是否正确；']
  ]
}
/** 大纲：项乙（功能测试，有记录）+ 项丁（性能测试，无记录） */
const outlineSpec = (): DocSpec => ({
  content: [
    { kind: 'p', para: { text: '测试项及方法', heading: 2, numId: 1, ilvl: 1 } },
    { kind: 'p', para: { text: '功能测试', heading: 4, numId: 1, ilvl: 3 } },
    { kind: 'tbl', rows: itemTableRows('项乙', 'XQ_B') },
    { kind: 'p', para: { text: '性能测试', heading: 4, numId: 1, ilvl: 3 } },
    { kind: 'tbl', rows: itemTableRows('项丁', 'XQ_D') }
  ]
})
/** 同一标题下两张同标识的测试项表（行键撞键）：第二行应拿到带 \0# 的独立行键 */
const dupOutlineSpec = (): DocSpec => ({
  content: [
    { kind: 'p', para: { text: '测试项及方法', heading: 2, numId: 1, ilvl: 1 } },
    { kind: 'p', para: { text: '功能测试', heading: 4, numId: 1, ilvl: 3 } },
    { kind: 'tbl', rows: itemTableRows('项乙', 'XQ_B') },
    { kind: 'tbl', rows: itemTableRows('项乙二', 'XQ_B') }
  ]
})
const recordSpec = (): DocSpec => ({
  content: [
    { kind: 'p', para: { text: '测试记录', heading: 1 } },
    recordTable({ caseId: 'YL_B_001', caseName: '用例乙', traceItemId: 'XQ_B', results: ['通过'], expects: '期望文字乙', traceName: '项乙' })
  ]
})
/** 另一份首轮记录（内容不同 → 哈希不同 → 另一组编辑） */
const otherRecordSpec = (): DocSpec => ({
  content: [
    { kind: 'p', para: { text: '测试记录', heading: 1 } },
    recordTable({ caseId: 'YL_B_001', caseName: '用例乙', traceItemId: 'XQ_B', results: ['未通过'], expects: '期望文字乙', traceName: '项乙' })
  ]
})

// 合成 docx 的 zip 头带当前时间，每次构建字节都不同（哈希不同 → 编辑组键不同）：同一份「文件」只构建一次
const OUTLINE = buildDocxBuffer(outlineSpec())
const OUTLINE_DUP = buildDocxBuffer(dupOutlineSpec())
const OUTLINE_DEL = buildDocxBuffer(outlineSpec())
const RECORD = buildDocxBuffer(recordSpec())
const OTHER_RECORD = buildDocxBuffer(otherRecordSpec())

interface JsonResult { status: number; body: any }

async function postJson(base: string, path: string, body: unknown): Promise<JsonResult> {
  const res = await fetch(base + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body)
  })
  return { status: res.status, body: (await res.json()) as any }
}

describe('M36 /api/report/edits 校验与落盘（不依赖报告模板）', () => {
  const server = Bun.serve({ port: 0, fetch: handle })
  const base = server.url.toString().replace(/\/$/, '')
  const post = (path: string, body: unknown): Promise<JsonResult> => postJson(base, path, body)

  let outlineId = ''
  beforeAll(async () => {
    // 工具一解析会建大纲项目（不需要报告模板）
    const fd = new FormData()
    fd.append('file', new File([new Uint8Array(OUTLINE)], 'o.docx'))
    const r = (await (await fetch(base + '/api/parse', { method: 'POST', body: fd })).json()) as any
    outlineId = String(r.outline.hash).slice(0, 12)
  })
  const key = (): string => outlineId + '-' + 'a'.repeat(12)
  const editsFile = (): string => join(DATA, '项目', outlineId, '报告编辑.json')
  const rowKey = 'XQ_B\u00001.1.1.1'

  test('保存 / 整组恢复 / 落盘内容', async () => {
    const save = await post('/api/report/edits', { editKey: key(), rowKey, col3: '改列3', col4: null })
    expect(save.status).toBe(200)
    expect(save.body).toEqual({ ok: true, edited: 1 })
    expect(JSON.parse(readFileSync(editsFile(), 'utf8')).sets[key()][rowKey]).toEqual({ c3: '改列3' })

    const clear = await post('/api/report/edits', { editKey: key(), clearAll: true })
    expect(clear.body).toEqual({ ok: true, edited: 0 })
    expect(JSON.parse(readFileSync(editsFile(), 'utf8')).sets[key()]).toBeUndefined()
  })

  test('行键与内容校验', async () => {
    const bad = (body: unknown): Promise<JsonResult> => post('/api/report/edits', body)
    expect((await bad({ editKey: key(), rowKey: 'XQ_B', col3: 'a', col4: null })).status).toBe(400) // 不含 \0
    expect((await bad({ editKey: key(), rowKey: '__proto__', col3: 'a', col4: null })).status).toBe(400)
    expect((await bad({ editKey: key(), rowKey: 'x'.repeat(201), col3: 'a', col4: null })).status).toBe(400)
    expect((await bad({ editKey: key(), rowKey, col4: null })).status).toBe(400) // 缺 col3
    expect((await bad({ editKey: key(), rowKey, col3: 123, col4: null })).status).toBe(400)
    expect((await bad({ editKey: key(), rowKey, col3: 'a'.repeat(20001), col4: null })).status).toBe(400)
    expect((await bad('{不是 JSON')).status).toBe(400)
    expect(JSON.parse(readFileSync(editsFile(), 'utf8')).sets[key()]).toBeUndefined() // 被拒的请求不落盘
  })

  test('编辑标识与项目校验', async () => {
    expect((await post('/api/report/edits', { editKey: '../x', rowKey, col3: 'a', col4: null })).status).toBe(400)
    // 合法格式但大纲项目不存在
    expect((await post('/api/report/edits', { editKey: '0'.repeat(12) + '-' + '1'.repeat(12), rowKey, col3: 'a', col4: null })).status).toBe(400)
  })

  test('报告编辑.json 损坏按无编辑处理，重存后恢复可用', async () => {
    writeFileSync(editsFile(), '{损坏')
    const save = await post('/api/report/edits', { editKey: key(), rowKey, col3: '坏后重存', col4: null })
    expect(save.body.ok).toBe(true)
    expect(JSON.parse(readFileSync(editsFile(), 'utf8')).sets[key()][rowKey]).toEqual({ c3: '坏后重存' })
    await post('/api/report/edits', { editKey: key(), clearAll: true })
  })

  test('导出：标识非法 400；合法但无缓存 409；项目不存在 400', async () => {
    expect((await post('/api/report/export', { editKey: 'nope' })).status).toBe(400)
    expect((await post('/api/report/export', { editKey: key() })).status).toBe(409)
    expect((await post('/api/report/export', { editKey: '0'.repeat(12) + '-' + '1'.repeat(12) })).status).toBe(400)
  })
})

describe.skipIf(!HAS_REPORT_TPL)('M36 /api/report 生成与导出（需报告模板）', () => {
  const server = Bun.serve({ port: 0, fetch: handle })
  const base = server.url.toString().replace(/\/$/, '')
  const post = (path: string, body: unknown): Promise<JsonResult> => postJson(base, path, body)

  async function gen(opts: { record?: Uint8Array; outline?: Uint8Array; proofMode?: string } = {}): Promise<JsonResult> {
    const fd = new FormData()
    fd.append('outlineFile', new File([new Uint8Array(opts.outline ?? OUTLINE)], 'o.docx'))
    fd.append('recordFile', new File([new Uint8Array(opts.record ?? RECORD)], 'r.docx'))
    fd.append('descMode', 'brief')
    fd.append('proofMode', opts.proofMode ?? 'lines')
    const res = await fetch(base + '/api/report/generate', { method: 'POST', body: fd })
    return { status: res.status, body: (await res.json()) as any }
  }
  const exportOf = (editKey: string, proofMode = 'lines'): Promise<JsonResult> =>
    post('/api/report/export', { editKey, descMode: 'brief', proofMode })
  function docText(b64: string): string {
    const zip = (PizZip as any)(Buffer.from(b64, 'base64')) as PizZip
    return zip.file('word/document.xml')!.asText().replace(/<[^>]+>/g, '')
  }

  test('生成返回表38 预览行、编辑组键与输入文件名', async () => {
    const { body } = await gen()
    expect(body.ok).toBe(true)
    expect(body.editKey).toMatch(/^[0-9a-f]{12}-[0-9a-f]{12}$/)
    expect(body.edited).toBe(0)
    expect(body.settings).toEqual({ descMode: 'brief', proofMode: 'lines' })
    expect(body.inputs).toEqual({ outline: 'o.docx', record: 'r.docx', reg: '' })
    expect(body.rows.length).toBe(2)
    const r = body.rows[0]
    expect(r.no).toBe(1)
    expect(r.key.length).toBeGreaterThan(0)
    expect(r.source).toContain('项乙')
    expect(r.col3).toBe(r.rule3)
    expect(r.col4).toBe(r.rule4)
    expect(r.edited3).toBe(false)
    expect(r.edited4).toBe(false)
    expect(body.rows[1].no).toBe(2)
  })

  test('保存列3 / 列4 编辑 → 导出按修改出报告（覆盖上一份）', async () => {
    const { body: g } = await gen()
    const row = g.rows[0]
    const save = await post('/api/report/edits', { editKey: g.editKey, rowKey: row.key, col3: '人工改的列3', col4: '人工改的列4\r\n第二行' })
    expect(save.status).toBe(200)
    expect(save.body).toEqual({ ok: true, edited: 1 })

    const exp = await exportOf(g.editKey)
    expect(exp.status).toBe(200)
    expect(exp.body.ok).toBe(true)
    expect(exp.body.edited).toBe(1)
    const r = exp.body.rows[0]
    expect(r.col3).toBe('人工改的列3')
    expect(r.col4).toBe('人工改的列4\n第二行')
    expect(r.edited3).toBe(true)
    expect(r.edited4).toBe(true)
    expect(exp.body.rows[1].edited3).toBe(false)
    expect(exp.body.files[0].name).toBe('软件测评报告-生成.docx')
    const text = docText(exp.body.files[0].doc)
    expect(text).toContain('人工改的列3')
    expect(text).toContain('人工改的列4')
    expect(text).toContain('第二行')
    // 规则版列3 原文只允许出现在表38 之前的「功能列表」（用途与说明取需求描述），表38 里必须是人工改过的值
    expect(text.slice(text.indexOf('表38'))).not.toContain(row.rule3)
  })

  test('重新生成沿用已保存的编辑', async () => {
    const { body } = await gen()
    expect(body.edited).toBe(1)
    expect(body.rows[0].col3).toBe('人工改的列3')
    expect(body.rows[0].edited4).toBe(true)
    expect(docText(body.files[0].doc)).toContain('人工改的列3')
  })

  test('单列恢复规则版', async () => {
    const { body: g } = await gen()
    const save = await post('/api/report/edits', { editKey: g.editKey, rowKey: g.rows[0].key, col3: null, col4: '人工改的列4\n第二行' })
    expect(save.body.ok).toBe(true)
    const exp = await exportOf(g.editKey)
    const r = exp.body.rows[0]
    expect(r.col3).toBe(r.rule3)
    expect(r.edited3).toBe(false)
    expect(r.col4).toBe('人工改的列4\n第二行')
    expect(r.edited4).toBe(true)
    const text = docText(exp.body.files[0].doc)
    expect(text).toContain(r.rule3)
    expect(text).not.toContain('人工改的列3')
  })

  test('整行恢复与整组恢复', async () => {
    const { body: g } = await gen()
    await post('/api/report/edits', { editKey: g.editKey, rowKey: g.rows[1].key, col3: '第二行人工列3', col4: null })
    let exp = await exportOf(g.editKey)
    expect(exp.body.edited).toBe(2)

    await post('/api/report/edits', { editKey: g.editKey, rowKey: g.rows[0].key, col3: null, col4: null })
    exp = await exportOf(g.editKey)
    expect(exp.body.edited).toBe(1)
    expect(exp.body.rows[0].col4).toBe(exp.body.rows[0].rule4)
    expect(exp.body.rows[0].edited4).toBe(false)

    const clear = await post('/api/report/edits', { editKey: g.editKey, clearAll: true })
    expect(clear.body).toEqual({ ok: true, edited: 0 })
    exp = await exportOf(g.editKey)
    expect(exp.body.edited).toBe(0)
    expect(exp.body.rows.every((r: any) => !r.edited3 && !r.edited4)).toBe(true)
    expect(docText(exp.body.files[0].doc)).not.toContain('第二行人工列3')
  })

  test('设置变更后导出不命中缓存（409），重新生成后恢复', async () => {
    const { body: g } = await gen()
    const miss = await exportOf(g.editKey, 'merged')
    expect(miss.status).toBe(409)
    expect(miss.body.miss).toBe(true)
    expect((await exportOf('0'.repeat(12) + '-' + '1'.repeat(12))).status).toBe(400)

    const { body: g2 } = await gen({ proofMode: 'merged' })
    expect(g2.settings.proofMode).toBe('merged')
    expect((await exportOf(g2.editKey, 'merged')).status).toBe(200)
    expect((await exportOf(g2.editKey, 'lines')).status).toBe(409)
  })

  test('行不在当前报告里 → 400', async () => {
    const { body: g } = await gen()
    expect((await post('/api/report/edits', { editKey: g.editKey, rowKey: 'XQ_Z\u00009.9.9', col3: 'a', col4: null })).status).toBe(400)
  })

  test('行键撞键：同标识同章节的两行各拿独立行键，改一行不影响另一行', async () => {
    const { body: g } = await gen({ outline: OUTLINE_DUP })
    expect(g.rows.length).toBe(2)
    expect(g.rows[0].key).not.toBe(g.rows[1].key)
    await post('/api/report/edits', { editKey: g.editKey, rowKey: g.rows[0].key, col3: '只改第一行', col4: null })
    const exp = await exportOf(g.editKey)
    expect(exp.body.rows[0].col3).toBe('只改第一行')
    expect(exp.body.rows[1].col3).toBe(exp.body.rows[1].rule3)
  })

  test('换一份首轮记录 → 另一组编辑，互不串；编辑随项目存档落盘', async () => {
    const a = (await gen()).body
    await post('/api/report/edits', { editKey: a.editKey, rowKey: a.rows[0].key, col3: '甲组编辑', col4: null })
    const b = (await gen({ record: OTHER_RECORD })).body
    expect(b.editKey).not.toBe(a.editKey)
    expect(b.edited).toBe(0)
    expect(b.rows[0].col3).toBe(b.rows[0].rule3)

    const a2 = (await gen()).body
    expect(a2.rows[0].col3).toBe('甲组编辑')
    expect(existsSync(join(DATA, '项目', a.editKey.slice(0, 12), '报告编辑.json'))).toBe(true)
  })

  test('删除大纲项目后导出 → 400，不重建生成目录', async () => {
    const { body: g } = await gen({ outline: OUTLINE_DEL })
    const id = g.editKey.slice(0, 12)
    await post('/api/report/edits', { editKey: g.editKey, rowKey: g.rows[0].key, col3: '删前编辑', col4: null })
    const del = await fetch(base + '/api/projects/' + id, { method: 'DELETE' })
    expect(((await del.json()) as any).ok).toBe(true)
    rmSync(join(DATA, '生成', id), { recursive: true, force: true }) // 删掉生成时的产物目录，看导出会不会重建

    const exp = await exportOf(g.editKey)
    expect(exp.status).toBe(400)
    expect(exp.body.ok).toBe(false)
    expect(existsSync(join(DATA, '生成', id))).toBe(false)
  })
})

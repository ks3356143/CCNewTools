import { describe, test, expect, beforeAll } from 'bun:test'
import { existsSync, mkdtempSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildDocxBuffer, type Cell } from './helpers/ooxml.ts'
import { handle } from '../src/server/app.ts'
import { IssueCollector, DEFAULT_PARAMS, type GlobalParams } from '../src/core/domain.ts'
import { checkRecord } from '../src/core/tools/checkup.ts'

/** M14 大文档与上限边界（发版后补验）：2000 例拒绝 / 大产物一律浏览器下载（取消 10MB 阈值，副本尽力落盘）/ >20MB 分块路径体检 */

beforeAll(() => {
  process.env.CC_DATA_DIR = mkdtempSync(join(tmpdir(), 'cc-m14-'))
})

const PARAMS: GlobalParams = { ...DEFAULT_PARAMS, tester: '张三', monitor: '李四' }

function specCase(i: number): Cell[][] {
  return [
    [{ text: '测试用例名称' }, { text: '用例' + i }, { text: '标识' }, { text: 'YL_A_' + String(i).padStart(3, '0') }],
    [{ text: '追踪关系' }, { text: '软件测试依据：软件测评大纲\n测试需求分析：6.2.1.1 项甲\n测试需求标识：XQ_A_001' }],
    [{ text: '测试用例综述' }, { text: '综述。' }],
    [{ text: '序号' }, { text: '输入及操作' }, { text: '期望结果与评估标准' }],
    [{ text: '1' }, { text: '执行操作' + i }, { text: '结果正确' }],
    [{ text: '终止条件' }, { text: '全部步骤执行' }],
    [{ text: '设计人员' }, { text: '张三' }]
  ]
}

function specDoc(cases: number, fillerBytes = 0): Buffer {
  const content: Array<{ kind: 'p'; para: { text: string; heading?: number } } | { kind: 'tbl'; rows: Cell[][] }> = [
    { kind: 'p', para: { text: '测试说明', heading: 1 } },
    { kind: 'p', para: { text: '功能测试', heading: 2 } }
  ]
  for (let i = 1; i <= cases; i++) content.push({ kind: 'tbl', rows: specCase(i) })
  // 填充用不可压缩的伪随机文本：产物上限量的是 zip 大小，重复字符会被压到几乎为 0
  if (fillerBytes > 0) content.push({ kind: 'p', para: { text: randomText(fillerBytes) } })
  return buildDocxBuffer({ content })
}

/** 固定种子的伪随机文本（可复现、不可压缩；用 Math.imul 保 32 位精度，取高位避免 LCG 低位退化） */
function randomText(n: number): string {
  const pool = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'
  let seed = 20261217
  let out = ''
  for (let i = 0; i < n; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    out += pool[(seed >>> 9) % pool.length]
  }
  return out
}

function recCase(i: number, opts: { actual?: string; result?: string } = {}): Cell[][] {
  return [
    [{ text: '测试用例名称' }, { text: '用例' + i }, { text: '标识' }, { text: 'YL_A_' + String(i).padStart(3, '0') }],
    [{ text: '追踪关系' }, { text: '软件测试依据：软件测评大纲\n测试需求分析：6.2.1.1 项甲\n测试需求标识：XQ_A_001' }],
    [{ text: '序号' }, { text: '输入及操作' }, { text: '期望结果与评估标准' }, { text: '实测结果' }, { text: '通过与否' }],
    [{ text: '1' }, { text: '执行操作' }, { text: '结果正确' }, { text: opts.actual ?? '实测正常' }, { text: opts.result ?? '通过' }],
    [
      { text: '执行状态' }, { text: '已执行' },
      { text: '测试时间' }, { text: '2026-12-01' },
      { text: '测试人员' }, { text: '张三' },
      { text: '监测人员' }, { text: '李四' },
      { text: '问题单标识' }, { text: '/' }
    ]
  ]
}

function recDoc(cases: number, fillerBytes = 0): Buffer {
  const content: Array<{ kind: 'p'; para: { text: string; heading?: number } } | { kind: 'tbl'; rows: Cell[][] }> = [
    { kind: 'p', para: { text: '测试记录', heading: 1 } }
  ]
  for (let i = 1; i <= cases; i++) content.push({ kind: 'tbl', rows: recCase(i, i === 1 ? { actual: '' } : {}) })
  if (fillerBytes > 0) content.push({ kind: 'p', para: { text: '填'.repeat(fillerBytes) } })
  return buildDocxBuffer({ content })
}

/** 大记录：填充不可压缩伪随机文本（产物 zip 撑到 >10MB 测试落盘交付） */
function recDocLarge(cases: number, fillerBytes: number): Buffer {
  const content: Array<{ kind: 'p'; para: { text: string; heading?: number } } | { kind: 'tbl'; rows: Cell[][] }> = [
    { kind: 'p', para: { text: '测试记录', heading: 1 } }
  ]
  for (let i = 1; i <= cases; i++) content.push({ kind: 'tbl', rows: recCase(i, i === 1 ? { actual: '' } : {}) })
  content.push({ kind: 'p', para: { text: randomText(fillerBytes) } })
  return buildDocxBuffer({ content })
}

const server = Bun.serve({ port: 0, fetch: handle })
const base = server.url.toString().replace(/\/$/, '')

interface ToolsConvertBody {
  ok: boolean
  error?: string
  doc?: string
  path?: string
  sizeKB?: string
  name?: string
  stats?: { cases: number; steps: number; tables?: number }
}

async function postTool(mode: 'spec2rec' | 'rec2spec', buf: Buffer): Promise<{ status: number; body: ToolsConvertBody }> {
  const form = new FormData()
  form.append('file', new File([new Uint8Array(buf)], mode === 'spec2rec' ? '大说明.docx' : '大记录.docx'))
  form.append('params', JSON.stringify(PARAMS))
  const res = await fetch(base + '/api/tools/' + mode, { method: 'POST', body: form })
  return { status: res.status, body: await res.json() as ToolsConvertBody }
}

function postSpec2rec(buf: Buffer): Promise<{ status: number; body: ToolsConvertBody }> {
  return postTool('spec2rec', buf)
}

function postRec2spec(buf: Buffer): Promise<{ status: number; body: ToolsConvertBody }> {
  return postTool('rec2spec', buf)
}

describe('用例数上限', () => {
  test('说明 2001 例 → 400 并点名上限 2000', async () => {
    const r = await postSpec2rec(specDoc(2001))
    expect(r.status).toBe(400)
    expect(r.body.ok).toBe(false)
    expect(r.body.error).toContain('2000')
    expect(r.body.error).toContain('2001')
  }, 120000)
})

describe('大产物浏览器下载交付（2026-12-28 取消 10MB 阈值：一律返回 base64 doc，数据目录副本尽力保留）', () => {
  test('说明→记录 产物超 64MB 照常返回 base64 可下载，同时保留落盘副本', async () => {
    const r = await postSpec2rec(specDoc(2, 88 * 1024 * 1024))
    expect(r.status).toBe(200)
    expect(r.body.ok).toBe(true)
    expect(typeof r.body.doc).toBe('string')
    expect(r.body.name).toBe('测试记录-转换.docx')
    const buf = Buffer.from(r.body.doc ?? '', 'base64')
    expect(buf[0]).toBe(0x50)
    expect(buf[1]).toBe(0x4b)
    expect(buf.length).toBeGreaterThan(64 * 1024 * 1024)
    // 数据目录副本同时存在
    expect(r.body.path).toContain(join('生成', '小工具-'))
    expect(existsSync(r.body.path ?? '')).toBe(true)
    expect(statSync(r.body.path ?? '').size).toBe(buf.length)
    expect(r.body.stats?.cases).toBe(2)
  }, 600000)

  test('记录→说明 产物超 10MB 也返回 base64 doc（不再只给落盘路径）', async () => {
    const r = await postRec2spec(recDocLarge(2, 16 * 1024 * 1024))
    expect(r.status).toBe(200)
    expect(r.body.ok).toBe(true)
    expect(typeof r.body.doc).toBe('string')
    expect(r.body.name).toBe('测试说明-转换.docx')
    const buf = Buffer.from(r.body.doc ?? '', 'base64')
    expect(buf.length).toBeGreaterThan(10 * 1024 * 1024)
    expect(buf[0]).toBe(0x50)
    expect(r.body.path).toContain(join('生成', '小工具-'))
    expect(existsSync(r.body.path ?? '')).toBe(true)
    expect(r.body.stats?.cases).toBe(2)
  }, 300000)

  test('产物 ≤10MB 同样直出 base64，且落盘副本路径有效', async () => {
    const r = await postSpec2rec(specDoc(2, 12 * 1024 * 1024))
    expect(r.status).toBe(200)
    expect(r.body.ok).toBe(true)
    expect(typeof r.body.doc).toBe('string')
    const buf = Buffer.from(r.body.doc ?? '', 'base64')
    expect(buf.length).toBeLessThanOrEqual(10 * 1024 * 1024)
    expect(buf[0]).toBe(0x50)
    expect(buf[1]).toBe(0x4b)
    expect(existsSync(r.body.path ?? '')).toBe(true)
  }, 300000)

  test('外发清理 产物超 10MB 返回 doc；落盘副本文件名带路径分隔符只取基名（不穿越目录）', async () => {
    const form = new FormData()
    form.append('file', new File([new Uint8Array(recDocLarge(2, 16 * 1024 * 1024))], '../../逃逸.docx'))
    form.append('options', JSON.stringify({ acceptRevisions: true, clearComments: true, clearProps: true }))
    const res = await fetch(base + '/api/tools/cleanup', { method: 'POST', body: form })
    const body = await res.json() as { ok: boolean; doc?: string; path?: string; name?: string; sizeKB?: string }
    expect(res.status).toBe(200)
    expect(body.ok).toBe(true)
    expect(typeof body.doc).toBe('string')
    expect(Buffer.from(body.doc ?? '', 'base64').length).toBeGreaterThan(10 * 1024 * 1024)
    expect(body.path).not.toContain('..')
    expect(body.path?.endsWith('已清理-逃逸.docx')).toBe(true)
    expect(body.path).toContain(join('生成', '小工具-'))
    expect(existsSync(body.path ?? '')).toBe(true)
    expect(body.sizeKB).toBeDefined()
  }, 300000)

  test('单元格填充 产物超 10MB 返回 doc 与副本路径', async () => {
    const form = new FormData()
    form.append('file', new File([new Uint8Array(recDocLarge(2, 16 * 1024 * 1024))], '大记录.docx'))
    form.append('label', '实测结果')
    form.append('value', '验证值')
    const res = await fetch(base + '/api/tools/cells/fill', { method: 'POST', body: form })
    const body = await res.json() as { ok: boolean; doc?: string; path?: string; sizeKB?: string; hit?: number; filled?: number }
    expect(res.status).toBe(200)
    expect(body.ok).toBe(true)
    expect(typeof body.doc).toBe('string')
    expect(body.path?.endsWith('已填充-大记录.docx')).toBe(true)
    expect(existsSync(body.path ?? '')).toBe(true)
    expect(body.sizeKB).toBeDefined()
    expect(typeof body.hit).toBe('number')
  }, 300000)

  test('数据目录不可写 → 降级仍 200 返回浏览器可下载 doc + saveNote 提示', async () => {
    const original = process.env.CC_DATA_DIR
    const blocker = join(mkdtempSync(join(tmpdir(), 'cc-m14-file-')), 'not-a-dir')
    writeFileSync(blocker, 'x')
    process.env.CC_DATA_DIR = blocker
    try {
      const form = new FormData()
      form.append('file', new File([new Uint8Array(recDocLarge(2, 16 * 1024 * 1024))], '大记录.docx'))
      form.append('options', JSON.stringify({ acceptRevisions: true, clearComments: true, clearProps: true }))
      const res = await fetch(base + '/api/tools/cleanup', { method: 'POST', body: form })
      const body = await res.json() as { ok: boolean; saveNote?: string; doc?: string; path?: string }
      expect(res.status).toBe(200)
      expect(body.ok).toBe(true)
      expect(typeof body.doc).toBe('string')
      expect(Buffer.from(body.doc ?? '', 'base64').length).toBeGreaterThan(10 * 1024 * 1024)
      expect(body.path).toBeUndefined()
      expect(body.saveNote).toContain('下载')
    } finally {
      if (original === undefined) delete process.env.CC_DATA_DIR
      else process.env.CC_DATA_DIR = original
    }
  }, 300000)
})

describe('分块路径（正文 >20MB）', () => {
  test('体检照常解析：例数与问题数正确', () => {
    const buf = recDoc(3, 25 * 1024 * 1024)
    const report = checkRecord(buf, new IssueCollector())
    expect(report.cases).toBe(3)
    expect(report.steps).toBe(3)
    // 第 1 例「实测结果」为空 → 1 条执行列问题
    expect(report.counts.exec).toBe(1)
    expect(report.passed).toBe(false)
  }, 300000)

  test('体检接口端到端可用', async () => {
    const form = new FormData()
    form.append('file', new File([new Uint8Array(recDoc(2, 25 * 1024 * 1024))], '大记录.docx'))
    const res = await fetch(base + '/api/tools/checkup', { method: 'POST', body: form })
    const j = await res.json() as { ok: boolean; report?: { cases: number; counts: { exec: number } } }
    expect(res.status).toBe(200)
    expect(j.ok).toBe(true)
    expect(j.report?.cases).toBe(2)
    expect(j.report?.counts.exec).toBe(1)
  }, 300000)
})

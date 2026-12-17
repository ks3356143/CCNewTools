import { describe, test, expect, beforeAll } from 'bun:test'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildDocxBuffer, type Cell } from './helpers/ooxml.ts'
import { handle } from '../src/server/app.ts'
import { IssueCollector, DEFAULT_PARAMS, type GlobalParams } from '../src/core/domain.ts'
import { checkRecord } from '../src/core/tools/checkup.ts'

/** M14 大文档与上限边界（发版后补验）：2000 例拒绝 / 64MB 产物上限 / >20MB 分块路径体检 */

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

const server = Bun.serve({ port: 0, fetch: handle })
const base = server.url.toString().replace(/\/$/, '')

async function postSpec2rec(buf: Buffer): Promise<{ status: number; body: { ok: boolean; error?: string; stats?: { cases: number } } }> {
  const form = new FormData()
  form.append('file', new File([new Uint8Array(buf)], '大说明.docx'))
  form.append('params', JSON.stringify(PARAMS))
  const res = await fetch(base + '/api/tools/spec2rec', { method: 'POST', body: form })
  return { status: res.status, body: await res.json() as { ok: boolean; error?: string; stats?: { cases: number } } }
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

describe('产物大小上限', () => {
  test('产物超 64MB → 400 并点名上限（填充正文把产物撑大，渲染本身很轻）', async () => {
    // 88MB 伪随机文本 → 产物 zip ≈ 66MB（62 字符表约 5.95 bit/字符，压完仍超 64MB）
    const r = await postSpec2rec(specDoc(2, 88 * 1024 * 1024))
    expect(r.status).toBe(400)
    expect(r.body.ok).toBe(false)
    expect(r.body.error).toContain('64MB')
  }, 600000)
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

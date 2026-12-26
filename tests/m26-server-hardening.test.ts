import { describe, test, expect, beforeAll } from 'bun:test'
import { mkdtempSync, existsSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildDocxBuffer, itemTable, DESC, METHOD } from './helpers/ooxml.ts'
import { handle } from '../src/server/app.ts'
import { readProjectSource } from '../src/server/projects.ts'

/**
 * M26 服务层复查（2026-12-26 全项目整理）：
 * ① 请求里带来的项目 hash 拿去拼落盘路径前必须判合法（否则能把产物写到数据目录之外）；
 * ② 记录因超限被跳过时，测试说明照常可下载；
 * ③ 项目文件先写临时文件再改名，目录里不留 .tmp；
 * ④ readProjectSource 按类型取源副本。
 */

let dataDir = ''
beforeAll(() => {
  dataDir = mkdtempSync(join(tmpdir(), 'cc-m26-'))
  process.env.CC_DATA_DIR = dataDir
})

const base = Bun.serve({ port: 0, fetch: handle }).url.toString().replace(/\/$/, '')

function sampleDocx(): Buffer {
  return buildDocxBuffer({
    content: [
      { kind: 'p', para: { text: '测试项及方法', heading: 2, numId: 1, ilvl: 1 } },
      { kind: 'p', para: { text: '功能测试', heading: 4, numId: 1, ilvl: 3 } },
      {
        kind: 'tbl',
        rows: itemTable('某测试项', 'XQ_A_B', [
          [DESC, '1.用例一（XQ_A_B001）\n用例一综述。'],
          [METHOD, '1.用例一（XQ_A_B001）\n1）打开界面，查看显示是否正确；']
        ])
      }
    ]
  })
}

async function parse(name: string, buf: Buffer): Promise<any> {
  const form = new FormData()
  form.append('file', new File([new Uint8Array(buf)], name))
  return (await fetch(base + '/api/parse', { method: 'POST', body: form })).json()
}

const PARAMS = {
  configName: '测试配置项', init: '外接设备正常', constraint: '环境正常',
  designer: '设计甲', testTime: '2026-11-12', tester: '测试甲', monitor: '监测乙'
}

describe('M26 项目标识校验（防落盘路径穿越）', () => {
  test('生成：hash 带 .. 的请求 400，数据目录外不产生任何文件', async () => {
    const res = await fetch(base + '/api/generate', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ outline: { name: 'x', hash: '../../m26escX' }, cases: [], params: PARAMS })
    })
    expect(res.status).toBe(400)
    expect((await res.json()).error).toContain('项目标识无效')
    expect(existsSync(join(dataDir, '..', 'm26escX'))).toBe(false)
    expect(existsSync(join(dataDir, '生成'))).toBe(false)
  })

  test('生成：12 位但不是十六进制的 hash 也 400', async () => {
    const res = await fetch(base + '/api/generate', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ outline: { name: 'x', hash: 'ZZZZZZZZZZZZ' }, cases: [], params: PARAMS })
    })
    expect(res.status).toBe(400)
  })

  test('追踪生成：同样 400，数据目录外不产生任何文件', async () => {
    const res = await fetch(base + '/api/trace/generate', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ traceType: 'report', rows: [{ cells: ['x'], span: [1] }], primary: { name: 'x', hash: '../../m26escX' } })
    })
    expect(res.status).toBe(400)
    expect((await res.json()).error).toContain('项目标识无效')
    expect(existsSync(join(dataDir, '..', 'm26escX'))).toBe(false)
  })

  test('合法 hash 照常落盘（回归）', async () => {
    const first = await parse('测试大纲A.docx', sampleDocx())
    const res = await fetch(base + '/api/generate', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ outline: first.outline, cases: first.cases, params: PARAMS })
    })
    const data = await res.json()
    expect(data.ok).toBe(true)
    expect(data.files).toHaveLength(2)
    expect(data.files[0].path).toContain(join('生成', first.outline.hash.slice(0, 12)))
  })
})

describe('M26 记录被跳过时测试说明照常可下载', () => {
  test('>2000 例：recSkipped=true，spec 仍带 base64，rec 不带', async () => {
    const first = await parse('测试大纲B.docx', sampleDocx())
    const many = Array.from({ length: 2001 }, (_, i) => ({ ...first.cases[0], caseId: 'YL_A_B_' + String(i).padStart(4, '0') }))
    const res = await fetch(base + '/api/generate', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ outline: first.outline, cases: many, params: PARAMS })
    })
    const data = await res.json()
    expect(data.ok).toBe(true)
    expect(data.recSkipped).toBe(true)
    expect(typeof data.spec).toBe('string')
    expect(data.rec).toBeUndefined()
    expect(data.files).toHaveLength(1)
    expect(data.files[0].name).toBe('测试说明-生成.docx')
  })
})

describe('M26 项目文件写入', () => {
  test('建档与保存编辑后目录里只有 项目.json 与源副本，没有 .tmp', async () => {
    const first = await parse('测试大纲C.docx', sampleDocx())
    const id = first.outline.hash.slice(0, 12)
    const res = await fetch(base + '/api/edits', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ outline: first.outline, cases: first.cases, progress: { reviewed: 1, suspects: 0 } })
    })
    expect((await res.json()).ok).toBe(true)
    expect(readdirSync(join(dataDir, '项目', id)).sort()).toEqual(['大纲.docx', '项目.json'].sort())
  })

  test('readProjectSource：类型不符或 id 非法 → null', async () => {
    const first = await parse('测试大纲D.docx', sampleDocx())
    const src = readProjectSource(first.outline.hash, 'outline')
    expect(src !== null && src.meta.name === '测试大纲D.docx' && src.bytes.length > 0).toBe(true)
    expect(readProjectSource(first.outline.hash, 'record')).toBeNull()
    expect(readProjectSource('../../etc/passwd', 'outline')).toBeNull()
  })
})

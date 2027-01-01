import { describe, test, expect, beforeAll } from 'bun:test'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { zipSync, strToU8 } from 'fflate'
import { buildDocxBuffer, itemTable, DESC, METHOD } from './helpers/ooxml.ts'
import { handle } from '../src/server/app.ts'

/** M4 服务层集成测试：parse → edits → 恢复 → generate（数据目录指向临时目录） */

beforeAll(() => {
  process.env.CC_DATA_DIR = mkdtempSync(join(tmpdir(), 'cc-m4-'))
})

function start(): string {
  const server = Bun.serve({ port: 0, fetch: handle })
  return server.url.toString().replace(/\/$/, '')
}

const URL0 = start()

function sampleDocx(): Buffer {
  return buildDocxBuffer({
    content: [
      { kind: 'p', para: { text: '测试项及方法', heading: 2, numId: 1, ilvl: 1 } },
      { kind: 'p', para: { text: '功能测试', heading: 4, numId: 1, ilvl: 3 } },
      {
        kind: 'tbl',
        rows: itemTable('某测试项', 'XQ_A_B', [
          [DESC, '1.用例一（XQ_A_B001）\n用例一综述。\n2.用例二（XQ_A_B002）\n用例二综述。'],
          [METHOD, '1.用例一（XQ_A_B001）\n1）打开界面，查看显示是否正确；\n2.用例二（XQ_A_B002）\n1）执行操作，查看结果是否正确；']
        ])
      }
    ]
  })
}

/** 另一份内容不同的合成大纲（09 内容寻址：换名不换内容是同一项目，隔离必须换内容） */
function otherDocx(): Buffer {
  return buildDocxBuffer({
    content: [
      { kind: 'p', para: { text: '测试项及方法', heading: 2, numId: 1, ilvl: 1 } },
      { kind: 'p', para: { text: '功能测试', heading: 4, numId: 1, ilvl: 3 } },
      {
        kind: 'tbl',
        rows: itemTable('另一测试项', 'XQ_C_D', [
          [DESC, '1.用例三（XQ_C_D001）\n用例三综述。'],
          [METHOD, '1.用例三（XQ_C_D001）\n1）打开界面，查看显示是否正确；']
        ])
      }
    ]
  })
}

async function parse(name: string, buf: Buffer): Promise<any> {
  const form = new FormData()
  form.append('file', new File([new Uint8Array(buf)], name))
  const res = await fetch(URL0 + '/api/parse', { method: 'POST', body: form })
  return res.json()
}

describe('M4 /api/parse', () => {
  test('解析合成大纲：统计、问题清单、用例数据、默认参数', async () => {
    const data = await parse('测试大纲A.docx', sampleDocx())
    expect(data.ok).toBe(true)
    expect(data.outline.name).toBe('测试大纲A.docx')
    expect(data.outline.hash).toMatch(/^[0-9a-f]{40}$/)
    expect(data.stats).toEqual({ items: 1, cases: 2, steps: 2 })
    expect(data.cases.map((c: any) => c.caseId)).toEqual(['YL_A_B_001', 'YL_A_B_002'])
    expect(data.cases[0].summary).toBe('用例一综述。')
    expect(data.params.designer).toBe('XX')
    expect(data.theme).toBe('light')
  })

  test('非 docx 上传 → 400 带原因（06 导入错误）', async () => {
    const form = new FormData()
    form.append('file', new File([new Uint8Array([1, 2, 3, 4])], 'x.docx'))
    const res = await fetch(URL0 + '/api/parse', { method: 'POST', body: form })
    const data = await res.json()
    expect(res.status).toBe(400)
    expect(data.ok).toBe(false)
    expect(data.error).toContain('docx')
  })

  test('正文超 100MB → 400 带实际大小（v1.2.0 大文档口径：上限 100MB，走分块前检查）', async () => {
    // 重复段落把正文撑过 100MB；重复文本压缩率高，zip 本身远小于 200MB——
    // 结构必须完整（有 w:document/w:body）：v1.2.0 起 20~100MB 是合法区间，超限检查在分块解析之前
    const big = '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>'
      + '<w:p><w:r><w:t>x</w:t></w:r></w:p>'.repeat(3300000)
      + '</w:body></w:document>'
    const zip = zipSync({ 'word/document.xml': strToU8(big) })
    expect(zip.length).toBeLessThan(200 * 1024 * 1024)
    const form = new FormData()
    form.append('file', new File([zip], '超大正文.docx'))
    const res = await fetch(URL0 + '/api/parse', { method: 'POST', body: form })
    const data = await res.json()
    expect(res.status).toBe(400)
    expect(data.error).toContain('文档正文')
    expect(data.error).toContain('100MB')
  })
})

describe('M4 编辑持久化（05）', () => {
  test('保存编辑 → 重新解析自动恢复（改过的步骤文本、已核对、排除）', async () => {
    const first = await parse('测试大纲A.docx', sampleDocx())
    const cases = first.cases
    cases[0].steps[0].action = '手工改过的操作步骤。'
    cases[0].steps[0].expect = '手工改过的期望。'
    cases[0].reviewed = true
    cases[1].excluded = true
    const saveRes = await fetch(URL0 + '/api/edits', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ outline: first.outline, cases: cases })
    })
    expect((await saveRes.json()).ok).toBe(true)

    const second = await parse('测试大纲A.docx', sampleDocx())
    expect(second.restored.cases).toBeGreaterThanOrEqual(1)
    expect(second.cases[0].steps[0].action).toBe('手工改过的操作步骤。')
    expect(second.cases[0].steps[0].expect).toBe('手工改过的期望。')
    expect(second.cases[0].reviewed).toBe(true)
    expect(second.cases[1].excluded).toBe(true)
  })

  test('另一份大纲的编辑记录互不影响（05 影响域隔离）', async () => {
    // 09 内容寻址：同内容换名 = 同一项目，编辑随内容共享；隔离必须换内容
    const data = await parse('测试大纲B.docx', otherDocx())
    expect(data.restored.cases).toBe(0)
    expect(data.cases[0].steps[0].action).not.toBe('手工改过的操作步骤。')
  })

  test('撞号用例（同 caseId 多次出现）的编辑按出现顺序恢复，不互相覆盖（2026-10-10 实测串扰 bug）', async () => {
    // 2大纲变种形态：两容器完全复制 → 两个不同测试项同 itemItemId，"每测试项内重编号"生成相同 YL 号
    const dupDocx = buildDocxBuffer({
      content: [
        { kind: 'p', para: { text: '测试项及方法', heading: 2, numId: 1, ilvl: 1 } },
        { kind: 'p', para: { text: '功能测试', heading: 4, numId: 1, ilvl: 3 } },
        { kind: 'tbl', rows: itemTable('撞号测试项一', 'XQ_DUP_E', [
          [DESC, '1.撞号用例甲（XQ_DUP_E001）\n甲综述。'],
          [METHOD, '1.撞号用例甲（XQ_DUP_E001）\n1）执行甲操作，查看结果是否正确；']
        ]) },
        { kind: 'tbl', rows: itemTable('撞号测试项二', 'XQ_DUP_E', [
          [DESC, '1.撞号用例乙（XQ_DUP_E001）\n乙综述。'],
          [METHOD, '1.撞号用例乙（XQ_DUP_E001）\n1）执行乙操作，查看结果是否正确；']
        ]) }
      ]
    })
    const first = await parse('撞号大纲.docx', dupDocx)
    // 撞号形态成立：两个测试项各自生成 YL_DUP_E_001（轮 15 定稿：标识写重复照原样生成）
    expect(first.cases.length).toBe(2)
    expect(first.cases[0].caseId).toBe(first.cases[1].caseId)
    first.cases[0].excluded = true
    first.cases[1].reviewed = true
    await fetch(URL0 + '/api/edits', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ outline: first.outline, cases: first.cases }) })

    const second = await parse('撞号大纲.docx', dupDocx)
    // 按出现顺序一一配对：第 1 实例恢复排除、第 2 实例恢复已核对——互不串扰
    expect(second.cases[0].excluded).toBe(true)
    expect(second.cases[0].reviewed).toBe(false)
    expect(second.cases[1].reviewed).toBe(true)
    expect(second.cases[1].excluded).toBe(false)
  })

  test('用户手动新增的步骤重开后保留（超出解析数的存档步骤不丢）', async () => {
    const first = await parse('测试大纲A.docx', sampleDocx())
    const cases = first.cases
    cases[0].steps.push({ no: 3, action: '手动新增的步骤甲。', expect: '手动新增的期望甲。' })
    cases[0].steps.push({ no: 4, action: '手动新增的步骤乙。', expect: '手动新增的期望乙。' })
    const saved = await fetch(URL0 + '/api/edits', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ outline: first.outline, cases: cases }) })
    expect(saved.status).toBe(200)
    const second = await parse('测试大纲A.docx', sampleDocx())
    expect(second.cases[0].steps.length).toBe(3)
    expect(second.cases[0].steps[1].action).toBe('手动新增的步骤甲。')
    expect(second.cases[0].steps[2].action).toBe('手动新增的步骤乙。')
    expect(second.cases[0].steps[2].result).toBe('通过')
    expect(second.cases[0].steps[2].actual).toBe('')
  })

  test('损坏的项目存档 JSON → 按无项目处理，解析不受影响（06）', async () => {
    // 2026-10-01 检查修正：原测试写旧 数据/编辑记录/ 路径，但 F8 后已无代码读那里——
    // 测试变成空转。现在写真正的消费方路径 项目/<id>/项目.json
    const { createHash } = await import('node:crypto')
    const hash = createHash('sha1').update(new Uint8Array(sampleDocx())).digest('hex')
    const projDir = join(process.env.CC_DATA_DIR!, '项目', hash.slice(0, 12))
    mkdirSync(projDir, { recursive: true })
    writeFileSync(join(projDir, '项目.json'), '{损坏的JSON')
    const data = await parse('测试大纲A.docx', sampleDocx())
    expect(data.ok).toBe(true)
    expect(data.cases.length).toBe(2)
    expect(data.restored.cases).toBe(0)
  })
})

describe('M4 /api/generate', () => {
  const PARAMS = {
    configName: '测试配置项', init: '外接设备正常', constraint: '环境正常',
    designer: '设计甲', testTime: '2026-11-12', tester: '测试甲', monitor: '监测乙'
  }

  test('必填人员为空 → 400 且不渲染（服务端兜底，任何客户端都拦得住）', async () => {
    const first = await parse('测试大纲A.docx', sampleDocx())
    for (const params of [undefined, { ...PARAMS, tester: '  ' }, { ...PARAMS, monitor: '' }]) {
      const res = await fetch(URL0 + '/api/generate', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ outline: first.outline, cases: first.cases, params })
      })
      expect(res.status).toBe(400)
      const data = await res.json()
      expect(data.ok).toBe(false)
      expect(data.error).toContain('测试人员与监测人员')
    }
  })

  test('生成 >500 例自动分批渲染：产物落盘 + files 响应（10-大文档处理 5.3，v1.3.0）', async () => {
    const first = await parse('测试大纲A.docx', sampleDocx())
    const many = Array.from({ length: 501 }, (_, i) => ({ ...first.cases[0], caseId: 'YL_A_B_' + String(i).padStart(3, '0') }))
    const res = await fetch(URL0 + '/api/generate', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ outline: first.outline, cases: many, params: PARAMS })
    })
    const data = await res.json()
    expect(data.ok).toBe(true)
    expect(data.files).toHaveLength(2)
    expect(data.files[0].name).toBe('测试说明-生成.docx')
    expect(data.files[0].path).toContain(join('生成', first.outline.hash.slice(0, 12)))
    // 落盘文件真实存在且为有效 zip
    const disk = readFileSync(data.files[0].path)
    expect(disk.subarray(0, 2).toString()).toBe('PK')
    // ≤10MB 保留 base64 下载双轨
    expect(typeof data.spec).toBe('string')
    expect(typeof data.rec).toBe('string')
  })

  test('生成两份 docx（base64），排除的用例不生成；文档人员取提交的全局参数（覆盖解析时快照）', async () => {
    const first = await parse('测试大纲A.docx', sampleDocx())
    // 解析时设置里没有人员，用例行是空快照；生成时提交的参数必须写进文档
    expect(first.cases[0].tester).toBe('')
    const cases = first.cases.map((c: any) => ({ ...c, excluded: c.caseId === 'YL_A_B_002' }))
    const res = await fetch(URL0 + '/api/generate', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ outline: first.outline, cases: cases, params: PARAMS })
    })
    const data = await res.json()
    expect(data.ok).toBe(true)
    expect(data.specName).toBe('测试说明-生成.docx')

    const spec = Buffer.from(data.spec, 'base64')
    expect(spec.subarray(0, 2).toString()).toBe('PK')
    // 只含用例一：写入 zip 临时文件后文本检查
    const tmpZip = join(process.env.CC_DATA_DIR!, 'gen-spec.docx')
    writeFileSync(tmpZip, spec)
    const xml = new (require('pizzip').default)(readFileSync(tmpZip)).file('word/document.xml').asText()
    expect(xml).toContain('YL_A_B_001')
    expect(xml).not.toContain('YL_A_B_002')
    // 人员只出现在测试记录模板：提交的全局参数必须覆盖解析时的空快照
    const tmpRec = join(process.env.CC_DATA_DIR!, 'gen-rec.docx')
    writeFileSync(tmpRec, Buffer.from(data.rec, 'base64'))
    const xmlRec = new (require('pizzip').default)(readFileSync(tmpRec)).file('word/document.xml').asText()
    expect(xmlRec).toContain('测试甲')
    expect(xmlRec).toContain('监测乙')
  })
})

describe('M4 请求边界', () => {
  test('畸形 JSON 请求体 → 400 而不是 500', async () => {
    const res = await fetch(URL0 + '/api/settings', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{broken'
    })
    expect(res.status).toBe(400)
    const r = await res.json()
    expect(r.ok).toBe(false)
  })

  test('未知接口 → 404', async () => {
    const res = await fetch(URL0 + '/api/nope')
    expect(res.status).toBe(404)
  })
})

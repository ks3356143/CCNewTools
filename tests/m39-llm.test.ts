import { describe, test, expect, beforeAll } from 'bun:test'
import { mkdtempSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import PizZip from 'pizzip'
import { buildDocxBuffer, recordTable, DESC, METHOD, type Cell, type DocSpec } from './helpers/ooxml.ts'
import { handle } from '../src/server/app.ts'
import { assertInternalUrl, cleanPolish, polishMessages, condenseMessages, cleanMetric, metricMessages, LEN_MAX } from '../src/server/api/llm.ts'
import type { ConfEvidence } from '../src/core/report/build.ts'

/** M39 内网大模型（只服务需求符合性列3 / 列4 生成）：地址校验、输出清理、配置（多条可切换）与模型列表接口、逐行生成与回退 */

const DATA = mkdtempSync(join(tmpdir(), 'cc-m39-'))
beforeAll(() => {
  process.env.CC_DATA_DIR = DATA
})

/** 报告模板是涉密派生件、不入库（.gitignore）：干净克隆（CI）缺文件时跳过依赖它的测试 */
const HAS_REPORT_TPL = existsSync(join(import.meta.dir, '../模板/报告模板.docx'))

interface JsonResult { status: number; body: any }

async function postJson(base: string, path: string, body: unknown): Promise<JsonResult> {
  const res = await fetch(base + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body)
  })
  return { status: res.status, body: (await res.json()) as any }
}

describe('M39 地址校验：只允许内网', () => {
  test('环回 / 私网地址通过', async () => {
    expect((await assertInternalUrl('http://127.0.0.1:8000/v1')).href).toBe('http://127.0.0.1:8000/v1')
    for (const u of ['http://10.1.2.3:8000/v1', 'http://192.168.1.5/v1', 'http://172.16.0.1/v1', 'http://172.31.255.1/v1', 'http://localhost:1234/v1']) {
      expect((await assertInternalUrl(u)).href).toBe(u)
    }
  })

  test('公网地址、非 http 协议、非法地址一律拒绝', async () => {
    for (const u of ['http://8.8.8.8/v1', 'https://1.1.1.1/v1', 'http://172.32.0.1/v1', 'http://192.169.0.1/v1']) {
      await expect(assertInternalUrl(u)).rejects.toThrow(/公网/)
    }
    await expect(assertInternalUrl('ftp://10.0.0.1/v1')).rejects.toThrow(/http/)
    await expect(assertInternalUrl('不是地址')).rejects.toThrow(/格式/)
  })
})

describe('M39 模型输出清理', () => {
  test('剥代码围栏、说明性前缀与整段引号；结论丢了补回', () => {
    expect(cleanPolish('```\n改写后的正文\n```', 'lines')).toBe('改写后的正文\n经过测试，符合需求')
    expect(cleanPolish('改写后的正文。', 'merged')).toBe('改写后的正文；经过测试，符合需求')
    expect(cleanPolish('「甲正确，乙正确」', 'lines')).toBe('甲正确，乙正确\n经过测试，符合需求')
    expect(cleanPolish('测评结果：甲正确，乙正确\n经过测试，符合需求', 'lines')).toBe('甲正确，乙正确\n经过测试，符合需求')
    expect(() => cleanPolish('   ', 'lines')).toThrow()
  })

  test('列3 摘录：剥说明性前缀、引号与「……（详见…）」这类说明', () => {
    expect(cleanMetric('摘录：配置管理功能用于维护远程命令配置。')).toBe('配置管理功能用于维护远程命令配置。')
    expect(cleanMetric('「配置管理功能用于维护远程命令配置。」')).toBe('配置管理功能用于维护远程命令配置。')
    expect(cleanMetric('配置管理功能用于维护远程命令配置。\n……（详见需求规格说明）')).toBe('配置管理功能用于维护远程命令配置。')
    expect(cleanMetric('配置管理功能用于维护远程命令配置，')).toBe('配置管理功能用于维护远程命令配置。')   // 分句处收尾补句号
    expect(() => cleanMetric('被测软件发送BCD星信息发送结（向监控系统发送')).toThrow()   // 截在词中间（括号不配对）丢弃
    expect(() => cleanMetric('  ')).toThrow()
    const m = metricMessages('需求描述原文')
    expect(m[0].content).toContain('摘出其中概括需求的那句话')
    expect(m[0].content).toContain('一般在第一段')
    expect(m[1].content).toContain('需求描述原文')
    // 2026-12-31 用户：列3 大模型初稿里几句重复的话要合并成一句
    expect(m[0].content).toContain('合并成一句')
    expect(m[0].content).toContain('分别用于')
  })

  test('压缩提示词：压到字数上限以内，数值原样保留', () => {
    const m = condenseMessages('很长的一段文字')
    expect(LEN_MAX).toBe(300)
    expect(m[0].content).toContain('压缩到 300 字以内')
    expect(m[0].content).toContain('实测数值必须原样保留')
    expect(m[1].content).toContain('很长的一段文字')
  })

  test('底稿里的接口固定句丢了补回（模型不自觉时由代码兜底），结论与固定句都在则不动', () => {
    const draft = '接口要点\n异常场景下也能正确丢弃或处理\n经过测试，符合需求'
    expect(cleanPolish('接口要点改写', 'lines', draft)).toBe('接口要点改写\n异常场景下也能正确丢弃或处理\n经过测试，符合需求')
    expect(cleanPolish('接口要点改写；异常场景下也能正确丢弃或处理；经过测试，符合需求', 'merged', draft)).toBe('接口要点改写；异常场景下也能正确丢弃或处理；经过测试，符合需求')
    // 模型把固定句放到结论后面：按固定顺序纠正
    expect(cleanPolish('接口要点改写\n经过测试，符合需求\n异常场景下也能正确丢弃或处理', 'lines', draft)).toBe('接口要点改写\n异常场景下也能正确丢弃或处理\n经过测试，符合需求')
    // 底稿没有固定句：模型自己写了这句也剥掉
    expect(cleanPolish('功能要点\n异常场景下也能正确丢弃或处理\n经过测试，符合需求', 'lines')).toBe('功能要点\n经过测试，符合需求')
  })

  test('固定提示词：先对应再精炼；依据大纲测试项表格、首轮记录、回归记录；归纳成需求层面的结论；性能类数值保留；肯定断言、不写编号', () => {
    const sys = polishMessages('指标原文', '底稿原文')[0]
    expect(sys.role).toBe('system')
    for (const t of ['先对应，再精炼', '大纲测试项表格', '首轮测试记录', '回归测试记录', '以测试项描述（子项总结）确定测了哪些方面', '超过 300 字时', '少于 120 字时', '肯定断言', '不得新增或改变任何事实', '不写序号', '经过测试，符合需求',
      '归纳出一段结论', '概括而不是复述', '结论写在需求层面', '用概括说法代替', '底稿里的具体内容同样要概括', '不逐个子项罗列', '把同一方面的多个子项、多个检查项合并成一句', '性能测试、余量测试、强度测试例外', '宁可写短也不补具体对象、参数和检查项']) {
      expect(sys.content).toContain(t)
    }
    // 接口固定句不进提示词（会串到别的行），由 cleanPolish 按底稿兜底
    expect(sys.content).not.toContain('异常场景下也能正确丢弃或处理')
  })

  test('依据材料：大纲测试项表格原文 + 各子项首轮 / 回归记录的期望、实测与判定', () => {
    const ev: ConfEvidence = {
      item: { name: 'CPU余量测试', itemId: 'XQ_AT', typeName: '余量测试', trace: '隐含需求', reqDesc: '--', desc: '测试项描述原文', method: '测试方法原文', criteria: '通过准则原文', trimmed: false },
      cases: [
        { name: 'CPU余量测试', caseId: 'YL_AT_001', expects: ['CPU余量不小于20%'], actuals: ['5次查看余量为91.2%、91.5%'], fail: 1, reg: { expects: ['CPU余量不小于20%'], actuals: ['回归后余量91.9%'], fail: 0 } },
        { name: '内存余量测试', caseId: 'YL_AT_002', expects: [], actuals: [], fail: 0 }
      ]
    }
    const m = polishMessages('指标原文', '底稿原文', ev)
    const u = m[1].content
    expect(u).toContain('【大纲测试项表格】')
    expect(u).toContain('测试项：CPU余量测试（标识 XQ_AT，类型 余量测试）')
    expect(u).toContain('追踪关系：隐含需求')
    expect(u).toContain('需求描述：--')
    expect(u).toContain('测试项描述：测试项描述原文')
    expect(u).toContain('测试方法：测试方法原文')
    expect(u).toContain('通过准则：通过准则原文')
    expect(u).toContain('【首轮测试记录】\n子项「CPU余量测试」（YL_AT_001）；期望结果：CPU余量不小于20%；实测结果：5次查看余量为91.2%、91.5%；不通过步骤 1 个')
    expect(u).toContain('子项「内存余量测试」（YL_AT_002）；全部通过')
    expect(u).toContain('【回归测试记录】\n子项「CPU余量测试」（YL_AT_001）；期望结果：CPU余量不小于20%；实测结果：回归后余量91.9%；全部通过')
    expect(u).toContain('【功能性能指标】\n指标原文')
    expect(u).toContain('【测评结果及符合情况（规则版底稿）】\n底稿原文')
    // 没有回归记录就不出这一节
    expect(polishMessages('m', 'd', { ...ev, cases: ev.cases.map(c => ({ ...c, reg: undefined })) })[1].content).not.toContain('【回归测试记录】')
  })
})

/** 假的 OpenAI 兼容服务（127.0.0.1）：/v1/models 要 Bearer sk-test，/v1/chat/completions 按 chatMode 回 */
let chatMode: 'ok' | 'fail' | 'long' | 'long-short' | 'long-fail' | 'long-dropnum' | 'col4-fail' | 'gw504' = 'ok'
/** 假服务按 SSE 流式返回（服务端支持流式） */
let mockStream = false
/** 下一次对话请求回一次 504（网关超时），之后恢复正常 */
let gw504Once = false
/** 假服务每行慢这么久才回（测「停止」用） */
let chatDelayMs = 0
let chatCalls = 0
let lastChat: any = null
/** 假服务收到的全部对话请求（按系统提示词找列3 总结请求用） */
const seenChats: any[] = []
const mock = Bun.serve({
  port: 0,
  hostname: '127.0.0.1',
  async fetch(req) {
    const u = new URL(req.url)
    if (u.pathname.endsWith('/models')) {
      if (req.headers.get('authorization') !== 'Bearer sk-test') return new Response('unauthorized', { status: 401 })
      return Response.json({ data: [{ id: 'qwen-72b' }, { id: 'llama-3' }] })
    }
    if (u.pathname === '/v1/chat/completions' && req.method === 'POST') {
      const b = (await req.json()) as any
      chatCalls++
      lastChat = b
      seenChats.push(b)
      // 列3 请求：摘录（系统提示词带「摘出」）或空描述的总结（带「总结出」）
      const sys = String(b.messages?.[0]?.content ?? '')
      const col3 = sys.includes('摘出') || sys.includes('总结出')
      if (chatDelayMs > 0) await Bun.sleep(chatDelayMs)
      if (chatMode === 'fail') return new Response('boom', { status: 500 })
      if (chatMode === 'gw504') return new Response('<html><head><title>504 Gateway Time-out</title></head></html>', { status: 504 })
      if (gw504Once) { gw504Once = false; return new Response('<html><head><title>504 Gateway Time-out</title></head></html>', { status: 504 }) }
      if (chatMode === 'col4-fail' && !col3) return new Response('boom', { status: 500 })
      if (chatMode === 'long') return Response.json({ choices: [{ message: { content: '长'.repeat(5000) } }] })
      const draft = String(b.messages?.[1]?.content ?? '')
      if (chatMode.startsWith('long-')) {
        // 第一遍给一段超长文字（含实测值 0.5s），第二遍（压缩请求）按 chatMode 回
        if (!sys.includes('压缩')) {
          return Response.json({ choices: [{ message: { content: '长'.repeat(400) + '，响应时间0.5s；经过测试，符合需求' } }] })
        }
        if (chatMode === 'long-fail') return new Response('boom', { status: 500 })
        if (chatMode === 'long-dropnum') return Response.json({ choices: [{ message: { content: '压缩后要点；经过测试，符合需求' } }] })
        return Response.json({ choices: [{ message: { content: '压缩后要点，响应时间0.5s；经过测试，符合需求' } }] })
      }
      const reply = sys.includes('摘出') ? '摘出的概括句。'
        : sys.includes('总结出') ? '总结出的指标。'
          : '模型改写：' + (draft.includes('项乙') ? '项乙要点' : '项丁要点') + '；经过测试，符合需求'
      if (!mockStream) return Response.json({ choices: [{ message: { content: reply } }] })
      // 流式：分两块吐出，第二块带 finish_reason 与用量，最后 [DONE]
      const enc = new TextEncoder()
      const sse = (o: unknown): Uint8Array => enc.encode('data: ' + JSON.stringify(o) + '\n\n')
      return new Response(new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(sse({ choices: [{ delta: { content: reply.slice(0, 3) } }] }))
          c.enqueue(sse({ choices: [{ delta: { content: reply.slice(3) }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 5 } }))
          c.enqueue(enc.encode('data: [DONE]\n\n'))
          c.close()
        }
      }), { headers: { 'content-type': 'text/event-stream' } })
    }
    return new Response('not found', { status: 404 })
  }
})
const MOCK = 'http://127.0.0.1:' + mock.port + '/v1'

describe('M39 配置与模型列表接口（不依赖报告模板）', () => {
  const server = Bun.serve({ port: 0, fetch: handle })
  const base = server.url.toString().replace(/\/$/, '')
  const post = (path: string, body: unknown): Promise<JsonResult> => postJson(base, path, body)

  test('新机器自带三套内置配置（当前是第一条）；公网地址不能保存', async () => {
    const r = await (await fetch(base + '/api/llm/config')).json() as any
    expect(r.ok).toBe(true)
    expect(r.active).toBe(1)
    expect(r.profiles.map((p: any) => p.preset)).toEqual([true, true, true])
    expect(r.profiles.map((p: any) => p.baseUrl)).toEqual(['http://192.168.0.63:11434/v1', 'http://192.168.0.63:8090/v1', 'http://192.168.0.63:8000/v1'])
    const pub = await post('/api/llm/config', { baseUrl: 'http://8.8.8.8/v1', apiKey: 'k', model: 'm' })
    expect(pub.status).toBe(400)
    expect(pub.body.error).toMatch(/公网/)
    expect((await post('/api/llm/config', { baseUrl: '', apiKey: 'k', model: 'm' })).status).toBe(400)
    expect((await post('/api/llm/config', '{不是 JSON')).status).toBe(400)
  })

  test('保存自己的配置并切换：密钥不回前端；更新时留空沿用这一条的密钥；切换只改当前项', async () => {
    const two = MOCK.replace('/v1', '/v2')
    const a = await post('/api/llm/config', { baseUrl: MOCK + '/', apiKey: 'sk-test', model: 'qwen-72b' })
    expect(a.status).toBe(200)
    expect(a.body.active).toBe(101)
    expect(a.body.profiles.filter((p: any) => !p.preset)).toEqual([{ id: 101, baseUrl: MOCK, model: 'qwen-72b', hasKey: true, preset: false }])
    const b = await post('/api/llm/config', { baseUrl: two, apiKey: 'sk-two', model: 'llama-3' })
    expect(b.body.active).toBe(102)
    expect(b.body.profiles.filter((p: any) => !p.preset).map((p: any) => p.id)).toEqual([101, 102])
    const text = await (await fetch(base + '/api/llm/config')).text()
    expect(text).not.toContain('sk-test')
    expect(text).not.toContain('sk-two')
    const keys = (): string[] => JSON.parse(readFileSync(join(DATA, '大模型配置.json'), 'utf8')).profiles.filter((p: any) => p.id >= 101).map((p: any) => p.apiKey)
    expect(keys()).toEqual(['sk-test', 'sk-two'])
    // 更新第二条：密钥留空沿用这一条的
    const keep = await post('/api/llm/config', { id: 102, baseUrl: two, apiKey: '', model: 'llama-3.1' })
    expect(keep.body.active).toBe(102)
    expect(keep.body.profiles.find((p: any) => p.id === 102)).toEqual({ id: 102, baseUrl: two, model: 'llama-3.1', hasKey: true, preset: false })
    expect(keys()).toEqual(['sk-test', 'sk-two'])
    // 切换到第一条：当前项变、清单和密钥不变；不存在的 id 拒绝
    const act = await post('/api/llm/config/activate', { id: 101 })
    expect(act.body.active).toBe(101)
    expect(act.body.profiles.filter((p: any) => !p.preset).map((p: any) => p.id)).toEqual([101, 102])
    expect(keys()).toEqual(['sk-test', 'sk-two'])
    expect((await post('/api/llm/config/activate', { id: 99 })).status).toBe(400)
  })

  test('获取模型：密钥错报错；留空用当前配置的；表单地址不是当前配置时不带已保存的密钥；公网地址拒绝', async () => {
    const wrong = await post('/api/llm/models', { baseUrl: MOCK, apiKey: 'wrong' })
    expect(wrong.status).toBe(400)
    expect(wrong.body.error).toMatch(/获取模型失败.*401/)
    const ok = await post('/api/llm/models', {})
    expect(ok.body).toEqual({ ok: true, models: ['qwen-72b', 'llama-3'] })
    // 当前配置是第一条；表单填的是另一条地址且没填密钥：不能把第一条的密钥发过去
    const two = MOCK.replace('/v1', '/v2')
    expect((await post('/api/llm/models', { baseUrl: two, apiKey: '' })).body.error).toMatch(/获取模型失败.*401/)
    expect((await post('/api/llm/models', { baseUrl: two, apiKey: 'sk-test' })).body.ok).toBe(true)
    expect((await post('/api/llm/models', { baseUrl: 'http://8.8.8.8/v1' })).body.error).toMatch(/公网/)
  })

  test('旧版单条配置自动当作用户的第一条（内置三套仍在）', async () => {
    writeFileSync(join(DATA, '大模型配置.json'), JSON.stringify({ baseUrl: MOCK, apiKey: 'sk-test', model: 'qwen-72b' }), 'utf8')
    const r = await (await fetch(base + '/api/llm/config')).json() as any
    expect(r.active).toBe(101)
    expect(r.profiles.find((p: any) => p.id === 101)).toEqual({ id: 101, baseUrl: MOCK, model: 'qwen-72b', hasKey: true, preset: false })
    expect(r.profiles.filter((p: any) => p.preset).length).toBe(3)
    expect((await post('/api/llm/models', {})).body.ok).toBe(true)
  })

  test('内置配置：地址和密钥固定（改了也不生效、不落盘），只记模型；可切换', async () => {
    const save = await post('/api/llm/config', { id: 2, baseUrl: 'http://example.com/v1', apiKey: 'sk-x', model: 'qwen-72b' })
    expect(save.status).toBe(200)
    expect(save.body.active).toBe(2)
    expect(save.body.profiles.find((p: any) => p.id === 2)).toEqual({ id: 2, baseUrl: 'http://192.168.0.63:8090/v1', model: 'qwen-72b', hasKey: true, preset: true })
    const file = JSON.parse(readFileSync(join(DATA, '大模型配置.json'), 'utf8'))
    expect(file.profiles.filter((p: any) => p.id === 2)).toEqual([{ id: 2, baseUrl: '', apiKey: '', model: 'qwen-72b' }])
    const text = await (await fetch(base + '/api/llm/config')).text()
    expect(text).not.toContain('sk-x')
    const act = await post('/api/llm/config/activate', { id: 1 })
    expect(act.body.active).toBe(1)
    expect(act.body.profiles.find((p: any) => p.id === 2).model).toBe('qwen-72b')
  })

  test('生成列4：编辑标识非法 400；合法但无缓存 409', async () => {
    expect((await post('/api/report/llm', { editKey: 'nope' })).status).toBe(400)
    expect((await post('/api/report/llm', { editKey: '0'.repeat(12) + '-' + '1'.repeat(12) })).status).toBe(400)
  })

})

function itemTableRows(name: string, itemId: string): Cell[][] {
  return [
    [{ text: '测试项名称' }, { text: name }, { text: '测试项标识' }, { text: itemId }, { text: '优先级' }, { text: '高' }],
    [{ text: '追踪关系' }, { text: '《某需求规格说明》3.2 ' + name }],
    [{ text: '需求描述' }, { text: name + '需求描述原文。' }],
    [DESC, '1.用例（' + itemId + '001）\n用例综述。'],
    [METHOD, '1.用例（' + itemId + '001）\n1）执行操作，查看结果是否正确；']
  ]
}
/** 大纲：项乙（功能测试，有记录）+ 项丁（性能测试，无记录 → 未测试） */
const OUTLINE = buildDocxBuffer({
  content: [
    { kind: 'p', para: { text: '测试项及方法', heading: 2, numId: 1, ilvl: 1 } },
    { kind: 'p', para: { text: '功能测试', heading: 4, numId: 1, ilvl: 3 } },
    { kind: 'tbl', rows: itemTableRows('项乙', 'XQ_B') },
    { kind: 'p', para: { text: '性能测试', heading: 4, numId: 1, ilvl: 3 } },
    { kind: 'tbl', rows: itemTableRows('项丁', 'XQ_D') }
  ]
} as DocSpec)
const RECORD = buildDocxBuffer({
  content: [
    { kind: 'p', para: { text: '测试记录', heading: 1 } },
    recordTable({ caseId: 'YL_B_001', caseName: '用例乙', traceItemId: 'XQ_B', results: ['通过'], expects: '期望文字乙', traceName: '项乙' })
  ]
})

/** 回归记录：同一用例回归后通过（首轮记录在上面的 RECORD 里是通过，这里换一份不通过的做首轮） */
const REG = buildDocxBuffer({
  content: [
    { kind: 'p', para: { text: '测试记录', heading: 1 } },
    recordTable({ caseId: 'YL_B_001', caseName: '用例乙', traceItemId: 'XQ_B', results: ['通过'], expects: '回归期望文字', traceName: '项乙' })
  ]
})
const FIRST_FAIL = buildDocxBuffer({
  content: [
    { kind: 'p', para: { text: '测试记录', heading: 1 } },
    recordTable({ caseId: 'YL_B_001', caseName: '用例乙', traceItemId: 'XQ_B', results: ['未通过'], expects: '期望文字乙', traceName: '项乙' })
  ]
})

/** 大纲（项乙的需求描述很长：第一段是概括句，后面是处理流程）：列3 会被规则精简 → 大模型要摘出概括句 */
const OUTLINE_LONG = buildDocxBuffer({
  content: [
    { kind: 'p', para: { text: '测试项及方法', heading: 2, numId: 1, ilvl: 1 } },
    { kind: 'p', para: { text: '功能测试', heading: 4, numId: 1, ilvl: 3 } },
    {
      kind: 'tbl',
      rows: [
        [{ text: '测试项名称' }, { text: '项乙' }, { text: '测试项标识' }, { text: 'XQ_B' }, { text: '优先级' }, { text: '高' }],
        [{ text: '追踪关系' }, { text: '《某需求规格说明》3.2 项乙' }],
        [{ text: '需求描述' }, { text: '配置管理功能用于对远程命令配置进行新增、修改、删除和查询。处理流程如下：首先用户登录系统，然后进入配置管理界面，随后系统加载配置列表，最后用户执行操作并保存。'.repeat(4) }],
        [DESC, '1.用例（XQ_B001）\n用例综述。'],
        [METHOD, '1.用例（XQ_B001）\n1）执行操作，查看结果是否正确；']
      ] as Cell[][]
    },
    { kind: 'p', para: { text: '性能测试', heading: 4, numId: 1, ilvl: 3 } },
    { kind: 'tbl', rows: itemTableRows('项丁', 'XQ_D') }
  ]
} as DocSpec)

/** 大纲（项乙的需求描述写「/」、追踪关系隐含需求）：列3 规则版取子项内容的小结，大模型按子项内容总结出指标 */
const OUTLINE_SLASH = buildDocxBuffer({
  content: [
    { kind: 'p', para: { text: '测试项及方法', heading: 2, numId: 1, ilvl: 1 } },
    { kind: 'p', para: { text: '功能测试', heading: 4, numId: 1, ilvl: 3 } },
    {
      kind: 'tbl',
      rows: [
        [{ text: '测试项名称' }, { text: '项乙' }, { text: '测试项标识' }, { text: 'XQ_B' }, { text: '优先级' }, { text: '高' }],
        [{ text: '追踪关系' }, { text: '隐含需求' }],
        [{ text: '需求描述' }, { text: '/' }],
        [DESC, '1.用例乙（XQ_B001）\n验证配置文件数据的完整性和格式正确性。'],
        [METHOD, '1.用例乙（XQ_B001）\n1）执行操作，查看结果是否正确；']
      ] as Cell[][]
    }
  ]
} as DocSpec)

describe.skipIf(!HAS_REPORT_TPL)('M39 大模型生成列3 / 列4（需报告模板）', () => {
  const server = Bun.serve({ port: 0, fetch: handle })
  const base = server.url.toString().replace(/\/$/, '')
  const post = (path: string, body: unknown): Promise<JsonResult> => postJson(base, path, body)
  const status = async (jobId: string): Promise<JsonResult> => {
    const res = await fetch(base + '/api/report/llm/status?id=' + encodeURIComponent(jobId))
    return { status: res.status, body: (await res.json()) as any }
  }
  /** 起后台任务并轮询进度到结束，返回 { start, final }（起任务就被拒时 final = 拒绝响应体） */
  async function runJob(editKey: string): Promise<{ start: JsonResult; final: any }> {
    const start = await post('/api/report/llm', { editKey })
    if (!start.body.ok) return { start, final: start.body }
    let final: any = null
    for (let i = 0; i < 400 && final?.finished !== true; i++) {
      final = (await status(start.body.jobId)).body
      if (final.finished !== true) await Bun.sleep(25)
    }
    return { start, final }
  }

  async function gen(outline?: Uint8Array): Promise<any> {
    const fd = new FormData()
    fd.append('outlineFile', new File([new Uint8Array(outline ?? OUTLINE)], 'o.docx'))
    fd.append('recordFile', new File([new Uint8Array(RECORD)], 'r.docx'))
    fd.append('descMode', 'brief')
    fd.append('proofMode', 'lines')
    const res = await fetch(base + '/api/report/generate', { method: 'POST', body: fd })
    return (await res.json()) as any
  }
  function docText(b64: string): string {
    const zip = (PizZip as any)(Buffer.from(b64, 'base64')) as PizZip
    return zip.file('word/document.xml')!.asText().replace(/<[^>]+>/g, '')
  }
  const editsOf = (editKey: string): any => JSON.parse(readFileSync(join(DATA, '项目', editKey.slice(0, 12), '报告编辑.json'), 'utf8')).sets[editKey]

  test('未配置模型时拒绝生成', async () => {
    await post('/api/llm/config', { baseUrl: MOCK, apiKey: 'sk-test', model: '' })
    const g = await gen()
    const r = await post('/api/report/llm', { editKey: g.editKey })
    expect(r.status).toBe(400)
    expect(r.body.error).toMatch(/获取模型/)
    await post('/api/llm/config', { baseUrl: MOCK, apiKey: 'sk-test', model: 'qwen-72b' })
  })

  test('逐行生成：有记录的行写大模型初稿，未测试的行不生成；可导出、可逐格恢复', async () => {
    chatMode = 'ok'
    chatCalls = 0
    const g = await gen()
    const row = g.rows[0]
    const { start, final } = await runJob(g.editKey)
    expect(start.body.total).toBe(1)
    expect(final.finished).toBe(true)
    expect(final.done).toBe(1)
    expect(final.failed).toEqual([])
    expect(chatCalls).toBe(1)
    expect(lastChat.model).toBe('qwen-72b')
    expect(lastChat.messages[0].role).toBe('system')
    expect(lastChat.messages[1].content).toContain(row.rule4)
    expect(lastChat.messages[1].content).toContain(row.col3)
    // 依据材料：大纲测试项表格原文 + 首轮记录；没传回归记录就不出这一节
    expect(lastChat.messages[1].content).toContain('【大纲测试项表格】')
    expect(lastChat.messages[1].content).toContain('需求描述：项乙需求描述原文。')
    expect(lastChat.messages[1].content).toContain('测试方法：1.用例（XQ_B001）')
    expect(lastChat.messages[1].content).toContain('【首轮测试记录】')
    expect(lastChat.messages[1].content).toContain('期望结果：期望文字乙')
    expect(lastChat.messages[1].content).not.toContain('【回归测试记录】')
    const out = final.rows[0]
    expect(out.col4).toBe('模型改写：项乙要点\n经过测试，符合需求')   // 结尾按固定顺序收尾（逐子项分行写法）
    expect(out.rule4).toBe(row.rule4)
    expect(out.edited4).toBe(true)
    expect(out.llm4).toBe('qwen-72b')
    expect(final.rows[1].edited4).toBe(false)
    expect(editsOf(g.editKey)[row.key].llm.model).toBe('qwen-72b')

    const exp = await post('/api/report/export', { editKey: g.editKey, descMode: 'brief', proofMode: 'lines' })
    expect(docText(exp.body.files[0].doc)).toContain('模型改写：项乙要点')

    // 再生成一次：大模型初稿行会刷新
    const again = await runJob(g.editKey)
    expect(again.final.done).toBe(1)
    expect(chatCalls).toBe(2)

    // 逐格恢复规则版后不再算大模型初稿
    await post('/api/report/edits', { editKey: g.editKey, rowKey: row.key, col3: null, col4: null })
    const back = await runJob(g.editKey)
    expect(back.final.done).toBe(1)
    await post('/api/report/edits', { editKey: g.editKey, rowKey: row.key, col3: null, col4: null })
  })

  test('列3：需求描述太多（被规则精简过）的行由大模型摘出概括句；短描述不动；人工改过列3 的不覆盖', async () => {
    chatMode = 'ok'
    const g = await gen(OUTLINE_LONG)
    const row = g.rows[0]
    const { start, final } = await runJob(g.editKey)
    expect(start.body.total).toBe(2)   // 列3 + 列4（项丁未测试）
    expect(final.done).toBe(2)
    expect(final.rows[0].rule3).toBe('配置管理功能用于对远程命令配置进行新增、修改、删除和查询。')
    expect(final.rows[0].col3).toBe('摘出的概括句。')
    expect(final.rows[0].llm3).toBe('qwen-72b')
    expect(final.rows[0].edited3).toBe(true)
    expect(final.rows[0].edited4).toBe(true)
    expect(final.rows[1].edited3).toBe(false)
    // 人工改列3 → 列3 不再重写，列4 照常
    await post('/api/report/edits', { editKey: g.editKey, rowKey: row.key, col3: '人工改的列3', col4: null })
    const again = await runJob(g.editKey)
    expect(again.start.body.total).toBe(1)
    const after = await gen(OUTLINE_LONG)
    expect(after.rows[0].col3).toBe('人工改的列3')
    expect(after.rows[0].llm3).toBeUndefined()
    // 短描述的大纲不生成列3
    const short = await gen()
    expect((await runJob(short.editKey)).start.body.total).toBe(1)
  })

  test('人工改过的行不被覆盖', async () => {
    const g = await gen()
    const row = g.rows[0]
    await post('/api/report/edits', { editKey: g.editKey, rowKey: row.key, col3: null, col4: '人工改的列4' })
    const r = await post('/api/report/llm', { editKey: g.editKey })
    expect(r.status).toBe(400)
    expect(r.body.error).toMatch(/没有可生成的行/)
    const after = await gen()
    expect(after.rows[0].col4).toBe('人工改的列4')
    expect(after.rows[0].llm4).toBeUndefined()
  })

  test('传了回归记录：首轮不通过的子项带回归记录一起给模型', async () => {
    chatMode = 'ok'
    chatCalls = 0
    const fd = new FormData()
    fd.append('outlineFile', new File([new Uint8Array(OUTLINE)], 'o.docx'))
    fd.append('recordFile', new File([new Uint8Array(FIRST_FAIL)], 'r.docx'))
    fd.append('regFile', new File([new Uint8Array(REG)], 'g.docx'))
    fd.append('descMode', 'brief')
    fd.append('proofMode', 'lines')
    const g = (await (await fetch(base + '/api/report/generate', { method: 'POST', body: fd })).json()) as any
    const { final } = await runJob(g.editKey)
    expect(final.done).toBe(1)
    const u = String(lastChat.messages[1].content)
    expect(u).toContain('【首轮测试记录】\n子项「用例」（YL_B_001）；期望结果：期望文字乙；不通过步骤 1 个')
    expect(u).toContain('【回归测试记录】\n子项「用例」（YL_B_001）；期望结果：回归期望文字；全部通过')
    await post('/api/report/edits', { editKey: g.editKey, clearAll: true })
  })

  test('可停止：生成中不能再起任务，在途的请求中断，规则版原样保留', async () => {
    chatDelayMs = 3000
    try {
      const g = await gen()
      await post('/api/report/edits', { editKey: g.editKey, clearAll: true })   // 上一个用例留了人工编辑，先清掉才有可生成的行
      const st = await post('/api/report/llm', { editKey: g.editKey })
      expect(st.body.ok).toBe(true)
      expect((await post('/api/report/llm', { editKey: g.editKey })).status).toBe(409)
      expect((await status('nope')).status).toBe(404)
      expect((await post('/api/report/llm/cancel', { jobId: st.body.jobId })).body.ok).toBe(true)
      let final: any = null
      for (let i = 0; i < 400 && final?.finished !== true; i++) {
        final = (await status(st.body.jobId)).body
        if (final.finished !== true) await Bun.sleep(25)
      }
      expect(final.cancelled).toBe(true)
      expect(final.done).toBe(0)
      expect(final.rows[0].edited4).toBe(false)
    } finally {
      chatDelayMs = 0
    }
  })

  test('超过 300 字再精炼一遍：第二遍更短且数值齐全才采用；失败或丢数值就保留第一遍', async () => {
    const g = await gen()
    await post('/api/report/edits', { editKey: g.editKey, clearAll: true })
    // 第二遍成功且保留数值 → 采用
    chatMode = 'long-short'
    chatCalls = 0
    let r = await runJob(g.editKey)
    expect(r.final.done).toBe(1)
    expect(chatCalls).toBe(2)
    expect(r.final.rows[0].col4).toBe('压缩后要点，响应时间0.5s\n经过测试，符合需求')
    // 第二遍失败 → 保留第一遍（仍然超长）
    await post('/api/report/edits', { editKey: g.editKey, clearAll: true })
    chatMode = 'long-fail'
    chatCalls = 0
    r = await runJob(g.editKey)
    expect(r.final.done).toBe(1)
    expect(chatCalls).toBe(2)
    expect(r.final.rows[0].col4.length).toBeGreaterThan(LEN_MAX)
    expect(r.final.rows[0].col4).toContain('响应时间0.5s')
    // 第二遍丢了数值 → 保留第一遍
    await post('/api/report/edits', { editKey: g.editKey, clearAll: true })
    chatMode = 'long-dropnum'
    r = await runJob(g.editKey)
    expect(r.final.rows[0].col4).toContain('响应时间0.5s')
    expect(r.final.rows[0].col4.length).toBeGreaterThan(LEN_MAX)
    chatMode = 'ok'
    await post('/api/report/edits', { editKey: g.editKey, clearAll: true })
  })

  test('只重试失败项：失败清单带行键与列；重试只发清单里的项，已成功的项不动', async () => {
    const g = await gen(OUTLINE_LONG)
    const row = g.rows[0]
    await post('/api/report/edits', { editKey: g.editKey, clearAll: true })
    chatMode = 'col4-fail'
    chatCalls = 0
    const first = await runJob(g.editKey)
    expect(first.final.finished).toBe(true)
    expect(first.final.done).toBe(1)   // 列3 摘录成功
    expect(first.final.failed.length).toBe(1)
    expect(first.final.failed[0]).toMatchObject({ no: row.no, key: row.key, col: 4 })
    expect(first.final.failed[0].error).toMatch(/HTTP 500/)
    expect(first.final.rows[0].edited4).toBe(false)
    expect(first.final.rows[0].llm3).toBe('qwen-72b')
    expect(chatCalls).toBe(2)

    // 清单里的项不可生成（未测试的行）→ 400
    const none = await post('/api/report/llm', { editKey: g.editKey, only: [{ key: g.rows[1].key, col: 4 }] })
    expect(none.status).toBe(400)
    expect(none.body.error).toMatch(/没有可重试/)

    // 只重试列4 这一项：只发一次请求，列3 的初稿原样保留
    chatMode = 'ok'
    const before = chatCalls
    const retry = await post('/api/report/llm', { editKey: g.editKey, only: [{ key: row.key, col: 4 }] })
    expect(retry.body.ok).toBe(true)
    expect(retry.body.total).toBe(1)
    let final: any = null
    for (let i = 0; i < 400 && final?.finished !== true; i++) {
      final = (await status(retry.body.jobId)).body
      if (final.finished !== true) await Bun.sleep(25)
    }
    expect(final.done).toBe(1)
    expect(final.failed).toEqual([])
    expect(chatCalls - before).toBe(1)
    expect(final.rows[0].col4).toBe('模型改写：项乙要点\n经过测试，符合需求')
    expect(final.rows[0].llm4).toBe('qwen-72b')
    expect(final.rows[0].col3).toBe('摘出的概括句。')
    await post('/api/report/edits', { editKey: g.editKey, clearAll: true })
  })

  test('需求描述写「/」的隐含需求项：规则版列3 是子项内容的小结；大模型按子项内容总结出指标；逐项诊断可查', async () => {
    chatMode = 'ok'
    const g = await gen(OUTLINE_SLASH)
    expect(g.rows[0].col3).toBe('配置文件数据的完整性和格式正确性。')
    seenChats.length = 0
    const { start, final } = await runJob(g.editKey)
    expect(start.body.total).toBe(2)   // 列3 总结 + 列4
    expect(final.done).toBe(2)
    expect(final.rows[0].col3).toBe('总结出的指标。')
    expect(final.rows[0].llm3).toBe('qwen-72b')
    const sum = seenChats.find(c => String(c.messages?.[0]?.content ?? '').includes('总结出'))
    expect(sum).toBeDefined()
    expect(sum.messages[0].content).toContain('没有写需求描述')
    expect(sum.messages[1].content).toContain('测试项名称：项乙')
    expect(sum.messages[1].content).toContain('验证配置文件数据的完整性和格式正确性')
    await post('/api/report/edits', { editKey: g.editKey, clearAll: true })
  })

  test('流式返回：服务端按 SSE 逐块返回时拼出完整正文', async () => {
    chatMode = 'ok'
    mockStream = true
    const g = await gen()
    await post('/api/report/edits', { editKey: g.editKey, clearAll: true })
    const { final } = await runJob(g.editKey)
    expect(final.done).toBe(1)
    expect(final.rows[0].col4).toBe('模型改写：项乙要点\n经过测试，符合需求')
    mockStream = false
    await post('/api/report/edits', { editKey: g.editKey, clearAll: true })
  })

  test('网关 504：隔 3 秒自动再试一次，第二次成功则该项算成功；两次都 504 才记失败', async () => {
    chatMode = 'ok'
    const g = await gen()
    await post('/api/report/edits', { editKey: g.editKey, clearAll: true })
    gw504Once = true
    chatCalls = 0
    const ok = await runJob(g.editKey)
    expect(ok.final.done).toBe(1)
    expect(ok.final.failed).toEqual([])
    expect(chatCalls).toBe(2)
    chatMode = 'gw504'
    const bad = await runJob(g.editKey)
    expect(bad.final.done).toBe(0)
    expect(bad.final.failed.length).toBe(1)
    expect(bad.final.failed[0].error).toMatch(/HTTP 504/)
    chatMode = 'ok'
    await post('/api/report/edits', { editKey: g.editKey, clearAll: true })
  }, 20000)   // 两次自动重试各等 3 秒，超过默认 5 秒超时

  test('模型服务不可用或输出离谱时规则版原样保留', async () => {
    const g = await gen()
    await post('/api/report/edits', { editKey: g.editKey, clearAll: true })
    for (const mode of ['fail', 'long'] as const) {
      chatMode = mode
      const { final } = await runJob(g.editKey)
      expect(final.finished).toBe(true)
      expect(final.done).toBe(0)
      expect(final.failed.length).toBe(1)
      expect(final.failed[0].error).toMatch(mode === 'fail' ? /HTTP 500/ : /过长/)
      const after = await gen()
      expect(after.rows[0].col4).toBe(after.rows[0].rule4)
      expect(after.rows[0].edited4).toBe(false)
    }
    chatMode = 'ok'
  })
})

/**
 * 内网大模型（OpenAI 兼容接口）：配置、模型列表、对话补全。
 * 只服务需求符合性（表38 列4）生成；列4 素材是涉密正文，只允许连内网地址。
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { lookup } from 'node:dns/promises'
import { dataRoot } from '../store.ts'
import { appendLog } from '../log.ts'
import { errMsg } from './shared.ts'
import type { ConfEvidence } from '../../core/report/build.ts'
import { IFACE_NOTE } from '../../core/report/proof.ts'

/** 一条模型服务配置（2026-12-31 用户：有 3 个 Base URL / 密钥，要能保存并切换） */
export interface LlmProfile { id: number; baseUrl: string; apiKey: string; model: string }
/** 全部配置（内置的在前）+ 当前使用的那条 id */
export interface LlmConfig { profiles: LlmProfile[]; active: number }

/** 内网固定的三套模型服务（2026-12-31 用户：地址和密钥写死在软件里，同事不用再填）。
 *  地址和密钥不随保存改动、不落盘，只记住各自选中的模型。 */
const PRESETS: ReadonlyArray<Readonly<LlmProfile>> = [
  { id: 1, baseUrl: 'http://192.168.0.63:11434/v1', apiKey: 'sk-EMPTY', model: '' },
  { id: 2, baseUrl: 'http://192.168.0.63:8090/v1', apiKey: 'sk-EMPTY', model: '' },
  { id: 3, baseUrl: 'http://192.168.0.63:8000/v1', apiKey: 'sk-CymMBuVmpzrd2gng5E1yEzlBcELnG1GXVulQZG7X4Rx2vZq4', model: '' }
]
const isPreset = (id: number): boolean => PRESETS.some(p => p.id === id)

function configFile(): string {
  return join(dataRoot(), '大模型配置.json')
}

function isProfile(p: unknown): p is LlmProfile {
  const o = p as LlmProfile | null
  return o !== null && typeof o === 'object' && Number.isInteger(o.id) &&
    typeof o.baseUrl === 'string' && typeof o.apiKey === 'string' && typeof o.model === 'string'
}

/** 读配置：内置三套永远在（模型取落盘记住的），后面跟用户自己保存的（id 从 101 起）；
 *  旧版的单条配置（{ baseUrl, apiKey, model }）当作用户的第一条。文件不存在 / 损坏按只有内置处理。
 *  密钥只留在服务端，不回前端 */
export function loadLlmConfig(): LlmConfig {
  let saved: LlmProfile[] = []
  let active = 0
  try {
    const c = JSON.parse(readFileSync(configFile(), 'utf8')) as Partial<LlmConfig> & Partial<LlmProfile>
    if (Array.isArray(c.profiles)) {
      saved = c.profiles.filter(isProfile)
      active = Number(c.active)
    } else if (typeof c.baseUrl === 'string' && typeof c.apiKey === 'string' && typeof c.model === 'string') {
      saved = [{ id: 101, baseUrl: c.baseUrl, apiKey: c.apiKey, model: c.model }]
      active = 101
    }
  } catch {
    // 同 设置.json：损坏按无记录处理
  }
  const profiles = PRESETS.map(p => ({ ...p, model: saved.find(s => s.id === p.id)?.model ?? '' }))
    .concat(saved.filter(p => !isPreset(p.id)))
  return { profiles: profiles, active: profiles.find(p => p.id === active)?.id ?? PRESETS[0].id }
}

/** 当前使用的配置（生成与「获取模型」的兜底都用它）；没有就是空的 */
export function activeLlm(): Omit<LlmProfile, 'id'> {
  const c = loadLlmConfig()
  const p = c.profiles.find(x => x.id === c.active)
  return p === undefined ? { baseUrl: '', apiKey: '', model: '' } : { baseUrl: p.baseUrl, apiKey: p.apiKey, model: p.model }
}

function saveLlmConfig(c: LlmConfig): void {
  mkdirSync(dataRoot(), { recursive: true })
  // 内置配置只落盘选中的模型；地址和密钥在代码里，不落盘
  const profiles = c.profiles.filter(p => !isPreset(p.id))
    .concat(c.profiles.filter(p => isPreset(p.id) && p.model !== '').map(p => ({ id: p.id, baseUrl: '', apiKey: '', model: p.model })))
  const tmp = configFile() + '.tmp'
  writeFileSync(tmp, JSON.stringify({ profiles: profiles, active: c.active }), 'utf8')
  renameSync(tmp, configFile())
}

/** 环回 / 私网 / 链路本地 / 运营商级 NAT 算内网，其余一律当公网 */
function isInternalIp(ip: string): boolean {
  const v = ip.startsWith('::ffff:') ? ip.slice(7) : ip
  if (v.includes('.')) {
    const p = v.split('.').map(Number)
    if (p.length !== 4 || p.some(n => !Number.isInteger(n) || n < 0 || n > 255)) return false
    return p[0] === 10 || p[0] === 127 || (p[0] === 169 && p[1] === 254) || (p[0] === 192 && p[1] === 168) ||
      (p[0] === 172 && p[1] >= 16 && p[1] <= 31) || (p[0] === 100 && p[1] >= 64 && p[1] <= 127)
  }
  const v6 = v.toLowerCase()
  return v6 === '::1' || /^f[cd]/.test(v6) || /^fe[89ab]/.test(v6)
}

/** 校验模型服务地址：只接受 http(s) 且解析到内网 IP 的地址（涉密正文不能发给公网模型） */
export async function assertInternalUrl(raw: string): Promise<URL> {
  let url: URL
  try {
    url = new URL(raw.trim())
  } catch {
    throw new Error('Base URL 格式不对，应形如 http://10.0.0.10:8000/v1')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('Base URL 只支持 http / https')
  const host = url.hostname.replace(/^\[|\]$/g, '')
  let addrs: Array<{ address: string }>
  try {
    addrs = await lookup(host, { all: true })
  } catch {
    throw new Error('无法解析模型服务地址「' + host + '」，请检查 Base URL')
  }
  const pub = addrs.find(a => !isInternalIp(a.address))
  if (pub !== undefined) {
    throw new Error('「' + host + '」解析到公网地址 ' + pub.address + '；报告正文是涉密内容，只允许连接内网大模型')
  }
  return url
}

const authHeaders = (apiKey: string): Record<string, string> => apiKey === '' ? {} : { authorization: 'Bearer ' + apiKey }
const endpoint = (url: URL, path: string): string => url.href.replace(/\/+$/, '') + path

async function readJson(res: Response): Promise<unknown> {
  const text = await res.text()
  if (!res.ok) throw new Error('HTTP ' + res.status + (text !== '' ? '：' + text.slice(0, 200) : ''))
  try {
    return JSON.parse(text)
  } catch {
    throw new Error('返回的不是 JSON：' + text.slice(0, 200))
  }
}

/** 获取模型列表：GET {baseUrl}/models */
export async function listModels(baseUrl: string, apiKey: string): Promise<string[]> {
  const url = await assertInternalUrl(baseUrl)
  const j = await readJson(await fetch(endpoint(url, '/models'), { headers: authHeaders(apiKey), signal: AbortSignal.timeout(15000) }))
  const list = (j as { data?: unknown })?.data
  if (!Array.isArray(list)) throw new Error('返回里没有 data 列表（需要 OpenAI 兼容接口）')
  return [...new Set(list.map(m => String((m as { id?: unknown })?.id ?? '')).filter(s => s !== ''))]
}

export interface ChatMessage { role: string; content: string }

interface StreamChunk {
  choices?: Array<{ delta?: { content?: unknown }; finish_reason?: unknown }>
  error?: unknown
}

/** 对话补全：POST {baseUrl}/chat/completions。单次上限 10 分钟（内网模型慢）；signal 供「停止」中断。
 *  走流式（2026-12-31 内网诊断：模型生成慢，nginx 网关 60 秒读超时把整段返回切成 504；流式只要不断有字就不会超时）。
 *  服务端不支持流式时照旧返回整段 JSON，按普通返回解析。 */
export async function chat(
  baseUrl: string, apiKey: string, model: string, messages: ChatMessage[], signal?: AbortSignal
): Promise<string> {
  const url = await assertInternalUrl(baseUrl)
  const timeout = AbortSignal.timeout(600000)
  const res = await fetch(endpoint(url, '/chat/completions'), {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...authHeaders(apiKey) },
    body: JSON.stringify({ model: model, messages: messages, temperature: 0.2, stream: true }),
    signal: signal === undefined ? timeout : AbortSignal.any([signal, timeout])
  }).catch((e: unknown) => {
    if (timeout.aborted) throw new Error('模型响应超时（10 分钟）')
    if (signal?.aborted === true) throw new Error('已停止')
    throw e
  })
  if (!res.ok) {
    const errText = await res.text()
    throw new Error('HTTP ' + res.status + (errText !== '' ? '：' + errText.replace(/\s+/g, ' ').slice(0, 200) : ''))
  }
  if ((res.headers.get('content-type') ?? '').includes('text/event-stream') && res.body !== null) {
    const reader = res.body.getReader()
    const dec = new TextDecoder()
    let buf = ''
    let content = ''
    let finishReason = ''
    let errText = ''
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        buf += dec.decode(value, { stream: true })
        let nl = buf.indexOf('\n')
        while (nl >= 0) {
          const line = buf.slice(0, nl).trim()
          buf = buf.slice(nl + 1)
          nl = buf.indexOf('\n')
          if (!line.startsWith('data:')) continue
          const payload = line.slice(5).trim()
          if (payload === '' || payload === '[DONE]') continue
          try {
            const j = JSON.parse(payload) as StreamChunk
            const ch = j.choices?.[0]
            const d = ch?.delta?.content
            if (typeof d === 'string' && d !== '') content += d
            if (ch?.finish_reason !== undefined && ch?.finish_reason !== null) finishReason = String(ch.finish_reason)
            if (j.error !== undefined) errText = JSON.stringify(j.error).slice(0, 200)
          } catch {
            // 解析不了的行跳过
          }
        }
      }
    } catch (e) {
      if (timeout.aborted) throw new Error('模型响应超时（10 分钟）')
      if (signal?.aborted === true) throw new Error('已停止')
      throw e
    }
    if (content.trim() === '') {
      throw new Error(errText !== '' ? '模型返回错误：' + errText : '模型没有返回内容' + (finishReason !== '' ? '（finish_reason=' + finishReason + '）' : ''))
    }
    return content
  }
  // 服务端不支持流式：整段 JSON
  const text = await res.text()
  let j: unknown
  try {
    j = JSON.parse(text)
  } catch {
    throw new Error('返回的不是 JSON：' + text.slice(0, 200))
  }
  const choice = (j as { choices?: Array<{ finish_reason?: unknown; message?: { content?: unknown } }> })?.choices?.[0]
  const content = choice?.message?.content
  if (typeof content !== 'string' || content.trim() === '') {
    const finishReason = String(choice?.finish_reason ?? '')
    throw new Error('模型没有返回内容' + (finishReason !== '' ? '（finish_reason=' + finishReason + '）' : ''))
  }
  return content
}

/** 列4 固定提示词（2026-12-30 用户口径汇总，DeepSeek 实测多轮后定稿）：
 *  依据大纲测试项表格、测试记录和回归记录，先对应再思考精炼描述；其余要求来自 12-25 韩总口径与用户历次反馈
 *  （语义重点=测试项描述、肯定断言、不写编号与统计、结论「经过测试，符合需求」）。
 *  第一版模型把测试方法逐条复述、篇幅翻倍；第二版加「不复述过程、篇幅与底稿相当」；第三版要求每子项压缩。
 *  第四版（内网反馈「结论不用那么具体，要精炼和总结」）：需求里已写明的具体对象、编号、参数不再复述，概括成「多节点」
 *  「覆盖要求的频率范围」这类说法；实测数值只对性能 / 余量 / 强度三类强制保留（这三类的数值是测评结果本身）。
 *  提示词里不出现接口固定句「异常场景下也能正确丢弃或处理」：写进提示词后模型会把它串到别的行（实测两行），改由 cleanPolish 按底稿兜底补回。
 *  举例用「甲节点和乙节点」这类虚构说法，不写用户文档里的真实对象。 */
export const POLISH_SYSTEM =
  '你是软件测评报告的编辑，负责生成「需求符合性情况对照表」的「测评结果及符合情况」。\n' +
  '工作步骤：先对应，再精炼。\n' +
  '① 对应：依据「大纲测试项表格」「首轮测试记录」「回归测试记录」，把 需求描述 → 测试方法（分解出的测试子项）→ 测试项描述（子项总结）→ 记录用例 逐层对应起来；首轮有不通过步骤的子项，以回归记录的结果为准。\n' +
  '② 精炼：在对应关系上归纳出一段结论，概括而不是复述：只写「测了哪个方面、结果如何」。结论写在需求层面：需求描述（功能性能指标）里已经写明的具体对象、编号、参数和检查项（如节点编号、频点、地址、端口、版本号、数据项名称、字段名、配置值）不再重复，用概括说法代替（如「多节点」「覆盖要求的频率范围」「各类计划数据」「各项配置」）。子项和记录只是依据：不逐个子项罗列，不逐条罗列检查项，不展开具体字段、参数和控件。\n' +
  '写作要求：\n' +
  '- 底稿里的具体内容同样要概括，不要照抄。例：底稿写「甲节点和乙节点互联且服务状态正确，工作频段一致」「丙节点和丁节点互联且服务状态正确，工作频段一致」「异常时给出错误提示」，写成「多节点配置后能互联且服务状态正确，工作频段符合要求；异常时给出错误提示并阻止操作」。\n' +
  '- 只依据给定材料，不得新增或改变任何事实；写出的数值必须与材料一致。\n' +
  '- 性能测试、余量测试、强度测试例外：实测数值就是测评结果，底稿里的每个实测数值都要原样写出，不概括。\n' +
  '- 以测试项描述（子项总结）确定测了哪些方面；把同一方面的多个子项、多个检查项合并成一句，整段一般不超过 6 句，不逐个子项分段。\n' +
  '- 篇幅控制在 120～300 字：超过 300 字时，合并同类项、删掉操作过程细节，只留「测了什么、结果如何」，压到 300 字以内；少于 120 字时，把测到的方面、覆盖的范围写全，宁可写短也不补具体对象、参数和检查项，材料里没有更多内容就照实写、不硬凑。\n' +
  '- 措辞必须是肯定断言：把「是否」「能否」「验证……」改成绝对性的说法。\n' +
  '- 需求或测试方法里提到、但记录里没有对应结果的，不写成已测。\n' +
  '- 不写序号、条目编号（如 a）、步骤一：）、用例数或步数统计、标题、解释或 Markdown。\n' +
  '- 不写「详见……」「已省略……」这类指向外部文档的说明。\n' +
  '- 末尾保留结论「经过测试，符合需求」。\n' +
  '- 只输出改写后的正文。'

const cap = (t: string, n = 6000): string => t.trim().length > n ? t.trim().slice(0, n) + '…（已截断）' : t.trim()

/** 依据材料文本：大纲测试项表格原文 + 首轮 / 回归记录里各子项的期望结果、实测结果与判定 */
export function evidenceText(ev: ConfEvidence): string {
  const it = ev.item
  const lines = ['【大纲测试项表格】', '测试项：' + it.name + '（标识 ' + it.itemId + '，类型 ' + it.typeName + '）']
  if (it.trace.trim() !== '') lines.push('追踪关系：' + cap(it.trace))
  if (it.reqDesc.trim() !== '') lines.push('需求描述：' + cap(it.reqDesc))
  if (it.desc.trim() !== '') lines.push('测试项描述：' + cap(it.desc))
  if (it.method.trim() !== '') lines.push('测试方法：' + cap(it.method))
  if (it.criteria.trim() !== '') lines.push('通过准则：' + cap(it.criteria))
  const round = (title: string, pick: (c: ConfEvidence['cases'][number]) => ConfEvidence['cases'][number]['reg'] | ConfEvidence['cases'][number]): void => {
    const rows = ev.cases.map(c => ({ c: c, r: pick(c) })).filter((x): x is { c: ConfEvidence['cases'][number]; r: NonNullable<typeof x.r> } => x.r !== undefined)
    if (rows.length === 0) return
    lines.push('【' + title + '】')
    for (const { c, r } of rows) {
      const parts = ['子项「' + c.name + '」（' + c.caseId + '）']
      if (r.expects.length > 0) parts.push('期望结果：' + r.expects.join('；'))
      if (r.actuals.length > 0) parts.push('实测结果：' + r.actuals.join('；'))
      parts.push(r.fail > 0 ? '不通过步骤 ' + r.fail + ' 个' : '全部通过')
      lines.push(parts.join('；'))
    }
  }
  round('首轮测试记录', c => c)
  round('回归测试记录', c => c.reg)
  return lines.join('\n')
}

/** 列4 字数上限：模型第一遍超过它就再精炼一遍（2026-12-30 内网反馈「有些非常长」） */
export const LEN_MAX = 300

/** 第二遍「压缩」提示词：只压缩给定文字，不重新取材 */
export const CONDENSE_SYSTEM =
  '你是软件测评报告的编辑。下面这段「测评结果及符合情况」太长了，请压缩到 ' + LEN_MAX + ' 字以内：' +
  '合并同类项、把逐个子项的罗列归并成概括句、删掉操作过程细节，只留「测了哪个方面、结果如何」；不得新增、删除或改变任何事实、对象和数值，实测数值必须原样保留；' +
  '不写序号、标题、解释或 Markdown；只输出压缩后的正文。'

export function condenseMessages(text: string): ChatMessage[] {
  return [
    { role: 'system', content: CONDENSE_SYSTEM },
    { role: 'user', content: '请压缩下面这段文字：\n' + text }
  ]
}

/** 超长再精炼一遍：第二遍失败、没变短或丢了数值就保留第一遍 */
export async function condense(
  baseUrl: string, apiKey: string, model: string, text: string, proofMode: 'lines' | 'merged', draft: string, signal?: AbortSignal
): Promise<string> {
  const again = cleanPolish(await chat(baseUrl, apiKey, model, condenseMessages(text), signal), proofMode, draft)
  if (again.length >= text.length) return text
  const lost = [...new Set(text.match(/[0-9０-９]+(?:[.．][0-9０-９]+)?/g) ?? [])].filter(n => !again.includes(n))
  return lost.length === 0 ? again : text
}

/** 列3 摘录提示词（2026-12-30 用户：需求描述太多的时候，取其中总结的话语，一般是第一段） */
export const METRIC_SYSTEM =
  '你是软件测评报告的编辑。下面是一段软件需求描述，请摘出其中概括需求的那句话或那几句话（一般在第一段），作为测评报告「功能性能指标」列的内容。\n' +
  '要求：①只用原文的表述，不新增事实；②必须是完整的句子，不要在句子中间截断，也不要为了凑字数删掉后半句；③原文里几句结构相同、只有对象或用途不同的，合并成一句：相同的说法只写一次，不同的对象用顿号并列，不同的用途用「分别用于…、…、…」列出，不要逐句重复同一句话。例：三句「甲接口为函数调用接口，以动态链接库的形式供其他软件使用，用于对外发布消息。乙接口为函数调用接口，以动态链接库的形式供其他软件使用，用于订阅消息。丙接口为函数调用接口，以动态链接库的形式供其他软件使用，用于获取时间。」写成「甲接口、乙接口、丙接口为函数调用接口，以动态链接库的形式供其他软件使用，分别用于对外发布消息、订阅消息、获取时间。」；④不写「详见……」「已省略……」这类说明，也不写省略号；⑤不写序号、标题或 Markdown；⑥尽量不超过 120 字；⑦只输出摘出的正文。'

/** 列3 总结提示词（2026-12-31 用户：需求描述写「/」的隐含需求项，大模型应根据测试子项内容总结出明确的指标，而不是留「/」） */
export const METRIC_SUM_SYSTEM =
  '你是软件测评报告的编辑。下面的测试项没有写需求描述（追踪关系是隐含需求），请根据测试项名称和各测试子项的描述，总结出这条需求要求软件做到什么，作为测评报告「功能性能指标」列的内容。\n' +
  '要求：①只依据给定内容归纳，不新增事实；②多个子项归纳成一句或几句，重复的说法合并：几句结构相同、只有对象或用途不同的，相同的说法只写一次，不同的对象用顿号并列，不同的用途用「分别用于…、…、…」列出，不要逐句重复同一句话。例：「甲接口为函数调用接口，以动态链接库的形式供其他软件使用，用于对外发布消息；乙接口为函数调用接口，以动态链接库的形式供其他软件使用，用于订阅消息」写成「甲接口、乙接口为函数调用接口，以动态链接库的形式供其他软件使用，分别用于对外发布消息、订阅消息」；③写需求口吻（「软件应支持…」「…应正确」），不写测试口吻（不写「测试」「通过」「能否」「是否」「进行测试」「验证…正确性」「查看…是否」「通过人工」这类测试用语）；④不写序号、标题、解释或 Markdown，不写省略号；⑤尽量不超过 120 字；⑥只输出总结出的正文。'

export function metricSummaryMessages(item: ConfEvidence['item']): ChatMessage[] {
  const subs = item.desc.split('\n').map(s => s.trim()).filter(s => s !== '').slice(0, 40).map(s => cap(s, 600)).join('\n')
  return [
    { role: 'system', content: METRIC_SUM_SYSTEM },
    { role: 'user', content: '测试项名称：' + item.name + '\n追踪关系：' + item.trace + '\n各测试子项的描述：\n' + subs }
  ]
}

/** 列3 摘录清理：剥代码围栏、说明性前缀与整段引号；模型若写了「……（详见…）」这类说明也剥掉 */
export function cleanMetric(raw: string): string {
  let t = stripThink(raw).replace(/^```[^\n]*\n?/gm, '').replace(/```$/gm, '').trim()
  t = t.replace(/^(?:摘录|摘出|总结|指标|功能性能指标|需求描述)[：:]\s*/, '')
  const wrapped = /^[「“"]([\s\S]*)[」”"]$/.exec(t)
  if (wrapped !== null) t = wrapped[1].trim()
  t = t.replace(/[ \t]*\n?……[ \t]*[（(][^（）()]{0,40}[）)]/g, '').replace(/……+\s*$/, '').trim()
  if (t === '') throw new Error('模型没有返回内容')
  // 模型为凑字数在分句处收尾：补句号收口；括号不配对说明截在词中间，丢弃（保留规则版）
  if (/[，,、；;：:]$/.test(t)) t = t.replace(/[，,、；;：:]$/, '。')
  const open = (t.match(/[（(]/g) ?? []).length
  const close = (t.match(/[）)]/g) ?? []).length
  if (open !== close) throw new Error('模型摘录的句子不完整（括号不配对），已丢弃')
  return t
}

export function metricMessages(reqDesc: string): ChatMessage[] {
  return [
    { role: 'system', content: METRIC_SYSTEM },
    { role: 'user', content: '需求描述：\n' + cap(reqDesc) }
  ]
}

export function polishMessages(metric: string, draft: string, evidence?: ConfEvidence): ChatMessage[] {
  return [
    { role: 'system', content: POLISH_SYSTEM },
    {
      role: 'user',
      content: (evidence === undefined ? '' : evidenceText(evidence) + '\n\n') +
        '【功能性能指标】\n' + metric + '\n\n【测评结果及符合情况（规则版底稿）】\n' + draft
    }
  ]
}

/** 推理型模型把思考过程放在 <think>…</think> 里（没闭合的到结尾）：正文前先剥掉 */
const stripThink = (raw: string): string => raw.replace(/<think>[\s\S]*?(?:<\/think>|$)/gi, '')

/** 模型输出清理：剥代码围栏、说明性前缀与整段引号；结尾按固定顺序收尾——
 *  接口固定句（底稿里有才留）在前、结论「经过测试，符合需求」在最后。模型漏掉、放错位置都由代码纠正（硬性口径，不靠模型自觉）。 */
export function cleanPolish(raw: string, proofMode: 'lines' | 'merged', draft = ''): string {
  let t = stripThink(raw).replace(/^```[^\n]*\n?/gm, '').replace(/```$/gm, '').trim()
  t = t.replace(/^(?:改写后|修改后|润色后|测评结果及符合情况|测评结果)[：:]\s*/, '')
  const wrapped = /^[「“"]([\s\S]*)[」”"]$/.exec(t)
  if (wrapped !== null) t = wrapped[1].trim()
  if (t === '') throw new Error('模型没有返回内容')
  const body = t.split(IFACE_NOTE).join('').split('经过测试，符合需求').join('').replace(/[\s。.；;，,]+$/, '')
  const tail = (draft.includes(IFACE_NOTE) ? [IFACE_NOTE] : []).concat('经过测试，符合需求')
  return (body === '' ? '' : body + (proofMode === 'merged' ? '；' : '\n')) + tail.join(proofMode === 'merged' ? '；' : '\n')
}

const bad = (error: string): Response => Response.json({ ok: false, error: error }, { status: 400 })

/** 回给前端的配置清单：密钥不回前端，只回「是否已存密钥」 */
function configInfo(c: LlmConfig): Response {
  return Response.json({
    ok: true, active: c.active,
    profiles: c.profiles.map(p => ({ id: p.id, baseUrl: p.baseUrl, model: p.model, hasKey: p.apiKey !== '', preset: isPreset(p.id) }))
  })
}

/** GET /api/llm/config：已保存的配置清单与当前使用的那条 */
export function apiLlmConfigGet(): Response {
  return configInfo(loadLlmConfig())
}

async function readBody(req: Request): Promise<Record<string, unknown> | null> {
  try {
    return (await req.json()) as Record<string, unknown>
  } catch {
    return null
  }
}

/** POST /api/llm/config { id?, baseUrl, apiKey, model }：新增（id 为空 / 找不到）或更新一条配置，并设为当前；
 *  更新时 apiKey 留空表示沿用这条配置已保存的密钥 */
export async function apiLlmConfigSave(req: Request): Promise<Response> {
  const body = await readBody(req)
  if (body === null) return bad('请求格式错误')
  const baseUrl = String(body.baseUrl ?? '').trim().replace(/\/+$/, '')
  const model = String(body.model ?? '').trim()
  const key = typeof body.apiKey === 'string' ? body.apiKey.trim() : ''
  const c = loadLlmConfig()
  const old = c.profiles.find(p => p.id === Number(body.id))
  if (old !== undefined && isPreset(old.id)) {
    // 内置配置：地址和密钥固定，只记模型
    old.model = model
    c.active = old.id
  } else {
    if (baseUrl === '') return bad('请填写 Base URL')
    try {
      await assertInternalUrl(baseUrl)
    } catch (e) {
      return bad(errMsg(e))
    }
    const profile: LlmProfile = {
      id: old?.id ?? Math.max(100, ...c.profiles.map(p => p.id)) + 1,
      baseUrl: baseUrl, apiKey: key !== '' ? key : (old?.apiKey ?? ''), model: model
    }
    c.profiles = old === undefined ? [...c.profiles, profile] : c.profiles.map(p => p.id === old.id ? profile : p)
    c.active = profile.id
  }
  saveLlmConfig(c)
  const cur = c.profiles.find(p => p.id === c.active)
  appendLog('保存大模型配置：' + (cur?.baseUrl ?? '') + '，模型 ' + (model === '' ? '未选' : model))
  return configInfo(c)
}

/** POST /api/llm/config/activate { id }：切换到另一条已保存的配置 */
export async function apiLlmActivate(req: Request): Promise<Response> {
  const body = await readBody(req)
  const c = loadLlmConfig()
  const p = c.profiles.find(x => x.id === Number(body?.id))
  if (p === undefined) return bad('这条配置不存在，请重新打开对话框')
  c.active = p.id
  saveLlmConfig(c)
  appendLog('切换大模型配置：' + p.baseUrl)
  return configInfo(c)
}

/** POST /api/llm/models：按表单里的 Base URL / 密钥获取模型列表；密钥留空且地址就是当前配置时才用已保存的密钥 */
export async function apiLlmModels(req: Request): Promise<Response> {
  const body = await readBody(req)
  if (body === null) return bad('请求格式错误')
  const saved = activeLlm()
  const baseUrl = String(body.baseUrl ?? '').trim() || saved.baseUrl
  const typed = typeof body.apiKey === 'string' ? body.apiKey.trim() : ''
  const key = typed !== '' ? typed : (baseUrl === saved.baseUrl ? saved.apiKey : '')
  if (baseUrl === '') return bad('请先填写 Base URL')
  try {
    return Response.json({ ok: true, models: await listModels(baseUrl, key) })
  } catch (e) {
    return bad('获取模型失败：' + errMsg(e))
  }
}

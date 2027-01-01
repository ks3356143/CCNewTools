import { describe, test, expect, beforeAll } from 'bun:test'
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildDocxBuffer, DESC, METHOD, type Cell, type DocSpec } from './helpers/ooxml.ts'
import { handle } from '../src/server/app.ts'
import { apiTaskCancel, isCancelled, phase, taskOf, TaskCancelled } from '../src/server/api/task.ts'
import { listProjects } from '../src/server/projects.ts'
import { openCommand, resolveInDataRoot } from '../src/server/api/openfolder.ts'
import { renderTemplateBatched, renderTemplateBatchedAsync } from '../src/core/render/docx.ts'
import { convertToTemplateData } from '../src/core/convert/index.ts'
import { DEFAULT_PARAMS, type ParsedOutline, type TestItem, type RawCase } from '../src/core/domain.ts'
import type { TraceTable } from '../src/core/trace/table.ts'
import { applyTraceEdits, countTraceEdits, loadTraceEdits, recordTraceEdit, revertTraceEdits, saveTraceEdits, traceEditsKey, type TraceEdits } from '../web/src/traceEdits.ts'
import { saveEdits, saveSettings } from '../web/src/api.ts'
import { useFold } from '../web/src/ui.ts'
import { dedupeByName, sameNameSiblings, type ProjectMeta } from '../web/src/types.ts'
import { nextTick, ref } from 'vue'

/** M42 易用性优化（2026-12-31）：长任务真实进度与取消、打开文件夹、追踪修改留存、提取标题上限、对比度、保存失败不再静默 */

const DATA = mkdtempSync(join(tmpdir(), 'cc-m42-'))
beforeAll(() => {
  process.env.CC_DATA_DIR = DATA
})

const BASE = 'http://127.0.0.1:8300'
const newId = (p: string): string => p + '-' + Math.random().toString(36).slice(2, 10) + 'abcdef'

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
function outlineForm(): FormData {
  const fd = new FormData()
  fd.append('file', new File([new Uint8Array(buildDocxBuffer(outlineSpec))], '合成大纲.docx'))
  return fd
}
const json = async (res: Response): Promise<Record<string, unknown>> => (await res.json()) as Record<string, unknown>

describe('M42 长任务通道', () => {
  test('不带任务号：phase 直接执行，行为不变', async () => {
    let ran = false
    expect(await phase(null, 'x', () => { ran = true; return 7 })).toBe(7)
    expect(ran).toBe(true)
  })

  test('带任务号：阶段文字与步骤可查；已取消的任务在下一个阶段边界抛出 TaskCancelled', async () => {
    const id = newId('task')
    const t = taskOf(new Request(BASE + '/api/parse', { method: 'POST', headers: { 'x-task-id': id } }), 3)
    expect(t).not.toBeNull()
    await phase(t, '第一步…', () => 1)
    await phase(t, '第二步…', () => 2)
    const st = await json(await handle(new Request(BASE + '/api/task?id=' + id)))
    expect(st.ok).toBe(true)
    expect(st.step).toBe(2)
    expect(st.steps).toBe(3)
    expect(st.text).toBe('第二步…')
    expect(st.total).toBe(0)
    await apiTaskCancel(new Request(BASE + '/api/task/cancel', { method: 'POST', body: JSON.stringify({ id }) }))
    let err: unknown = null
    try { await phase(t, '第三步…', () => 3) } catch (e) { err = e }
    expect(isCancelled(err)).toBe(true)
    expect(err instanceof TaskCancelled).toBe(true)
    // 不存在的任务、跨站读状态
    expect((await handle(new Request(BASE + '/api/task?id=nope'))).status).toBe(404)
    const cross = await handle(new Request(BASE + '/api/task?id=' + id, { headers: { origin: 'http://evil.example.com' } }))
    expect(cross.status).toBe(403)
  })

  test('解析带任务号：跑完 6 步、最后一步是保存项目', async () => {
    const id = newId('parse')
    const res = await handle(new Request(BASE + '/api/parse', { method: 'POST', headers: { 'x-task-id': id }, body: outlineForm() }))
    const body = await json(res)
    expect(body.ok).toBe(true)
    const st = await json(await handle(new Request(BASE + '/api/task?id=' + id)))
    expect(st.ok).toBe(true)
    expect(st.steps).toBe(6)
    expect(st.step).toBe(6)
    expect(st.text).toBe('正在保存项目…')
    expect(st.finished).toBe(true)
  })

  test('解析前已取消：不建项目、不落盘，响应带 cancelled', async () => {
    const id = newId('cancel')
    taskOf(new Request(BASE + '/api/parse', { method: 'POST', headers: { 'x-task-id': id } }), 6)
    await apiTaskCancel(new Request(BASE + '/api/task/cancel', { method: 'POST', body: JSON.stringify({ id }) }))
    const before = listProjects().length
    const res = await handle(new Request(BASE + '/api/parse', { method: 'POST', headers: { 'x-task-id': id }, body: outlineForm() }))
    const body = await json(res)
    expect(body.ok).toBe(false)
    expect(body.cancelled).toBe(true)
    expect(listProjects().length).toBe(before)
  })
})

describe('M42 分批渲染的异步版', () => {
  const SPEC = readFileSync(join(import.meta.dir, '../模板/测试说明模板.docx'))
  const c1: RawCase = {
    itemId: 'XQ_SU_DEMO_SU01', name: '配置查询正常功能', summary: '查询综述。',
    steps: [{ no: 1, text: '启动软件，进入配置管理界面。' }, { no: 2, text: '输入配置标识，点击查询键；' }]
  }
  const c2: RawCase = {
    itemId: 'XQ_SU_DEMO_SU02', name: '配置新增正常功能', summary: '新增综述。',
    steps: [{ no: 1, text: '点击新增按钮，查看新增配置是否显示；' }]
  }
  const item: TestItem = {
    name: '甲设备配置管理', itemId: 'XQ_SU_DEMO', chapter: '6.2.1.4.1.1',
    path: [{ level: 4, text: '功能测试' }, { level: 5, text: '甲设备功能测试' }, { level: 6, text: '甲设备配置管理' }],
    typeName: '功能测试', groupName: '甲设备功能测试', itemName: '甲设备配置管理',
    description: { shared: null, entries: [] }, cases: [c1, c2], criteriaCases: [],
    traceSrs: { chapter: '4.3.1.2', desc: '甲设备配置管理' }, traceRaw: '', priority: '', reqDesc: '', descRaw: '', methodRaw: '', sufficientRaw: '', criteriaRaw: ''
  }
  const outline: ParsedOutline = { items: [item], issues: [], stats: { items: 1, cases: 2, steps: 3 } }
  const cases = convertToTemplateData(outline, { ...DEFAULT_PARAMS, tester: '张三', monitor: '李四' }).cases
  const data = {
    cases,
    caselist: cases.map((c, i) => ({ no: i + 1, mingcheng: c.mingcheng, caseId: c.caseId, summary: c.summary })),
    traceRows: cases.map((c, i) => ({
      no: i + 1, srsChapter: c.srsChapter, srsDesc: c.srsDesc, outlineChapter: c.chapter,
      itemName: c.itemName, itemItemId: c.itemItemId, caseName: c.mingcheng, caseId: c.caseId
    })),
    configName: '某软件配置项'
  }
  const loops = [
    { field: 'caselist', begin: '_CL_BEGIN_', end: '_CL_END_', batchSize: 1 },
    { field: 'traceRows', begin: '_TR_BEGIN_', end: '_TR_END_', batchSize: 1 },
    { field: 'cases', begin: '_CT_BEGIN_', end: '_CT_END_', batchSize: 1 }
  ]

  test('产物与同步版逐字节相同；每批之后回调一次（2 + 2 + 2 批）', async () => {
    const sync = renderTemplateBatched(SPEC, data, loops)
    const seen: Array<[number, number]> = []
    const asyncBuf = await renderTemplateBatchedAsync(SPEC, data, loops, async (done, total) => { seen.push([done, total]) })
    expect(Buffer.compare(sync, asyncBuf)).toBe(0)
    expect(seen.length).toBe(6)
    expect(seen[seen.length - 1]).toEqual([6, 6])
  })

  test('批与批之间抛错即中止（取消在批次边界生效）', async () => {
    let n = 0
    await expect(renderTemplateBatchedAsync(SPEC, data, loops, async () => { if (++n === 2) throw new TaskCancelled() })).rejects.toThrow('已取消')
    expect(n).toBe(2)
  })
})

describe('M42 打开产物所在文件夹', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'cc-m42-root-')))
  mkdirSync(join(root, '生成', 'abc'), { recursive: true })
  writeFileSync(join(root, '生成', 'abc', 'f.docx'), 'x')
  writeFileSync(join(root + '-outside.docx'), 'x')

  test('只接受数据目录内的路径：目录本身、目录内文件通过；越界、不存在、空路径拒绝', () => {
    expect(resolveInDataRoot(join(root, '生成', 'abc', 'f.docx'), root)).toBe(join(root, '生成', 'abc', 'f.docx'))
    expect(resolveInDataRoot('.', root)).toBe(root)
    expect(resolveInDataRoot('生成/abc', root)).toBe(join(root, '生成', 'abc'))
    expect(resolveInDataRoot(join(root, '..', root + '-outside.docx'), root)).toBeNull()
    expect(resolveInDataRoot(join(root, '生成', '..', '..', root + '-outside.docx'), root)).toBeNull()
    expect(resolveInDataRoot(join(root, '不存在.docx'), root)).toBeNull()
    expect(resolveInDataRoot('', root)).toBeNull()
    expect(resolveInDataRoot('a\0b', root)).toBeNull()
  })

  test('打开命令：Windows 选中文件 / 打开目录；Linux 打开所在目录；没有 xdg-open 时没有命令', () => {
    expect(openCommand('win32', 'C:\\a b\\f.docx', true, false)).toEqual(['explorer.exe', '/select,"C:\\a b\\f.docx"'])
    expect(openCommand('win32', 'C:\\a b', false, false)).toEqual(['explorer.exe', 'C:\\a b'])
    expect(openCommand('linux', '/数据/生成/f.docx', true, true)).toEqual(['xdg-open', '/数据/生成'])
    expect(openCommand('linux', '/数据', false, true)).toEqual(['xdg-open', '/数据'])
    expect(openCommand('linux', '/数据', false, false)).toBeNull()
  })

  test('接口：非本机 Host 一律 403；数据目录外的路径 400（不真的去打开窗口）', async () => {
    const h = { 'content-type': 'application/json' }
    const evil = await handle(new Request('http://evil.example.com/api/open-folder', { method: 'POST', headers: h, body: JSON.stringify({ path: '' }) }))
    expect(evil.status).toBe(403)
    const outside = await handle(new Request(BASE + '/api/open-folder', { method: 'POST', headers: h, body: JSON.stringify({ path: join(DATA, '..', 'x.docx') }) }))
    expect(outside.status).toBe(400)
    const missing = await handle(new Request(BASE + '/api/open-folder', { method: 'POST', headers: h, body: JSON.stringify({ path: join(DATA, '生成', '没有这个.docx') }) }))
    expect(missing.status).toBe(400)
  })
})

describe('M42 小工具：提取标题上限从 3 提到 12', () => {
  test('四个标题都提取', async () => {
    const spec: DocSpec = {
      content: [{
        kind: 'tbl',
        rows: [
          [{ text: '设计人员' }, { text: '张三' }, { text: '监测人员' }, { text: '李四' }],
          [{ text: '测试时间' }, { text: '2026-08-18' }, { text: '版本' }, { text: 'V1.0' }]
        ]
      }]
    }
    const fd = new FormData()
    fd.append('file', new File([new Uint8Array(buildDocxBuffer(spec))], 'x.docx'))
    fd.append('labels', JSON.stringify(['设计人员', '监测人员', '测试时间', '版本']))
    const body = await json(await handle(new Request(BASE + '/api/tools/cells/extract', { method: 'POST', body: fd })))
    expect(body.ok).toBe(true)
    expect(body.rows).toEqual([['张三', '李四', '2026-08-18', 'V1.0']])
  })
})

describe('M42 大模型任务：不带任务号只回「有没有在跑」', () => {
  test('没有任务时 active=false', async () => {
    const body = await json(await handle(new Request(BASE + '/api/report/llm/status')))
    expect(body.ok).toBe(true)
    expect(body.active).toBe(false)
  })
})

describe('M42 追踪表手工修改的本地留存', () => {
  const spec = (): TraceTable => ({
    type: 'report',
    heads: [{ group: '序号', cols: ['序号'] }, { group: '结果', cols: ['执行结果'] }],
    rows: [{ cells: ['1', '通过'], span: [1, 1] }, { cells: ['2', ''], span: [1, 1] }],
    vars: ['no', 'execResult'],
    editableVars: ['execResult']
  })

  test('记录修改：原值只在第一次记下；改回原值就删掉记录', () => {
    const edits: TraceEdits = {}
    recordTraceEdit(edits, 1, 'execResult', '不通过', '')
    expect(countTraceEdits(edits)).toBe(1)
    recordTraceEdit(edits, 1, 'execResult', '待定', '')
    expect(edits['1'].execResult).toEqual({ v: '待定', o: '' })
    recordTraceEdit(edits, 1, 'execResult', '', '')
    expect(countTraceEdits(edits)).toBe(0)
    recordTraceEdit(edits, 0, 'execResult', '通过', '通过')
    expect(countTraceEdits(edits)).toBe(0)
  })

  test('写回只碰可编辑列与存在的行；清除时还原成解析原值', () => {
    const s = spec()
    const edits: TraceEdits = {}
    recordTraceEdit(edits, 1, 'execResult', '待定', '')
    recordTraceEdit(edits, 0, 'no', '9', '1') // 序号列不可编辑
    recordTraceEdit(edits, 7, 'execResult', '越界', '') // 行不存在
    expect(applyTraceEdits(s, edits)).toBe(1)
    expect(s.rows[1].cells[1]).toBe('待定')
    expect(s.rows[0].cells[0]).toBe('1')
    expect(revertTraceEdits(s, edits)).toBe(1)
    expect(s.rows[1].cells[1]).toBe('')
  })

  test('存取往返；清空后删键；损坏内容按没有留存处理', () => {
    const map = new Map<string, string>()
    const store = {
      getItem: (k: string): string | null => map.get(k) ?? null,
      setItem: (k: string, v: string): void => { map.set(k, v) },
      removeItem: (k: string): void => { map.delete(k) }
    }
    const key = traceEditsKey('report', 'h1', 'h2')
    const edits: TraceEdits = {}
    recordTraceEdit(edits, 3, 'execResult', '不通过', '通过')
    saveTraceEdits(store, key, edits)
    expect(loadTraceEdits(store, key)).toEqual(edits)
    saveTraceEdits(store, key, {})
    expect(map.size).toBe(0)
    map.set(key, '{坏')
    expect(loadTraceEdits(store, key)).toEqual({})
    map.set(key, JSON.stringify({ '0': { execResult: { v: 1 } } }))
    expect(loadTraceEdits(store, key)).toEqual({})
  })
})

describe('M42 浅色主题文字对比度（WCAG AA 4.5:1）', () => {
  const css = readFileSync(join(import.meta.dir, '../web/src/design.css'), 'utf8')
  const main = readFileSync(join(import.meta.dir, '../web/src/main.ts'), 'utf8')
  const lin = (c: number): number => { const x = c / 255; return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4) }
  const lum = (hex: string): number => {
    const n = parseInt(hex.slice(1), 16)
    return 0.2126 * lin(n >> 16 & 255) + 0.7152 * lin(n >> 8 & 255) + 0.0722 * lin(n & 255)
  }
  const ratio = (a: string, b: string): number => {
    const x = lum(a); const y = lum(b)
    return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
  }
  const block = (text: string, start: string): string => {
    const i = text.indexOf(start)
    return text.slice(i, text.indexOf('\n}', i))
  }
  const token = (text: string, name: string): string => {
    const m = new RegExp('--' + name + ':\\s*(#[0-9a-fA-F]{6})').exec(text)
    if (m === null) throw new Error('缺少 --' + name)
    return m[1].toLowerCase()
  }
  const light = block(css, ':root {')
  const dark = block(css, '.v-theme--dark {')

  test('次要文字与强调文字在白底、浅底、页底上都达标', () => {
    for (const name of ['cn-muted', 'cn-subtle', 'cn-accent-text']) {
      for (const bg of ['#ffffff', '#f7fbff', '#eef5fc']) {
        expect(ratio(token(light, name), bg)).toBeGreaterThanOrEqual(4.5)
      }
    }
  })

  test('深色主题的强调文字在表面与强调浅底上达标', () => {
    expect(ratio(token(dark, 'cn-accent-text'), token(dark, 'cn-surface'))).toBeGreaterThanOrEqual(4.5)
    expect(ratio(token(dark, 'cn-accent-text'), token(dark, 'cn-accent-soft'))).toBeGreaterThanOrEqual(4.5)
  })

  test('实心错误按钮的文字达标（浅色主题白字；深色主题深色字）', () => {
    const lightErr = /error:\s*'(#[0-9A-Fa-f]{6})'/.exec(main.slice(main.indexOf('light: {')))![1].toLowerCase()
    const darkErr = /error:\s*'(#[0-9A-Fa-f]{6})'/.exec(main.slice(main.indexOf('dark: {')))![1].toLowerCase()
    expect(ratio('#ffffff', lightErr)).toBeGreaterThanOrEqual(4.5)
    expect(ratio('#2a0a10', darkErr)).toBeGreaterThanOrEqual(4.5)
  })
})

describe('M42 列表折叠', () => {
  test('默认只显示前 limit 项；展开看全部；数据源换了回到折叠态', async () => {
    const src = ref([1, 2, 3, 4, 5])
    const f = useFold(() => src.value, 2)
    expect(f.shown.value).toEqual([1, 2])
    expect(f.hidden.value).toBe(3)
    expect(f.expanded.value).toBe(false)
    f.toggle()
    expect(f.shown.value).toEqual([1, 2, 3, 4, 5])
    src.value = [9]
    await nextTick()
    expect(f.expanded.value).toBe(false)
    expect(f.shown.value).toEqual([9])
    expect(f.hidden.value).toBe(0)
  })

  test('告警清单超过 50 行才折叠（用户 2026-12-31 拍板的阈值）', () => {
    const sfc = readFileSync(join(import.meta.dir, '../web/src/components/IssueList.vue'), 'utf8')
    expect(Number(/limit:\s*(\d+)/.exec(sfc)![1])).toBe(50)
  })
})

describe('M42 保存失败不再静默', () => {
  test('服务端拒绝（ok:false）时 saveEdits / saveSettings 抛错', async () => {
    const real = globalThis.fetch
    globalThis.fetch = (async (url: string | URL | Request) => new Response(
      JSON.stringify(String(url).includes('/api/edits') ? { ok: false, error: '项目标识无效' } : { ok: false }),
      { status: 400 }
    )) as unknown as typeof fetch
    try {
      await expect(saveEdits({ name: 'x', hash: 'h' }, [], null)).rejects.toThrow('项目标识无效')
      await expect(saveSettings({ ...DEFAULT_PARAMS }, 'light')).rejects.toThrow('保存失败')
    } finally {
      globalThis.fetch = real
    }
  })
})

describe('M42 同名项目去重与删除', () => {
  const mk = (id: string, name: string, updatedAt: string, sourceType?: ProjectMeta['sourceType']): ProjectMeta => ({
    id, name, hash: id + '0000000', addedAt: updatedAt, updatedAt, hasSource: true, sourceType, stats: null, progress: null
  })
  test('去重只留最新一份；同名同类型的旧版本可由 sameNameSiblings 取出，异名/异类型不算', () => {
    const all = [
      mk('aaaaaaaaaaaa', '大纲.docx', '2027-01-01T00:00:02Z', 'outline'),
      mk('bbbbbbbbbbbb', '大纲.docx', '2027-01-01T00:00:01Z', 'outline'),
      mk('cccccccccccc', '大纲.docx', '2027-01-01T00:00:03Z', 'record'),
      mk('dddddddddddd', '其它.docx', '2027-01-01T00:00:04Z', 'outline')
    ]
    const top = dedupeByName(all.filter(x => (x.sourceType ?? 'outline') === 'outline'))
    expect(top.map(x => x.id)).toEqual(['dddddddddddd', 'aaaaaaaaaaaa'])
    expect(sameNameSiblings(all, top[1]).map(x => x.id)).toEqual(['bbbbbbbbbbbb'])
    expect(sameNameSiblings(all, top[0])).toEqual([])
  })
})

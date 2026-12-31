/**
 * 长任务通道（2026-12-31 易用性优化）：解析 / 生成这类耗时操作的真实阶段进度与取消。
 *
 * 前端发长请求时带 X-Task-Id；处理函数在每个阶段前调 phase()：
 *   让出事件循环（进度轮询与取消请求趁这个空隙被处理）→ 发布阶段文字 → 已取消就抛 TaskCancelled。
 * 阶段本体仍是同步代码（跑完才会再让出），所以取消在阶段边界生效；
 * 不带任务号的请求（老前端、现有测试）不建任务、不让出，行为与耗时完全不变。
 */
import { appendLog } from '../log.ts'

export interface Task {
  id: string
  /** 请求信号：客户端断开（点取消）后为 aborted */
  signal: AbortSignal
  /** 当前第几步 / 共几步（0 = 未声明，界面不显示步骤） */
  step: number
  steps: number
  text: string
  /** 确定进度（分批渲染等）；total 为 0 表示这一步没法给百分比 */
  done: number
  total: number
  cancelled: boolean
  finished: boolean
  ts: number
}

const tasks = new Map<string, Task>()
const ID_RE = /^[A-Za-z0-9_-]{8,64}$/
/** 结束的任务保留 10 分钟（迟到的轮询还能读到），之后清掉 */
const KEEP_MS = 10 * 60 * 1000

export class TaskCancelled extends Error {
  constructor() {
    super('已取消')
    this.name = 'TaskCancelled'
  }
}
export function isCancelled(e: unknown): boolean {
  return e instanceof TaskCancelled
}

function create(id: string, req: Request, steps: number): Task {
  const now = Date.now()
  for (const [k, v] of tasks) if (now - v.ts > KEEP_MS) tasks.delete(k)
  const t: Task = {
    id: id, signal: req.signal, step: 0, steps: steps, text: '', done: 0, total: 0,
    cancelled: false, finished: false, ts: now
  }
  tasks.set(id, t)
  return t
}

/** 取（或建）请求对应的任务；请求没带 X-Task-Id 就是 null。steps 在第一步开始前可补声明 */
export function taskOf(req: Request, steps = 0): Task | null {
  const id = req.headers.get('x-task-id') ?? ''
  if (!ID_RE.test(id)) return null
  let t = tasks.get(id)
  if (t === undefined || t.finished) t = create(id, req, steps)
  else if (steps > 0 && t.step === 0) t.steps = steps
  return t
}

/** 让出事件循环并检查取消；done / total 给出时同时发布确定进度 */
export async function tick(t: Task | null, done?: number, total?: number): Promise<void> {
  if (t === null) return
  await new Promise<void>(r => setTimeout(r, 0))
  if (t.cancelled || t.signal.aborted) throw new TaskCancelled()
  if (done !== undefined && total !== undefined) {
    t.done = done
    t.total = total
  }
}

/** 进入一个阶段：让出、查取消、发布阶段文字（步骤计数 +1，上一步的百分比清零） */
export async function begin(t: Task | null, text: string): Promise<void> {
  if (t === null) return
  await tick(t)
  t.step++
  t.text = text
  t.done = 0
  t.total = 0
}

/** 跑一个阶段：没有任务号就直接同步执行（零开销）；有则先 begin 再执行，阶段本体不被打断 */
export async function phase<T>(t: Task | null, text: string, fn: () => T): Promise<T> {
  if (t === null) return fn()
  await begin(t, text)
  return fn()
}

export function endTask(t: Task | null): void {
  if (t === null) return
  t.finished = true
  t.ts = Date.now()
}

/** GET /api/task?id=：阶段文字与进度（只回给同源页面） */
export function apiTaskStatus(req: Request, url: URL): Response {
  const origin = req.headers.get('origin')
  if (origin !== null && origin !== '') {
    let host = ''
    try { host = new URL(origin).host } catch { host = '' }
    if (host === '' || host !== (req.headers.get('host') ?? '')) {
      return Response.json({ ok: false, error: '拒绝跨站请求' }, { status: 403 })
    }
  }
  const t = tasks.get(url.searchParams.get('id') ?? '')
  if (t === undefined) return Response.json({ ok: false, error: '任务不存在' }, { status: 404 })
  return Response.json({
    ok: true, step: t.step, steps: t.steps, text: t.text, done: t.done, total: t.total,
    cancelled: t.cancelled, finished: t.finished
  })
}

/** POST /api/task/cancel { id }：标记取消；处理函数在下一个阶段边界抛出 TaskCancelled，不落盘、不建项目 */
export async function apiTaskCancel(req: Request): Promise<Response> {
  let id = ''
  try {
    id = String(((await req.json()) as { id?: unknown }).id ?? '')
  } catch {
    // 解析失败按任务不存在处理
  }
  const t = tasks.get(id)
  if (t !== undefined && !t.finished) {
    t.cancelled = true
    appendLog('用户取消任务 ' + id.slice(0, 8))
  }
  return Response.json({ ok: true })
}

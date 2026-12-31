import { ref } from 'vue'
import { taskCancel, taskStatus, type TaskCtx } from './api.ts'

/**
 * 长任务进度（2026-12-31 易用性优化）：显示服务端真实阶段，不再用模拟进度。
 *  - 每 500ms 轮询一次任务状态（同一时刻只有一个轮询在途）：阶段文字、步骤、确定进度都来自服务端；
 *  - 服务端还没给出确定进度时显示流动条纹 + 已用时；分批渲染这类有分母的阶段显示真实进度；
 *  - 「取消」中断请求并通知服务端在下一个阶段边界停下（不落盘、不建项目）。
 * 150ms 内完成的任务不弹遮罩；inline = true 时不弹遮罩（进度写在页面内的上传区 / 生成卡片上）。
 */
export const progress = ref({
  /** 全屏遮罩是否显示 */
  active: false,
  /** 没有确定进度（流动条纹） */
  indeterminate: true,
  pct: 0,
  text: '',
  elapsed: 0,
  step: 0,
  steps: 0,
  done: 0,
  total: 0,
  cancellable: false,
  cancelling: false
})

export class Cancelled extends Error {
  constructor() {
    super('已取消')
    this.name = 'Cancelled'
  }
}
export function isCancelled(e: unknown): boolean {
  return e instanceof Cancelled
}

let controller: AbortController | null = null
let currentId = ''

function newTaskId(): string {
  try {
    return crypto.randomUUID()
  } catch {
    return 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 12)
  }
}

/** 取消当前任务（没有任务在跑时什么也不做） */
export function cancelProgress(): void {
  if (controller === null || progress.value.cancelling) return
  progress.value.cancelling = true
  void taskCancel(currentId).catch(() => {})
  controller.abort()
}

export async function runWithProgress<T>(
  task: (ctx: TaskCtx) => Promise<T>,
  opts: { text: string; inline?: boolean }
): Promise<T> {
  const ac = new AbortController()
  controller = ac
  currentId = newTaskId()
  const ctx: TaskCtx = { signal: ac.signal, taskId: currentId }
  progress.value = {
    active: false, indeterminate: true, pct: 0, text: opts.text, elapsed: 0,
    step: 0, steps: 0, done: 0, total: 0, cancellable: true, cancelling: false
  }
  let finished = false
  const showTimer = setTimeout(() => { if (!opts.inline) progress.value.active = true }, 150)
  const clock = setInterval(() => { progress.value.elapsed += 1 }, 1000)
  let polling = false
  const pollTimer = setInterval(() => {
    if (polling || finished) return
    polling = true
    taskStatus(currentId).then(s => {
      if (finished || !s.ok || s.text === '') return
      const p = progress.value
      p.text = s.text
      p.step = s.step
      p.steps = s.steps
      p.done = s.done
      p.total = s.total
      p.indeterminate = s.total === 0
      p.pct = s.total === 0 ? 0 : Math.round((s.done / s.total) * 100)
    }).catch(() => {}).finally(() => { polling = false })
  }, 500)
  try {
    return await task(ctx)
  } catch (e) {
    if (ac.signal.aborted || (e instanceof DOMException && e.name === 'AbortError')) throw new Cancelled()
    throw e
  } finally {
    finished = true
    clearTimeout(showTimer)
    clearInterval(clock)
    clearInterval(pollTimer)
    progress.value.active = false
    if (controller === ac) controller = null
  }
}

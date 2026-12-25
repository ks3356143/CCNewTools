import { ref } from 'vue'

/** 全局模拟进度（2026-12-25 用户需求：所有工具都像工具一那样有进度条）。
 *  模拟进度、不是服务端真实进度：有分母就按分母推进到 92%，没有分母就流动条纹；任务完成跳 100%。 */
export const progress = ref({ active: false, indeterminate: false, pct: 0, text: '', elapsed: 0 })

/** 跑一个任务并显示模拟进度。任务完成跳 100% 后关闭；抛错立即关闭（错误由调用方自己提示）。
 *  150ms 内完成的操作不弹遮罩，避免小文档一闪而过。 */
export async function runWithProgress<T>(
  task: () => Promise<T>,
  opts: { total?: number; label?: (done: number, total: number) => string; text?: string } = {}
): Promise<T> {
  const total = Math.max(0, Math.floor(opts.total ?? 0))
  progress.value = { active: false, indeterminate: total === 0, pct: 0, text: opts.text ?? '正在处理…', elapsed: 0 }
  let shown = false
  let finished = false
  const showTimer = setTimeout(() => { shown = true; progress.value.active = true }, 150)
  const clock = setInterval(() => { if (shown) progress.value.elapsed += 1 }, 1000)
  const steps = Math.min(total, 200)
  const step = steps > 0 ? Math.max(1, Math.ceil(total / steps)) : 0
  let done = 0
  void (async () => {
    while (!finished && done < total) {
      if (shown) {
        progress.value.text = opts.label ? opts.label(done, total) : progress.value.text
        progress.value.pct = Math.round((done / total) * 92)
      }
      await new Promise<void>(r => { setTimeout(r, Math.max(60, Math.min(500, 2600 / steps))) })
      done += step
    }
  })()
  try {
    const result = await task()
    finished = true
    if (shown) {
      progress.value.pct = 100
      await new Promise<void>(r => setTimeout(r, 200))
    }
    return result
  } finally {
    finished = true
    clearTimeout(showTimer)
    clearInterval(clock)
    progress.value.active = false
  }
}

if (typeof window !== 'undefined') (window as unknown as { __progress?: unknown }).__progress = progress

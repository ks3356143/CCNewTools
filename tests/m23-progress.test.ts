import { describe, test, expect, afterEach } from 'bun:test'
import { progress, runWithProgress, cancelProgress, isCancelled } from '../web/src/progress.ts'

/** M23 长任务进度（2026-12-31 易用性优化）：服务端真实阶段 + 轮询 + 取消（原来的模拟进度已删） */

const wait = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))
const realFetch = globalThis.fetch
afterEach(() => { globalThis.fetch = realFetch })

describe('M23 长任务进度', () => {
  test('运行中显示遮罩与初始文字；完成或失败后遮罩关闭，错误抛给调用方', async () => {
    const p = runWithProgress(async () => { await wait(300); return 'ok' }, { text: '正在解析文档…' })
    await wait(220)
    expect(progress.value.active).toBe(true)
    expect(progress.value.indeterminate).toBe(true)
    expect(progress.value.text).toBe('正在解析文档…')
    expect(await p).toBe('ok')
    expect(progress.value.active).toBe(false)
    let caught = ''
    try {
      await runWithProgress(async () => { await wait(250); throw new Error('boom') }, { text: 'x' })
    } catch (e) {
      caught = e instanceof Error ? e.message : String(e)
    }
    expect(caught).toBe('boom')
    expect(progress.value.active).toBe(false)
  })

  test('150ms 内完成不弹遮罩；inline 模式始终不弹遮罩', async () => {
    const quick = runWithProgress(async () => 1, { text: 'x' })
    await wait(60)
    expect(progress.value.active).toBe(false)
    expect(await quick).toBe(1)
    const inline = runWithProgress(async () => { await wait(300) }, { text: 'y', inline: true })
    await wait(220)
    expect(progress.value.active).toBe(false)
    expect(progress.value.text).toBe('y')
    await inline
  })

  test('轮询到服务端的阶段与确定进度后，文字、步骤与百分比跟着变', async () => {
    globalThis.fetch = (async () => new Response(JSON.stringify({
      ok: true, step: 2, steps: 5, text: '正在渲染测试说明…', done: 3, total: 10, cancelled: false, finished: false
    }))) as unknown as typeof fetch
    const p = runWithProgress(async () => { await wait(900) }, { text: '正在准备生成…' })
    await wait(700)
    expect(progress.value.text).toBe('正在渲染测试说明…')
    expect(progress.value.step).toBe(2)
    expect(progress.value.steps).toBe(5)
    expect(progress.value.indeterminate).toBe(false)
    expect(progress.value.pct).toBe(30)
    await p
  })

  test('取消：中断请求并抛出 Cancelled；没有任务时取消什么也不做', async () => {
    const p = runWithProgress(ctx => new Promise<void>((_, rej) => {
      ctx.signal?.addEventListener('abort', () => rej(new DOMException('aborted', 'AbortError')))
    }), { text: 'x' })
    await wait(200)
    cancelProgress()
    expect(progress.value.cancelling).toBe(true)
    let cancelled = false
    try { await p } catch (e) { cancelled = isCancelled(e) }
    expect(cancelled).toBe(true)
    expect(progress.value.active).toBe(false)
    expect(() => cancelProgress()).not.toThrow()
  })
})

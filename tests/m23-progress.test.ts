import { describe, test, expect } from 'bun:test'
import { progress, runWithProgress } from '../web/src/progress.ts'

/** M23 全局模拟进度（2026-12-25 用户需求：所有工具都像工具一那样有进度条；模拟进度，非服务端真实进度） */

const wait = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))

describe('M23 全局模拟进度', () => {
  test('有分母：运行中显示进度（封顶 92%），完成跳 100% 后关闭', async () => {
    const p = runWithProgress(async () => { await wait(450); return 'ok' }, { total: 10, label: (d, t) => `第 ${d + 1}/${t} 步` })
    await wait(300)
    expect(progress.value.active).toBe(true)
    expect(progress.value.indeterminate).toBe(false)
    expect(progress.value.pct).toBeGreaterThan(0)
    expect(progress.value.pct).toBeLessThanOrEqual(92)
    expect(progress.value.text).toContain('10 步')
    expect(await p).toBe('ok')
    expect(progress.value.active).toBe(false)
  })

  test('无分母：流动条纹（indeterminate），文本可指定', async () => {
    const p = runWithProgress(async () => { await wait(300) }, { text: '正在解析文档…' })
    await wait(220)
    expect(progress.value.active).toBe(true)
    expect(progress.value.indeterminate).toBe(true)
    expect(progress.value.text).toBe('正在解析文档…')
    await p
    expect(progress.value.active).toBe(false)
  })

  test('150ms 内完成不弹遮罩；失败立即关闭并把错误抛给调用方', async () => {
    const quick = runWithProgress(async () => 1, { total: 5 })
    await wait(60)
    expect(progress.value.active).toBe(false)
    expect(await quick).toBe(1)
    let caught = ''
    try {
      await runWithProgress(async () => { await wait(250); throw new Error('boom') }, { total: 5 })
    } catch (e) {
      caught = e instanceof Error ? e.message : String(e)
    }
    expect(caught).toBe('boom')
    expect(progress.value.active).toBe(false)
  })
})

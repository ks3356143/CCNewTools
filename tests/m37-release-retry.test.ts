import { describe, test, expect } from 'bun:test'
import { 带重试, 网络抖动 } from '../scripts/发版.ts'

/** M37 发版脚本网络抖动重试（2026-12-30 v1.11.8 发版第 7 步实测遇到代理 EOF）：判据不变，只是多试几次 */

describe('M37 发版脚本：网络抖动重试', () => {
  test('一次成功不重试', () => {
    let n = 0
    expect(带重试(() => { n++; return 'ok' }, 网络抖动, 5, 0)).toBe('ok')
    expect(n).toBe(1)
  })

  test('抖动后成功', () => {
    let n = 0
    const r = 带重试(() => {
      n++
      if (n < 3) throw new Error('Post "https://api.github.com/graphql": EOF')
      return 'ok'
    }, 网络抖动, 5, 0)
    expect(r).toBe('ok')
    expect(n).toBe(3)
  })

  test('非抖动错误立即抛出，不重试', () => {
    let n = 0
    expect(() => 带重试(() => { n++; throw new Error('HTTP 422: Validation Failed') }, 网络抖动, 5, 0)).toThrow('422')
    expect(n).toBe(1)
  })

  test('次数用尽抛最后一次错误', () => {
    let n = 0
    expect(() => 带重试(() => { n++; throw new Error('Get "https://api.github.com/...": EOF') }, 网络抖动, 3, 0)).toThrow('EOF')
    expect(n).toBe(3)
  })
})

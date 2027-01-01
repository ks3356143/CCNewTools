import { describe, test, expect } from 'bun:test'

/** M43 浏览器内置方法补齐（2027-01-01）：Edge 100 没有 toSorted / toReversed / toSpliced，Vuetify 组件会用到 */

describe('M43 compat：缺内置方法时补齐', () => {
  test('原生方法先摘掉再引入 compat，行为与原生一致且不改原数组', async () => {
    const proto = Array.prototype as unknown as Record<string, unknown>
    const native = { toSorted: proto.toSorted, toReversed: proto.toReversed, toSpliced: proto.toSpliced }
    delete proto.toSorted
    delete proto.toReversed
    delete proto.toSpliced
    try {
      await import('../web/src/compat.ts')
      const a = [3, 1, 2]
      expect((a as unknown as { toSorted(c?: (x: number, y: number) => number): number[] }).toSorted((x, y) => x - y)).toEqual([1, 2, 3])
      expect((a as unknown as { toSorted(): number[] }).toSorted()).toEqual([1, 2, 3])
      expect((a as unknown as { toReversed(): number[] }).toReversed()).toEqual([2, 1, 3])
      expect((a as unknown as { toSpliced(s: number, d: number, ...i: number[]): number[] }).toSpliced(1, 1, 9, 8)).toEqual([3, 9, 8, 2])
      expect((a as unknown as { toSpliced(s: number): number[] }).toSpliced(1)).toEqual([3])
      expect(a).toEqual([3, 1, 2])
    } finally {
      proto.toSorted = native.toSorted
      proto.toReversed = native.toReversed
      proto.toSpliced = native.toSpliced
    }
  })

  test('原生方法在时不动它', async () => {
    const before = Array.prototype.toSorted
    await import('../web/src/compat.ts')
    expect(Array.prototype.toSorted).toBe(before)
  })
})

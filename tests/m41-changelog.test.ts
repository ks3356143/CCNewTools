import { describe, test, expect } from 'bun:test'
import { CHANGELOG } from '../web/src/changelog.ts'

/** M41 首页「更新日志」数据（2026-12-31 用户）：最近 10 个二段版本，三段版本累计到所属的二段版本 */

const nums = (v: string): number[] => v.split('.').map(Number)

describe('M41 更新日志数据', () => {
  test('最多 10 个二段版本，新的在前', () => {
    expect(CHANGELOG.length).toBeGreaterThan(0)
    expect(CHANGELOG.length).toBeLessThanOrEqual(10)
    for (let i = 1; i < CHANGELOG.length; i++) {
      const a = nums(CHANGELOG[i - 1].version)
      const b = nums(CHANGELOG[i].version)
      expect(a[0] > b[0] || (a[0] === b[0] && a[1] > b[1])).toBe(true)
    }
  })

  test('每条是二段版本；下面的三段版本都归属它，从旧到新', () => {
    for (const e of CHANGELOG) {
      expect(e.version).toMatch(/^\d+\.\d+$/)
      expect(e.date).toMatch(/^\d{4}-\d{2}-\d{2}$/)
      expect(e.items.length).toBeGreaterThan(0)
      e.items.forEach((it, i) => {
        expect(it.version).toMatch(/^\d+\.\d+\.\d+$/)
        expect(it.version.startsWith(e.version + '.')).toBe(true)
        expect(it.text.trim()).not.toBe('')
        if (i > 0) expect(nums(it.version)[2]).toBeGreaterThan(nums(e.items[i - 1].version)[2])
      })
    }
  })
})

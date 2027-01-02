import { describe, test, expect } from 'bun:test'
import { mkdtempSync, readFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { writeFileAtomic } from '../src/server/atomic.ts'

describe('M50 原子写', () => {
  test('写入目标文件、覆盖旧内容、不留 .tmp', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cc-atomic-'))
    const p = join(dir, 'a.json')
    writeFileAtomic(p, '{"a":1}')
    expect(readFileSync(p, 'utf8')).toBe('{"a":1}')
    writeFileAtomic(p, JSON.stringify({ b: 2 }))
    expect(readFileSync(p, 'utf8')).toBe('{"b":2}')
    expect(readdirSync(dir)).toEqual(['a.json'])
  })
})

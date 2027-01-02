import { describe, test, expect } from 'bun:test'
import type { PathEntry } from '../src/core/domain.ts'
import { assignHeadSlots, fitHeadPath, HEAD_SLOT_KEYS, MIRROR_SLOT_KEYS } from '../src/core/convert/slots.ts'
import { mirrorSlots } from '../src/core/regress/build.ts'

/** M48 标题槽位三处合一（2027-01-02）：assignHeadSlots 公共规则与回归镜像槽位兼容 */

const pe = (text: string): PathEntry => ({ level: 1, text: text })
const fresh = (): string[] => ['', '', '', '', '', '', '', '']

describe('M48 assignHeadSlots', () => {
  test('路径逐层映射到槽位；同前缀下一行不再输出', () => {
    const prev = fresh()
    const a = assignHeadSlots([pe('功能测试'), pe('子系统'), pe('项名')], prev, HEAD_SLOT_KEYS)
    expect(a).toEqual({ head2: '功能测试', head3: '子系统', head4: '项名' })
    const b = assignHeadSlots([pe('功能测试'), pe('子系统'), pe('项名2')], prev, HEAD_SLOT_KEYS)
    expect(b).toEqual({ head4: '项名2' })
  })

  test('相邻同名层去重（静态类型项名=类型名）', () => {
    const prev = fresh()
    expect(assignHeadSlots([pe('文档审查'), pe('文档审查')], prev, HEAD_SLOT_KEYS)).toEqual({ head2: '文档审查' })
  })

  test('collapse 收拢：同一祖先下重复出现的类型/容器不重复出标题，前缀推进、项照常落位', () => {
    const prev = fresh()
    const seen = new Set<string>()
    const collapse = (s: number, text: string, anc: string): boolean => {
      const k = s + '\0' + anc + '\0' + text
      if (seen.has(k)) return true
      seen.add(k)
      return false
    }
    expect(assignHeadSlots([pe('容器X'), pe('功能测试'), pe('项一')], prev, HEAD_SLOT_KEYS, collapse))
      .toEqual({ head2: '容器X', head3: '功能测试', head4: '项一' })
    expect(assignHeadSlots([pe('容器X'), pe('文档审查'), pe('项二')], prev, HEAD_SLOT_KEYS, collapse))
      .toEqual({ head3: '文档审查', head4: '项二' })
    // 容器X 下「功能测试」再次出现：不重复出标题，项直接挂回首次的「功能测试」下
    expect(assignHeadSlots([pe('容器X'), pe('功能测试'), pe('项三')], prev, HEAD_SLOT_KEYS, collapse))
      .toEqual({ head4: '项三' })
  })

  test('fitHeadPath：超长丢最浅层、保留最深 max 层；未超长原样返回', () => {
    const p = ['L1', 'L2', 'L3', 'L4', 'L5', 'L6', 'L7', 'L8', 'L9'].map(pe)
    const t = fitHeadPath(p, HEAD_SLOT_KEYS.length)
    expect(t.dropped).toBe(true)
    expect(t.path.map(x => x.text)).toEqual(['L2', 'L3', 'L4', 'L5', 'L6', 'L7', 'L8', 'L9'])
    const same = fitHeadPath(p.slice(0, 8), HEAD_SLOT_KEYS.length)
    expect(same.dropped).toBe(false)
    expect(same.path.length).toBe(8)
  })
})

describe('M48 回归镜像槽位 mirrorSlots（走同一实现）', () => {
  const state = (): { prev: string[] } => ({ prev: ['', '', '', '', '', '', ''] })

  test('h3~h9 七档：共前缀抑制、相邻同名去重、超 7 层丢最浅', () => {
    expect(mirrorSlots([pe('容器'), pe('功能测试'), pe('子系统'), pe('项名')], state()))
      .toEqual({ h3: '容器', h4: '功能测试', h5: '子系统', h6: '项名', h7: '', h8: '', h9: '' })
    expect(mirrorSlots([pe('文档审查'), pe('文档审查')], state()))
      .toEqual({ h3: '文档审查', h4: '', h5: '', h6: '', h7: '', h8: '', h9: '' })
    const deep = mirrorSlots(['L1', 'L2', 'L3', 'L4', 'L5', 'L6', 'L7', 'L8'].map(pe), state())
    expect(deep).toEqual({ h3: 'L2', h4: 'L3', h5: 'L4', h6: 'L5', h7: 'L6', h8: 'L7', h9: 'L8' })
    // 槽位键表与接口对齐
    expect(MIRROR_SLOT_KEYS.length).toBe(7)
  })
})

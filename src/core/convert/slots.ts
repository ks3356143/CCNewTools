/** 标题槽位映射：说明文档转换（convert）、小工具说明↔记录（doc2doc）、回归说明镜像（regress）三处共用（2027-01-02 合一）。 */
import type { PathEntry } from '../domain.ts'

/** 说明 / 记录文档标题槽位（head2~head9，8 档） */
export const HEAD_SLOT_KEYS = ['head2', 'head3', 'head4', 'head5', 'head6', 'head7', 'head8', 'head9'] as const
export type HeadSlotKey = (typeof HEAD_SLOT_KEYS)[number]
/** 回归说明镜像槽位（h3~h9，7 档；4.1 / 6 章占第 2 级，层级平移一档） */
export const MIRROR_SLOT_KEYS = ['h3', 'h4', 'h5', 'h6', 'h7', 'h8', 'h9'] as const
export type MirrorSlotKey = (typeof MIRROR_SLOT_KEYS)[number]

/** 路径超过 max 层时丢最浅的容器层、保留最深 max 层（截断告警由调用方按各工具口径给出） */
export function fitHeadPath(path: PathEntry[], max: number): { path: PathEntry[]; dropped: boolean } {
  if (path.length <= max) return { path: path, dropped: false }
  return { path: path.slice(path.length - max), dropped: true }
}

/**
 * 路径 → 标题槽位（三处共用规则）：
 * 相邻同名层去重（静态类型项名=类型名时表格直接挂类型层下）；某层路径前缀与上一行相同则不再输出
 * （prev 原地更新为上一行各层前缀）；collapse 返 true 时该层本次不输出（说明文档的容器/类型收拢），
 * 但前缀照常推进供更深槽比较。
 */
export function assignHeadSlots<K extends string>(
  path: readonly PathEntry[],
  prev: string[],
  keys: readonly K[],
  collapse?: (s: number, text: string, ancestor: string) => boolean
): Partial<Record<K, string>> {
  const out: Partial<Record<K, string>> = {}
  for (let s = 0; s < path.length && s < keys.length; s++) {
    if (s > 0 && path[s].text === path[s - 1].text) continue
    const prefix = path.slice(0, s + 1).map(p => p.text).join('\u0000')
    if (prefix === prev[s]) continue
    const anc = s === 0 ? '' : path.slice(0, s).map(p => p.text).join('\u0000')
    if (collapse !== undefined && collapse(s, path[s].text, anc)) {
      prev[s] = prefix // 收拢：不重复出标题，但前缀照常推进供更深槽比较
      continue
    }
    out[keys[s]] = path[s].text
    prev[s] = prefix
  }
  return out
}

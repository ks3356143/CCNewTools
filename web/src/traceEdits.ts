/**
 * 追踪表手工修改的本地留存（2026-12-31 易用性优化）：预览里改过的可编辑列（执行结果等）
 * 按「表类型 + 主文档哈希 + 配对文档哈希」存在浏览器 localStorage，刷新或切页签后重新解析同一份文档时自动恢复。
 * 行按全量行下标定位（同一份文档的解析结果确定）；每格记现值 v 与解析原值 o，「清除修改」时还原。
 */
import type { TraceTable } from '../../src/core/trace/table.ts'

export interface TraceEditStore {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

/** 行下标 → 变量名 → { 现值, 解析原值 } */
export type TraceEdits = Record<string, Record<string, { v: string; o: string }>>

export function traceEditsKey(type: string, primaryHash: string, alignHash: string | null): string {
  return 'cn-trace-edits:' + type + ':' + primaryHash + ':' + (alignHash ?? '')
}

export function loadTraceEdits(store: TraceEditStore, key: string): TraceEdits {
  try {
    const raw = store.getItem(key)
    if (raw === null) return {}
    const o = JSON.parse(raw) as unknown
    if (o === null || typeof o !== 'object' || Array.isArray(o)) return {}
    const out: TraceEdits = {}
    for (const [row, cols] of Object.entries(o as Record<string, unknown>)) {
      if (cols === null || typeof cols !== 'object' || Array.isArray(cols)) continue
      const rec: Record<string, { v: string; o: string }> = {}
      for (const [v, cell] of Object.entries(cols as Record<string, unknown>)) {
        const c = cell as { v?: unknown; o?: unknown } | null
        if (c !== null && typeof c === 'object' && typeof c.v === 'string' && typeof c.o === 'string') rec[v] = { v: c.v, o: c.o }
      }
      if (Object.keys(rec).length > 0) out[row] = rec
    }
    return out
  } catch {
    // 存储不可用 / 内容损坏：按没有留存处理
    return {}
  }
}

export function saveTraceEdits(store: TraceEditStore, key: string, edits: TraceEdits): void {
  try {
    if (Object.keys(edits).length === 0) store.removeItem(key)
    else store.setItem(key, JSON.stringify(edits))
  } catch {
    // 隐私模式 / 存储已满：只留内存
  }
}

/** 记一格修改：原值只在第一次改时记下；改回原值就删掉这条记录 */
export function recordTraceEdit(edits: TraceEdits, row: number, varName: string, value: string, original: string): void {
  const k = String(row)
  if (value === original) {
    const rec = edits[k]
    if (rec !== undefined) {
      delete rec[varName]
      if (Object.keys(rec).length === 0) delete edits[k]
    }
    return
  }
  const rec = (edits[k] ??= {})
  rec[varName] = { v: value, o: rec[varName]?.o ?? original }
}

export function countTraceEdits(edits: TraceEdits): number {
  let n = 0
  for (const rec of Object.values(edits)) n += Object.keys(rec).length
  return n
}

function eachCell(spec: TraceTable, edits: TraceEdits, put: (row: { cells: string[] }, col: number, cell: { v: string; o: string }) => void): number {
  const vars = spec.vars ?? spec.heads.flatMap(g => g.cols)
  let n = 0
  for (const [k, rec] of Object.entries(edits)) {
    const row = spec.rows[Number(k)]
    if (row === undefined || !Number.isInteger(Number(k))) continue
    for (const [varName, cell] of Object.entries(rec)) {
      const col = vars.indexOf(varName)
      // 只写可编辑列、只写列下标对得上的格
      if (col < 0 || spec.editableVars?.includes(varName) !== true || col >= row.cells.length) continue
      put(row, col, cell)
      n++
    }
  }
  return n
}

/** 把留存写回刚解析出的追踪表；返回恢复处数（与解析值相同的格不算） */
export function applyTraceEdits(spec: TraceTable, edits: TraceEdits): number {
  let changed = 0
  eachCell(spec, edits, (row, col, cell) => {
    if (row.cells[col] === cell.v) return
    row.cells[col] = cell.v
    changed++
  })
  return changed
}

/** 清除全部修改：还原成解析原值；返回还原处数 */
export function revertTraceEdits(spec: TraceTable, edits: TraceEdits): number {
  let changed = 0
  eachCell(spec, edits, (row, col, cell) => {
    if (row.cells[col] === cell.o) return
    row.cells[col] = cell.o
    changed++
  })
  return changed
}

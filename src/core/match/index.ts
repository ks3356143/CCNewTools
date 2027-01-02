/** 记录 ↔ 大纲用例匹配原语（工具二追踪 / 工具三回归 / 工具四报告共用）。
 *  标识归一、段级对齐、范围展开与 matchRow 主匹配；原在 core/regress/build.ts，regress 仍原样转出。 */
import type { CaseRow } from '../convert/rows.ts'
import type { RecordCase } from '../parse/record.ts'

/** 步骤结果判不通过：真实记录实测取值为 通过/未通过，兼容「不通过」写法 */
export const FAIL_RE = /不\s*通过|未\s*通过/

/** 标识去尾号：末尾的「_数字」整段剥掉，不限位数（2026-12-26 内网：记录标识常带一位尾号，如 YL_AC_TXXY_XN001_1） */
export const baseId = (id: string): string => id.replace(/_\d+$/, '')
/** 零宽字符（Word 粘贴常见 U+200B~U+200D/U+2060）不在 \s 与 trim 的空白集内——标识格里混一个就废掉整条精确匹配 */
const ZW_RE = /[\u200b-\u200d\u2060]/g
export const normText = (s: string): string => s.replace(ZW_RE, '').replace(/\s+/g, '')
/** 标识比对统一入口：Word 单元格常见首尾空白，裸相等会把「YL_A_001 」直接打成未匹配（2026-11-22 鲁棒性审查） */
export const normId = (s: string): string =>
  s.replace(ZW_RE, '')
    .replace(/\s+/g, '')
    .replace(/[Ａ-Ｚａ-ｚ０-９＿]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0))
    .replace(/-/g, '_')
    .toUpperCase()
/** 用例名宽松归一：去空白、零宽与标点（括号/顿号/逗号/句号/连接号…），名称比对统一走它 */
export const looseName = (s: string): string => normText(s).replace(/[()（）【】[\]、，,。.：:；;·\-—_'"“”‘’]/g, '')
/** 核心名：宽松归一后剥尾部序号与「测试/功能/性能/验证」这类通用词（大纲写「…性能测试」、记录写「…测试」也能对上） */
export const coreName = (s: string): string => stripTailNum(looseName(s)).replace(/测试|功能|性能|验证/g, '')
/** 标识去前缀：YL_/XQ_ 视作同一种（记录偶尔直接写需求标识） */
export const stripIdPrefix = (id: string): string => id.replace(/^(?:YL|XQ)_/, '')

/** 匹配结果：kind 标命中路径（无尾号/单用例兜底是猜测性匹配，歧义时必须提示）；
 *  byName = 撞号消歧时用例名是否硬命中（false 且 baseCount>1 → 回退首个，调用方应告警请人工核对）；
 *  segOrdinal/segNote = 段级对齐按子项号序数落位时被删的段与序数（猜测性，调用方点名）；
 *  itemRoute/itemOrdinal = 测试项名称兜底的落位子路由与序数（ord 为猜测性，调用方点名）；
 *  looseRoute = 兜底匹配的子路由（core 与 traceSub 的单用例落位是猜测性，调用方点名） */
export interface MatchResult {
  row: CaseRow
  byName: boolean
  kind: 'exact' | 'base' | 'segdrop' | 'single' | 'item' | 'loose'
  baseCount: number
  segOrdinal?: number
  segNote?: string
  itemRoute?: 'single' | 'name' | 'strip' | 'ord'
  itemOrdinal?: number
  looseRoute?: 'idPrefix' | 'traceSub' | 'name' | 'core'
  /** 近似匹配（记录子项号段少写末尾字母）；nearOf = 近似到的大纲侧标识，调用方点名请人工核对 */
  near?: boolean
  nearOf?: string
  /** 记录用例标识没带软件名段（需求 XQABC_DT ↔ 用例 YL_DT），按去掉软件名匹配；调用方点名请人工核对 */
  softName?: boolean
}

/** base 的段级变体（2026-11-27 同事揭晓的未匹配根因）：记录用例标识常比大纲多一段子项号
 *  （YL_SU_STJS_SU01_001 ↔ 大纲 YL_SU_STJS_001），精确/去尾号都够不着——删任一段后相等才认。
 *  工具二追踪对齐同款（导出共用）。 */
export function segDropVariants(base: string): Array<{ variant: string; dropped: string; index: number }> {
  const segs = base.split('_')
  if (segs.length < 3) return []
  const out: Array<{ variant: string; dropped: string; index: number }> = []
  for (let i = 0; i < segs.length; i++) out.push({ variant: segs.filter((_, k) => k !== i).join('_'), dropped: segs[i], index: i })
  return out
}

/** 软件名段容错（2026-12-31 用户：需求标识写 XQ+软件名+_项码，记录用例写 YL_项码，如 XQABC_DT ↔ YL_DT）：
 *  段数相同、其余段全等，第一段短的一方是 YL / XQ、长的一方是它后面多出 ≥2 位字母（软件名） */
export function softNameHit(rec: string, row: string): boolean {
  const a = rec.split('_')
  const b = row.split('_')
  if (a.length !== b.length || a.length < 2) return false
  if (a.slice(1).join('_') !== b.slice(1).join('_')) return false
  const short = a[0].length < b[0].length ? a[0] : b[0]
  const long = a[0].length < b[0].length ? b[0] : a[0]
  return (short === 'YL' || short === 'XQ') && /^[A-Z]+$/.test(long) && long.startsWith(short) && long.length - short.length >= 2
}

/** 段内字母缩写容错（2026-12-29 用户内网实测：记录子项号段比大纲少写末尾字母，GUI01 → GU01）：
 *  段数相同、逐段相等，或「字母部分记录是大纲的真前缀且 ≥2 位、数字部分相同」才算近似；歧义由调用方按唯一命中处理 */
export function idNear(rec: string, row: string): boolean {
  const a = rec.split('_')
  const b = row.split('_')
  if (a.length !== b.length) return false
  return a.every((s, i) => {
    if (s === b[i]) return true
    const m = /^([A-Z]+)(\d*)$/.exec(s)
    const n = /^([A-Z]+)(\d*)$/.exec(b[i])
    return m !== null && n !== null && m[2] === n[2] && m[1].length >= 2 && n[1].startsWith(m[1])
  })
}

/** 撞号按序配对游标（工具三/工具四共用，2026-12-17）：
 *  配对文档里同标识多候选且用例名消歧失败时，按出现顺序逐个配对；候选用完的行记溢出（调用方留空 + 告警）。 */
export interface MatchCursor {
  used: Map<string, number>
  dups: Set<string>
  overflow: string[]
}

export function newMatchCursor(): MatchCursor {
  return { used: new Map(), dups: new Set(), overflow: [] }
}

/** 大纲转换行的选择键：用例标识 + 测试项标识 + 章节号（撞号时唯一；勾选按行不按标识） */
export function rowKeyOf(r: CaseRow): string {
  return r.caseId + '\u0000' + r.itemItemId + '\u0000' + r.chapter
}

/** 同标识多命中时按用例名消歧（2026-11-22 报告工具全流程检查实证的撞号真 bug）：
 *  真实大纲存在同一 itemId 撞号在两个章节、各有一行同名 caseId 的形态
 *  （如 XQ_SU_ZSPG 在 .4.2.35 的设置功能与 .7.1.3.5 的知识评估功能测试各有一个 YL_SU_ZSPG_001），
 *  盲取第一行会把记录结果记到错误项头上——记录表的「测试用例名称」格与大纲用例名一致才是同一行的硬证据；
 *  名称对不上时按出现顺序配对（游标），候选用完返回 null（调用方留空 + 告警）。 */
function pickByName(cands: CaseRow[], rec: RecordCase, cursor?: MatchCursor, key = ''): { row: CaseRow | null; byName: boolean } {
  if (cands.length === 1) return { row: cands[0], byName: false }
  if (rec.caseName.trim() !== '') {
    const hit = cands.find(r => looseName(r.mingcheng) === looseName(rec.caseName))
    if (hit !== undefined) return { row: hit, byName: true }
  }
  if (cursor !== undefined) {
    cursor.dups.add(rec.caseId)
    const n = cursor.used.get(key) ?? 0
    if (n < cands.length) {
      cursor.used.set(key, n + 1)
      return { row: cands[n], byName: false }
    }
    cursor.overflow.push(rec.caseId)
    return { row: null, byName: false }
  }
  return { row: cands[0], byName: false }
}

/** 项名与追踪名归一比对：去空白后互含（关键词检索 ↔ 关键词检索测试项），长度 ≥3 防误配（追踪、报告共用） */
export function nameHit(x: string, y: string): boolean {
  const a = x.replace(/\s+/g, '')
  const c = y.replace(/\s+/g, '')
  return a.length >= 3 && c.length >= 3 && (a.includes(c) || c.includes(a))
}

/** 记录用例名剥尾部序号（同事口径：一个子项可写多张用例表，「…功能测试1」～「…测试14」同指一个大纲用例）。
 *  前一字符须是汉字，防误剥 IPv6/MD5 之类以数字结尾的专名。 */
export const stripTailNum = (n: string): string => {
  const s = n.replace(/\s+/g, '')
  const m = /^(.*[一-鿿])\d{1,3}$/.exec(s)
  return m !== null ? m[1] : s
}

/**
 * 展开「起~止」范围用例标识（支持半角 ~、全角 ～、〜，以及「YL_XXX_001～005」「YL_XXX_001～YL_XXX_005」两种止头写法）。
 * 只有起止基形相同、起序号 ≤ 止序号且跨度 ≤200 才返回完整有序标识列表；否则返回 null（调用方退回起头匹配）。
 * 纯函数不触碰匹配游标，供工具二/工具四做范围补充识别。
 */
export function expandRangeIds(rawCaseId: string): string[] | null {
  const parts = String(rawCaseId ?? '').split(/[~～〜]/)
  if (parts.length !== 2) return null
  const start = normId(parts[0])
  const rightRaw = parts[1].trim()
  if (start === '' || rightRaw === '') return null
  let end = ''
  if (/^\d+$/.test(rightRaw.replace(/\s+/g, ''))) {
    // 止头只有数字：替换起头最后一段 _数字（保留起头数字补零宽度）
    const bare = rightRaw.replace(/\s+/g, '')
    const m = /^(.*_)(\d+)$/.exec(start)
    if (m !== null) {
      const width = m[2].length
      end = m[1] + bare.padStart(width, '0')
    } else {
      end = start + '_' + bare
    }
  } else {
    end = normId(rightRaw)
  }
  const ms = /^(.*_)(\d+)$/.exec(start)
  const me = /^(.*_)(\d+)$/.exec(end)
  if (ms === null || me === null || ms[1] !== me[1]) return null
  const n1 = parseInt(ms[2], 10)
  const n2 = parseInt(me[2], 10)
  if (!Number.isFinite(n1) || !Number.isFinite(n2) || n1 > n2 || n2 - n1 + 1 > 200) return null
  const width = ms[2].length
  const out: string[] = []
  for (let i = n1; i <= n2; i++) out.push(ms[1] + String(i).padStart(width, '0'))
  return out.length >= 2 ? out : null
}

/** 记录用例 → 大纲转换行：精确 → 去尾号前缀 → 记录追踪行标识定位单用例测试项兜底。
 *  精确命中多个（同标识跨项重名）按用例名消歧；名称对不上时按出现顺序配对（传了 cursor），
 *  候选用完返回 null，由调用方留空 + 告警。
 *  （工具四报告统计复用同一匹配口径，2026-11-22 起导出） */
export function matchRow(rows: CaseRow[], rec: RecordCase, cursor?: MatchCursor): MatchResult | null {
  // 记录标识的「起~止」范围写法（2026-12-26 用户：很多用例这样写）→ 取起头的标识参与匹配
  const recId = normId(rec.caseId.split(/[~～〜]/)[0])
  const exact = rows.filter(r => normId(r.caseId) === recId)
  if (exact.length > 0) {
    const p = pickByName(exact, rec, cursor, 'e:' + recId)
    return p.row === null ? null : { row: p.row, byName: p.byName, kind: 'exact', baseCount: exact.length }
  }
  // 近似：记录子项号段少写末尾字母（GUI01 → GU01）；唯一命中或用例名能消歧才认，歧义不猜
  const near = rows.filter(r => idNear(recId, normId(r.caseId)))
  if (near.length === 1) return { row: near[0], byName: false, kind: 'exact', baseCount: 1, near: true, nearOf: normId(near[0].caseId), softName: softNameHit(baseId(recId), baseId(normId(near[0].caseId))) }
  if (near.length > 1 && rec.caseName.trim() !== '') {
    const hit = near.find(r => looseName(r.mingcheng) === looseName(rec.caseName))
    if (hit !== undefined) return { row: hit, byName: true, kind: 'exact', baseCount: near.length, near: true, nearOf: normId(hit.caseId), softName: softNameHit(baseId(recId), baseId(normId(hit.caseId))) }
  }
  const b = baseId(recId)
  if (b !== '') {
    const same = rows.filter(r => baseId(normId(r.caseId)) === b)
    if (same.length > 0) {
      const p = pickByName(same, rec, cursor, 'b:' + b)
      return p.row === null ? null : { row: p.row, byName: p.byName, kind: 'base', baseCount: same.length }
    }
    // 软件名段：记录 YL_项码 ↔ 大纲 YL+软件名+_项码（2026-12-31 用户）；其余段全等才认
    const soft = rows.filter(r => softNameHit(b, baseId(normId(r.caseId))))
    if (soft.length > 0) {
      const p = pickByName(soft, rec, cursor, 'n:' + b)
      return p.row === null ? null : { row: p.row, byName: p.byName, kind: 'base', baseCount: soft.length, softName: true }
    }
    // 段级对齐：记录标识多一段子项号（YL_IO_RWGL_IO01_001 ↔ 大纲 YL_IO_RWGL_001）。
    // 删段候选必须全落同一个大纲基形（跨多个基形 = 歧义不猜）。落位优先级：
    // 用例级子项标识硬键（大纲标题（XQ_IO_RWGL_IO01）派生）→ 用例名 → 剥尾部序号用例名 → 子项号序数
    // （IO01=该测试项第1个用例，同一子项多张用例表尾号不限 001）→ 回退首行。候选跨测试项撞码时按
    // 记录追踪行的测试项名称收窄到唯一项。
    const cands: CaseRow[] = []
    let droppedSeg = ''
    let softHit = false
    for (const { variant, dropped, index } of segDropVariants(b)) {
      // 软件名段只认「第一段保留为 YL / XQ」的变体：把记录第一段整个删掉再补软件名会把不同的软件名配到一起
      const es = rows.filter(r => { const rb = baseId(normId(r.caseId)); return rb === variant || (index > 0 && softNameHit(variant, rb)) })
      if (es.length === 0) continue
      if (droppedSeg === '') droppedSeg = dropped
      for (const e of es) {
        if (!cands.includes(e)) cands.push(e)
        if (baseId(normId(e.caseId)) !== variant) softHit = true
      }
    }
    if (cands.length > 0 && new Set(cands.map(r => baseId(normId(r.caseId)))).size === 1) {
      let pool = cands
      if (rec.traceItemName !== '' && new Set(cands.map(r => r.itemItemId + '\0' + r.chapter)).size > 1) {
        // 大纲两项共用同段码（撞号跨项）：按记录追踪行的测试项名称收窄；收不窄（同名项不存在/仍跨项）
        // → 整条 seg 路线放弃，落到测试项兜底（2026-11-28 高速检索实证：回退首行会把记录记到撞码项头上）
        const scoped = cands.filter(r => r.itemName === rec.traceItemName)
        if (scoped.length === 0 || new Set(scoped.map(r => r.itemItemId + '\0' + r.chapter)).size !== 1) {
          pool = []
        } else {
          pool = scoped
        }
      }
      if (pool.length > 0) {
        const hardKey = (r: CaseRow): string => 'YL_' + normId(r.itemId).replace(/^XQ_/, '')
        const hard = pool.filter(r => hardKey(r) === b || softNameHit(b, hardKey(r)))   // 子项标识硬键也认软件名段
        if (hard.length === 1) return { row: hard[0], byName: true, kind: 'segdrop', baseCount: 1, segNote: droppedSeg, softName: softHit || hardKey(hard[0]) !== b }
        const hardNear = pool.filter(r => idNear(b, hardKey(r)))
        if (hardNear.length === 1) return { row: hardNear[0], byName: true, kind: 'segdrop', baseCount: 1, segNote: droppedSeg, near: true, nearOf: hardKey(hardNear[0]), softName: softHit }
        const p = pickByName(pool, rec, cursor, 's:' + b)
        if (p.row === null) return null
        if (p.byName || pool.length === 1) return { row: p.row, byName: p.byName, kind: 'segdrop', baseCount: pool.length, segNote: droppedSeg, softName: softHit }
        const st = pool.filter(r => looseName(r.mingcheng) === stripTailNum(looseName(rec.caseName)))
        if (st.length === 1) return { row: st[0], byName: true, kind: 'segdrop', baseCount: pool.length, segNote: droppedSeg, softName: softHit }
        // 用例名对不上 → 子项号序数兜底：序数段须有尾号数字、候选全落同一测试项同章节，
        // 序数在范围内才认（猜测性落位，调用方点名告警）
        const ordN = parseInt(/(\d{1,3})$/.exec(droppedSeg)?.[1] ?? '0', 10)
        const itemKeys = new Set(pool.map(r => r.itemItemId + '\0' + r.chapter))
        if (ordN >= 1 && ordN <= pool.length && itemKeys.size === 1) {
        return { row: pool[ordN - 1], byName: false, kind: 'segdrop', baseCount: pool.length, segOrdinal: ordN, segNote: droppedSeg, softName: softHit }
        }
        // 序数也不成立：按出现顺序取（游标已在上方 pickByName 里推进过一轮，这里取回同一候选）
        return { row: p.row, byName: false, kind: 'segdrop', baseCount: pool.length, segNote: droppedSeg, softName: softHit }
      }
  }
  }
  if (rec.traceItemId !== '') {
    const inItem = rows.filter(r => normId(r.itemItemId) === normId(rec.traceItemId))
    if (inItem.length === 1) return { row: inItem[0], byName: false, kind: 'single', baseCount: 1 }
    if (inItem.length > 1) {
      // 测试项标识写重（撞号）：先用用例名消歧，仍对不上按出现顺序配对，候选用完留空 + 告警
      const byName = inItem.filter(r => looseName(r.mingcheng) === looseName(rec.caseName))
      if (byName.length === 1) return { row: byName[0], byName: true, kind: 'single', baseCount: inItem.length }
      if (cursor !== undefined) {
        const key = 'ti:' + normId(rec.traceItemId)
        cursor.dups.add(rec.caseId)
        const n = cursor.used.get(key) ?? 0
        if (n < inItem.length) {
          cursor.used.set(key, n + 1)
          return { row: inItem[n], byName: false, kind: 'single', baseCount: inItem.length }
        }
        cursor.overflow.push(rec.caseId)
        return null
      }
    }
  }
  // 测试项名称兜底（caseId 路线全断的同事形态：类型码不同 YL_DC3_001 ↔ 大纲 YL_DC_001、
  // YL_SU_PZCTZ ↔ YL_SU_PBTZ，记录测试需求标识是子项级对不上大纲项级）——同名须唯一落在一个
  // 大纲测试项，项内按 单例 → 名称 → 剥序号名 → 子项号序数 落位（ord 猜测性，调用方点名）
  if (rec.traceItemName !== '') {
    // 测试项名称两级匹配：精确 → 双向包含（≥3 字，2026-11-28 ELJG 实证：记录少写「功能」二字），
    // 两级都命中才用（精确有解不放宽）；同项唯一才认，跨项不猜
    const nameEq = rows.filter(r => r.itemName === rec.traceItemName)
    const nameIn = nameEq.length > 0 ? nameEq : rows.filter(r => nameHit(r.itemName, rec.traceItemName))
    const inName = nameIn
    if (inName.length > 0 && new Set(inName.map(r => r.itemItemId + '\0' + r.chapter)).size === 1) {
      if (inName.length === 1) return { row: inName[0], byName: false, kind: 'item', baseCount: 1, itemRoute: 'single' }
      const p = pickByName(inName, rec)
      if (p.byName && p.row !== null) return { row: p.row, byName: true, kind: 'item', baseCount: inName.length, itemRoute: 'name' }
      const st = inName.filter(r => looseName(r.mingcheng) === stripTailNum(looseName(rec.caseName)))
      if (st.length === 1) return { row: st[0], byName: true, kind: 'item', baseCount: inName.length, itemRoute: 'strip' }
      const subSeg = /([A-Za-z]+)(\d{1,3})$/.exec(b.split('_').slice(-1)[0] ?? '')
      const ordN = parseInt(subSeg?.[2] ?? '0', 10)
      if (ordN >= 1 && ordN <= inName.length) {
        return { row: inName[ordN - 1], byName: false, kind: 'item', baseCount: inName.length, itemRoute: 'ord', itemOrdinal: ordN }
      }
    }
  }
  // —— 兜底匹配（与追踪工具 alignLoose 同一实现 looseMatch）：上面所有路线都落空才走，按证据强弱排，每条都要求唯一命中，歧义一律不猜 ——
  const loose = looseMatch(rows, row => ({
    itemId: row.itemId,
    caseId: row.caseId,
    caseName: row.mingcheng,
    itemItemId: row.itemItemId,
    itemName: row.itemName,
    chapter: row.chapter
  }), rec, b)
  if (loose !== null) return { row: loose.hit, byName: loose.byName, kind: 'loose', baseCount: 1, looseRoute: loose.route }
  return null
}

/** 兜底匹配的候选行形态：转换行（CaseRow）与追踪对齐条目（AlignEntry）各自映射过来（2027-01-02 两处合一） */
export interface LooseRow {
  itemId: string
  caseId: string
  caseName: string
  itemItemId: string
  itemName: string
  chapter: string
}

/** 兜底匹配路由：idPrefix = 标识前缀写法不同；traceSub = 追踪项标识是子项级；name = 用例名相等；core = 核心名近似 */
export type LooseRoute = 'idPrefix' | 'traceSub' | 'name' | 'core'

/**
 * 兜底匹配（工具二追踪 alignLoose 与工具三/四回归、报告 matchRow 共用，2027-01-02 统一口径）：
 * 前面所有标识/追踪路线都落空才走，按证据强弱排，每条都要求唯一命中，歧义一律不猜——
 *  ① 标识前缀写法不同：记录用 XQ_ 开头，去前缀后与子项标识或用例基形一致；
 *  ② 追踪项标识是子项级：等于某个子项标识，或以本项标识 + '_' 开头；
 *  ③ 全大纲按用例名：宽松归一后相等且唯一；
 *  ④ 核心名（再剥尾部序号与「测试/功能/性能/验证」）相等或互含（两侧 ≥4 字）且唯一。
 * b = 记录标识去尾号后的基形（baseId）；byName = 名称或硬键命中的强证据（false 的单候选落位要告警点名）。 */
export function looseMatch<T>(
  rows: readonly T[],
  toRow: (t: T) => LooseRow,
  rec: { caseName: string; traceItemId?: string },
  b: string
): { hit: T; route: LooseRoute; byName: boolean } | null {
  const mapped = rows.map(t => ({ t: t, r: toRow(t) }))
  const ln = looseName(rec.caseName)
  // ① 标识前缀写法不同：记录用 XQ_ 开头，去前缀后与子项标识或用例基形一致
  const idKey = b !== '' ? stripIdPrefix(b) : ''
  if (idKey !== '') {
    const hard = mapped.filter(x => x.r.itemId !== '' && stripIdPrefix(normId(x.r.itemId)) === idKey)
    if (hard.length === 1) return { hit: hard[0].t, route: 'idPrefix', byName: true }
    const sameBase = mapped.filter(x => stripIdPrefix(baseId(normId(x.r.caseId))) === idKey)
    if (sameBase.length > 0) {
      const byName = ln === '' ? [] : sameBase.filter(x => looseName(x.r.caseName) === ln)
      if (byName.length === 1) return { hit: byName[0].t, route: 'idPrefix', byName: true }
      if (sameBase.length === 1) return { hit: sameBase[0].t, route: 'idPrefix', byName: false }
    }
  }
  // ② 追踪项标识是子项级：等于某个子项标识，或以本项标识 + '_' 开头
  const tid = normId(rec.traceItemId ?? '')
  if (tid !== '') {
    const hard = mapped.filter(x => x.r.itemId !== '' && normId(x.r.itemId) === tid)
    if (hard.length === 1) return { hit: hard[0].t, route: 'traceSub', byName: true }
    const itemRows = mapped.filter(x => tid.startsWith(normId(x.r.itemItemId) + '_'))
    if (itemRows.length > 0 && new Set(itemRows.map(x => x.r.itemItemId + '\u0000' + x.r.chapter)).size === 1) {
      const byName = ln === '' ? [] : itemRows.filter(x => looseName(x.r.caseName) === ln)
      if (byName.length === 1) return { hit: byName[0].t, route: 'traceSub', byName: true }
      if (itemRows.length === 1) return { hit: itemRows[0].t, route: 'traceSub', byName: false }
    }
  }
  // ③ 全大纲按用例名：宽松归一后相等且唯一；④ 再退到核心名（剥通用词与尾部序号）相等或互含且唯一
  if (ln.length >= 4) {
    const eq = mapped.filter(x => looseName(x.r.caseName) === ln)
    if (eq.length === 1) return { hit: eq[0].t, route: 'name', byName: true }
    const cn = coreName(rec.caseName)
    if (cn.length >= 4) {
      const hit = mapped.filter(x => {
        const c = coreName(x.r.caseName)
        return c.length >= 4 && (c === cn || c.includes(cn) || cn.includes(c))
      })
      if (hit.length === 1) return { hit: hit[0].t, route: 'core', byName: true }
    }
  }
  return null
}

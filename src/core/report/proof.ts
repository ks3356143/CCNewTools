/** 表38 列4「测评结果」证明文字（对外入口）：子项描述 / 记录期望 / 大纲步骤 → 肯定化要点 → 逐子项分行（lines）或合并成段（merged）。
 *  纯文本处理：输入是测试项、子项行与记录证据，不碰统计与落盘。
 *  实现按职责拆在 proof/ 下：marks（剥编号与清理）→ merge（合并与聚类）→ claim（要点抽取）→ quant（性能类量化）→ text（编排），依赖单向。 */

/** proofText 需要的聚合结果（build.ts 的 RoundAgg 满足） */
export interface ProofEvidence {
  passedCases: Map<string, Set<string>>
  failedCases: Map<string, Set<string>>
  caseRecs: Map<string, { exec: number; fail: number; expects: string[]; actuals: string[] }>
}

/** 列4 写法：lines=逐子项一行（默认）；merged=同骨架合并 + 相近要点聚类后并成一段（2026-12-25 用户需求） */
export type ProofMode = 'lines' | 'merged'

export { stripClaimMarks, shortSubName } from './proof/marks.ts'
export { IFACE_NOTE } from './proof/merge.ts'
export { subItemSummary, proofText } from './proof/text.ts'

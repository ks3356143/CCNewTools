/** 前端共享类型：直接复用 core 的类型定义（type-only import，构建时擦除） */
import type { CaseRow } from '../../src/core/convert/rows.ts'
import type { Issue } from '../../src/core/domain.ts'
import type { GlobalParams } from '../../src/core/domain.ts'
import type { TraceTable, TraceRowVM } from '../../src/core/trace/table.ts'

export type { CaseRow, Issue, GlobalParams, TraceTable, TraceRowVM }

/** 追踪工具的四种表类型（12-追踪文档工具 v2） */
export type TraceType = 'outline' | 'spec' | 'report' | 'returnSpec'

export interface ParseResponse {
  ok: boolean
  error?: string
  outline: { name: string; hash: string }
  stats: { items: number; cases: number; steps: number }
  issues: Issue[]
  cases: CaseRow[]
  params: GlobalParams
  theme: string
  restored: { cases: number; steps: number; skipped: number }
}

/** 项目元信息（GET /api/projects 返回的每一行，见 SRS/设计/09-本地数据管理.md） */
/** 同名项目去重（updatedAt 最新者胜）——最近列表不再堆同一文件的多轮版本（2026-11-29 用户反馈） */
export function dedupeByName(list: ProjectMeta[]): ProjectMeta[] {
  const best = new Map<string, ProjectMeta>()
  for (const p of list) {
    const prev = best.get(p.name)
    if (prev === undefined || prev.updatedAt < p.updatedAt) best.set(p.name, p)
  }
  return [...best.values()].sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1))
}

/** 与 p 同名同类型的其他项目（同名去重后被藏起来的旧版本）：删除时一并删掉，否则旧版会顶上来像没删掉 */
export function sameNameSiblings(all: ProjectMeta[], p: ProjectMeta): ProjectMeta[] {
  const st = p.sourceType ?? 'outline'
  return all.filter(x => x.id !== p.id && x.name === p.name && (x.sourceType ?? 'outline') === st)
}

export interface ProjectMeta {
  id: string
  name: string
  hash: string
  addedAt: string
  updatedAt: string
  lastGeneratedAt?: string
  hasSource: boolean
  /** 源文档类型（与 src/server/projects.ts 一致）：outline=大纲（默认）/ spec=说明 / record=测试记录 / returnSpec=回归说明 */
  sourceType?: 'outline' | 'spec' | 'record' | 'returnSpec'
  /** 记录/回归说明项目配对的大纲项目 hash */
  alignHash?: string
  stats: { items: number; cases: number; steps: number } | null
  progress: { reviewed: number; suspects: number } | null
}

export interface GeneratedFile {
  name: string
  sizeKB: string
  path: string
}

export interface GenerateResponse {
  ok: boolean
  error?: string
  /** 产物落盘信息（尽力落盘数据目录副本） */
  files?: GeneratedFile[]
  /** 测试记录超 Word 可用边界被跳过时为 true（v1.3.0），recNote 给说明 */
  recSkipped?: boolean
  recNote?: string
  /** 落盘失败但已返回 base64 时的降级提示（2026-12-28） */
  saveNote?: string
  /** base64 下载内容（所有大小均附） */
  spec?: string
  rec?: string
  specName: string
  recName: string
}

/** 树目录节点：按完整大纲路径逐级构建（与生成文档同构；2026-10-02 树镜像改造） */
export interface PathNode {
  /** 全链 key（祖先链参与），同名节点在不同分支不合并 */
  key: string
  name: string
  children: PathNode[]
  /** 挂在该层的用例（最深层=测试项级） */
  cases: { row: CaseRow; idx: number }[]
  /** 子树用例总数（自下而上累加） */
  caseCount: number
}

/** 回归测试说明（F11/13）：记录中一个不通过用例的草稿行（含大纲匹配结果） */
export interface RegFailCase {
  recordCaseId: string
  recordCaseName: string
  /** 命中的大纲用例标识（YL_…_001）；未匹配为空串 */
  caseId: string
  /** 大纲行的选择键（标识+项标识+章节；撞号时唯一）；未匹配为空串 */
  rowKey: string
  mingcheng: string
  summary: string
  stepCount: number
  failSteps: number[]
  problemId: string
  executed: string
  recordTypeName: string
  matched: boolean
  typeName: string
  itemName: string
  itemId: string
  chapter: string
  reqChapter: string
}

/** 回归草稿：类型分组（reqChapter 与产物 4.1.x 同序）+ 未匹配清单 + 告警 */
export interface RegressDraft {
  types: Array<{ typeName: string; reqChapter: string; cases: RegFailCase[] }>
  unmatched: RegFailCase[]
  issues: Issue[]
  stats: { recordCases: number; failed: number; matched: number }
}

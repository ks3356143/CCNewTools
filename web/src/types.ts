/** 前端共享类型：直接复用 core / 服务端已导出的类型（type-only import，构建时擦除） */
import type { CaseRow } from '../../src/core/convert/rows.ts'
import type { Issue, GlobalParams } from '../../src/core/domain.ts'
import type { TraceTable, TraceRowVM, TraceType } from '../../src/core/trace/table.ts'
import type { RegFailCase, RegressDraft } from '../../src/core/regress/build.ts'
import type { ProjectMeta } from '../../src/server/projects.ts'

export type { CaseRow, Issue, GlobalParams, TraceTable, TraceRowVM, TraceType, RegFailCase, RegressDraft, ProjectMeta }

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

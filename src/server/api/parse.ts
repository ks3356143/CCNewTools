/**
 * 工具一 · 解析与编辑存档（F1/F8）：/api/parse、/api/edits，
 * 以及「打开项目」与追踪通道共用的大纲解析入口。
 */
import { readDocx } from '../../core/parse/docx.ts'
import { extractOutline } from '../../core/parse/outline.ts'
import { convertToTemplateData } from '../../core/convert/index.ts'
import type { CaseRow } from '../../core/convert/rows.ts'
import { IssueCollector, DEFAULT_PARAMS, type GlobalParams } from '../../core/domain.ts'
import { sha132, mergeRestored, EDIT_STATE_VERSION, type EditState, type StoredCase } from '../../core/persistence.ts'
import { loadSettings } from '../store.ts'
import { loadProjectEdits, saveProjectEdits, projectId, recordParse } from '../projects.ts'
import { appendLog } from '../log.ts'
import { fixFileName, logUploadStart, type EditProgress } from './shared.ts'

/** 解析大纲 → 转换层用例行（恢复编辑保持排除口径；trace/parse 的大纲通道与 /api/parse 同源） */
export function parseOutlineCases(name: string, hash: string, bytes: Uint8Array): { cases: CaseRow[]; stats: { items: number; cases: number; steps: number }; sysDocName?: string } {
  const r = parseAndRestore(name, hash, bytes)
  return { cases: r.cases, stats: r.stats, sysDocName: r.sysDocName }
}

/** 解析大纲并套回项目内已存编辑（/api/parse 与 打开项目 共用，09） */
export function parseAndRestore(name: string, hash: string, bytes: Uint8Array) {
  const t0 = Date.now()
  const office = readDocx(bytes)
  const issues = new IssueCollector()
  const parsed = extractOutline(office, issues)
  // 大文档分块模式的耗时随解析日志落盘（10-大文档处理 4.4 验收项）
  const mode = office.chunked ? `，大文档分块解析 ${Date.now() - t0}ms` : ''

  const settings = loadSettings()
  // 老设置文件可能缺新字段（如 configName），合并默认值
  const params: GlobalParams = { ...DEFAULT_PARAMS, ...(settings.params ?? {}) }
  const fresh = convertToTemplateData(parsed, params)

  const state = loadProjectEdits(projectId(hash))
  let cases: CaseRow[] = fresh.cases
  let restored = { cases: 0, steps: 0, skipped: 0 }
  if (state !== null) {
    const r = mergeRestored(fresh.cases, state.cases)
    cases = r.cases
    restored = { cases: r.restoredCases, steps: r.restoredSteps, skipped: r.skippedCases }
    appendLog(`解析 ${name}（哈希 ${hash.slice(0, 8)}）：恢复 ${r.restoredCases} 例 / ${r.restoredSteps} 步，跳过 ${r.skippedCases} 例${mode}`)
  } else {
    appendLog(`解析 ${name}（哈希 ${hash.slice(0, 8)}）：${parsed.stats.items} 项 / ${parsed.stats.cases} 例 / ${parsed.stats.steps} 步${mode}`)
  }

  return {
    outline: { name: name, hash: hash },
    stats: parsed.stats,
    // 上游需求文档实际书名（追踪关系格里写的，2026-12-07：不一定是系统规格说明——报告追踪表头按它显示）
    sysDocName: parsed.items.find(it => it.traceSysDoc !== undefined && it.traceSysDoc !== '')?.traceSysDoc,
    // 解析层 + 转换层告警都要上界面（2026-10-01 对抗审查：此前 fresh.issues 被丢弃，
    // 准则条数不等/一句话共用/用例标识撞号等转换层告警在界面不可见）
    issues: parsed.issues.concat(fresh.issues),
    cases: cases,
    params: params,
    theme: settings.theme,
    restored: restored
  }
}

export async function apiParse(req: Request): Promise<Response> {
  logUploadStart(req, '工具一')
  const form = await req.formData()
  const file = form.get('file')
  if (!(file instanceof File)) {
    return Response.json({ ok: false, error: '缺少上传文件' }, { status: 400 })
  }
  const name = fixFileName(file.name || '未命名.docx')
  const bytes = new Uint8Array(await file.arrayBuffer())
  const hash = sha132(bytes)
  // 上传抵达日志（内网 35MB 记录 "failed to fetch" 取证 2026-11-21）：日志里有这条 = 请求已达服务
  appendLog(`上传抵达：${name}，${(bytes.length / 1048576).toFixed(1)}MB`)

  try {
    const data = parseAndRestore(name, hash, bytes)    // 解析成功自动建档/更新（09）：写源副本、刷统计，已有编辑保留
    recordParse(name, hash, bytes, data.stats)
    return Response.json({ ok: true, ...data })
  } catch (e) {
    // 外层 catch 只记 ERROR 无上下文；这里补上文件名与大小，内网排障一眼定位是哪份文件、多大
    const msg = e instanceof Error ? e.message : String(e)
    appendLog(`解析 ${name}（${(bytes.length / 1048576).toFixed(1)}MB）失败：${msg}`)
    return Response.json({ ok: false, error: msg }, { status: 400 })
  }
}

function storedCasesOf(cases: CaseRow[]): StoredCase[] {
  return cases.map(c => ({
    caseId: c.caseId,
    reviewed: c.reviewed,
    excluded: c.excluded,
    dismissedSuspects: c.dismissedSuspects,
    steps: c.steps.map(s => ({ action: s.action, expect: s.expect }))
  }))
}

export async function saveEdits(
  outline: { name: string; hash: string },
  cases: CaseRow[],
  progress: EditProgress | null
): Promise<void> {
  const state: EditState = {
    version: EDIT_STATE_VERSION,
    outline: outline,
    savedAt: new Date().toISOString(),
    cases: storedCasesOf(cases)
  }
  // 编辑存进项目文件（09），progress 随存档上报供列表展示
  saveProjectEdits(outline, state, progress)
  appendLog(`保存编辑：${outline.name}（${state.cases.length} 例）`)
}

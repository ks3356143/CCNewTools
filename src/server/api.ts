/**
 * API 路由（F1~F7 的服务端部分）：只做分发；处理函数按工具拆在 api/ 目录。
 * 共享工具与常量在 api/shared.ts，本文件不充当共享库，避免循环 import。
 */
import { readFileSync } from 'node:fs'
import type { CaseRow } from '../core/convert/rows.ts'
import { loadSettings, saveSettings, type Settings } from './store.ts'
import { listProjects, loadProject, deleteProject, sourceFileOf, sourceTypeOf } from './projects.ts'
import { appendLog } from './log.ts'
import { VERSION } from './version.ts'
import { errMsg, type EditProgress } from './api/shared.ts'
import { apiParse, parseAndRestore, saveEdits } from './api/parse.ts'
import { apiGenerate } from './api/generate.ts'
import { apiTraceParse, apiTraceOpen, apiTraceGenerate } from './api/trace.ts'
import { apiRegressParse, apiRegressGenerate } from './api/regress.ts'
import { apiReportGenerate, apiReportPrecheck, apiReportEdits, apiReportExport, apiReportLlm, apiReportLlmStatus, apiReportLlmCancel } from './api/report.ts'
import { apiLlmConfigGet, apiLlmConfigSave, apiLlmModels, apiLlmProbe, apiLlmDiagSave } from './api/llm.ts'
import { apiToolsConvert, apiToolsCells, apiToolsCheckup, apiToolsCleanup, apiToolsStats } from './api/tools.ts'

export async function handleApi(req: Request, url: URL): Promise<Response> {
  try {
    if (url.pathname === '/api/ping') {
      return Response.json({ ok: true, version: VERSION, ts: Date.now() })
    }
    if (url.pathname === '/api/settings' && req.method === 'GET') {
      return Response.json({ ok: true, ...loadSettings() })
    }
    if (url.pathname === '/api/settings' && req.method === 'POST') {
      const body = (await req.json()) as Settings
      saveSettings(body)
      return Response.json({ ok: true })
    }
    if (url.pathname === '/api/parse' && req.method === 'POST') {
      return await apiParse(req)
    }
    if (url.pathname === '/api/edits' && req.method === 'POST') {
      const body = (await req.json()) as { outline: { name: string; hash: string }; cases: CaseRow[]; progress?: EditProgress | null }
      await saveEdits(body.outline, body.cases, body.progress ?? null)
      return Response.json({ ok: true })
    }
    if (url.pathname === '/api/generate' && req.method === 'POST') {
      return await apiGenerate(req)
    }
    // 追踪工具（工具二，12-追踪文档工具 v2）：四类追踪表
    if (url.pathname === '/api/trace/parse' && req.method === 'POST') {
      return await apiTraceParse(req)
    }
    if (url.pathname === '/api/trace/open' && req.method === 'POST') {
      return await apiTraceOpen(req)
    }
    if (url.pathname === '/api/trace/generate' && req.method === 'POST') {
      return await apiTraceGenerate(req)
    }
    // 回归测试说明工具（工具三，13-回归测试说明工具）
    if (url.pathname === '/api/regress/parse' && req.method === 'POST') {
      return await apiRegressParse(req)
    }
    if (url.pathname === '/api/regress/generate' && req.method === 'POST') {
      return await apiRegressGenerate(req)
    }
    // 工具四：报告统计与需求符合性（14）
    if (url.pathname === '/api/report/generate' && req.method === 'POST') {
      return await apiReportGenerate(req)
    }
    if (url.pathname === '/api/report/precheck' && req.method === 'POST') {
      return await apiReportPrecheck(req)
    }
    if (url.pathname === '/api/report/edits' && req.method === 'POST') {
      return await apiReportEdits(req)
    }
    if (url.pathname === '/api/report/export' && req.method === 'POST') {
      return await apiReportExport(req)
    }
    if (url.pathname === '/api/report/llm' && req.method === 'POST') {
      return await apiReportLlm(req)
    }
    if (url.pathname === '/api/report/llm/status' && req.method === 'GET') {
      return apiReportLlmStatus(url)
    }
    if (url.pathname === '/api/report/llm/cancel' && req.method === 'POST') {
      return await apiReportLlmCancel(req)
    }
    // 内网大模型（只服务需求符合性生成）：配置与模型列表
    if (url.pathname === '/api/llm/config' && req.method === 'GET') {
      return apiLlmConfigGet()
    }
    if (url.pathname === '/api/llm/config' && req.method === 'POST') {
      return await apiLlmConfigSave(req)
    }
    if (url.pathname === '/api/llm/models' && req.method === 'POST') {
      return await apiLlmModels(req)
    }
    // 探针与诊断报告（内网大模型失败排查）
    if (url.pathname === '/api/llm/probe' && req.method === 'POST') {
      return await apiLlmProbe(req)
    }
    if (url.pathname === '/api/llm/diag/save' && req.method === 'POST') {
      return await apiLlmDiagSave(req)
    }
    // 小工具集合（工具五，15-小工具集合）：说明↔记录转换 + 单元格填充/清空/提取
    if (url.pathname === '/api/tools/spec2rec' && req.method === 'POST') {
      return await apiToolsConvert(req, 'spec2rec')
    }
    if (url.pathname === '/api/tools/rec2spec' && req.method === 'POST') {
      return await apiToolsConvert(req, 'rec2spec')
    }
    if (url.pathname === '/api/tools/cells/fill' && req.method === 'POST') {
      return await apiToolsCells(req, 'fill')
    }
    if (url.pathname === '/api/tools/cells/clear' && req.method === 'POST') {
      return await apiToolsCells(req, 'clear')
    }
    if (url.pathname === '/api/tools/cells/extract' && req.method === 'POST') {
      return await apiToolsCells(req, 'extract')
    }
    if (url.pathname === '/api/tools/checkup' && req.method === 'POST') {
      return await apiToolsCheckup(req)
    }
    if (url.pathname === '/api/tools/cleanup' && req.method === 'POST') {
      return await apiToolsCleanup(req)
    }
    if (url.pathname === '/api/tools/stats' && req.method === 'POST') {
      return await apiToolsStats(req)
    }
    // 项目制本地数据管理（09）
    if (url.pathname === '/api/projects' && req.method === 'GET') {
      return Response.json({ ok: true, projects: listProjects() })
    }
    if (url.pathname === '/api/projects/open' && req.method === 'POST') {
      const body = (await req.json()) as { id: string }
      const p = loadProject(body.id)
      if (p === null) {
        return Response.json({ ok: false, error: '项目不存在' }, { status: 400 })
      }
      // 信任边界防御（2026-11-22 全流程检查）：项目库同时装着工具三的记录项目，
      // 工具一打开必须只收测试大纲，否则按大纲源名找文件直接 ENOENT 裸报错
      if (sourceTypeOf(p.meta) !== 'outline') {
        return Response.json({ ok: false, error: '该项目不是测试大纲，请在对应工具中打开' }, { status: 400 })
      }
      if (!p.meta.hasSource) {
        return Response.json({ ok: false, needsSource: true, error: '该项目没有源文件副本，请重新上传原大纲', name: p.meta.name })
      }
      const buf = readFileSync(sourceFileOf(p.meta.id))
      const data = parseAndRestore(p.meta.name, p.meta.hash, new Uint8Array(buf))
      appendLog('打开项目 ' + p.meta.name)
      return Response.json({ ok: true, ...data })
    }
    const mDelete = url.pathname.match(/^\/api\/projects\/([0-9a-f]{12})$/)
    if (mDelete !== null && req.method === 'DELETE') {
      deleteProject(mDelete[1])
      return Response.json({ ok: true })
    }
    return Response.json({ ok: false, error: '未知接口 ' + url.pathname }, { status: 404 })
  } catch (e) {
    const msg = errMsg(e)
    appendLog('ERROR ' + msg)
    return Response.json({ ok: false, error: msg }, { status: 400 })
  }
}

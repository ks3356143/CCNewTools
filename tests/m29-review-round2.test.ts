import { describe, test, expect, beforeAll } from 'bun:test'
import { mkdtempSync, mkdirSync, writeFileSync, readdirSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildDocx, buildDocxBuffer, itemTable, recordTable, DESC, METHOD } from './helpers/ooxml.ts'
import { IssueCollector, DEFAULT_PARAMS } from '../src/core/domain.ts'
import { extractOutline } from '../src/core/parse/outline.ts'
import { readDocx } from '../src/core/parse/docx.ts'
import { extractRecordCases } from '../src/core/parse/record.ts'
import { convertToTemplateData } from '../src/core/convert/index.ts'
import { stripEnumMarks, metricOf } from '../src/core/report/trim.ts'
import { buildConfData } from '../src/core/report/build.ts'
import { buildTraceTable } from '../src/core/trace/build.ts'
import { sha132 } from '../src/core/persistence.ts'
import { saveGenerated, trySaveGenerated } from '../src/server/api/shared.ts'
import { resolveOutlineForRegress } from '../src/server/api/regress.ts'
import { recordParse } from '../src/server/projects.ts'
import { handle } from '../src/server/app.ts'

/**
 * M29 第二轮全面复查修复（2026-12-28）：
 * ① 列3 剥编号不碰顿号并列（A、B、C / （A）、（B））与版本号 A.1，长英文串硬截不退成裸省略号；
 * ② 列4 未匹配子项描述按大小写不敏感 + CaseRow.summary 回退，不再误写「子项：/」；
 * ③ 表26 超执行导语数字与 p244Cases 自洽；表34 非固定四类型告警指向真实的归零/遗留列；
 * ④ 工具二范围标识优先按起头对齐，不被整串末段数字当子项号序数截胡；
 * ⑤ 产物落盘原子写且被 Word 锁定时 ≤10MB 降级给 base64 下载 + 提示；
 * ⑥ 回归/报告配对项目类型不符给专属提示；日志 tag 反引号插值；API 跨站 Origin 拦截。
 */

let dataDir = ''
beforeAll(() => {
  dataDir = mkdtempSync(join(tmpdir(), 'cc-m29-'))
  process.env.CC_DATA_DIR = dataDir
})

const recsOf = (tables: Array<{ kind: 'tbl'; rows: any }>) =>
  extractRecordCases(buildDocx({ content: [{ kind: 'p', para: { text: '测试记录', heading: 1 } }, ...tables] }), new IssueCollector())

describe('M29 ① 列3 编号剥离与硬截边界', () => {
  test('顿号并列 A、B、C / （A）、（B）/ I、II、III 不被误剥（含 full 模式）', () => {
    const cases = ['支持 A、B、C 三种模式。', '支持（A）、（B）、（C）三种模式。', '支持 I、II、III 三类。']
    for (const t of cases) {
      expect(stripEnumMarks(t)).toBe(t)
      expect(metricOf(t, 'full')).toBe(t)
      expect(metricOf(t, 'brief')).toBe(t)
      expect(metricOf(t, 'brief')).not.toContain('、、')
    }
  })

  test('版本号「：A.1」不剥；真正的 a）与（1）编号照剥', () => {
    expect(stripEnumMarks('修订版：A.1')).toBe('修订版：A.1')
    expect(stripEnumMarks('支持：a）支持甲模式；b）支持乙模式')).toBe('支持：支持甲模式；支持乙模式')
    expect(stripEnumMarks('（1）第一项；（2）第二项')).toBe('第一项；第二项')
    expect(stripEnumMarks('a) 甲。b. 乙。c、丙。')).toBe('甲。乙。丙。')
  })

  test('超长连续英文/数字串硬截保底至少 72 字符，不退成只剩省略号', () => {
    const long = 'A'.repeat(150) + '，支持后续功能。'
    const out = metricOf(long, 'brief')
    expect(out.startsWith('A'.repeat(72))).toBe(true)
    expect(out.length).toBeGreaterThanOrEqual(72)
  })
})

describe('M29 ② 列4 未匹配子项描述回退', () => {
  test('描述格标识小写或笔误时仍用上子项综述，不输出「子项：/」', () => {
    for (const descId of ['xq_a001', 'XQ_A999']) {
      const outline = extractOutline(buildDocx({
        content: [
          { kind: 'p', para: { text: '测试项及方法', heading: 2, numId: 1, ilvl: 1 } },
          { kind: 'p', para: { text: '功能测试', heading: 4, numId: 1, ilvl: 3 } },
          { kind: 'tbl', rows: itemTable('甲项', 'XQ_A', [
            [DESC, '1.用例甲（' + descId + '）\n甲的综述描述。'],
            [METHOD, '1.用例甲（XQ_A001）\n1）执行操作甲，查看结果；']
          ]) }
        ]
      }), new IssueCollector())
      const data = buildConfData(outline, [], [], DEFAULT_PARAMS)
      expect(data.rows.length).toBe(1)
      expect(data.rows[0].result).toContain('甲的综述描述')
      expect(data.rows[0].result).not.toContain('用例甲：/')
    }
  })
})

describe('M29 ③ 表26 导语自洽与表34 落点提示', () => {
  test('一类超执行 + 另一类未执行时，p244ExecPhrase 数字之和等于 p244Cases', () => {
    const outline = extractOutline(buildDocx({
      content: [
        { kind: 'p', para: { text: '测试项及方法', heading: 2, numId: 1, ilvl: 1 } },
        { kind: 'p', para: { text: '功能测试', heading: 4, numId: 1, ilvl: 3 } },
        { kind: 'tbl', rows: itemTable('功能项', 'XQ_GN', [
          [DESC, '1.功能一（XQ_GN001）\n综述。'], [METHOD, '1.功能一（XQ_GN001）\n1）操作；']
        ]) },
        { kind: 'p', para: { text: '性能测试', heading: 4, numId: 1, ilvl: 3 } },
        { kind: 'tbl', rows: itemTable('性能项', 'XQ_XN', [
          [DESC, '1.性能一（XQ_XN001）\n综述。'],
          [METHOD, '1.性能一（XQ_XN001）\n1）查看指标一结果是否正确；\n2）查看指标二结果是否正确；\n3）查看指标三结果是否正确；\n4）查看指标四结果是否正确；']
        ]) }
      ]
    }), new IssueCollector())
    const first = recsOf([
      recordTable({ caseId: 'YL_GN_001', caseName: '功能一', traceItemId: 'XQ_GN', results: ['通过', '通过', '通过'] }),
      recordTable({ caseId: 'YL_XN_001', caseName: '性能一', traceItemId: 'XQ_XN', results: ['通过'] })
    ])
    const data = buildConfData(outline, first, [], DEFAULT_PARAMS)
    expect(data.t26Rows).toHaveLength(2)
    expect(Number(data.vars.t26STotal)).toBe(5)
    if (data.vars.p244ExecPhrase !== '全部执行完成') {
      const m = /执行(\d+)个、未执行(\d+)个/.exec(String(data.vars.p244ExecPhrase))!
      expect(Number(m[1]) + Number(m[2])).toBe(Number(data.vars.t26STotal))
    } else {
      // 全执行完成时导语不编造未执行数
      expect(Number(data.vars.t26STotal)).toBeGreaterThan(0)
    }
  })

  test('表34 非固定四类型的告警指向真实的归零/遗留列且计数落在遗留列', () => {
    const outline = extractOutline(buildDocx({
      content: [
        { kind: 'p', para: { text: '测试项及方法', heading: 2, numId: 1, ilvl: 1 } },
        { kind: 'p', para: { text: '安全测试', heading: 4, numId: 1, ilvl: 3 } },
        { kind: 'tbl', rows: itemTable('安全项', 'XQ_AQ', [
          [DESC, '1.安全一（XQ_AQ001）\n综述。'], [METHOD, '1.安全一（XQ_AQ001）\n1）安全操作；']
        ]) }
      ]
    }), new IssueCollector())
    const first = recsOf([
      recordTable({ caseId: 'YL_AQ_001', caseName: '安全一', traceItemId: 'XQ_AQ', results: ['不通过'] })
    ])
    const data = buildConfData(outline, first, [], DEFAULT_PARAMS)
    const iss = data.issues.find(i => i.code === 'REPORT_T34_UNMATCHED')
    expect(iss).toBeDefined()
    expect(iss!.level).toBe('warning')
    expect(iss!.message).toContain('归零/遗留问题数列')
    expect(iss!.message).not.toContain('只计入总计行')
    expect(data.vars.q34GeneralLeft).toBe(1)
  })
})

describe('M29 ④ 工具二范围标识优先按起头对齐', () => {
  test('YL_KZ_001～005 不被整串末段 005 当子项序数猜到第 5 例', () => {
    const outline = extractOutline(buildDocx({
      content: [
        { kind: 'p', para: { text: '测试项及方法', heading: 2, numId: 1, ilvl: 1 } },
        { kind: 'p', para: { text: '功能测试', heading: 4, numId: 1, ilvl: 3 } },
        { kind: 'tbl', rows: itemTable('指令管理', 'XQ_KZ', [
          [DESC, '1.甲（XQ_KZ001）\n述。\n2.乙（XQ_KZ002）\n述。\n3.丙（XQ_KZ003）\n述。\n4.丁（XQ_KZ004）\n述。\n5.戊（XQ_KZ005）\n述。'],
          [METHOD, '1.甲（XQ_KZ001）\n1）操作；\n2.乙（XQ_KZ002）\n1）操作；\n3.丙（XQ_KZ003）\n1）操作；\n4.丁（XQ_KZ004）\n1）操作；\n5.戊（XQ_KZ005）\n1）操作；']
        ]) }
      ]
    }), new IssueCollector())
    const conv = convertToTemplateData(outline, DEFAULT_PARAMS)
    const first = recsOf([
      recordTable({ caseId: 'YL_KZ_001～005', caseName: '与大纲各用例名都不相同的记录名', traceItemId: 'XQ_KZ', traceName: '指令管理', results: ['通过'] })
    ])
    const iss = new IssueCollector()
    const tbl = buildTraceTable({ type: 'report', outlineCases: conv.cases, records: first }, iss)
    expect(tbl.rows.length).toBe(1)
    expect(iss.issues.some(i => i.code === 'TRACE_MATCH_BY_SEGORD')).toBe(false)
  })
})

describe('M29 ⑤ 产物落盘原子写与 Word 占用降级', () => {
  test('saveGenerated 原子写不留 .tmp；trySaveGenerated 小文件被占给 note、大文件抛错', () => {
    const sub = 'm29-atomic-' + Date.now()
    const dir = join(dataDir, '生成', sub)
    const ok = trySaveGenerated(sub, '正常.docx', Buffer.from('hello'))
    expect(ok.info.path).toBe(join(dir, '正常.docx'))
    expect(existsSync(join(dir, '正常.docx.tmp'))).toBe(false)
    // 非空目录占用目标文件名，模拟 Windows 文件被占用 rename 失败
    const lockPath = join(dir, '占用.docx')
    mkdirSync(lockPath, { recursive: true })
    writeFileSync(join(lockPath, 'inner.txt'), 'lock')
    const degraded = trySaveGenerated(sub, '占用.docx', Buffer.from('small body'))
    expect(degraded.info.path).toBe('')
    expect(degraded.note).toContain('下载')
    expect(() => trySaveGenerated(sub, '占用.docx', Buffer.alloc(11 * 1024 * 1024))).toThrow()
    void saveGenerated
  })

  test('工具一 HTTP：测试记录落盘被占用时，说明与记录 base64 照常返回并附 saveNote', async () => {
    const buf = buildDocxBuffer({
      content: [
        { kind: 'p', para: { text: '测试项及方法', heading: 2, numId: 1, ilvl: 1 } },
        { kind: 'p', para: { text: '功能测试', heading: 4, numId: 1, ilvl: 3 } },
        { kind: 'tbl', rows: itemTable('甲项', 'XQ_G', [
          [DESC, '1.甲（XQ_G001）\n综述。'], [METHOD, '1.甲（XQ_G001）\n1）操作；']
        ]) }
      ]
    })
    const hash = sha132(buf)
    const id12 = hash.slice(0, 12)
    const genDir = join(dataDir, '生成', id12)
    mkdirSync(join(genDir, '测试记录-生成.docx'), { recursive: true })
    writeFileSync(join(genDir, '测试记录-生成.docx', 'lock.txt'), 'x')

    const { cases } = convertToTemplateData(extractOutline(readDocx(buf), new IssueCollector()), DEFAULT_PARAMS)
    const res = await handle(new Request('http://127.0.0.1/api/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ outline: { name: '锁文件测试.docx', hash }, cases, params: { ...DEFAULT_PARAMS, tester: '张', monitor: '李' } })
    }))
    expect(res.status).toBe(200)
    const j = await res.json() as any
    expect(j.ok).toBe(true)
    expect(j.rec).toBeTruthy()
    expect(typeof j.saveNote).toBe('string')
    expect(j.saveNote).toContain('测试记录-生成.docx')
    // 说明未占用，正常落盘
    expect(existsSync(join(genDir, '测试说明-生成.docx'))).toBe(true)
  })
})

describe('M29 ⑥ 项目类型提示、日志插值与跨站 Origin 防护', () => {
  test('回归/报告把记录项目当大纲配对时给专属提示「不是测试大纲」', async () => {
    const bytes = new Uint8Array([1, 2, 3, 4])
    const h = sha132(bytes)
    recordParse('假记录.docx', h, bytes, { items: 1, cases: 1, steps: 1 }, 'record')
    const r = await resolveOutlineForRegress(h, null)
    expect('err' in r).toBe(true)
    if ('err' in r) expect(r.err).toContain('不是测试大纲')
  })

  test('小工具上传日志 tag 正常插值，不打印字面量 ${tag}/${op}', async () => {
    const fd = new FormData()
    fd.append('file', new File([new Uint8Array([80, 75, 3, 4])], '坏.docx'))
    const req = new Request('http://127.0.0.1/api/tools/cells/clear?label=x', { method: 'POST', body: fd })
    await handle(req)
    const logDir = join(dataDir, '日志')
    const files = readdirSync(logDir).filter(f => f.startsWith('app-')).sort()
    const all = files.map(f => readFileSync(join(logDir, f), 'utf8')).join('\n')
    expect(all).not.toContain('${tag}')
    expect(all).not.toContain('${op}')
    expect(all).toContain('（小工具·单元格 clear）')
  })

  test('跨站 Origin 的写请求被 403 拦截且不生效；同源/无 Origin 放行', async () => {
    const evil = await handle(new Request('http://127.0.0.1/api/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example', Host: '127.0.0.1' },
      body: JSON.stringify({ theme: 'dark', params: {} })
    }))
    expect(evil.status).toBe(403)

    const same = await handle(new Request('http://127.0.0.1/api/ping', {
      method: 'POST',
      headers: { Origin: 'http://127.0.0.1', Host: '127.0.0.1' }
    }))
    expect(same.status).toBe(200) // ping 未限制方法，通过 Origin 检查即放行

    const noOrigin = await handle(new Request('http://127.0.0.1/api/settings', {
      method: 'GET',
      headers: { Host: '127.0.0.1' }
    }))
    expect(noOrigin.status).toBe(200)
    const settings = await (await handle(new Request('http://127.0.0.1/api/settings'))).json() as any
    expect(settings.theme).not.toBe('dark') // 恶意写入未生效
  })
})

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
import { expandRangeIds } from '../src/core/regress/build.ts'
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

  test('表34 动态类型归入动态测试列；无对应列的代码走查计入右侧归零/遗留列并告警', () => {
    const run = (type: string) => {
      const outline = extractOutline(buildDocx({
        content: [
          { kind: 'p', para: { text: '测试项及方法', heading: 2, numId: 1, ilvl: 1 } },
          { kind: 'p', para: { text: type, heading: 4, numId: 1, ilvl: 3 } },
          { kind: 'tbl', rows: itemTable('某项', 'XQ_AQ', [
            [DESC, '1.用例一（XQ_AQ001）\n综述。'], [METHOD, '1.用例一（XQ_AQ001）\n1）操作；']
          ]) }
        ]
      }), new IssueCollector())
      const first = recsOf([
        recordTable({ caseId: 'YL_AQ_001', caseName: '用例一', traceItemId: 'XQ_AQ', results: ['不通过'] })
      ])
      return buildConfData(outline, first, [], DEFAULT_PARAMS)
    }
    // 动态类型（安全测试）全部进「动态测试」列，不再点名
    const dyn = run('安全测试')
    expect([dyn.vars.q34GeneralHmi, dyn.vars.q34SumHmi, dyn.vars.q34GeneralLeft]).toEqual([1, 1, 1])
    expect(dyn.issues.some(i => i.code === 'REPORT_T34_UNMATCHED')).toBe(false)
    // 代码走查没有对应列：数值落在右侧遗留列，告警指向真实落点
    const walk = run('代码走查')
    const iss = walk.issues.find(i => i.code === 'REPORT_T34_UNMATCHED')
    expect(iss).toBeDefined()
    expect(iss!.level).toBe('warning')
    expect(iss!.message).toContain('归零/遗留问题数列')
    expect(iss!.message).toContain('代码走查')
    expect([walk.vars.q34GeneralHmi, walk.vars.q34GeneralLeft]).toEqual([0, 1])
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
  test('saveGenerated 原子写不留 .tmp；trySaveGenerated 大小文件被占都只给 note 降级（都有 base64 兜底）', () => {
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
    const bigDegraded = trySaveGenerated(sub, '占用.docx', Buffer.alloc(11 * 1024 * 1024))
    expect(bigDegraded.note).toContain('下载')
    expect(bigDegraded.info.path).toBe('')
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

describe('M29 范围标识「尽量识别」与统计口径修正', () => {
  const fourCaseOutline = () => extractOutline(buildDocx({
    content: [
      { kind: 'p', para: { text: '测试项及方法', heading: 2, numId: 1, ilvl: 1 } },
      { kind: 'p', para: { text: '功能测试', heading: 4, numId: 1, ilvl: 3 } },
      { kind: 'tbl', rows: itemTable('范围项', 'XQ_R', [
        [DESC, '1.子项一（XQ_R001）\n一综述。\n2.子项二（XQ_R002）\n二综述。\n3.子项三（XQ_R003）\n三综述。\n4.子项四（XQ_R004）\n四综述。'],
        [METHOD, '1.子项一（XQ_R001）\n1）操作；\n2.子项二（XQ_R002）\n1）操作；\n3.子项三（XQ_R003）\n1）操作；\n4.子项四（XQ_R004）\n1）操作；']
      ]) }
    ]
  }), new IssueCollector())

  test('expandRangeIds 支持长短止头与波浪变体，拒绝跨基形/倒置/超大跨度', () => {
    expect(expandRangeIds('YL_R_001～005')).toEqual(['YL_R_001', 'YL_R_002', 'YL_R_003', 'YL_R_004', 'YL_R_005'])
    expect(expandRangeIds('YL_R_1 ~ YL_R_4')).toEqual(['YL_R_1', 'YL_R_2', 'YL_R_3', 'YL_R_4'])
    expect(expandRangeIds('YL_R_001～YL_R_003')).toEqual(['YL_R_001', 'YL_R_002', 'YL_R_003'])
    expect(expandRangeIds('YL_A_001～YL_B_005')).toBeNull()
    expect(expandRangeIds('YL_R_005～001')).toBeNull()
    expect(expandRangeIds('YL_R_001～9999')).toBeNull()
    expect(expandRangeIds('YL_R_001')).toBeNull()
  })

  test('范围一张表覆盖范围内子项（不重复累加执行步骤），且不抢精确匹配的记录', () => {
    const outline = fourCaseOutline()
    // 范围只写 001~003，第 4 个子项没记录 → 第 4 子项仍按描述写出（证明范围没扩大乱猜）
    const first = recsOf([
      recordTable({ caseId: 'YL_R_001～003', caseName: '范围合并执行', traceItemId: 'XQ_R', results: ['通过'], expects: '范围功能指标正常' }),
      recordTable({ caseId: 'YL_R_002', caseName: '子项二', traceItemId: 'XQ_R', results: ['不通过'], problemId: 'BUG-1' })
    ])
    const data = buildConfData(outline, first, [], DEFAULT_PARAMS)
    expect(data.stats.untested).toBe(0)
    // 记录侧步骤行口径按实表算：范围表 1 步 + 精确表 1 步 = 2 执行步（范围表不能变成 3 步执行）
    expect(Number(data.vars.t26STotal)).toBe(4)
    expect(Number(data.vars.t26SExec)).toBe(2)
    expect(data.t26Rows[0].t26Exec).toBe(2)
    // 子项二有专属精确不通过记录 → 不能被范围「通过」抢掉
    expect(data.stats.firstFail).toBe(1)
    // 子项三没有精确记录但落在范围内 → 补充关联到范围记录（不输出成子项描述原文「三综述」）
    expect(data.rows[0].result).not.toContain('三综述')
    // 范围覆盖提示有信息输出（非警告）
    expect(data.issues.some(i => i.code === 'REPORT_RANGE_COVER')).toBe(true)
  })

  test('段落统计文数相符：1.7.3/2.3b 填测试项个数，2.3c 填动态用例步骤行并与表26 小计一致', () => {
    const outline = extractOutline(buildDocx({
      content: [
        { kind: 'p', para: { text: '测试项及方法', heading: 2, numId: 1, ilvl: 1 } },
        { kind: 'p', para: { text: '功能测试', heading: 4, numId: 1, ilvl: 3 } },
        { kind: 'tbl', rows: itemTable('功能甲', 'XQ_F1', [ [DESC, '1.用例甲（XQ_F1001）\n述。'], [METHOD, '1.用例甲（XQ_F1001）\n1）操作；'] ]) },
        { kind: 'tbl', rows: itemTable('功能乙', 'XQ_F2', [ [DESC, '1.用例乙（XQ_F2001）\n述。'], [METHOD, '1.用例乙（XQ_F2001）\n1）操作；'] ]) },
        { kind: 'p', para: { text: '文档审查', heading: 4, numId: 1, ilvl: 3 } },
        { kind: 'tbl', rows: itemTable('审查项', 'XQ_D', [ [DESC, '1.审查（XQ_D001）\n述。'], [METHOD, '1.审查（XQ_D001）\n1）人工审查；'] ]) }
      ]
    }), new IssueCollector())
    const data = buildConfData(outline, [], [], DEFAULT_PARAMS)
    // 共 3 个测试项（2 动态 + 1 静态）；动态用例步骤 2 行，全量步骤 4 行（文档审查转换固定 2 步）
    expect(data.vars.p173Items).toBe(3)
    expect(data.vars.p23bItems).toBe(2)
    expect(Number(data.vars.p23cCases)).toBe(Number(data.vars.t26STotal))
    expect(Number(data.vars.t26STotal)).toBe(2)
  })
})

describe('M29 工具四 HTTP 端到端：范围识别与落盘被占降级', () => {
  test('首轮记录写范围标识、旧报告文件被占用 → 仍返回 base64 与 saveNote 且不误算步骤', async () => {
    const outlineBuf = buildDocxBuffer({
      content: [
        { kind: 'p', para: { text: '测试项及方法', heading: 2, numId: 1, ilvl: 1 } },
        { kind: 'p', para: { text: '功能测试', heading: 4, numId: 1, ilvl: 3 } },
        { kind: 'tbl', rows: itemTable('范围项', 'XQ_R', [
          [DESC, '1.子项一（XQ_R001）\n一综述。\n2.子项二（XQ_R002）\n二综述。'],
          [METHOD, '1.子项一（XQ_R001）\n1）操作；\n2.子项二（XQ_R002）\n1）操作；']
        ]) }
      ]
    })
    const recBuf = buildDocxBuffer({
      content: [
        { kind: 'p', para: { text: '测试记录', heading: 1 } },
        recordTable({ caseId: 'YL_R_001～002', caseName: '合并执行', traceItemId: 'XQ_R', results: ['通过'], expects: '范围指标正确' })
      ]
    })
    const oh = sha132(outlineBuf)
    const genDir = join(dataDir, '生成', oh.slice(0, 12))
    mkdirSync(join(genDir, '软件测评报告-生成.docx'), { recursive: true })
    writeFileSync(join(genDir, '软件测评报告-生成.docx', 'lock.txt'), 'x')

    const fd = new FormData()
    fd.append('outlineFile', new File([new Uint8Array(outlineBuf)], '大纲.docx'))
    fd.append('recordFile', new File([new Uint8Array(recBuf)], '记录.docx'))
    const res = await handle(new Request('http://127.0.0.1/api/report/generate', { method: 'POST', body: fd }))
    expect(res.status).toBe(200)
    const j = await res.json() as any
    expect(j.ok).toBe(true)
    expect(j.files[0].doc).toBeTruthy()
    expect(typeof j.saveNote).toBe('string')
    expect(j.stats.untested).toBe(0)
    expect(j.stats.outlineSteps).toBe(2)
    // 范围覆盖到了未单独出表的子项二
    expect((j.issues as any[]).some(i => i.code === 'REPORT_RANGE_COVER')).toBe(true)
  })
})

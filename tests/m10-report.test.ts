import { describe, test, expect, beforeAll } from 'bun:test'
import { mkdtempSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import PizZip from 'pizzip'
import { buildDocx, buildDocxBuffer, DESC, METHOD, type Cell, type DocSpec } from './helpers/ooxml.ts'
import { handle } from '../src/server/app.ts'
import { extractOutline } from '../src/core/parse/outline.ts'
import { extractRecordCases } from '../src/core/parse/record.ts'
import { buildConfData, STATIC_TYPES } from '../src/core/report/build.ts'
import { DEFAULT_PARAMS, IssueCollector, type GlobalParams } from '../src/core/domain.ts'
import type { RecordCase } from '../src/core/parse/record.ts'

/** M10 工具四「报告统计与需求符合性」（14）v2：用例=步骤行口径 + 静/动态分组 + 表26/33/34 + 表38 列4 用例文字 */

beforeAll(() => {
  process.env.CC_DATA_DIR = mkdtempSync(join(tmpdir(), 'cc-m10-'))
})

const PARAMS: GlobalParams = { ...DEFAULT_PARAMS }

/** 测试项表（与 m9 同构：六列首行 + 追踪关系/需求描述原文行 + 描述/方法） */
function fullItemTable(name: string, itemId: string, trace: string, reqDesc: string, desc: string, method: string): Cell[][] {
  return [
    [{ text: '测试项名称' }, { text: name }, { text: '测试项标识' }, { text: itemId }, { text: '优先级' }, { text: '高' }],
    [{ text: '追踪关系' }, { text: trace }],
    [{ text: '需求描述' }, { text: reqDesc }],
    [DESC, desc],
    [METHOD, method]
  ]
}

/** 合成大纲：四个测试项——项甲=文档审查（静态）、项乙=功能测试（动态）、项丙=静态分析（静态）、项丁=性能测试（动态，无记录） */
function outlineSpec(): DocSpec {
  return {
    content: [
      { kind: 'p', para: { text: '测试项及方法', heading: 2, numId: 1, ilvl: 1 } },
      { kind: 'p', para: { text: '文档审查', heading: 4, numId: 1, ilvl: 3 } },
      { kind: 'tbl', rows: fullItemTable('项甲', 'XQ_A', '《某需求规格说明》3.1 功能甲', '功能甲需求描述原文。', '1.用例甲（XQ_A001）\n用例甲综述。', '1.用例甲（XQ_A001）\n1）执行操作甲，查看结果是否正确；') },
      { kind: 'p', para: { text: '功能测试', heading: 4, numId: 1, ilvl: 3 } },
      { kind: 'tbl', rows: fullItemTable('项乙', 'XQ_B', '《某需求规格说明》3.2 功能乙', '功能乙需求描述原文。', '1.用例乙（XQ_B001）\n用例乙综述。', '1.用例乙（XQ_B001）\n1）执行操作乙，查看结果是否正确；') },
      { kind: 'p', para: { text: '静态分析', heading: 4, numId: 1, ilvl: 3 } },
      { kind: 'tbl', rows: fullItemTable('项丙', 'XQ_C', '隐含需求', '--', '1.用例丙（XQ_C001）\n用例丙综述。', '1.用例丙（XQ_C001）\n1）执行操作丙，查看结果是否正确；') },
      { kind: 'p', para: { text: '性能测试', heading: 4, numId: 1, ilvl: 3 } },
      { kind: 'tbl', rows: fullItemTable('项丁', 'XQ_D', '《某需求规格说明》3.4 功能丁', '甲'.repeat(200) + '\n' + '乙'.repeat(200) + '\n' + '丙'.repeat(200), '1.用例丁（XQ_D001）\n用例丁综述。', '1.用例丁（XQ_D001）\n1）执行操作丁，查看结果是否正确；') }
    ]
  }
}

/** 用例记录表（m9 同构；期望结果列写「期望文字X」供表38 列4 断言） */
function recordTable(caseId: string, caseName: string, traceItemId: string, results: string[], expect: string, traceName = '某测试项'): { kind: 'tbl'; rows: Cell[][] } {
  return {
    kind: 'tbl',
    rows: [
      [{ text: '' }],
      [{ text: '测试用例名称' }, { text: caseName }, { text: '标   识' }, { text: caseId }],
      [{ text: '追踪关系' }, { text: '软件测试依据：软件测评大纲\n测试需求分析：1.1.1.1 ' + traceName + '\n测试需求标识：' + traceItemId }],
      [{ text: '测试步骤' }],
      [{ text: '序号' }, { text: '输入及操作' }, { text: '期望结果与评估标准' }, { text: '实测结果' }, { text: '通过与否' }],
      ...results.map((r, i) => [{ text: String(i + 1) }, { text: '执行操作' + (i + 1) }, { text: expect }, { text: '' }, { text: r }]),
      [{ text: '执行状态' }, { text: '已执行' }, { text: '测试时间' }, { text: '2026-08-18' }],
      [{ text: '测试人员' }, { text: '张三' }, { text: '监测人员' }, { text: '李四' }],
      [{ text: '问题单标识' }, { text: '/' }],
      [{ text: '备注' }, { text: '/' }]
    ]
  }
}

/** 记录表变体：每步一条不同的期望（测期望去重/修整用） */
function recordTableExpects(caseId: string, caseName: string, traceItemId: string, expects: string[]): { kind: 'tbl'; rows: Cell[][] } {
  return {
    kind: 'tbl',
    rows: [
      [{ text: '' }],
      [{ text: '测试用例名称' }, { text: caseName }, { text: '标   识' }, { text: caseId }],
      [{ text: '追踪关系' }, { text: '软件测试依据：软件测评大纲\n测试需求分析：1.1.1.1 某测试项\n测试需求标识：' + traceItemId }],
      [{ text: '测试步骤' }],
      [{ text: '序号' }, { text: '输入及操作' }, { text: '期望结果与评估标准' }, { text: '实测结果' }, { text: '通过与否' }],
      ...expects.map((e, i) => [{ text: String(i + 1) }, { text: '执行操作' + (i + 1) }, { text: e }, { text: '' }, { text: '通过' }]),
      [{ text: '执行状态' }, { text: '已执行' }, { text: '测试时间' }, { text: '2026-08-18' }],
      [{ text: '测试人员' }, { text: '张三' }, { text: '监测人员' }, { text: '李四' }],
      [{ text: '问题单标识' }, { text: '/' }],
      [{ text: '备注' }, { text: '/' }]
    ]
  }
}

/** 首轮记录：甲通过、乙丙不通过、幽灵对不上、项丁无记录；另有「同名异标识」幽灵（项丁用例名挂在别的标识下 → 改名嫌疑） */
function firstRecordSpec(): DocSpec {
  return {
    content: [
      { kind: 'p', para: { text: '测试记录', heading: 1 } },
      recordTable('YL_A_001', '用例甲', 'XQ_A', ['通过'], '期望文字甲'),
      recordTable('YL_B_001', '用例乙', 'XQ_B', ['未通过'], '期望文字乙'),
      recordTable('YL_C_001', '用例丙', 'XQ_C', ['不通过'], '期望文字丙'),
      recordTable('YL_GHOST', '幽灵用例', 'XQ_ZZ', ['未通过'], '期望文字幽灵'),
      recordTable('YL_OTHER_001', '用例丁', 'XQ_OTHER', ['通过'], '期望文字丁替')
    ]
  }
}

/** 回归记录：乙回归通过、丙回归仍未通过 */
function regRecordSpec(): DocSpec {
  return {
    content: [
      { kind: 'p', para: { text: '回归测试记录', heading: 1 } },
      recordTable('YL_B_001', '用例乙', 'XQ_B', ['通过'], '期望文字乙'),
      recordTable('YL_C_001', '用例丙', 'XQ_C', ['未通过'], '期望文字丙')
    ]
  }
}

function parseFixtures(): { outline: ReturnType<typeof extractOutline>; first: RecordCase[]; reg: RecordCase[] } {
  const outline = extractOutline(buildDocx(outlineSpec()), new IssueCollector())
  const first = extractRecordCases(buildDocx(firstRecordSpec()), new IssueCollector())
  const reg = extractRecordCases(buildDocx(regRecordSpec()), new IssueCollector())
  return { outline, first, reg }
}

describe('M10 表38 + 统计（v2：用例=步骤行）', () => {
  test('列4 规则：静态类不进表；逐子项一行 + 「经过测试，符合需求」；无记录按子项描述写出 + 「未测试」', () => {
    const { outline, first, reg } = parseFixtures()
    const data = buildConfData(outline, first, reg, PARAMS)
    expect(data.rows.map(r => r.result)).toEqual([
      '用例乙：期望文字乙\n经过测试，符合需求',  // 项乙：首轮不通过、回归闭环 → 逐子项一行 + 结论
      '用例丁：用例丁综述\n未测试'              // 项丁：无记录 → 按大纲子项描述写出，末行「未测试」
    ])
    // 静态四类（项甲文档审查、项丙静态分析）不进需求符合性表；列2/列3 仍取大纲原文
    expect(data.rows.length).toBe(2)
    expect(data.rows[0].source).toBe('《某需求规格说明》3.2 功能乙')
    expect(data.rows[0].metric).toBe('功能乙需求描述原文。')
    // 表38 判定统计（按需求项，静态类不计）：回归通过 1 / 未测试 1
    expect([data.stats.firstPass, data.stats.regPass, data.stats.firstFail, data.stats.regFail, data.stats.untested]).toEqual([0, 1, 0, 0, 1])
    expect(data.stats.items).toBe(2)
    // 用例口径 = 步骤行：大纲 4 表 6 步（静态两类型转换层固定 2 步）；首轮执行 3 步、不通过 2 步；回归 2 表、乙归零 1、丙遗留 1
    expect([data.stats.outlineCases, data.stats.outlineSteps, data.stats.executedSteps, data.stats.failedSteps]).toEqual([4, 6, 3, 2])
    expect([data.stats.regCases, data.stats.regZero, data.stats.regLeft]).toEqual([2, 1, 1])
    expect(data.issues.some(i => i.code === 'REPORT_REG_FAIL')).toBe(false)
    expect(data.issues.some(i => i.code === 'REPORT_ITEM_UNTESTED')).toBe(true)
    expect(data.issues.some(i => i.code === 'REPORT_LEVEL_ASSUMED' && i.message.includes('2 个'))).toBe(true)
    // 改名嫌疑（用户质疑"未测试项肯定能找到"探针结论）：项丁在记录里有同名用例但标识不同
    expect(data.issues.some(i => i.code === 'REPORT_RENAME_SUSPECT' && i.message.includes('项丁') && i.message.includes('YL_OTHER_001'))).toBe(true)
    // 两张幽灵表（YL_GHOST + 同名异标识的 YL_OTHER_001）都不参与判定
    expect(data.issues.some(i => i.code === 'REPORT_NO_MATCH' && i.message.includes('首轮记录中 2'))).toBe(true)
  })

  test('列3 空需求描述填「/」（占位不留空）', () => {
    const spec: DocSpec = {
      content: [
        { kind: 'p', para: { text: '测试项及方法', heading: 2, numId: 1, ilvl: 1 } },
        { kind: 'p', para: { text: '功能测试', heading: 4, numId: 1, ilvl: 3 } },
        { kind: 'tbl', rows: fullItemTable('项己', 'XQ_F', '隐含需求', '--', '1.用例己（XQ_F001）\n己综述。', '1.用例己（XQ_F001）\n1）执行操作己；') }
      ]
    }
    const outline = extractOutline(buildDocx(spec), new IssueCollector())
    const data = buildConfData(outline, [], [], PARAMS)
    expect(data.rows[0].source).toBe('隐含需求')
    expect(data.rows[0].metric).toBe('/')
    expect(data.rows[0].result).toBe('用例己：己综述\n未测试')
  })

  test('列4 肯定化：记录期望里的「是否/能否」「验证…正确性」剥成断言句', () => {
    const spec: DocSpec = {
      content: [
        { kind: 'p', para: { text: '测试项及方法', heading: 2, numId: 1, ilvl: 1 } },
        { kind: 'p', para: { text: '功能测试', heading: 4, numId: 1, ilvl: 3 } },
        { kind: 'tbl', rows: fullItemTable('项庚', 'XQ_G', '《某需求规格说明》3.7 庚', '庚需求描述原文。', '庚综述。', '1.用例庚（XQ_G001）\n1）执行操作庚；') }
      ]
    }
    const outline = extractOutline(buildDocx(spec), new IssueCollector())
    const first = extractRecordCases(buildDocx({
      content: [
        { kind: 'p', para: { text: '测试记录', heading: 1 } },
        recordTable('YL_G_001', '用例庚', 'XQ_G', ['通过'], '生成的日志记录数量和信息详情是否与预期一致，验证日志记录功能的正确性')
      ]
    }), new IssueCollector())
    const data = buildConfData(outline, first, [], PARAMS)
    expect(data.rows[0].result).toBe('用例庚：生成的日志记录数量和信息详情与预期一致\n经过测试，符合需求')
  })

  test('列4 合并成段：同骨架要点合并（对象由子项名说明的不重复）、尾部附加语按子项名单列', () => {
    const desc = [
      '1.日志查询正常功能（XQ_H001）\n通过人工在日志管理界面查询，查看日志信息是否正确显示符合条件的日志信息并支持导出，验证软件日志查询实现的正确性。',
      '2.发控日志正常功能（XQ_H002）\n通过人工在日志管理界面查询，查看发控日志信息是否正确显示符合条件的发控日志信息，验证软件发控日志查询实现的正确性。',
      '3.故障预处理日志正常功能（XQ_H003）\n通过人工在日志管理界面查询，查看故障预处理日志信息是否正确显示符合条件的故障预处理日志信息并支持导出和指令详情查看，验证软件故障预处理日志查询实现的正确性。',
      '4.高速上行指令发控日志正常功能（XQ_H004）\n通过人工在日志管理界面查询，查看高速上行指令发控日志信息是否正确显示符合条件的高速上行指令发控日志信息，验证软件高速上行指令发控日志查询实现的正确性。'
    ].join('\n')
    const method = [
      '1.日志查询正常功能（XQ_H001）\n1）执行操作一；',
      '2.发控日志正常功能（XQ_H002）\n1）执行操作二；',
      '3.故障预处理日志正常功能（XQ_H003）\n1）执行操作三；',
      '4.高速上行指令发控日志正常功能（XQ_H004）\n1）执行操作四；'
    ].join('\n')
    const outline = extractOutline(buildDocx({
      content: [
        { kind: 'p', para: { text: '测试项及方法', heading: 2, numId: 1, ilvl: 1 } },
        { kind: 'p', para: { text: '功能测试', heading: 4, numId: 1, ilvl: 3 } },
        { kind: 'tbl', rows: fullItemTable('日志管理', 'XQ_H', '《某需求规格说明》3.8 日志', '日志需求描述原文。', desc, method) }
      ]
    }), new IssueCollector())
    const first = extractRecordCases(buildDocx({
      content: [
        { kind: 'p', para: { text: '测试记录', heading: 1 } },
        recordTable('YL_H_001', '日志查询正常功能', 'XQ_H', ['通过'], '期望文字一'),
        recordTable('YL_H_002', '发控日志正常功能', 'XQ_H', ['通过'], '期望文字二'),
        recordTable('YL_H_003', '故障预处理日志正常功能', 'XQ_H', ['通过'], '期望文字三'),
        recordTable('YL_H_004', '高速上行指令发控日志正常功能', 'XQ_H', ['通过'], '期望文字四')
      ]
    }), new IssueCollector())
    const lines = buildConfData(outline, first, [], PARAMS, 'brief', 'lines')
    const merged = buildConfData(outline, first, [], PARAMS, 'brief', 'merged')
    expect(lines.rows[0].result.split('\n').length).toBe(5)  // 4 个子项行 + 结论行
    expect(merged.rows[0].result).toBe('日志信息正确显示符合条件的日志信息，其中日志查询支持导出，故障预处理日志支持导出和指令详情查看；经过测试，符合需求')
  })

  test('列4 合并成段：相近要点归并（互为子串取较长）；谓语不同的不合并', () => {
    const desc = [
      '1.指令修改正常功能（XQ_J001）\n通过人工在指令管理界面修改指令，查看指令是否修改成功并记录日志，验证软件指令修改实现的正确性。',
      '2.指令变更正常功能（XQ_J002）\n通过人工在指令管理界面变更指令，查看指令是否修改成功并记录日志信息，验证软件指令变更实现的正确性。',
      '3.指令新增正常功能（XQ_J003）\n通过人工在指令管理界面新增指令，查看指令是否成功入库并在列表中显示，验证软件指令新增实现的正确性。'
    ].join('\n')
    const method = [
      '1.指令修改正常功能（XQ_J001）\n1）执行操作一；',
      '2.指令变更正常功能（XQ_J002）\n1）执行操作二；',
      '3.指令新增正常功能（XQ_J003）\n1）执行操作三；'
    ].join('\n')
    const outline = extractOutline(buildDocx({
      content: [
        { kind: 'p', para: { text: '测试项及方法', heading: 2, numId: 1, ilvl: 1 } },
        { kind: 'p', para: { text: '功能测试', heading: 4, numId: 1, ilvl: 3 } },
        { kind: 'tbl', rows: fullItemTable('指令管理', 'XQ_J', '《某需求规格说明》3.9 指令', '指令需求描述原文。', desc, method) }
      ]
    }), new IssueCollector())
    const first = extractRecordCases(buildDocx({
      content: [
        { kind: 'p', para: { text: '测试记录', heading: 1 } },
        recordTable('YL_J_001', '指令修改正常功能', 'XQ_J', ['通过'], '期望文字一'),
        recordTable('YL_J_002', '指令变更正常功能', 'XQ_J', ['通过'], '期望文字二'),
        recordTable('YL_J_003', '指令新增正常功能', 'XQ_J', ['通过'], '期望文字三')
      ]
    }), new IssueCollector())
    const merged = buildConfData(outline, first, [], PARAMS, 'brief', 'merged')
    expect(merged.rows[0].result).toBe('指令修改成功并记录日志信息，指令成功入库并在列表中显示；经过测试，符合需求')
  })

  test('列4 合并成段：差异片段是整个谓语时不合并（防病句）；「的情况」剥掉；分号分层', () => {
    const desc = [
      '1.删除正常功能（XQ_K001）\n通过人工在模板管理界面删除模板，查看指令模板数据是否已删除并记录日志，验证软件模板删除实现的正确性。',
      '2.删除异常功能（XQ_K002）\n通过人工在模板管理界面删除被引用的模板，查看指令模板数据是否未删除，验证软件模板删除异常处理的正确性。',
      '3.保存正常功能（XQ_K003）\n通过人工在模板管理界面保存模板，查看是否保存指令模板信息并记录日志，验证软件模板保存实现的正确性。'
    ].join('\n')
    const method = [
      '1.删除正常功能（XQ_K001）\n1）执行操作一；',
      '2.删除异常功能（XQ_K002）\n1）执行操作二；',
      '3.保存正常功能（XQ_K003）\n1）执行操作三；'
    ].join('\n')
    const outline = extractOutline(buildDocx({
      content: [
        { kind: 'p', para: { text: '测试项及方法', heading: 2, numId: 1, ilvl: 1 } },
        { kind: 'p', para: { text: '功能测试', heading: 4, numId: 1, ilvl: 3 } },
        { kind: 'tbl', rows: fullItemTable('模板删除', 'XQ_K', '《某需求规格说明》3.10 模板', '模板需求描述原文。', desc, method) }
      ]
    }), new IssueCollector())
    const first = extractRecordCases(buildDocx({
      content: [
        { kind: 'p', para: { text: '测试记录', heading: 1 } },
        recordTable('YL_K_001', '删除正常功能', 'XQ_K', ['通过'], '期望文字一'),
        recordTable('YL_K_002', '删除异常功能', 'XQ_K', ['通过'], '期望文字二'),
        recordTable('YL_K_003', '保存正常功能', 'XQ_K', ['通过'], '期望文字三')
      ]
    }), new IssueCollector())
    const merged = buildConfData(outline, first, [], PARAMS, 'brief', 'merged')
    // 通用结论并成操作枚举；异常要点（未删除）不照抄，归并成一句
    expect(merged.rows[0].result).toBe('删除、保存均正确并记录日志，异常操作被正确拦截；经过测试，符合需求')
    expect(merged.rows[0].result).not.toContain('未删除')
    expect(merged.rows[0].result).not.toContain('保存指令模板数据已删除')
  })

  test('列4 合并成段：非通用要点差异在谓语时不合并（防病句）', () => {
    const desc = [
      '1.日志归档正常功能（XQ_K101）\n通过人工归档日志，查看日志列表中是否显示已删除的数据并记录日志，验证软件日志归档实现的正确性。',
      '2.日志还原正常功能（XQ_K102）\n通过人工还原日志，查看日志列表中是否显示未删除的数据并记录日志，验证软件日志还原实现的正确性。'
    ].join('\n')
    const method = [
      '1.日志归档正常功能（XQ_K101）\n1）执行操作一；',
      '2.日志还原正常功能（XQ_K102）\n1）执行操作二；'
    ].join('\n')
    const outline = extractOutline(buildDocx({
      content: [
        { kind: 'p', para: { text: '测试项及方法', heading: 2, numId: 1, ilvl: 1 } },
        { kind: 'p', para: { text: '功能测试', heading: 4, numId: 1, ilvl: 3 } },
        { kind: 'tbl', rows: fullItemTable('日志管理', 'XQ_K', '《某需求规格说明》3.10 日志', '日志需求描述原文。', desc, method) }
      ]
    }), new IssueCollector())
    const first = extractRecordCases(buildDocx({
      content: [
        { kind: 'p', para: { text: '测试记录', heading: 1 } },
        recordTable('YL_K_101', '日志归档正常功能', 'XQ_K', ['通过'], '期望文字一'),
        recordTable('YL_K_102', '日志还原正常功能', 'XQ_K', ['通过'], '期望文字二')
      ]
    }), new IssueCollector())
    const merged = buildConfData(outline, first, [], PARAMS, 'brief', 'merged')
    expect(merged.rows[0].result).toBe('日志列表中显示已删除的数据并记录日志，日志列表中显示未删除的数据并记录日志；经过测试，符合需求')
  })

  /** 合并成段小工具：给一组 [子项名, 描述]（可选每子项记录期望），返回列4 文字 */
  const mergedOf = (subs: Array<[string, string]>, expects: string[] = []): string => {
    const id = (i: number): string => 'XQ_P' + String(i + 1).padStart(3, '0')
    const desc = subs.map(([n, d], i) => `${i + 1}.${n}（${id(i)}）\n${d}`).join('\n')
    const method = subs.map(([n], i) => `${i + 1}.${n}（${id(i)}）\n1）执行操作；`).join('\n')
    const outline = extractOutline(buildDocx({
      content: [
        { kind: 'p', para: { text: '测试项及方法', heading: 2, numId: 1, ilvl: 1 } },
        { kind: 'p', para: { text: '功能测试', heading: 4, numId: 1, ilvl: 3 } },
        { kind: 'tbl', rows: fullItemTable('项', 'XQ_P', '《某需求规格说明》3.1 项', '需求描述原文。', desc, method) }
      ]
    }), new IssueCollector())
    const first = extractRecordCases(buildDocx({
      content: [
        { kind: 'p', para: { text: '测试记录', heading: 1 } },
        ...subs.map(([n], i) => recordTable('YL_P_' + String(i + 1).padStart(3, '0'), n, 'XQ_P', ['通过'], expects[i] ?? '期望文字'))
      ]
    }), new IssueCollector())
    return buildConfData(outline, first, [], PARAMS, 'brief', 'merged').rows[0].result
  }

  test('列4 合并成段：只说操作过程的分句筛掉；整句取不到结果时退到记录期望', () => {
    const result = mergedOf([
      ['指令包生成流程验证正常功能', '通过人工加载计划后点击指令编制，查看动作序列是否正确编制、指令序列是否打包生成指令数据，编制完成后查看反演结果及日志记录。'],
      ['指令包生成正常功能', '通过人工解析并生成指令数据，查看指令码和数传星历表生成情况并进行比对检查。']
    ], ['期望文字', '检查指令数据正确'])
    expect(result).toBe('动作序列正确编制、指令序列打包生成指令数据，指令数据正确；经过测试，符合需求')
  })

  test('列4 合并成段：通用结论并成操作枚举（前缀只留第一项；剥完与别项重名的还原）', () => {
    const ok = (n: string, d: string): [string, string] => [n, '通过人工在指令模板管理界面操作，' + d]
    const result = mergedOf([
      ok('指令模板查询正常功能', '查看查询结果是否正确。'),
      ok('指令模板修改正常功能', '查看是否修改成功并记录日志。'),
      ok('指令模板删除-指令删除正常功能', '查看是否删除并记录日志。'),
      ok('指令模板删除-模板删除正常功能', '查看模板是否删除并记录日志。'),
      ok('指令添加正常功能', '查看是否新增成功并记录日志。'),
      ok('指令删除正常功能', '查看是否删除并记录日志。'),
      ok('指令导出正常功能', '查看是否成功导出指令信息。')
    ])
    expect(result).toBe('指令模板查询、模板修改、指令删除、模板删除、添加、导出均正确；经过测试，符合需求')
  })

  test('列4 合并成段：异常场景要点归并成一句（不照抄「失败/未…」）；单个正向写法保留；长句加「异常场景下」', () => {
    // 混有「未查询到结果」（没有被拦截）→ 用「得到正确处理」
    expect(mergedOf([
      ['映射添加正常功能', '通过人工在映射界面添加，查看新增宏动作与模板映射是否成功。'],
      ['映射添加异常功能', '通过人工在映射界面输入非法信息，查看新增是否失败并弹出错误提示。'],
      ['映射删除异常功能', '通过人工在映射界面删除并取消，查看指令模板数据是否未删除。'],
      ['映射查询异常功能', '通过人工在映射界面输入不存在的名称，查看是否未查询到结果。']
    ])).toBe('新增宏动作与模板映射成功，异常操作均得到正确处理；经过测试，符合需求')
    // 全部被拦截且都有提示 → 「被正确拦截并给出错误提示」
    expect(mergedOf([
      ['映射添加异常功能', '通过人工在映射界面输入非法信息，查看新增是否失败并弹出错误提示。'],
      ['映射修改异常功能', '通过人工在映射界面输入非法信息，查看软件是否修改失败并给出错误提示。']
    ])).toBe('异常操作均被正确拦截并给出错误提示；经过测试，符合需求')
    // 单个正向写法也要点明是异常场景，否则会被读成前面正常操作的结果；要点里已写明「异常」的不重复加
    expect(mergedOf([
      ['计划获取异常功能', '通过人工在计划界面进行异常操作，查看软件是否给出错误提示并阻止操作。']
    ])).toBe('异常场景下，软件给出错误提示并阻止操作；经过测试，符合需求')
    expect(mergedOf([
      ['参数管理异常功能', '通过人工在参数管理中进行异常操作，查看软件是否能正确给出错误提示并阻止异常操作。']
    ])).toBe('软件正确给出错误提示并阻止异常操作；经过测试，符合需求')
    // 名字带「异常」但要点是正常流程的结果（绑定入库并记录日志）不加场景前缀
    expect(mergedOf([
      ['模版绑定指令异常功能', '通过人工在模板管理界面创建模板后绑定指令并添加参数，查看是否绑定入库并记录日志，验证软件模板绑定指令功能的正确性。']
    ])).toBe('绑定入库并记录日志；经过测试，符合需求')
    // 单个像故障的写法归并；长句（重传机制）不归并，只加场景前缀
    expect(mergedOf([
      ['模板创建异常功能', '通过人工在模板界面输入非法信息，查看模板是否未创建并弹出错误提示。']
    ])).toBe('异常操作被正确拦截并给出错误提示；经过测试，符合需求')
    expect(mergedOf([
      ['指令发送异常功能', '通过人工关闭上行场景后发送，查看软件是否在5秒内未收到应答时重传，连续三次重传失败后是否停止发控操作并记录失败日志。']
    ])).toBe('异常场景下，软件在5秒内未收到应答时重传，连续三次重传失败后停止发控操作并记录失败日志；经过测试，符合需求')
  })

  test('列4 合并成段：「具备…」补子项名做主语；同一子项内的并列分句同骨架合并', () => {
    const result = mergedOf([
      ['算法绑定与解绑正常功能', '通过人工在算法管理界面绑定与解绑，查看是否具备兼容性检查、影响范围分析及绑定状态实时更新。'],
      ['界面输入合法性验证正常功能', '通过人工在界面输入非法或超长内容并保存。']
    ], ['期望文字', '软件提示输入非法并拒绝保存，软件提示输入超长并拒绝保存'])
    expect(result).toBe('算法绑定与解绑具备兼容性检查、影响范围分析及绑定状态实时更新，软件提示输入非法、超长并拒绝保存；经过测试，符合需求')
  })

  test('列4 接口测试：补一句「异常场景下也能正确丢弃或处理」（两种写法）；非接口测试不加', () => {
    const build = (type: string): { lines: string; merged: string } => {
      const outline = extractOutline(buildDocx({
        content: [
          { kind: 'p', para: { text: '测试项及方法', heading: 2, numId: 1, ilvl: 1 } },
          { kind: 'p', para: { text: type, heading: 4, numId: 1, ilvl: 3 } },
          { kind: 'tbl', rows: fullItemTable('与甲软件接口', 'XQ_Q', '《某需求规格说明》4.2 外部接口需求', '接口需求描述原文。',
            '1.与甲软件接口（XQ_Q001）\n通过使用甲软件向被测软件发送接口数据，查看双方是否正确接收和发送接口数据。',
            '1.与甲软件接口（XQ_Q001）\n1）执行操作一；') }
        ]
      }), new IssueCollector())
      const first = extractRecordCases(buildDocx({
        content: [
          { kind: 'p', para: { text: '测试记录', heading: 1 } },
          recordTable('YL_Q_001', '与甲软件接口', 'XQ_Q', ['通过'], '期望文字')
        ]
      }), new IssueCollector())
      return {
        lines: buildConfData(outline, first, [], PARAMS, 'brief', 'lines').rows[0].result,
        merged: buildConfData(outline, first, [], PARAMS, 'brief', 'merged').rows[0].result
      }
    }
    const iface = build('接口测试')
    expect(iface.lines).toBe('与甲软件接口：双方正确接收和发送接口数据\n异常场景下也能正确丢弃或处理\n经过测试，符合需求')
    expect(iface.merged).toBe('双方正确接收和发送接口数据，异常场景下也能正确丢弃或处理；经过测试，符合需求')
    expect(build('功能测试').merged).toBe('双方正确接收和发送接口数据；经过测试，符合需求')
  })

  test('列4 修整：记录期望里只差句首「软件」的重复句去重；句中「的情况」剥掉；分号分层', () => {
    const outline = extractOutline(buildDocx({
      content: [
        { kind: 'p', para: { text: '测试项及方法', heading: 2, numId: 1, ilvl: 1 } },
        { kind: 'p', para: { text: '安全性测试', heading: 4, numId: 1, ilvl: 3 } },
        { kind: 'tbl', rows: fullItemTable('非法字符', 'XQ_L', '《某需求规格说明》3.11 非法字符', '非法字符需求描述原文。', '综述。', '1.非法字符测试（XQ_L001）\n1）执行操作一；\n2）执行操作二；\n3）执行操作三；') }
      ]
    }), new IssueCollector())
    const first = extractRecordCases(buildDocx({
      content: [
        { kind: 'p', para: { text: '测试记录', heading: 1 } },
        recordTableExpects('YL_L_001', '非法字符测试', 'XQ_L', [
          '软件弹出非法字符错误提示并拒绝保存',
          '弹出非法字符错误提示并拒绝保存',
          '未授权用户不能访问数据库表的情况，可以对数据库表进行访问操作'
        ])
      ]
    }), new IssueCollector())
    const lines = buildConfData(outline, first, [], PARAMS, 'brief', 'lines')
    const merged = buildConfData(outline, first, [], PARAMS, 'brief', 'merged')
    expect(lines.rows[0].result).toBe('非法字符：软件弹出非法字符错误提示并拒绝保存，未授权用户不能访问数据库表，可以对数据库表进行访问操作\n经过测试，符合需求')
    expect(merged.rows[0].result).toBe('软件弹出非法字符错误提示并拒绝保存，未授权用户不能访问数据库表，可以对数据库表进行访问操作；经过测试，符合需求')
  })

  test('列4 肯定化：名词性「身份验证」不被误删；句首「验证…正确」与「入库验证成功」照删', () => {
    const outline = extractOutline(buildDocx({
      content: [
        { kind: 'p', para: { text: '测试项及方法', heading: 2, numId: 1, ilvl: 1 } },
        { kind: 'p', para: { text: '安全性测试', heading: 4, numId: 1, ilvl: 3 } },
        { kind: 'tbl', rows: fullItemTable('身份认证', 'XQ_N', '《某需求规格说明》3.13 身份', '身份需求描述原文。', '综述。', '1.身份认证测试（XQ_N001）\n1）执行操作一；\n2）执行操作二；') }
      ]
    }), new IssueCollector())
    const run = (expects: string[]): string => {
      const first = extractRecordCases(buildDocx({
        content: [
          { kind: 'p', para: { text: '测试记录', heading: 1 } },
          recordTableExpects('YL_N_001', '身份认证测试', 'XQ_N', expects)
        ]
      }), new IssueCollector())
      return buildConfData(outline, first, [], PARAMS).rows[0].result
    }
    // 要点取前两条期望：句首「验证…正确」照删；名词性「身份验证」不动
    expect(run(['通过身份验证并正常进入软件主界面', '验证帧格式与包格式正确'])).toBe('身份认证：通过身份验证并正常进入软件主界面，帧格式与包格式正确\n经过测试，符合需求')
    // 「保存入库验证成功」这类动宾结构照删
    expect(run(['保存入库验证成功', '通过身份验证并正常进入软件主界面'])).toBe('身份认证：保存入库成功，通过身份验证并正常进入软件主界面\n经过测试，符合需求')
  })

  test('列4 修整：名词化残句（以「情况」结尾、无断言谓词）成句——补「具备」；「具备X及阻止」改写成「能给出X并阻止操作」', () => {
    const run = (desc: string): string => {
      const outline = extractOutline(buildDocx({
        content: [
          { kind: 'p', para: { text: '测试项及方法', heading: 2, numId: 1, ilvl: 1 } },
          { kind: 'p', para: { text: '功能测试', heading: 4, numId: 1, ilvl: 3 } },
          { kind: 'tbl', rows: fullItemTable('异常处理', 'XQ_M', '《某需求规格说明》3.12 异常', '异常需求描述原文。',
            '1.异常功能（XQ_M001）\n' + desc,
            '1.异常功能（XQ_M001）\n1）执行操作一；') }
        ]
      }), new IssueCollector())
      const first = extractRecordCases(buildDocx({
        content: [
          { kind: 'p', para: { text: '测试记录', heading: 1 } },
          recordTable('YL_M_001', '异常功能', 'XQ_M', ['通过'], '期望文字')
        ]
      }), new IssueCollector())
      return buildConfData(outline, first, [], PARAMS).rows[0].result
    }
    expect(run('通过人工在管理界面进行异常操作，查看软件错误提示及阻止情况，验证软件异常处理实现的正确性。')).toBe('异常：软件给出错误提示并阻止操作\n经过测试，符合需求')
    expect(run('通过人工在管理界面进行异常操作，查看软件错误提示及日志记录情况，验证软件异常处理实现的正确性。')).toBe('异常：具备错误提示及日志记录\n经过测试，符合需求')
  })

  test('列4 子项分解（真实大纲句式）：描述格「查看…是否X，验证…正确性」提取结果要点；子项名剥后缀；没记录到的子项按大纲子项描述原文写出', () => {
    const spec: DocSpec = {
      content: [
        { kind: 'p', para: { text: '测试项及方法', heading: 2, numId: 1, ilvl: 1 } },
        { kind: 'p', para: { text: '功能测试', heading: 4, numId: 1, ilvl: 3 } },
        { kind: 'tbl', rows: fullItemTable('项戊', 'XQ_E', '《某需求规格说明》3.5 功能戊', '功能戊需求描述原文。',
          '1.参数查询正常功能（XQ_E001）\n通过人工在参数管理窗口输入参数标识，点击查询按钮，查看查询结果是否正确显示符合条件的参数信息，验证软件参数查询实现的正确性。\n' +
          '2.参数新增正常功能（XQ_E002）\n通过人工在参数管理窗口点击新增按钮并保存，查看参数是否成功入库并在参数列表中显示，验证软件参数新增实现的正确性。\n' +
          '3.参数管理异常功能（XQ_E003）\n通过人工在参数管理中进行异常操作（如输入不完整参数信息、重复参数标识等），查看软件是否能正确给出错误提示并阻止异常操作，验证软件参数管理异常处理实现的正确性。',
          '1.参数查询正常功能（XQ_E001）\n1）执行操作一；\n2.参数新增正常功能（XQ_E002）\n1）执行操作二；\n3.参数管理异常功能（XQ_E003）\n1）执行操作三；') }
      ]
    }
    const outline = extractOutline(buildDocx(spec), new IssueCollector())
    const first = extractRecordCases(buildDocx({
      content: [
        { kind: 'p', para: { text: '测试记录', heading: 1 } },
        recordTable('YL_E_001', '参数查询正常功能', 'XQ_E', ['通过'], '查询结果正确显示符合条件的参数信息'),
        recordTable('YL_E_002', '参数新增正常功能', 'XQ_E', ['通过'], '参数成功入库并在参数列表中显示')
      ]
    }), new IssueCollector())
    const data = buildConfData(outline, first, [], PARAMS)
    expect(data.rows[0].result).toBe('参数查询：查询结果正确显示符合条件的参数信息\n参数新增：参数成功入库并在参数列表中显示\n参数管理异常：通过人工在参数管理中进行异常操作（如输入不完整参数信息、重复参数标识等），查看软件是否能正确给出错误提示并阻止异常操作，验证软件参数管理异常处理实现的正确性\n经过测试，符合需求')
  })

  test('未上传回归记录：首轮不通过项照样输出证明文字 + 告警提示尽量上传回归记录', () => {
    const { outline, first } = parseFixtures()
    const data = buildConfData(outline, first, [], PARAMS)
    expect(data.rows.map(r => r.result)).toEqual(['用例乙：期望文字乙\n经过测试，符合需求', '用例丁：用例丁综述\n未测试'])
    expect(data.stats.firstFail).toBe(1)
    expect(data.stats.regLeft).toBe(2)
    const warn = data.issues.find(i => i.code === 'REPORT_REG_MISSING')
    expect(warn !== undefined && warn.message.includes('建议上传回归测试记录')).toBe(true)
  })

  test('静态/动态分组：表26 只含动态类型；文档审查段落独立统计；2.1 问题按首轮不通过', () => {
    const { outline, first, reg } = parseFixtures()
    const data = buildConfData(outline, first, reg, PARAMS)
    expect(STATIC_TYPES.has('文档审查') && STATIC_TYPES.has('静态分析')).toBe(true)
    // 动态类型 = 功能测试 + 性能测试（静态分析/文档审查不算）
    expect(data.t26Rows.map(r => [r.t26Type, r.t26Total, r.t26Exec, r.t26Unexec, r.t26Pass, r.t26Fail])).toEqual([
      ['功能测试', 1, 1, 0, 0, 1],
      ['性能测试', 1, 0, 1, 0, 0]
    ])
    expect(data.vars.t26STotal).toBe(2)
    expect(data.vars.p244Cases).toBe(2)
    expect(data.vars.p244ExecPhrase).toBe('执行1个、未执行1个')
    expect(data.vars.p244TypeCount).toBe(2)
    // 文档审查（静态，转换层固定 2 步）：设计 2、执行 1、不通过 0
    expect([data.vars.p221Designed, data.vars.p221Exec, data.vars.p221Failed]).toEqual([2, 1, 0])
    // 全量类型清单含静态；用例数（步骤行）6 = 静态 2+2 + 动态 1+1
    expect(data.vars.p173Types).toBe('文档审查、功能测试、静态分析、性能测试')
    expect(data.vars.p173TypeCount).toBe(4)
    expect([data.vars.p173Items, data.vars.p174Cases, data.vars.p23bItems, data.vars.p23cCases]).toEqual([6, 6, 6, 6])
    // 2.1 / 2.3d 问题数 = 首轮不通过步骤行 2；等级/类型默认归类
    expect([data.vars.p21Total, data.vars.p21General, data.vars.p21Other, data.vars.p23dProblems]).toEqual([2, 2, 2, 2])
    // 表33/34：一般×其他 = 2；归零 1 / 遗留 1
    expect([data.vars.q33GeneralOther, data.vars.q33GeneralZero, data.vars.q33GeneralLeft, data.vars.q33SumOther]).toEqual([2, 1, 1, 2])
    expect([data.vars.q34GeneralFunc, data.vars.q34SumFunc, data.vars.q34GeneralZero, data.vars.q34GeneralLeft]).toEqual([1, 1, 1, 1])
    // 表34 固定四列：静态分析的不通过只进总计 → 有告警
    expect(data.issues.some(i => i.code === 'REPORT_T34_UNMATCHED' && i.message.includes('静态分析'))).toBe(true)
    // 表26 导语：有未执行 → 不写「无未执行」
    expect(data.vars.p26NoUnexecText).toBe('另有 1 个用例未执行，见上表未执行列。')
  })

  test('列4 偏薄的行补内容：整格不到 80 字才补记录期望（最多 3 条），共有前缀合并；泛称已覆盖的不补；够 80 字不补', () => {
    const run = (expects: string[], type: string, desc: string): { lines: string; merged: string } => {
      const outline = extractOutline(buildDocx({
        content: [
          { kind: 'p', para: { text: '测试项及方法', heading: 2, numId: 1, ilvl: 1 } },
          { kind: 'p', para: { text: type, heading: 4, numId: 1, ilvl: 3 } },
          { kind: 'tbl', rows: fullItemTable('与甲软件接口', 'XQ_Q', '《某需求规格说明》4.2 外部接口需求', '接口需求描述原文。',
            '1.与甲软件接口（XQ_Q001）\n' + desc,
            '1.与甲软件接口（XQ_Q001）\n1）执行操作一；') }
        ]
      }), new IssueCollector())
      const first = extractRecordCases(buildDocx({
        content: [
          { kind: 'p', para: { text: '测试记录', heading: 1 } },
          recordTableExpects('YL_Q_001', '与甲软件接口', 'XQ_Q', expects)
        ]
      }), new IssueCollector())
      return {
        lines: buildConfData(outline, first, [], PARAMS, 'brief', 'lines').rows[0].result,
        merged: buildConfData(outline, first, [], PARAMS, 'brief', 'merged').rows[0].result
      }
    }
    const both = '通过使用甲软件向被测软件发送接口数据，查看双方是否正确接收和发送接口数据。'
    // 4 条里补 3 条；同一「主体 + 正确接收到」的对象并成顿号
    const r = run(['被测软件正确接收到甲数据', '被测软件正确接收到乙数据', '被测软件正确接收到丙数据', '被测软件正确接收到丁数据'], '接口测试', both)
    expect(r.merged).toBe('双方正确接收和发送接口数据，被测软件正确接收到甲数据、乙数据、丙数据；异常场景下也能正确丢弃或处理；经过测试，符合需求')
    expect(r.lines).toBe('与甲软件接口：双方正确接收和发送接口数据，被测软件正确接收到甲数据、乙数据、丙数据\n异常场景下也能正确丢弃或处理\n经过测试，符合需求')
    // 证明里已有同一「主体 + 谓语」的泛称（被测软件正确接收到数据）→ 具体对象不补
    const generic = run(['被测软件正确接收到甲数据'], '功能测试', '通过使用甲软件向被测软件发送接口数据，查看被测软件是否正确接收到数据。')
    expect(generic.merged).toBe('被测软件正确接收到数据；经过测试，符合需求')
    // 整格已够 80 字 → 不补
    const longDesc = '通过人工在界面执行操作，查看软件是否正确完成甲操作并记录日志，同时正确完成乙操作并记录日志，同时正确完成丙操作并记录日志，同时正确完成丁操作并记录日志，同时正确完成戊操作并记录日志，验证软件功能实现的正确性。'
    expect(run(['被测软件正确接收到甲数据'], '功能测试', longDesc).merged).not.toContain('甲数据')
  })

  test('未测试项诊断：记录里有同名用例但标识/追踪项对不上时，逐项列出候选与差异', () => {
    const spec: DocSpec = {
      content: [
        { kind: 'p', para: { text: '测试项及方法', heading: 2, numId: 1, ilvl: 1 } },
        { kind: 'p', para: { text: '功能测试', heading: 4, numId: 1, ilvl: 3 } },
        { kind: 'tbl', rows: fullItemTable('项乙', 'XQ_B', '《某需求规格说明》3.2 功能乙', '功能乙需求描述原文。', '1.用例乙（XQ_B001）\n用例乙综述。', '1.用例乙（XQ_B001）\n1）执行操作乙；') }
      ]
    }
    const outline = extractOutline(buildDocx(spec), new IssueCollector())
    // 记录用例名与大纲相同，但标识类型码与追踪项标识都是旧的 → 匹配不上
    const first = extractRecordCases(buildDocx({
      content: [
        { kind: 'p', para: { text: '测试记录', heading: 1 } },
        recordTable('YL_C_001', '用例乙', 'XQ_OLD', ['通过'], '期望文字乙', '旧项名')
      ]
    }), new IssueCollector())
    const data = buildConfData(outline, first, [], PARAMS)
    expect(data.stats.untested).toBe(1)
    expect(data.untestedDiag.length).toBe(1)
    const d = data.untestedDiag[0]
    expect(d.no).toBe(1)
    expect(d.name).toBe('项乙')
    expect(d.cases).toEqual(['YL_B_001 用例乙'])
    expect(d.hints.some(h => h.includes('同名用例') && h.includes('标识不同') && h.includes('YL_C_001') && h.includes('旧项名') && h.includes('该记录未匹配'))).toBe(true)
  })

  test('用例级改版漂移重定位：标识指向的子项名对不上，按用例名唯一锁定同项另一子项（证据错位）', () => {
    const spec: DocSpec = {
      content: [
        { kind: 'p', para: { text: '测试项及方法', heading: 2, numId: 1, ilvl: 1 } },
        { kind: 'p', para: { text: '功能测试', heading: 4, numId: 1, ilvl: 3 } },
        { kind: 'tbl', rows: fullItemTable('指令管理', 'XQ_T', '《某需求规格说明》3.20 指令', '指令描述。',
          '1.指令复制新增正常功能（XQ_T001）\n通过人工复制新增指令，查看是否成功新增一条指令。\n2.指令导出正常功能（XQ_T002）\n通过人工导出指令，查看是否成功导出指令信息。',
          '1.指令复制新增正常功能（XQ_T001）\n1）执行操作一；\n2.指令导出正常功能（XQ_T002）\n1）执行操作二；') }
      ]
    }
    const outline = extractOutline(buildDocx(spec), new IssueCollector())
    const first = extractRecordCases(buildDocx({
      content: [
        { kind: 'p', para: { text: '测试记录', heading: 1 } },
        recordTable('YL_T_001', '指令导出正常功能', 'XQ_T', ['通过'], '成功导出指令信息')
      ]
    }), new IssueCollector())
    const data = buildConfData(outline, first, [], PARAMS, 'brief', 'merged')
    // 记录只有「指令导出」：按用例名落到导出子项；复制新增没有记录 → 按大纲子项描述原文写出
    expect(data.rows[0].result).toBe('成功导出指令信息；指令复制新增：通过人工复制新增指令，查看是否成功新增一条指令；经过测试，符合需求')
    const w = data.issues.find(i => i.code === 'REPORT_MATCH_BY_CASE_NAME')
    expect(w !== undefined && w.message.includes('指令复制新增') && w.message.includes('指令导出')).toBe(true)
  })

  test('撞号消歧：同 caseId 跨章节两行时按用例名落位（用户质疑"未测试"实证的 bug）', () => {
    // 大纲两个项共用 itemId XQ_A（撞号跨章节），各有一行 caseId YL_A_001 但用例名不同；
    // 记录表「测试用例名称」= 用例名乙 → 必须落到项乙，不能盲取第一行记到项甲头上
    const spec: DocSpec = {
      content: [
        { kind: 'p', para: { text: '测试项及方法', heading: 2, numId: 1, ilvl: 1 } },
        { kind: 'p', para: { text: '功能测试', heading: 4, numId: 1, ilvl: 3 } },
        { kind: 'tbl', rows: fullItemTable('项甲', 'XQ_A', '《某需求规格说明》3.1 甲', '甲描述。', '1.用例名甲（XQ_A001）\n甲综述。', '1.用例名甲（XQ_A001）\n1）执行操作甲；') },
        { kind: 'p', para: { text: '性能测试', heading: 4, numId: 1, ilvl: 3 } },
        { kind: 'tbl', rows: fullItemTable('项乙', 'XQ_A', '《某需求规格说明》3.2 乙', '乙描述。', '1.用例名乙（XQ_A001）\n乙综述。', '1.用例名乙（XQ_A001）\n1）执行操作乙；') }
      ]
    }
    const outline = extractOutline(buildDocx(spec), new IssueCollector())
    const first = extractRecordCases(buildDocx({
      content: [
        { kind: 'p', para: { text: '测试记录', heading: 1 } },
        recordTable('YL_A_001', '用例名乙', 'XQ_A', ['通过'], '期望文字乙')
      ]
    }), new IssueCollector())
    const data = buildConfData(outline, first, [], PARAMS)
    expect(data.rows.map(r => r.result)).toEqual(['用例名甲：甲综述\n未测试', '用例名乙：期望文字乙\n经过测试，符合需求'])
    expect(data.stats.untested).toBe(1)
    expect(data.stats.firstPass).toBe(1)
  })

  test('改版漂移重定位：标识指向旧项（名不符），按追踪名+用例名唯一锁定新项', () => {
    // 真实形态（WQ）：旧标识 XQ_SU_PJRT 在新大纲里给了「凭据检索」，旧记录表名/追踪名仍是「关键词检索」
    const spec: DocSpec = {
      content: [
        { kind: 'p', para: { text: '测试项及方法', heading: 2, numId: 1, ilvl: 1 } },
        { kind: 'p', para: { text: '功能测试', heading: 4, numId: 1, ilvl: 3 } },
        { kind: 'tbl', rows: fullItemTable('凭据检索', 'XQ_PJRT', '隐含需求', '凭据描述。', '1.甲凭据用例（XQ_PJRT001）\n甲综述。', '1.甲凭据用例（XQ_PJRT001）\n1）执行操作甲；') },
        { kind: 'p', para: { text: '性能测试', heading: 4, numId: 1, ilvl: 3 } },
        { kind: 'tbl', rows: fullItemTable('关键词检索', 'XQ_GC', '《某需求规格说明》3.8 关键词检索', '关键词描述。', '1.关键词检索（XQ_GC001）\n关键词综述。', '1.关键词检索（XQ_GC001）\n1）执行操作关键词；') }
      ]
    }
    const outline = extractOutline(buildDocx(spec), new IssueCollector())
    const first = extractRecordCases(buildDocx({
      content: [
        { kind: 'p', para: { text: '测试记录', heading: 1 } },
        recordTable('YL_PJRT_001', '关键词检索', 'XQ_PJRT', ['通过'], '期望文字关键词', '关键词检索')
      ]
    }), new IssueCollector())
    const data = buildConfData(outline, first, [], PARAMS)
    // 记录结果重定位到「关键词检索」；凭据检索不再错收别人的结果
    expect(data.rows.map(r => r.result)).toEqual(['甲凭据用例：甲综述\n未测试', '关键词检索：期望文字关键词\n经过测试，符合需求'])
    expect(data.stats.untested).toBe(1)
    expect(data.stats.firstPass).toBe(1)
    const w = data.issues.find(i => i.code === 'REPORT_MATCH_BY_NAME')
    expect(w !== undefined && w.message.includes('凭据检索') && w.message.includes('关键词检索')).toBe(true)
  })

  test('零宽字符不阻断匹配：标识/用例名混入 U+200B 仍按等值命中（同事反馈排查）', () => {
    const spec: DocSpec = {
      content: [
        { kind: 'p', para: { text: '测试项及方法', heading: 2, numId: 1, ilvl: 1 } },
        { kind: 'p', para: { text: '功能测试', heading: 4, numId: 1, ilvl: 3 } },
        { kind: 'tbl', rows: fullItemTable('项甲', 'XQ_A', '《某需求规格说明》3.1 甲', '甲描述。', '1.用例甲（XQ_A001）\n甲综述。', '1.用例甲（XQ_A001）\n1）执行操作甲；') }
      ]
    }
    const outline = extractOutline(buildDocx(spec), new IssueCollector())
    const ZW = String.fromCharCode(0x200b)
    const first = extractRecordCases(buildDocx({
      content: [
        { kind: 'p', para: { text: '测试记录', heading: 1 } },
        recordTable('YL' + ZW + '_A_001', '用例' + ZW + '甲', 'XQ_A', ['通过'], '期望文字甲')
      ]
    }), new IssueCollector())
    const data = buildConfData(outline, first, [], PARAMS)
    // 用例名含零宽字符：证明文字按解析原值列出（含 U+200B），匹配不受影响
    expect(data.rows.map(r => r.result)).toEqual(['用例甲：期望文字甲\n经过测试，符合需求'])
    expect(data.stats.untested).toBe(0)
  })

  test('撞号且用例名对不上：回退首行 + REPORT_DUP_CASEID 点名（原静默错配盲区）', () => {
    // 同事反馈「实际有测试却显示未测试」的可达形态：标识撞号、名称消歧落空 → 结果记到回退行、被挤掉的项凭空未测试
    const spec: DocSpec = {
      content: [
        { kind: 'p', para: { text: '测试项及方法', heading: 2, numId: 1, ilvl: 1 } },
        { kind: 'p', para: { text: '功能测试', heading: 4, numId: 1, ilvl: 3 } },
        { kind: 'tbl', rows: fullItemTable('项甲', 'XQ_A', '《某需求规格说明》3.1 甲', '甲描述。', '1.用例名甲（XQ_A001）\n甲综述。', '1.用例名甲（XQ_A001）\n1）执行操作甲；') },
        { kind: 'p', para: { text: '性能测试', heading: 4, numId: 1, ilvl: 3 } },
        { kind: 'tbl', rows: fullItemTable('项乙', 'XQ_A', '《某需求规格说明》3.2 乙', '乙描述。', '1.用例名乙（XQ_A001）\n乙综述。', '1.用例名乙（XQ_A001）\n1）执行操作乙；') }
      ]
    }
    const outline = extractOutline(buildDocx(spec), new IssueCollector())
    const first = extractRecordCases(buildDocx({
      content: [
        { kind: 'p', para: { text: '测试记录', heading: 1 } },
        recordTable('YL_A_001', '与两行都不同的用例名', 'XQ_A', ['通过'], '期望文字X')
      ]
    }), new IssueCollector())
    const data = buildConfData(outline, first, [], PARAMS)
    expect(data.rows.map(r => r.result)).toEqual(['用例名甲：期望文字X\n经过测试，符合需求', '用例名乙：乙综述\n未测试'])
    const w = data.issues.find(i => i.code === 'REPORT_DUP_CASEID')
    expect(w !== undefined && w.message.includes('2 行') && w.message.includes('项甲') && w.message.includes('未测试')).toBe(true)
  })

  test('标识多子项段（同事习惯 YL_SU_STJS_SU01_001）：删段按用例名对齐到同项用例', () => {
    // 2026-11-27 同事揭晓根因：记录用例标识比大纲多一段子项号（SU01），精确/去尾号都够不着
    // → matchRow 段级对齐（删段候选须同落一个大纲基形）+ 用例名消歧，工具三同享
    const spec: DocSpec = {
      content: [
        { kind: 'p', para: { text: '测试项及方法', heading: 2, numId: 1, ilvl: 1 } },
        { kind: 'p', para: { text: '功能测试', heading: 4, numId: 1, ilvl: 3 } },
        { kind: 'tbl', rows: fullItemTable('检索测试', 'XQ_SU_STJS', '《某需求规格说明》3.1 检索', '检索需求描述原文。', '1.检索正常（XQ_SU_STJS_SU01）\n检索正常综述。\n2.检索异常（XQ_SU_STJS_SU02）\n检索异常综述。', '1.检索正常（XQ_SU_STJS_SU01）\n1）执行操作，查看结果是否正确；\n2.检索异常（XQ_SU_STJS_SU02）\n1）执行异常操作，查看结果是否正确；') }
      ]
    }
    const outline = extractOutline(buildDocx(spec), new IssueCollector())
    const first = extractRecordCases(buildDocx({
      content: [
        { kind: 'p', para: { text: '测试记录', heading: 1 } },
        recordTable('YL_SU_STJS_SU01_001', '检索正常', 'XQ_SU_STJS', ['通过'], '期望文字检索', '检索测试')
      ]
    }), new IssueCollector())
    const data = buildConfData(outline, first, [], PARAMS)
    // 段级对齐前 matchRow 落空 → 该项凭空「未测试」；现在按用例名落到检索正常这例，项级结果取记录期望文字；
    // 没记录的「检索异常」按大纲子项描述原文写出
    expect(data.rows.map(r => r.result)).toEqual(['检索正常：期望文字检索\n检索异常：检索异常综述\n经过测试，符合需求'])
    expect(data.stats.untested).toBe(0)
    expect(data.stats.firstPass).toBe(1)
  })

  test('两子项两张表（IO01/IO02 同用例名）：子项号序数落位 + REPORT_SEG_MATCH 点名', () => {
    // 同事口径（2026-11-27）：一个测试项 2 个子项 = 2 张用例表（YL_IO_RWGL_IO01_001 / IO02_001），
    // 子项号 = 大纲该测试项用例序；用例名对不上时按序数落位并点名请核对
    const spec: DocSpec = {
      content: [
        { kind: 'p', para: { text: '测试项及方法', heading: 2, numId: 1, ilvl: 1 } },
        { kind: 'p', para: { text: '功能测试', heading: 4, numId: 1, ilvl: 3 } },
        { kind: 'tbl', rows: fullItemTable('读写管理测试', 'XQ_IO_RWGL', '《某需求规格说明》3.1 读写', '读写需求描述原文。', '1.读写管理（XQ_IO_RWGL01）\n综述。\n2.读写管理（XQ_IO_RWGL02）\n综述。', '1.读写管理（XQ_IO_RWGL01）\n1）执行操作，查看结果是否正确；\n2.读写管理（XQ_IO_RWGL02）\n1）执行操作，查看结果是否正确；') }
      ]
    }
    const outline = extractOutline(buildDocx(spec), new IssueCollector())
    const first = extractRecordCases(buildDocx({
      content: [
        { kind: 'p', para: { text: '测试记录', heading: 1 } },
        recordTable('YL_IO_RWGL_IO01_001', '同事随手写的名', 'XQ_IO_RWGL', ['通过'], '期望文字读', '读写管理测试'),
        recordTable('YL_IO_RWGL_IO02_001', '同事随手写的名', 'XQ_IO_RWGL', ['通过'], '期望文字写', '读写管理测试')
      ]
    }), new IssueCollector())
    const data = buildConfData(outline, first, [], PARAMS)
    expect(data.stats.untested).toBe(0)
    expect(data.stats.firstPass).toBe(1)
    const warns = data.issues.filter(i => i.code === 'REPORT_SEG_MATCH')
    expect(warns.length).toBe(2)
    expect(warns.some(w => w.message.includes('第 1 个用例（YL_IO_RWGL_001）'))).toBe(true)
    expect(warns.some(w => w.message.includes('第 2 个用例（YL_IO_RWGL_002）'))).toBe(true)
  })

  test('大纲用例标题带子项标识（XQ_IO_RWGL_IO01）：硬键落位，用例名对不上也不再猜', () => {
    // 大纲标题的用例级标识派生硬键：XQ_IO_RWGL_IO01 → YL_IO_RWGL_IO01，与记录标识严丝合缝
    const spec: DocSpec = {
      content: [
        { kind: 'p', para: { text: '测试项及方法', heading: 2, numId: 1, ilvl: 1 } },
        { kind: 'p', para: { text: '功能测试', heading: 4, numId: 1, ilvl: 3 } },
        { kind: 'tbl', rows: fullItemTable('读写管理测试', 'XQ_IO_RWGL', '《某需求规格说明》3.1 读写', '读写需求描述原文。', '1.读写管理（XQ_IO_RWGL_IO01）\n综述。\n2.读写管理（XQ_IO_RWGL_IO02）\n综述。', '1.读写管理（XQ_IO_RWGL_IO01）\n1）执行操作，查看结果是否正确；\n2.读写管理（XQ_IO_RWGL_IO02）\n1）执行操作，查看结果是否正确；') }
      ]
    }
    const outline = extractOutline(buildDocx(spec), new IssueCollector())
    const first = extractRecordCases(buildDocx({
      content: [
        { kind: 'p', para: { text: '测试记录', heading: 1 } },
        recordTable('YL_IO_RWGL_IO01_001', '同事随手写的名', 'XQ_IO_RWGL', ['通过'], '期望文字读', '读写管理测试'),
        recordTable('YL_IO_RWGL_IO02_001', '同事随手写的名', 'XQ_IO_RWGL', ['未通过'], '期望文字写', '读写管理测试')
      ]
    }), new IssueCollector())
    const data = buildConfData(outline, first, [], PARAMS)
    // 硬键严丝合缝 → 静默落位，无猜测性告警；第二表未通过 → 首轮未通过
    expect(data.stats.untested).toBe(0)
    expect(data.stats.firstFail).toBe(1)
    expect(data.issues.some(i => i.code === 'REPORT_SEG_MATCH')).toBe(false)
  })

  test('记录类型码与大纲不同（YL_DC3_001 ↔ YL_DC_001）：追踪行测试项名称兜底计数，隐含需求格不再点名', () => {
    // 同事形态（2026-11-28 实测大纲）：记录标识类型码与大纲不一致，caseId 路线全断；
    // 追踪行的测试项名称定位到唯一测试项 → 单用例直接落位，不再凭空「未测试」。
    // 静态类追踪关系写「隐含需求」是合法形态 → 不再出 TRACE_REL_UNPARSED
    const spec: DocSpec = {
      content: [
        { kind: 'p', para: { text: '测试项及方法', heading: 2, numId: 1, ilvl: 1 } },
        { kind: 'p', para: { text: '文档审查', heading: 4, numId: 1, ilvl: 3 } },
        { kind: 'tbl', rows: fullItemTable('文档审查', 'XQ_DC', '隐含需求', '--', '1.用例丁（XQ_DC001）\n用例丁综述。', '1.用例丁（XQ_DC001）\n1）执行操作丁，查看结果是否正确；') }
      ]
    }
    const issO = new IssueCollector()
    const outline = extractOutline(buildDocx(spec), issO)
    expect(issO.issues.some(i => i.code === 'TRACE_REL_UNPARSED')).toBe(false)
    expect(outline.items[0].traceSrs).toEqual({ chapter: '/', desc: '隐含需求' })
    const first = extractRecordCases(buildDocx({
      content: [
        { kind: 'p', para: { text: '测试记录', heading: 1 } },
        recordTable('YL_DC3_001', '用例丁', 'XQ_DC3', ['通过'], '期望文字丁', '文档审查')
      ]
    }), new IssueCollector())
    const data = buildConfData(outline, first, [], PARAMS)
    // 文档审查是静态类：不进需求符合性表（2026-12-25 口径），项级统计不计
    expect(data.rows.length).toBe(0)
    expect(data.stats.untested).toBe(0)
    expect(data.stats.firstPass).toBe(0)
    // 单用例测试项 + 名称唯一 = 强证据 → 静默落位；名称/剥序号名/序数落位的点名口径见 REGRESS/REPORT_ITEM_MATCH
    expect(data.issues.some(i => i.code === 'REPORT_DUP_CASEID')).toBe(false)
  })

  test('记录表少于大纲用例：REPORT_COVERAGE 显性提示（解析漏表防线）', () => {
    const { outline, first } = parseFixtures()
    const data = buildConfData(outline, first.slice(0, 2), [], PARAMS)
    const cov = data.issues.find(i => i.code === 'REPORT_COVERAGE')
    expect(cov !== undefined && cov.message.includes('记录只有 2 张')).toBe(true)
    expect(data.stats.untested).toBe(1)
  })

  test('需求描述超长：smart 省略流程段 + DESC_LONG 提示；clip/full 模式可选', () => {
    // 项乙需求描述 = 概述 + 「处理流程如下：」 + 超长流程步骤（>400 字触发精简）
    const spec: DocSpec = {
      content: [
        { kind: 'p', para: { text: '测试项及方法', heading: 2, numId: 1, ilvl: 1 } },
        { kind: 'p', para: { text: '功能测试', heading: 4, numId: 1, ilvl: 3 } },
        { kind: 'tbl', rows: fullItemTable('项甲', 'XQ_A', '《某需求规格说明》3.1 甲', '该功能用于核验甲能力。', '1.用例甲（XQ_A001）\n甲综述。', '1.用例甲（XQ_A001）\n1）执行操作甲；') },
        { kind: 'p', para: { text: '性能测试', heading: 4, numId: 1, ilvl: 3 } },
        { kind: 'tbl', rows: fullItemTable('项乙', 'XQ_B', '《某需求规格说明》3.2 乙',
          '乙功能概述如下。\n处理流程如下：\n1）用户输入乙数据；\n' + '2）系统执行乙处理并回显结果；\n'.repeat(60),
          '1.用例乙（XQ_B001）\n乙综述。', '1.用例乙（XQ_B001）\n1）执行操作乙；') }
      ]
    }
    const outline = extractOutline(buildDocx(spec), new IssueCollector())
    const first = extractRecordCases(buildDocx({
      content: [
        { kind: 'p', para: { text: '测试记录', heading: 1 } },
        recordTable('YL_A_001', '用例甲', 'XQ_A', ['通过'], '期望文字甲'),
        recordTable('YL_B_001', '用例乙', 'XQ_B', ['通过'], '期望文字乙')
      ]
    }), new IssueCollector())
    const smart = buildConfData(outline, first, [], PARAMS, 'smart')
    expect(smart.rows[0].metric).toBe('该功能用于核验甲能力。')
    expect(smart.rows[1].metric).toBe('乙功能概述如下。\n……（已省略处理流程等内容，保留需求关键描述，全文详见需求规格说明）')
    expect(smart.issues.some(i => i.code === 'REPORT_DESC_LONG' && i.message.includes('智能精简'))).toBe(true)
    // clip 模式（v1 原行为）：不认流程段头，按 400 字截断
    const clip = buildConfData(outline, first, [], PARAMS, 'clip')
    expect(clip.rows[1].metric.includes('处理流程如下')).toBe(true)
    expect(clip.rows[1].metric.includes('（内容过长，已截断')).toBe(true)
    // full 模式：全文照排不精简
    const full = buildConfData(outline, first, [], PARAMS, 'full')
    expect(full.rows[1].metric.includes('处理流程如下')).toBe(true)
    expect(full.rows[1].metric.includes('已省略')).toBe(false)
    expect(full.rows[1].metric.includes('（内容过长')).toBe(false)
  })

  test('智能精简真实形态：『项名』的处理流程：段头 + 段内嵌过程句；无段头「流程从…开讲」', () => {
    // 真实大纲主流形态（128 个超长描述校准）：段头带项名前缀「变量名恢复的处理流程：」，
    // 且首段需求句里混写过程叙述（该功能首先校验…若文件非法…）——只留需求关键句
    const spec: DocSpec = {
      content: [
        { kind: 'p', para: { text: '测试项及方法', heading: 2, numId: 1, ilvl: 1 } },
        { kind: 'p', para: { text: '功能测试', heading: 4, numId: 1, ilvl: 3 } },
        { kind: 'tbl', rows: fullItemTable('项甲', 'XQ_A', '《某需求规格说明》3.1 甲',
          '能将给定二进制函数中的变量恢复为有明确含义的名称。该功能首先校验文件是否为合法二进制格式。若文件非法，系统直接输出错误提示并结束流程。变量名恢复的处理流程：\n1.获取伪代码及变量上下文。\n2.输出推断依据。',
          '1.用例甲（XQ_A001）\n甲综述。', '1.用例甲（XQ_A001）\n1）执行操作甲；') },
        { kind: 'p', para: { text: '性能测试', heading: 4, numId: 1, ilvl: 3 } },
        { kind: 'tbl', rows: fullItemTable('项乙', 'XQ_B', '《某需求规格说明》3.2 乙',
          'XX组件推荐功能用于将需求描述解析为结构化表示并生成推荐结果。流程从需求文本接收开始，首先进行初步解析，直至生成推荐结果或流程结束。用户需求进入子系统后被转交至推荐模块。',
          '1.用例乙（XQ_B001）\n乙综述。', '1.用例乙（XQ_B001）\n1）执行操作乙；') },
        { kind: 'p', para: { text: '接口测试', heading: 4, numId: 1, ilvl: 3 } },
        { kind: 'tbl', rows: fullItemTable('项丙', 'XQ_C', '《某需求规格说明》3.3 丙',
          'Escalation 战术抽取能从恶意样本中围绕权限提升相关的代码模块，输出该战术相关的函数地址、摘要描述与对应的源码形态信息Privilege Escalation战术语义规范的处理流程：(1)通过深度学习分析提取技术语义。',
          '1.用例丙（XQ_C001）\n丙综述。', '1.用例丙（XQ_C001）\n1）执行操作丙；') }
      ]
    }
    const outline = extractOutline(buildDocx(spec), new IssueCollector())
    const first = extractRecordCases(buildDocx({
      content: [
        { kind: 'p', para: { text: '测试记录', heading: 1 } },
        recordTable('YL_A_001', '用例甲', 'XQ_A', ['通过'], '期望文字甲'),
        recordTable('YL_B_001', '用例乙', 'XQ_B', ['通过'], '期望文字乙'),
        recordTable('YL_C_001', '用例丙', 'XQ_C', ['通过'], '期望文字丙')
      ]
    }), new IssueCollector())
    const data = buildConfData(outline, first, [], PARAMS, 'smart')
    // 项甲：段头截断 + 过程句剔除，只剩能力句
    expect(data.rows[0].metric).toBe('能将给定二进制函数中的变量恢复为有明确含义的名称。\n……（已省略处理流程等内容，保留需求关键描述，全文详见需求规格说明）')
    // 项乙：无段头「流程从…开讲」也算流程段，只留需求句
    expect(data.rows[1].metric).toBe('XX组件推荐功能用于将需求描述解析为结构化表示并生成推荐结果。\n……（已省略处理流程等内容，保留需求关键描述，全文详见需求规格说明）')
    // 项丙：英文前缀超长混排段头（真实残留形态）——截到段头名起点，需求枚举完整保留
    expect(data.rows[2].metric).toBe('Escalation 战术抽取能从恶意样本中围绕权限提升相关的代码模块，输出该战术相关的函数地址、摘要描述与对应的源码形态信息。\n……（已省略处理流程等内容，保留需求关键描述，全文详见需求规格说明）')
  })

  test('智能精简异常形态：图题句/指针句是流程起点；「流程」开头的需求段不误切；短行精简也点名', () => {
    const spec: DocSpec = {
      content: [
        { kind: 'p', para: { text: '测试项及方法', heading: 2, numId: 1, ilvl: 1 } },
        { kind: 'p', para: { text: '功能测试', heading: 4, numId: 1, ilvl: 3 } },
        { kind: 'tbl', rows: fullItemTable('项甲', 'XQ_A', '《某需求规格说明》3.1 甲',
          '问答引擎子功能负责接收用户问题并生成精准答案。该功能主要流程如下图所示：\n1.接收用户问题。\n2.生成答案。',
          '1.用例甲（XQ_A001）\n甲综述。', '1.用例甲（XQ_A001）\n1）执行操作甲；') },
        { kind: 'p', para: { text: '性能测试', heading: 4, numId: 1, ilvl: 3 } },
        { kind: 'tbl', rows: fullItemTable('项乙', 'XQ_B', '《某需求规格说明》3.2 乙',
          '支持生产任务的分配与检索。提交协同生产任务子功能的工作流程如图所示。\n首先用户提交任务，随后系统流转。',
          '1.用例乙（XQ_B001）\n乙综述。', '1.用例乙（XQ_B001）\n1）执行操作乙；') },
        { kind: 'p', para: { text: '接口测试', heading: 4, numId: 1, ilvl: 3 } },
        { kind: 'tbl', rows: fullItemTable('项丙', 'XQ_C', '《某需求规格说明》3.3 丙',
          '流程管理功能应支持配置导出与全流程追溯。系统应提供审批能力。',
          '1.用例丙（XQ_C001）\n丙综述。', '1.用例丙（XQ_C001）\n1）执行操作丙；') },
        { kind: 'p', para: { text: '边界测试', heading: 4, numId: 1, ilvl: 3 } },
        { kind: 'tbl', rows: fullItemTable('项丁', 'XQ_D', '《某需求规格说明》3.4 丁',
          '系统对文档内容进行解析与结构化整理。\n处理流程需求\n(1) 文档接入与识别。',
          '1.用例丁（XQ_D001）\n丁综述。', '1.用例丁（XQ_D001）\n1）执行操作丁；') },
        { kind: 'p', para: { text: '人机交互界面测试', heading: 4, numId: 1, ilvl: 3 } },
        { kind: 'tbl', rows: fullItemTable('项戊', 'XQ_E', '《某需求规格说明》3.5 戊',
          '用户发起请求后，系统根据请求判断是否进行记录查询操作，最终将分析结果返回给用户。该功能主要流程如下图所示：\n系统首先解析请求内容，随后执行任务。',
          '1.用例戊（XQ_E001）\n戊综述。', '1.用例戊（XQ_E001）\n1）执行操作戊；') }
      ]
    }
    const outline = extractOutline(buildDocx(spec), new IssueCollector())
    const first = extractRecordCases(buildDocx({
      content: [
        { kind: 'p', para: { text: '测试记录', heading: 1 } },
        recordTable('YL_A_001', '用例甲', 'XQ_A', ['通过'], '期望文字甲'),
        recordTable('YL_B_001', '用例乙', 'XQ_B', ['通过'], '期望文字乙'),
        recordTable('YL_C_001', '用例丙', 'XQ_C', ['通过'], '期望文字丙'),
        recordTable('YL_D_001', '用例丁', 'XQ_D', ['通过'], '期望文字丁'),
        recordTable('YL_E_001', '用例戊', 'XQ_E', ['通过'], '期望文字戊')
      ]
    }), new IssueCollector())
    const data = buildConfData(outline, first, [], PARAMS, 'smart')
    // 项甲：图题句「主要流程如下图所示：」即流程起点——表38 无图，指图句不悬空留在正文
    expect(data.rows[0].metric).toBe('问答引擎子功能负责接收用户问题并生成精准答案。\n……（已省略处理流程等内容，保留需求关键描述，全文详见需求规格说明）')
    // 项乙：句号式指针句「…工作流程如图所示。」也是流程起点
    expect(data.rows[1].metric).toBe('支持生产任务的分配与检索。\n……（已省略处理流程等内容，保留需求关键描述，全文详见需求规格说明）')
    // 项丙：以「流程」开头的需求段不是段头（PROCESS 行尾锚定），短文原样保留
    expect(data.rows[2].metric).toBe('流程管理功能应支持配置导出与全流程追溯。系统应提供审批能力。')
    // 项丁：无标点裸行段头「处理流程需求」（真实形态）也是流程起点
    expect(data.rows[3].metric).toBe('系统对文档内容进行解析与结构化整理。\n……（已省略处理流程等内容，保留需求关键描述，全文详见需求规格说明）')
    // 项戊：句级判定一句不剩时保住流程截断后的主体原文（真实形态「交互管理功能测试」），不回退整段
    expect(data.rows[4].metric).toBe('用户发起请求后，系统根据请求判断是否进行记录查询操作，最终将分析结果返回给用户。\n……（已省略处理流程等内容，保留需求关键描述，全文详见需求规格说明）')
    // 实际被精简的行逐项点名（含 <400 字的短行），未动的项丙不点名
    const dl = data.issues.find(i => i.code === 'REPORT_DESC_LONG')
    const ctx = dl?.context ?? ''
    expect(dl !== undefined && ctx.includes('项甲') && ctx.includes('项乙') && !ctx.includes('项丙')).toBe(true)
  })

  test('图片引用提示：需求描述/记录期望结果含「如图/见图」分别点名（表38 无图）', () => {
    const spec: DocSpec = {
      content: [
        { kind: 'p', para: { text: '测试项及方法', heading: 2, numId: 1, ilvl: 1 } },
        { kind: 'p', para: { text: '功能测试', heading: 4, numId: 1, ilvl: 3 } },
        { kind: 'tbl', rows: fullItemTable('项甲', 'XQ_A', '《某需求规格说明》3.1 甲', '系统界面如图3-1所示，支持甲功能。', '1.用例甲（XQ_A001）\n甲综述。', '1.用例甲（XQ_A001）\n1）执行操作甲；') }
      ]
    }
    const outline = extractOutline(buildDocx(spec), new IssueCollector())
    const first = extractRecordCases(buildDocx({
      content: [
        { kind: 'p', para: { text: '测试记录', heading: 1 } },
        recordTable('YL_A_001', '用例甲', 'XQ_A', ['通过'], '实测界面见图5-2')
      ]
    }), new IssueCollector())
    const data = buildConfData(outline, first, [], PARAMS)
    expect(data.rows[0].metric).toBe('系统界面如图3-1所示，支持甲功能。')
    // 描述格给不出子项要点时取记录期望（仍含「见图」）→ 图片引用告警只剩需求侧（FIG_RESULT 已删）
    expect(data.rows[0].result).toBe('用例甲：实测界面见图5-2\n经过测试，符合需求')
    const figreq = data.issues.find(i => i.code === 'REPORT_FIG_REQ')
    expect(figreq !== undefined && (figreq.context ?? '').includes('项甲')).toBe(true)
    expect(data.issues.some(i => i.code === 'REPORT_FIG_RESULT')).toBe(false)
  })

  test('brief 默认档：句级提取后只留 ≤120 字需求关键句，多出的句子省略标记', () => {
    const { outline, first, reg } = parseFixtures()
    const data = buildConfData(outline, first, reg, PARAMS, 'brief')
    // 项丁 600 字无句读长描述（甲乙丙各 200 字）：句级切不开 → 单句硬截 120 字兜底
    expect(data.rows[1].metric).toBe('甲'.repeat(120) + '……')
    // 短描述原样（不超 120 字无省略标记）
    expect(data.rows[0].metric).toBe('功能乙需求描述原文。')
  })

  test('列3 超长精简：按段落边界截断并标记省略；短文原样', () => {
    const { outline, first, reg } = parseFixtures()
    const data = buildConfData(outline, first, reg, PARAMS, 'clip')
    const m = data.rows[1].metric
    expect(m.includes('（内容过长，已截断')).toBe(true)
    expect(m.includes('丙')).toBe(false)
    expect(m.split('\n').length).toBeLessThanOrEqual(3)
  })
})

/** 报告模板是涉密派生件、不入库（.gitignore）：干净克隆（CI）缺文件时跳过依赖它的测试 */
const HAS_REPORT_TPL = existsSync(join(import.meta.dir, '../模板/报告模板.docx'))

describe.skipIf(!HAS_REPORT_TPL)('M10 /api/report 端到端', () => {
  const server = Bun.serve({ port: 0, fetch: handle })
  const base = server.url.toString().replace(/\/$/, '')

  test('上传大纲 + 首轮记录 + 回归记录 → 全批注产物断言', async () => {
    const fd = new FormData()
    fd.append('outlineFile', new File([new Uint8Array(buildDocxBuffer(outlineSpec()))], '合成测试大纲.docx'))
    fd.append('recordFile', new File([new Uint8Array(buildDocxBuffer(firstRecordSpec()))], '合成首轮记录.docx'))
    fd.append('regFile', new File([new Uint8Array(buildDocxBuffer(regRecordSpec()))], '合成回归记录.docx'))
    const r = await (await fetch(base + '/api/report/generate', { method: 'POST', body: fd })).json() as any
    expect(r.ok).toBe(true)
    expect(r.files[0].name).toBe('软件测评报告-生成.docx')
    expect(r.stats.failedSteps).toBe(2)

    const zip = (PizZip as any)(Buffer.from(r.files[0].doc, 'base64')) as PizZip
    const xml = zip.file('word/document.xml')!.asText() as string
    const text = xml.replace(/<[^>]+>/g, '')
    // 无未解析占位符
    expect(/\{[#/a-zA-Z]/.test(text)).toBe(false)
    // 段落统计：用例=步骤行（6，静态固定 2 步），问题=首轮不通过（2），类型清单动态两态
    expect(text).toContain('共分析6个测试项')
    expect(text).toContain('共设计用例6个')
    expect(text).toContain('共发现2个问题')
    expect(text).toContain('一般问题2个')
    expect(text).toContain('其他问题2个')
    expect(text).toContain('首轮文档审查共设计测试用例2个，执行1个，不通过0个')
    expect(text).toContain('第一轮动态测试共设计用例2个，执行1个、未执行1个')
    expect(text).toContain('测试类型包含功能测试、性能测试等2种测试类型')
    expect(text).toContain('共发现2软件问题')
    // 表26：功能测试行 + 小计 + 未执行导语
    expect(text).toContain('功能测试11001')
    expect(text).toContain('小计21101')
    expect(text).toContain('另有 1 个用例未执行')
    // 表38 列4：逐子项一行 + 经过测试，符合需求；未测试（静态类不进表）
    expect(text).toContain('用例乙：期望文字乙经过测试，符合需求')
    expect(text).toContain('未测试')
    // 换行是真回车段落（产物零软换行 br）；产物不带批注
    expect(xml.includes('<w:br/>')).toBe(false)
    expect(xml.includes('commentReference')).toBe(false)
    expect(zip.file('word/comments.xml')).toBe(null)
  })

  test('proofMode=merged：列4 不写「子项名：」前缀、逗号连成一段', async () => {
    const fd = new FormData()
    fd.append('outlineFile', new File([new Uint8Array(buildDocxBuffer(outlineSpec()))], '合成测试大纲.docx'))
    fd.append('recordFile', new File([new Uint8Array(buildDocxBuffer(firstRecordSpec()))], '合成首轮记录.docx'))
    fd.append('regFile', new File([new Uint8Array(buildDocxBuffer(regRecordSpec()))], '合成回归记录.docx'))
    fd.append('proofMode', 'merged')
    const r = await (await fetch(base + '/api/report/generate', { method: 'POST', body: fd })).json() as any
    expect(r.ok).toBe(true)
    const xml = ((PizZip as any)(Buffer.from(r.files[0].doc, 'base64')) as PizZip).file('word/document.xml')!.asText() as string
    expect(xml.replace(/<[^>]+>/g, '')).toContain('期望文字乙；经过测试，符合需求')
  })

  test('无回归记录通道：未通过项写「经过测试，符合需求」+ REG_MISSING 告警', async () => {
    const fd = new FormData()
    fd.append('outlineFile', new File([new Uint8Array(buildDocxBuffer(outlineSpec()))], '合成测试大纲.docx'))
    fd.append('recordFile', new File([new Uint8Array(buildDocxBuffer(firstRecordSpec()))], '合成首轮记录.docx'))
    const r = await (await fetch(base + '/api/report/generate', { method: 'POST', body: fd })).json() as any
    expect(r.ok).toBe(true)
    expect(r.stats.firstFail).toBe(1)
    expect(r.issues.some((i: any) => i.code === 'REPORT_REG_MISSING')).toBe(true)
    const text2 = ((PizZip as any)(Buffer.from(r.files[0].doc, 'base64')) as PizZip).file('word/document.xml')!.asText() as string
    expect(text2.replace(/<[^>]+>/g, '')).toContain('经过测试，符合需求')
    expect((text2.match(/经过测试，符合需求/g) ?? []).length).toBe(1)
  })

  test('记录项目不得在工具一按大纲打开（跨工具污染防御）', async () => {
    // 报告生成的现场上传会自动把记录建档进项目库；工具一的 open 必须拒绝它而不是裸 ENOENT
    const projects = await (await fetch(base + '/api/projects')).json() as any
    const recProj = projects.projects.find((p: any) => p.sourceType === 'record' && p.name === '合成首轮记录.docx')
    expect(recProj !== undefined).toBe(true)
    const openRes = await (await fetch(base + '/api/projects/open', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: recProj.id })
    })).json() as any
    expect(openRes.ok).toBe(false)
    expect(openRes.error).toContain('该项目不是测试大纲')
  })

  test('缺大纲 / 缺首轮记录 → 400', async () => {
    const fd = new FormData()
    fd.append('recordFile', new File([new Uint8Array(buildDocxBuffer(firstRecordSpec()))], '合成首轮记录.docx'))
    const r = await (await fetch(base + '/api/report/generate', { method: 'POST', body: fd })).json() as any
    expect(r.ok).toBe(false)
    expect(r.error).toContain('测试大纲')

    const fd2 = new FormData()
    fd2.append('outlineFile', new File([new Uint8Array(buildDocxBuffer(outlineSpec()))], '合成测试大纲.docx'))
    const r2 = await (await fetch(base + '/api/report/generate', { method: 'POST', body: fd2 })).json() as any
    expect(r2.ok).toBe(false)
    expect(r2.error).toContain('首轮测试记录')
  })
})

describe.skipIf(!HAS_REPORT_TPL)('M10 模板守门', () => {
  test('报告模板：批注铺开标签齐全、批注剥净、打包清单已登记', () => {
    const zip = (PizZip as any)(readFileSync('模板/报告模板.docx')) as PizZip
    const xml = zip.file('word/document.xml')!.asText() as string
    // 表38 行内循环
    expect(xml.includes('{#confRows}{no}')).toBe(true)
    expect(xml.includes('{result}{/}')).toBe(true)
    // 段落统计标签（v2 批注铺开）
    for (const m of ['{p173Types}', '{p174Cases}', '{p21Total}', '{p221Designed}', '{p244Cases}', '{p23bTypes}', '{p23cCases}', '{p23dProblems}', '{p26NoUnexecText}']) {
      expect(xml.includes(m)).toBe(true)
    }
    // 表26 循环 + 小计；表33/34 交叉格
    for (const m of ['{#t26Rows}', '{t26STotal}', '{q33GeneralOther}', '{q33SumLeft}', '{q34GeneralFunc}', '{q34SumZero}']) {
      expect(xml.includes(m)).toBe(true)
    }
    expect(xml.includes('commentReference')).toBe(false)
    expect(zip.file('word/comments.xml')).toBe(null)
    // 打包清单登记（exe 内嵌守门，m0 同款口径）
    const pack = readFileSync('scripts/打包.ts', 'utf8')
    expect(pack.includes("'报告模板.docx'")).toBe(true)
  })
})

describe('M10 记录标识范围写法与一位尾号（2026-12-26 内网形态）', () => {
  const outlineOf = (): ReturnType<typeof extractOutline> => extractOutline(buildDocx({
    content: [
      { kind: 'p', para: { text: '测试项及方法', heading: 2, numId: 1, ilvl: 1 } },
      { kind: 'p', para: { text: '功能测试', heading: 4, numId: 1, ilvl: 3 } },
      { kind: 'tbl', rows: fullItemTable('指令管理', 'XQ_KZ', '《某需求规格说明》3.30 指令', '指令需求描述原文。',
        '1.指令正常功能（XQ_KZ_SU01）\n指令正常综述。\n2.指令异常功能（XQ_KZ_SU02）\n指令异常综述。',
        '1.指令正常功能（XQ_KZ_SU01）\n1）执行正常操作，查看结果是否正确；\n2.指令异常功能（XQ_KZ_SU02）\n1）执行异常操作，查看结果是否正确；') }
    ]
  }), new IssueCollector())
  const firstOf = (tables: Array<{ kind: 'tbl'; rows: Cell[][] }>): RecordCase[] =>
    extractRecordCases(buildDocx({ content: [{ kind: 'p', para: { text: '测试记录', heading: 1 } }, ...tables] }), new IssueCollector())

  test('标识写范围「起 ~ 止」：取起头标识，按子项标识落到对应子项', () => {
    const data = buildConfData(outlineOf(), firstOf([
      recordTable('YL_KZ_SU01_1 ~ YL_KZ_SU01_16', '指令正常功能', 'XQ_KZ_SU01', ['通过'], '结果正确', ''),
      recordTable('YL_KZ_SU02_1～YL_KZ_SU02_6', '指令异常功能', 'XQ_KZ_SU02', ['通过'], '结果正确', '')
    ]), [], PARAMS)
    expect(data.stats.untested).toBe(0)
    expect(data.rows[0].result).toBe('指令、指令异常：结果正确\n经过测试，符合需求')
  })

  test('一位尾号（YL_KZ_SU01_1）：按子项标识硬键落位', () => {
    const data = buildConfData(outlineOf(), firstOf([
      recordTable('YL_KZ_SU01_1', '指令正常功能', 'XQ_KZ_SU01', ['通过'], '结果正确', ''),
      recordTable('YL_KZ_SU02_1', '指令异常功能', 'XQ_KZ_SU02', ['未通过'], '结果正确', '')
    ]), [], PARAMS)
    expect(data.stats.untested).toBe(0)
    expect(data.stats.firstFail).toBe(1)
  })

  test('实在匹配不上的子项：按大纲子项描述原文写出；整项无记录时末行仍写「未测试」', () => {
    const part = buildConfData(outlineOf(), firstOf([
      recordTable('YL_KZ_SU01_1', '指令正常功能', 'XQ_KZ_SU01', ['通过'], '结果正确', '')
    ]), [], PARAMS)
    expect(part.rows[0].result).toBe('指令：结果正确\n指令异常：指令异常综述\n经过测试，符合需求')
    const none = buildConfData(outlineOf(), [], [], PARAMS)
    expect(none.rows[0].result).toBe('指令：指令正常综述\n指令异常：指令异常综述\n未测试')
    expect(none.stats.untested).toBe(1)
  })

  test('子项段 + 一位尾号（YL_AC_TXXY-XN001_1，大纲标题标识不同）：剥尾号后删段，按用例名落位', () => {
    const outline = extractOutline(buildDocx({
      content: [
        { kind: 'p', para: { text: '测试项及方法', heading: 2, numId: 1, ilvl: 1 } },
        { kind: 'p', para: { text: '性能测试', heading: 4, numId: 1, ilvl: 3 } },
        { kind: 'tbl', rows: fullItemTable('RS422 通信响应时间性能测试', 'XQ_AC_TXXY', '《某需求规格说明》3.40 通信', '通信需求描述原文。',
          '1.RS422 通信响应时间性能测试（XQ_AC_TXXY_001）\n通信响应时间综述。',
          '1.RS422 通信响应时间性能测试（XQ_AC_TXXY_001）\n1）执行响应时间测试，查看结果是否正确；') }
      ]
    }), new IssueCollector())
    const first = extractRecordCases(buildDocx({
      content: [
        { kind: 'p', para: { text: '测试记录', heading: 1 } },
        recordTable('YL_AC_TXXY-XN001_1', 'RS422 通信响应时间性能测试', 'XQ_AC_TXXY-XN001', ['通过'], '结果正确', '')
      ]
    }), new IssueCollector())
    const data = buildConfData(outline, first, [], PARAMS)
    expect(data.stats.untested).toBe(0)
    expect(data.rows[0].result.endsWith('结果正确\n经过测试，符合需求')).toBe(true)
    expect(data.issues.some(i => i.code === 'REPORT_SEG_MATCH')).toBe(false)
  })

  test('诊断：记录里挂在本项下的用例（标识写法不同、对不上）要点名', () => {
    // 两个子项的测试项：追踪项标识是子项级但子项标识对不上、用例名也无关 → 不猜，仍「未测试」，诊断点名这条记录
    const outline = extractOutline(buildDocx({
      content: [
        { kind: 'p', para: { text: '测试项及方法', heading: 2, numId: 1, ilvl: 1 } },
        { kind: 'p', para: { text: '功能测试', heading: 4, numId: 1, ilvl: 3 } },
        { kind: 'tbl', rows: fullItemTable('项乙', 'XQ_B', '《某需求规格说明》3.2 功能乙', '功能乙需求描述原文。',
          '1.用例乙一（XQ_B001）\n乙一综述。\n2.用例乙二（XQ_B002）\n乙二综述。',
          '1.用例乙一（XQ_B001）\n1）执行操作一；\n2.用例乙二（XQ_B002）\n1）执行操作二；') }
      ]
    }), new IssueCollector())
    const first = extractRecordCases(buildDocx({
      content: [
        { kind: 'p', para: { text: '测试记录', heading: 1 } },
        recordTable('YL_ZZ_OTHER_1', '别的名字', 'XQ_B_SUB', ['通过'], '期望文字', '')
      ]
    }), new IssueCollector())
    const data = buildConfData(outline, first, [], PARAMS)
    expect(data.stats.untested).toBe(1)
    const d = data.untestedDiag[0]
    expect(d.name).toBe('项乙')
    expect(d.hints.some(h => h.includes('记录里挂在本项下的用例 1 个') && h.includes('YL_ZZ_OTHER_1') && h.includes('别的名字'))).toBe(true)
  })
})

describe('M10 需求符合性生成：异常处理与风格处理（2026-12-26 复查）', () => {
  const outlineOf = (typeName: string, name: string, itemId: string, reqDesc: string, desc: string, method: string) =>
    extractOutline(buildDocx({
      content: [
        { kind: 'p', para: { text: '测试项及方法', heading: 2, numId: 1, ilvl: 1 } },
        { kind: 'p', para: { text: typeName, heading: 4, numId: 1, ilvl: 3 } },
        { kind: 'tbl', rows: fullItemTable(name, itemId, '《某需求规格说明》3.1 ' + name, reqDesc, desc, method) }
      ]
    }), new IssueCollector())
  const firstOf = (tables: Array<{ kind: 'tbl'; rows: Cell[][] }>): RecordCase[] =>
    extractRecordCases(buildDocx({ content: [{ kind: 'p', para: { text: '测试记录', heading: 1 } }, ...tables] }), new IssueCollector())

  test('接口测试项一个子项都没匹配到记录：不写固定句，末行「未测试」（两种写法一致）', () => {
    const outline = outlineOf('接口测试', '与某软件接口', 'XQ_IO', '接口需求描述。', '1.接口查询（XQ_IO001）\n接口查询综述。', '1.接口查询（XQ_IO001）\n1）查询接口数据，查看返回是否正确；')
    for (const mode of ['lines', 'merged'] as const) {
      const data = buildConfData(outline, [], [], PARAMS, 'brief', mode)
      expect(data.rows[0].result).toBe('接口查询：接口查询综述\n未测试')
      expect(data.rows[0].result.includes('异常场景下也能正确丢弃或处理')).toBe(false)
    }
  })

  test('记录表没有判定：不计入通过，整项无其他记录时「未测试」并点名', () => {
    const outline = outlineOf('功能测试', '项乙', 'XQ_B', '需求描述原文。', '1.用例乙（XQ_B001）\n乙综述。', '1.用例乙（XQ_B001）\n1）执行操作乙；')
    const data = buildConfData(outline, firstOf([recordTable('YL_B_001', '用例乙', 'XQ_B', [''], '期望文字乙')]), [], PARAMS)
    expect(data.stats.untested).toBe(1)
    expect(data.rows[0].result).toBe('用例乙：乙综述\n未测试')
    expect(data.issues.some(i => i.code === 'REPORT_REC_NO_RESULT' && i.message.includes('未识别到「通过与否」判定'))).toBe(true)
    expect(data.untestedDiag[0].hints.some(h => h.includes('该记录已匹配到'))).toBe(true)
  })

  test('记录表执行状态为「未执行」：不计入通过', () => {
    const outline = outlineOf('功能测试', '项乙', 'XQ_B', '需求描述原文。', '1.用例乙（XQ_B001）\n乙综述。', '1.用例乙（XQ_B001）\n1）执行操作乙；')
    const t = recordTable('YL_B_001', '用例乙', 'XQ_B', ['通过'], '期望文字乙')
    const execRow = t.rows.find(r => typeof r[0] === 'object' && !Array.isArray(r[0]) && (r[0] as { text?: string }).text === '执行状态')!
    ;(execRow[1] as { text: string }).text = '未执行'
    const data = buildConfData(outline, firstOf([t]), [], PARAMS)
    expect(data.stats.untested).toBe(1)
    expect(data.issues.some(i => i.code === 'REPORT_REC_NO_RESULT' && i.message.includes('未执行'))).toBe(true)
  })

  test('同项另有已判定的记录：无判定表只点名，不改结论', () => {
    const outline = outlineOf('功能测试', '项乙', 'XQ_B', '需求描述原文。', '1.用例乙一（XQ_B001）\n乙一综述。\n2.用例乙二（XQ_B002）\n乙二综述。', '1.用例乙一（XQ_B001）\n1）执行操作一；\n2.用例乙二（XQ_B002）\n1）执行操作二；')
    const first = firstOf([
      recordTable('YL_B_001', '用例乙一', 'XQ_B', ['通过'], '期望文字一'),
      recordTable('YL_B_002', '用例乙二', 'XQ_B', [''], '期望文字二')
    ])
    const data = buildConfData(outline, first, [], PARAMS)
    expect(data.stats.untested).toBe(0)
    expect(data.rows[0].result).toBe('用例乙一：期望文字一\n用例乙二：乙二综述\n经过测试，符合需求')
    expect(data.issues.some(i => i.code === 'REPORT_REC_NO_RESULT')).toBe(true)
  })

  test('没匹配到记录的子项：重复行去重；没有描述的填「/」', () => {
    const outline = outlineOf('功能测试', '项乙', 'XQ_B', '需求描述原文。', '1.重复子项（XQ_B001）\n同一综述。\n2.重复子项（XQ_B002）\n同一综述。\n3.无描述子项（XQ_B003）', '1.重复子项（XQ_B001）\n1）执行操作一；\n2.重复子项（XQ_B002）\n1）执行操作二；\n3.无描述子项（XQ_B003）\n1）执行操作三；')
    const data = buildConfData(outline, [], [], PARAMS)
    expect(data.rows[0].result).toBe('重复子项：同一综述\n无描述子项：/\n未测试')
  })

  test('方法格没有用例标题行：用测试项名当子项名，不出现「：要点」', () => {
    const outline = outlineOf('功能测试', '无标题项', 'XQ_N', '需求描述原文。', '无标题项综述。', '1）执行操作，查看结果是否正确；')
    const first = firstOf([recordTable('YL_N_001', '无标题项', 'XQ_N', ['通过'], '结果正确')])
    const data = buildConfData(outline, first, [], PARAMS)
    expect(data.rows[0].result).toBe('无标题项：结果正确\n经过测试，符合需求')
  })

  test('列3 硬截不在英文/数字中间断开', () => {
    const outline = outlineOf('功能测试', '项乙', 'XQ_B', '甲'.repeat(115) + 'ABCDEFG' + '乙'.repeat(20), '1.用例乙（XQ_B001）\n乙综述。', '1.用例乙（XQ_B001）\n1）执行操作乙；')
    const data = buildConfData(outline, [], [], PARAMS, 'brief')
    expect(data.rows[0].metric).toBe('甲'.repeat(115) + '……')
  })
})

describe('M10 列3 条目编号剥离（2026-12-26 用户：同事写大纲需求喜欢用 a））', () => {
  const metricOf = (reqDesc: string, mode: 'brief' | 'smart' | 'clip' | 'full' = 'full'): string => {
    const outline = extractOutline(buildDocx({
      content: [
        { kind: 'p', para: { text: '测试项及方法', heading: 2, numId: 1, ilvl: 1 } },
        { kind: 'p', para: { text: '功能测试', heading: 4, numId: 1, ilvl: 3 } },
        { kind: 'tbl', rows: fullItemTable('项甲', 'XQ_A', '《某需求规格说明》3.1 甲', reqDesc, '1.用例甲（XQ_A001）\n甲综述。', '1.用例甲（XQ_A001）\n1）执行操作甲；') }
      ]
    }), new IssueCollector())
    return buildConfData(outline, [], [], PARAMS, mode).rows[0].metric
  }

  test('字母编号 a）b）c）剥掉', () => {
    expect(metricOf('a）界面有明显的程序名称、版本标识；b）界面布局按功能操作划分区域并有标识；c）界面以菜单或图标的方式提供用户操作。'))
      .toBe('界面有明显的程序名称、版本标识；界面布局按功能操作划分区域并有标识；界面以菜单或图标的方式提供用户操作。')
  })

  test('半角括号、点、顿号写法', () => {
    expect(metricOf('a) 甲。b. 乙。c、丙。')).toBe('甲。乙。丙。')
    expect(metricOf('（a）甲；（b）乙。')).toBe('甲；乙。')
    expect(metricOf('A）甲；B）乙。')).toBe('甲；乙。')
  })

  test('数字、圆圈、中文序号', () => {
    expect(metricOf('1）甲；2）乙。')).toBe('甲；乙。')
    expect(metricOf('（1）甲。（2）乙。')).toBe('甲。乙。')
    expect(metricOf('1、甲。2、乙。')).toBe('甲。乙。')
    expect(metricOf('①甲。②乙。')).toBe('甲。乙。')
    expect(metricOf('一、甲。二、乙。')).toBe('甲。乙。')
  })

  test('换行开头的编号', () => {
    expect(metricOf('a）甲\nb）乙')).toBe('甲\n乙')
  })

  test('不误伤：小数、句中引用', () => {
    expect(metricOf('响应时间不超过3.5秒，重量小于2.0千克，符合附录a）的要求。')).toBe('响应时间不超过3.5秒，重量小于2.0千克，符合附录a）的要求。')
  })

  test('非全文模式同样剥', () => {
    expect(metricOf('a）界面有明显的程序名称；b）界面布局合理。', 'brief')).toBe('界面有明显的程序名称；界面布局合理。')
  })
})

describe('M10 列3 条目编号剥离：不吃换行（回归）', () => {
  const metricOf = (reqDesc: string): string => {
    const outline = extractOutline(buildDocx({
      content: [
        { kind: 'p', para: { text: '测试项及方法', heading: 2, numId: 1, ilvl: 1 } },
        { kind: 'p', para: { text: '功能测试', heading: 4, numId: 1, ilvl: 3 } },
        { kind: 'tbl', rows: fullItemTable('项甲', 'XQ_A', '《某需求规格说明》3.1 甲', reqDesc, '1.用例甲（XQ_A001）\n甲综述。', '1.用例甲（XQ_A001）\n1）执行操作甲；') }
      ]
    }), new IssueCollector())
    return buildConfData(outline, [], [], PARAMS, 'full').rows[0].metric
  }

  test('冒号/分号后换行再接编号：换行保留、编号剥掉', () => {
    expect(metricOf('要求：\n1）甲\n2）乙')).toBe('要求：\n甲\n乙')
    expect(metricOf('甲；\n2）乙')).toBe('甲；\n乙')
  })

  test('编号后紧跟换行：换行保留', () => {
    expect(metricOf('1）\n甲')).toBe('\n甲')
  })
})

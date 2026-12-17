/**
 * 界面冒烟夹具：合成一份「带问题的测试记录 .docx」
 *
 * 纯代码生成（复用 tests/helpers/ooxml.ts 的 buildDocxBuffer），不碰任何真实业务文档。
 *
 * 运行：
 *   bun tests/e2e/生成测试记录夹具.ts [输出目录]
 *   不给目录时写到系统临时目录；产物绝对路径打印到 stdout（供 tests/e2e/界面冒烟.py 读取）。
 *
 * 夹具故意留了四类问题，与 src/core/tools/checkup.ts 的四类一一对应，
 * 让「记录交付体检」四项计数全部 > 0（否则筛选按钮无从验证）：
 *   exec    表一步骤 2「实测结果」为空；表二「执行状态」填的是「未执行」
 *   people  表一「监测人员」填占位符「/」；表二「测试时间」为空
 *   id      表二「标识」值为空；表二追踪关系缺「测试需求标识」
 *   problem 表一步骤 2「未通过」但「问题单标识」是「/」
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { buildDocxBuffer, type Cell } from '../helpers/ooxml.ts'

interface 步骤 {
  序号: string
  操作: string
  期望: string
  实测: string
  结果: string
}

/** 一张用例记录表（行结构同 tests/m13-checkup.test.ts 的 recRows） */
function 用例表(o: {
  名称: string
  标识: string
  追踪关系: string
  步骤: 步骤[]
  执行状态: string
  测试时间: string
  测试人员: string
  监测人员: string
  问题单标识: string
}): Cell[][] {
  return [
    [{ text: '测试用例名称' }, { text: o.名称 }, { text: '标识' }, { text: o.标识 }],
    [{ text: '追踪关系' }, { text: o.追踪关系 }],
    [{ text: '测试用例综述' }, { text: '界面冒烟合成用例，不含任何真实业务内容。' }],
    [{ text: '序号' }, { text: '输入及操作' }, { text: '期望结果与评估标准' }, { text: '实测结果' }, { text: '通过与否' }],
    ...o.步骤.map((s): Cell[] => [
      { text: s.序号 },
      { text: s.操作 },
      { text: s.期望 },
      { text: s.实测 },
      { text: s.结果 }
    ]),
    [
      { text: '执行状态' }, { text: o.执行状态 },
      { text: '测试时间' }, { text: o.测试时间 },
      { text: '测试人员' }, { text: o.测试人员 },
      { text: '监测人员' }, { text: o.监测人员 },
      { text: '问题单标识' }, { text: o.问题单标识 }
    ]
  ]
}

const 表甲 = 用例表({
  名称: '冒烟用例甲',
  标识: 'YL_A_001',
  追踪关系: '软件测试依据：软件测评大纲\n测试需求分析：6.2.1.1 项甲\n测试需求标识：XQ_A_001',
  步骤: [
    { 序号: '1', 操作: '执行操作一', 期望: '结果正确', 实测: '实测正常', 结果: '通过' },
    // 实测结果留空 → exec；未通过且无问题单 → problem
    { 序号: '2', 操作: '执行操作二', 期望: '结果正确', 实测: '', 结果: '未通过' }
  ],
  执行状态: '已执行',
  测试时间: '2026-01-01',
  测试人员: '张三',
  监测人员: '/',
  问题单标识: '/'
})

const 表乙 = 用例表({
  名称: '冒烟用例乙',
  标识: '',
  // 缺「测试需求标识」→ id
  追踪关系: '软件测试依据：软件测评大纲\n测试需求分析：6.2.1.1 项甲',
  步骤: [
    { 序号: '1', 操作: '执行操作一', 期望: '结果正确', 实测: '实测正常', 结果: '通过' }
  ],
  执行状态: '未执行',
  测试时间: '',
  测试人员: '李四',
  监测人员: '王五',
  问题单标识: '无'
})

const buf = buildDocxBuffer({
  content: [
    { kind: 'p', para: { text: '冒烟合成测试记录', heading: 1 } },
    { kind: 'tbl', rows: 表甲 },
    { kind: 'tbl', rows: 表乙 }
  ]
})

const 目录 = process.argv[2] !== undefined ? resolve(process.argv[2]) : join(tmpdir(), 'ccnewtools-e2e')
mkdirSync(目录, { recursive: true })
const 路径 = join(目录, '合成测试记录.docx')
writeFileSync(路径, buf)
console.log(路径)

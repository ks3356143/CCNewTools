import { describe, test, expect } from 'bun:test'
import { proofText, stripClaimMarks } from '../src/core/report/proof.ts'
import type { TestItem } from '../src/core/domain.ts'
import type { CaseRow } from '../src/core/convert/rows.ts'

/** M34 表38 列4 整表测试（2026-12-29）发现的缺陷回归：编号剥离、清洗、补充要点、合并成段 */

const SEP = String.fromCharCode(1)

interface Sub {
  name: string
  /** 大纲「测试项描述」格里该子项的描述 */
  desc?: string
  /** 大纲步骤期望 */
  steps?: string[]
  /** 记录「期望结果与评估标准」列 */
  expects?: string[]
  /** 记录「实测结果」列 */
  actuals?: string[]
  /** 该子项没有匹配到记录 */
  noRecord?: boolean
  /** 首轮有不通过步骤 */
  failed?: boolean
}

/** 直接调 proofText：一条测试项下若干子项，返回 { lines, merged }（不含末行结论） */
function proofOf(typeName: string, subs: Sub[], shared?: string): { lines: string; merged: string } {
  const it = {
    name: '某测试项', itemId: 'XQ_T', chapter: '6.1', typeName,
    description: { shared: shared ?? null, entries: subs.map((s, i) => ({ itemId: 'XQ_T' + (i + 1), summary: s.desc ?? '' })) }
  } as unknown as TestItem
  const rows = subs.map((s, i) => ({
    caseId: 'YL_T_' + (i + 1), itemId: 'XQ_T' + (i + 1), mingcheng: s.name, summary: '',
    steps: (s.steps ?? []).map((e, k) => ({ no: k + 1, action: '', expect: e, actual: '', result: '通过' }))
  })) as unknown as CaseRow[]
  const ids = subs.map((_, i) => 'YL_T_' + (i + 1))
  const passed = new Set(subs.map((s, i) => s.noRecord || s.failed ? null : ids[i]).filter((x): x is string => x !== null))
  const failed = new Set(subs.map((s, i) => s.failed ? ids[i] : null).filter((x): x is string => x !== null))
  const caseRecs = new Map(subs.map((s, i) => [s, i] as const).filter(([s]) => !s.noRecord)
    .map(([s, i]) => ['k' + SEP + ids[i], { exec: 1, fail: s.failed ? 1 : 0, expects: s.expects ?? [], actuals: s.actuals ?? [] }] as const))
  const f = { passedCases: new Map([['k', passed]]), failedCases: new Map([['k', failed]]), caseRecs }
  return { lines: proofText(it, rows, 'k', f, 'lines'), merged: proofText(it, rows, 'k', f, 'merged') }
}

describe('M34 列4 整表测试回归', () => {
  test('步骤编号：第N步 / 第N步骤 / 步骤（N）/（步骤N）都剥掉；正常词不碰', () => {
    expect(stripClaimMarks('第三步：点击删除，提示成功')).toBe('点击删除，提示成功')
    expect(stripClaimMarks('第 3 步，点击新增')).toBe('点击新增')
    expect(stripClaimMarks('第二步骤：点击新增，提示成功')).toBe('点击新增，提示成功')
    expect(stripClaimMarks('步骤（三）软件正确显示')).toBe('软件正确显示')
    expect(stripClaimMarks('软件正确显示（步骤1）')).toBe('软件正确显示')
    expect(stripClaimMarks('步骤一般流程正确')).toBe('步骤一般流程正确')
    expect(stripClaimMarks('第一步骤完成后软件正确显示')).toBe('第一步骤完成后软件正确显示')
    expect(stripClaimMarks('步骤一完成后软件正确显示')).toBe('步骤一完成后软件正确显示')
  })

  test('数字步骤编号后直接跟文字也剥（分句开头 / 动词后）；夹在句中、步进电机、中文数字正常词不碰（2026-12-30）', () => {
    expect(stripClaimMarks('第1步软件正确显示')).toBe('软件正确显示')
    expect(stripClaimMarks('步骤1点击新增，提示成功')).toBe('点击新增，提示成功')
    expect(stripClaimMarks('步骤 1 点击新增')).toBe('点击新增')
    expect(stripClaimMarks('步骤1和步骤2均正确显示')).toBe('均正确显示')
    expect(stripClaimMarks('步骤1、步骤2均正确显示')).toBe('均正确显示')
    expect(stripClaimMarks('软件在步骤1点击新增后提示成功')).toBe('软件在步骤1点击新增后提示成功')
    expect(stripClaimMarks('第3步进电机正常运转')).toBe('第3步进电机正常运转')
    expect(stripClaimMarks('步骤一完成后软件正确显示')).toBe('步骤一完成后软件正确显示')
    expect(stripClaimMarks('步骤一般流程正确')).toBe('步骤一般流程正确')
    expect(stripClaimMarks('第一步骤完成后软件正确显示')).toBe('第一步骤完成后软件正确显示')
  })

  test('步骤位置短语剥掉：在第1步中 / 第3步中 / 在步骤2中 / 在第1步；句中夹着的「软件在步骤1点击…」与正常表述不碰（2026-12-31 用户）', () => {
    expect(stripClaimMarks('软件正确显示，在第1步中，软件提示异常信息')).toBe('软件正确显示，软件提示异常信息')
    expect(stripClaimMarks('在第1步中，在第3步中，软件正确调用发布函数')).toBe('软件正确调用发布函数')
    expect(stripClaimMarks('在步骤2中，软件正确显示')).toBe('软件正确显示')
    expect(stripClaimMarks('软件在步骤1点击新增后提示成功')).toBe('软件在步骤1点击新增后提示成功')
    expect(stripClaimMarks('在第1步，软件正确显示')).toBe('软件正确显示')
    expect(stripClaimMarks('第一步骤完成后软件正确显示')).toBe('第一步骤完成后软件正确显示')
  })

  test('性能类措辞：可以查看到 → 可查看；告警 / 报警不并成「告、报警信息」（2026-12-30）', () => {
    expect(proofOf('性能测试', [{ name: '用例甲', expects: ['软件可以查看到 CPU 使用率'] }]).lines).toBe('用例甲：软件可查看CPU使用率')
    const r = proofOf('功能测试', [
      { name: '用例甲', expects: ['软件正确显示告警信息'] },
      { name: '用例乙', expects: ['软件正确显示报警信息'] }
    ])
    expect(r.merged).not.toContain('告、报')
    expect(r.merged).toContain('软件正确显示告警信息')
    expect(r.merged).toContain('软件正确显示报警信息')
  })

  test('条目编号夹在文字中间也剥；缩写、数值、引用、版本号不碰', () => {
    expect(stripClaimMarks('（1）新增成功（2）修改成功')).toBe('新增成功，修改成功')
    expect(stripClaimMarks('a）新增成功b）修改成功')).toBe('新增成功，修改成功')
    expect(stripClaimMarks('①新增成功②修改成功')).toBe('新增成功，修改成功')
    expect(stripClaimMarks('a）新增 b）修改 均成功')).toBe('新增、修改均成功')
    expect(stripClaimMarks('软件界面 (GUI) 正确显示')).toBe('软件界面 (GUI) 正确显示')
    expect(stripClaimMarks('软件响应时间 (50) 秒')).toBe('软件响应时间 (50) 秒')
    expect(stripClaimMarks('（附录A）软件正确显示')).toBe('（附录A）软件正确显示')
    expect(stripClaimMarks('见（1）所示的软件正确显示')).toBe('见（1）所示的软件正确显示')
    expect(stripClaimMarks('系统应支持 1、2、3 号命令')).toBe('系统应支持1、2、3号命令')
    expect(stripClaimMarks('软件支持 A.1 格式，3.5 秒内响应')).toBe('软件支持A.1格式，3.5秒内响应')
  })

  test('清洗：否定词不补「具备」；查看是宾语时不删；验证…正确性改成断言；问号去掉', () => {
    expect(proofOf('功能测试', [{ name: '用例甲', expects: ['软件运行无异常情况'] }]).lines).toBe('用例甲：软件运行无异常')
    expect(proofOf('功能测试', [{ name: '用例甲', expects: ['软件支持查看失败原因'] }]).lines).toBe('用例甲：软件支持查看失败原因')
    expect(proofOf('功能测试', [{ name: '用例甲', expects: ['验证登录功能的正确性'] }]).lines).toBe('用例甲：登录功能正确')
    expect(proofOf('功能测试', [{ name: '用例甲', expects: ['验证身份后正常进入主界面'] }]).lines).toBe('用例甲：验证身份后正常进入主界面')
    expect(proofOf('功能测试', [{ name: '用例甲', expects: ['软件是否正确显示流水信息？'] }]).lines).toBe('用例甲：软件正确显示流水信息')
    expect(proofOf('功能测试', [{ name: '用例甲', expects: ['软件支持身份验证'] }]).lines).toBe('用例甲：软件支持身份验证')
  })

  test('描述格只是名词或纯操作时不取，退到记录期望/「测试已执行」', () => {
    expect(proofOf('功能测试', [{ name: '用例甲', desc: '查看流水信息' }]).lines).toBe('用例甲测试已执行')
    expect(proofOf('功能测试', [{ name: '用例甲', desc: '查看错误提示', expects: ['软件给出错误提示'] }]).lines).toBe('用例甲：软件给出错误提示')
    expect(proofOf('功能测试', [{ name: '用例甲', desc: '软件应支持新增，查看，修改，删除功能', expects: ['新增、修改、删除均成功'] }]).lines).toBe('用例甲：新增、修改、删除均成功')
    expect(proofOf('功能测试', [{ name: '用例甲', desc: '查看配置配置，查看配置是否正确新增并记录流水' }]).lines).toBe('用例甲：配置正确新增并记录流水')
  })

  test('正反两条期望都保留；同子项内重复的结果分句不去掉', () => {
    expect(proofOf('功能测试', [{ name: '用例甲', desc: '查看软件是否正确显示流水', expects: ['软件通过测试', '软件未通过测试'] }]).lines)
      .toBe('用例甲：软件正确显示流水，软件通过测试，软件未通过测试')
    const s = proofOf('功能测试', [{ name: '配置新增', expects: ['步骤一：点击新增，提示成功步骤二：点击修改，提示成功步骤三：点击删除，提示成功'] }])
    expect(s.lines).toBe('配置新增：点击新增，提示成功，点击修改，提示成功，点击删除，提示成功')
    expect(s.merged).toBe('点击新增，提示成功，点击修改，提示成功，点击删除，提示成功')
  })

  test('补充要点：实测复述不重复、套话不进、上下行实测都补、扩写只留尾巴、纯操作不补', () => {
    expect(proofOf('功能测试', [{ name: '配置新增-异常', expects: ['软件给出错误提示并拒绝保存'], actuals: ['软件给出错误提示并拒绝保存，响应时间0.5s'] }]).lines)
      .toBe('配置新增-异常：软件给出错误提示并拒绝保存，响应时间0.5s')
    expect(proofOf('功能测试', [{ name: '配置新增', expects: ['查询结果正确'], actuals: ['与期望结果一致，响应时间0.8s'] }]).lines)
      .toBe('配置新增：查询结果正确，响应时间0.8s')
    expect(proofOf('功能测试', [{ name: '传输速率', expects: ['查询结果正确'], actuals: ['上行速率最小值为142Mbps', '下行速率最小值为149Mbps'] }]).lines)
      .toBe('传输速率：查询结果正确，上行速率最小值为142Mbps，下行速率最小值为149Mbps')
    expect(proofOf('功能测试', [{ name: '数据接收', desc: '查看软件是否正确接收到数据。', expects: ['软件正确接收到数据并记录流水'] }]).lines)
      .toBe('数据接收：软件正确接收到数据，记录流水')
    // 记录里的纯操作（「进入…界面，点击新增」）和只有结论词的套话（「配置新增成功」）都不补
    expect(proofOf('功能测试', [{ name: '配置新增', desc: '通过人工在配置管理界面新增配置，查看配置是否正确新增并记录流水。', expects: ['进入命令配置管理界面，点击新增', '配置新增成功'] }]).lines)
      .toBe('配置新增：配置正确新增并记录流水')
  })

  test('实测数据不同的子项不并成一行；取不到要点写「测试已执行」；无记录子项按大纲顺序', () => {
    expect(proofOf('功能测试', [
      { name: '上行传输正常功能', expects: ['软件正确接收到数据'], actuals: ['响应时间0.8s'] },
      { name: '下行传输正常功能', expects: ['软件正确接收到数据'], actuals: ['响应时间1.2s'] }
    ]).lines).toBe('上行传输：软件正确接收到数据，响应时间0.8s\n下行传输：软件正确接收到数据，响应时间1.2s')
    expect(proofOf('功能测试', [{ name: '配置新增正常功能', expects: ['查看配置'] }]).lines).toBe('配置新增测试已执行')
    const o = proofOf('功能测试', [
      { name: '配置新增正常功能', desc: '通过人工新增配置，查看配置是否正确新增。' },
      { name: '配置修改正常功能', desc: '通过人工修改配置，查看配置是否正确修改。', noRecord: true },
      { name: '配置删除正常功能', desc: '通过人工删除配置，查看配置是否正确删除。' }
    ])
    expect(o.lines.split('\n').map(x => x.split('：')[0])).toEqual(['配置新增', '配置修改', '配置删除'])
  })

  test('首轮不通过的子项不补失败那一轮的实测结果', () => {
    expect(proofOf('功能测试', [{ name: '配置新增正常功能', expects: ['配置新增成功并记录流水'], actuals: ['3条新增失败，成功率60%'], failed: true }]).lines)
      .toBe('配置新增：配置新增成功并记录流水')
  })

  test('接口测试：异常子项没匹配到记录时也不补固定句', () => {
    const r = proofOf('接口测试', [
      { name: '数据接收正常功能', expects: ['软件正确接收到数据'] },
      { name: '数据接收-异常', desc: '新增非法配置，查看软件是否给出错误提示并拒绝保存。', noRecord: true }
    ])
    expect(r.lines).not.toContain('异常场景下也能正确丢弃或处理')
  })

  test('合并成段：否定/拦截不当成通用结论；同骨架不丢字；相反尾巴与不同数值不并', () => {
    expect(proofOf('功能测试', [{ name: '非法配置输入', expects: ['软件拒绝保存'] }, { name: '超长配置输入', expects: ['软件拒绝保存'] }]).merged).toBe('软件拒绝保存')
    expect(proofOf('功能测试', [{ name: '上行命令', expects: ['软件正确接收到上行命令'] }, { name: '下行命令', expects: ['软件正确接收到下行命令'] }]).merged).toBe('软件正确接收到上、下行命令')
    expect(proofOf('功能测试', [{ name: '命令发送', expects: ['软件正确显示上行命令状态为已调度'] }, { name: '命令撤销', expects: ['软件正确显示下行命令状态为未调度'] }]).merged)
      .toBe('软件正确显示上行命令状态为已调度，软件正确显示下行命令状态为未调度')
    expect(proofOf('功能测试', [{ name: '上行速率', expects: ['软件正确显示速率最小值为142'] }, { name: '下行速率', expects: ['软件正确显示速率最小值为149'] }]).merged)
      .toBe('软件正确显示速率最小值为142，软件正确显示速率最小值为149')
  })

  test('合并成段：数字不拼坏；异常带逗号也归并；恢复行为不写成拦截；枚举名不截半个词；尾巴不丢', () => {
    expect(proofOf('功能测试', [{ name: '速率测试', expects: ['软件正确接收到数据'], actuals: ['软件正确显示142Mbps', '软件正确显示149Mbps'] }]).merged)
      .toBe('软件正确接收到数据，软件正确显示142Mbps、149Mbps')
    expect(proofOf('功能测试', [{ name: '配置新增-异常', expects: ['新增失败，弹出错误提示'] }, { name: '配置修改-异常', expects: ['修改失败，弹出错误提示'] }]).merged)
      .toBe('异常操作均被正确拦截并给出错误提示')
    expect(proofOf('功能测试', [{ name: '异常恢复', expects: ['软件停止发送数据并恢复正常'] }, { name: '配置新增-异常', expects: ['软件提示输入非法并拒绝保存'] }]).merged)
      .toBe('异常场景下，软件停止发送数据并恢复正常；异常场景下，软件提示输入非法并拒绝保存')
    expect(proofOf('功能测试', [{ name: '流水查询', expects: ['查询结果正确'] }, { name: '流水查询导出', expects: ['查询结果正确'] }]).merged).toBe('流水查询、导出均正确')
    expect(proofOf('功能测试', [{ name: '流水查询', expects: ['查询结果正确'] }, { name: '配置修改', expects: ['修改成功并记录流水'] }]).merged).toBe('流水查询、配置修改均正确，其中配置修改并记录流水')
  })

  test('括号里的图片/备注/附件引用整段剥掉；带内容的括号保留（2026-12-29 用户反馈）', () => {
    expect(stripClaimMarks('软件正确显示新增结果（图片见备注1）、（图片见备注2）')).toBe('软件正确显示新增结果')
    expect(stripClaimMarks('软件正确显示（图片见备注1）、（图片见备注2），提示成功')).toBe('软件正确显示，提示成功')
    expect(stripClaimMarks('软件正确显示（图片见备注1）、（图片见备注2）并提示成功')).toBe('软件正确显示并提示成功')
    expect(stripClaimMarks('软件正确显示（见备注1）')).toBe('软件正确显示')
    expect(stripClaimMarks('软件正确显示（详见附件2）')).toBe('软件正确显示')
    expect(stripClaimMarks('软件正确显示（备注1）')).toBe('软件正确显示')
    expect(stripClaimMarks('软件正确显示（如图3-1）')).toBe('软件正确显示')
    expect(stripClaimMarks('传输速率（明文）不小于50Mbps')).toBe('传输速率（明文）不小于50Mbps')
    expect(stripClaimMarks('软件正确显示（与图3一致）')).toBe('软件正确显示（与图3一致）')
    expect(stripClaimMarks('软件正确显示（图片显示正常）')).toBe('软件正确显示（图片显示正常）')
    expect(proofOf('功能测试', [{ name: '配置新增', expects: ['软件正确显示新增结果（图片见备注1）、（图片见备注2）'] }]).lines).toBe('配置新增：软件正确显示新增结果')
  })

  test('数字、字母旁边的空格去掉；~ 号前后不留空格；英文词之间的空格保留（2026-12-29 用户反馈）', () => {
    expect(stripClaimMarks('上行速率最大值为 610 Mbps')).toBe('上行速率最大值为610Mbps')
    expect(stripClaimMarks('CPU 占用率 35%，测试 66 s')).toBe('CPU占用率35%，测试66s')
    expect(stripClaimMarks('系统应在 3.5 秒内响应')).toBe('系统应在3.5秒内响应')
    expect(stripClaimMarks('标识 YL_A_001 ~ YL_A_005')).toBe('标识YL_A_001~YL_A_005')
    expect(stripClaimMarks('软件支持 Windows Server 2019')).toBe('软件支持Windows Server2019')
    expect(proofOf('功能测试', [{ name: '传输速率', expects: ['传输速率不小于50Mbps'], actuals: ['上行速率最大值为 610 Mbps，下行速率最大值为 149 Mbps'] }]).lines)
      .toBe('传输速率：传输速率不小于50Mbps，上行速率最大值为610Mbps，下行速率最大值为149Mbps')
  })
})

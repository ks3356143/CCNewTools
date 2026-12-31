/**
 * 表38 列4「测评结果」证明文字：子项描述 / 记录期望 / 大纲步骤 → 肯定化要点 → 逐子项分行（lines）或合并成段（merged）。
 * 纯文本处理：输入是测试项、子项行与记录证据，不碰统计与落盘。
 */
import type { TestItem } from '../domain.ts'
import type { CaseRow } from '../convert/rows.ts'

/** proofText 需要的聚合结果（build.ts 的 RoundAgg 满足） */
export interface ProofEvidence {
  passedCases: Map<string, Set<string>>
  failedCases: Map<string, Set<string>>
  caseRecs: Map<string, { exec: number; fail: number; expects: string[]; actuals: string[] }>
}

/** 证明文字（列4 测评证明）定稿：句级累计 ≤120 字（金标准体量 30~90），超限截断并附出处标记；
 *  行内无句读的步骤期望补「；」分隔（金标准分号枚举句式），句读结尾的原样 */
const CLAIM_LEAD_RE = /^(?:查看|检查|确认|观察)/

/** 结论里不留条目/步骤编号（2026-12-28 用户口径：列4 是结论，不该出现「a）」「步骤一：」这类字眼）。
 *  2026-12-29 整表测试后改成「出现即剥」：同一格里连写「a）…b）…」「步骤一：…步骤二：…」时旧规则只剥句首那个。
 *  句首、标点、空白之后或前面是「支持/包括…」这类动词的编号直接删；夹在文字中间的换成逗号把前后断开。 */
const STEP_NO = '(?:[0-9０-９]{1,3}|[一二三四五六七八九十]{1,3})'
const SP = '[ \t　]*'
const AFTER = '[，,。；;！!？?\n \t　]'
/** 步骤编号（步骤一 / 步骤2 / 第三步 / 第 3 步 / 第二步骤 / 步骤（三） / 步骤1、2 / （步骤1））：出现即剥。
 *  非括号形式后面要跟分隔符或标点/空白/句末——「步骤一般」「第一步骤完成后」这类正常词不碰；括号形式后面跟什么都剥 */
/** 数字步骤编号后直接跟文字（2026-12-30）：只在分句开头或「支持/包括…」这类动词后剥；夹在句中的不碰
 *  （剥了会读成「软件在，点击新增后…」）；中文数字不剥（「步骤一完成」「步骤一般」分不出来）；步进电机 / 步长这类词不碰 */
const STEP_DIGIT = '[0-9０-９]{1,3}'
const AT_CLAUSE = '(?<=^|[，,。；;！？!?：:、（）()【】“”"\'…—\\-\\n \\t　]|(?:支持|包括|包含|具有|具备|提供|含|为|是|有|按|对|及|和|与|或|等|共))'
const STEP_MARK_RE = new RegExp(
  '(?:' +
    '[（(]' + SP + '(?:步骤|第' + SP + STEP_NO + SP + '步)' + SP + '(?:[（(]' + SP + STEP_NO + SP + '[）)]|' + STEP_NO + ')' + SP + '(?:[、,，]' + SP + STEP_NO + SP + ')*[）)]' +
    '|(?:第' + SP + STEP_NO + SP + '步骤|步骤)' + SP + '[（(]' + SP + STEP_NO + SP + '[）)]' + SP + '[：:]?' +
    '|(?:第' + SP + STEP_NO + SP + '步骤|步骤)' + SP + STEP_NO + SP + '(?:[、,，]' + SP + STEP_NO + SP + ')*(?:[：:、.．)）]|(?=' + AFTER + '|$))' +
    '|第' + SP + STEP_NO + SP + '步(?!骤)' + SP + '(?:[：:、.．)）]|(?=' + AFTER + '|$))' +
    '|步骤' + SP + '[：:]' +
    '|第' + SP + STEP_NO + SP + '步骤' + SP + '(?:[：:、.．)）]|(?=[，,。；;！!？?]|$))' +
    '|' + AT_CLAUSE + '(?:第' + SP + STEP_DIGIT + SP + '步(?![骤进伐枪兵行长])|步骤' + SP + STEP_DIGIT + ')' + SP + '[和与及或]?(?=[一-龥])' +
  ')', 'g')
/** 条目编号：a） b） 1） （1） （a） （一） ① ⑴ a. 1. a、 1、 一、…——出现即剥。
 *  保护：括号里是缩写或数值（(GUI)、(50)）不剥；编号后不是汉字不剥；前面有没闭合的左括号不剥（「（附录A）」）；
 *  「见（1）」这类引用不剥；数字编号后面跟数字或量词（「1、2、3 号」「(50) 秒」）是数值枚举不剥。 */
const NO_OPEN_PAREN = '(?<![（(][^（）()\n，,。；;：:]{0,20})'
const NO_REF = '(?<![见如按式图表款条注附])'
const NEXT_CJK = SP + '(?=[一-龥])'
const UNIT = '(?:[0-9０-９一二三四五六七八九十两]|[秒钟天个条次倍度米帧人台路页行列项类种级档段批组套张份块元万亿号步层版]|[mMkKgGtT]?[sSbB]|Hz|[%％])'
const NOT_NUM = '(?![ \t　]*' + UNIT + ')'
const CLAIM_MARK_RE = new RegExp(
  '(?:' + NO_OPEN_PAREN + NO_REF +
    '(?:' +
      '[a-zA-Z]' + SP + '[）)]' + NEXT_CJK +
      '|[0-9０-９]{1,2}' + SP + '[）)]' + NOT_NUM + NEXT_CJK +
      '|[（(]' + SP + '[a-zA-Z]' + SP + '[）)](?!、)' + NEXT_CJK +
      '|[（(]' + SP + '[0-9０-９]{1,2}' + SP + '[）)]' + NOT_NUM + NEXT_CJK +
      '|[（(]' + SP + '[一二三四五六七八九十]{1,3}' + SP + '[）)]' + NEXT_CJK +
      '|[a-z]' + SP + '[.．](?![0-9])' + NEXT_CJK +
      '|[0-9]{1,2}' + SP + '[.．](?![0-9])' + NOT_NUM + NEXT_CJK +
      '|[a-zA-Z]' + SP + '、(?=[一-龥])' +
      '|[0-9０-９]{1,2}' + SP + '、' + NOT_NUM + '(?=[一-龥])' +
      '|[一二三四五六七八九十]{1,3}' + SP + '、' + NOT_NUM + '(?=[一-龥])' +
      '|[①-⑫⑴-⒇]' +
    ')' +
  ')', 'g')
/** 步骤位置短语（「在第1步中，」「第3步时，」「在步骤2中，」「在第1步，」）：列4 写符合情况，不写流水（2026-12-31 用户）。
 *  必须带「中 / 时 / 里 / 内」或「在 / 于」开头，「第1步完成后」这类正常表述不碰 */
const STEP_PLACE_RE = new RegExp(
  '(?:(?:在|于)\\s*)?第\\s*' + STEP_NO + '\\s*步(?:骤)?\\s*[中时里内]\\s*[，,、：:；;]?\\s*' +
  '|(?:在|于)\\s*第\\s*' + STEP_NO + '\\s*步(?:骤)?\\s*[，,、：:；;]\\s*' +
  '|(?:在|于)\\s*步骤\\s*' + STEP_NO + '\\s*(?:[中时里内]\\s*[，,、：:；;]?|[，,、：:；;])\\s*', 'g')

/** 括号编号连排（（1）、（2）/（a）（b））：数字编号整段删掉；字母编号只去括号、编号作并列项保留（（A）、（B）两种模式） */
const PAREN_ONE_RE = /[（(][ \t]*([a-zA-Z]|[0-9０-９]{1,2})[ \t]*[）)]/g
const PAREN_RUN_RE = /(?:[（(][ \t]*(?:[a-zA-Z]|[0-9０-９]{1,2})[ \t]*[）)][ \t]*[、,，]?[ \t]*){2,}/g

/** 括号里是图片/备注/附件引用：见/如/详见/附 + 图/截图/照片/备注/附件/附图/附表；或只有「备注1」「图3」这样的标签 */
const REF_IN_RE = /(?:如|见|详见|参见|另见|参照|附).{0,6}?(?:图|截图|照片|影像|备注|附件|附图|附表)/
const REF_TAG_RE = /^(?:图片|图|截图|照片|影像|备注|附件|附图|附表)\s*[0-9０-９一二三四五六七八九十\-—~～.．]*$/

/** 「槽 2、槽 4、槽 5、槽 6」这种「名词 + 编号」的并列：编号是名字的一部分，不是条目编号
 *  （2026-12-31 用户：被剥成「槽，槽，槽，槽6」）——编号前后是同一个名词就原样保留 */
function isNameNumber(str: string, off: number, len: number): boolean {
  const run = /^[一-龥]+/.exec(str.slice(off + len))?.[0] ?? ''
  const before = str.slice(0, off).replace(/[ \t　]+$/, '')
  for (let n = 1; n <= Math.min(6, run.length); n++) if (before.endsWith(run.slice(0, n))) return true
  return false
}

/** 编号夹在文字中间时：前面是「支持/包括…」这类动词就当没编号（直接删），否则换成逗号把前后断开 */
const AFTER_VERB_RE = /(?:支持|包括|包含|具有|具备|提供|含|为|是|有|按|对|及|和|与|或|等|共)$/
function markOut(off: number, str: string): string {
  let i = off - 1
  const spaced = i >= 0 && /[ \t　]/.test(str[i])
  while (i >= 0 && /[ \t　]/.test(str[i])) i--
  if (i < 0 || /[，,。；;！？!?：:、（）()【】“”"'…—\-]/.test(str[i])) return ''
  if (AFTER_VERB_RE.test(str.slice(Math.max(0, i - 2), i + 1))) return ''
  return spaced ? '、' : '，'   // 编号前有空格 = 并列列举（新增、修改均成功）；紧贴文字 = 前后两句（新增成功，修改成功）
}

export function stripClaimMarks(t: string): string {
  return t.replace(PAREN_RUN_RE, m => {
      const items = [...m.matchAll(PAREN_ONE_RE)].map(x => x[1])
      return /[0-9０-９]/.test(items[0]) ? '' : items.join('、')
    })
    .replace(STEP_PLACE_RE, '')
    .replace(STEP_MARK_RE, (_m: string, off: number, str: string) => markOut(off, str))
    .replace(CLAIM_MARK_RE, (_m: string, off: number, str: string) => isNameNumber(str, off, _m.length) ? _m : markOut(off, str))
    // 括号里的图片/备注/附件引用（（见图3）、（如图 2 所示）、（图片见备注1）、（见备注2）、（详见附件1））：表38 不含图也不含备注，留在结论里读不通
    .replace(/[（(][^（）()]{0,30}[）)]/g, m => REF_IN_RE.test(m.slice(1, -1)) || REF_TAG_RE.test(m.slice(1, -1)) ? '' : m)
    // 数字、字母旁边的空格去掉（610 Mbps → 610Mbps，CPU 占用率 35% → CPU占用率35%，3.5 秒 → 3.5秒）；~ 号前后不留空格（001 ~ 005 → 001~005）；
    // 英文词之间的空格保留（Windows Server）。放在剥编号之后：编号前有空格是「并列列举」的信号
    .replace(/(?<=[0-9０-９])[ \t　]+(?=[A-Za-zμµΩ%％°℃‰])/g, '')
    .replace(/(?<=[A-Za-zμµΩ%％°℃‰])[ \t　]+(?=[0-9０-９])/g, '')
    .replace(/(?<=[一-龥])[ \t　]+(?=[0-9０-９A-Za-zμµΩ%％°℃‰])/g, '')
    .replace(/(?<=[0-9０-９A-Za-zμµΩ%％°℃‰])[ \t　]+(?=[一-龥])/g, '')
    .replace(/[ \t　]*([~～〜])[ \t　]*/g, '$1')
    .replace(/、(?=[并且也还])/g, '')
    .replace(/、{2,}/g, '、')
    .replace(/、(?=[，,。；;：:！？!?])/g, '')
    .replace(/[ \t　]*([，、])[ \t　]*/g, '$1')
    .replace(/([一-龥])[ \t　]+(?=[一-龥])/g, '$1')
    .replace(/^[、，,：:；;\s]+/, '')
    .replace(/[、，,：:；;]+$/, '')
    .replace(/[ \t　]+$/, '')
}

/** 子项名精简：剥掉「正常功能/功能测试/测试/功能」后缀（「异常功能」保留「异常」；剥完只剩「正常/异常」或空则保留原名） */
export function shortSubName(name: string): string {
  const t = name.replace(/\s+/g, '')
  const s = t.replace(/(异常)功能测试$/, '$1').replace(/正常功能测试$/, '').replace(/(异常)功能$/, '$1').replace(/正常功能$/, '').replace(/功能测试$/, '').replace(/测试$/, '').replace(/功能$/, '').replace(/[-—－]+$/, '')
  return s === '' ? t : s
}

/** 分句里有没有结果：结果谓词，或以动词/情态词收尾（没有谓语的名词残句不是结果） */
const VERB_END_RE = /(?:支持|具备|具有|包含|包括|提供|允许|可|可以|能够|(?<!功)能|会|有|无|未|不|存在|出现|生成|导出|导入|新增|添加|修改|删除|更新|返回|输出|响应|进入|打开|关闭|启动|停止|保持|释放|分配|跳转|切换|同步|接收|发送|记录|保存|加载|清空|恢复|生效|可用|有效|一致|相符|符合|满足|达到|完成|成功|正确|正常|失败|通过|显示|提示|给出|入库|置为|建立|弹出|拒绝|阻止|拦截|终止)$/
const hasResult = (c: string): boolean => RESULT_RE.test(c) || VERB_END_RE.test(c) || /未查询到|查询不到|无查询结果/.test(c)
/** 描述格剥掉引导动词后剩下的「X的Y状态」这类名词短语不是结果（「查看 SU01 指令的发送状态」「查看已发送的指令」）；
 *  只认句尾「的 + 最多 3 字 + 名词」且整句没有「是否/能否」——「是否正确显示符合条件的发控日志信息」是结果 */
const NOUN_TAIL_RE = /的[^，,]{0,3}?(?:状态|情况|信息|结果|列表|过程|方式|方法|指令|日志|记录|数据|文件|消息|信号|命令|任务)$/

/** 句尾是名词、前面没有谓语的分句（「参数配置」「错误提示」「SU01 指令的发送状态」）：不是结果 */
const HEAD_NOUN_RE = /(?:错误提示|提示|信息|状态|情况|结果|记录|日志|界面|数据|文件|指令|消息|信号|命令|任务|参数|功能|性能|列表|内容|格式|类型|属性|字段|方式|方法|过程|原因|时间|次数|数量|名称|编号|标识|版本|配置)$/
const NO_VERB_RE = /给出|显示|弹出|生成|保存|发送|接收|返回|输出|进入|打开|关闭|更新|删除|新增|修改|添加|执行|运行|启动|停止|完成|通过|支持|具备|具有|包含|包括|提供|加载|清空|恢复|建立|置为|入库|校验|比对|检查|查看|确认|核实|观察|核对|处理|响应|跳转|切换|同步|保持|释放|分配|输入|选择|点击|记录|提示|查询|检索|上传|下载|打印|备份|还原|归档|初始化|注册|注销|绑定|解绑|安装|卸载|重启|登录|退出|提交|审批|发布|撤回|撤销|重传|应答|命中|匹配|解析|转换|编码|解码|加密|解密|签名|统计|汇总|计算|排序|过滤|筛选|定位|刷新|重置|复位|启用|禁用|激活|冻结|解冻|锁定|解锁|挂起|暂停|继续|取消|隐藏|标记|正确|成功|正常|失败|一致|完整|达到|符合|满足|已|未|不|无|有|能|可|会|为|是/
function nounOnly(c: string, t: string): boolean {
  if (/是否|能否/.test(c)) return false
  const nt = NOUN_TAIL_RE.exec(t)
  if (nt !== null) return !hasResult(t.slice(0, nt.index))
  if (t.length > 8) return false
  const hn = HEAD_NOUN_RE.exec(t)
  if (hn !== null && !NO_VERB_RE.test(t.slice(0, hn.index))) return true
  return !hasResult(t)
}

/** 子项描述 → 结果要点：剥「通过人工」「验证…正确性」外壳，取「查看/检查…是否X」起的从句并去掉查看/是否/能否；
 *  描述里没有这类验证从句（整段共用、清单式、引导动词后只是名词）时返回空串，交给记录期望 */
function claimOf(summary: string): string {
  const s = stripClaimMarks(summary).replace(/\s+/g, ' ').trim()
    .replace(/^通过人工/, '').replace(/^通过/, '')
    .replace(/[，,。；;]\s*验证[^，,。；;]*?正确性[。.；;]*/g, '')
    .replace(/[。.；;]+$/, '')
  const clauses = s.split(/[，,；;]/).map(c => c.trim()).filter(c => c !== '')
  const lead = (c: string): string => c.replace(CLAIM_LEAD_RE, '').trim()
  const from = clauses.findIndex(c => CLAIM_LEAD_RE.test(c))
  if (from < 0) return ''
  // 引导动词后面只是名词的分句不是结果（「查看参数配置，查看参数是否正确新增」的前半句、「查看错误提示」「…新增，查看，修改，删除功能」）：跳过去；只剩名词则整句不取
  let start = from
  if (lead(clauses[start]) === '') {
    // 单独一个「查看」是列举里的一项（「软件应支持新增，查看，修改，删除功能」），不是验证从句；后面有「是否/能否」才接着看
    if (!clauses.slice(start + 1).some(c => /是否|能否/.test(c))) return ''
    start++
  }
  while (start < clauses.length - 1 && nounOnly(clauses[start], lead(clauses[start]))) start++
  if (start === clauses.length - 1 && nounOnly(clauses[start], lead(clauses[start]))) return ''
  return affirmative(clauses.slice(start)
    .map((c, i) => i === 0 ? lead(c).replace(/^[、，,；;并且后时再先]+/, '') : lead(c))
    .filter(c => c !== '')
    .join('，'))
}

/** 句子切分（句号、分号、问号、叹号、换行） */
const SENT_SPLIT = /[。；;？?！!\n]/
/** 按句切分。引号没闭合时的换行是引文里的折行（「并提示"\n数据校验失败"（对象2）」），不是句子边界——
 *  照切会把一句话切成两半残片（2026-12-31 用户实测：列4 出现「并提示"（对象2」这种残缺的引号）。 */
function splitSentences(text: string): string[] {
  const out: string[] = []
  let buf = ''
  let quotes = 0
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (ch === '"' || ch === '“' || ch === '”') quotes++
    if (ch === '\n' && quotes % 2 !== 0) {
      // 引文里的折行：直接接上（英文单词之间才留一个空格）
      if (/[A-Za-z0-9]$/.test(buf) && /^[A-Za-z0-9]/.test(text.slice(i + 1))) buf += ' '
      continue
    }
    if (SENT_SPLIT.test(ch)) {
      if (buf.trim() !== '') out.push(buf)
      buf = ''
    } else buf += ch
  }
  if (buf.trim() !== '') out.push(buf)
  return out
}
/** 两条要点是不是同一条：相等；或互为子串（短的那条至少 6 字）且数字、否定词个数相同（「软件未保存数据」不是「软件保存数据」，2026-12-29） */
const sameText = (a: string, b: string): boolean => a === b ||
  (Math.min(a.length, b.length) >= 6 && (a.includes(b) || b.includes(a)) && polarityOf(a) === polarityOf(b) && numbersOf(a) === numbersOf(b))

/** 记录期望 → 结果要点：取前两条不重复的期望句（描述格给不出子项要点时用）。
 *  整句只说操作（「进入…界面，点击新增」）的不是要点；去重按「去掉句首软件与句尾标点」后的文本算，互为子串算同一条并取更完整的那条 */
function claimFromExpects(expects: string[]): string {
  const out: string[] = []
  const keyOf = (t: string): string => t.replace(/^软件/, '').replace(/[，,。.；;、\s]+$/, '')
  for (const e of expects) {
    for (const c of splitSentences(e).map(s => stripClaimMarks(s).trim()).filter(s => keyOf(s) !== '')) {
      const all = c.split(/[，,]/).map(x => x.trim()).filter(x => x !== '')
      if (all.every(x => isActionOnly(x) || isOperation(x))) continue
      // 「与期望结果一致」这类套话不进结论——但剩下的分句里得还有结果（「点击新增，提示成功」剔了只剩操作）
      const cs = all.filter(x => !FILLER_RE.test(x))
      const text = (cs.some(x => hasResult(x) && !isOperation(x) && !isActionOnly(x)) ? cs : all).join('，')
      const k = keyOf(text)
      const at = out.findIndex(o => sameText(keyOf(o), k))
      if (at < 0) {
        if (out.length >= 2) return affirmative(out.join('，'))
        out.push(text)
      } else if (k.length > keyOf(out[at]).length) {
        out[at] = text
      }
    }
  }
  return affirmative(out.join('，'))
}

/** 肯定化（2026-12-25 用户口径）：证明文字必须是断言句——剥掉疑问词（是否/能否）与「验证…正确性」元陈述；
 *  裸「验证+结果词」只留结果（「验证帧校验正确」→「帧校验正确」） */
/** 断言谓词：片段里没有这些词且以「情况」结尾 → 名词化残句，补「具备」成句（文本简化「非句子→句子」思路，2026-12-25 逐行审读）。
 *  否定/存现词也算谓词（2026-12-29：「软件运行无异常情况」只剥「情况」，补成「具备运行无异常」意思就反了） */
const ASSERT_RE = /正确|成功|正常|一致|完整|达到|符合|通过|满足|失败|不能|不会|未出现|已|可以|能够|能|入库|无|未|没|存在|出现|有|不/

/** 逐分句修整：剥「的情况」；以「情况」结尾且没有断言谓词的名词化残句 → 剥「情况」并补「具备」；顿号后紧跟的连词去掉 */
function tidyClauses(text: string): string {
  return text.split(/[，,]/).map(c => {
    let t = c.trim().replace(/的情况$/, '')
    if (t.endsWith('情况')) {
      t = t.slice(0, -2)
      if (t === '') return ''
      if (!ASSERT_RE.test(t)) t = '具备' + t.replace(/^软件/, '')
    }
    // 「具备错误提示及阻止」不是句子（名词 + 动词硬并列）→ 「软件给出错误提示并阻止操作」
    return t.replace(/^具备(.{2,10}?提示)及(阻止|拦截|拒绝)$/, '软件给出$1并$2操作')
  }).filter(t => t !== '').join('，').replace(/、(?=[并且也还])/g, '')
}

function affirmative(text: string): string {
  return tidyClauses(text
    .replace(/是否(?!定)|能否(?!认)/g, '')   // 先剥疑问词（「能否认」「是否定」是词，不拆）；后面的「验证…成功」判断要看到结果词（2026-12-25 复查发现顺序错了）
    // 追加在结果后面的「，验证…正确性」是元陈述，整句删掉；作主谓的「验证X的正确性/有效性」→ 「X正确/有效」（2026-12-29：整句删会丢内容或留下悬空的「并」）
    .replace(/[，,。；;]\s*(?:并|且|以及)?验证[^，,。；;]*?正确性[。.；;]*/g, '')
    .replace(/[，,。；;]?\s*(?:并|且|以及)验证([^，,。；;]{1,30}?)的(正确|有效|完整|一致|准确|可靠|稳定|安全|合法|合理|可行|可用)性/g, '，$1$2')
    .replace(/验证([^，,。；;]{1,30}?)的(正确|有效|完整|一致|准确|可靠|稳定|安全|合法|合理|可行|可用)性/g, '$1$2')
    .replace(/(?:并|且|以及)?验证[^，,。；;]*?正确性[。.；;]*/g, '')
    // 裸「验证」只在两种结构里删：句首的「验证…正确/成功/正常/一致/有效」；「入库/保存/安装…验证成功」这类动宾结构。
    // 名词性的「身份验证」「比对验证」不动（2026-12-25 复查：旧规则把「通过身份验证并正常进入」误删成「通过身份并正常进入」）；
    // 「验证身份后正常进入」里的验证是动作（后面带「后/并/再/时」），也不动（2026-12-29）
    .replace(/(^|[，,。；;]\s*)(?![^，,。；;]{0,40}?(?:后|然后|随后|之后|再|并|且|时|完成|通过))验证(?=[^，,。；;]{0,40}?(?:正确|成功|正常|一致|有效))/g, '$1')
    .replace(/(?:入库|保存|安装|部署|运行|启动|登录|配置|连接|通信|测试|重启)验证(?=成功|正确|正常|一致|有效)/g, m => m.slice(0, -2))
    // 虚化动词直接删（「进行比对检查」→「比对检查」）
    .replace(/(?:进行|加以|予以|作出)(?=比对|检查|验证|分析|处理|管理|统计|查询|更新|删除|添加|修改|记录|显示|生成|保存|发送|接收|提示|校验|测试|评估|确认|监控|跟踪|控制|优化|调整|配置|部署|安装|运行|执行|计算|判断|识别|转换|解析|导出|导入|上传|下载)/g, '')
    // 句中的「查看」后面就是结果时，「查看」只是动作外壳（「发送完成后查看指令发控状态更新为已发控」→「发送完成后指令发控状态更新为已发控」）。
    // 只在「查看」是分句动作（句首或并/后/再/先…之后）时剥；「软件支持查看失败原因」里查看是宾语，不剥（2026-12-29）
    .replace(/(^|[，,。；;并且后时再先然后接着随后])查看(?!到|了|过)(?=[^，,。；;]{0,40}(?:正确|成功|正常|一致|有效|完整|达到|符合|满足|失败|不能|不会|未出现|已|显示|更新|置为|建立|弹出|提示|拒绝|阻止|拦截|终止|发送|恢复|清空|加载|保存))/g, '$1')
    // 原文漏逗号留下的「发送记录发送…」会被读成名词「发送记录」→「发送并记录发送…」
    .replace(/发送记录(?=发送)/, '发送并记录')
    // 原文常见的不通顺写法（2026-12-25 功能行逐行优化）
    .replace(/生成相对应正确的/, '正确生成相应的')                       // 生成相对应正确的指令码 → 正确生成相应的指令码
    .replace(/和(?=[^，,。；;]{0,8}中一致)/, '与')                         // 和文档中一致 → 与文档中一致
    .replace(/读取(?=显示)/, '读取并')                                       // 通过数据库读取显示在软件中 → 读取并显示在软件中
    .replace(/(通过[^，,。；;]{2,10}?校验)和(?=逻辑|功能|性能|格式|参数|业务)/, '$1与')   // 通过完整性校验和逻辑验证（「校验和」是名词，会读岔）
    .replace(/(^|[，,])((?:日志|操作)?记录)存在(?=[^，,。；;]{2,}记录)/g, (_m, sep: string) => sep + '存在')   // 日志记录存在删除日志记录 → 存在删除日志记录
    .replace(/(?<![功性不未没无])能(给出|正确|成功|正常|完整|有效)/g, '$1')       // 软件能正确给出错误提示 → 软件正确给出错误提示（断言句）；「不能正常启动」不动
    .replace(/(?:可以|能够|可)查看到/g, '可查看')                         // 性能类行「可以查看到 CPU 使用率」→「可查看CPU使用率」（2026-12-30）
    .replace(/[？?！!]+$/, '')
    .replace(/[，,]{2,}/g, '，')
    .replace(/^[，,。.；;]+/, '')
    .replace(/[，,。.；;]+$/, '')
    .replace(/(?:并|且|以及|及|和|与)$/, ''))       // 删掉「验证…正确性」后悬空的连词
}

/** 列4 写法：lines=逐子项一行（默认）；merged=同骨架合并 + 相近要点聚类后并成一段（2026-12-25 用户需求） */
export type ProofMode = 'lines' | 'merged'

interface ProofLine { names: string[]; claim: string; own?: string[]; src?: string[] }

/** 两串最长公共子串 */
function lcs2(a: string, b: string): string {
  let best = ''
  let end = 0
  let prev = new Int32Array(b.length + 1)
  let cur = new Int32Array(b.length + 1)
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      cur[j] = a[i - 1] === b[j - 1] ? prev[j - 1] + 1 : 0
      if (cur[j] > end) { end = cur[j]; best = a.slice(i - end, i) }
    }
    const t = prev; prev = cur; cur = t
  }
  return best
}

/** 多串最长公共子串：取两两 LCS 中最长且出现在每一串里的那个 */
function lcsAll(list: string[]): string {
  let best = ''
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      const c = lcs2(list[i], list[j])
      if (c.length > best.length && list.every(x => x.includes(c))) best = c
    }
  }
  return best
}

/** 差异片段禁入词：含动词/谓词/否定/结果词的片段说明差异在谓语而不是对象，合并会改意思（2026-12-25 逐行审读发现病句后加严） */
const VARIANT_BLOCK_RE = /已|未|不|无|没|非空|并|且|被|把|将|为|是|能|会|可|删除|修改|新增|添加|查询|显示|记录|生成|保存|发送|接收|提示|阻止|拦截|校验|加载|执行|进入|返回|更新|移除|解除|绑定|入库|正确|成功|失败|正常|一致|完整|情况|结果|数量|完成|建立|弹出|给出|查看|检查|确认|停止|等待|点击|输入|选择|打开|关闭|输出/
/** 「其中」单列的尾巴必须以谓语/连词开头（并支持导出、已发控）；骨架 T 不能停在半句上（并记录、状态为）——2026-12-29 */
const TAIL_START_RE = /^(?:并|且|也|还|均|都|已|未|不|无|非|支持|具备|具有|可|可以|能|能够|会|为|是|有|状态|正确|成功|正常|失败|完成|通过|显示|提示|记录|保存|入库|生成|导出|及|和|与|或|以|对|在|从|按|将|把|被)/
const T_DANGLING_RE = /(?:为|是|记录|显示|生成|保存|发送|接收|提示|给出|进入|打开|关闭|更新|删除|新增|修改|添加|执行|运行|启动|停止|完成|通过|支持|具备|具有|包含|包括|提供|返回|输出|导出|导入|入库|加载|清空|恢复|建立|置为|并|且|及|和|与|或|的|地|得|在|对|按|从|将|把|被|以|于)$/

/** 同骨架合并：谓语骨架相同、只换对象的要点并成一条。
 *  骨架 = 全体共有的最长子串 S（≥6 字、各串唯一出现）+ 余下部分的共有子串 T（≥2 字）；
 *  差异片段（对象）不得含标点、≤12 字、不得含动词/谓词/否定词（VARIANT_BLOCK_RE），且已由子项名说明的不再重复；尾部附加语不同则按子项名如实单列。
 *  任何一条不满足就放弃合并（宁可不合并，也不能把没验证的说成验证了）。 */
function mergeSkeleton(lines: ProofLine[], strict = false): ProofLine | null {
  const claims = lines.map(l => l.claim)
  const names = lines.flatMap(l => l.names)
  const S = lcsAll(claims)
  if (S.length < 6 || claims.some(c => c.indexOf(S) !== c.lastIndexOf(S))) return null
  const heads = claims.map(c => c.slice(0, c.indexOf(S)))
  const rests = claims.map(c => c.slice(c.indexOf(S) + S.length))
  const T = lcsAll(rests)
  if (T.length < 2 || rests.some(r => r.indexOf(T) !== r.lastIndexOf(T))) return null
  const objs = rests.map(r => r.slice(0, r.indexOf(T)))
  const tails = rests.map(r => r.slice(r.indexOf(T) + T.length))
  if (S.length + T.length < 6 || S.length + T.length < Math.min(...claims.map(c => c.length)) * 0.5) return null
  if (/^[0-9０-９]/.test(T)) return null   // 骨架尾巴以数字开头（A142 / B142）会读成「B142」
  const variants = [...heads, ...objs]
  // 严格模式（分句级归纳）：差异片段只认短对象，并列连词说明差异不在对象上（「发送程序和接收」对「接收程序和发送」），不合并
  if (strict && variants.some(v => v !== '' && (v.length > 8 || /[和与及或]/.test(v)))) return null
  if (variants.some(v => v !== '' && (v.length > 12 || /[，,。；;、\s]/.test(v) || VARIANT_BLOCK_RE.test(v)))) return null
  // 差异片段是数字（实测值、中文数字）时不合并：142Mbps 与 149Mbps 会被拼成「142、9Mbps」，一条与两条日志会被拼成「一、两条日志」（2026-12-29）
  if ([...variants, ...tails].some(v => /[0-9０-９一二三四五六七八九十两]/.test(v))) return null
  // 已由子项名说明的对象不再重复——只在剥掉后句子还读得通时才省：单字变体（上/下）不省；
  // 骨架里没有各子项名共有的词（告警/报警）也不省（2026-12-29：省掉会剩「软件正确接收到行指令」这种半个词）
  const skel = bigrams(S + T)
  const told = (v: string): boolean => v.length >= 2 && names.length > 0 && names.some(nm => nm.includes(v)) && names.every(nm => [...skel].some(b => nm.includes(b)))
  const pick = (vs: string[]): string => {
    const kept: string[] = []
    for (const v of vs) {
      if (v === '' || told(v)) continue
      if (!kept.includes(v)) kept.push(v)
    }
    return kept.join('、')
  }
  // 两个多字变体只在末字相同（告警 / 报警）时并成「告、报警」是半个词，不合并
  const picked = [...pick(heads).split('、').filter(x => x !== ''), ...pick(objs).split('、').filter(x => x !== '')]
  if (picked.some((a, i) => picked.some((b, j) => j > i && a !== b && a.length >= 2 && b.length >= 2 && a.endsWith(b.slice(-1)) && b.endsWith(a.slice(-1))))) return null
  // 只差首字的一对同义词（告警 / 报警）骨架从词中间开始（告|报 + 警…），并成「告、报警信息」是半个词，不合并（2026-12-30）
  const synSplit = (vs: string[], next: string): boolean => {
    const set = new Set(vs.filter(v => v !== ''))
    return set.size === 2 && set.has('告') && set.has('报') && next.startsWith('警')
  }
  if (synSplit(heads, S) || synSplit(objs, T)) return null
  let tail = ''
  const uniq = [...new Set(tails)]
  if (uniq.length === 1) {
    tail = uniq[0]
  } else {
    const nonEmpty = uniq.filter(t => t !== '')
    // 尾巴是短名词（无谓语/否定词）才原地并列；含「已/未/成功/失败」的并列会读成同一对象同时处于两种状态
    const inPlace = nonEmpty.every(t => t.length <= 8 && !VARIANT_BLOCK_RE.test(t)) && !/[，,。；;、]$/.test(T) &&
      nonEmpty.every(t => !nonEmpty.some(o => o !== t && o.startsWith(t.slice(0, 2))))
    if (inPlace) {
      tail = nonEmpty.join('、')
    } else if (names.length > 0 && nonEmpty.every(t => TAIL_START_RE.test(t)) && !T_DANGLING_RE.test(T)) {
      // 尾巴不同时按子项名单列（「，其中 A 支持导出，B 支持导出和指令详情查看」）；骨架或尾巴停在半句上（并记录 / 日志）合出来是病句，不合并
      const byTail = new Map<string, string[]>()
      lines.forEach((l, i) => {
        const t = tails[i]
        if (t === '') return
        if (!byTail.has(t)) byTail.set(t, [])
        byTail.get(t)!.push(...l.names)
      })
      tail = '，其中' + [...byTail].map(([t, ns]) => ns.join('、') + t.replace(/^并/, '')).join('，')
    } else return null
  }
  return { names, claim: pick(heads) + S + pick(objs) + T + tail, src: claims }
}

/** 字符二元组集合 / Jaccard 相似度（去标点空白后） */
function bigrams(text: string): Set<string> {
  const t = text.replace(/[\s，,。；;、（）()]/g, '')
  const set = new Set<string>()
  for (let i = 0; i + 1 < t.length; i++) set.add(t.slice(i, i + 2))
  return set
}
function jaccard(a: Set<string>, b: Set<string>): number {
  let inter = 0
  for (const x of a) if (b.has(x)) inter++
  const uni = a.size + b.size - inter
  return uni === 0 ? 0 : inter / uni
}

/** 相近要点聚类：两条要点几乎一样（互为子串或二元组 Jaccard ≥0.85）才并成一条，代表句取组内平均相似度最高的一条。
 *  数字或否定词个数不同（142 与 149、已发控与未发控）不并——并了会丢实测值，或把肯定结果换成否定句（2026-12-29）。
 *  adjacentOnly = 只并相邻两条（同一子项内的并列分句：「点击新增，提示成功，点击修改，提示成功」里的两条「提示成功」不相邻，不并）。 */
function clusterSimilar(lines: ProofLine[], adjacentOnly = false): ProofLine[] {
  const n = lines.length
  const grams = lines.map(l => bigrams(l.claim))
  const parent = lines.map((_, i) => i)
  const find = (i: number): number => {
    while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i] }
    return i
  }
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      if (lines[i].claim === '' || lines[j].claim === '') continue
      if (adjacentOnly && j !== i + 1) continue
      const a = lines[i].claim
      const b = lines[j].claim
      if (a === b) { parent[find(i)] = find(j); continue }
      if (numbersOf(a) !== numbersOf(b) || polarityOf(a) !== polarityOf(b)) continue
      if (a.includes(b) || b.includes(a) || jaccard(grams[i], grams[j]) >= 0.85) parent[find(i)] = find(j)
    }
  }
  const groups = new Map<number, number[]>()
  for (let i = 0; i < n; i++) {
    const r = find(i)
    if (!groups.has(r)) groups.set(r, [])
    groups.get(r)!.push(i)
  }
  const out: ProofLine[] = []
  for (const idxs of [...groups.values()].sort((x, y) => x[0] - y[0])) {
    if (idxs.length === 1) { out.push(lines[idxs[0]]); continue }
    let rep = idxs[0]
    let best = -1
    for (const i of idxs) {
      let sum = 0
      for (const j of idxs) if (j !== i) sum += jaccard(grams[i], grams[j])
      const score = sum / (idxs.length - 1) + (lines[i].claim.length > lines[rep].claim.length ? 0.01 : 0)
      if (score > best) { best = score; rep = i }
    }
    // own = 代表句自己的子项名：补充要点只接代表句的，别把另一条子项的实测值挂到它后面
    out.push({ names: idxs.flatMap(i => lines[i].names), claim: lines[rep].claim, own: lines[rep].names, src: idxs.map(i => lines[i].claim) })
  }
  return out
}

/** 合并成段：先同骨架合并（原序贪心），剩下的再做相近要点聚类 */
function mergeLines(lines: ProofLine[], adjacentOnly = false, strict = false): ProofLine[] {
  const used = new Array<boolean>(lines.length).fill(false)
  const step1: ProofLine[] = []
  for (let i = 0; i < lines.length; i++) {
    if (used[i]) continue
    let group = [lines[i]]
    let merged: ProofLine | null = null
    for (let j = i + 1; j < lines.length; j++) {
      if (used[j] || lines[j].claim === '' || lines[i].claim === '') continue
      const m = mergeSkeleton([...group, lines[j]], strict)
      if (m !== null) { group = [...group, lines[j]]; merged = m; used[j] = true }
    }
    if (merged !== null) { used[i] = true; step1.push(merged) } else step1.push(lines[i])
  }
  return clusterSimilar(step1, adjacentOnly)
}

/** 一个子项的证明素材：名称 + 三级要点来源（描述 → 记录期望 → 大纲步骤期望） */
interface ProofSub { name: string; rawName: string; desc: string; expects: string[][]; actuals: string[] }

/** 大纲子项描述原文（没匹配到记录的子项按它写出）：去换行与句末标点 */
const plainDesc = (t: string): string => stripClaimMarks(t).replace(/\s+/g, ' ').replace(/[。.；;，,]+$/, '').trim()

/** 一行：子项名：要点，补充内容接在后面；取不到要点时写「××测试已执行」（与合并成段一致，2026-12-29） */
function lineOf(names: string[], claim: string, extra = ''): string {
  const head = names.join('、').replace(/[：:]/g, '、')
  if (head === '') return (claim + (extra === '' ? '' : '，' + extra)).replace(/[：:，,；;]+$/, '')
  if (claim === '' && extra === '') return head + '测试已执行'
  return (head + '：' + (claim === '' ? extra : claim + (extra === '' ? '' : '，' + extra))).replace(/[：:，,；;]+$/, '')
}

/** 性能类测试项（2026-12-30 用户口径）：列4 把记录实测结果里的量化内容全部写出；取不到量化内容的子项按测试项描述兜底 */
const QUANT_TYPES: ReadonlySet<string> = new Set(['性能测试', '余量测试', '强度测试'])

/** 公式（1-（954.16/1000/8）*100%=88.07300%、1-7.57134%=92.42866%）只留等号后的结果；小数末尾的 0 去掉（值不变） */
function formulaResult(v: string): string {
  const eq = /=\s*(-?[0-9０-９]+(?:[.．][0-9０-９]+)?\s*[%％A-Za-zμµΩ°℃‰]*)\s*$/.exec(v)
  const t = (eq !== null ? eq[1] : v).trim()
  return t.replace(/([.．]\d*?[1-9])0+(?=\D|$)/g, '$1').replace(/[.．]0+(?=\D|$)/, '')
}
/** 行文里的公式（「余量为1-7.57134%=92.42866%」「余量：1-（…）*100%=88.07%」）：等号左边带运算符才认，只留结果 */
const INLINE_FORMULA_RE = /((?:为|是|等于|[：:]|^)\s*)[^\s，,。；;：:]{0,30}?[+\-*/×÷）)][^\s，,。；;：:]{0,30}?=\s*(-?[0-9０-９]+(?:[.．][0-9０-９]+)?\s*[%％A-Za-zμµΩ°℃‰]*)(?=$|[，,。；;：:\s])/g
const DUMP_DATA_RE = /^([^：:，。；;]{1,24})[：:]\s*(.+)$/
const DUMP_NUM_RE = /[0-9０-９]+(?:[.．][0-9０-９]+)?/g

/** 性能类实测结果整格是「说明行 + 多行「名称：数值」」的流水时（2026-12-31 用户：列4 直接把整格粘出来，
 *  「954.16mcore槽4」粘成一行、公式也照抄）：按说明行分段，同句式的多行数值并成「…分别为…、…」，
 *  公式只留等号后的结果；说明行里已经列了这些名称就不再重复 */
function tidyDump(raw: string): string {
  const lines = raw.split('\n').map(l => l.trim()).filter(l => l !== '')
  const isData = (l: string): boolean => {
    const m = DUMP_DATA_RE.exec(l)
    return m !== null && /[0-9０-９]/.test(m[2]) && m[2].length <= 60
  }
  if (lines.length < 3 || lines.filter(isData).length < 2) return raw
  const out: string[] = []
  let lead = ''
  let parts: string[] = []
  const flush = (): void => {
    if (parts.length === 0) { if (lead !== '') out.push(lead) } else out.push(lead + parts.join('，'))
    lead = ''
    parts = []
  }
  let i = 0
  while (i < lines.length) {
    const l = lines[i]
    if (!isData(l)) {
      flush()
      lead = l.replace(/如下(?:所示)?[：:]?$/, '')
      i++
      continue
    }
    const groups = new Map<string, Array<{ label: string; value: string }>>()
    while (i < lines.length && isData(lines[i])) {
      const m = DUMP_DATA_RE.exec(lines[i]) as RegExpExecArray
      const v = formulaResult(m[2])
      const shape = v.replace(DUMP_NUM_RE, '#')
      if (!groups.has(shape)) groups.set(shape, [])
      groups.get(shape)!.push({ label: m[1].trim(), value: v })
      i++
    }
    for (const g of groups.values()) {
      if (g.length < 2) { parts.push(g[0].label + '：' + g[0].value); continue }
      const labels = [...new Set(g.map(b => b.label))].join('、')
      const values = g.map(b => b.value).join('、')
      // 说明行里已经列了这些名称：直接接「分别为」；短说明（「余量」）写成「各名称的余量分别为」；长的用冒号隔开
      const told = g.every(b => lead.includes(b.label))
      if (parts.length > 0 || lead === '') parts.push((told ? '' : labels) + '分别为' + values)
      else if (told) parts.push('分别为' + values)
      else if (lead.length <= 8) { parts.push(labels + '的' + lead + '分别为' + values); lead = '' }
      else parts.push('：' + labels + '分别为' + values)
    }
  }
  flush()
  return out.join('，')
}

/** 实测结果整格文字里带数字（日期不算）才算量化；与期望原文相同的只是复述，不算实测 */
function quantCells(actuals: string[], expects: string[]): string[] {
  const out: string[] = []
  for (const a of actuals) {
    const t = affirmative(tidyDump(stripClaimMarks(a)).replace(INLINE_FORMULA_RE, (_m: string, pre: string, res: string) => pre + formulaResult(res))
      .split(/[，,]/).filter(c => !isFigureRef(c)).join('，').replace(/\s+/g, ' ').trim()).replace(/[，,。.；;]+$/, '')
    if (t === '' || !/[0-9０-９]/.test(t.replace(/[0-9]{4}年[0-9]{1,2}月([0-9]{1,2}日)?/g, ''))) continue
    const k = coverKey(t)
    if (expects.some(e => coverKey(e) === k) || out.some(o => coverKey(o) === k)) continue
    out.push(t)
  }
  return out
}

/** 同一句式的多次实测（≥3 条、只有数字不同）并成一条：句式留一次，最后一个实测值列出全部
 *  （2026-12-31 用户：「起始时刻t1为…t2为…t2-t1的值为2ms」重复十几遍 → 「…t2-t1的值分别为2ms、2ms、1ms、…」） */
function condenseQuant(cells: string[]): string[] {
  // 标识里的数字（t1、t2、A3）不算数值位
  const NUM_RE = /(?<![A-Za-z])[0-9０-９]+(?:[.．][0-9０-９]+)?/g
  /** 数值后面的单位（长的在前） */
  const UNIT_RE = /^(?:毫秒|分钟|小时|千米|公斤|字节|Kbps|Mbps|Gbps|kHz|MHz|GHz|KB|MB|GB|TB|bps|ms|us|ns|min|Hz|秒|兆|米|克|%|％|°C|℃|‰|s|h|m)+/
  const shapeOf = (t: string): string => t.replace(NUM_RE, '#')
  const groups = new Map<string, number[]>()
  cells.forEach((c, i) => { const g = groups.get(shapeOf(c)); if (g === undefined) groups.set(shapeOf(c), [i]); else g.push(i) })
  const out: string[] = []
  const used = new Set<number>()
  for (let i = 0; i < cells.length; i++) {
    if (used.has(i)) continue
    const idx = groups.get(shapeOf(cells[i])) as number[]
    const first = cells[idx[0]]
    const nums = [...first.matchAll(NUM_RE)]
    if (idx.length < 3 || nums.length === 0) { out.push(cells[i]); continue }
    const last = nums[nums.length - 1]
    const lastStart = last.index ?? 0
    let prefix = first.slice(0, lastStart).replace(/[为是等于=:：]\s*$/, '')
    if (nums.length >= 2) {
      // 前缀只留结果短语：上一个数值（连同单位）之后、最后一个数值之前的文字（「…t2-t1的值」）；
      // 跨了分句的不缩（上一个数值是另一句的结果，如「最大值为5Mbps，最小值为3Mbps」）
      const prev = nums[nums.length - 2]
      const prevStart = prev.index ?? 0
      const prevEnd = prevStart + prev[0].length
      const unit = UNIT_RE.exec(first.slice(prevEnd, lastStart))
      let from = prevEnd + (unit !== null ? unit[0].length : 0)
      if (first[prevStart - 1] === '第') {
        const mw = /^(?:次|个|条|项|步|遍|回|轮)/.exec(first.slice(from, lastStart))
        if (mw !== null) from += mw[0].length
      }
      const between = first.slice(from, lastStart).trim()
      const short = between.replace(/[为是等于=:：]\s*$/, '')
      if (short.length >= 2 && !/^[，,。；;、：:]/.test(between)) prefix = short
    }
    const values = idx.map(k => {
      const ms = [...cells[k].matchAll(NUM_RE)]
      const m = ms[ms.length - 1]
      const u = /^[A-Za-z%％°℃‰]+/.exec(cells[k].slice((m.index ?? 0) + m[0].length))?.[0] ?? ''
      return m[0] + u
    })
    out.push(prefix + '分别为' + values.join('、'))
    for (const k of idx) used.add(k)
  }
  return out
}

/** 性能类列4：逐子项「子项名：量化实测」；量化取不到时按 测试项描述 → 记录期望 → 大纲步骤 兜底；没匹配到记录的按大纲子项描述写出 */
function quantText(it: TestItem, myRows: CaseRow[], key: string, f: ProofEvidence, mode: ProofMode): string {
  const passed = f.passedCases.get(key) ?? new Set<string>()
  const failed = f.failedCases.get(key) ?? new Set<string>()
  const descById = new Map(it.description.entries.map(e => [e.itemId.toUpperCase(), e.summary]))
  const lines: string[] = []
  for (const r of myRows) {
    const name = shortSubName(r.mingcheng) || shortSubName(it.name) || it.name
    const desc = descById.get(r.itemId.toUpperCase()) || r.summary || ''
    const rec = f.caseRecs.get(key + '\u0001' + r.caseId)
    let body: string
    if (!passed.has(r.caseId) && !failed.has(r.caseId)) {
      const d = plainDesc(desc !== '' ? desc : it.description.shared ?? '')
      body = d !== '' ? d : '/'
    } else {
      const sub: ProofSub = { name: name, rawName: r.mingcheng, desc: desc, expects: [rec?.expects ?? [], r.steps.map(st => st.expect)], actuals: [] }
      // 首轮有不通过步骤的子项：实测结果是失败那一轮的数据，不写进「符合需求」的结论
      const cells = rec !== undefined && rec.fail === 0 ? quantCells(rec.actuals, rec.expects) : []
      const base = cells.length > 0 ? condenseQuant(cells).join('，') : mergedClaim(sub)
      body = cells.length > 0 ? base : [base, ...pickExtras([sub], [base]).map(p => p.text)].join('，')
      // 取不到任何要点：只写子项名（与功能行一致，不重复成「子项名：子项名测试已执行」）
      if (body === '') { lines.push(name + '测试已执行'); continue }
    }
    lines.push(name === '' ? body : name + '：' + body)
  }
  return [...new Set(lines)].join(mode === 'merged' ? '；' : '\n')
}

/** 用例特别复杂、特别多的阈值（2026-12-31 用户口径）：有记录的子项 ≥5 个，或记录步骤行 ≥20 行。
 *  这类行不从记录逐条拼要点，优先用测试项描述归纳成一段。 */
const COMPLEX_SUBS = 5
const COMPLEX_STEPS = 20
/** 操作分句总字数上限：超过就只留结果（「通过人工在…点击…设置…并保存」这类过程太细） */
const OP_MAX = 24
/** 跨子项归纳后操作分句的总字数上限：超过就不写操作，只留结果 */
const OPS_TOTAL_MAX = 48
/** 操作分句里的界面点击路径（点击 / 勾选 / 选择 / 页面 / 弹窗 / 输入框…）是过程细节，不进归纳 */
const UI_STEP_RE = /点击|双击|右键|拖动|勾选|选中|按下|选择|打开|进入|切换|返回|按钮|菜单|下拉框|页面|界面|弹窗|窗口|对话框|输入框|搜索栏|工具栏|tab页/i

/** 合并重复说词：「A和B」两项末尾共有的词（≥2 字）只留后一项的 ——「甲通道信息和乙通道信息」→「甲通道和乙通道信息」。
 *  sort = 并列两项按字序排（只用于比对：同一组并列项换个顺序算同一条） */
function reducePairs(c: string, sort = false): string {
  return c.replace(/([^，,。；;、和与及]+)([和与及])([^，,。；;、和与及]+)/g, (m: string, a: string, sep: string, b: string) => {
    let k = 0
    while (k < a.length && k < b.length && a[a.length - 1 - k] === b[b.length - 1 - k]) k++
    if (k < 2 || k >= a.length) return m
    const pa = a.slice(0, a.length - k)
    const pb = b.slice(0, b.length - k)
    return (sort && pb < pa ? pb + sep + pa : pa + sep + pb) + a.slice(a.length - k)
  })
}

/** 子项描述 → 归纳用的「操作 + 结果」分句：剥「通过 / 查看…是否 / 验证…正确性」外壳；
 *  验证从句之前的是操作分句（不剥「是否」——可能是字段名），短的保留、长的丢掉；描述里没有验证从句时返回 null，交给记录 */
function condenseDesc(summary: string): { ops: string[]; res: string[] } | null {
  const s = stripClaimMarks(summary).replace(/\s+/g, ' ').trim()
    .replace(/^通过人工/, '').replace(/^通过/, '')
    .replace(/[，,。；;]\s*验证[^，,。；;]*?正确性[。.；;]*/g, '')
    .replace(/[。.；;]+$/, '')
  const clauses = s.split(/[，,；;]/).map(c => c.trim()).filter(c => c !== '')
  const from = clauses.findIndex(c => CLAIM_LEAD_RE.test(c))
  if (from < 0) return null
  const res = claimOf(summary)
  if (res === '') return null
  const ops = clauses.slice(0, from).filter(c => !isFigureRef(c) && !UI_STEP_RE.test(c))
    // 「配置正常的信息」读着别扭：被配置的内容用「正确」（2026-12-31 用户样例）
    .map(c => c.replace(/(配置|设置|填写|输入)正常的/g, '$1正确的'))
  return { ops: ops.join('').length <= OP_MAX ? ops : [], res: res.split('，').filter(c => c !== '') }
}

/** 两条分句是不是同一条：现有 sameText；或去掉两句共有的开头后，并列两项按字序排完相同（同一组并列项换个顺序算同一条：
 *  「…配置正确的甲通道信息和乙通道信息」与「…配置正确的乙通道信息和甲通道信息」） */
function sameClause(x: string, y: string): boolean {
  if (sameText(x, y)) return true
  let p = 0
  while (p < x.length && p < y.length && x[p] === y[p]) p++
  return reducePairs(x.slice(p), true) === reducePairs(y.slice(p), true)
}

/** 归纳一组分句：合并重复说词 → 重复的只留一条（并列两项换个顺序算同一条）→ 同骨架的并成一条（严格：差异片段只认短对象） */
function foldClauses(list: string[]): string[] {
  const out: string[] = []    // 展示用（已合并重复说词）
  const raws: string[] = []   // 原始分句（比对用：合并前才看得出并列两项共有的尾词）
  for (const raw of list) {
    const at = raws.findIndex(o => sameClause(o, raw))
    const text = reducePairs(raw)
    if (at < 0) { raws.push(raw); out.push(text) }
    else if (text.length > out[at].length) out[at] = text
  }
  return mergeLines(out.map(c => ({ names: [], claim: c })), false, true).map(m => m.claim).filter(c => c !== '')
}

/** 需求描述为空（「/」「--」）时列3 的兜底：把各子项描述稍微总结一下（2026-12-31 用户：不能留「/」，没有大模型也要稍微总结）。
 *  指标列写需求口吻：剥掉「通过（人工/测试）」「能否/是否」「测试/验证/检查…」「对…进行测试」这类测试用语与界面点击过程，重复的并成一条；
 *  没有子项描述时用共用描述 */
export function subItemSummary(summaries: string[], shared: string): string {
  const parts: string[] = []
  for (const raw of summaries) {
    const s = stripClaimMarks(raw).replace(/\s+/g, ' ').trim()
      .replace(/^通过人工/, '').replace(/^通过/, '')
      .replace(/[，,。；;]\s*验证[^，,。；;]*?正确性[。.；;]*/g, '')
      .replace(/[。.；;]+$/, '')
    for (const c of s.split(/[，,；;]/).map(x => x.trim()).filter(x => x !== '' && !isFigureRef(x) && !UI_STEP_RE.test(x))) {
      const t = c.replace(/被测软件/g, '软件')
        .replace(/^通过(?:测试|验证|检查)?/, '')            // 「通过测试软件…」→「软件…」
        .replace(/通过(?:测试|验证|检查)/g, '')
        .replace(/^(?:测试|验证|检查|确认|查看|观察)/, '')   // 「测试软件是否…」「验证X的正确性」→ 去掉开头的测试动词
        .replace(/是否(?!定)|能否(?!认)/g, '')
        .trim()
      // 句尾的「（进行）测试 / 验证 / 检查」是测试过程：「对…进行测试」整句不要，「X功能测试」留「X功能」
      const noTest = t.replace(/(?:进行|开展|实施|执行)?(?:测试|验证|检查|核对)$/, '').trim()
      if (noTest === '' || (noTest !== t && /^(?:对|针对|按照|依据)/.test(t))) continue
      parts.push(noTest)
    }
  }
  const out = foldClauses(parts).join('，')
  return out !== '' ? out + '。' : shared.trim()
}

/** 复杂行的列4：测试项描述里的操作分句跨子项归纳后写在前面（重复的只留一条、同骨架的并成一条），
 *  结果部分照「合并成段」的归并（描述优先，通用结论并成操作枚举、异常归并），不再从记录补要点。
 *  描述给不出要点的子项仍按记录取；分句间标点按 GB/T 15834：分句内有逗号就用分号隔 */
function complexText(subs: ProofSub[], ifaceNote: boolean): string {
  const ops: string[] = []
  for (const s of subs) {
    const c = condenseDesc(s.desc)
    if (c !== null) ops.push(...c.ops)
  }
  const body = mergedText(subs, ifaceNote, true, true)
  if (body === '') return ''
  const head = foldClauses(ops).join('，')
  return head === '' || head.length > OPS_TOTAL_MAX ? body : head + '，' + body
}

/** 列4 证明正文（2026-12-25 韩总口径：语义重点=测试项描述的子项描述）：
 *  lines=逐子项一行「子项名：结果要点」；merged=合并成段（见 mergedText）。
 *  描述给不出要点时取记录期望，再取大纲步骤期望；不编号、不写导语与计数。无子项返回空串。
 *  没匹配到记录的子项不进证明文字（2026-12-25 口径）→ 2026-12-26 用户改口：按大纲子项描述原文写出。 */
export function proofText(it: TestItem, myRows: CaseRow[], key: string, f: ProofEvidence, mode: ProofMode): string {
  if (myRows.length === 0) return ''
  if (QUANT_TYPES.has(it.typeName)) return quantText(it, myRows, key, f, mode)
  const passed = f.passedCases.get(key) ?? new Set<string>()
  const failed = f.failedCases.get(key) ?? new Set<string>()
  const descById = new Map(it.description.entries.map(e => [e.itemId.toUpperCase(), e.summary]))
  const subs: ProofSub[] = []
  const noRec: ProofSub[] = []
  /** 有记录的子项的记录步骤行数（判断「用例特别复杂」用） */
  let recSteps = 0
  /** 按大纲顺序排的子项（含没匹配到记录的）：逐子项一行时按这个顺序输出，不因「有无记录」重排 */
  const entries: Array<{ sub: ProofSub; rec: boolean }> = []
  for (const r of myRows) {
    const rec = f.caseRecs.get(key + '\u0001' + r.caseId)
    const sub: ProofSub = {
      // 用例标题缺失（方法格没有标题行、整格按单个用例处理）时用测试项名顶上，避免出现「：要点」这种缺主语的行
      name: shortSubName(r.mingcheng) || shortSubName(it.name) || it.name,
      rawName: r.mingcheng,
      desc: descById.get(r.itemId.toUpperCase()) || r.summary || '',
      expects: [rec?.expects ?? [], r.steps.map(st => st.expect)],
      // 首轮有不通过步骤的子项：实测结果写的是失败那一轮的数据，不补进「符合需求」的结论（2026-12-29）
      actuals: rec !== undefined && rec.fail === 0 ? rec.actuals : []
    }
    const hasRec = passed.has(r.caseId) || failed.has(r.caseId)
    entries.push({ sub, rec: hasRec })
    if (hasRec) { subs.push(sub); recSteps += rec?.exec ?? 0 } else noRec.push(sub)
  }
  // 没匹配到记录的子项：子项名 + 大纲子项描述原文；描述也没有的填「/」（空不留白）；合并成段时重复行去重
  const noRecDesc = (s: ProofSub): string => {
    const d = plainDesc(s.desc !== '' ? s.desc : it.description.shared ?? '')
    return d !== '' ? d : '/'
  }
  const noRecLine = (s: ProofSub): string => s.name === '' ? noRecDesc(s) : s.name + '：' + noRecDesc(s)
  const noRecText = [...new Set(noRec.map(noRecLine))]
  // 接口测试固定口径：说明异常场景下也能正确丢弃或处理（2026-12-25 用户口径；大纲里已有异常子项时不重复——
  // 没匹配到记录的异常子项也算，否则会写进一句没有记录支撑的断言）；一个子项都没匹配到记录时不加
  const ifaceNote = subs.length > 0 && it.typeName === '接口测试' && !entries.some(e => ABNORMAL_NAME_RE.test(e.sub.rawName))
  // 用例特别复杂、特别多：优先用测试项描述归纳成一段，不再从记录逐条补要点（2026-12-31 用户口径）
  if (subs.length >= COMPLEX_SUBS || recSteps >= COMPLEX_STEPS) {
    const head = complexText(subs, ifaceNote)
    if (head !== '') return noRecText.length === 0 ? head : head + (mode === 'merged' ? '；' : '\n') + noRecText.join(mode === 'merged' ? '；' : '\n')
  }
  if (mode === 'lines') {
    const claims = subs.map(s => mergedClaim(s))
    const base = subs.map((s, i) => lineOf([s.name], claims[i]))
    const all = [...base, ...noRecText, ...(ifaceNote ? [IFACE_NOTE] : [])]
    const cellThin = all.join('').length + ENDING_LEN < THIN_LEN
    // 整格偏薄或本行偏薄（整行不到 LINE_THIN 字）：从本子项记录补没被覆盖的要点——先期望结果，后实测结果里的实测数据。
    // 实测数据不同的子项不并成一行（否则「A、B：…，0.8s，1.2s」分不清谁是谁）
    const rowsOf = subs.map((s, i) => {
      if (!cellThin && base[i].length >= LINE_THIN) return { claim: claims[i], extra: '' }
      const got: string[] = []
      for (const [points, strict] of [[recordPoints(s.expects[0], false), false], [recordPoints(s.actuals, true), true]] as const) {
        for (const p of points) {
          if (got.length >= MAX_LINE_EXTRA) break
          const u = uncovered(p, all, strict)
          if (u === '' || got.some(g => isDuplicate(u, g))) continue
          got.push(u)
        }
      }
      // 要点与补充要点同一「主体 + 正确接收到/正确显示…」时并成顿号列举（软件正确接收到指令码、遥测数据）
      const joined = claims[i] === '' ? null : mergeByPrefix([claims[i], ...got])
      return joined !== null && joined.length < got.length + 1
        ? { claim: joined[0], extra: joined.slice(1).join('，') }
        : { claim: claims[i], extra: mergeByPrefix(got).join('，') }
    })
    // 相邻且要点、补充内容都相同的子项并成一行；没匹配到记录的子项按大纲顺序夹在中间
    const out: Array<{ names: string[]; claim: string; extra: string; norec?: string }> = []
    let last = -1
    let ri = 0
    for (const e of entries) {
      if (!e.rec) {
        const d = noRecDesc(e.sub)
        const prev = last >= 0 ? out[last] : undefined
        // 相邻且描述相同的无记录子项并成一行（「A、B：描述原文」），不各抄一遍
        if (prev !== undefined && prev.norec === d) { prev.names.push(e.sub.name); continue }
        out.push({ names: [e.sub.name], claim: d, extra: '', norec: d }); last = out.length - 1; continue
      }
      const cur = { names: [e.sub.name], claim: rowsOf[ri].claim, extra: rowsOf[ri].extra }
      ri++
      if (last >= 0 && out[last].norec === undefined && out[last].claim === cur.claim && out[last].extra === cur.extra) out[last].names.push(e.sub.name)
      else { out.push(cur); last = out.length - 1 }
    }
    const lines = out.map(r => {
      const names = [...new Set(r.names.filter(n => n !== ''))]
      if (r.norec === undefined) return lineOf(names, r.claim, r.extra)
      return names.length === 0 ? r.claim : names.join('、') + '：' + r.claim
    })
    return lines.join('\n') + (ifaceNote && lines.length > 0 ? '\n' + IFACE_NOTE : '')
  }
  const head = mergedText(subs, ifaceNote)
  return noRecText.length === 0 ? head : (head === '' ? '' : head + '；') + noRecText.join('；')
}

/** 结果谓词：分句里有这些词才算说了结果（没有而只有「查看/比对检查」的是操作过程，不是结果） */
const RESULT_RE = /正确|成功|正常|一致|有效(?!载荷)|完整|达到|符合|满足|失败|不能|不会|无法|未出现|未发生|已|通过|完成|入库|显示|置为|建立|弹出|提示|拒绝|阻止|拦截|终止|发送|恢复|清空|加载|保存/

/** 纯操作分句（只说做了什么、没说结果）：末尾是检查动作且全句无结果谓词；或主干是「查看/核实/确认/观察 X」且 X 里无结果谓词。
 *  「可以查看…」「…和…查看」这类查看不是主干，不算；「软件支持身份验证」是能力结论不是过程（2026-12-29）。 */
function isActionOnly(c: string): boolean {
  if (/(?:可以|能够|能|可|支持|提供|具备|具有)[^，,。；;]{0,4}?(?:查看|检查|核实|确认|观察|核对|验证|比对)/.test(c)) return false
  if (/(?:比对检查|检查|比对|查看|核实|确认|观察|编制|测试|验证)$/.test(c)) return !RESULT_RE.test(c)
  const m = [...c.matchAll(/(?<![和及与或、的])(?:查看|核实|确认|观察|核对)|(?:^|[后时再并且先])检查/g)].pop()
  return m !== undefined && !RESULT_RE.test(c.slice(m.index + m[0].length))
}

/** 纯操作分句（只说做了什么、没说结果）：有点击/输入这类操作动词或以「用户/测试人员」开头，且没有结果谓词。
 *  「软件进入主界面」是结果（主语是被测软件），「进入参数管理界面」是操作。 */
const OP_VERB_RE = /点击|双击|右键|拖动|选中|勾选|输入|填写|录入|选择|等待|按下|接入|断开|登录|核对|(?<![软件系统])重启|(?<![软件系统])进入[^，,。；;]*界面|(?<![软件系统])打开[^，,。；;]*界面|切换到|返回到/
function isOperation(c: string): boolean {
  return !RESULT_RE.test(c) && (OP_VERB_RE.test(c) || /^(?:用户|测试人员|操作人员|操作员|测试者)/.test(c) || /^(?:执行|运行)(?!时间|时长)/.test(c))
}
/** 截图说明分句（表38 不含图）：如图/见图/图3… */
const isFigureRef = (c: string): boolean => /如图|见图|下图|示图|截图|图\s*[0-9０-９一二三四五六七八九十]/.test(c)
/** 套话：只有结论词、没对象没数据（「与期望结果一致」「测试通过」「查询结果正确」），补进证明只是凑字数 */
const BOILERPLATE_RE = /^(?:测试|实测)?(?:结果)?(?:与|和|同)(?:期望|预期)(?:结果|值)?(?:一致|相符|相同|符合|吻合|无差异|无偏差)$|^(?:测试|实测)?(?:结果)?(?:符合|满足|达到)(?:要求|预期|期望|设计|标准|规定|指标)$|^(?:测试|实测)?(?:结果)?(?:正确|正常|通过|成功|无误|无异常|未见异常|无问题|合格)$|^.{0,4}?(?:均|都|全部)?(?:正确|成功|正常|通过|无误|无异常|无错误|一致|相符|符合|满足|达到|完成)(?:显示|执行|响应|保存|入库|记录日志|并记录日志|并入库|并保存)?$/
/** 纯套话：只说「与期望一致 / 符合要求 / 测试通过」，没主语没对象——要点里剔掉 */
const FILLER_RE = /^(?:测试|实测)?(?:结果)?(?:与|和|同)(?:期望|预期)(?:结果|值)?(?:一致|相符|相同|符合|吻合|无差异|无偏差)$|^(?:测试|实测)?(?:结果)?(?:符合|满足|达到)(?:要求|预期|期望|设计|标准|规定|指标)$|^(?:测试|实测)?(?:结果)?(?:正确|正常|通过|成功|无误|无异常|未见异常|无问题|合格)$/
/** 「验证…正确性」元陈述：作补充要点时不要（12-25 口径：这类话整句剥） */
const META_RE = /^验证[^，,。；;]*?(?:正确|有效|完整|一致|准确|可靠|稳定|安全|合法|合理|可行|可用)性$/

/** 合并成段的要点：按 描述 → 记录期望 → 大纲步骤 取第一份「有结果」的内容；全是操作过程时返回空串 */
function mergedClaim(s: ProofSub): string {
  for (const src of [claimOf(s.desc), claimFromExpects(s.expects[0]), claimFromExpects(s.expects[1])]) {
    const kept: string[] = []
    for (const c of src.split(/[，,]/).map(c => c.trim()).filter(c => c !== '' && !isActionOnly(c))) {
      if (kept.length > 0 && kept[kept.length - 1] === c) continue   // 相邻的重复分句去重（「提示成功，提示成功」）
      kept.push(c)
    }
    if (kept.length === 0) continue
    // 记录期望常以「检查/查看…」开头，后半句才是结果 → 剥掉开头的检查动作
    return mergeByPrefix(kept, false).join('，').replace(/^(?:(?:查看|检查|确认|观察)[、，,；;并且后时再先]*){1,2}(?=.{2,30}(?:正确|成功|正常|一致|有效|完整|达到|符合|满足|失败|不能|不会|未出现|已))/, '')
  }
  return ''
}

/** 偏薄的行补内容（2026-12-25 用户拍板：只补偏薄的行）：整格字数（含结论）不到 80 字时补记录里没被覆盖的要点 */
const THIN_LEN = 80
const MAX_EXTRA = 3
/** 单行偏薄阈值（整行字数，含子项名）与每行最多补几条 */
const LINE_THIN = 30
const MAX_LINE_EXTRA = 3
const ENDING_LEN = '经过测试，符合需求'.length

/** 记录期望/实测结果 → 补充要点：逐句拆成分句，筛掉纯操作、套话、截图说明、「验证…正确性」元陈述（实测再筛掉不带数字的）；不足字数的不进 */
function recordPoints(texts: string[], measured: boolean): string[] {
  const seen: string[] = []
  const out: string[] = []
  for (const e of texts) {
    for (const s of splitSentences(e).map(x => stripClaimMarks(x).trim())) {
      const cs = s.split(/[，,]/).map(x => x.trim())
        .filter(x => x !== '' && !isActionOnly(x) && !isOperation(x) && !isFigureRef(x) && !BOILERPLATE_RE.test(x) && !META_RE.test(x) && (!measured || (/[0-9０-９]/.test(x) && !/^[0-9]{4}年[0-9]{1,2}月/.test(x))))
      if (cs.length === 0) continue
      const uniq = cs.filter((x, i) => i === 0 || x !== cs[i - 1])   // 相邻的重复分句只留一条
      const t = affirmative(uniq.join('，')).replace(/[，,]+$/, '')
      if (t.length < (measured ? 2 : 6)) continue
      const k = coverKey(t).replace(/^软件/, '')
      if (seen.some(o => sameText(o, k))) continue
      seen.push(k)
      out.push(t)
    }
  }
  return out
}

const coverKey = (t: string): string => t.replace(/[\s，,。.；;、（）()]/g, '').replace(/^软件/, '')
/** 数字与否定词个数：两条要点的数字不同（142 与 149）或否定词个数不同（已发控与未发控）就不是同一条（2026-12-29：上下行两条实测值曾被当成同一条） */
const numbersOf = (t: string): string => (t.match(/[0-9０-９]+(?:[.．][0-9０-９]+)?/g) ?? []).join(',')
const polarityOf = (t: string): number => (t.match(/不|未(?!出现|发生)|没|无(?!异常|错误|误)|非|失败/g) ?? []).length
/** 两条要点是否重复：去标点后互含；或二元组相似度 ≥0.5 且不是「同一主体 + 不同对象」的并列事实 */
function isDuplicate(a: string, b: string): boolean {
  const k = coverKey(a)
  const pk = coverKey(b)
  const same = polarityOf(a) === polarityOf(b) && numbersOf(a) === numbersOf(b)
  if (same && k === pk) return true
  // 互含也要数字、否定词个数相同：「软件未通过测试」去掉句首「软件」后含「通过测试」，但不是同一条；
  // 短的那条至少 6 字——四五个字的片段（子项名这类）被长句包含不算同一条（2026-12-31：否则「并提示"数据校验」被「数据校验」吞掉，只剩半句）
  if (same && Math.min(k.length, pk.length) >= 6 && (k.includes(pk) || pk.includes(k))) return true
  if (!same) return false
  if (jaccard(bigrams(a.replace(/^软件/, '')), bigrams(b.replace(/^软件/, ''))) < 0.5) return false
  let cp = 0
  while (cp < k.length && cp < pk.length && k[cp] === pk[cp]) cp++
  return cp < 6 || k.slice(cp).includes(pk.slice(cp)) || pk.slice(cp).includes(k.slice(cp))
}

/** 分句 c 是否已被现有证明的某个分句覆盖：同一「主体 + 谓语」开头 ≥8 字；首尾相同、中间只差 ≤6 字（「软件正确丢弃[非法指令帧]并记录日志」）；或与它重复 */
function clauseCovered(c: string, clauses: string[]): boolean {
  const k = coverKey(c)
  for (const p of clauses) {
    const pk = coverKey(p)
    if (pk.length < 4) continue
    let cp = 0
    while (cp < k.length && cp < pk.length && k[cp] === pk[cp]) cp++
    if (cp >= 8) return true
    let cs = 0
    while (cs < k.length - cp && cs < pk.length - cp && k[k.length - 1 - cs] === pk[pk.length - 1 - cs]) cs++
    if (cp + cs >= 8 && k.length - cp - cs <= 6 && pk.length - cp - cs <= 6) return true
    if (isDuplicate(c, p)) return true
  }
  return false
}

/** 从原文里划掉与 pk（去标点后的分句）对应的一段，返回它后面剩下的部分（去掉开头的标点与连词）；对不上或太短返回空串 */
function tailAfter(raw: string, pk: string): string {
  const skip = /[\s，,。.；;、（）()]/
  for (let s = 0; s < raw.length; s++) {
    if (raw[s] !== pk[0]) continue
    let i = s
    let j = 0
    while (i < raw.length && j < pk.length) {
      if (skip.test(raw[i])) { i++; continue }
      if (raw[i] !== pk[j]) break
      i++; j++
    }
    if (j < pk.length) continue
    const rest = raw.slice(i).replace(/^[，,、\s]*(?:并且|同时|而且|并|且|也|还|又|及|和|与|以及)?/, '').replace(/[，,、\s]+$/, '')
    if (rest.length >= 4) return rest
  }
  return ''
}

/** 一条记录要点里还没被现有证明覆盖的部分：已覆盖的分句剥掉；整条是某分句的扩写（「查询结果正确并支持导出」对「查询结果正确」）时只留扩写的尾巴；没有则空串。
 *  strict = 实测数据：只有整句照抄过才算覆盖（指标与实测值不是一回事，「上下行并发最大传输速率不小于50Mbps」盖不住「…为291Mbps」） */
function uncovered(extra: string, pieces: string[], strict: boolean): string {
  /** 补充要点得是完整的一句：引号、括号不成对的残片（「并提示"」「失败"（对象2）」）和没有结果的括号标注（「（对象2）」）不进结论 */
  const intact = (t: string): string =>
    (t.match(/["“”]/g) ?? []).length % 2 === 0 && (t.match(/[（(]/g) ?? []).length === (t.match(/[）)]/g) ?? []).length ? t : ''
  const keep = (t: string): string => hasResult(t) ? intact(t) : ''
  const k = coverKey(extra)
  const all = coverKey(pieces.join(''))
  if (all.includes(k)) return ''
  const k2 = k.replace(/均|都|全部|所有|各|每/g, '')
  if (k2 !== k && all.includes(k2)) return ''
  if (strict) return intact(extra)
  const clauses = pieces.flatMap(p => p.split(/[，,：:]/))
  const parts = extra.split(/[，,]/)
  const kept = parts.filter(c => !clauseCovered(c, clauses))
  if (kept.length === parts.length) return keep(extra)
  if (kept.length > 0) return keep(kept.join('，'))
  for (const p of clauses) {
    const pk = coverKey(p)
    if (pk.length < 4 || !k.includes(pk) || k.length - pk.length < 4) continue
    const rest = tailAfter(extra, pk)
    if (rest !== '' && NO_VERB_RE.test(rest) && !clauseCovered(rest, clauses)) return intact(rest)
  }
  return ''
}

/** 按子项顺序取没被现有证明覆盖的记录要点（先期望、后实测数据），全行最多 MAX_EXTRA 条（absorbed = 已并进操作枚举/异常归并的要点） */
function pickExtras(subs: ProofSub[], pieces: string[], absorbed: string[] = []): Array<{ sub: number; text: string }> {
  const out: Array<{ sub: number; text: string }> = []
  for (let i = 0; i < subs.length && out.length < MAX_EXTRA; i++) {
    for (const [points, strict] of [[recordPoints(subs[i].expects[0], false), false], [recordPoints(subs[i].actuals, true), true]] as const) {
      for (const e of points) {
        if (out.length >= MAX_EXTRA) break
        const u = uncovered(e, pieces, strict)
        if (u === '' || absorbed.some(a => uncovered(u, [a], strict) === '') || out.some(o => isDuplicate(u, o.text))) continue
        out.push({ sub: i, text: u })
      }
    }
  }
  return out
}

/** 共有前缀合并：同一「主体 + 正确接收到/正确显示/成功导出/正确生成」后面跟不同的短对象（名词，无标点无连词）时，
 *  对象并成顿号列举（被测软件正确接收到 A、B、C）；对象共有的前缀只留第一项，剥完不足 4 字的还原；对象互相包含的不合并 */
const PREFIX_MERGE_RE = /^(.*(?:正确接收到|正确显示|成功导出|正确生成))([^，,。；;、并|且|或|及|和|与]{2,16})$/
function mergeByPrefix(lines: string[], dedupe = true): string[] {
  const groups = new Map<string, string[]>()
  for (const l of lines) {
    const m = PREFIX_MERGE_RE.exec(l)
    if (m === null) continue
    if (!groups.has(m[1])) groups.set(m[1], [])
    groups.get(m[1])!.push(m[2])
  }
  const merged = new Map<string, string>()
  for (const [prefix, objs] of groups) {
    if (objs.length < 2) continue
    let pre = ''
    const minLen = Math.min(...objs.map(o => o.length))
    // 对象里带数字（实测值）时不剥公共前缀：142Mbps 与 149Mbps 会剥成「142Mbps、9Mbps」（2026-12-29）
    if (!objs.some(o => /[0-9０-９]/.test(o))) for (let len = 2; len < minLen; len++) if (objs.every(o => o.startsWith(objs[0].slice(0, len)))) pre = objs[0].slice(0, len)
    const out = objs.map((o, i) => (i === 0 || pre === '' || !o.startsWith(pre) || o.length - pre.length < 4) ? o : o.slice(pre.length))
    if (out.some((o, i) => out.some((u, j) => j !== i && (u.includes(o) || o.includes(u))))) continue
    const text = prefix + out.join('、')
    for (const o of objs) merged.set(prefix + o, text)
  }
  const res: string[] = []
  for (const l of lines) {
    const t = merged.get(l) ?? l
    if (!dedupe || !res.includes(t)) res.push(t)
  }
  return res
}

/** 通用结论型要点：整句只是「对象 + 正确/成功/正常（+ 记录日志/入库…）」，操作本身要靠子项名说明 */
const GENERIC_RE = /^(.{0,10}?)(?:正确|成功|正常)?(并记录日志|入库并记录日志|记录日志|并入库|入库|并保存|保存)$/
const GENERIC_END_RE = /^(.{0,10}?)(?:正确|成功|正常)(?:显示)?$/
/** 只留「正确/成功/正常 + 轻动词」的光杆结论；「正确拒绝保存」「正确生成相应的指令码」有具体动作，不算通用结论（2026-12-29） */
const GENERIC3_RE = /^(成功|正确|正常)(?:显示|执行|完成|响应|保存|入库|记录)?$/
/** 否定/拦截词进黑名单：「软件拒绝保存」不是「保存成功」，并成「均正确保存」意思就反了（2026-12-29） */
const GENERIC_BAD_RE = /[，,、。；;未不无非]|失败|错误|异常|正确|成功|正常|拒绝|阻止|拦截|终止|禁止|丢弃|取消/

function genericTail(claim: string): string | null {
  if (/[，,]/.test(claim)) return null
  const m = GENERIC_RE.exec(claim)
  if (m !== null && !GENERIC_BAD_RE.test(m[1])) return m[2]
  const e = GENERIC_END_RE.exec(claim)
  if (e !== null && !GENERIC_BAD_RE.test(e[1])) return ''
  const m3 = GENERIC3_RE.exec(claim)
  if (m3 !== null && !GENERIC_BAD_RE.test(m3[2])) return ''
  return null
}

/** 子项名枚举：取「-」后的具体操作；多数共有的前缀只留在第一项（参数新增、修改、删除），
 *  剥完与别的项重名或互含的还原（指令删除、模板删除不能并成「删除、模板删除」）。去重后不足两项返回 null（「均」要有并列项） */
function enumNames(names: string[]): string[] | null {
  const list = names.map(n => {
    const i = n.lastIndexOf('-')
    const tail = i >= 0 ? n.slice(i + 1) : n
    // 「-正常功能」「-异常」不是操作名，用整名
    return (/^(?:正常|异常)(?:功能)?$/.test(tail) ? n : tail).replace(/模版/g, '模板')
  })
  if (list.some(n => n === '')) return null
  const count = new Map<string, number>()
  // 前缀按「含整个名字」计：否则「日志查询 + 日志查询导出」只认到「日志查」，剥出「询导出」（2026-12-29）
  for (const n of list) for (let len = 2; len <= n.length; len++) { const p = n.slice(0, len); count.set(p, (count.get(p) ?? 0) + 1) }
  let prefix = ''
  for (const [p, c] of count) if (c >= 2 && c * 3 >= list.length * 2 && p.length > prefix.length) prefix = p
  const out = list.map((n, i) => (i === 0 || prefix === '' || !n.startsWith(prefix)) ? n : n.slice(prefix.length))
  for (let i = 1; i < out.length; i++) {
    // 剥完只剩一个字或以数字开头（通道1 / 通道2）、与别的项重名或互含的还原
    if (out[i] !== list[i] && (out[i].length < 2 || /^[0-9０-９]/.test(out[i]) || out.some((u, j) => j !== i && (u.includes(out[i]) || out[i].includes(u))))) out[i] = list[i]
  }
  return new Set(out).size >= 2 ? out : null
}

/** 同一子项内的并列分句先做同骨架合并（软件提示输入非法并拒绝保存，软件提示输入超长并拒绝保存 → 软件提示输入非法、超长并拒绝保存） */
function mergeClauses(claim: string, strict = false): string {
  const parts = claim.split('，')
  if (parts.length < 2) return claim
  return mergeLines(parts.map(c => ({ names: [], claim: c })), true, strict).map(m => m.claim).join('，')
}

/** 异常场景类：子项名带「异常/边界」，且要点是「操作未生效/被拒绝」的单句 */
const ABNORMAL_NAME_RE = /异常|边界/
/** 被拦截/未生效类结果。「无法」「停止」不算拦截（「软件无法连接服务器」「软件停止发送并恢复正常」写成「被正确拦截」是改意思，2026-12-29） */
const BLOCK_RE = /拒绝|阻止|拦截|终止|不入库|未入库|未保存|未创建|未删除|未修改|未新增|未添加|失败|不能/
const NO_RESULT_RE = /未查询到|查询不到|无查询结果/
const ABNORMAL_CUE_RE = /提示|拒绝|阻止|拦截|终止|不入库|未入库|未保存|未创建|未删除|未修改|未新增|未添加|失败|不能|无法|停止|未查询到|查询不到/
const NEGATIVE_RE = /失败|未(?!出现|发生)|不能|无法/
/** 接口测试固定补的一句（大纲/记录里没有异常子项时用） */
export const IFACE_NOTE = '异常场景下也能正确丢弃或处理'

/** 合并成段（2026-12-25 用户看样后口径 + 三轮逐行审读）：抽取 → 筛除 → 归类 → 合并
 *  1. 筛掉只说操作过程的分句；整句取不到结果时退到记录期望/大纲步骤；
 *  2. 通用结论型要点（「查询结果正确」「修改成功并记录日志」）并成一句「操作枚举均正确/成功」，不逐条罗列；
 *  3. 异常场景要点不写「新增失败并弹出错误提示」这类像故障的话，统一成「异常操作均被正确拦截（并给出错误提示）」，
 *     混有「未查询到结果」这类没有被拦截的预期结果时用「异常操作均得到正确处理」；
 *  4. 其余具体要点同骨架合并 + 相近聚类后，按 GB/T 15834 标点层次连成一段。 */
function mergedText(subs: ProofSub[], ifaceNote = false, noExtra = false, strict = false): string {
  const items = subs.map(s => ({ ...s, claim: mergedClaim(s), abnormal: ABNORMAL_NAME_RE.test(s.rawName) }))
  const generic = items.filter(x => !x.abnormal && genericTail(x.claim) !== null)
  // 异常要点可归并：整句有「被拒绝/未生效」类结果，且每个分句都是这类结果或错误提示（带逗号、超过 24 字的也算；
  // 「软件停止发送数据并恢复正常」这种含恢复行为的不是）
  const ABNORMAL_CLAUSE_RE = new RegExp(BLOCK_RE.source + '|' + NO_RESULT_RE.source + '|提示|错误|非法|无效|超长|越界|为空|不合法|不存在|异常')
  const abnSum = items.filter(x => x.abnormal && (BLOCK_RE.test(x.claim) || NO_RESULT_RE.test(x.claim)) && x.claim.split(/[，,]/).every(c => ABNORMAL_CLAUSE_RE.test(c)))
  let enumText: string | null = null
  if (generic.length >= 2) {
    const verdict = generic.every(g => g.claim.includes('成功')) ? '均成功' : '均正确'
    const short = enumNames(generic.map(g => g.name))
    if (short !== null) {
      // 尾巴（并记录日志/并入库…）都相同就直接接在后面；不同则按子项名单列，不丢掉（2026-12-29）
      const byTail = new Map<string, string[]>()
      generic.forEach((g, i) => {
        const t = genericTail(g.claim) ?? ''
        if (t === '') return
        if (!byTail.has(t)) byTail.set(t, [])
        if (!byTail.get(t)!.includes(short[i])) byTail.get(t)!.push(short[i])
      })
      const tails = [...byTail]
      const tail = tails.length === 0 ? '' : tails.length === 1 && byTail.get(tails[0][0])!.length === new Set(generic.map(g => g.name)).size
        ? tails[0][0]
        : '，其中' + tails.map(([t, ns]) => ns.join('、') + t).join('，')
      enumText = [...new Set(short)].join('、') + verdict + tail
    }
  }
  const listed = enumText !== null
  let enumPos = -1
  // 异常要点归并成一句的条件：≥2 条，或单条但写法像故障（失败/未…/「具备…」残句）
  const abnMerged = abnSum.length >= 2 || (abnSum.length === 1 && (NEGATIVE_RE.test(abnSum[0].claim) || /^具备/.test(abnSum[0].claim)))
  const rest: ProofLine[] = []
  const restSub: number[] = []
  const abnOthers: string[] = []
  const abnOtherSubs: number[] = []
  items.forEach((x, i) => {
    if (listed && generic.includes(x)) { if (enumPos < 0) enumPos = rest.length; return }
    if (abnMerged && abnSum.includes(x)) return
    if (x.claim === '') { rest.push({ names: [x.name], claim: '' }); restSub.push(i); return }
    // 异常场景的要点单独留着时必须点明场景，否则会被读成前面正常操作的结果。
    // 只给「有错误提示/被拒绝/未生效」这类异常结果的要点加；要点里已写明「异常」的不重复加；
    // 名字带「异常」但内容是正常流程结果的（绑定入库并记录日志）不加
    if (x.abnormal) {
      abnOthers.push(ABNORMAL_CUE_RE.test(x.claim) && !x.claim.includes('异常') ? '异常场景下，' + x.claim : x.claim)
      abnOtherSubs.push(i)
      return
    }
    // 「具备…」没有主语（省略不当即主语残缺）→ 补上子项名
    const claim = /^(?:具备|具有|支持)/.test(x.claim) ? x.name + x.claim : x.claim
    rest.push({ names: [x.name], claim: mergeClauses(claim, strict) })
    restSub.push(i)
  })
  // 一个要点都取不到的子项只写子项名（保证每格都有实质内容，不只剩结论）
  const textOf = (grp: ProofLine): string => grp.claim === '' ? grp.names.join('、') + '测试已执行' : grp.claim
  /** 标点层次按 GB/T 15834—2011：分句内部没有逗号 → 分句间用逗号；分句内部已有逗号、用逗号分不清层次 → 用分号 */
  const joinPieces = (list: string[]): string => {
    let text = ''
    let prev = ''
    for (const piece of list) {
      if (text === '') text = piece
      else text += (prev.includes('，') || piece.includes('，') ? '；' : '，') + piece
      prev = piece
    }
    return text
  }
  const assemble = (looseNormal: string[], abnExtra: Map<number, string[]>, byName: Map<string, string[]>): string[] => {
    const out: string[] = []
    const push = (text: string): void => {
      if (!out.some(x => x.replace(/^软件/, '') === text.replace(/^软件/, ''))) out.push(text)
    }
    // 补充要点接在各自子项的要点后面（合并成一条的子项接在合并后的要点后面）
    const withExtra = (grp: ProofLine): string => {
      // 聚类归并的句子只接代表句自己的补充要点；同名的子项各取各的，重复的只留一份
      const ex = [...new Set((grp.own ?? grp.names).flatMap(n => byName.get(n) ?? []))].join('，')
      return textOf(grp).replace(/[，,。.；;、]+$/, '') + (ex === '' ? '' : '，' + ex)
    }
    for (const grp of mergeLines(rest.slice(0, cut), false, strict)) push(withExtra(grp))
    if (enumText !== null) push(enumText)
    for (const grp of mergeLines(rest.slice(cut), false, strict)) push(withExtra(grp))
    out.push(...looseNormal)
    out.push(...abnOthers.map((t, i) => { const ex = abnExtra.get(abnOtherSubs[i]); return ex !== undefined ? t + '，' + ex.join('，') : t }))
    if (ifaceNote && abnSum.length === 0 && abnOthers.length === 0) out.push(IFACE_NOTE)
    if (abnMerged) {
      const head = abnSum.length >= 2 ? '异常操作均' : '异常操作'
      out.push(abnSum.every(x => BLOCK_RE.test(x.claim))
        ? head + '被正确拦截' + (abnSum.every(x => x.claim.includes('提示')) ? '并给出错误提示' : '')
        : head + '得到正确处理')
    }
    return out
  }
  const cut = listed ? enumPos : rest.length
  // 被同骨架合并/聚类吸收的原句：补内容时不要再把原句补回来（合并句「…日志、告警信息，其中告警查询未保存」已经说了）
  const mergedSrc = [...mergeLines(rest.slice(0, cut), false, strict), ...mergeLines(rest.slice(cut), false, strict)].flatMap(g => g.src ?? []).map(claim => ({ claim }))
  let pieces = assemble([], new Map(), new Map())
  // 偏薄的行补内容：整格字数（含结论）不到 80 字时，从记录期望里取没被覆盖的要点，全行最多 3 条；
  // 接在各自子项的要点后面（已并进操作枚举或已归并成一句的异常子项不补）；复杂行优先用描述，不补（noExtra）
  if (!noExtra && joinPieces(pieces).length + 10 < THIN_LEN) {
    const absorbed = [...(listed ? generic : []), ...(abnMerged ? abnSum : []), ...mergedSrc].map(x => x.claim)
    const bySub = new Map<number, string[]>()
    for (const p of pickExtras(subs, pieces, absorbed)) {
      if (!bySub.has(p.sub)) bySub.set(p.sub, [])
      bySub.get(p.sub)!.push(p.text)
    }
    const byName = new Map<string, string[]>()
    const looseNormal: string[] = []
    const abnExtra = new Map<number, string[]>()
    for (const [sub, list] of bySub) {
      const text = mergeByPrefix(list).join('，')
      if (restSub.includes(sub)) byName.set(subs[sub].name, [...(byName.get(subs[sub].name) ?? []), text])
      else if (abnOtherSubs.includes(sub)) abnExtra.set(sub, [text])
      else if (!items[sub].abnormal) looseNormal.push(text)
    }
    pieces = assemble(mergeByPrefix(looseNormal), abnExtra, byName)
  }
  return joinPieces(pieces)
}

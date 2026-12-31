/** 列4 证明文字 · 编号/引用剥除与文本清理（proof 的最底层，不依赖同目录其他文件）。 */

/** 证明文字（列4 测评证明）定稿：句级累计 ≤120 字（金标准体量 30~90），超限截断并附出处标记；
 *  行内无句读的步骤期望补「；」分隔（金标准分号枚举句式），句读结尾的原样 */
export const CLAIM_LEAD_RE = /^(?:查看|检查|确认|观察)/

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

/** 大纲子项描述原文（没匹配到记录的子项按它写出）：去换行与句末标点 */
export const plainDesc = (t: string): string => stripClaimMarks(t).replace(/\s+/g, ' ').replace(/[。.；;，,]+$/, '').trim()

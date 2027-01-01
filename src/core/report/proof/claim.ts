/** 列4 证明文字 · 要点抽取与肯定化、覆盖判断、共有前缀合并。 */
import { stripClaimMarks, CLAIM_LEAD_RE } from './marks.ts'
import { sameText, numbersOf, polarityOf, bigrams, jaccard, type ProofSub } from './merge.ts'

/** 分句里有没有结果：结果谓词，或以动词/情态词收尾（没有谓语的名词残句不是结果） */
const VERB_END_RE = /(?:支持|具备|具有|包含|包括|提供|允许|可|可以|能够|(?<!功)能|会|有|无|未|不|存在|出现|生成|导出|导入|新增|添加|修改|删除|更新|返回|输出|响应|进入|打开|关闭|启动|停止|保持|释放|分配|跳转|切换|同步|接收|发送|记录|保存|加载|清空|恢复|生效|可用|有效|一致|相符|符合|满足|达到|完成|成功|正确|正常|失败|通过|显示|提示|给出|入库|置为|建立|弹出|拒绝|阻止|拦截|终止)$/
const hasResult = (c: string): boolean => RESULT_RE.test(c) || VERB_END_RE.test(c) || /未查询到|查询不到|无查询结果/.test(c)
/** 描述格剥掉引导动词后剩下的「X的Y状态」这类名词短语不是结果（「查看 SU01 指令的发送状态」「查看已发送的指令」）；
 *  只认句尾「的 + 最多 3 字 + 名词」且整句没有「是否/能否」——「是否正确显示符合条件的发控日志信息」是结果 */
const NOUN_TAIL_RE = /的[^，,]{0,3}?(?:状态|情况|信息|结果|列表|过程|方式|方法|指令|日志|流水|记录|数据|文件|消息|信号|命令|任务)$/

/** 句尾是名词、前面没有谓语的分句（「参数配置」「错误提示」「SU01 指令的发送状态」）：不是结果 */
const HEAD_NOUN_RE = /(?:错误提示|提示|信息|状态|情况|结果|记录|日志|流水|界面|数据|文件|指令|消息|信号|命令|任务|参数|功能|性能|列表|内容|格式|类型|属性|字段|方式|方法|过程|原因|时间|次数|数量|名称|编号|标识|版本|配置)$/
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

/** 描述原文的公共外壳：去软换行、剥「通过（人工）」与「，验证…正确性」、去掉句末标点 */
export const shell = (t: string): string => stripClaimMarks(t).replace(/\s+/g, ' ').trim()
  .replace(/^通过人工/, '').replace(/^通过/, '')
  .replace(/[，,。；;]\s*验证[^，,。；;]*?正确性[。.；;]*/g, '')
  .replace(/[。.；;]+$/, '')
export const clausesOf = (s: string): string[] => s.split(/[，,；;]/).map(c => c.trim()).filter(c => c !== '')

/** 子项描述 → 结果要点：剥「通过人工」「验证…正确性」外壳，取「查看/检查…是否X」起的从句并去掉查看/是否/能否；
 *  描述里没有这类验证从句（整段共用、清单式、引导动词后只是名词）时返回空串，交给记录期望 */
export function claimOf(summary: string): string {
  const s = shell(summary)
  const clauses = clausesOf(s)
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

export function affirmative(text: string): string {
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
    .replace(/(^|[，,])((?:日志|流水|操作)?记录)存在(?=[^，,。；;]{2,}记录)/g, (_m, sep: string) => sep + '存在')   // 日志记录存在删除日志记录 → 存在删除日志记录
    .replace(/(?<![功性不未没无])能(给出|正确|成功|正常|完整|有效)/g, '$1')       // 软件能正确给出错误提示 → 软件正确给出错误提示（断言句）；「不能正常启动」不动
    .replace(/(?:可以|能够|可)查看到/g, '可查看')                         // 性能类行「可以查看到 CPU 使用率」→「可查看CPU使用率」（2026-12-30）
    .replace(/[？?！!]+$/, '')
    .replace(/[，,]{2,}/g, '，')
    .replace(/^[，,。.；;]+/, '')
    .replace(/[，,。.；;]+$/, '')
    .replace(/(?:并|且|以及|及|和|与)$/, ''))       // 删掉「验证…正确性」后悬空的连词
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
export const isFigureRef = (c: string): boolean => /如图|见图|下图|示图|截图|图\s*[0-9０-９一二三四五六七八九十]/.test(c)
/** 套话：只有结论词、没对象没数据（「与期望结果一致」「测试通过」「查询结果正确」），补进证明只是凑字数 */
/** 套话词表（前三个分支）：取要点与补要点共用，两处判断必须一致 */
const FILLER_SRC = '^(?:测试|实测)?(?:结果)?(?:与|和|同)(?:期望|预期)(?:结果|值)?(?:一致|相符|相同|符合|吻合|无差异|无偏差)$|^(?:测试|实测)?(?:结果)?(?:符合|满足|达到)(?:要求|预期|期望|设计|标准|规定|指标)$|^(?:测试|实测)?(?:结果)?(?:正确|正常|通过|成功|无误|无异常|未见异常|无问题|合格)$'
/** 套话：只有结论词、没对象没数据（「与期望结果一致」「测试通过」「查询结果正确」），补进证明只是凑字数 */
const BOILERPLATE_RE = new RegExp(FILLER_SRC + '|' + '^.{0,4}?(?:均|都|全部)?(?:正确|成功|正常|通过|无误|无异常|无错误|一致|相符|符合|满足|达到|完成)(?:显示|执行|响应|保存|入库|记录日志|并记录日志|并入库|并保存)?$')
/** 纯套话：只说「与期望一致 / 符合要求 / 测试通过」，没主语没对象——要点里剔掉 */
const FILLER_RE = new RegExp(FILLER_SRC)
/** 「验证…正确性」元陈述：作补充要点时不要（12-25 口径：这类话整句剥） */
const META_RE = /^验证[^，,。；;]*?(?:正确|有效|完整|一致|准确|可靠|稳定|安全|合法|合理|可行|可用)性$/

/** 合并成段的要点：按 描述 → 记录期望 → 大纲步骤 取第一份「有结果」的内容；全是操作过程时返回空串 */
export function mergedClaim(s: ProofSub): string {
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
export const THIN_LEN = 80
const MAX_EXTRA = 3
/** 单行偏薄阈值（整行字数，含子项名）与每行最多补几条 */
export const LINE_THIN = 30
export const MAX_LINE_EXTRA = 3
export const ENDING_LEN = '经过测试，符合需求'.length

/** 记录期望/实测结果 → 补充要点：逐句拆成分句，筛掉纯操作、套话、截图说明、「验证…正确性」元陈述（实测再筛掉不带数字的）；不足字数的不进 */
export function recordPoints(texts: string[], measured: boolean): string[] {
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

export const coverKey = (t: string): string => t.replace(/[\s，,。.；;、（）()]/g, '').replace(/^软件/, '')

/** 两条要点是否重复：去标点后互含；或二元组相似度 ≥0.5 且不是「同一主体 + 不同对象」的并列事实 */
export function isDuplicate(a: string, b: string): boolean {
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
export function uncovered(extra: string, pieces: string[], strict: boolean): string {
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
export function pickExtras(subs: ProofSub[], pieces: string[], absorbed: string[] = []): Array<{ sub: number; text: string }> {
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
export function mergeByPrefix(lines: string[], dedupe = true): string[] {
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

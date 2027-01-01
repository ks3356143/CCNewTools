<script setup lang="ts">
import { runWithProgress, isCancelled } from '../progress.ts'
import { ref, computed, watch, useTemplateRef, onMounted, onBeforeUnmount } from 'vue'
import { store, loadProjects, showToast, showError } from '../store.ts'
import { reportGenerate, reportPrecheck, reportEditsSettled, downloadBase64, deleteProject, openFolder } from '../api.ts'
import { dedupeByName, sameNameSiblings, type ProjectMeta } from '../types.ts'
import { stripDocx, fmtTime, pickedFile, droppedFile, checkDocx, useFold } from '../ui.ts'
import IssueList from '../components/IssueList.vue'

/** 工具四（F14 报告统计与需求符合性）第一版：单屏选输入 → 生成表38 需求符合性对照。
 *  v1 范围（用户拍板"重点是需求符合性，先做一版"）：只生成表38，其余批注位置保留原文。 */
const outlineInput = useTemplateRef<HTMLInputElement>('outlineInput')
const recordInput = useTemplateRef<HTMLInputElement>('recordInput')
const regInput = useTemplateRef<HTMLInputElement>('regInput')

/** 配对的大纲：项目库或新上传 */
const alignProject = ref<ProjectMeta | null>(null)
const alignFileName = ref('')
/** 上传的大纲 File 暂存（不能进 reactive，File 代理会丢） */
let outlineFileRef: File | null = null
/** 三个输入各自的校验错误（常驻显示在对应区块里，2026-12-29）；预检中显示所选文件名 */
const outlineErr = ref('')
const recordErr = ref('')
const regErr = ref('')
const outlineBusy = ref('')
const recordBusy = ref('')
const regBusy = ref('')
const alignReady = computed(() => alignProject.value !== null || alignFileName.value !== '')
const alignLabel = computed(() => alignProject.value?.name ?? alignFileName.value)
/** 文件名中间截断：前半段可省略，后半段（带扩展名与版本号）始终显示 */
function nameHead(n: string): string { const s = stripDocx(n); return s.length > 8 ? s.slice(0, -6) : '' }
function nameTail(n: string): string { const s = stripDocx(n); return s.length > 8 ? s.slice(-6) : s }
const outlineProjects = computed(() => dedupeByName(store.projects.filter(p => (p.sourceType ?? 'outline') === 'outline')))

/** 首轮测试记录：项目库或新上传 */
const recordPick = ref<ProjectMeta | null>(null)
// 项目删除（两击确认，2026-11-29 用户反馈"支持删除"——大纲/记录列表同款）
const delArmed = ref<string | null>(null)
let delTimer: ReturnType<typeof setTimeout> | undefined
async function removeOne(p: ProjectMeta): Promise<void> {
  if (delArmed.value !== p.id) {
    delArmed.value = p.id
    clearTimeout(delTimer)
    delTimer = setTimeout(() => (delArmed.value = null), 3000)
    return
  }
  clearTimeout(delTimer)
  delArmed.value = null
  const ok = await deleteProject(p.id).catch(() => false)
  if (!ok) {
    showError('删除失败')
    return
  }
  // 同名旧版本被去重列表藏起来了，不一并删掉的话旧版会立刻顶上来，看起来像没删掉
  const goneIds = new Set([p.id])
  for (const x of sameNameSiblings(store.projects, p)) {
    if (await deleteProject(x.id).catch(() => false)) goneIds.add(x.id)
  }
  if (alignProject.value !== null && goneIds.has(alignProject.value.id)) alignProject.value = null
  if (recordPick.value !== null && goneIds.has(recordPick.value.id)) recordPick.value = null
  // 删的正是当前结果所依据的大纲：结果与编辑都随项目没了，别让第 2 页继续对着空项目改
  for (const id of goneIds) {
    if (store.reportResult?.editKey?.startsWith(id + '-') === true) {
      store.reportResult = null
      store.reportScreen = 1
    }
  }
  showToast(goneIds.size > 1 ? `已删除项目（含 ${goneIds.size - 1} 个同名旧版本）` : '已删除项目')
  await loadProjects()
}
const recordFileName = ref('')
let recordFileRef: File | null = null
const recordReady = computed(() => recordPick.value !== null || recordFileName.value !== '')
const recordLabel = computed(() => recordPick.value?.name ?? recordFileName.value)
const recordProjects = computed(() => dedupeByName(store.projects.filter(p => p.sourceType === 'record')))
/** 配对候选与记录项目默认各列前 8 个，其余收在「展开全部」后面 */
const { shown: shownOutlines, hidden: hiddenOutlines, expanded: outlinesExpanded, toggle: toggleOutlines } = useFold(() => outlineProjects.value, 8)
const { shown: shownRecords, hidden: hiddenRecords, expanded: recordsExpanded, toggle: toggleRecords } = useFold(() => recordProjects.value, 8)

/** 回归测试记录（可选）：仅现场上传，每次生成现传 */
const regFileName = ref('')
let regFileRef: File | null = null

/** 需求描述较长时的处理（2026-11-24 用户需求；2026-11-29 加 brief 精简默认档） */
type DescModeOpt = 'brief' | 'smart' | 'clip' | 'full'
const DESC_OPTS: Array<{ v: DescModeOpt; label: string; note: string }> = [
  { v: 'brief', label: '精简（推荐）', note: '只保留约 120 字内的需求关键句——需求符合性一行说清' },
  { v: 'smart', label: '智能精简', note: '保留全部需求关键描述，处理流程等过程内容省略' },
  { v: 'clip', label: '400 字截断', note: '按段落边界截断并标记省略' },
  { v: 'full', label: '全文保留', note: '不删任何内容，表38 篇幅会明显变大' }
]
const savedDescMode = localStorage.getItem('cn-report-desc-mode')
const descMode = ref<DescModeOpt>(
  savedDescMode === 'brief' || savedDescMode === 'clip' || savedDescMode === 'full' || savedDescMode === 'smart'
    ? savedDescMode as DescModeOpt
    : 'brief'
)
function pickDescMode(v: DescModeOpt): void {
  descMode.value = v
  localStorage.setItem('cn-report-desc-mode', v)
}

/** 测评结果写法（2026-12-25）：逐子项分行 / 同骨架合并 + 相近要点聚类并成一段 */
type ProofModeOpt = 'lines' | 'merged'
const PROOF_OPTS: Array<{ v: ProofModeOpt; label: string; note: string }> = [
  { v: 'lines', label: '逐子项分行（默认）', note: '每个测试子项一行「子项名：结果要点」，逐条可核对' },
  { v: 'merged', label: '合并成段', note: '同骨架要点合并、相近要点归并，用分号连成一段话' }
]
const savedProofMode = localStorage.getItem('cn-report-proof-mode')
const proofMode = ref<ProofModeOpt>(savedProofMode === 'merged' ? 'merged' : 'lines')
function pickProofMode(v: ProofModeOpt): void {
  proofMode.value = v
  localStorage.setItem('cn-report-proof-mode', v)
}

const generating = ref(false)
const result = computed(() => store.reportResult)
/** 生成设置收成一行，点开才展开（2026-12-30 用户反馈第一页太挤） */
const setOpen = ref(false)
const shortLabel = (opts: Array<{ v: string; label: string }>, v: string): string => (opts.find(o => o.v === v)?.label ?? '').replace(/（.*）$/, '')
const descLabel = computed(() => shortLabel(DESC_OPTS, descMode.value))
const proofLabel = computed(() => shortLabel(PROOF_OPTS, proofMode.value))
/** 首轮有不通过且没传回归记录：建议上传回归记录（收进「告警与提示」折叠里，标题上留一句） */
const regBanner = computed(() => result.value !== null && result.value.stats.regCases === 0 && result.value.stats.firstFail > 0)
const issueCount = computed(() => (result.value?.issues.length ?? 0) + (regBanner.value ? 1 : 0))
const resultBox = useTemplateRef<HTMLElement>('resultBox')

function pickAlign(p: ProjectMeta): void {
  cancelTake('outline')
  alignProject.value = p
  alignFileName.value = ''
  outlineFileRef = null
  outlineErr.value = ''
}
function resetAlign(): void {
  cancelTake('outline')
  alignProject.value = null
  alignFileName.value = ''
  outlineFileRef = null
  outlineErr.value = ''
}
/** 选文件统一入口（点按钮 / 拖放共用）：格式预检 → 类型预检（服务端现有解析能力）→ 通过才落到槽位。
 *  预检不过的文件不落槽，错误常驻显示在对应区块（遗留复查：选错文件原先要到点「生成」才报错） */
type Slot = 'outline' | 'record' | 'reg'
const slotSeq: Record<Slot, number> = { outline: 0, record: 0, reg: 0 }
/** 用户改选项目库 / 重选 / 清除：作废还在预检中的文件，别让它稍后落槽盖掉后来的选择 */
function cancelTake(slot: Slot): void {
  slotSeq[slot]++
  ;(slot === 'outline' ? outlineBusy : slot === 'record' ? recordBusy : regBusy).value = ''
}
async function take(slot: Slot, f: File | null): Promise<void> {
  if (f === null) return
  const err = slot === 'outline' ? outlineErr : slot === 'record' ? recordErr : regErr
  const busy = slot === 'outline' ? outlineBusy : slot === 'record' ? recordBusy : regBusy
  const seq = ++slotSeq[slot]
  let bad = await checkDocx(f)
  if (bad === null) {
    busy.value = f.name
    bad = await reportPrecheck(f, slot === 'outline' ? 'outline' : 'record')
  }
  if (seq !== slotSeq[slot]) return // 期间又选了别的文件，本次结果作废
  busy.value = ''
  if (bad !== null) {
    err.value = bad
    return
  }
  err.value = ''
  if (slot === 'outline') {
    alignProject.value = null
    alignFileName.value = f.name
    outlineFileRef = f
  } else if (slot === 'record') {
    recordPick.value = null
    recordFileName.value = f.name
    recordFileRef = f
  } else {
    regFileName.value = f.name
    regFileRef = f
  }
}
function onOutlineFile(e: Event): void { void take('outline', pickedFile(e)) }
function onRecordFile(e: Event): void { void take('record', pickedFile(e)) }
function onRegFile(e: Event): void { void take('reg', pickedFile(e)) }
function pickRecord(p: ProjectMeta): void {
  cancelTake('record')
  recordPick.value = p
  recordFileName.value = ''
  recordFileRef = null
  recordErr.value = ''
}
function resetRecord(): void {
  cancelTake('record')
  recordPick.value = null
  recordFileName.value = ''
  recordFileRef = null
  recordErr.value = ''
}
function clearReg(): void {
  cancelTake('reg')
  regFileName.value = ''
  regFileRef = null
  regErr.value = ''
  if (regInput.value !== null) regInput.value.value = ''
}

/** 预检（识别文件）期间点了「生成报告」：记下来，识别完自动继续（2027-01-01） */
const pendingGenerate = ref(false)
watch(() => [outlineBusy.value, recordBusy.value, regBusy.value], v => {
  if (v.every(x => x === '') && pendingGenerate.value && !generating.value) void generate()
})
async function generate(): Promise<void> {
  if (generating.value) return
  if (outlineBusy.value !== '' || recordBusy.value !== '' || regBusy.value !== '') {
    pendingGenerate.value = true
    showToast('正在识别文件，识别完自动生成')
    return
  }
  pendingGenerate.value = false
  if (!alignReady.value) {
    showToast('请先选择或上传测试大纲')
    return
  }
  if (!recordReady.value) {
    showToast('请先选择或上传首轮测试记录')
    return
  }
  generating.value = true
  try {
    const r = await runWithProgress(
      // 先等第二页已发出的编辑保存全部结束，否则「改完立刻回来生成」会漏掉最后一改
      ctx => reportEditsSettled().then(() => reportGenerate({
        outline: alignProject.value !== null ? { hash: alignProject.value.hash } : { file: outlineFileRef! },
        record: recordPick.value !== null ? { hash: recordPick.value.hash } : { file: recordFileRef! },
        regFile: regFileRef,
        descMode: descMode.value,
        proofMode: proofMode.value
      }, ctx)),
      { text: '正在生成测评报告…' }
    )
    if (!r.ok) {
      showError(r.error ?? '生成失败')
      return
    }
    if (r.saveNote) showToast(r.saveNote)
    store.reportResult = r
    store.reportFilesStale = false
    await loadProjects()
    requestAnimationFrame(() => resultBox.value?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }))
  } catch (e) {
    if (isCancelled(e)) {
      showToast('已取消，本次没有生成文件')
      return
    }
    showError('生成失败：网络中断或服务未响应')
  } finally {
    generating.value = false
  }
}

function download(f: { name: string; doc?: string; path?: string }): void {
  if (f.doc) downloadBase64(f.doc, f.name)
  else showError('未收到浏览器下载数据，请到数据目录生成文件夹查找或重试')
}

/** 在文件管理器里打开产物所在文件夹（服务端只接受数据目录内的路径） */
async function reveal(path: string | undefined): Promise<void> {
  if (path === undefined || path === '') return
  try {
    const r = await openFolder(path)
    if (!r.ok) showError(r.error ?? '无法打开文件夹')
  } catch {
    showError('无法打开文件夹：服务未响应')
  }
}

// —— V2 表38 预览与人工编辑入口（编辑在第二页，行多时不挤在第一页）——
const editedCount = computed(() => result.value?.rows?.filter(r => r.edited3 || r.edited4).length ?? 0)
/** 设置在生成之后改过：预览与报告仍是旧设置，需重新生成 */
const stale = computed(() => {
  const s = result.value?.settings
  return s !== undefined && (s.descMode !== descMode.value || s.proofMode !== proofMode.value)
})
/** 生成之后换过输入：下方结果与入口卡仍是上一组输入的 */
const inputsChanged = computed(() => {
  const i = result.value?.inputs
  return i !== undefined && (i.outline !== alignLabel.value || i.record !== recordLabel.value || i.reg !== regFileName.value)
})

/** 拖放：三个输入块整块都是落点（遗留复查：报告原先只能点按钮选文件） */
const over = ref<Slot | ''>('')
const dragDepth: Record<Slot, number> = { outline: 0, record: 0, reg: 0 }
function dragEnter(slot: Slot): void {
  dragDepth[slot]++
  over.value = slot
}
function dragLeave(slot: Slot): void {
  if (--dragDepth[slot] <= 0) {
    dragDepth[slot] = 0
    if (over.value === slot) over.value = ''
  }
}
function drop(slot: Slot, e: DragEvent): void {
  dragDepth[slot] = 0
  if (over.value === slot) over.value = ''
  void take(slot, droppedFile(e))
}

/** 文件落在块外时浏览器会直接打开该文件、离开应用：整页拦掉默认行为 */
function swallow(e: DragEvent): void {
  e.preventDefault()
}
onMounted(() => {
  void loadProjects()
  window.addEventListener('dragover', swallow)
  window.addEventListener('drop', swallow)
})
onBeforeUnmount(() => {
  window.removeEventListener('dragover', swallow)
  window.removeEventListener('drop', swallow)
})
</script>

<template>
  <div class="amb-wrap">
    <div class="wrap">
    <div class="hero">
      <h1 class="amb-title">报告统计与需求符合性</h1>
      <p>配对测试大纲与测试记录，生成软件测评报告的<b>需求符合性情况对照表</b>（表38）。</p>
    </div>

    <!-- 三步输入：宽屏一行三列，窄屏竖排（2027-01-01 用户拍板） -->
    <div class="steps">
    <!-- 配对大纲 -->
    <div
      class="block req" :class="{ over: over === 'outline' }"
      @dragenter.prevent="dragEnter('outline')" @dragover.prevent @dragleave.prevent="dragLeave('outline')" @drop.prevent="drop('outline', $event)"
    >
      <div class="b-head">
        <span class="b-no">1</span>
        <span class="b-title">配对测试大纲<b class="req">*</b></span>
        <span class="b-state" :class="{ on: !!alignLabel }">{{ alignLabel ? '已就绪' : '待选' }}</span>
      </div>
      <div class="b-note">表38 的指标来源与指标两列取自大纲</div>
      <div class="b-body">
        <div class="b-picked">
          <template v-if="alignLabel">
            <v-icon size="15" color="success">mdi-check-circle</v-icon>
            <span class="b-name"><span class="b-name-h">{{ nameHead(alignLabel) }}</span><span class="b-name-t">{{ nameTail(alignLabel) }}</span></span>
            <v-btn size="x-small" variant="text" @click="resetAlign">重选</v-btn>
          </template>
          <template v-else><span class="b-empty">未选择 · 可把文件拖到这里</span></template>
        </div>
        <v-btn class="b-up" size="small" variant="tonal" color="primary" @click="outlineInput?.click()">
          <v-icon size="15" class="mr-1">mdi-upload</v-icon>上传新大纲
        </v-btn>
      </div>
      <div v-if="outlineProjects.length > 0" class="b-list">
        <button
          v-for="p in shownOutlines" :key="p.id" type="button"
          class="chip" :class="{ on: alignProject?.id === p.id }" :title="p.name"
          @click="pickAlign(p)"
        >
          <v-icon size="14">{{ alignProject?.id === p.id ? 'mdi-check-circle' : 'mdi-folder-text-outline' }}</v-icon>
          <span class="chip-name">{{ stripDocx(p.name) }}</span>
          <span class="chip-tag">大纲</span>
          <span
            class="chip-x" :class="{ armed: delArmed === p.id }"
            :title="delArmed === p.id ? '再点一次确认删除' : '删除该大纲项目'"
            @click.stop="removeOne(p)"
          >
            <v-icon size="12">{{ delArmed === p.id ? 'mdi-alert' : 'mdi-close' }}</v-icon>
          </span>
        </button>
      </div>
      <button v-if="hiddenOutlines > 0 || (outlinesExpanded && outlineProjects.length > 8)" type="button" class="u-more" @click="toggleOutlines">
        {{ outlinesExpanded ? '收起' : '展开全部 ' + outlineProjects.length + ' 个配对候选' }}
      </button>
      <div v-if="outlineBusy !== ''" class="b-busy">正在识别「{{ outlineBusy }}」…<span class="b-bar" aria-hidden="true"><i /></span></div>
      <div v-if="outlineErr !== ''" class="b-err">{{ outlineErr }}</div>
    </div>
    <!-- 首轮测试记录 -->
    <div
      class="block req" :class="{ over: over === 'record' }"
      @dragenter.prevent="dragEnter('record')" @dragover.prevent @dragleave.prevent="dragLeave('record')" @drop.prevent="drop('record', $event)"
    >
      <div class="b-head">
        <span class="b-no">2</span>
        <span class="b-title">首轮测试记录<b class="req">*</b></span>
        <span class="b-state" :class="{ on: !!recordLabel }">{{ recordLabel ? '已就绪' : '待选' }}</span>
      </div>
      <div class="b-note">只认步骤「通过与否」列判定通过</div>
      <div class="b-body">
        <div class="b-picked">
          <template v-if="recordLabel">
            <v-icon size="15" color="success">mdi-check-circle</v-icon>
            <span class="b-name"><span class="b-name-h">{{ nameHead(recordLabel) }}</span><span class="b-name-t">{{ nameTail(recordLabel) }}</span></span>
            <v-btn size="x-small" variant="text" @click="resetRecord">重选</v-btn>
          </template>
          <template v-else><span class="b-empty">未选择 · 可把文件拖到这里</span></template>
        </div>
        <v-btn class="b-up" size="small" variant="tonal" color="primary" @click="recordInput?.click()">
          <v-icon size="15" class="mr-1">mdi-upload</v-icon>上传新记录
        </v-btn>
      </div>
      <div v-if="recordProjects.length > 0" class="r-list">
        <div v-for="p in shownRecords" :key="p.id" class="r-row" :class="{ on: recordPick?.id === p.id }">
          <v-icon size="17" class="r-icon">mdi-folder-text-outline</v-icon>
          <div class="r-main">
            <div class="r-name">{{ stripDocx(p.name) }}</div>
            <div class="r-meta"><span>{{ fmtTime(p.updatedAt) }}</span><span v-if="p.stats"> · {{ p.stats.cases }} 例</span></div>
          </div>
          <div class="r-acts">
            <v-btn size="small" :variant="recordPick?.id === p.id ? 'flat' : 'tonal'" color="primary" @click="pickRecord(p)">
              {{ recordPick?.id === p.id ? '已选择' : '选择' }}
            </v-btn>
            <v-btn size="small" :variant="delArmed === p.id ? 'flat' : 'text'" color="error" @click="removeOne(p)">
              {{ delArmed === p.id ? '确认删除' : '删除' }}
            </v-btn>
          </div>
        </div>
      </div>
      <button v-if="hiddenRecords > 0 || (recordsExpanded && recordProjects.length > 8)" type="button" class="u-more" @click="toggleRecords">
        {{ recordsExpanded ? '收起' : '展开全部 ' + recordProjects.length + ' 个记录项目' }}
      </button>
      <div v-if="recordBusy !== ''" class="b-busy">正在识别「{{ recordBusy }}」…<span class="b-bar" aria-hidden="true"><i /></span></div>
      <div v-if="recordErr !== ''" class="b-err">{{ recordErr }}</div>
    </div>
    <!-- 回归测试记录（可选） -->
    <div
      class="block" :class="{ over: over === 'reg' }"
      @dragenter.prevent="dragEnter('reg')" @dragover.prevent @dragleave.prevent="dragLeave('reg')" @drop.prevent="drop('reg', $event)"
    >
      <div class="b-head">
        <span class="b-no">3</span>
        <span class="b-title">回归测试记录</span>
        <span class="b-state" :class="{ on: !!regFileName }">{{ regFileName ? '已就绪' : '可选' }}</span>
      </div>
      <div class="b-note">首轮有不通过时提供，用于核验问题是否归零</div>
      <div class="b-body">
        <div class="b-picked">
          <template v-if="regFileName">
            <v-icon size="15" color="success">mdi-check-circle</v-icon>
            <span class="b-name"><span class="b-name-h">{{ nameHead(regFileName) }}</span><span class="b-name-t">{{ nameTail(regFileName) }}</span></span>
            <v-btn size="x-small" variant="text" @click="clearReg">清除</v-btn>
          </template>
          <template v-else><span class="b-empty">未提供 · 可把文件拖到这里</span></template>
        </div>
        <v-btn class="b-up" size="small" variant="tonal" color="primary" @click="regInput?.click()">
          <v-icon size="15" class="mr-1">mdi-upload</v-icon>上传回归记录
        </v-btn>
      </div>
      <div v-if="regBusy !== ''" class="b-busy">正在识别「{{ regBusy }}」…<span class="b-bar" aria-hidden="true"><i /></span></div>
      <div v-if="regErr !== ''" class="b-err">{{ regErr }}</div>
    </div>
    </div>
    <input ref="outlineInput" id="rep-outline" type="file" accept=".docx" hidden @change="onOutlineFile" />
    <input ref="recordInput" id="rep-record" type="file" accept=".docx" hidden @change="onRecordFile" />
    <input ref="regInput" id="rep-reg" type="file" accept=".docx" hidden @change="onRegFile" />

    <!-- 生成设置（2026-12-30 用户反馈第一页太挤）：两组选项收成一行，点开才展开 -->
    <div class="block set">
      <button type="button" class="set-head" :aria-expanded="setOpen ? 'true' : 'false'" @click="setOpen = !setOpen">
        <v-icon size="16" color="primary">mdi-tune-variant</v-icon>
        <span class="set-title">生成设置</span>
        <span class="set-cur">需求描述 {{ descLabel }} · 测评结果 {{ proofLabel }}</span>
        <v-icon size="16" class="set-arrow" :class="{ open: setOpen }">mdi-chevron-down</v-icon>
      </button>
      <div v-if="setOpen" class="set-body">
        <div>
          <div class="set-label">需求描述较长时<span class="b-note">超 400 字时表38「功能性能指标」列的取舍方式</span></div>
          <div class="d-opts" role="radiogroup" aria-label="需求描述较长时的处理方式">
            <button
              v-for="o in DESC_OPTS" :key="o.v" type="button"
              class="d-opt" :class="{ on: descMode === o.v }" role="radio" :aria-checked="descMode === o.v"
              @click="pickDescMode(o.v)"
            >
              <span class="d-lbl">{{ o.label }}</span>
              <span class="d-note">{{ o.note }}</span>
            </button>
          </div>
        </div>
        <div>
          <div class="set-label">测评结果写法<span class="b-note">结论统一为「经过测试，符合需求」，两种写法只影响证明文字的呈现</span></div>
          <div class="d-opts two" role="radiogroup" aria-label="测评结果写法">
            <button
              v-for="o in PROOF_OPTS" :key="o.v" type="button"
              class="d-opt" :class="{ on: proofMode === o.v }" role="radio" :aria-checked="proofMode === o.v"
              @click="pickProofMode(o.v)"
            >
              <span class="d-lbl">{{ o.label }}</span>
              <span class="d-note">{{ o.note }}</span>
            </button>
          </div>
        </div>
      </div>
    </div>

    <div class="cta">
      <v-btn color="primary" size="large" :loading="generating" @click="generate">
        生成报告<v-icon size="17" class="ml-2">mdi-clipboard-check-outline</v-icon>
      </v-btn>
    </div>

    <template v-if="result !== null && result.ok">
      <div ref="resultBox" class="result">
        <!-- 产物与预览入口放最上面（2026-12-30 用户反馈第一页太挤）：下载与进入编辑并排 -->
        <div class="res-acts">
          <div v-if="result.rows && result.rows.length > 0" class="pv-entry">
            <div class="pv-entry-text">
              <div class="pv-title">表38 预览与人工编辑</div>
              <div class="pv-note">共 {{ result.rows.length }} 行，已人工修改 {{ editedCount }} 行 · 列3 / 列4 可改</div>
              <div v-if="result.fp" class="pv-note">功能性能展示：功能 {{ result.fp.funcs }} 项、性能指标 {{ result.fp.perfs }} 条，已写入报告（表38 之前）</div>
              <div v-if="stale" class="pv-stale">设置已变更，当前预览与报告仍是旧设置，点「生成报告」更新。</div>
              <div v-if="inputsChanged" class="pv-stale">输入已变更，下方是上一组输入的结果，点「生成报告」更新。</div>
            </div>
            <v-btn color="primary" variant="tonal" @click="store.reportScreen = 2">
              进入编辑<v-icon size="16" class="ml-1">mdi-arrow-right</v-icon>
            </v-btn>
          </div>

          <div v-for="f in result.files" :key="f.name" class="file-card">
            <v-icon size="20" color="primary">mdi-file-word</v-icon>
            <div class="f-main">
              <div class="f-name">{{ f.name }}</div>
              <div class="f-meta">{{ f.sizeKB }} KB · {{ f.path ? '已同步副本到 数据/生成/ 目录' : '可直接下载' }}</div>
              <div v-if="store.reportFilesStale" class="f-warn">这是人工修改前的版本；有改动还没导出，请到第 2 页点「按修改导出报告」。</div>
            </div>
            <span class="f-acts">
              <button v-if="f.path" type="button" class="link" @click="reveal(f.path)">打开所在文件夹</button>
              <v-btn size="small" color="primary" variant="tonal" :disabled="store.reportFilesStale" @click="download(f)">
                <v-icon size="15" class="mr-1">mdi-download</v-icon>下载
              </v-btn>
            </span>
          </div>
        </div>

        <!-- 统计数目文字展示（用户拍板"统计不仅生成文档，结果页面还要有数目文字"） -->
        <div class="stat-panel">
          <div class="stat-row">
            <div class="stat"><b>{{ result.stats.items }}</b><span>需求项（表38 行）</span></div>
            <div class="stat ok"><b>{{ result.stats.firstPass }}</b><span>首轮测试通过</span></div>
            <div class="stat ok"><b>{{ result.stats.regPass }}</b><span>回归测试通过</span></div>
            <div class="stat"><b>{{ result.stats.firstFail + result.stats.regFail }}</b><span>待回归核验</span></div>
            <div class="stat" :class="{ bad: result.stats.untested > 0 }"><b>{{ result.stats.untested }}</b><span>未测试</span></div>
          </div>
          <div class="stat-sub">
            用例口径 = 步骤行：大纲 {{ result.stats.outlineCases }} 表 / {{ result.stats.outlineSteps }} 步 ·
            首轮记录 {{ result.stats.recordCases }} 表（执行 {{ result.stats.executedSteps }} 步，不通过 {{ result.stats.failedSteps }} 步） ·
            回归记录 {{ result.stats.regCases }} 表{{ result.stats.regCases === 0 ? '（未提供）' : '' }}
          </div>
          <div v-if="result.stats.failedSteps > 0" class="stat-sub">
            问题（首轮不通过步骤行）共 {{ result.stats.failedSteps }} 个：回归归零 {{ result.stats.regZero }} 个 / 待核验 {{ result.stats.regLeft }} 个
          </div>
        </div>

        <!-- 告警与提示：默认折叠，标题上留一句关键提示（2026-12-30 用户反馈第一页太挤） -->
        <details v-if="issueCount > 0" class="fold">
          <summary class="fold-title">告警与提示（{{ issueCount }} 条）<span v-if="regBanner" class="fold-hint">首轮有不通过步骤，建议上传回归记录</span></summary>
          <!-- 需求符合性一律通过（2026-12-25 口径）：首轮有不通过步骤的项只提示上传回归记录核验，不写「未通过」 -->
          <v-alert v-if="regBanner" type="warning" variant="tonal" density="compact" class="row-alert">
            <span class="iss-text">首轮有 <b>{{ result.stats.firstFail }}</b> 个需求项存在不通过步骤——建议上传<b>回归测试记录</b>后重新生成，以核验归零情况（表38 对应行已按「经过测试，符合需求」填写）。</span>
          </v-alert>
          <IssueList :issues="result.issues" />
        </details>

        <!-- 未测试项诊断（2026-12-25 内网实测「有结果却显示未测试」、内容无法外发）：逐项列出大纲用例与记录侧候选、差在哪；默认折叠 -->
        <details v-if="result.untestedDiag && result.untestedDiag.length > 0" class="diag-panel">
          <summary class="diag-title">未测试项诊断（{{ result.untestedDiag.length }} 项）：为什么没匹配上记录</summary>
          <div v-for="d in result.untestedDiag" :key="d.no" class="diag-item">
            <div class="diag-name">表38 第 {{ d.no }} 行 · {{ d.name }}</div>
            <div class="diag-line">大纲用例：{{ d.cases.length > 0 ? d.cases.join('；') : '（大纲里该测试项没有用例行）' }}</div>
            <div v-for="(h, j) in d.hints" :key="j" class="diag-hint">{{ h }}</div>
          </div>
        </details>
      </div>
    </template>

    </div>
  </div>
</template>

<style scoped>
.wrap { position: relative; width: 100%; max-width: 1240px; margin: 0 auto; padding: 24px 24px 30px; }
.hero { text-align: left; margin-bottom: 14px; animation: rise var(--cn-dur-4) var(--cn-ease-out) both; }
.hero h1 { margin: 0; font-family: var(--cn-font-display); font-size: 24px; font-weight: 650; letter-spacing: -0.025em; color: var(--cn-fg); }
.hero p { margin: 7px 0 0; color: var(--cn-muted); font-size: 12px; line-height: 1.7; }
.hero p b { color: var(--cn-accent-text); }

.block {
  margin-top: 12px; padding: 12px 14px;
  border: 1px solid var(--cn-border); border-radius: var(--cn-r-2);
  background: var(--cn-surface);
}
/* 必选输入块：左侧 2px 满高集中色轨（直角集中色风语义色轨），可选/选项块不带 */
.block.req {
  border-color: var(--cn-accent-line);
  box-shadow: inset 2px 0 0 var(--cn-accent);
  padding-left: 16px;
}
/* 三步输入卡片：宽屏一行三列，窄屏竖排 */
.steps { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 14px; align-items: stretch; margin-top: 12px; }
.steps .block { margin-top: 0; min-width: 0; display: flex; flex-direction: column; }
.steps .b-note { margin-top: 4px; line-height: 1.6; }
.steps .b-body { flex-direction: column; align-items: stretch; gap: 8px; }
.steps .b-picked { flex: none; }
.steps .b-up { width: 100%; }
.steps .r-row { gap: 8px; }
@media (max-width: 1080px) {
  .steps { grid-template-columns: 1fr; }
  .steps .b-body { flex-direction: row; align-items: center; }
  .steps .b-up { width: auto; }
}
.b-head { display: flex; align-items: center; gap: 7px; font-size: 12.5px; font-weight: 600; color: var(--cn-fg); }
.b-no { width: 18px; height: 18px; flex: none; display: inline-flex; align-items: center; justify-content: center; border: 1px solid var(--cn-border-strong); border-radius: var(--cn-r-1); font-size: 11px; font-weight: 500; color: var(--cn-muted); }
.b-title { white-space: nowrap; }
.b-state { margin-left: auto; flex: none; padding: 1px 7px; border-radius: var(--cn-r-1); font-size: 11px; font-weight: 500; background: var(--cn-surface-soft); color: var(--cn-subtle); }
.b-state.on { background: var(--cn-success-soft); color: var(--cn-success-text); }
.b-head .req { color: var(--cn-danger); margin-left: 1px; }
.b-note { font-weight: 450; font-size: 11px; color: var(--cn-muted); }
.b-body { display: flex; align-items: center; justify-content: space-between; margin-top: 10px; gap: 10px; }
.b-picked { display: flex; align-items: center; gap: 6px; min-width: 0; flex: 1; }
.b-name { display: flex; min-width: 0; flex: 1; font-size: 12px; color: var(--cn-fg-soft); }
.b-name-h { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.b-name-t { flex: none; white-space: nowrap; }
.b-empty { font-size: 11.5px; color: var(--cn-subtle); }
.b-err { margin-top: 8px; font-size: 12px; color: var(--cn-danger); }
.b-busy { margin-top: 8px; font-size: 12px; color: var(--cn-muted); }
/* 识别文件类型时的流动条：预检要整包解析一次，大文档要等几秒 */
.b-bar { display: inline-block; position: relative; width: 120px; height: 4px; margin-left: 8px; border-radius: 2px; background: var(--cn-border); overflow: hidden; vertical-align: middle; }
.b-bar i { display: block; width: 36%; height: 100%; background: var(--cn-accent); border-radius: inherit; animation: b-flow 1.3s linear infinite; }
@keyframes b-flow { from { transform: translateX(-100%); } to { transform: translateX(280%); } }
@media (prefers-reduced-motion: reduce) { .b-bar i { animation-duration: 2.6s; } }
.block.over { border-color: var(--cn-accent); background: var(--cn-accent-soft); }

.b-list { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 10px; }
.chip {
  display: inline-flex; align-items: center; gap: 6px; max-width: 100%; padding: 4px 9px;
  border: 1px solid var(--cn-border); border-radius: var(--cn-r-1); background: var(--cn-surface);
  color: var(--cn-muted); font-size: 11.5px; cursor: pointer; text-align: left;
  transition: border-color var(--cn-dur-1) var(--cn-ease-out), color var(--cn-dur-1) var(--cn-ease-out);
}
.chip:hover { border-color: var(--cn-accent-line); }
.chip.on { border-color: var(--cn-accent); color: var(--cn-accent-text); }
.chip-name { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.chip-tag { flex: none; font-size: 10px; padding: 0 5px; border-radius: var(--cn-r-1); background: var(--cn-accent-soft); color: var(--cn-accent-text); }

/* 需求描述较长时：四选项分段选择（选中 = 集中色轨 + 浅底） */
.d-opts { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; margin-top: 10px; }
.d-opts.two { grid-template-columns: repeat(2, 1fr); }
@media (max-width: 860px) { .d-opts { grid-template-columns: repeat(2, 1fr); } }
.d-opt {
  text-align: left; cursor: pointer;
  padding: 10px 12px 10px 14px;
  border: 1px solid var(--cn-border); border-radius: var(--cn-r-2);
  background: var(--cn-surface-soft);
  transition: border-color var(--cn-dur-2) var(--cn-ease-out), background-color var(--cn-dur-2) var(--cn-ease-out), box-shadow var(--cn-dur-2) var(--cn-ease-out);
}
.d-opt:hover { border-color: var(--cn-accent-line); background: var(--cn-surface); }
.d-opt.on {
  border-color: var(--cn-accent); background: var(--cn-accent-soft);
  box-shadow: inset 2px 0 0 var(--cn-accent);
}
.d-lbl { display: block; font-size: 12.5px; font-weight: 650; color: var(--cn-fg); }
.d-opt.on .d-lbl { color: var(--cn-accent-strong); }
.d-note { display: block; margin-top: 3px; font-size: 11px; line-height: 1.6; color: var(--cn-muted); }
.d-opt:focus-visible { outline: 2px solid var(--cn-accent); outline-offset: 2px; }

.set { padding: 0; }
.set-head {
  display: flex; align-items: center; gap: 8px; width: 100%; padding: 10px 14px;
  border: 0; background: none; font: inherit; text-align: left; cursor: pointer; color: var(--cn-fg);
}
.set-head:focus-visible { outline: 2px solid var(--cn-accent); outline-offset: -2px; }
.set-title { font-size: 12.5px; font-weight: 600; }
.set-cur { font-size: 11.5px; color: var(--cn-muted); }
.set-arrow { margin-left: auto; color: var(--cn-subtle); transition: transform var(--cn-dur-2) var(--cn-ease-out); }
.set-arrow.open { transform: rotate(180deg); }
.set-body { display: flex; flex-direction: column; gap: 12px; padding: 2px 14px 14px; }
.set-label { font-size: 12px; font-weight: 600; color: var(--cn-fg); }
.set-label .b-note { margin-left: 8px; }

.r-list { margin-top: 10px; border: 1px solid var(--cn-border); border-radius: var(--cn-r-3); background: var(--cn-surface); overflow: hidden; }
.r-row { display: flex; align-items: center; gap: 10px; padding: 8px 12px; transition: background var(--cn-dur-1) var(--cn-ease-out); }
.r-row + .r-row { border-top: 1px solid var(--cn-border); }
.r-row:hover { background: var(--cn-surface-soft); }
.r-row.on { background: var(--cn-accent-soft); }
.r-icon { color: var(--cn-accent); flex: none; }
.r-main { flex: 1; min-width: 0; }
.r-name { font-size: 12.5px; font-weight: 600; color: var(--cn-fg); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.r-meta { margin-top: 2px; font-size: 11px; color: var(--cn-subtle); font-variant-numeric: tabular-nums; }

.cta { display: flex; justify-content: flex-start; margin-top: 18px; }
.result { margin-top: 14px; display: flex; flex-direction: column; gap: 10px; }

/* 统计数目面板：数字为主体的文字展示 */
.stat-panel { border: 1px solid var(--cn-border); border-radius: var(--cn-r-3); background: var(--cn-surface); padding: 14px 16px; }
.stat-row { display: flex; flex-wrap: wrap; gap: 10px 26px; }
.stat b {
  display: block; font-family: var(--cn-font-mono); font-size: 26px; font-weight: 650; line-height: 1.15;
  color: var(--cn-fg); font-variant-numeric: tabular-nums;
}
.stat span { display: block; margin-top: 2px; font-size: 11px; color: var(--cn-muted); }
.stat.ok b { color: var(--cn-success, #2e7d32); }
.stat.bad b { color: var(--cn-danger); }
.stat-sub { margin-top: 10px; font-size: 11.5px; color: var(--cn-subtle); border-top: 1px solid var(--cn-border); padding-top: 9px; }

.res-acts { display: grid; grid-template-columns: repeat(auto-fit, minmax(320px, 1fr)); gap: 10px; }

.row-alert { font-size: 12.5px; margin-top: 8px; }
.fold { border: 1px solid var(--cn-border); border-radius: var(--cn-r-3); background: var(--cn-surface); padding: 10px 16px; }
.fold-title { cursor: pointer; font-size: 13px; font-weight: 600; color: var(--cn-fg); }
.fold-hint { margin-left: 10px; font-size: 11.5px; font-weight: 450; color: var(--cn-warning-text); }
.iss-text { flex: 1; text-align: left; }
.diag-panel { border: 1px solid var(--cn-border); border-radius: var(--cn-r-3); background: var(--cn-surface); padding: 10px 16px; }
.diag-title { cursor: pointer; font-size: 13px; font-weight: 600; color: var(--cn-fg); }
.diag-item { margin-top: 10px; padding-top: 8px; border-top: 1px solid var(--cn-border); }
.diag-name { font-size: 13px; font-weight: 600; color: var(--cn-fg); }
.diag-line { font-size: 12px; line-height: 1.7; color: var(--cn-muted); word-break: break-all; }
.diag-hint { font-size: 12px; line-height: 1.7; color: var(--cn-fg); word-break: break-all; }

.file-card {
  display: flex; align-items: center; gap: 12px; padding: 12px 14px;
  border: 1px solid var(--cn-border); border-radius: var(--cn-r-3); background: var(--cn-surface);
}
.f-main { flex: 1; min-width: 0; }
.f-name { font-size: 13px; font-weight: 650; color: var(--cn-fg); }
.f-meta { margin-top: 2px; font-size: 11px; color: var(--cn-subtle); font-variant-numeric: tabular-nums; }
.f-warn { margin-top: 3px; font-size: 11.5px; color: var(--cn-warning-text); }
.f-acts { display: inline-flex; align-items: center; gap: 10px; flex: none; }
.link {
  border: 0; background: none; padding: 4px 2px; min-height: 24px;
  color: var(--cn-accent-text); font: inherit; font-size: 11.5px; cursor: pointer;
}
.link:hover { text-decoration: underline; text-underline-offset: 3px; }

/* 表38 预览与人工编辑入口（V2，编辑在第二页） */
.pv-entry {
  display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 12px 16px;
  border: 1px solid var(--cn-border); border-radius: var(--cn-r-3); background: var(--cn-surface);
}
.pv-entry-text { min-width: 0; }
.pv-title { font-size: 13px; font-weight: 650; color: var(--cn-fg); }
.pv-note { margin-top: 2px; font-size: 11.5px; color: var(--cn-muted); }
.pv-stale { margin-top: 4px; font-size: 12px; color: var(--cn-warning-text); }

@keyframes rise {
  from { opacity: 0; transform: translateY(14px); }
  to { opacity: 1; transform: translateY(0); }
}
@media (prefers-reduced-motion: reduce) {
  .hero { animation: none; }
}

.chip-x {
  display: inline-grid; place-items: center; flex: none;
  width: 18px; height: 18px; margin-left: 2px; margin-right: -3px;
  border-radius: var(--cn-r-1); color: var(--cn-subtle);
  transition: color var(--cn-dur-1) var(--cn-ease-out), background var(--cn-dur-1) var(--cn-ease-out);
}
.chip-x:hover { color: var(--cn-danger); background: var(--cn-surface-soft); }
.chip-x.armed { color: #fff; background: var(--cn-danger); }
.r-acts { display: flex; align-items: center; gap: 4px; flex: none; }
</style>

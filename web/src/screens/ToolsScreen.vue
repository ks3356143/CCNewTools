<script setup lang="ts">
import { runWithProgress } from '../progress.ts'
import { ref, computed, reactive, onMounted, onBeforeUnmount, nextTick, watch } from 'vue'
import { store, showToast, scheduleSettingsSave, type ToolsTabKey } from '../store.ts'
import { toolsConvert, toolsCells, toolsCheckup, toolsCleanup, toolsStats, downloadBase64, base64KB, type CheckupKind, type CheckupReport, type DocStats, type StatsCountBlock, type StatsRound } from '../api.ts'
import ParamsCard from '../components/ParamsCard.vue'
import type { Issue } from '../types.ts'

/** 小工具集合（15-小工具集合）：七个一次性工具，单屏七 tab，无状态 */
type TabKey = ToolsTabKey

const TABS: Array<{ key: TabKey; label: string; icon: string; hint: string }> = [
  { key: 'spec2rec', label: '说明 → 记录', icon: 'mdi-file-document-arrow-right', hint: '把测试说明转成待填写的测试记录（执行列留空）' },
  { key: 'rec2spec', label: '记录 → 说明', icon: 'mdi-file-compare', hint: '把测试记录反向生成测试说明（含用例清单与需求追踪表）' },
  { key: 'cells', label: '单元格填充 / 清空', icon: 'mdi-table-edit', hint: '按单元格标题定位右侧格，批量写入或清空' },
  { key: 'extract', label: '提取右侧内容', icon: 'mdi-table-search', hint: '按单元格标题把右侧内容汇总成表，可复制贴进 Word' },
  { key: 'checkup', label: '记录交付体检', icon: 'mdi-clipboard-check', hint: '检查测试记录交付前的必填项：执行列、人员时间、编号追踪、问题单' },
  { key: 'cleanup', label: '外发清理', icon: 'mdi-broom', hint: '接受全部修订、清空批注、清文档属性，外发或归档前一键清干净' },
  { key: 'stats', label: '测试项与用例统计', icon: 'mdi-counter', hint: '数测试项与用例：全部 / 剔除静态类型 / 各类型，用例另有步骤行口径' }
]

const KINDS: CheckupKind[] = ['exec', 'people', 'id', 'problem']
const KIND_LABEL: Record<CheckupKind, string> = {
  exec: '执行列未填',
  people: '人员时间未填',
  id: '编号与追踪',
  problem: '未通过无问题单'
}

const tab = ref<TabKey>(store.toolsTab)
const curHint = computed(() => TABS.find(t => t.key === tab.value)?.hint ?? '')

/** 页签轨与指示器：页签按内容自适应宽度（不再等分），指示器位置/宽度实测选中项后弹簧滑过去 */
const rail = ref<HTMLElement | null>(null)
const tabEls: Array<HTMLElement | null> = []
const ind = reactive({ x: 0, w: 0 })

function setTabEl(el: unknown, i: number): void {
  tabEls[i] = (el as HTMLElement | null) ?? null
}

/** 只更新指示器几何（ResizeObserver、换页签都调它） */
function measure(): void {
  const el = tabEls[TABS.findIndex(t => t.key === tab.value)]
  if (el === null || el === undefined) return
  ind.x = el.offsetLeft
  ind.w = el.offsetWidth
}

/** 把选中页签滚进可视区：只在换页签与首次挂载时调，避免尺寸变化时和用户手动滚动打架 */
function reveal(): void {
  const el = tabEls[TABS.findIndex(t => t.key === tab.value)]
  const r = rail.value
  if (el === null || el === undefined || r === null) return
  if (el.offsetLeft < r.scrollLeft) {
    r.scrollLeft = el.offsetLeft - 8
  } else if (el.offsetLeft + el.offsetWidth > r.scrollLeft + r.clientWidth) {
    r.scrollLeft = el.offsetLeft + el.offsetWidth - r.clientWidth + 8
  }
}

/** 左右方向键切换页签（roving tabindex）：切换后把焦点放到新页签上 */
function moveTab(dir: number): void {
  const i = TABS.findIndex(t => t.key === tab.value)
  const j = (i + dir + TABS.length) % TABS.length
  switchTab(TABS[j].key)
  void nextTick(() => tabEls[j]?.focus())
}

let ro: ResizeObserver | undefined
let disposed = false
onMounted(() => {
  void nextTick(() => {
    if (disposed) return
    measure()
    reveal()
    if (rail.value === null || typeof ResizeObserver === 'undefined') return
    ro = new ResizeObserver(() => { measure() })
    ro.observe(rail.value)
    for (const el of tabEls) if (el !== null && el !== undefined) ro.observe(el)
  })
})
onBeforeUnmount(() => {
  disposed = true
  ro?.disconnect()
})
watch(tab, () => { void nextTick(() => { measure(); reveal() }) })

const fileInput = ref<HTMLInputElement | null>(null)
const file = ref<File | null>(null)
const fileName = ref('')
const dragging = ref(false)
const busy = ref(false)
const elapsed = ref(0)
let elapsedTimer: ReturnType<typeof setInterval> | undefined
const error = ref<string | null>(null)
const result = ref<{ name: string; doc?: string; path?: string; sizeKB: string } | null>(null)
const stats = ref<{ cases: number; steps: number } | null>(null)
const issues = ref<Issue[]>([])
const cellsNote = ref('')

const label = ref('')
const value = ref('')
const limit = ref('')
const labels = ref<string[]>(['', '', ''])
const rows = ref<string[][]>([])
const tableCount = ref(0)
const usedLabels = computed(() => labels.value.map(s => s.trim()).filter(s => s !== ''))

const report = ref<CheckupReport | null>(null)
const filter = ref<'all' | CheckupKind>('all')
const cleanupOpts = reactive({ acceptRevisions: true, clearComments: true, clearProps: true })
const cleanupNote = ref('')
const docStats = ref<DocStats | null>(null)
const round = ref<StatsRound>('first')
/** 统计结果按块渲染：测试项（仅大纲）+ 两种用例口径 */
const statBlocks = computed<Array<{ kind: string; title: string; block: StatsCountBlock }>>(() => {
  const s = docStats.value
  if (s === null) return []
  const out: Array<{ kind: string; title: string; block: StatsCountBlock }> = []
  if (s.items !== null) out.push({ kind: 'items', title: '测试项', block: s.items })
  out.push({ kind: 'cases', title: '用例 · 表格口径（一张用例表算 1 个）', block: s.cases })
  out.push({ kind: 'steps', title: '用例 · 步骤行口径（一步骤行算 1 个）', block: s.stepCases })
  return out
})
const shownProblems = computed(() => {
  const r = report.value
  if (r === null) return []
  return filter.value === 'all' ? r.problems : r.problems.filter(p => p.kind === filter.value)
})

function resetOutput(): void {
  error.value = null
  result.value = null
  stats.value = null
  issues.value = []
  cellsNote.value = ''
  rows.value = []
  tableCount.value = 0
  report.value = null
  filter.value = 'all'
  cleanupNote.value = ''
  docStats.value = null
}

function switchTab(k: TabKey): void {
  if (tab.value === k) return
  tab.value = k
  // 换工具即清空已选文件：五个工具吃的文档不同，留着容易把说明当记录转换
  file.value = null
  fileName.value = ''
  resetOutput()
}

function pick(): void {
  fileInput.value?.click()
}

function onFile(e: Event): void {
  const el = e.target as HTMLInputElement
  const f = el.files?.[0] ?? null
  // 同一文件可重复选择：value 不清空时浏览器不再派发 change（2026-11-16 内网实测坑）
  el.value = ''
  if (f === null) return
  file.value = f
  fileName.value = f.name
  resetOutput()
}

function onDrop(e: DragEvent): void {
  dragging.value = false
  const f = e.dataTransfer?.files?.[0] ?? null
  if (f === null) return
  file.value = f
  fileName.value = f.name
  resetOutput()
}

function needFile(): File | null {
  if (file.value === null) {
    error.value = '请先选择 .docx 文档'
    return null
  }
  return file.value
}

const BUSY_TEXT: Record<TabKey, string> = {
  spec2rec: '正在转换：说明 → 记录…',
  rec2spec: '正在转换：记录 → 说明…',
  cells: '正在处理单元格…',
  extract: '正在提取内容…',
  checkup: '正在体检测试记录…',
  cleanup: '正在清理文档…',
  stats: '正在统计…'
}

async function run(fn: () => Promise<void>): Promise<void> {
  busy.value = true
  error.value = null
  elapsed.value = 0
  elapsedTimer = setInterval(() => { elapsed.value += 1 }, 1000)
  try {
    await runWithProgress(fn, { text: BUSY_TEXT[tab.value] })
  } catch {
    error.value = '请求失败：服务未响应或文件过大，请确认黑色服务窗口仍在运行'
  } finally {
    if (elapsedTimer !== undefined) {
      clearInterval(elapsedTimer)
      elapsedTimer = undefined
    }
    busy.value = false
  }
}

/** 请求在途时切了 tab → 丢弃过期响应，避免结果写到另一个工具的面板上 */
function stale(myTab: TabKey): boolean {
  if (tab.value === myTab) return false
  showToast('已切换工具，本次结果未显示')
  return true
}

async function convert(): Promise<void> {
  const f = needFile()
  if (f === null) return
  if (tab.value === 'spec2rec' && (store.params.tester.trim() === '' || store.params.monitor.trim() === '')) {
    error.value = '请先填写测试人员与监测人员'
    return
  }
  const myTab = tab.value
  await run(async () => {
    const r = await toolsConvert(myTab === 'spec2rec' ? 'spec2rec' : 'rec2spec', f, store.params)
    if (stale(myTab)) return
    if (!r.ok || (r.doc === undefined && r.path === undefined)) {
      error.value = r.error ?? '转换失败'
      return
    }
    result.value = {
      name: r.name ?? '转换结果.docx',
      doc: r.doc,
      path: r.path,
      sizeKB: r.doc !== undefined ? base64KB(r.doc) : (r.sizeKB ?? '')
    }
    stats.value = r.stats ?? null
    issues.value = r.issues ?? []
  })
}

async function fill(): Promise<void> {
  const f = needFile()
  if (f === null) return
  if (label.value.trim() === '') {
    error.value = '请填写单元格标题'
    return
  }
  if (value.value.trim() === '') {
    error.value = '填充内容为空相当于清空，请改用「清空」'
    return
  }
  const myTab = tab.value
  await run(async () => {
    const r = await toolsCells('fill', f, { label: label.value.trim(), value: value.value, limit: limit.value.trim() })
    if (stale(myTab)) return
    if (!r.ok || (r.doc === undefined && r.path === undefined)) {
      error.value = r.error ?? '填充失败'
      return
    }
    result.value = {
      name: '已填充-' + fileName.value,
      doc: r.doc,
      path: r.path,
      sizeKB: r.doc !== undefined ? base64KB(r.doc) : (r.sizeKB ?? '')
    }
    cellsNote.value = `命中 ${r.hit ?? 0} 张表，写入 ${r.filled ?? 0} 格`
  })
}

async function clear(): Promise<void> {
  const f = needFile()
  if (f === null) return
  if (label.value.trim() === '') {
    error.value = '请填写单元格标题'
    return
  }
  const myTab = tab.value
  await run(async () => {
    const r = await toolsCells('clear', f, { label: label.value.trim() })
    if (stale(myTab)) return
    if (!r.ok || (r.doc === undefined && r.path === undefined)) {
      error.value = r.error ?? '清空失败'
      return
    }
    result.value = {
      name: '已清空-' + fileName.value,
      doc: r.doc,
      path: r.path,
      sizeKB: r.doc !== undefined ? base64KB(r.doc) : (r.sizeKB ?? '')
    }
    cellsNote.value = `命中 ${r.hit ?? 0} 张表，清空 ${r.cleared ?? 0} 格`
  })
}

async function extract(): Promise<void> {
  const f = needFile()
  if (f === null) return
  if (usedLabels.value.length === 0) {
    error.value = '请至少填写一个要提取的单元格标题'
    return
  }
  const myTab = tab.value
  await run(async () => {
    const r = await toolsCells('extract', f, { labels: JSON.stringify(usedLabels.value) })
    if (stale(myTab)) return
    if (!r.ok) {
      error.value = r.error ?? '提取失败'
      return
    }
    rows.value = r.rows ?? []
    tableCount.value = r.tableCount ?? 0
  })
}

/** 复制预览表：text/html（Word 直贴成表格）+ text/plain 制表符兜底 */
async function copyRows(): Promise<void> {
  const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  const st = 'border:1px solid #7f7f7f;padding:4px 6px;vertical-align:middle'
  let html = '<table border="1" cellspacing="0" style="border-collapse:collapse;font-family:宋体;font-size:10.5pt"><thead><tr>'
  html += usedLabels.value.map(h => `<th style="${st};background:#f2f2f2;font-family:黑体">${esc(h)}</th>`).join('')
  html += '</tr></thead><tbody>'
  const tsv: string[] = [usedLabels.value.join('\t')]
  for (const r of rows.value) {
    html += '<tr>' + r.map(c => `<td style="${st}">${esc(c)}</td>`).join('') + '</tr>'
    tsv.push(r.join('\t'))
  }
  html += '</tbody></table>'
  try {
    await navigator.clipboard.write([
      new ClipboardItem({
        'text/html': new Blob([html], { type: 'text/html' }),
        'text/plain': new Blob([tsv.join('\r\n')], { type: 'text/plain' })
      })
    ])
    showToast('已复制到剪贴板，可直接粘贴进 Word')
  } catch {
    try {
      await navigator.clipboard.writeText(tsv.join('\r\n'))
      showToast('已复制为文本表格（制表符分隔）')
    } catch {
      showToast('复制失败：请检查浏览器剪贴板权限')
    }
  }
}

async function checkup(): Promise<void> {
  const f = needFile()
  if (f === null) return
  const myTab = tab.value
  await run(async () => {
    const r = await toolsCheckup(f)
    if (stale(myTab)) return
    if (!r.ok || r.report === undefined) {
      error.value = r.error ?? '体检失败'
      return
    }
    report.value = r.report
    issues.value = r.issues ?? []
  })
}

/** 复制问题清单：text/html（Word 直贴成表格）+ text/plain 制表符兜底 */
async function copyProblems(): Promise<void> {
  const list = shownProblems.value
  if (list.length === 0) return
  const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  const st = 'border:1px solid #7f7f7f;padding:4px 6px;vertical-align:middle'
  const heads = ['类别', '级别', '用例标识', '用例名称', '位置', '说明']
  let html = '<table border="1" cellspacing="0" style="border-collapse:collapse;font-family:宋体;font-size:10.5pt"><thead><tr>'
  html += heads.map(h => `<th style="${st};background:#f2f2f2;font-family:黑体">${esc(h)}</th>`).join('')
  html += '</tr></thead><tbody>'
  const tsv: string[] = [heads.join('\t')]
  for (const p of list) {
    const cells = [KIND_LABEL[p.kind], p.level === 'error' ? '报错' : '提示', p.caseId, p.caseName, p.where, p.detail]
    html += '<tr>' + cells.map(c => `<td style="${st}">${esc(c)}</td>`).join('') + '</tr>'
    tsv.push(cells.join('\t'))
  }
  html += '</tbody></table>'
  try {
    await navigator.clipboard.write([
      new ClipboardItem({
        'text/html': new Blob([html], { type: 'text/html' }),
        'text/plain': new Blob([tsv.join('\r\n')], { type: 'text/plain' })
      })
    ])
    showToast('已复制到剪贴板，可直接粘贴进 Word')
  } catch {
    try {
      await navigator.clipboard.writeText(tsv.join('\r\n'))
      showToast('已复制为文本表格（制表符分隔）')
    } catch {
      showToast('复制失败：请检查浏览器剪贴板权限')
    }
  }
}

async function cleanup(): Promise<void> {
  const f = needFile()
  if (f === null) return
  if (!cleanupOpts.acceptRevisions && !cleanupOpts.clearComments && !cleanupOpts.clearProps) {
    error.value = '请至少勾选一项清理内容'
    return
  }
  const myTab = tab.value
  await run(async () => {
    const r = await toolsCleanup(f, { ...cleanupOpts })
    if (stale(myTab)) return
    if (!r.ok || (r.doc === undefined && r.path === undefined)) {
      error.value = r.error ?? '清理失败'
      return
    }
    result.value = {
      name: r.name ?? '已清理.docx',
      doc: r.doc,
      path: r.path,
      sizeKB: r.doc !== undefined ? base64KB(r.doc) : (r.sizeKB ?? '')
    }
    const s = r.stats
    cleanupNote.value = s === undefined
      ? ''
      : `修订 ${s.revisions} 处 · 批注 ${s.comments} 条 · 属性 ${s.props} 项` + (s.cellMarks > 0 ? ` · 单元格标记 ${s.cellMarks} 处需人工确认` : '')
    issues.value = r.issues ?? []
  })
}

function download(): void {
  const r = result.value
  if (r !== null && r.doc !== undefined) downloadBase64(r.doc, r.name)
}

async function countStats(): Promise<void> {
  const f = needFile()
  if (f === null) return
  const myTab = tab.value
  await run(async () => {
    const r = await toolsStats(f, round.value)
    if (stale(myTab)) return
    if (!r.ok || r.stats === undefined) {
      error.value = r.error ?? '统计失败'
      return
    }
    docStats.value = r.stats
    issues.value = r.issues ?? []
  })
}

/** 换轮次：已有结果就按新轮次重算（文件还在内存里，不用重新上传） */
function setRound(r: StatsRound): void {
  if (round.value === r) return
  round.value = r
  if (file.value !== null && docStats.value !== null) void countStats()
}
</script>

<template>
  <div class="wrap">
    <header class="head">
      <div class="kicker">TOOLS · 一次性处理</div>
      <h1 class="title">小工具集合</h1>
      <p class="sub">说明与记录互转、单元格批量填充 / 清空、按标题提取内容、记录交付体检、外发清理、测试项与用例统计。上传即处理，不进项目库。</p>
    </header>

    <nav ref="rail" class="tabs" role="tablist">
      <span
        class="tab-ind" aria-hidden="true"
        :style="{ transform: 'translateX(' + ind.x + 'px)', width: ind.w + 'px' }"
      />
      <button
        v-for="(t, i) in TABS" :key="t.key"
        :ref="(el) => setTabEl(el, i)"
        type="button" role="tab"
        class="tab" :class="{ on: tab === t.key }"
        :aria-selected="tab === t.key"
        :tabindex="tab === t.key ? 0 : -1"
        @keydown.left.prevent="moveTab(-1)" @keydown.right.prevent="moveTab(1)"
        @click="switchTab(t.key)"
      >
        <v-icon size="16" class="tab-icon">{{ t.icon }}</v-icon>
        <span class="tab-label">{{ t.label }}</span>
      </button>
    </nav>
    <p class="hint">{{ curHint }}</p>

    <div
      class="drop" :class="{ over: dragging }"
      role="button" tabindex="0"
      @click="pick" @keydown.enter="pick"
      @dragover.prevent="dragging = true" @dragleave="dragging = false" @drop.prevent="onDrop"
    >
      <div class="drop-row">
        <div class="upload-icon" :class="{ ok: file !== null }">
          <v-icon size="22">{{ file === null ? 'mdi-cloud-upload' : 'mdi-check' }}</v-icon>
        </div>
        <div class="drop-copy">
          <h3>{{ file === null ? '拖入文件，或点击选择' : '已选择文件' }}</h3>
          <p>{{ file === null ? '支持 .docx 格式 · 文件仅在本机处理，不上传网络' : fileName }}</p>
        </div>
        <span class="file-type">.DOCX</span>
      </div>
    </div>
    <input ref="fileInput" type="file" accept=".docx" hidden @change="onFile" />

    <!-- 说明 ↔ 记录 -->
    <Transition name="tabpanel" mode="out-in" :duration="{ enter: 220, leave: 140 }">
    <section v-if="tab === 'spec2rec' || tab === 'rec2spec'" key="convert" class="panel">
      <ParamsCard v-if="tab === 'spec2rec'" headless />
      <div v-else class="fields">
        <div class="field">
          <div class="field-label">软件配置项名称</div>
          <v-text-field
            v-model="store.params.configName" placeholder="如：XX星指令生成与发控软件配置项"
            variant="solo-filled" flat density="compact" hide-details class="param-input"
            @update:model-value="scheduleSettingsSave()"
          />
        </div>
        <div class="field">
          <div class="field-label">设计人员</div>
          <v-text-field
            v-model="store.params.designer" variant="solo-filled" flat density="compact" hide-details
            class="param-input" @update:model-value="scheduleSettingsSave()"
          />
        </div>
      </div>
      <div class="actions">
        <v-btn color="primary" :loading="busy" @click="convert">
          {{ tab === 'spec2rec' ? '生成测试记录' : '生成测试说明' }}
        </v-btn>
        <span v-if="busy" class="elapsed">已用时 {{ elapsed }} 秒</span>
      </div>
      <p class="note">上千用例的文档转换可能需要 1 分钟左右，期间请勿关闭黑色服务窗口。</p>
    </section>

    <!-- 单元格填充 / 清空 -->
    <section v-else-if="tab === 'cells'" key="cells" class="panel">
      <div class="fields">
        <div class="field">
          <div class="field-label">单元格标题 <span class="req">*</span></div>
          <v-text-field v-model="label" placeholder="如：设计人员" variant="solo-filled" flat density="compact" hide-details class="param-input" />
        </div>
        <div class="field">
          <div class="field-label">填充内容</div>
          <v-text-field v-model="value" placeholder="要写入右侧空格的内容" variant="solo-filled" flat density="compact" hide-details class="param-input" />
        </div>
        <div class="field">
          <div class="field-label">填充数量（可选）</div>
          <v-text-field v-model="limit" placeholder="默认全部表" variant="solo-filled" flat density="compact" hide-details class="param-input" />
        </div>
      </div>
      <p class="note">定位规则：找到文本等于标题的格，取其右侧第一个非同名格，每张表只处理第一处。填充只写空格，不覆盖已有内容。</p>
      <div class="actions">
        <v-btn color="primary" :loading="busy" @click="fill">填充</v-btn>
        <v-btn variant="outlined" :loading="busy" @click="clear">清空</v-btn>
      </div>
    </section>

    <!-- 记录交付体检 -->
    <section v-else-if="tab === 'checkup'" key="checkup" class="panel">
      <p class="note">只查测试记录，四类：执行列（实测结果 / 通过与否 / 执行状态）、人员时间（测试时间 / 测试人员 / 监测人员）、编号与追踪、未通过但没填问题单。只判填没填与格式，不判内容对错，不修改文档。</p>
      <div class="actions">
        <v-btn color="primary" :loading="busy" @click="checkup">开始体检</v-btn>
        <v-btn v-if="shownProblems.length > 0" variant="outlined" @click="copyProblems">复制问题清单</v-btn>
      </div>
      <div v-if="report !== null" class="check">
        <div class="verdict" :class="report.passed ? 'ok' : 'bad'">
          <v-icon size="18">{{ report.passed ? 'mdi-check-circle' : 'mdi-alert-circle' }}</v-icon>
          <span>{{ report.passed ? '未发现必须整改的问题' : '存在必须整改的问题' }}</span>
          <span class="verdict-meta">{{ report.cases }} 例 / {{ report.steps }} 步 · 问题 {{ report.problems.length }} 条</span>
        </div>
        <div class="chips">
          <button class="chip" :class="{ on: filter === 'all' }" @click="filter = 'all'">全部 {{ report.problems.length }}</button>
          <button v-for="k in KINDS" :key="k" class="chip" :class="{ on: filter === k }" @click="filter = k">
            {{ KIND_LABEL[k] }} {{ report.counts[k] }}
          </button>
        </div>
        <div v-if="shownProblems.length > 0" class="preview">
          <table>
            <thead>
              <tr><th>类别</th><th>级别</th><th>用例标识</th><th>用例名称</th><th>位置</th><th>说明</th></tr>
            </thead>
            <tbody>
              <tr v-for="(p, pi) in shownProblems" :key="pi">
                <td>{{ KIND_LABEL[p.kind] }}</td>
                <td><span class="lv" :class="p.level">{{ p.level === 'error' ? '报错' : '提示' }}</span></td>
                <td>{{ p.caseId }}</td>
                <td>{{ p.caseName }}</td>
                <td>{{ p.where }}</td>
                <td>{{ p.detail }}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <p v-else class="note">当前筛选下没有问题。</p>
      </div>
    </section>

    <!-- 外发清理 -->
    <section v-else-if="tab === 'cleanup'" key="cleanup" class="panel">
      <div class="checks">
        <v-checkbox v-model="cleanupOpts.acceptRevisions" label="接受全部修订" density="compact" hide-details />
        <v-checkbox v-model="cleanupOpts.clearComments" label="清空批注" density="compact" hide-details />
        <v-checkbox v-model="cleanupOpts.clearProps" label="清文档属性" density="compact" hide-details />
      </div>
      <p class="note">接受修订：插入保留、删除丢弃、格式变更只留最终结果、行删除整行移除；单元格插入/删除修订只剥标记、不动表格结构（会点名需人工确认）。清属性：作者、最后修改者、修订次数、公司、管理者；标题与主题保留。除被清理的内容外，其余正文逐字节不变。</p>
      <div class="actions">
        <v-btn color="primary" :loading="busy" @click="cleanup">开始清理</v-btn>
      </div>
    </section>

    <!-- 测试项与用例统计 -->
    <section v-else-if="tab === 'stats'" key="stats" class="panel">
      <p class="note">只读统计，不改文档、不落盘。测试大纲给「测试项 + 用例」两组，说明 / 记录只给用例一组；每组都是全部 / 剔除静态类型 / 各类型三档，用例另有「一步骤行算 1 个」的口径。</p>
      <div class="rounds">
        <button class="round" :class="{ on: round === 'first' }" @click="setRound('first')">首轮</button>
        <button class="round" :class="{ on: round === 'regress' }" @click="setRound('regress')">回归</button>
      </div>
      <div class="actions">
        <v-btn color="primary" :loading="busy" @click="countStats">开始统计</v-btn>
      </div>
      <div v-if="docStats !== null" class="stats" :data-kind="docStats.kind">
        <div class="stats-head">
          识别为 {{ docStats.kind === 'outline' ? '测试大纲' : '说明 / 记录' }} · {{ docStats.round === 'regress' ? '回归（第二轮）' : '首轮（第一轮）' }}
        </div>
        <div v-for="b in statBlocks" :key="b.kind" class="stats-block" :data-kind="b.kind">
          <div class="stats-title">{{ b.title }}</div>
          <div class="stats-nums">
            <div class="stats-total"><span>全部</span><b class="num">{{ b.block.total }}</b></div>
            <div class="stats-dynamic"><span>剔除静态类型</span><b class="num">{{ b.block.dynamic }}</b></div>
          </div>
          <table class="stats-table">
            <thead><tr><th>测试类型</th><th>数目</th></tr></thead>
            <tbody>
              <tr v-for="(t, ti) in b.block.byType" :key="ti"><td>{{ t.typeName }}</td><td>{{ t.count }}</td></tr>
            </tbody>
          </table>
        </div>
      </div>
    </section>

    <!-- 提取右侧内容 -->
    <section v-else key="extract" class="panel">
      <div class="fields">
        <div v-for="(_, i) in labels" :key="i" class="field">
          <div class="field-label">单元格标题 {{ i + 1 }}<span v-if="i === 0" class="req"> *</span></div>
          <v-text-field v-model="labels[i]" variant="solo-filled" flat density="compact" hide-details class="param-input" />
        </div>
      </div>
      <p class="note">每张表产出一行，列 = 各标题右侧的内容；未命中留空。</p>
      <div class="actions">
        <v-btn color="primary" :loading="busy" @click="extract">提取</v-btn>
        <v-btn v-if="rows.length > 0" variant="outlined" @click="copyRows">复制表格</v-btn>
      </div>
      <div v-if="rows.length > 0" class="preview">
        <div class="pv-head">共 {{ tableCount }} 张表 / {{ rows.length }} 行</div>
        <table>
          <thead>
            <tr><th v-for="(l, i) in usedLabels" :key="i">{{ l }}</th></tr>
          </thead>
          <tbody>
            <tr v-for="(r, ri) in rows" :key="ri"><td v-for="(c, ci) in r" :key="ci">{{ c }}</td></tr>
          </tbody>
        </table>
      </div>
    </section>
    </Transition>

    <v-alert v-if="error !== null" type="error" variant="tonal" density="compact" class="alert">{{ error }}</v-alert>

    <div v-if="result !== null" class="result-wrap">
      <div class="result">
        <div class="res-main">
          <v-icon size="20" class="res-icon">mdi-file-word-box</v-icon>
          <div class="res-info">
            <div class="res-name">{{ result.name }}</div>
            <div class="res-meta">
              {{ result.sizeKB }} KB<span v-if="result.path !== undefined"> · 已保存到数据目录</span><span v-if="stats !== null"> · {{ stats.cases }} 例 / {{ stats.steps }} 步</span><span v-if="stats !== null && stats.tables !== undefined"> · 换表 {{ stats.tables }} 张</span><span v-if="cellsNote !== ''"> · {{ cellsNote }}</span><span v-if="cleanupNote !== ''"> · {{ cleanupNote }}</span>
            </div>
            <div v-if="result.path !== undefined" class="res-path u-mono">{{ result.path }}</div>
          </div>
        </div>
        <v-btn v-if="result.doc !== undefined" color="primary" variant="tonal" size="small" @click="download">下载</v-btn>
      </div>
      <div v-if="result.path !== undefined" class="res-hint">大文档不再经浏览器下载，请打开上方目录取用文件</div>
    </div>

    <div v-if="issues.length > 0" class="issues">
      <v-alert
        v-for="(iss, i) in issues" :key="i"
        :type="iss.level === 'error' ? 'error' : iss.level === 'warning' ? 'warning' : 'info'"
        variant="outlined" density="compact" class="row-alert"
      >
        {{ iss.context ? '【' + iss.context + '】' : '' }}{{ iss.message }}
      </v-alert>
    </div>
  </div>
</template>

<style scoped>
.wrap {
  max-width: 960px; margin: 0 auto; padding: 40px 32px 48px;
  display: flex; flex-direction: column; gap: 14px;
}
.head { margin-bottom: 4px; }
.kicker {
  display: inline-flex; align-items: center; gap: 8px; margin-bottom: 12px;
  color: var(--cn-accent); font-family: var(--cn-font-mono);
  font-size: 11px; font-weight: 600; letter-spacing: 0.14em;
}
.kicker::before { content: ""; width: 7px; height: 7px; flex: none; background: var(--cn-accent); }
.title { margin: 0; font-family: var(--cn-font-display); font-size: 26px; font-weight: 660; color: var(--cn-fg); }
.sub { margin: 8px 0 0; color: var(--cn-muted); font-size: 13px; line-height: 1.8; }

/* 页签轨：按内容自适应宽度（永不换行，窄屏横向滚动）+ 弹簧滑动发光指示器 */
.tabs {
  position: relative;
  display: flex; align-items: stretch; gap: 2px;
  padding: 4px;
  overflow-x: auto; scrollbar-width: none;
  border: 1px solid var(--cn-border-strong); border-radius: var(--cn-r-3);
  background: var(--cn-surface-soft);
}
.tabs::-webkit-scrollbar { display: none; }
.tab-ind {
  position: absolute; top: 4px; bottom: 4px; left: 0;
  border: 1px solid var(--cn-accent-line); border-radius: var(--cn-r-2);
  background: linear-gradient(180deg, var(--cn-accent-soft) 0%, var(--cn-surface) 100%);
  /* 光晕收在轨的 4px 内边距里，避免被滚动容器裁出一条硬边 */
  box-shadow: 0 0 10px -2px var(--cn-accent-glow);
  transition: transform var(--cn-dur-3) var(--cn-ease-spring), width var(--cn-dur-3) var(--cn-ease-spring);
  pointer-events: none;
}
.tab {
  position: relative; z-index: 1;
  flex: 0 0 auto;
  display: inline-flex; align-items: center; gap: 6px;
  padding: 8px 10px; cursor: pointer; white-space: nowrap;
  border: none; background: transparent; color: var(--cn-fg-soft);
  font-size: 12.5px; font-weight: 550;
  transition: color var(--cn-dur-2) var(--cn-ease-out), background var(--cn-dur-2) var(--cn-ease-out);
}
.tab:hover { color: var(--cn-fg); background: var(--cn-accent-hover); }
.tab:hover .tab-icon { color: var(--cn-accent); }
.tab.on { color: var(--cn-accent); }
.tab.on .tab-icon { color: var(--cn-accent); }
.tab:focus-visible { outline: 2px solid var(--cn-accent); outline-offset: -2px; }
.tab-icon { color: var(--cn-subtle); transition: color var(--cn-dur-2) var(--cn-ease-out); }
.tab-label { line-height: 1.2; }
.hint { margin: 0; color: var(--cn-muted); font-size: 12px; }

/* tab 内容过渡（显式 duration：窗口隐藏时 transitionend 不触发，out-in 会卡在 leave 阶段） */
.tabpanel-enter-active { transition: opacity 220ms var(--cn-ease-out), transform 220ms var(--cn-ease-out); }
.tabpanel-leave-active { transition: opacity 140ms var(--cn-ease-out), transform 140ms var(--cn-ease-out); }
.tabpanel-enter-from { opacity: 0; transform: translateY(8px); }
.tabpanel-leave-to { opacity: 0; transform: translateY(-6px); }

.drop {
  padding: 18px 20px; cursor: pointer;
  border: 1px dashed var(--cn-border-strong); border-radius: var(--cn-r-3);
  background: var(--cn-surface);
  transition: border-color var(--cn-dur-2) var(--cn-ease-out), background var(--cn-dur-2) var(--cn-ease-out);
}
.drop:hover, .drop.over { border-color: var(--cn-accent); background: var(--cn-surface-soft); }
.drop:focus-visible { outline: 2px solid var(--cn-accent); outline-offset: 2px; }
.drop-row { display: flex; align-items: center; gap: 14px; }
.upload-icon {
  width: 40px; height: 40px; flex: none; display: grid; place-items: center;
  color: var(--cn-accent); background: var(--cn-accent-soft);
  border: 1px solid var(--cn-accent-line); border-radius: var(--cn-r-2);
}
.upload-icon.ok { color: var(--cn-success); background: var(--cn-success-soft); border-color: #a6d7bf; }
.drop-copy { flex: 1; min-width: 0; }
.drop-copy h3 { margin: 0; font-size: 13.5px; font-weight: 650; color: var(--cn-fg); }
.drop-copy p { margin: 3px 0 0; color: var(--cn-muted); font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.file-type {
  flex: none; padding: 2px 8px; color: var(--cn-subtle);
  font-family: var(--cn-font-mono); font-size: 10px; letter-spacing: 0.08em;
  border: 1px solid var(--cn-border); border-radius: var(--cn-r-1);
}

.panel {
  padding: 16px 18px; display: flex; flex-direction: column; gap: 12px;
  border: 1px solid var(--cn-border); border-radius: var(--cn-r-3);
  background: var(--cn-surface); box-shadow: var(--cn-shadow-1);
}
.fields { display: grid; grid-template-columns: repeat(3, 1fr); gap: 0 14px; }
.field-label { margin-bottom: 5px; color: var(--cn-muted); font-size: 11.5px; }
.req { color: var(--cn-danger); font-weight: 700; }
.param-input :deep(.v-field) {
  min-height: 36px; border-radius: var(--cn-r-2);
  background: var(--cn-surface-soft);
  box-shadow: inset 0 0 0 1px var(--cn-control-line);
}
.v-theme--dark .param-input :deep(.v-field) { background: var(--cn-bg); }
.param-input :deep(.v-field--focused) { background: var(--cn-surface); box-shadow: inset 0 0 0 1.5px var(--cn-accent); }
.param-input :deep(.v-field__input) { font-size: 12.5px; min-height: 36px; padding-top: 0; padding-bottom: 0; }
.note { margin: 0; color: var(--cn-muted); font-size: 11.5px; line-height: 1.7; }
.actions { display: flex; gap: 10px; align-items: center; }
.elapsed { color: var(--cn-muted); font-size: 12px; font-family: var(--cn-font-mono); }
.checks { display: flex; flex-wrap: wrap; gap: 4px 18px; }

.alert { margin: 0; }
.result-wrap { display: flex; flex-direction: column; }
.result {
  display: flex; align-items: center; justify-content: space-between; gap: 14px;
  padding: 12px 16px;
  border: 1px solid var(--cn-border); border-radius: var(--cn-r-3);
  background: var(--cn-surface); box-shadow: var(--cn-shadow-1);
}
.res-main { display: flex; align-items: center; gap: 12px; min-width: 0; }
.res-info { min-width: 0; }
.res-icon { color: var(--cn-accent); }
.res-name { color: var(--cn-fg); font-size: 13px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.res-meta { margin-top: 2px; color: var(--cn-muted); font-size: 11.5px; }
.res-path { margin-top: 4px; color: var(--cn-subtle); font-size: 10.5px; line-height: 1.5; word-break: break-all; }
.res-hint { margin-top: 6px; color: var(--cn-warning); font-size: 11px; line-height: 1.6; }
.issues { display: flex; flex-direction: column; gap: 6px; }
.row-alert { margin: 0; }

.preview { border: 1px solid var(--cn-border); border-radius: var(--cn-r-2); overflow: auto; max-height: 420px; }
.pv-head { padding: 8px 12px; color: var(--cn-muted); font-size: 11.5px; border-bottom: 1px solid var(--cn-border); background: var(--cn-surface-soft); }
.preview table { width: 100%; border-collapse: collapse; font-size: 12px; }
/* 窄屏下 6 列表格会被压到逐字换行，给最小宽度让预览区横向滚动（容器已有 overflow:auto） */
.check .preview table { min-width: 640px; }
.preview th, .preview td { padding: 7px 10px; text-align: left; border-bottom: 1px solid var(--cn-row-line); vertical-align: top; }
.preview th { position: sticky; top: 0; background: var(--cn-surface-soft); color: var(--cn-fg); font-weight: 600; }

/* 记录交付体检 */
.check { display: flex; flex-direction: column; gap: 10px; }
.verdict {
  display: flex; align-items: center; gap: 8px; padding: 10px 12px;
  font-size: 13px; font-weight: 600;
  border: 1px solid var(--cn-border); border-radius: var(--cn-r-2);
}
.verdict.ok { color: var(--cn-success-text); background: var(--cn-success-soft); border-color: #a6d7bf; }
.verdict.bad { color: var(--cn-danger-text); background: var(--cn-danger-soft); border-color: var(--cn-danger-line); }
.verdict-meta { margin-left: auto; color: var(--cn-muted); font-size: 11.5px; font-weight: 500; }
.chips { display: flex; flex-wrap: wrap; gap: 6px; }
.chip {
  padding: 4px 10px; cursor: pointer;
  color: var(--cn-fg-soft); font-size: 11.5px;
  background: var(--cn-surface-soft);
  border: 1px solid var(--cn-border); border-radius: var(--cn-r-1);
}
.chip.on { color: var(--cn-accent); background: var(--cn-accent-soft); border-color: var(--cn-accent-line); }
.chip:focus-visible { outline: 2px solid var(--cn-accent); outline-offset: 1px; }
.lv { font-size: 11px; }
.lv.error { color: var(--cn-danger-text); }
.lv.warning { color: var(--cn-warning-text); }

/* 测试项与用例统计 */
.rounds { display: flex; gap: 6px; }
.round {
  padding: 4px 14px; cursor: pointer;
  color: var(--cn-fg-soft); font-size: 12px;
  background: var(--cn-surface-soft);
  border: 1px solid var(--cn-border); border-radius: var(--cn-r-1);
}
.round.on { color: var(--cn-accent); background: var(--cn-accent-soft); border-color: var(--cn-accent-line); }
.round:focus-visible { outline: 2px solid var(--cn-accent); outline-offset: 1px; }
.stats { display: flex; flex-direction: column; gap: 12px; }
.stats-head {
  padding: 8px 12px; color: var(--cn-fg); font-size: 12.5px; font-weight: 600;
  border: 1px solid var(--cn-border); border-radius: var(--cn-r-2); background: var(--cn-surface-soft);
}
.stats-block {
  padding: 12px 14px; display: flex; flex-direction: column; gap: 8px;
  border: 1px solid var(--cn-border); border-radius: var(--cn-r-2);
}
.stats-title { color: var(--cn-fg); font-size: 12.5px; font-weight: 650; }
.stats-nums { display: flex; flex-wrap: wrap; gap: 8px 20px; }
.stats-total, .stats-dynamic { display: flex; align-items: baseline; gap: 8px; color: var(--cn-muted); font-size: 12px; }
.stats-total .num, .stats-dynamic .num { color: var(--cn-fg); font-family: var(--cn-font-mono); font-size: 18px; font-weight: 650; }
.stats-table { width: 100%; border-collapse: collapse; font-size: 12px; }
.stats-table th, .stats-table td { padding: 5px 8px; text-align: left; border-bottom: 1px solid var(--cn-border); }
.stats-table th { color: var(--cn-muted); font-weight: 550; }
.stats-table td:last-child, .stats-table th:last-child { text-align: right; font-family: var(--cn-font-mono); }

@media (max-width: 860px) { .fields { grid-template-columns: 1fr; } }
@media (max-width: 640px) {
  .wrap { padding: 28px 18px 36px; }
  .title { font-size: 22px; }
}
@media (prefers-reduced-motion: reduce) {
  .tab-ind, .tabpanel-enter-active, .tabpanel-leave-active { transition: none; }
}
</style>

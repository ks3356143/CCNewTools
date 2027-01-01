<script setup lang="ts">
import { ref, computed, useTemplateRef, onMounted, watch, nextTick } from 'vue'
import { store, TRACE_TABS, traceNeedsOutline, setTraceType, doTraceParse, loadProjects, openTraceProject, showToast, showError } from '../store.ts'
import { progress, cancelProgress } from '../progress.ts'
import { deleteProject } from '../api.ts'
import { dedupeByName, sameNameSiblings, type ProjectMeta, type TraceType } from '../types.ts'
import { stripDocx, fmtTime, pickedFile, checkDocx, useConfirmTimer, useFold } from '../ui.ts'
import UploadZone from '../components/UploadZone.vue'
import IssueList from '../components/IssueList.vue'

// 四 tab 追踪（12-追踪文档工具 v2）：主文档上传 + report/returnSpec 的大纲配对 + 按类型过滤的最近项目
const outlineInput = useTemplateRef<HTMLInputElement>('outlineInput')
/** staged = 记录已放好、还差配对大纲（大纲选好后自动解析，2026-12-29 两个文件谁先谁后都行） */
const phase = ref<'idle' | 'parsing' | 'done' | 'staged'>('idle')
const fileName = ref('')
/** report/returnSpec 配对的大纲：项目库 hash 或新上传文件 */
const alignProject = ref<ProjectMeta | null>(null)
const alignFileName = ref('')
const alignErr = ref('')
/** 记录先到、大纲未选时：配对区红框脉冲两拍，把视线引到缺的那一项 */
const alignPulse = ref(false)
let pulseTimer: ReturnType<typeof setTimeout> | undefined
function pulseAlign(): void {
  alignPulse.value = false
  clearTimeout(pulseTimer)
  requestAnimationFrame(() => { alignPulse.value = true })
  pulseTimer = setTimeout(() => { alignPulse.value = false }, 1800)
}

const tab = computed(() => TRACE_TABS.find(t => t.key === store.traceType)!)

/** 左右方向键切换 tab（roving tabindex）：切换后把焦点放到新 tab 上 */
function moveTab(dir: number): void {
  const i = TRACE_TABS.findIndex(t => t.key === store.traceType)
  const j = (i + dir + TRACE_TABS.length) % TRACE_TABS.length
  setTraceType(TRACE_TABS[j].key as TraceType)
  void nextTick(() => document.querySelectorAll<HTMLButtonElement>('.tabs .tab')[j]?.focus())
}
const needAlign = computed(() => traceNeedsOutline(store.traceType))
const alignReady = computed(() => alignProject.value !== null || alignFileName.value !== '')
const alignLabel = computed(() => alignProject.value?.name ?? alignFileName.value)
/** 文件名中间截断：前半段可省略，后半段（带扩展名与版本号）始终显示 */
function nameHead(n: string): string { const s = stripDocx(n); return s.length > 8 ? s.slice(0, -6) : '' }
function nameTail(n: string): string { const s = stripDocx(n); return s.length > 8 ? s.slice(-6) : s }

/** 最近项目按 tab 源类型过滤（outline 大纲项目两个大纲 tab 共用） */
const wantType = computed<'outline' | 'record' | 'returnSpec'>(() =>
  store.traceType === 'report' ? 'record' : store.traceType === 'returnSpec' ? 'returnSpec' : 'outline'
)
const visibleProjects = computed(() => dedupeByName(store.projects.filter(p => (p.sourceType ?? 'outline') === wantType.value)))
/** 最近项目默认只列前 8 个，其余收在「展开全部」后面 */
const { shown: shownProjects, hidden: hiddenProjects, expanded: projectsExpanded, toggle: toggleProjects } = useFold(() => visibleProjects.value, 8)
/** 大纲配对候选 = 全部大纲项目 */
const outlineProjects = computed(() => dedupeByName(store.projects.filter(p => { const st = p.sourceType ?? 'outline'; return st === 'outline' || st === 'spec' })))

/** 先放记录、后选大纲：记录留在这里（staged），大纲选好后自动解析 */
let pendingFile: File | null = null
function onRecord(f: File): void {
  if (needAlign.value && !alignReady.value) {
    pendingFile = f
    fileName.value = f.name
    phase.value = 'staged'
    pulseAlign()
    return
  }
  void startParse(f)
}
function tryPending(): void {
  if (pendingFile !== null && alignReady.value) void startParse(pendingFile)
}
function pickOutline(): void {
  outlineInput.value?.click()
}
async function onOutlineFile(e: Event): Promise<void> {
  const f = pickedFile(e)
  if (f === null) return
  const err = await checkDocx(f)
  if (err !== null) {
    alignErr.value = err
    return
  }
  alignErr.value = ''
  alignProject.value = null
  alignFileName.value = f.name
  outlineFileRef = f
  tryPending()
}
function chooseAlign(p: ProjectMeta): void {
  alignErr.value = ''
  alignFileName.value = ''
  outlineFileRef = null
  alignProject.value = p
  tryPending()
}
function resetAlign(): void {
  alignProject.value = null
  alignFileName.value = ''
  outlineFileRef = null
}
/** 配对候选列表的项目删除（两击确认；2026-11-29 用户反馈） */
async function removeAlignOne(p: ProjectMeta): Promise<void> {
  const key = 'a:' + p.id
  if (delArmed.value !== key) {
    delArmed.value = key
    armConfirm()
    return
  }
  confirm.stop()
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
  if (alignProject.value !== null && goneIds.has(alignProject.value.id)) {
    alignProject.value = null
    alignFileName.value = ''
  }
  showToast(goneIds.size > 1 ? `已删除项目（含 ${goneIds.size - 1} 个同名旧版本）` : '已删除项目')
  await loadProjects()
}

async function startParse(f: File): Promise<void> {
  pendingFile = null
  fileName.value = f.name
  phase.value = 'parsing'
  const outline = alignProject.value ? { hash: alignProject.value.hash } : alignFileName.value !== '' && outlineFileRef !== null ? { file: outlineFileRef } : undefined
  await doTraceParse(f, outline) // 进度与取消由长任务通道负责；取消时这里回到 idle
  phase.value = store.traceParsed ? 'done' : 'idle'
}
/** 上传的大纲 File 暂存（startParse 用；不能放进 reactive，File 对象代理会丢） */
let outlineFileRef: File | null = null

onMounted(() => {
  if (store.traceParsed) {
    phase.value = 'done'
    fileName.value = store.tracePrimary.name
  }
  void loadProjects()
})

// 解析开始即清上一次的错误（新尝试 = 新状态）
watch(phase, p => { if (p !== 'idle') store.traceLastError = null })

// 切 tab 丢弃解析结果时，本屏的展示状态同步复位（store 已被 setTraceType 重置，
// phase 若留在 done 态会显示上一轮文件与"生成"入口，误导用户）
watch(() => store.traceType, () => {
  phase.value = 'idle'
  fileName.value = ''
  alignProject.value = null
  alignFileName.value = ''
  alignErr.value = ''
  outlineFileRef = null
  pendingFile = null
})

const clearArmed = ref(false)
const delArmed = ref<string | null>(null)
const confirm = useConfirmTimer(() => {
  clearArmed.value = false
  delArmed.value = null
})
function armConfirm(): void {
  confirm.start()
}
async function openOne(p: ProjectMeta): Promise<void> {
  if (phase.value === 'parsing') return
  fileName.value = p.name
  phase.value = 'parsing'
  try {
    await openTraceProject(p.id)
  } finally {
    phase.value = 'idle' // 成功时已切第 2 步，此处仅复位本屏
  }
}
async function removeOne(p: ProjectMeta): Promise<void> {
  if (delArmed.value !== p.id) {
    delArmed.value = p.id
    armConfirm()
    return
  }
  confirm.stop()
  delArmed.value = null
  const ok = await deleteProject(p.id).catch(() => false)
  if (!ok) {
    showError('删除失败')
    return
  }
  const goneIds = new Set([p.id])
  for (const x of sameNameSiblings(store.projects, p)) {
    if (await deleteProject(x.id).catch(() => false)) goneIds.add(x.id)
  }
  if (alignProject.value !== null && goneIds.has(alignProject.value.id)) alignProject.value = null
  showToast(goneIds.size > 1 ? `已删除项目（含 ${goneIds.size - 1} 个同名旧版本）` : '已删除项目')
  await loadProjects()
}
async function clearAll(): Promise<void> {
  if (!clearArmed.value) {
    clearArmed.value = true
    armConfirm()
    return
  }
  confirm.stop()
  clearArmed.value = false
  // 按原表清（不上 dedupe 列表）：同名旧版本被去重藏起来，漏掉它们清空后会再冒出来
  for (const p of store.projects.filter(x => (x.sourceType ?? 'outline') === wantType.value)) {
    await deleteProject(p.id).catch(() => false)
  }
  await loadProjects()
  showToast('已清空本类项目')
}

function issueCounts(): string {
  const c = { error: 0, warning: 0, info: 0 }
  for (const i of store.traceIssues) c[i.level]++
  const parts: string[] = []
  if (c.error) parts.push(c.error + ' 错误')
  if (c.warning) parts.push(c.warning + ' 告警')
  if (c.info) parts.push(c.info + ' 提示')
  return parts.length ? ' · ' + parts.join(' · ') : ''
}
</script>

<template>
  <div class="amb-wrap">
    <div class="wrap">
    <div class="hero">
      <h1 class="amb-title">生成追踪表</h1>
      <p>选择追踪类型，导入对应文档，自动生成追踪表，复制贴入你的文档。</p>
    </div>

    <!-- 四 tab：卡片式（图标+名称+去向文档，选中描边浮起，2026-11-29 用户反馈"炫酷明显"） -->
    <div class="tabs" role="tablist">
      <button
        v-for="(t, ti) in TRACE_TABS" :key="t.key"
        type="button" role="tab"
        class="tab" :class="{ on: store.traceType === t.key }"
        :aria-selected="store.traceType === t.key"
        :tabindex="store.traceType === t.key ? 0 : -1"
        @keydown.left.prevent="moveTab(-1)" @keydown.right.prevent="moveTab(1)"
        @click="setTraceType(t.key as TraceType)"
      >
        <span class="tab-no">{{ ti + 1 }}</span>
        <span class="tab-main">
          <span class="tab-label">{{ t.label }}</span>
          <span class="tab-doc">{{ t.doc }}</span>
        </span>
        <v-icon size="15" class="tab-check">mdi-check-circle</v-icon>
      </button>
    </div>
    <!-- tab 内容整体过渡（切换类型时淡入淡出，与工具一屏切换同风格） -->
    <Transition name="tabbody" mode="out-in">
      <div :key="store.traceType" class="tab-body">
        <p class="tab-hint">{{ tab.hint }}</p>

    <div class="steps" :class="{ two: needAlign }">
    <!-- 大纲配对（报告/回归说明 tab） -->
    <div v-if="needAlign" class="align" :class="{ miss: alignPulse }">
      <div class="a-head">
        <span class="b-no">1</span>
        <span class="b-title">配对大纲<b class="req">*</b></span>
        <span class="b-state" :class="{ on: !!alignLabel }">{{ alignLabel ? '已就绪' : '待选' }}</span>
      </div>
      <div class="a-note">从项目库选大纲或说明，或上传新文档自动识别；说明作源时 SRS 列留空人工补</div>
      <div class="a-body">
        <div class="a-picked">
          <template v-if="alignLabel">
            <v-icon size="15" color="success">mdi-check-circle</v-icon>
            <span class="a-name"><span class="b-name-h">{{ nameHead(alignLabel) }}</span><span class="b-name-t">{{ nameTail(alignLabel) }}</span></span>
            <v-btn size="x-small" variant="text" @click="resetAlign">重选</v-btn>
          </template>
          <template v-else>
            <span class="a-empty">未选择</span>
          </template>
        </div>
        <v-btn class="b-up" size="small" variant="tonal" color="primary" @click="pickOutline">
          <v-icon size="15" class="mr-1">mdi-upload</v-icon>上传新大纲
        </v-btn>
      </div>
      <div v-if="alignErr !== ''" class="a-err">{{ alignErr }}</div>
      <div v-if="phase === 'staged'" class="a-wait">记录「{{ fileName }}」已放好，还差这一步：选好配对大纲后自动开始解析</div>
      <div v-if="outlineProjects.length > 0" class="a-list">
        <div
          v-for="p in outlineProjects.slice(0, 4)" :key="p.id"
          class="a-item" :class="{ on: alignProject?.id === p.id }"
        >
          <button type="button" class="a-pick" @click="chooseAlign(p)">
            <v-icon size="14">{{ alignProject?.id === p.id ? 'mdi-check-circle' : 'mdi-folder-text-outline' }}</v-icon>
            <span class="a-item-name">{{ stripDocx(p.name) }}</span><span class="a-item-tag" :class="{ isSpec: (p.sourceType ?? 'outline') === 'spec' }">{{ (p.sourceType ?? 'outline') === 'spec' ? '说明' : '大纲' }}</span>
          </button>
          <button
            type="button" class="a-x" :class="{ armed: delArmed === 'a:' + p.id }"
            :title="delArmed === 'a:' + p.id ? '再点一次确认删除' : '删除该项目'"
            @click.stop="removeAlignOne(p)"
          >
            <v-icon size="12">{{ delArmed === 'a:' + p.id ? 'mdi-alert' : 'mdi-close' }}</v-icon>
          </button>
        </div>
      </div>
    </div>
    <input ref="outlineInput" id="trace-outline" type="file" accept=".docx" hidden @change="onOutlineFile" />

    <!-- 主文档上传 -->
    <div class="main-doc" :class="{ card: needAlign }">
      <div v-if="needAlign" class="a-head">
        <span class="b-no">2</span>
        <span class="b-title">上传{{ tab.doc }}</span>
        <span class="b-state" :class="{ on: phase === 'done' }">{{ phase === 'done' ? '已就绪' : phase === 'staged' ? '待配对' : '待选' }}</span>
      </div>
    <UploadZone
      class="uz-block"
      input-id="trace-record"
      layout="center"
      :state="phase === 'staged' ? 'done' : phase"
      :title="'拖入' + tab.doc + '，或点击选择'"
      :hint="needAlign && !alignReady
        ? '先在上方选好配对大纲再拖入；也可以先放记录，大纲选好后自动解析'
        : '支持 .docx 格式 · 离线运行，文档内容不出本机' + (store.traceType === 'spec' ? '（大纲或说明均可，自动识别；说明作源时需求章节列留空人工补）' : '')"
      :file-name="fileName"
      :step-text="progress.text"
      :elapsed="progress.elapsed"
      cancellable
      :cancelling="progress.cancelling"
      :waiting="phase === 'staged'"
      :done-title="phase === 'staged' ? '已收到，等待配对大纲' : '解析完成'"
      :error="store.traceLastError"
      @select="onRecord"
      @cancel="cancelProgress"
    />
    </div>
    </div>

    <!-- 最近项目（按 tab 类型过滤） -->
    <div v-if="visibleProjects.length > 0" class="projects">
      <div class="p-head">
        <span class="p-title">最近{{ tab.label }}项目</span>
        <v-btn size="x-small" variant="text" color="error" :class="{ armed: clearArmed }" @click="clearAll">
          <v-icon v-if="clearArmed" size="13" class="mr-1">mdi-alert</v-icon>{{ clearArmed ? '确认清空？' : '清空全部' }}
        </v-btn>
      </div>
      <div class="p-list glass">
        <div v-for="p in shownProjects" :key="p.id" class="p-row">
          <v-icon size="19" class="p-icon">mdi-folder-text-outline</v-icon>
          <div class="p-main">
            <div class="p-name">{{ stripDocx(p.name) }}</div>
            <div class="p-meta">
              <span>{{ fmtTime(p.updatedAt) }}</span><span v-if="p.stats"> · {{ p.stats.cases }} 例</span><span v-if="!p.hasSource" class="p-nosource"> · 无源文件副本</span>
            </div>
          </div>
          <div class="p-acts">
            <v-btn size="small" variant="tonal" color="primary" :loading="store.traceParsing" @click="openOne(p)">打开</v-btn>
            <v-btn size="small" :variant="delArmed === p.id ? 'flat' : 'text'" color="error" class="p-del" @click="removeOne(p)">{{ delArmed === p.id ? '确认删除' : '删除' }}</v-btn>
          </div>
        </div>
      </div>
      <button v-if="hiddenProjects > 0 || (projectsExpanded && visibleProjects.length > 8)" type="button" class="u-more" @click="toggleProjects">
        {{ projectsExpanded ? '收起' : '展开全部 ' + visibleProjects.length + ' 个项目' }}
      </button>
    </div>
    <!-- 空态引导（UX 准则 Empty States：不留空白，给下一步动作） -->
    <div v-else-if="phase === 'idle'" class="p-empty">
      <v-icon size="16">mdi-inbox-outline</v-icon>
      <span>暂无{{ tab.label }}项目，上传{{ tab.doc }}解析后自动归档到这里</span>
    </div>

    <template v-if="phase === 'done'">
      <div class="result">
        <v-alert type="success" variant="tonal" rounded="lg" density="compact" class="ok-alert">
          <span>
            解析完成，识别 <b>{{ store.traceStats.cases }}</b> 个用例，追踪表 <b>{{ store.traceSpec?.rows.length ?? 0 }}</b> 行{{ issueCounts() }}
            <span v-if="needAlign && store.traceAlignOutline">；配对{{ store.traceAlignKind === 'spec' ? '说明（SRS 列留空人工补）' : '大纲' }} <b>{{ stripDocx(store.traceAlignOutline.name) }}</b></span>
          </span>
        </v-alert>
        <IssueList :issues="store.traceIssues" />

        <div class="cta">
          <v-btn color="primary" rounded="pill" size="large" @click="store.traceScreen = 2">
            生成追踪表<v-icon size="17" class="ml-2">mdi-arrow-right</v-icon>
          </v-btn>
        </div>
      </div>
      <div class="foot">离线运行，文档内容不出本机。</div>
    </template>
      </div>
    </Transition>
    </div>
  </div>
</template>

<style scoped>
.wrap { position: relative; width: 100%; max-width: 1240px; margin: 0 auto; padding: 24px 24px 30px; }

/* ---- 页头（v2：标题左对齐，功能入口优先） ---- */
.hero { text-align: left; margin-bottom: 14px; animation: rise var(--cn-dur-4) var(--cn-ease-out) both; }
.hero h1 { margin: 0; font-family: var(--cn-font-display); font-size: 24px; font-weight: 650; letter-spacing: -0.025em; color: var(--cn-fg); }
.hero p { margin: 7px 0 0; color: var(--cn-muted); font-size: 12px; line-height: 1.7; }

/* ---- 四类追踪 tab：卡片式（2026-11-29 用户反馈"炫酷明显"） ---- */
.tabs {
  display: grid; grid-template-columns: repeat(4, 1fr); gap: 10px;
  margin-top: 14px;
}
.tab {
  position: relative; display: flex; align-items: center; gap: 9px;
  min-height: 56px; padding: 9px 12px;
  border: 1px solid var(--cn-border); border-radius: var(--cn-r-2);
  background: var(--cn-surface); cursor: pointer;
  color: var(--cn-muted); text-align: left;
  transition: border-color var(--cn-dur-2) var(--cn-ease-out), box-shadow var(--cn-dur-2) var(--cn-ease-out), background var(--cn-dur-2) var(--cn-ease-out);
}
.tab:hover { border-color: var(--cn-accent-line); box-shadow: var(--cn-shadow-1); }
.tab.on {
  border-color: var(--cn-accent); background: var(--cn-accent-soft);
  box-shadow: 0 0 0 1px var(--cn-accent), var(--cn-shadow-1);
}
.tab-no {
  flex: none; width: 22px; height: 22px; border-radius: var(--cn-r-1);
  display: grid; place-items: center;
  background: var(--cn-surface-soft); color: var(--cn-subtle);
  font-family: var(--cn-font-mono); font-size: 11px; font-weight: 650;
  transition: background var(--cn-dur-2) var(--cn-ease-out), color var(--cn-dur-2) var(--cn-ease-out);
}
.tab.on .tab-no { background: var(--cn-accent-strong); color: #fff; }
.tab-main { display: flex; flex-direction: column; gap: 1px; min-width: 0; }
.tab-label { font-size: 13px; font-weight: 650; color: var(--cn-fg); line-height: 1.3; }
.tab-doc { font-size: 10.5px; color: var(--cn-subtle); font-family: var(--cn-font-mono); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.tab-check { position: absolute; top: 7px; right: 8px; color: var(--cn-accent); opacity: 0; transform: scale(0.6); transition: opacity var(--cn-dur-2) var(--cn-ease-out), transform var(--cn-dur-2) var(--cn-ease-out); }
.tab.on .tab-check { opacity: 1; transform: scale(1); }
.tab-hint { text-align: left; font-size: 11px; margin: 10px 2px 14px; color: var(--cn-subtle); }

/* ---- 大纲配对区 ---- */
.align {
  margin-top: 12px; padding: 12px 14px;
  border: 1px solid var(--cn-accent-line); border-radius: var(--cn-r-2);
  background: var(--cn-accent-soft);
}
.a-head { display: flex; align-items: center; gap: 7px; font-size: 12.5px; font-weight: 600; color: var(--cn-fg); }
.a-head .req { color: var(--cn-danger); margin-left: 1px; }
.a-note { display: block; margin-top: 4px; line-height: 1.6; font-weight: 450; font-size: 11px; color: var(--cn-muted); }
.a-body { display: flex; align-items: center; justify-content: space-between; margin-top: 10px; gap: 10px; }
.a-picked { display: flex; align-items: center; gap: 6px; min-width: 0; flex: 1; }
.a-name { display: flex; min-width: 0; flex: 1; font-size: 12px; color: var(--cn-fg-soft); }
.a-empty { font-size: 11.5px; color: var(--cn-subtle); }
.a-list { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 10px; }
.a-item {
  display: inline-flex; align-items: center; gap: 6px;
  max-width: 100%; padding: 4px 9px;
  border: 1px solid var(--cn-border); border-radius: var(--cn-r-1);
  background: var(--cn-surface); color: var(--cn-muted);
  font-size: 11.5px; cursor: pointer;
  transition: border-color var(--cn-dur-1) var(--cn-ease-out), color var(--cn-dur-1) var(--cn-ease-out);
}
.a-item:hover { border-color: var(--cn-accent-line); color: var(--cn-fg); }
.a-item.on { border-color: var(--cn-accent); color: var(--cn-accent-text); background: var(--cn-surface); }
.a-pick { display: inline-flex; align-items: center; gap: 6px; min-width: 0; flex: 1; background: transparent; border: 0; padding: 0; cursor: pointer; color: inherit; font-size: inherit; }
.a-x {
  display: inline-grid; place-items: center; flex: none;
  width: 18px; height: 18px; margin-left: 2px;
  border: 0; border-radius: var(--cn-r-1); background: transparent;
  color: var(--cn-subtle); cursor: pointer;
  transition: color var(--cn-dur-1) var(--cn-ease-out), background var(--cn-dur-1) var(--cn-ease-out);
}
.a-x:hover { color: var(--cn-danger); background: var(--cn-surface-soft); }
.a-x.armed { color: #fff; background: var(--cn-danger); }
.a-item-name { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.a-item-tag {
  flex: none; font-size: 10px; padding: 0 5px; border-radius: var(--cn-r-1);
  background: var(--cn-accent-soft); color: var(--cn-accent-text);
}
.a-item-tag.isSpec { background: var(--cn-success-soft); color: var(--cn-success); }

/* ---- 上传区 ---- */
/* ---- 两个文件时的步骤标签、配对区提示 ---- */
.step-label { margin-top: 14px; font-size: 12.5px; font-weight: 600; color: var(--cn-fg); }
.uz-block { margin-top: 10px; }
/* 两段上传（配对大纲 + 主文档）：宽屏左右并排、卡片头与工具四一致，窄屏竖排（2027-01-01） */
.steps.two { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 14px; align-items: stretch; margin-top: 12px; }
.steps.two > * { min-width: 0; }
.steps.two .align, .steps.two .uz-block { margin-top: 0; }
.main-doc { min-width: 0; display: flex; flex-direction: column; }
.main-doc.card { padding: 12px 14px 14px 16px; border: 1px solid var(--cn-accent-line); border-radius: var(--cn-r-2); background: var(--cn-surface); box-shadow: inset 2px 0 0 var(--cn-accent); }
.main-doc .uz-block { flex: 1; }
.b-no { width: 18px; height: 18px; flex: none; display: inline-flex; align-items: center; justify-content: center; border: 1px solid var(--cn-border-strong); border-radius: var(--cn-r-1); font-size: 11px; font-weight: 500; color: var(--cn-muted); }
.b-title { white-space: nowrap; }
.b-state { margin-left: auto; flex: none; padding: 1px 7px; border-radius: var(--cn-r-1); font-size: 11px; font-weight: 500; background: var(--cn-surface-soft); color: var(--cn-subtle); }
.b-state.on { background: var(--cn-success-soft); color: var(--cn-success-text); }
.steps.two .a-body { flex-direction: column; align-items: stretch; gap: 8px; }
.steps.two .a-picked { flex: none; }
.steps.two .b-up { width: 100%; }
.b-name-h { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.b-name-t { flex: none; white-space: nowrap; }
@media (max-width: 1080px) {
  .steps.two { grid-template-columns: 1fr; }
  .steps.two .a-body { flex-direction: row; align-items: center; }
  .steps.two .b-up { width: auto; }
}
.align.miss { animation: align-pulse 0.85s var(--cn-ease-out) 2; }
@keyframes align-pulse {
  0%, 100% { border-color: var(--cn-accent-line); box-shadow: none; }
  50% { border-color: var(--cn-danger); box-shadow: 0 0 0 3px var(--cn-danger-soft, rgba(214, 69, 69, 0.18)); }
}
.a-err { margin-top: 8px; font-size: 12px; color: var(--cn-danger); }
.a-wait { margin-top: 8px; font-size: 12px; color: var(--cn-warning-text); font-weight: 550; }

/* ---- 最近项目 ---- */
.projects { margin-top: 16px; }
.p-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 6px; padding: 0 2px; }
.p-title { font-size: 12px; font-weight: 650; color: var(--cn-fg-soft); }
.p-list { background: var(--cn-surface); border: 1px solid var(--cn-border); border-radius: var(--cn-r-3); box-shadow: var(--cn-shadow-1); overflow: hidden; }
.p-row { display: flex; align-items: center; gap: 11px; padding: 10px 14px; transition: background var(--cn-dur-1) var(--cn-ease-out); }
.p-row:hover { background: var(--cn-surface-soft); }
.p-row + .p-row { border-top: 1px solid var(--cn-border); }
.p-icon { color: var(--cn-accent); flex: none; }
.p-main { flex: 1; min-width: 0; }
.p-name { font-size: 12.5px; font-weight: 600; color: var(--cn-fg); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.p-meta { margin-top: 2px; font-size: 11px; color: var(--cn-subtle); font-variant-numeric: tabular-nums; }
.p-nosource { color: var(--cn-subtle); opacity: 0.7; }
.p-acts { display: flex; align-items: center; gap: 2px; flex: none; }
.p-del { min-width: 74px; }
.p-empty {
  display: flex; align-items: center; gap: 8px;
  margin-top: 16px; padding: 14px 16px;
  border: 1px dashed var(--cn-border-strong); border-radius: var(--cn-r-3);
  color: var(--cn-subtle); font-size: 12px;
  background: rgba(255, 255, 255, 0.4);
}
.v-theme--dark .p-empty { background: rgba(14, 29, 47, 0.35); }

/* ---- 结果 ---- */
.result { margin-top: 14px; display: flex; flex-direction: column; gap: 10px; }
.ok-alert { font-size: 12.5px; text-align: left; }
.cta { display: flex; justify-content: flex-start; margin-top: 4px; }
.foot { margin-top: 18px; text-align: center; color: var(--cn-subtle); font-family: var(--cn-font-mono); font-size: 10px; letter-spacing: 0.03em; }

/* tab 内容切换过渡 */
.tabbody-enter-active, .tabbody-leave-active { transition: opacity 0.2s var(--cn-ease-out), transform 0.2s var(--cn-ease-out); }
.tabbody-enter-from { opacity: 0; transform: translateY(8px); }
.tabbody-leave-to { opacity: 0; transform: translateY(-4px); }

@keyframes rise {
  from { opacity: 0; transform: translateY(14px); }
  to { opacity: 1; transform: translateY(0); }
}
@media (prefers-reduced-motion: reduce) {
  .hero { animation: none; }
  .tabbody-enter-active, .tabbody-leave-active { transition: none; }
  .align.miss { animation: none; border-color: var(--cn-danger); }
}
</style>

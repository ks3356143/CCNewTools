<script setup lang="ts">
import { ref, computed, useTemplateRef, onMounted } from 'vue'
import { store, doRegressParse, loadProjects, showToast, showError, clearRegressDraft } from '../store.ts'
import { progress, cancelProgress, isCancelled } from '../progress.ts'
import { loadSettings, deleteProject } from '../api.ts'
import ParamsCard from '../components/ParamsCard.vue'
import { dedupeByName, sameNameSiblings, type ProjectMeta } from '../types.ts'
import { stripDocx, fmtTime, pickedFile, checkDocx, useConfirmTimer, useFold } from '../ui.ts'
import UploadZone from '../components/UploadZone.vue'
import IssueList from '../components/IssueList.vue'

// 回归测试说明 第 1 步（F11/13）：配对大纲 + 上传测试记录（或从最近记录项目打开）
const outlineInput = useTemplateRef<HTMLInputElement>('outlineInput')
/** staged = 记录已放好、还差配对大纲（大纲选好后自动解析，2026-12-29 两个文件谁先谁后都行） */
const phase = ref<'idle' | 'parsing' | 'done' | 'staged'>('idle')
const fileName = ref('')
/** 解析失败原因常驻显示在上传区下方 */
const parseError = ref('')
/** 配对的大纲：项目库或新上传 */
const alignProject = ref<ProjectMeta | null>(null)
const alignFileName = ref('')
const alignErr = ref('')
/** 记录先到、大纲未选时：配对区红框脉冲两拍，把视线引到缺的那一项 */
const alignPulse = ref(false)
let alignPulseTimer: ReturnType<typeof setTimeout> | undefined
function pulseAlign(): void {
  alignPulse.value = false
  clearTimeout(alignPulseTimer)
  requestAnimationFrame(() => { alignPulse.value = true })
  alignPulseTimer = setTimeout(() => { alignPulse.value = false }, 1800)
}
/** 上传的大纲 File 暂存（不能进 reactive，File 代理会丢） */
let outlineFileRef: File | null = null

const alignReady = computed(() => alignProject.value !== null || alignFileName.value !== '')
const alignLabel = computed(() => alignProject.value?.name ?? alignFileName.value)
/** 文件名中间截断：前半段可省略，后半段（带扩展名与版本号）始终显示 */
function nameHead(n: string): string { const s = stripDocx(n); return s.length > 8 ? s.slice(0, -6) : '' }
function nameTail(n: string): string { const s = stripDocx(n); return s.length > 8 ? s.slice(-6) : s }
const outlineProjects = computed(() => dedupeByName(store.projects.filter(p => (p.sourceType ?? 'outline') === 'outline')))
const recordProjects = computed(() => dedupeByName(store.projects.filter(p => p.sourceType === 'record')))
/** 配对候选与最近记录默认各列前 8 个，其余收在「展开全部」后面 */
const { shown: shownOutlines, hidden: hiddenOutlines, expanded: outlinesExpanded, toggle: toggleOutlines } = useFold(() => outlineProjects.value, 8)
const { shown: shownRecords, hidden: hiddenRecords, expanded: recordsExpanded, toggle: toggleRecords } = useFold(() => recordProjects.value, 8)
const parsed = computed(() => store.regressDraft !== null)

/** 必填测试信息（2026-11-22 用户拍板"没填不能进下一步"）：人员 + 时间范围（工具按范围在用例间自动铺开测试时间） */
const paramsReady = computed(() =>
  store.params.tester.trim() !== '' && store.params.monitor.trim() !== '' &&
  (store.params.timeStart ?? '').trim() !== '' && (store.params.timeEnd ?? '').trim() !== ''
)
// 测试信息卡片（2026-11-22 用户拍板：回到卡片形式，撤抽屉与全局参数按钮）
const infoCard = useTemplateRef<HTMLElement>('infoCard')
const infoPulse = ref(false)
let pulseTimer: ReturnType<typeof setTimeout> | undefined
/** 缺参引导：滚到卡片并红框脉冲；补齐前 CTA 不放行 */
function attentionCard(): void {
  infoCard.value?.scrollIntoView({ behavior: 'smooth', block: 'center' })
  infoPulse.value = false
  clearTimeout(pulseTimer)
  requestAnimationFrame(() => { infoPulse.value = true })
  pulseTimer = setTimeout(() => { infoPulse.value = false }, 1800)
}
function goNext(): void {
  if (!paramsReady.value) {
    attentionCard()
    showToast('请先填写测试人员、监测人员与测试时间范围')
    return
  }
  if (store.params.timeStart > store.params.timeEnd) {
    attentionCard()
    showToast('测试时间的止期不能早于起期')
    return
  }
  store.regressScreen = 2
}

/** 先放记录、后选大纲：记录留在这里（staged），大纲选好后自动解析 */
let pendingFile: File | null = null
function onRecord(f: File): void {
  if (!alignReady.value) {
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
/** 配对大纲变更：已出解析结果时作废旧草稿（旧告警/勾选与新配对不再对应）；同一配对（按全局配对哈希）不算变更 */
function invalidateDraftOnAlignChange(nextHash?: string): void {
  if (phase.value !== 'done' || store.regressDraft === null) return
  if (nextHash !== undefined && nextHash !== '' && nextHash === store.regressOutline.hash) return
  clearRegressDraft()
  phase.value = 'idle'
  fileName.value = ''
  showToast('配对大纲已变更，请重新解析记录')
}
function pickAlign(p: ProjectMeta): void {
  invalidateDraftOnAlignChange(p.hash)
  alignErr.value = ''
  alignProject.value = p
  alignFileName.value = ''
  outlineFileRef = null
  tryPending()
}
function resetAlign(): void {
  invalidateDraftOnAlignChange()
  alignProject.value = null
  alignFileName.value = ''
  outlineFileRef = null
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
  invalidateDraftOnAlignChange()
  alignProject.value = null
  alignFileName.value = f.name
  outlineFileRef = f
  tryPending()
}

async function startParse(f: File): Promise<void> {
  pendingFile = null
  fileName.value = f.name
  parseError.value = ''
  phase.value = 'parsing'
  const outline = alignProject.value ? { hash: alignProject.value.hash } : outlineFileRef !== null ? { file: outlineFileRef } : undefined
  try {
    parseError.value = (await doRegressParse({ file: f }, outline)) ?? ''
  } catch (e) {
    if (!isCancelled(e)) throw e
    showToast('已取消，本次解析没有保存')
  }
  phase.value = parsed.value ? 'done' : 'idle'
}

/** 从最近记录项目直接打开（服务端读源副本，35MB 记录不用重传） */
async function openOne(p: ProjectMeta): Promise<void> {
  if (phase.value === 'parsing') return
  if (!alignReady.value) {
    showToast('请先选择或上传配对的测试大纲')
    pulseAlign()
    return
  }
  fileName.value = p.name
  parseError.value = ''
  phase.value = 'parsing'
  const outline = alignProject.value ? { hash: alignProject.value.hash } : outlineFileRef !== null ? { file: outlineFileRef } : undefined
  try {
    parseError.value = (await doRegressParse({ hash: p.hash }, outline)) ?? ''
  } catch (e) {
    if (!isCancelled(e)) throw e
    showToast('已取消')
  } finally {
    phase.value = parsed.value ? 'done' : 'idle'
  }
}

onMounted(async () => {
  if (store.regressDraft !== null) {
    phase.value = 'done'
    fileName.value = store.regressPrimary.name
  }
  // 水合服务端已存参数（工具一保存过的人员带过来，避免重复填写）；仅本地四项全空时，
  // 不覆写会话内已编辑的值
  if (store.params.tester === '' && store.params.monitor === '' && (store.params.timeStart ?? '') === '' && (store.params.timeEnd ?? '') === '') {
    try {
      const s = await loadSettings()
      if (s.params !== null) store.params = { ...store.params, ...s.params }
    } catch { /* 设置读取失败按本地默认走 */ }
  }
  await loadProjects()
  // 换屏重挂后局部配对 ref 会丢：从全局配对态恢复，避免「明明解析过却显示未选择/要求重选」
  if (store.regressDraft !== null && alignProject.value === null && alignFileName.value === '') {
    const op = store.projects.find(p => p.hash === store.regressOutline.hash && (p.sourceType ?? 'outline') === 'outline')
    if (op !== undefined) alignProject.value = op
    else if (store.regressOutline.name !== '') alignFileName.value = store.regressOutline.name
  }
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
/** 删掉同名同类型里被去重藏起来的旧版本（否则旧版会立刻顶上来，看起来像没删掉） */
async function deleteSiblings(p: ProjectMeta): Promise<ProjectMeta[]> {
  const extra: ProjectMeta[] = []
  for (const x of sameNameSiblings(store.projects, p)) {
    if (await deleteProject(x.id).catch(() => false)) extra.push(x)
  }
  return extra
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
  const extra = await deleteSiblings(p)
  const goneHashes = new Set([p.hash, ...extra.map(x => x.hash)])
  await loadProjects()
  // 删的就是当前解析的那份记录：解析结果与告警区同步清空
  if (store.regressPrimary.hash !== '' && goneHashes.has(store.regressPrimary.hash)) {
    clearRegressDraft()
    phase.value = 'idle'
    fileName.value = ''
    showToast(extra.length > 0 ? `已删除项目（含 ${extra.length} 个同名旧版本，当前解析记录结果已清空）` : '已删除项目（当前解析记录，结果已清空）')
  } else {
    showToast(extra.length > 0 ? `已删除项目（含 ${extra.length} 个同名旧版本）` : '已删除项目')
  }
}
/** 删除配对大纲项目（chips 的 ×，两击确认与记录删除同款） */
async function removeOutline(p: ProjectMeta): Promise<void> {
  const key = 'o:' + p.id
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
  const extra = await deleteSiblings(p)
  const goneIds = new Set([p.id, ...extra.map(x => x.id)])
  if (alignProject.value !== null && goneIds.has(alignProject.value.id)) {
    alignProject.value = null
    alignFileName.value = ''
    invalidateDraftOnAlignChange()
  }
  await loadProjects()
  showToast(extra.length > 0 ? `已删除大纲项目（含 ${extra.length} 个同名旧版本）` : '已删除大纲项目')
}
async function clearAll(): Promise<void> {
  if (!clearArmed.value) {
    clearArmed.value = true
    armConfirm()
    return
  }
  confirm.stop()
  clearArmed.value = false
  const curHash = store.regressPrimary.hash
  // 按原表清（不上 dedupe 列表）：同名旧版本被去重藏起来，漏掉它们清空后会再冒出来
  const allRecords = store.projects.filter(x => x.sourceType === 'record')
  const hadCurrent = curHash !== '' && allRecords.some(x => x.hash === curHash)
  for (const p of allRecords) {
    await deleteProject(p.id).catch(() => false)
  }
  await loadProjects()
  if (hadCurrent) {
    clearRegressDraft()
    phase.value = 'idle'
    fileName.value = ''
    showToast('已清空记录项目（含当前解析记录，结果已清空）')
  } else {
    showToast('已清空记录项目')
  }
}
</script>

<template>
  <div class="amb-wrap">
    <div class="wrap">
    <div class="hero">
      <h1 class="amb-title">生成回归测试说明</h1>
      <p>配对测试大纲，上传测试记录，筛出<b>不通过的用例</b>，生成 4.1 回归测试需求 / 5 用例概述 / 6 测试用例三章。</p>
    </div>

    <div class="steps two">
    <!-- 配对大纲（必选） -->
    <div class="align" :class="{ miss: alignPulse }">
      <div class="a-head">
        <span class="b-no">1</span>
        <span class="b-title">配对测试大纲<b class="req">*</b></span>
        <span class="b-state" :class="{ on: !!alignLabel }">{{ alignLabel ? '已就绪' : '待选' }}</span>
      </div>
      <div class="a-note">从项目库选择大纲，或上传新大纲（4.1 需求表的名称/标识/优先级/追踪关系/需求描述全部原文照抄自大纲）</div>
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
      <div v-if="outlineProjects.length > 0" class="a-list">
        <TransitionGroup name="a-chip" tag="div" class="a-list">
          <div v-for="p in shownOutlines" :key="p.id" class="a-item" :class="{ on: alignProject?.id === p.id }">
            <button type="button" class="a-pick" @click="pickAlign(p)">
              <v-icon size="14">{{ alignProject?.id === p.id ? 'mdi-check-circle' : 'mdi-folder-text-outline' }}</v-icon>
              <span class="a-item-name">{{ stripDocx(p.name) }}</span>
              <span class="a-item-tag">大纲</span>
            </button>
            <button
              type="button" class="a-x" :class="{ armed: delArmed === 'o:' + p.id }"
              :title="delArmed === 'o:' + p.id ? '再点一次确认删除' : '删除该大纲项目'"
              :aria-label="delArmed === 'o:' + p.id ? '再点一次确认删除大纲项目' : '删除该大纲项目'"
              @click.stop="removeOutline(p)"
            >
              <v-icon size="12">{{ delArmed === 'o:' + p.id ? 'mdi-alert' : 'mdi-close' }}</v-icon>
            </button>
          </div>
        </TransitionGroup>
      </div>
      <button v-if="hiddenOutlines > 0 || (outlinesExpanded && outlineProjects.length > 8)" type="button" class="u-more" @click="toggleOutlines">
        {{ outlinesExpanded ? '收起' : '展开全部 ' + outlineProjects.length + ' 个配对候选' }}
      </button>
      <div v-if="alignErr !== ''" class="a-err">{{ alignErr }}</div>
      <div v-if="phase === 'staged'" class="a-wait">记录「{{ fileName }}」已放好，还差这一步：选好配对大纲后自动开始解析</div>
    </div>
    <input ref="outlineInput" id="reg-outline" type="file" accept=".docx" hidden @change="onOutlineFile" />

    <!-- 测试记录上传 -->
    <div class="main-doc card">
      <div class="a-head">
        <span class="b-no">2</span>
        <span class="b-title">上传测试记录</span>
        <span class="b-state" :class="{ on: phase === 'done' }">{{ phase === 'done' ? '已就绪' : phase === 'staged' ? '待配对' : '待选' }}</span>
      </div>
    <UploadZone
      class="uz-block"
      input-id="reg-record"
      layout="center"
      :state="phase === 'staged' ? 'done' : phase"
      title="拖入测试记录，或点击选择"
      :hint="alignReady ? '支持 .docx 格式 · 只读文字，截图不参与 · 离线运行，文档内容不出本机' : '先在上方选好配对大纲再拖入；也可以先放记录，大纲选好后自动解析'"
      :file-name="fileName"
      :step-text="progress.text"
      :elapsed="progress.elapsed"
      cancellable
      :cancelling="progress.cancelling"
      :waiting="phase === 'staged'"
      busy-title="正在解析记录…"
      :done-title="phase === 'staged' ? '已收到，等待配对大纲' : '解析完成'"
      :error="parseError"
      @select="onRecord"
      @cancel="cancelProgress"
    />
    </div>
    </div>

    <!-- 最近记录项目 -->
    <div v-if="recordProjects.length > 0" class="projects">
      <div class="p-head">
        <span class="p-title">最近测试记录项目</span>
        <v-btn size="x-small" variant="text" color="error" :class="{ armed: clearArmed }" @click="clearAll">
          <v-icon v-if="clearArmed" size="13" class="mr-1">mdi-alert</v-icon>{{ clearArmed ? '确认清空？' : '清空全部' }}
        </v-btn>
      </div>
      <div class="p-list glass">
        <div v-for="p in shownRecords" :key="p.id" class="p-row">
          <v-icon size="19" class="p-icon">mdi-folder-text-outline</v-icon>
          <div class="p-main">
            <div class="p-name">{{ stripDocx(p.name) }}</div>
            <div class="p-meta">
              <span>{{ fmtTime(p.updatedAt) }}</span><span v-if="p.stats"> · {{ p.stats.cases }} 例</span><span v-if="!p.hasSource" class="p-nosource"> · 无源文件副本</span>
            </div>
          </div>
          <div class="p-acts">
            <v-btn size="small" variant="tonal" color="primary" :loading="store.regressParsing" @click="openOne(p)">解析</v-btn>
            <v-btn size="small" :variant="delArmed === p.id ? 'flat' : 'text'" color="error" class="p-del" @click="removeOne(p)">{{ delArmed === p.id ? '确认删除' : '删除' }}</v-btn>
          </div>
        </div>
      </div>
      <button v-if="hiddenRecords > 0 || (recordsExpanded && recordProjects.length > 8)" type="button" class="u-more" @click="toggleRecords">
        {{ recordsExpanded ? '收起' : '展开全部 ' + recordProjects.length + ' 个项目' }}
      </button>
    </div>

    <!-- 测试信息（两份产物共用，生成前必填；卡片形式内嵌页面） -->
    <div ref="infoCard" class="info-card" :class="{ miss: infoPulse }">
      <div class="i-head">
        <v-icon size="16" color="primary">mdi-account-multiple-outline</v-icon>
        <span>测试信息<b class="req">*</b></span>
        <span class="i-note">两份产物共用；测试时间按起止范围在用例间自动铺开，修改自动保存</span>
      </div>
      <div class="i-body">
        <ParamsCard headless time-range />
      </div>
    </div>

    <template v-if="phase === 'done' && store.regressDraft !== null">
      <div class="result">
        <v-alert type="success" variant="tonal" rounded="lg" density="compact" class="ok-alert">
          <span>
            记录共 <b>{{ store.regressDraft.stats.recordCases }}</b> 个用例表，<b>{{ store.regressDraft.stats.failed }}</b> 个含不通过步骤，其中
            <b>{{ store.regressDraft.stats.matched }}</b> 个已对上大纲用例
            <span v-if="store.regressDraft.unmatched.length > 0">；{{ store.regressDraft.unmatched.length }} 个对不上，生成时默认排除</span>
          </span>
        </v-alert>
        <v-alert v-if="store.regressDraft.stats.failed === 0" type="info" variant="outlined" density="compact" class="row-alert">
          <span class="iss-text">记录中所有步骤均「通过」——没有需要回归的用例。若这是第二轮记录，请确认上传的文档正确。</span>
        </v-alert>
        <IssueList :issues="store.regressDraft.issues" />

        <div class="cta">
          <v-btn color="primary" rounded="pill" size="large" @click="goNext">
            查看勾选并生成<v-icon size="17" class="ml-2">mdi-arrow-right</v-icon>
          </v-btn>
        </div>
      </div>
      <div class="foot">离线运行，文档内容不出本机。</div>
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

.align { margin-top: 12px; padding: 12px 14px; border: 1px solid var(--cn-accent-line); border-radius: var(--cn-r-2); background: var(--cn-surface); box-shadow: inset 2px 0 0 var(--cn-accent); padding-left: 16px; }
.a-head { display: flex; align-items: center; gap: 7px; font-size: 12.5px; font-weight: 600; color: var(--cn-fg); }
.a-head .req { color: var(--cn-danger); margin-left: 1px; }
.a-note { display: block; margin-top: 4px; line-height: 1.6; font-weight: 450; font-size: 11px; color: var(--cn-muted); }
.a-body { display: flex; align-items: center; justify-content: space-between; margin-top: 10px; gap: 10px; }
.a-picked { display: flex; align-items: center; gap: 6px; min-width: 0; flex: 1; }
.a-name { display: flex; min-width: 0; flex: 1; font-size: 12px; color: var(--cn-fg-soft); }
.a-empty { font-size: 11.5px; color: var(--cn-subtle); }
.a-list { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 10px; }
.a-item {
  display: inline-flex; align-items: center; gap: 0; max-width: 100%; padding: 0 0 0 9px;
  border: 1px solid var(--cn-border); border-radius: var(--cn-r-1); background: var(--cn-surface);
  color: var(--cn-muted); font-size: 11.5px;
  transition: border-color var(--cn-dur-1) var(--cn-ease-out), color var(--cn-dur-1) var(--cn-ease-out);
}
.a-item:hover { border-color: var(--cn-accent-line); }
.a-item.on { border-color: var(--cn-accent); }
.a-item.on .a-pick { color: var(--cn-accent-text); }
.a-pick {
  display: inline-flex; align-items: center; gap: 6px; min-width: 0; padding: 4px 2px 4px 0;
  border: 0; background: none; color: inherit; font-size: inherit; cursor: pointer; text-align: left;
}
.a-item-name { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.a-item-tag { flex: none; font-size: 10px; padding: 0 5px; border-radius: var(--cn-r-1); background: var(--cn-accent-soft); color: var(--cn-accent-text); }

/* 测试信息卡片：字段复用 ParamsCard（headless），页内固定两列 */
.info-card { margin-top: 16px; padding: 12px 14px; border: 1px solid var(--cn-border); border-radius: var(--cn-r-2); background: var(--cn-surface); }
.i-head { display: flex; align-items: center; gap: 7px; font-size: 12.5px; font-weight: 600; color: var(--cn-fg); }
.i-head .req { color: var(--cn-danger); margin-left: 1px; }
.i-note { font-weight: 450; font-size: 11px; color: var(--cn-muted); }
.i-body { margin-top: 10px; }
.i-body :deep(.body) { display: grid; grid-template-columns: 1fr 1fr; gap: 0 14px; }
.i-body :deep(.body .param-note) { grid-column: 1 / -1; }
@media (max-width: 640px) {
  .i-body :deep(.body) { grid-template-columns: 1fr; }
}
/* 缺参引导：红框脉冲两拍（与删除确认同危险色） */
.info-card.miss { animation: info-pulse 0.85s var(--cn-ease-out) 2; }
@keyframes info-pulse {
  0%, 100% { border-color: var(--cn-accent-line); box-shadow: none; }
  50% { border-color: var(--cn-danger); box-shadow: 0 0 0 3px var(--cn-danger-soft, rgba(214, 69, 69, 0.18)); }
}
.a-x {
  display: inline-flex; align-items: center; justify-content: center; flex: none; width: 20px; height: 20px; margin: 0 3px;
  border: 0; border-radius: var(--cn-r-1); background: none; color: var(--cn-subtle); cursor: pointer;
  opacity: 0.55; transition: opacity var(--cn-dur-1) var(--cn-ease-out), color var(--cn-dur-1) var(--cn-ease-out), background var(--cn-dur-1) var(--cn-ease-out), transform var(--cn-dur-1) var(--cn-ease-out);
}
.a-item:hover .a-x { opacity: 1; }
.a-x:focus-visible { opacity: 1; }
.a-x:hover { color: var(--cn-danger); background: var(--cn-danger-soft, rgba(214, 69, 69, 0.1)); }
.a-x.armed { color: #fff; background: var(--cn-danger); opacity: 1; animation: a-x-pop 0.26s var(--cn-ease-out); }
.a-x.armed:hover { color: #fff; background: var(--cn-danger); }
@keyframes a-x-pop {
  0% { transform: scale(0.72); }
  60% { transform: scale(1.16); }
  100% { transform: scale(1); }
}
/* chips 删除 / 重排动效 */
.a-chip-move { transition: transform 0.24s cubic-bezier(0.2, 0, 0, 1); }
.a-chip-leave-active { transition: opacity 0.16s var(--cn-ease-out), transform 0.16s var(--cn-ease-out); }
.a-chip-leave-to { opacity: 0; transform: scale(0.92); }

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
.align.miss { animation: info-pulse 0.85s var(--cn-ease-out) 2; }
.a-err { margin-top: 8px; font-size: 12px; color: var(--cn-danger); }
.a-wait { margin-top: 8px; font-size: 12px; color: var(--cn-warning-text); font-weight: 550; }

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

.result { margin-top: 14px; display: flex; flex-direction: column; gap: 10px; }
.ok-alert { font-size: 12.5px; text-align: left; }
.cta { display: flex; justify-content: flex-start; margin-top: 4px; }
.foot { margin-top: 18px; text-align: center; color: var(--cn-subtle); font-family: var(--cn-font-mono); font-size: 10px; letter-spacing: 0.03em; }

@keyframes rise {
  from { opacity: 0; transform: translateY(14px); }
  to { opacity: 1; transform: translateY(0); }
}
@media (prefers-reduced-motion: reduce) {
  .hero { animation: none; }
  .info-card.miss, .align.miss { animation: none; border-color: var(--cn-danger); }
  .a-x.armed { animation: none; }
  .a-chip-move, .a-chip-leave-active { transition: none; }
}
</style>

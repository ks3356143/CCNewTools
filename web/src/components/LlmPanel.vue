<script setup lang="ts">
import { ref, computed, onBeforeUnmount, onMounted, watch } from 'vue'
import { store, showToast, showError } from '../store.ts'
import { llmGetConfig, llmSaveConfig, llmActivate, llmModels, reportLlmStart, reportLlmStatus, reportLlmCurrent, reportLlmCancel, reportEditsSettled, type LlmProfileInfo } from '../api.ts'

/** 内网大模型（只用于需求符合性列3 / 列4 生成）：悬浮按钮 + 配置表单（Vuetify 对话框）。
 *  可以保存多套 Base URL / 密钥并切换（2026-12-31 用户：有 3 个 Base URL、3 个密钥）；密钥只存服务端、不回前端。
 *  生成结果按人工编辑落盘，可逐格恢复规则版。
 *  生成是后台任务：起任务后每秒轮询进度，完成的行实时刷进表格，可随时停止（已完成的行保留）。
 *  生成中对话框可以收起（表格照常实时刷新，右下角显示进度）；离开本页再回来会自动接上仍在跑的任务。
 *  有失败项时给「只重试失败的 N 项」：只把失败清单里的项重发一次，已成功的行不动。 */
const running = defineModel<boolean>('running', { default: false })
const emit = defineEmits<{ flush: []; done: [] }>()

const open = ref(false)
const baseUrl = ref('')
const apiKey = ref('')
const model = ref('')
const models = ref<string[]>([])
const hasKey = ref(false)
/** 同时发几行给模型：内网服务能并行就调大，排队就调小 */
const parallel = ref(3)
const loadingModels = ref(false)
const saving = ref(false)
const stopping = ref(false)
const msg = ref('')
const msgType = ref<'error' | 'success' | 'info'>('info')
/** 进度：已完成 / 总数 / 失败 */
const total = ref(0)
const done = ref(0)
const failedCount = ref(0)
/** 失败清单（行键 + 列）：任务结束后可只重试这些项 */
const failedItems = ref<Array<{ key: string; col: number }>>([])
/** 已保存的配置（密钥在服务端，前端只知道有没有存）与当前选中的那条（0 = 新配置、还没保存） */
const profiles = ref<LlmProfileInfo[]>([])
const activeId = ref(0)
/** 选中的是内置配置：地址和密钥固定，只能选模型 */
const isPreset = ref(false)
/** 切换失败时把下拉框重画一次，让它显示回实际生效的那条 */
const selectKey = ref(0)
const profileItems = computed(() => {
  const items = profiles.value.map(p => ({ id: p.id, label: (p.preset ? '内置 · ' : '') + p.baseUrl + (p.model !== '' ? '（' + p.model + '）' : '') }))
  return activeId.value === 0 ? [{ id: 0, label: '新配置（还没保存）' }, ...items] : items
})
const pct = computed(() => total.value === 0 ? 0 : Math.round(((done.value + failedCount.value) / total.value) * 100))

/** 把表单换成某条已保存的配置（没有就是新配置） */
function fill(p: LlmProfileInfo | undefined): void {
  activeId.value = p?.id ?? 0
  isPreset.value = p?.preset === true
  baseUrl.value = p?.baseUrl ?? ''
  model.value = p?.model ?? ''
  models.value = p !== undefined && p.model !== '' ? [p.model] : []
  hasKey.value = p?.hasKey ?? false
  apiKey.value = ''
}

/** 切换到另一条已保存的配置：服务端记下当前用哪条，表单换成它的内容 */
async function switchTo(id: number): Promise<void> {
  if (id === 0) {
    addNew()
    return
  }
  say('')
  try {
    const c = await llmActivate(id)
    if (!c.ok) {
      selectKey.value++
      say(c.error ?? '切换失败', 'error')
      return
    }
    profiles.value = c.profiles
    fill(c.profiles.find(p => p.id === c.active))
    say('已切换到 ' + baseUrl.value, 'success')
  } catch {
    selectKey.value++
    say('切换失败：网络中断或服务未响应', 'error')
  }
}

/** 新增一条：表单清空，填好保存后进入下拉列表 */
function addNew(): void {
  fill(undefined)
  say('新配置：填好 Base URL 和密钥后点「保存配置」')
}

function say(text: string, type: 'error' | 'success' | 'info' = 'info'): void {
  msg.value = text
  msgType.value = type
}

async function openDialog(): Promise<void> {
  open.value = true
  if (running.value) return   // 生成中：保留进度显示，不覆盖
  say('')
  try {
    const c = await llmGetConfig()
    profiles.value = c.profiles
    fill(c.profiles.find(p => p.id === c.active))
  } catch {
    say('读取配置失败：服务未响应', 'error')
  }
}

async function fetchModels(): Promise<void> {
  loadingModels.value = true
  say('')
  try {
    const r = await llmModels(baseUrl.value, apiKey.value)
    if (!r.ok || r.models === undefined) {
      say(r.error ?? '获取模型失败', 'error')
      return
    }
    models.value = r.models
    if (r.models.length === 0) {
      say('服务返回的模型列表为空', 'error')
      return
    }
    if (!r.models.includes(model.value)) model.value = r.models[0]
    say('已获取 ' + r.models.length + ' 个模型', 'success')
  } catch {
    say('获取模型失败：网络中断或服务未响应', 'error')
  } finally {
    loadingModels.value = false
  }
}

/** 保存配置：有选中的一条就更新它（密钥留空 = 沿用这条已保存的），没有就新增一条；成功后服务端把它设为当前。成功返回 true */
async function save(): Promise<boolean> {
  saving.value = true
  try {
    const r = await llmSaveConfig({ id: activeId.value, baseUrl: baseUrl.value, apiKey: apiKey.value, model: model.value })
    if (!r.ok) {
      say(r.error ?? '保存失败', 'error')
      return false
    }
    profiles.value = r.profiles
    fill(r.profiles.find(p => p.id === r.active))
    return true
  } catch {
    say('保存失败：网络中断或服务未响应', 'error')
    return false
  } finally {
    saving.value = false
  }
}
async function saveOnly(): Promise<void> {
  if (await save()) say('配置已保存', 'success')
}

// —— 生成任务与进度轮询 ——
let jobId = ''
let timer: ReturnType<typeof setInterval> | null = null
let polling = false
let misses = 0

function stopPolling(): void {
  if (timer !== null) {
    clearInterval(timer)
    timer = null
  }
}
function startPolling(): void {
  stopPolling()
  timer = setInterval(() => { void poll() }, 1000)
  void poll()
}

async function poll(): Promise<void> {
  if (polling || jobId === '') return
  polling = true
  const cur = store.reportResult
  try {
    const s = await reportLlmStatus(jobId)
    misses = 0
    if (!s.ok || s.rows === undefined) {
      stopPolling()
      running.value = false
      say(s.miss === true ? '服务已重启，生成中断；已完成的行已保存，请回第一页重新生成' : s.error ?? '生成失败', 'error')
      return
    }
    if (cur !== null) cur.rows = s.rows
    const changed = (s.done ?? 0) !== done.value
    done.value = s.done ?? 0
    total.value = s.total ?? total.value
    failedCount.value = s.failed?.length ?? 0
    failedItems.value = (s.failed ?? []).map(f => ({ key: f.key, col: f.col }))
    if (changed) emit('done')   // 行文字变了：让表格文本框重新自适应高度
    if (s.finished === true) {
      stopPolling()
      running.value = false
      store.reportFilesStale = true
      const text = s.cancelled === true
        ? '已停止：完成 ' + done.value + ' 项' + (failedCount.value > 0 ? '，失败 ' + failedCount.value + ' 项' : '')
        : '大模型已生成 ' + done.value + ' 项' + (failedCount.value > 0 ? '，' + failedCount.value + ' 项失败：' + (s.failed?.[0].error ?? '') + '；可点「只重试失败的 ' + failedCount.value + ' 项」' : '')
      say(text, s.cancelled === true ? 'info' : failedCount.value > 0 ? 'error' : 'success')
      if (failedCount.value > 0) showError(text)
      else showToast(text)
    } else if (changed || msg.value === '' || msg.value.startsWith('正在启动')) {
      // 进度没变就不刷提示：回到本页时「已接上后台生成」那句能留到第一次有进展
      say('正在生成：已完成 ' + done.value + ' / ' + total.value + ' 项' + (failedCount.value > 0 ? '，失败 ' + failedCount.value + ' 项' : '') + '…')
    }
  } catch {
    // 轮询本身网络失败：下一拍再试；连续 5 次都不通才认定服务无响应
    misses++
    if (misses >= 5) {
      stopPolling()
      running.value = false
      say('服务无响应，生成可能仍在后台进行；请稍后回第一页重新生成查看已保存的结果', 'error')
    }
  } finally {
    polling = false
  }
}

/** 用大模型生成列3 / 列4：先存配置，等没落盘的输入存完，再起后台任务并开始轮询。
 *  only 传失败清单时只重试这些项（已成功的行不重发） */
async function run(only?: Array<{ key: string; col: number }>): Promise<void> {
  const cur = store.reportResult
  if (cur?.editKey === undefined || running.value) return
  if (!(await save())) return
  running.value = true
  total.value = 0
  done.value = 0
  failedCount.value = 0
  failedItems.value = []
  say('正在启动生成…')
  try {
    emit('flush')
    await reportEditsSettled()
    const r = await reportLlmStart(cur.editKey, parallel.value, only)
    if (!r.ok || r.jobId === undefined) {
      running.value = false
      say(r.miss === true ? '服务已重启，请回第一页重新生成后再用大模型生成' : r.error ?? '生成失败', 'error')
      return
    }
    jobId = r.jobId
    total.value = r.total ?? 0
    store.reportFilesStale = true
    startPolling()
  } catch {
    running.value = false
    say('生成失败：网络中断或服务未响应', 'error')
  }
}

/** 停止生成：已完成的行保留，在途的请求中断 */
async function stop(): Promise<void> {
  if (jobId === '' || stopping.value) return
  stopping.value = true
  try {
    await reportLlmCancel(jobId)
  } catch {
    // 取消请求失败不处理：轮询会给出最终状态
  } finally {
    stopping.value = false
  }
}

/** 挂载时看看有没有任务在跑（离开本页或刷新后回来，接着显示进度） */
async function resume(): Promise<void> {
  if (running.value || jobId !== '') return
  try {
    const c = await reportLlmCurrent()
    if (!c.ok || !c.active || c.jobId === '') return
    jobId = c.jobId
    total.value = c.total
    done.value = c.done
    running.value = true
    say('已接上后台生成：已完成 ' + c.done + ' / ' + c.total + ' 项')
    startPolling()
  } catch {
    // 服务未响应：按没有任务处理
  }
}
onMounted(() => { void resume() })
// 生成中收起对话框：任务转后台，右下角按钮显示进度
watch(open, v => { if (!v && running.value) showToast('已转到后台：右下角显示进度，可随时回来或停止') })
onBeforeUnmount(() => {
  stopPolling()
  if (running.value) showToast('大模型仍在后台生成，回到本页可查看进度')
})
</script>

<template>
  <div class="llm-fab">
    <v-btn
      color="primary" variant="flat" rounded="pill" size="large" elevation="6"
      aria-haspopup="dialog" :title="running ? '查看大模型生成进度' : '配置内网大模型并生成列3 / 列4'" @click="openDialog"
    >
      <v-icon start>mdi-robot-outline</v-icon>{{ running ? `生成中 ${done} / ${total}` : '大模型' }}
    </v-btn>
    <v-btn v-if="running" color="error" variant="tonal" rounded="pill" size="small" :loading="stopping" title="停止生成（已完成的行保留）" @click="stop">停止</v-btn>
  </div>

  <v-dialog v-model="open" max-width="600">
    <v-card>
      <v-card-title class="llm-title">内网大模型</v-card-title>
      <v-card-text>
        <p class="llm-hint">
          只用于表38 生成：列4「测评结果及符合情况」以规则版为底稿改写；列3 需求描述太多时摘出概括句。生成后可在预览页逐格恢复规则版。
          接口需兼容 OpenAI（/models、/chat/completions）；报告正文是涉密内容，只允许填内网地址。
        </p>
        <v-form @submit.prevent>
          <div class="llm-row mb-3">
            <v-select
              :key="selectKey" :model-value="activeId" :items="profileItems" item-title="label" item-value="id" label="已保存的配置"
              variant="outlined" density="comfortable" hide-details :disabled="running" @update:model-value="switchTo"
            />
            <v-btn variant="tonal" :disabled="running" @click="addNew">新增</v-btn>
          </div>
          <v-text-field
            v-model="baseUrl" label="Base URL" placeholder="http://10.0.0.10:8000/v1"
            variant="outlined" density="comfortable" autocomplete="off" :disabled="running" :readonly="isPreset"
          />
          <v-text-field
            v-model="apiKey" :label="isPreset ? 'API Key（内置，不用填）' : hasKey ? 'API Key（已保存，留空沿用）' : 'API Key（没有鉴权可留空）'" type="password"
            variant="outlined" density="comfortable" autocomplete="off" :disabled="running" :readonly="isPreset"
          />
          <div class="llm-row">
            <v-btn variant="tonal" :loading="loadingModels" :disabled="running" @click="fetchModels">获取模型</v-btn>
            <v-select
              v-model="model" :items="models" label="模型" variant="outlined" density="comfortable"
              :disabled="running || models.length === 0" hide-details
            />
            <v-select
              v-model="parallel" :items="[1, 3, 5, 8]" label="并发" variant="outlined" density="comfortable"
              :disabled="running" hide-details class="llm-parallel"
            />
          </div>
        </v-form>
        <template v-if="running && total > 0">
          <v-progress-linear :model-value="pct" height="8" rounded class="mt-4" />
          <div class="llm-prog">
            已完成 {{ done }} / {{ total }} 项<template v-if="failedCount > 0">，失败 {{ failedCount }} 项</template>
          </div>
        </template>
        <v-alert v-if="msg !== ''" :type="msgType" variant="tonal" density="compact" class="mt-3">{{ msg }}</v-alert>
      </v-card-text>
      <v-card-actions>
        <v-btn variant="text" @click="open = false">{{ running ? '收起（后台继续）' : '关闭' }}</v-btn>
        <span class="llm-gap" />
        <template v-if="running">
          <v-btn color="error" variant="tonal" :loading="stopping" @click="stop">停止</v-btn>
        </template>
        <template v-else>
          <v-btn variant="tonal" :loading="saving" @click="saveOnly">保存配置</v-btn>
          <v-btn v-if="failedItems.length > 0" color="error" variant="tonal" @click="run(failedItems)">只重试失败的 {{ failedItems.length }} 项</v-btn>
          <v-btn color="primary" variant="flat" @click="run()">生成列3 / 列4</v-btn>
        </template>
      </v-card-actions>
    </v-card>
  </v-dialog>
</template>

<style scoped>
.llm-fab { position: fixed; right: 28px; bottom: 28px; z-index: 30; display: flex; align-items: center; gap: 8px; }
.llm-title { font-size: 16px; font-weight: 650; }
.llm-hint { margin: 0 0 12px; font-size: 12px; line-height: 1.7; color: var(--cn-muted); }
.llm-row { display: flex; align-items: center; gap: 10px; }
.llm-row .v-select { flex: 1; min-width: 0; }
.llm-row .llm-parallel { flex: 0 0 96px; }
.llm-prog { margin-top: 6px; font-size: 12px; color: var(--cn-muted); }
.llm-gap { flex: 1; }
@media (max-width: 600px) {
  .llm-fab { right: 16px; bottom: 16px; }
  .llm-row { flex-direction: column; align-items: stretch; }
  .llm-row .llm-parallel { flex: 1 1 auto; }
}
</style>

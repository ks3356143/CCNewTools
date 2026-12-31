<script setup lang="ts">
import { ref, computed, onBeforeUnmount } from 'vue'
import { store, showToast } from '../store.ts'
import { llmGetConfig, llmSaveConfig, llmModels, llmProbe, llmDiagSave, reportLlmStart, reportLlmStatus, reportLlmCancel, reportEditsSettled, type LlmProbeStep, type ReportLlmStatus } from '../api.ts'

/** 内网大模型（只用于需求符合性列3 / 列4 生成）：悬浮按钮 + 配置表单（Vuetify 对话框）。
 *  密钥只存服务端、不回前端；生成结果按人工编辑落盘，可逐格恢复规则版。
 *  生成是后台任务：起任务后每秒轮询进度，完成的行实时刷进表格，可随时停止（已完成的行保留）。
 *  有失败项时给「只重试失败的 N 项」：只把失败清单里的项重发一次，已成功的行不动。
 *  探针与诊断报告（2026-12-31 用户：内网大模型很多行一直失败、原因不明）：连接探针 / 长度探针 + 每个生成项的提示词长度、耗时、错误。 */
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
/** 探针结果与最近一次生成的逐项诊断（诊断报告用） */
const probing = ref(false)
const probeSteps = ref<LlmProbeStep[]>([])
const diag = ref<NonNullable<ReportLlmStatus['diag']>>([])
const pct = computed(() => total.value === 0 ? 0 : Math.round(((done.value + failedCount.value) / total.value) * 100))
const showReport = computed(() => probeSteps.value.length > 0 || diag.value.length > 0)
/** 诊断报告：配置 + 探针结果 + 最近一次生成每个失败项的提示词长度、耗时、错误与模型输出开头 */
const report = computed(() => {
  const lines: string[] = []
  lines.push('CCNewTools 大模型诊断　' + new Date().toLocaleString('zh-CN'))
  lines.push('Base URL：' + (baseUrl.value || '（未填）') + '　模型：' + (model.value || '（未选）') + '　密钥：' + (hasKey.value ? '已配置' : '未配置'))
  if (probeSteps.value.length > 0) {
    lines.push('—— 探针 ——')
    for (const s of probeSteps.value) {
      lines.push(s.name + '（' + s.chars + ' 字）：' + (s.ok ? '正常，' + s.ms + 'ms，返回「' + s.reply + '」' : '失败，' + s.ms + 'ms，' + s.error) +
        '，' + (s.streamed ? '流式' : '非流式') + '，首字 ' + s.firstTokenMs + 'ms' + (s.finishReason !== '' ? '，finish_reason=' + s.finishReason : ''))
    }
  }
  if (diag.value.length > 0) {
    const ok = diag.value.filter(d => d.ok)
    const bad = diag.value.filter(d => !d.ok)
    lines.push('—— 最近一次生成：共 ' + diag.value.length + ' 项，成功 ' + ok.length + '，失败 ' + bad.length + ' ——')
    for (const d of bad) {
      lines.push('行 ' + d.no + ' 列' + d.col + '：提示词 ' + d.promptChars + ' 字，耗时 ' + d.ms + 'ms，首字 ' + d.firstTokenMs + 'ms，' + (d.streamed ? '流式' : '非流式') +
        '，输出 ' + d.outChars + ' 字' + (d.finishReason !== '' ? '，finish_reason=' + d.finishReason : '') + '，错误：' + d.error + (d.excerpt !== '' ? '；模型输出开头：' + d.excerpt : ''))
    }
    if (ok.length > 0) {
      const ms = ok.map(d => d.ms)
      const pc = ok.map(d => d.promptChars)
      lines.push('成功项：耗时 ' + Math.min(...ms) + '～' + Math.max(...ms) + 'ms，提示词 ' + Math.min(...pc) + '～' + Math.max(...pc) + ' 字，输出最长 ' + Math.max(...ok.map(d => d.outChars)) + ' 字，流式 ' + (ok.every(d => d.streamed) ? '是' : ok.some(d => d.streamed) ? '部分' : '否'))
    }
  }
  return lines.join('\n')
})

/** 探针：短探针看模型是否正常应答；long=true 再发几条纯虚构的长文本看多长的提示词会失败 */
async function probe(long: boolean): Promise<void> {
  if (probing.value || running.value) return
  probing.value = true
  say('')
  try {
    const r = await llmProbe({ baseUrl: baseUrl.value, apiKey: apiKey.value, model: model.value, long: long })
    if (!r.ok || r.steps === undefined) {
      say(r.error ?? '探针失败', 'error')
      return
    }
    probeSteps.value = r.steps
    const bad = r.steps.filter(s => !s.ok).length
    say(bad === 0 ? '探针完成：' + r.steps.length + ' 步都正常' : '探针完成：' + bad + ' 步失败，详见下方诊断报告', bad === 0 ? 'success' : 'error')
  } catch {
    say('探针失败：网络中断或服务未响应', 'error')
  } finally {
    probing.value = false
  }
}

async function copyReport(): Promise<void> {
  try {
    await navigator.clipboard.writeText(report.value)
    showToast('诊断报告已复制')
  } catch {
    say('浏览器不允许自动复制，请全选下方文本框内容手动复制', 'info')
  }
}

async function saveReport(): Promise<void> {
  try {
    const r = await llmDiagSave(report.value)
    if (r.ok) {
      say('诊断报告已保存到 ' + r.path, 'success')
      showToast('诊断报告已保存')
    } else say(r.error ?? '保存失败', 'error')
  } catch {
    say('保存失败：网络中断或服务未响应', 'error')
  }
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
    baseUrl.value = c.baseUrl
    model.value = c.model
    hasKey.value = c.hasKey
    models.value = c.model !== '' ? [c.model] : []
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

/** 保存配置（密钥留空 = 沿用已保存的）；成功返回 true */
async function save(): Promise<boolean> {
  saving.value = true
  try {
    const r = await llmSaveConfig({ baseUrl: baseUrl.value, apiKey: apiKey.value, model: model.value })
    if (!r.ok) {
      say(r.error ?? '保存失败', 'error')
      return false
    }
    hasKey.value = r.hasKey
    apiKey.value = ''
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
    diag.value = s.diag ?? []
    if (changed) emit('done')   // 行文字变了：让表格文本框重新自适应高度
    if (s.finished === true) {
      stopPolling()
      running.value = false
      store.reportFilesStale = true
      const text = s.cancelled === true
        ? '已停止：完成 ' + done.value + ' 项' + (failedCount.value > 0 ? '，失败 ' + failedCount.value + ' 项' : '')
        : '大模型已生成 ' + done.value + ' 项' + (failedCount.value > 0 ? '，' + failedCount.value + ' 项失败：' + (s.failed?.[0].error ?? '') + '；可点「只重试失败的 ' + failedCount.value + ' 项」' : '')
      say(text, s.cancelled === true ? 'info' : failedCount.value > 0 ? 'error' : 'success')
      showToast(text)
    } else {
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
    stopPolling()
    timer = setInterval(() => { void poll() }, 1000)
    void poll()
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

onBeforeUnmount(stopPolling)
</script>

<template>
  <v-btn
    class="llm-fab" color="primary" variant="flat" rounded="pill" size="large" elevation="6"
    aria-haspopup="dialog" title="配置内网大模型并生成列3 / 列4" @click="openDialog"
  >
    <v-icon start>mdi-robot-outline</v-icon>大模型
  </v-btn>

  <v-dialog v-model="open" max-width="600" :persistent="running">
    <v-card>
      <v-card-title class="llm-title">内网大模型</v-card-title>
      <v-card-text>
        <p class="llm-hint">
          只用于表38 生成：列4「测评结果及符合情况」以规则版为底稿改写；列3 需求描述太多时摘出概括句。生成后可在预览页逐格恢复规则版。
          接口需兼容 OpenAI（/models、/chat/completions）；报告正文是涉密内容，只允许填内网地址。
        </p>
        <v-form @submit.prevent>
          <v-text-field
            v-model="baseUrl" label="Base URL" placeholder="http://10.0.0.10:8000/v1"
            variant="outlined" density="comfortable" autocomplete="off" :disabled="running"
          />
          <v-text-field
            v-model="apiKey" :label="hasKey ? 'API Key（已保存，留空沿用）' : 'API Key（没有鉴权可留空）'" type="password"
            variant="outlined" density="comfortable" autocomplete="off" :disabled="running"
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
        <div class="llm-row mt-3">
          <v-btn variant="tonal" :loading="probing" :disabled="running" @click="probe(false)">连接探针</v-btn>
          <v-btn variant="tonal" :loading="probing" :disabled="running" @click="probe(true)">长度探针</v-btn>
          <v-btn variant="text" :disabled="running" @click="copyReport">复制诊断报告</v-btn>
          <v-btn variant="text" :disabled="running" @click="saveReport">保存到数据目录</v-btn>
        </div>
        <v-textarea v-if="showReport" :model-value="report" label="诊断报告" variant="outlined" density="compact" readonly rows="8" class="mt-2" hide-details />
        <p v-if="showReport" class="llm-hint mt-1">失败项会带出模型输出的开头 60 字（来自文档内容），外发前请看一眼。</p>
        <template v-if="running && total > 0">
          <v-progress-linear :model-value="pct" height="8" rounded class="mt-4" />
          <div class="llm-prog">
            已完成 {{ done }} / {{ total }} 项<template v-if="failedCount > 0">，失败 {{ failedCount }} 项</template>
          </div>
        </template>
        <v-alert v-if="msg !== ''" :type="msgType" variant="tonal" density="compact" class="mt-3">{{ msg }}</v-alert>
      </v-card-text>
      <v-card-actions>
        <v-btn variant="text" :disabled="running" @click="open = false">关闭</v-btn>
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
.llm-fab { position: fixed; right: 28px; bottom: 28px; z-index: 30; }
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

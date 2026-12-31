<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { checkDocx, pickedFile, droppedFile } from '../ui.ts'

/**
 * 统一上传区（各工具第一屏共用，2026-12-29）：点击 / 回车 / 空格选择、拖放、类型与大小预检、错误常驻显示。
 * state 由父组件给：idle = 等待文件；busy = 处理中（不响应）；done = 已完成（点或拖 = 直接换文件）。
 * 校验不过的文件不发到服务端，错误一直显示到下一次选文件。
 * busy 态的进度条是流动条纹（解析耗时事先不知道，不能假装百分比）；阶段文字、已用时与「取消」由父组件给。
 */
const props = withDefaults(defineProps<{
  state: 'idle' | 'busy' | 'done'
  layout?: 'row' | 'center'
  title: string
  hint?: string
  fileName?: string
  /** busy 态：服务端真实阶段文字 / 已用时（秒）/ 是否可取消 */
  stepText?: string
  elapsed?: number
  cancellable?: boolean
  cancelling?: boolean
  /** done 态但流程还没走完（两段上传：记录已放好、还差配对大纲）：沙漏呼吸 + 一条流动的等待条 */
  waiting?: boolean
  note?: string
  busyTitle?: string
  doneTitle?: string
  /** 外部错误（如服务端解析失败），与本组件的校验错误一样常驻显示 */
  error?: string | null
  /** 隐藏文件框的 id（自动化脚本按 id 定位时用，如 trace-record / reg-record） */
  inputId?: string
}>(), {
  layout: 'row', hint: '', fileName: '', stepText: '', elapsed: 0, cancellable: false, cancelling: false, waiting: false, note: '',
  busyTitle: '正在解析…', doneTitle: '解析完成', error: null, inputId: undefined
})

const emit = defineEmits<{ select: [file: File]; reject: [message: string]; cancel: [] }>()

const input = ref<HTMLInputElement | null>(null)
/** 拖入深度计数：经过子元素时 dragleave 会误报「离开」，用计数避免高亮闪烁 */
const dragDepth = ref(0)
const localError = ref('')
const dragging = computed(() => dragDepth.value > 0)
const shownError = computed(() => localError.value !== '' ? localError.value : (props.error ?? ''))

watch(() => props.state, s => { if (s === 'busy') localError.value = '' })
watch(() => props.error, () => { localError.value = '' })

function open(): void {
  if (props.state === 'busy') return
  input.value?.click()
}

async function take(f: File | null): Promise<void> {
  if (f === null || props.state === 'busy') return
  const err = await checkDocx(f)
  if (err !== null) {
    localError.value = err
    emit('reject', err)
    return
  }
  localError.value = ''
  emit('select', f)
}

function onPick(e: Event): void { void take(pickedFile(e)) }
function onDrop(e: DragEvent): void { dragDepth.value = 0; void take(droppedFile(e)) }
function onDragEnter(): void { if (props.state !== 'busy') dragDepth.value++ }
function onDragLeave(): void { dragDepth.value = Math.max(0, dragDepth.value - 1) }
</script>

<template>
  <div class="uz">
    <div
      class="uz-zone" :class="[layout, { over: dragging, busy: state === 'busy' }]"
      role="button" tabindex="0" :aria-busy="state === 'busy'"
      @click="open" @keydown.enter.prevent="open" @keydown.space.prevent="open"
      @dragenter.prevent="onDragEnter" @dragover.prevent @dragleave.prevent="onDragLeave" @drop.prevent="onDrop"
    >
      <template v-if="state === 'idle'">
        <div class="uz-icon"><v-icon :size="layout === 'center' ? 30 : 22">mdi-cloud-upload</v-icon></div>
        <div class="uz-copy">
          <div class="uz-title">{{ title }}</div>
          <div v-if="hint" class="uz-hint">{{ hint }}</div>
        </div>
        <div v-if="layout === 'row'" class="uz-side">
          <span class="uz-type">.DOCX</span>
          <span class="uz-link">选择文件</span>
        </div>
      </template>
      <template v-else-if="state === 'busy'">
        <div class="uz-busy">
          <div class="uz-title">{{ busyTitle }}</div>
          <div v-if="fileName" class="uz-hint">文件：<b>{{ fileName }}</b></div>
          <div class="uz-bar flow"><i /></div>
          <div class="uz-status" aria-live="polite">
            <span v-if="stepText" class="uz-step">{{ stepText }}</span>
            <span v-if="elapsed > 0" class="uz-time">已用时 {{ elapsed }} 秒</span>
            <button v-if="cancellable" type="button" class="uz-cancel" :disabled="cancelling" @click.stop="emit('cancel')">
              {{ cancelling ? '正在取消…' : '取消' }}
            </button>
          </div>
          <div v-if="note" class="uz-note">{{ note }}</div>
        </div>
      </template>
      <template v-else>
        <div class="uz-icon ok" :class="{ wait: waiting }"><v-icon :size="layout === 'center' ? 28 : 22">{{ waiting ? 'mdi-timer-sand' : 'mdi-check' }}</v-icon></div>
        <div class="uz-copy">
          <div class="uz-title">{{ doneTitle }}</div>
          <div v-if="fileName" class="uz-hint">文件：<b>{{ fileName }}</b></div>
          <div v-if="waiting" class="uz-wait" aria-hidden="true"><i /></div>
        </div>
        <button type="button" class="uz-repick" @click.stop="open">
          <v-icon size="14">mdi-refresh</v-icon>重新选择
        </button>
      </template>
    </div>
    <input :id="inputId" ref="input" type="file" accept=".docx" hidden @change="onPick" />
    <v-alert v-if="shownError !== ''" type="error" variant="tonal" density="compact" class="uz-err">{{ shownError }}</v-alert>
  </div>
</template>

<style scoped>
.uz-zone {
  position: relative; display: flex; cursor: pointer;
  border: 1px dashed var(--cn-accent-line); border-radius: var(--cn-r-3);
  background: rgba(255, 255, 255, 0.62);
  box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.4);
  transition: border-color var(--cn-dur-2) var(--cn-ease-out), background var(--cn-dur-2) var(--cn-ease-out);
}
.v-theme--dark .uz-zone { background: rgba(14, 29, 47, 0.55); box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.03); }
.uz-zone:hover, .uz-zone.over { border-color: var(--cn-accent); background: var(--cn-accent-soft); }
.uz-zone:focus-visible { outline: 2px solid var(--cn-accent); outline-offset: 2px; }
.uz-zone.busy { cursor: default; }
.uz-zone.busy:hover { border-color: var(--cn-accent-line); background: rgba(255, 255, 255, 0.62); }
.v-theme--dark .uz-zone.busy:hover { background: rgba(14, 29, 47, 0.55); }

/* row：左图标 + 中间文案 + 右侧格式与入口；center：图标在上、文案居中 */
.uz-zone.row { min-height: 124px; padding: 22px 24px; align-items: center; gap: 16px; }
.uz-zone.center { min-height: 150px; padding: 22px; flex-direction: column; justify-content: center; align-items: center; gap: 8px; text-align: center; }

.uz-icon {
  flex: none; display: grid; place-items: center;
  color: var(--cn-accent); background: var(--cn-accent-soft);
  border: 1px solid var(--cn-accent-line); border-radius: 10px;
}
.uz-zone.row .uz-icon { width: 48px; height: 48px; }
.uz-zone.center .uz-icon { width: 60px; height: 60px; border-radius: 14px; }
.uz-icon.ok { color: var(--cn-success); background: var(--cn-success-soft); border-color: #a6d7bf; }
/* 等待另一半（两段上传的中间态）：沙漏呼吸 + 流动的等待条，说明流程没卡住、还差一步 */
.uz-icon.wait { color: var(--cn-accent); background: var(--cn-accent-soft); border-color: var(--cn-accent-line); animation: uz-breathe 1.6s ease-in-out infinite; }
@keyframes uz-breathe { 0%, 100% { opacity: 1; } 50% { opacity: 0.55; } }
.uz-wait { position: relative; height: 4px; margin-top: 8px; width: min(260px, 100%); border-radius: 2px; background: var(--cn-border); overflow: hidden; }
.uz-wait i { display: block; width: 36%; height: 100%; background: var(--cn-accent); border-radius: inherit; animation: uz-flow 1.3s linear infinite; }
.uz-zone.center .uz-wait { margin-left: auto; margin-right: auto; }
@media (prefers-reduced-motion: reduce) { .uz-icon.wait { animation: none; } .uz-wait i { animation-duration: 2.6s; } }

.uz-copy { flex: 1; min-width: 0; }
.uz-zone.center .uz-copy { flex: none; }
.uz-title { font-size: 15px; font-weight: 650; color: var(--cn-fg); }
.uz-zone.center .uz-title { margin-top: 4px; font-size: 14px; }
.uz-hint { margin-top: 4px; font-size: 12px; line-height: 1.6; color: var(--cn-muted); }
.uz-zone.center .uz-hint { font-size: 11.5px; max-width: 620px; }
.uz-hint b { color: var(--cn-fg-soft); font-weight: 600; }

.uz-side { flex: none; display: flex; flex-direction: column; align-items: flex-end; gap: 6px; }
.uz-type { color: var(--cn-subtle); font-family: var(--cn-font-mono); font-size: 10px; letter-spacing: 0.08em; }
.uz-link { color: var(--cn-accent-text); font-size: 12px; font-weight: 650; }

.uz-busy { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 6px; }
.uz-zone.center .uz-busy { flex: none; align-items: center; }
.uz-bar { height: 5px; border-radius: 3px; background: var(--cn-border); overflow: hidden; }
.uz-zone.row .uz-bar { max-width: 420px; }
.uz-zone.center .uz-bar { width: min(420px, 100%); margin-top: 2px; }
.uz-bar i { display: block; height: 100%; background: var(--cn-accent); border-radius: inherit; }
/* 流动条纹：解析耗时事先未知，不给假百分比 */
.uz-bar.flow i { width: 36%; animation: uz-flow 1.3s linear infinite; }
@keyframes uz-flow { from { transform: translateX(-100%); } to { transform: translateX(280%); } }
@media (prefers-reduced-motion: reduce) { .uz-bar.flow i { animation-duration: 2.6s; } }
.uz-status { display: flex; align-items: center; gap: 10px; min-height: 28px; font-size: 11.5px; color: var(--cn-muted); }
.uz-zone.center .uz-status { justify-content: center; }
.uz-step { color: var(--cn-fg-soft); }
.uz-time { font-variant-numeric: tabular-nums; }
.uz-cancel {
  flex: none; min-height: 26px; padding: 0 12px;
  border: 1px solid var(--cn-control-line); border-radius: var(--cn-r-2);
  background: var(--cn-surface); color: var(--cn-fg-soft); font: inherit; font-size: 11.5px; cursor: pointer;
  transition: border-color var(--cn-dur-1) var(--cn-ease-out), color var(--cn-dur-1) var(--cn-ease-out), background var(--cn-dur-1) var(--cn-ease-out);
}
.uz-cancel:hover:not(:disabled) { border-color: var(--cn-danger); color: var(--cn-danger-text); background: var(--cn-danger-soft); }
.uz-cancel:disabled { opacity: 0.6; cursor: default; }
.uz-note { font-size: 11.5px; color: var(--cn-warning-text); font-weight: 550; }

.uz-repick {
  flex: none; display: inline-flex; align-items: center; gap: 4px;
  border: 0; background: none; color: var(--cn-accent-text); font-size: 12px; cursor: pointer;
}
.uz-repick:hover { text-decoration: underline; }
.uz-err { margin-top: 10px; font-size: 12px; }
</style>

<script setup lang="ts">
import { computed } from 'vue'
import type { CaseRow } from '../types.ts'
import { stepSuspectActive, remapDismissed } from '../suspect.ts'
import { store, showToastAction } from '../store.ts'

const props = defineProps<{ row: CaseRow }>()
const emit = defineEmits<{ changed: [] }>()

function isSuspect(idx: number): boolean {
  const s = props.row.steps[idx]
  if (props.row.dismissedSuspects.includes(s.no)) return false
  return stepSuspectActive(props.row, s)
}

function suspectReason(idx: number): string {
  const s = props.row.steps[idx]
  if (!s.expect.trim()) return '期望结果为空'
  return s.suspect ?? ''
}

function dismiss(idx: number): void {
  props.row.dismissedSuspects.push(props.row.steps[idx].no)
  emit('changed')
}

function onPaste(e: ClipboardEvent): void {
  e.preventDefault()
  const text = e.clipboardData?.getData('text') ?? ''
  document.execCommand('insertText', false, text)
}

function onBlur(e: FocusEvent, idx: number, field: 'action' | 'expect'): void {
  const el = e.target as HTMLElement
  props.row.steps[idx][field] = el.innerText
  emit('changed')
}
/** Esc：放弃这次编辑（模型值还是进入编辑前的文字），格子恢复原样后失焦 */
function onEsc(e: KeyboardEvent, idx: number, field: 'action' | 'expect'): void {
  const el = e.target as HTMLElement
  el.textContent = props.row.steps[idx][field]
  el.blur()
}

const suspectCount = computed(() => props.row.steps.reduce((n, _s, i) => n + (isSuspect(i) ? 1 : 0), 0))

function addRow(idx: number): void {
  const no = props.row.steps[idx].no
  props.row.steps.splice(idx + 1, 0, { no: no + 1, action: '', expect: '', actual: '', result: '通过' })
  props.row.dismissedSuspects = remapDismissed(props.row.dismissedSuspects, 'insert', idx)
  renumber()
  emit('changed')
}
/** 删行可撤销：提示里带「撤销」（2026-12-31 易用性优化）。撤销绑在删的那一行上，中途切了用例也不会插错地方 */
function delRow(idx: number): void {
  if (props.row.steps.length <= 1) return
  const row = props.row
  const step = { ...row.steps[idx] }
  row.steps.splice(idx, 1)
  row.dismissedSuspects = remapDismissed(row.dismissedSuspects, 'delete', idx)
  renumber()
  emit('changed')
  showToastAction('已删除第 ' + (idx + 1) + ' 步', '撤销', () => {
    const at = Math.min(idx, row.steps.length)
    row.steps.splice(at, 0, step)
    row.dismissedSuspects = remapDismissed(row.dismissedSuspects, 'insert', at)
    renumber()
    emit('changed')
  })
}
function moveRow(idx: number, dir: -1 | 1): void {
  const j = idx + dir
  if (j < 0 || j >= props.row.steps.length) return
  const arr = props.row.steps
  const tmp = arr[idx]
  arr[idx] = arr[j]
  arr[j] = tmp
  props.row.dismissedSuspects = remapDismissed(props.row.dismissedSuspects, 'swap', idx, dir)
  renumber()
  emit('changed')
}
function renumber(): void {
  props.row.steps.forEach((s, i) => (s.no = i + 1))
}
</script>

<template>
  <!-- 窄屏（两栏收成单列后）表格保底宽度，横向滚动而不是把“期望结果”挤成竖排 -->
  <div class="steps-scroll">
    <table class="steps">
    <colgroup><col class="c-no"><col class="c-act"><col><col class="c-ops"></colgroup>
    <thead>
      <tr><th class="c">序号</th><th>输入及操作</th><th>期望结果与评估标准</th><th class="c">操作</th></tr>
    </thead>
    <tbody>
      <tr v-for="(s, i) in row.steps" :key="i" :class="{ suspect: isSuspect(i), flash: store.suspectFlash === i }">
        <td class="c no u-mono">{{ i + 1 }}</td>
        <td>
          <div class="edit" contenteditable="true" @paste="onPaste" @blur="onBlur($event, i, 'action')" @keydown.esc.prevent="onEsc($event, i, 'action')">{{ s.action }}</div>
        </td>
        <td>
          <div class="edit" contenteditable="true" @paste="onPaste" @blur="onBlur($event, i, 'expect')" @keydown.esc.prevent="onEsc($event, i, 'expect')">{{ s.expect }}</div>
          <div v-if="isSuspect(i)" class="sus-tag">
            <v-icon size="12">mdi-alert</v-icon>
            切分可疑 · {{ suspectReason(i) }}
            <button class="fix" @click="dismiss(i)">确认无误</button>
          </div>
        </td>
        <td class="c ops">
          <div class="ops-box">
            <v-btn icon size="x-small" variant="text" title="上移" aria-label="上移一步" :disabled="i === 0" @click="moveRow(i, -1)"><v-icon size="14">mdi-arrow-up</v-icon></v-btn>
            <v-btn icon size="x-small" variant="text" title="下移" aria-label="下移一步" :disabled="i === row.steps.length - 1" @click="moveRow(i, 1)"><v-icon size="14">mdi-arrow-down</v-icon></v-btn>
            <v-btn icon size="x-small" variant="text" title="在下方插入" aria-label="在下方插入一行" @click="addRow(i)"><v-icon size="14">mdi-plus</v-icon></v-btn>
            <v-btn icon size="x-small" variant="text" title="删除本行" aria-label="删除本行" :disabled="row.steps.length <= 1" @click="delRow(i)"><v-icon size="14">mdi-delete-outline</v-icon></v-btn>
          </div>
        </td>
      </tr>
    </tbody>
  </table>
  </div>
  <div v-if="suspectCount > 0" class="sus-note">有 {{ suspectCount }} 步切分可疑，请逐条确认或修改</div>
</template>

<style scoped>
.steps-scroll { overflow-x: auto; }
.steps { width: 100%; min-width: 720px; border-collapse: collapse; table-layout: fixed; }
.steps th {
  height: 38px;
  text-align: left; font-size: 12.5px; font-weight: 600; white-space: nowrap;
  padding: 0 12px;
  background: #f5f9fd;
  border-bottom: 1px solid var(--cn-row-line);
  color: #4c617b;
}
.v-theme--dark .steps th { background: #172a43; color: #b7c9dc; }
.steps td {
  height: 42px;
  padding: 6px 12px; vertical-align: middle;
  border-bottom: 1px solid var(--cn-row-line);
  font-size: 13px; line-height: 1.55; color: var(--cn-fg);
}
.steps tbody tr:hover:not(.suspect) td { background: var(--cn-hover-bg); }
.v-theme--dark .steps tbody tr:hover:not(.suspect) td { background: var(--cn-accent-soft); }
.steps tr:last-child td { border-bottom: none; }
.c { text-align: center; }
.c-no { width: 48px; }
td.no { color: var(--cn-accent-text); font-weight: 650; font-size: 12px; }
.c-act { width: 42%; }
/* 操作列：4×32 + gap6 + 盒内边距 = 138，列宽 156（v5 评审值） */
.c-ops { width: 156px; }
.edit { outline: none; cursor: text; min-height: 22px; }
.edit {
  padding: 2px 6px;
  border: 1px dashed transparent;
  border-radius: var(--cn-r-1);
  transition: border-color var(--cn-dur-1) var(--cn-ease-out), background var(--cn-dur-1) var(--cn-ease-out);
}
.edit:hover { border-color: var(--cn-border-strong); background: var(--cn-surface-soft); }
.edit:focus { border: 1px solid var(--cn-accent); box-shadow: 0 0 0 3px rgba(47, 128, 232, 0.16); background: var(--cn-surface); }
.v-theme--dark .edit:focus { box-shadow: 0 0 0 3px rgba(101, 169, 244, 0.22); }
tr.suspect td { background: var(--cn-danger-soft); }
tr.suspect td:first-child { box-shadow: inset 3px 0 0 var(--cn-danger); }
.sus-tag {
  display: inline-flex; align-items: center; gap: 4px; margin-top: 5px;
  font-size: 10.5px; color: var(--cn-danger-text);
  background: rgba(168, 59, 52, 0.1); border-radius: 999px; padding: 2px 9px;
}
.v-theme--dark .sus-tag { background: rgba(255, 147, 139, 0.12); }
.fix { margin-left: 4px; text-decoration: underline; text-underline-offset: 3px; font-size: 10.5px; color: var(--cn-accent-text); }
.ops { width: 156px; padding-left: 4px; padding-right: 6px; text-align: right; }
.steps th.c:last-child { text-align: right; }
.ops .ops-box {
  display: inline-flex; gap: 2px;
  background: var(--cn-surface-soft);
  border-radius: var(--cn-r-2); padding: 2px;
}
.ops .ops-box .v-btn { --v-btn-size: 24px; height: 32px; width: 32px; color: var(--cn-muted); }
.sus-note {
  font-size: 11px; color: var(--cn-danger-text);
  padding: 8px 12px; border-top: 1px dashed rgba(168, 59, 52, 0.35);
}
tr.suspect.flash td { animation: sus-flash 1.6s ease-out; }
@keyframes sus-flash {
  0% { box-shadow: inset 0 0 0 2px var(--cn-danger); }
  100% { box-shadow: inset 0 0 0 2px transparent; }
}
</style>

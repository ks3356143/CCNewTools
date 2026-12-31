<script setup lang="ts">
import { ref, computed, nextTick, onMounted, onBeforeUnmount, watch } from 'vue'
import { store, showToast, showError } from '../store.ts'
import { reportSaveEdit, reportClearEdits, reportExport, reportEditsSettled, downloadBase64, type ReportPreviewRow } from '../api.ts'
import { useConfirmTimer } from '../ui.ts'
import LlmPanel from '../components/LlmPanel.vue'

/** 工具四 第 2 页（V2）：表38 预览与人工编辑。列3 / 列4 可改，失焦自动保存；
 *  「按修改导出报告」按改后的文字重新出报告（覆盖上一份），报告里不留修改痕迹。 */
const result = computed(() => store.reportResult)
const rows = computed(() => result.value?.rows ?? [])
const editedCount = computed(() => rows.value.filter(r => r.edited3 || r.edited4).length)
const exporting = ref(false)
const clearing = ref(false)
/** 大模型生成列4 进行中（结果回来会整表覆盖，期间同样锁住输入） */
const llmRunning = ref(false)
/** 导出 / 全部恢复 / 大模型生成进行中：锁住输入，免得请求在途时又改出界面与报告不一致的内容 */
const busy = computed(() => exporting.value || clearing.value || llmRunning.value)
const clearArmed = ref(false)
const confirmClear = useConfirmTimer(() => { clearArmed.value = false })

// —— 筛选与搜索（2026-12-31 易用性优化）：行多时快速找到刚改过的行 ——
const filter = ref<'all' | 'edited' | 'llm'>('all')
const q = ref('')
const llmCount = computed(() => rows.value.filter(r => r.llm3 !== undefined || r.llm4 !== undefined).length)
const shownRows = computed(() => {
  const k = q.value.trim().toLowerCase()
  return rows.value.filter(r => {
    if (filter.value === 'edited' && !(r.edited3 || r.edited4)) return false
    if (filter.value === 'llm' && r.llm3 === undefined && r.llm4 === undefined) return false
    if (k === '') return true
    return (String(r.no) + ' ' + r.source + ' ' + r.col3 + ' ' + r.col4).toLowerCase().includes(k)
  })
})
/** 展开看规则版原文的格子（键 = 行键 + 列号） */
const showRule = ref(new Set<string>())
function toggleRule(key: string, which: 3 | 4): void {
  const next = new Set(showRule.value)
  const k = key + ':' + which
  if (next.has(k)) next.delete(k)
  else next.add(k)
  showRule.value = next
}

const DESC_LABEL: Record<string, string> = { brief: '精简', smart: '智能精简', clip: '400 字截断', full: '全文保留' }
const PROOF_LABEL: Record<string, string> = { lines: '逐子项分行', merged: '合并成段' }
const settingText = computed(() => {
  const s = result.value?.settings
  return s === undefined
    ? ''
    : `当前报告按 需求描述「${DESC_LABEL[s.descMode] ?? s.descMode}」· 测评结果「${PROOF_LABEL[s.proofMode] ?? s.proofMode}」生成；换设置请回第一页重新生成`
})

/** 行多时只渲染前 200 行，点「再显示」继续（上千行时几千个文本框同屏会卡）；筛选或搜索变了回到前 200 行 */
const ROW_STEP = 200
const rowLimit = ref(ROW_STEP)
const visibleRows = computed(() => shownRows.value.slice(0, rowLimit.value))
watch([filter, q, rows], () => { rowLimit.value = ROW_STEP })
watch(visibleRows, () => { void nextTick(sizeAll) })

function fit(el: HTMLTextAreaElement): void {
  el.style.height = 'auto'
  el.style.height = el.scrollHeight + 'px'
}
function sizeAll(): void {
  document.querySelectorAll<HTMLTextAreaElement>('.pv-cell textarea').forEach(fit)
}
/** 文件落在页面任意处都不能让浏览器直接打开它、离开应用（结果只在内存里） */
function swallow(e: DragEvent): void {
  e.preventDefault()
}
/** Ctrl+S：把还没到 800ms 的输入立刻存掉（顺手挡掉浏览器的「保存网页」） */
function onKey(e: KeyboardEvent): void {
  if (!(e.ctrlKey || e.metaKey) || e.altKey || (e.key !== 's' && e.key !== 'S')) return
  e.preventDefault()
  flushPending()
  showToast('已保存')
}
onMounted(() => {
  void nextTick(sizeAll)
  window.addEventListener('resize', sizeAll)
  window.addEventListener('pagehide', flushSync)
  window.addEventListener('dragover', swallow)
  window.addEventListener('drop', swallow)
  window.addEventListener('keydown', onKey)
})
onBeforeUnmount(() => {
  flushPending() // 离开第 2 页时把还没到 800ms 的输入存掉
  window.removeEventListener('resize', sizeAll)
  window.removeEventListener('pagehide', flushSync)
  window.removeEventListener('dragover', swallow)
  window.removeEventListener('drop', swallow)
  window.removeEventListener('keydown', onKey)
})

/** 还没存成功的行（网络中断等）：改动留在格子里，下次失焦或导出时重试 */
const dirty = new Set<string>()
/** 输入后 800ms 自动存一次（失焦前就关标签页 / 浏览器后退也不丢） */
const pending = new Map<HTMLTextAreaElement, { r: ReportPreviewRow; which: 3 | 4; timer: ReturnType<typeof setTimeout> }>()
function onInput(r: ReportPreviewRow, e: Event, which: 3 | 4): void {
  const el = e.target as HTMLTextAreaElement
  fit(el)
  r.llm3 = undefined // 人工动过这一行：不再算大模型初稿（服务端保存时也会清掉标记）
  r.llm4 = undefined
  clearTimeout(pending.get(el)?.timer)
  pending.set(el, { r, which, timer: setTimeout(() => { pending.delete(el); void saveRow(r, el, which) }, 800) })
}
function onChange(r: ReportPreviewRow, e: Event, which: 3 | 4): void {
  void saveRow(r, e.target as HTMLTextAreaElement, which)
}
/** 把还没到 800ms 的输入立刻存掉（导出 / 全部恢复前调用） */
function flushPending(): void {
  for (const [el, p] of [...pending]) {
    clearTimeout(p.timer)
    pending.delete(el)
    void saveRow(p.r, el, p.which)
  }
}
/** 关标签页 / 刷新前同步存掉还没到 800ms 的输入（工具一同款兜底：本机回环同步写必达） */
function flushSync(): void {
  const key = result.value?.editKey
  for (const [el, p] of [...pending]) {
    clearTimeout(p.timer)
    pending.delete(el)
    const r = p.r
    if (p.which === 3) { r.col3 = el.value; r.edited3 = true } else { r.col4 = el.value; r.edited4 = true }
    if (key === undefined) continue
    try {
      const xhr = new XMLHttpRequest()
      xhr.open('POST', '/api/report/edits', false)
      xhr.setRequestHeader('content-type', 'application/json')
      xhr.send(JSON.stringify({ editKey: key, rowKey: r.key, col3: r.edited3 ? r.col3 : null, col4: r.edited4 ? r.col4 : null }))
    } catch {
      // 卸载路径尽力而为：失败无法补救，也不能阻塞页面关闭
    }
  }
}

/** 行状态落盘（null = 该列用规则版）。服务端拒绝 → 退回原样；网络中断 → 留在格子里待重试 */
async function persist(r: ReportPreviewRow, revert?: { which: 3 | 4; old: string; was: boolean }): Promise<void> {
  const key = result.value?.editKey
  if (key === undefined) return
  let res: { ok: boolean; error?: string }
  try {
    res = await reportSaveEdit(key, r.key, r.edited3 ? r.col3 : null, r.edited4 ? r.col4 : null)
  } catch {
    dirty.add(r.key)
    showError('保存失败（网络中断），改动仍留在格子里，下次失焦或导出时重试')
    return
  }
  if (res.ok) {
    dirty.delete(r.key)
    store.reportFilesStale = true
    return
  }
  showError('保存失败：' + (res.error ?? '未知错误'))
  if (revert !== undefined) {
    if (revert.which === 3) { r.col3 = revert.old; r.edited3 = revert.was } else { r.col4 = revert.old; r.edited4 = revert.was }
    void nextTick(sizeAll)
  }
}
async function saveRow(r: ReportPreviewRow, el: HTMLTextAreaElement, which: 3 | 4): Promise<void> {
  const p = pending.get(el)
  if (p !== undefined) {
    clearTimeout(p.timer)
    pending.delete(el)
  }
  const v = el.value
  const old = which === 3 ? r.col3 : r.col4
  if (v === old && !dirty.has(r.key)) return
  if (v === old) {
    await persist(r)
    return
  }
  const was = which === 3 ? r.edited3 : r.edited4
  if (which === 3) { r.col3 = v; r.edited3 = true } else { r.col4 = v; r.edited4 = true }
  await persist(r, { which, old, was })
}
async function restoreCol(r: ReportPreviewRow, which: 3 | 4): Promise<void> {
  const old = which === 3 ? r.col3 : r.col4
  const was = which === 3 ? r.edited3 : r.edited4
  if (which === 3) { r.col3 = r.rule3; r.edited3 = false } else { r.col4 = r.rule4; r.edited4 = false }
  await persist(r, { which, old, was })
  await nextTick(sizeAll)
}
async function clearAllEdits(): Promise<void> {
  if (!clearArmed.value) {
    clearArmed.value = true
    confirmClear.start()
    return
  }
  confirmClear.stop()
  clearArmed.value = false
  const key = result.value?.editKey
  if (key === undefined || busy.value) return
  clearing.value = true
  try {
    flushPending()
    const res = await reportClearEdits(key)
    if (!res.ok) {
      showError(res.error ?? '恢复失败')
      return
    }
    for (const r of rows.value) {
      r.col3 = r.rule3
      r.col4 = r.rule4
      r.edited3 = false
      r.edited4 = false
    }
    dirty.clear()
    store.reportFilesStale = true
    await nextTick(sizeAll)
  } catch {
    showError('恢复失败：网络中断或服务未响应')
  } finally {
    clearing.value = false
  }
}
/** 按人工编辑重新出报告（覆盖上一份），成功后浏览器直接下载 */
async function exportReport(): Promise<void> {
  const cur = result.value
  if (cur?.editKey === undefined || cur.settings === undefined || busy.value) return
  exporting.value = true
  try {
    // 导出必须包含最后一改：没到 800ms 的输入立刻存、没存成功的行重试，再等保存队列清空
    flushPending()
    for (const key of [...dirty]) {
      const r = cur.rows?.find(x => x.key === key)
      if (r !== undefined) await persist(r)
    }
    await reportEditsSettled()
    if (dirty.size > 0) {
      showError('有改动还没保存成功，请稍后重试')
      return
    }
    const r = await reportExport(cur.editKey, cur.settings.descMode, cur.settings.proofMode)
    if (!r.ok) {
      showError(r.miss === true ? '服务已重启或设置已变更，请回第一页重新生成后再导出' : r.error ?? '导出失败')
      return
    }
    if (r.saveNote) showToast(r.saveNote)
    cur.files = r.files
    store.reportFilesStale = false
    const f = r.files[0]
    if (f?.doc !== undefined) {
      downloadBase64(f.doc, f.name)
      showToast('已按修改导出并开始下载')
    } else {
      showError('未收到浏览器下载数据，请到数据目录生成文件夹查找或重试')
    }
  } catch {
    showError('导出失败：网络中断或服务未响应')
  } finally {
    exporting.value = false
  }
}
</script>

<template>
  <div class="amb-wrap">
    <div class="wrap">
      <div class="hero">
        <h1 class="amb-title">表38 预览与人工编辑</h1>
        <p>列3、列4 可直接改，失焦自动保存；改过的格可单格或全部恢复规则版。「按修改导出报告」按改后的文字重新出报告并覆盖上一份，报告里不留修改痕迹。</p>
      </div>

      <div v-if="rows.length === 0" class="empty">
        <p>{{ result === null ? '还没有生成报告。' : '当前报告没有表38 行（大纲里只有文档审查、静态分析等静态类型测试项时会出现）。' }}</p>
        <v-btn color="primary" variant="tonal" @click="store.reportScreen = 1">回第一页</v-btn>
      </div>

      <div v-else class="pv">
        <div class="pv-head">
          <span class="pv-title">共 {{ rows.length }} 行，已人工修改 {{ editedCount }} 行</span>
          <span class="pv-note">{{ settingText }}</span>
          <span class="pv-acts">
            <v-btn v-if="editedCount > 0" size="small" variant="text" color="error" :disabled="busy" :class="{ armed: clearArmed }" @click="clearAllEdits">
              {{ clearArmed ? '确认全部恢复？' : '全部恢复规则版' }}
            </v-btn>
            <v-btn size="small" color="primary" variant="tonal" :loading="exporting" :disabled="clearing" @click="exportReport">
              <v-icon size="15" class="mr-1">mdi-file-export</v-icon>按修改导出报告
            </v-btn>
            <v-btn size="small" variant="text" @click="store.reportScreen = 1">返回</v-btn>
          </span>
        </div>
        <div class="pv-filter">
          <button type="button" class="chip" :class="{ on: filter === 'all' }" @click="filter = 'all'">全部 {{ rows.length }}</button>
          <button type="button" class="chip" :class="{ on: filter === 'edited' }" @click="filter = 'edited'">已修改 {{ editedCount }}</button>
          <button type="button" class="chip" :class="{ on: filter === 'llm' }" @click="filter = 'llm'">大模型初稿 {{ llmCount }}</button>
          <input v-model="q" class="s-input" placeholder="搜索行号 / 来源 / 指标 / 结果" aria-label="搜索预览行" />
          <span v-if="filter !== 'all' || q.trim() !== ''" class="pv-count">显示 {{ shownRows.length }} / {{ rows.length }} 行</span>
        </div>
        <div class="pv-table">
          <div class="pv-row pv-th">
            <span>序号</span>
            <span>功能性能指标来源</span>
            <span>功能性能指标（可改）</span>
            <span>测评结果及符合情况（可改）</span>
          </div>
          <div v-if="shownRows.length === 0" class="pv-none">没有符合筛选条件的行</div>
          <div v-for="r in visibleRows" :key="r.key" class="pv-row">
            <span class="pv-no">{{ r.no }}</span>
            <span class="pv-src" data-label="功能性能指标来源">{{ r.source }}</span>
            <div class="pv-cell" :class="{ edited: r.edited3 }" data-label="功能性能指标（可改）">
              <textarea :value="r.col3" rows="1" spellcheck="false" :disabled="busy" :aria-label="'第 ' + r.no + ' 行 功能性能指标'" @input="onInput(r, $event, 3)" @change="onChange(r, $event, 3)"></textarea>
              <div v-if="r.edited3" class="pv-tag">{{ r.llm3 === undefined ? '已人工修改' : '大模型初稿（' + r.llm3 + '）' }}<button type="button" @click="restoreCol(r, 3)">恢复规则版</button><button type="button" @click="toggleRule(r.key, 3)">{{ showRule.has(r.key + ':3') ? '收起规则版' : '查看规则版' }}</button></div>
              <div v-if="r.edited3 && showRule.has(r.key + ':3')" class="pv-rule"><b>规则版</b>{{ r.rule3 || '（空）' }}</div>
            </div>
            <div class="pv-cell" :class="{ edited: r.edited4 }" data-label="测评结果及符合情况（可改）">
              <textarea :value="r.col4" rows="1" spellcheck="false" :disabled="busy" :aria-label="'第 ' + r.no + ' 行 测评结果及符合情况'" @input="onInput(r, $event, 4)" @change="onChange(r, $event, 4)"></textarea>
              <div v-if="r.edited4" class="pv-tag">{{ r.llm4 === undefined ? '已人工修改' : '大模型初稿（' + r.llm4 + '）' }}<button type="button" @click="restoreCol(r, 4)">恢复规则版</button><button type="button" @click="toggleRule(r.key, 4)">{{ showRule.has(r.key + ':4') ? '收起规则版' : '查看规则版' }}</button></div>
              <div v-if="r.edited4 && showRule.has(r.key + ':4')" class="pv-rule"><b>规则版</b>{{ r.rule4 || '（空）' }}</div>
            </div>
          </div>
        </div>
        <div v-if="shownRows.length > visibleRows.length" class="pv-more">
          <button type="button" class="u-more" @click="rowLimit += ROW_STEP">
            再显示 {{ Math.min(ROW_STEP, shownRows.length - visibleRows.length) }} 行（已显示 {{ visibleRows.length }} / {{ shownRows.length }} 行）
          </button>
        </div>
      </div>

      <div class="foot">离线运行，文档内容不出本机。改动随大纲项目存在 数据/ 目录。</div>
    </div>
    <LlmPanel v-if="rows.length > 0" v-model:running="llmRunning" @flush="flushPending" @done="sizeAll" />
  </div>
</template>

<style scoped>
.wrap { position: relative; width: 100%; max-width: 1240px; margin: 0 auto; padding: 24px 24px 30px; }
.hero { text-align: left; margin-bottom: 14px; }
.hero h1 { margin: 0; font-family: var(--cn-font-display); font-size: 24px; font-weight: 650; letter-spacing: -0.025em; color: var(--cn-fg); }
.hero p { margin: 7px 0 0; color: var(--cn-muted); font-size: 12px; line-height: 1.7; }

.empty {
  display: flex; flex-direction: column; align-items: flex-start; gap: 10px; padding: 28px 20px;
  border: 1px dashed var(--cn-border-strong); border-radius: var(--cn-r-3); color: var(--cn-muted); font-size: 13px;
}
.empty p { margin: 0; }

.pv { border: 1px solid var(--cn-border); border-radius: var(--cn-r-3); background: var(--cn-surface); }
.pv-head { display: flex; align-items: center; flex-wrap: wrap; gap: 8px 12px; padding: 12px 16px; }
.pv-title { font-size: 13px; font-weight: 650; color: var(--cn-fg); }
.pv-note { flex: 1; min-width: 0; font-size: 11.5px; color: var(--cn-muted); }
.pv-acts { display: flex; align-items: center; gap: 6px; margin-left: auto; }
.pv-filter { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; padding: 0 16px 10px; }
.chip {
  padding: 4px 10px; cursor: pointer; min-height: 26px;
  color: var(--cn-fg-soft); font-size: 11.5px; background: var(--cn-surface-soft);
  border: 1px solid var(--cn-border); border-radius: var(--cn-r-1);
}
.chip.on { color: var(--cn-accent-text); background: var(--cn-accent-soft); border-color: var(--cn-accent-line); }
.chip:focus-visible { outline: 2px solid var(--cn-accent); outline-offset: 1px; }
.s-input {
  flex: 0 1 240px; min-width: 160px; padding: 5px 10px;
  border: 1px solid var(--cn-border); border-radius: 999px;
  background: var(--cn-surface); color: var(--cn-fg-soft); font-size: 11.5px;
}
.s-input:focus { outline: none; border-color: var(--cn-accent); box-shadow: 0 0 0 3px rgba(47, 128, 232, 0.16); }
.pv-count { font-size: 11.5px; color: var(--cn-muted); font-variant-numeric: tabular-nums; }
.pv-none { padding: 22px 16px; color: var(--cn-muted); font-size: 12.5px; text-align: center; }
.pv-more { padding: 4px 16px 12px; }
.pv-rule {
  margin: 0 6px 6px; padding: 6px 8px; white-space: pre-wrap; word-break: break-all;
  border-left: 2px solid var(--cn-border-strong); background: var(--cn-surface-soft);
  color: var(--cn-muted); font-size: 11.5px; line-height: 1.6;
}
.pv-rule b { margin-right: 6px; color: var(--cn-fg-soft); font-weight: 600; }
.pv-table { max-height: calc(100vh - 230px); overflow: auto; border-top: 1px solid var(--cn-border); }
.pv-row {
  display: grid; grid-template-columns: 44px minmax(120px, 0.7fr) minmax(0, 1.15fr) minmax(0, 1.3fr);
  gap: 10px; padding: 8px 14px; border-top: 1px solid var(--cn-border); align-items: start;
}
.pv-row.pv-th { position: sticky; top: 0; z-index: 1; background: var(--cn-surface); border-top: 0; font-size: 11.5px; font-weight: 600; color: var(--cn-muted); }
.pv-no { font-family: var(--cn-font-mono); font-size: 11.5px; color: var(--cn-subtle); padding-top: 5px; }
.pv-src { font-size: 12px; line-height: 1.6; color: var(--cn-muted); padding-top: 4px; white-space: pre-wrap; word-break: break-all; }
.pv-cell { min-width: 0; border-left: 2px solid transparent; }
.pv-cell.edited { border-left-color: var(--cn-accent); }
.pv-cell textarea {
  display: block; width: 100%; box-sizing: border-box; resize: none; overflow: hidden;
  border: 1px solid transparent; border-radius: var(--cn-r-1); background: transparent; padding: 4px 6px;
  font: inherit; font-size: 12px; line-height: 1.6; color: var(--cn-fg);
}
.pv-cell textarea:hover { border-color: var(--cn-border); }
.pv-cell textarea:focus { outline: none; border-color: var(--cn-accent); background: var(--cn-surface-soft); }
.pv-cell.edited textarea { background: var(--cn-accent-soft); }
.pv-cell textarea:disabled { color: var(--cn-fg); opacity: 1; }
.pv-tag { display: flex; align-items: center; gap: 8px; padding: 2px 6px 4px; font-size: 10.5px; color: var(--cn-accent-text); }
.pv-tag button { border: 0; background: none; padding: 0; font-size: 10.5px; color: var(--cn-muted); text-decoration: underline; cursor: pointer; }
.pv-tag button:hover { color: var(--cn-danger); }

.foot { margin-top: 18px; text-align: center; color: var(--cn-subtle); font-family: var(--cn-font-mono); font-size: 10px; letter-spacing: 0.03em; }

@media (max-width: 860px) {
  .pv-note { flex: 1 1 100%; }
  .pv-acts { margin-left: 0; }
  .pv-th { display: none; }
  .pv-row { grid-template-columns: 34px minmax(0, 1fr); }
  .pv-row > * { grid-column: 2; }
  .pv-no { grid-column: 1; }
  /* 表头隐藏后给每格补可见标签 */
  .pv-src { padding-top: 0; }
  .pv-src::before, .pv-cell::before { content: attr(data-label); display: block; padding: 2px 6px 0; font-size: 10.5px; color: var(--cn-subtle); }
  .pv-table { max-height: none; }
}
</style>

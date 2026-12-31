<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { store, goCase, showToast, showToastAction, scheduleSave, flushSave, requiredParamsMissing, REQUIRED_PARAMS_HINT } from '../store.ts'
import { useFold } from '../ui.ts'
import { activeSuspects, stepSuspectActive } from '../suspect.ts'
import TreeNav from '../components/TreeNav.vue'
import ParamsCard from '../components/ParamsCard.vue'
import ParamsButton from '../components/ParamsButton.vue'
import CasePanel from '../components/CasePanel.vue'

// 全局参数改为右侧抽屉：把常驻的 312px 让给目录树与用例表（2026-10-22 用户提议）
const paramsOpen = ref(false)
// 抽屉焦点：打开聚焦首个字段，关闭焦点回到触发按钮（键盘可达）
let lastFocus: HTMLElement | null = null
function openParams(): void {
  const active = document.activeElement
  // 程序化打开（如测试/脚本）时 activeElement 是 body，回退到按钮本身
  lastFocus = active instanceof HTMLElement && active !== document.body ? active : document.querySelector<HTMLElement>('.params-btn')
  paramsOpen.value = true
  void nextTick(() => document.querySelector<HTMLElement>('.params-drawer .param-input input')?.focus())
}
watch(paramsOpen, v => { if (!v) lastFocus?.focus() })
const reviewedCount = computed(() => store.cases.filter(c => c.reviewed).length)
const suspectTotal = computed(() => store.cases.reduce((n, c) => n + activeSuspects(c), 0))
const errorCount = computed(() => store.issues.filter(i => i.level === 'error').length)
/** 解析告警（悬空标题、标识不一致等）：重开项目直接进第二屏，第一屏问题清单看不到，这里兜底可见 */
const warnCount = computed(() => store.issues.filter(i => i.level === 'warning').length)
const warningList = computed(() => store.issues.filter(i => i.level === 'warning'))
/** 告警清单默认只列前 50 条，其余收在「展开全部」后面 */
const { shown: shownWarnings, hidden: hiddenWarnings, expanded: warningsExpanded, toggle: toggleWarnings } = useFold(() => warningList.value, 50)

async function jumpSuspect(): Promise<void> {
  const list: number[] = []
  store.cases.forEach((c, i) => { if (activeSuspects(c) > 0) list.push(i) })
  if (list.length === 0) return
  const pos = list.indexOf(store.currentIdx)
  goCase(list[(pos + 1) % list.length])
  await nextTick()
  // 闪烁走 Vue 状态（store.suspectFlash），行重渲染不会把 class 抹掉
  const row = store.cases[store.currentIdx]
  const fi = row.steps.findIndex(s => stepSuspectActive(row, s))
  if (fi >= 0) {
    store.suspectFlash = fi
    setTimeout(() => { if (store.suspectFlash === fi) store.suspectFlash = null }, 1600)
  }
  document.querySelector('.main tr.suspect')?.scrollIntoView({ block: 'center', behavior: 'smooth' })
}

/** 全部已核对：提示里带「撤销」（只还原这次新标的那些） */
function markAllReviewed(): void {
  const changed: number[] = []
  store.cases.forEach((c, i) => {
    if (!c.excluded && !c.reviewed) {
      c.reviewed = true
      changed.push(i)
    }
  })
  if (changed.length === 0) {
    showToast('全部用例都已是已核对')
    return
  }
  scheduleSave()
  showToastAction('已将 ' + changed.length + ' 个用例标记为已核对', '撤销', () => {
    for (const i of changed) {
      const c = store.cases[i]
      if (c !== undefined) c.reviewed = false
    }
    scheduleSave()
  })
}

function prev(): void {
  if (store.currentIdx > 0) goCase(store.currentIdx - 1)
}
function next(): void {
  if (store.currentIdx < store.cases.length - 1) goCase(store.currentIdx + 1)
  else showToast('已是最后一个用例')
}
function gen(): void {
  if (requiredParamsMissing()) {
    openParams()
    showToast(REQUIRED_PARAMS_HINT)
    return
  }
  store.screen = 3
}

// —— 键盘操作（2026-12-31 易用性优化）：逐条核对是高频动作，不必每次都去点按钮 ——
//  ↑ / ↓：焦点不在输入框与可编辑格里时切换用例
//  Alt+↑ / ↓：任何时候都切换（正在格子里编辑时先提交，再把焦点落到新用例同一格）
//  Ctrl+Enter：标记已核对并跳到下一条；Alt+S：跳到下一个可疑；Ctrl+S：立即保存（顺手挡掉浏览器的「保存网页」）
function isTyping(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false
  return el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el.isContentEditable
}
/** 焦点还在步骤格子里：先把刚敲的字写回当前用例（否则切走时这格没提交）。
 *  显式派发 blur：页面没拿到窗口焦点时 el.blur() 不触发事件，不能只靠它 */
function commitEdit(): void {
  const a = document.activeElement
  if (!(a instanceof HTMLElement) || !a.classList.contains('edit')) return
  a.dispatchEvent(new FocusEvent('blur'))
  a.blur()
}
async function focusCell(field: 'action' | 'expect', rowIdx: number): Promise<void> {
  await nextTick()
  const rows = document.querySelectorAll<HTMLElement>('.steps tbody tr')
  const tr = rows[Math.min(rowIdx, rows.length - 1)]
  const cell = tr?.querySelector<HTMLElement>(field === 'action' ? 'td:nth-child(2) .edit' : 'td:nth-child(3) .edit')
  if (cell === null || cell === undefined) return
  cell.focus()
  const range = document.createRange()
  range.selectNodeContents(cell)
  range.collapse(false)
  const sel = window.getSelection()
  sel?.removeAllRanges()
  sel?.addRange(range)
}
function goRel(dir: 1 | -1): void {
  const next = store.currentIdx + dir
  if (next < 0 || next >= store.cases.length) return
  const a = document.activeElement
  const inCell = a instanceof HTMLElement && a.classList.contains('edit')
  const field = inCell ? (a.closest('td')?.cellIndex === 1 ? 'action' : 'expect') : null
  const rowIdx = inCell ? (a.closest('tr')?.sectionRowIndex ?? 0) : 0
  commitEdit()
  goCase(next)
  if (field !== null) void focusCell(field, rowIdx)
}
function markReviewedAndNext(): void {
  const c = store.cases[store.currentIdx]
  if (c === undefined) return
  if (!c.reviewed) {
    c.reviewed = true
    scheduleSave()
  }
  if (store.currentIdx < store.cases.length - 1) goCase(store.currentIdx + 1)
  else showToast('已是最后一个用例')
}
function onKey(e: KeyboardEvent): void {
  if (paramsOpen.value) return // 参数抽屉开着时按键归抽屉
  const ctrl = e.ctrlKey || e.metaKey
  const s = e.key === 's' || e.key === 'S'
  if (e.altKey && !ctrl && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
    e.preventDefault()
    goRel(e.key === 'ArrowDown' ? 1 : -1)
  } else if (ctrl && !e.altKey && e.key === 'Enter') {
    e.preventDefault()
    commitEdit()
    markReviewedAndNext()
  } else if (ctrl && !e.altKey && s) {
    e.preventDefault()
    flushSave()
    showToast('已保存')
  } else if (e.altKey && !ctrl && s) {
    e.preventDefault()
    void jumpSuspect()
  } else if (!e.altKey && !ctrl && !isTyping(e.target)) {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      goRel(1)
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      goRel(-1)
    }
  }
}
onMounted(() => window.addEventListener('keydown', onKey))
onBeforeUnmount(() => window.removeEventListener('keydown', onKey))

const savedTime = computed(() => {
  if (store.savedAt === 0) return ''
  const d = new Date(store.savedAt)
  const p = (n: number): string => String(n).padStart(2, '0')
  return p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds())
})

</script>

<template>
  <div class="screen">
    <!-- 状态带：标题 + 计数 + 进度（v2 设计稿：进度上移到头部，底部只留操作） -->
    <div class="verify-head">
      <div class="vtitle">
        <div class="kicker">STEP 02 · 核对与编辑</div>
        <h2>核对测试用例</h2>
        <p class="meta">{{ store.outline.name || '未命名大纲' }} · 共 {{ store.cases.length }} 条用例</p>
        <p class="keys">Alt+↑ / ↓ 切换用例 · Ctrl+Enter 标记已核对并下一条 · Alt+S 跳到可疑 · Ctrl+S 立即保存</p>
      </div>
      <div class="summary">
        <button type="button" class="sus" :class="{ zero: suspectTotal === 0 }" :title="suspectTotal > 0 ? '还有 ' + suspectTotal + ' 处切分可疑待确认，点击逐条跳转' : '切分可疑已全部处理'" @click="jumpSuspect">
          <v-icon size="12">mdi-alert-circle-outline</v-icon>
          可疑 {{ suspectTotal }}
        </button>
        <v-menu v-if="warnCount > 0" location="bottom start" origin="top start" :close-on-content-click="false">
          <template #activator="{ props: menuProps }">
            <button type="button" class="sus warn" v-bind="menuProps" :title="warnCount + ' 条解析告警（标题悬空、标识不一致等），点击查看'">
              <v-icon size="12">mdi-alert-outline</v-icon>
              告警 {{ warnCount }}
            </button>
          </template>
          <v-card rounded="8" elevation="8" class="isslist">
            <div v-for="(w, i) in shownWarnings" :key="i" class="iss-row">
              <span class="iss-tag">{{ w.context ? '【' + w.context + '】' : '' }}</span>
              <span>{{ w.message }}</span>
            </div>
            <button v-if="hiddenWarnings > 0 || (warningsExpanded && warningList.length > 50)" type="button" class="u-more" @click="toggleWarnings">
              {{ warningsExpanded ? '收起' : '展开全部 ' + warningList.length + ' 条' }}
            </button>
          </v-card>
        </v-menu>
        <ParamsButton :expanded="paramsOpen" @open="openParams" />
      </div>
      <div class="progress-wrap">
        <div class="progress-labels">
          <span>核对进度</span>
          <span class="u-mono">{{ reviewedCount }} / {{ store.cases.length }}</span>
        </div>
        <div class="progress-track"><i :class="{ done: store.cases.length > 0 && reviewedCount === store.cases.length }" :style="{ transform: 'scaleX(' + (store.cases.length ? reviewedCount / store.cases.length : 0) + ')' }" /></div>
      </div>
    </div>

    <!-- 两栏工作区：目录 / 编辑（全局参数移入右侧抽屉，目录与表格各多得 312px） -->
    <div class="verify-content">
      <aside class="verify-sidebar">
        <TreeNav />
      </aside>
      <section class="main verify-editor">
        <CasePanel />
        <div class="pad" />
      </section>
    </div>

    <!-- 固定操作栏 -->
    <div class="actionbar">
      <v-btn size="small" variant="tonal" title="上一条（Alt+↑）" :disabled="store.currentIdx === 0" @click="prev">
        <v-icon size="14" class="mr-1">mdi-arrow-left</v-icon>上一条
      </v-btn>
      <v-btn size="small" variant="tonal" title="下一条（Alt+↓）" :disabled="store.currentIdx >= store.cases.length - 1" @click="next">
        下一条<v-icon size="14" class="ml-1">mdi-arrow-right</v-icon>
      </v-btn>
      <v-btn size="small" variant="tonal" title="把还没核对的用例全部标记为已核对" @click="markAllReviewed">
        <v-icon size="14" class="mr-1">mdi-check-all</v-icon>全部已核对
      </v-btn>
      <div class="grow" />
      <span class="save-hint" :class="store.saveState" role="status">
        <template v-if="store.saveState === 'saving'">正在保存…</template>
        <template v-else-if="store.saveState === 'failed'">保存失败，改动还在页面里<button type="button" class="retry" @click="flushSave">重试</button></template>
        <template v-else-if="store.saveState === 'saved'">已保存 {{ savedTime }}</template>
        <template v-else>修改自动保存</template>
      </span>
      <v-btn color="primary" @click="gen">
        <v-icon size="16" class="mr-1">mdi-file-word-box</v-icon>生成文档
        <span v-if="errorCount > 0" class="err-dot" :title="errorCount + ' 条错误未处理'" />
      </v-btn>
    </div>

    <!-- 全局参数抽屉：不占常驻列宽，随开随用；点“生成文档”缺必填时自动打开 -->
    <v-navigation-drawer id="params-drawer" v-model="paramsOpen" temporary location="right" :width="392" class="params-drawer" role="dialog" aria-modal="true" aria-label="全局参数">
      <div class="drawer-head">
        <div class="drawer-title">
          <b>全局参数</b>
          <span>对所有用例生效，修改自动保存</span>
        </div>
        <v-btn icon size="small" variant="text" class="drawer-close" title="关闭" aria-label="关闭全局参数" @click="paramsOpen = false">
          <v-icon size="18">mdi-close</v-icon>
        </v-btn>
      </div>
      <div class="drawer-body">
        <!-- 关闭态不挂载 8 个输入框；打开时再建（Vuetify 抽屉默认常驻插槽） -->
        <ParamsCard v-if="paramsOpen" headless narrow />
      </div>
    </v-navigation-drawer>
  </div>
</template>

<style scoped>
/* 应用壳布局：页面整体不滚，右列独立滚动，左树固定不动（2026-10-01 用户反馈），
   v2 改为「头部状态带 + 三栏工作区 + 底部操作栏」。
   height 必须单 100vh 声明：CSS 压缩器会把"先 vh 后 dvh"双声明合并成只留 dvh
   （2026-10-10 Edge 100 实测）——Chromium <108 不认 dvh，整条声明被丢 → 失高 */
.screen {
  display: flex; flex-direction: column;
  height: calc(100vh - 64px);
  background-color: var(--cn-bg);
  background-image:
    radial-gradient(rgba(110, 153, 195, 0.16) 0.6px, transparent 0.8px);
  background-size: 18px 18px;
}

/* ---- 头部状态带 ---- */
.verify-head {
  flex: none;
  display: flex; align-items: center; gap: 22px;
  min-height: 76px;
  padding: 12px 24px;
  background: var(--cn-surface);
  border-bottom: 1px solid var(--cn-border);
}
.vtitle { min-width: 0; }
.kicker {
  display: inline-flex; align-items: center; gap: 7px;
  color: var(--cn-accent-text); font-family: var(--cn-font-mono);
  font-size: 10.5px; font-weight: 600; letter-spacing: 0.12em; text-transform: uppercase;
}
.kicker::before { content: ""; width: 18px; height: 1px; background: var(--cn-accent-line); }
.vtitle h2 { margin: 4px 0 0; font-family: var(--cn-font-display); font-size: 22px; line-height: 1.3; font-weight: 650; letter-spacing: -0.02em; color: var(--cn-fg); }
.meta { margin: 3px 0 0; color: var(--cn-subtle); font-size: 11px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.keys { margin: 2px 0 0; color: var(--cn-subtle); font-size: 10.5px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.summary { display: flex; align-items: center; gap: 8px; flex: none; margin-left: auto; }
.sus {
  display: inline-flex; align-items: center; gap: 4px;
  min-height: 26px; padding: 0 9px;
  border: 1px solid transparent; border-radius: var(--cn-r-1);
  font: inherit; font-size: 12px; line-height: 18px; font-weight: 600; cursor: pointer;
  color: var(--cn-danger-text); background: var(--cn-danger-soft);
}
.sus.zero { color: var(--cn-success-text); background: var(--cn-success-soft); cursor: default; }
.sus.warn { color: var(--cn-warning-text); background: var(--cn-warning-soft); }
.progress-wrap { margin-left: 0; width: 200px; max-width: 30vw; flex: none; }
.progress-labels { display: flex; justify-content: space-between; margin-bottom: 5px; color: var(--cn-muted); font-size: 11.5px; }
.progress-labels .u-mono { color: var(--cn-accent-text); font-size: 12.5px; font-weight: 650; }
.progress-track { height: 6px; border-radius: 3px; background: #dceaf8; overflow: hidden; }
.v-theme--dark .progress-track { background: var(--cn-border); }
.progress-track i { display: block; height: 100%; width: 100%; border-radius: inherit; background: var(--cn-accent); transform-origin: left; transform: scaleX(0); transition: transform 420ms var(--cn-ease-standard); }
.progress-track i.done { background: var(--cn-success); }

/* ---- 两栏工作区（参数改抽屉）：目录 400（宽屏 420），编辑区吃满剩余 ---- */
.verify-content {
  flex: 1; min-height: 0; overflow: hidden;
  display: grid;
  grid-template-columns: 400px minmax(0, 1fr);
  grid-template-areas: "side editor";
}
@media (min-width: 1600px) {
  .verify-content { grid-template-columns: 420px minmax(0, 1fr); }
}
.verify-sidebar {
  grid-area: side;
  min-height: 0; display: flex; flex-direction: column;
  background: var(--cn-sidebar);
  border-right: 1px solid var(--cn-border);
}
.verify-editor {
  grid-area: editor;
  min-width: 0; min-height: 0;
  overflow-y: auto;
  padding: 16px 24px 0;
}
/* 纵向 flex 里子项默认会被压缩（全局参数卡片被裁掉半截的根因），一律按自然高度排 */
.main > * { flex: none; }
.pad { height: 18px; }

/* ---- 全局参数抽屉 ---- */
.params-drawer {
  max-width: 92vw;
  border-radius: var(--cn-r-4) 0 0 var(--cn-r-4);
  overflow: hidden;
  background: var(--cn-surface) !important;
  border-left: 1px solid var(--cn-border);
  box-shadow: var(--cn-shadow-3) !important;
}
.params-drawer :deep(.v-navigation-drawer__content) { display: flex; flex-direction: column; }
.drawer-head {
  flex: none; display: flex; align-items: flex-start; gap: 12px;
  padding: 18px 20px 14px;
  border-bottom: 1px solid var(--cn-border);
}
.drawer-title b { display: block; font-size: 15px; font-weight: 650; color: var(--cn-fg); }
.drawer-title span { display: block; margin-top: 3px; font-size: 11.5px; color: var(--cn-subtle); }
.drawer-close { margin-left: auto; color: var(--cn-muted); }
.drawer-body { flex: 1; overflow-y: auto; padding: 14px 18px 28px; }


/* ---- 底部操作栏 ---- */
.actionbar {
  flex: none;
  display: flex; align-items: center; gap: 8px;
  min-height: 64px; padding: 0 24px;
  background: var(--cn-surface);
  border-top: 1px solid var(--cn-border);
}
.grow { flex: 1; }
.save-hint { color: var(--cn-subtle); font-family: var(--cn-font-mono); font-size: 10px; letter-spacing: 0.03em; }
.save-hint.failed { color: var(--cn-danger-text); font-family: var(--cn-font-body); font-size: 12px; }
.save-hint .retry {
  margin-left: 6px; min-height: 24px; padding: 0 8px;
  border: 1px solid var(--cn-danger-line); border-radius: var(--cn-r-1);
  background: var(--cn-danger-soft); color: var(--cn-danger-text); font: inherit; font-size: 12px; cursor: pointer;
}
.save-hint .retry:hover { border-color: var(--cn-danger); }
.err-dot { width: 7px; height: 7px; border-radius: 50%; background: rgb(var(--v-theme-on-primary, 255, 255, 255)); margin-left: 6px; }

/* ---- 告警清单弹层 ---- */
.isslist {
  max-width: 560px; max-height: 320px; overflow-y: auto;
  padding: 6px 4px; font-size: 12px; line-height: 1.6;
  color: var(--cn-fg-soft);
}
.iss-row { display: flex; gap: 6px; padding: 4px 10px; text-align: left; align-items: flex-start; }
.iss-row + .iss-row { border-top: 1px solid var(--cn-border); }
.iss-tag { color: var(--cn-warning); flex: none; font-weight: 550; }

/* ---- 窄屏：单列堆叠（参数与目录都保留，功能不丢）。
   断点 1180 而非 1000：三栏在 <1180 时编辑区不足 ~700px，步骤表头会竖排换行 */
@media (max-width: 1180px) {
  .screen { height: auto; min-height: calc(100vh - 64px); }
  .verify-head { flex-wrap: wrap; gap: 10px 16px; }
  .progress-wrap { margin-left: 0; width: 100%; max-width: none; }
  .verify-content {
    grid-template-columns: 1fr;
    grid-template-areas: "side" "editor";
    overflow: visible;
    /* 吸底操作栏会盖住最后一段内容，留出同等高度 */
    padding-bottom: 72px;
  }
  /* 窄屏：目录限高可滚，编辑区在后；参数从顶部按钮打开抽屉 */
  .verify-sidebar { height: auto; max-height: 340px; overflow-y: auto; border-right: 0; border-bottom: 1px solid var(--cn-border); }
  .verify-editor { overflow: visible; padding-bottom: 16px; }
  .actionbar { position: sticky; bottom: 0; z-index: 10; }
  /* 窄屏只留保存失败的提示（其余状态不占位置） */
  .save-hint:not(.failed) { display: none; }
}
</style>

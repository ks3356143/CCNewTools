<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { store, doTraceGenerate, saveTraceCols, showToast } from '../store.ts'
import { downloadBase64 } from '../api.ts'
import { headRowsOf, applyTraceCols } from '../../../src/core/trace/table.ts'
import type { TraceTable } from '../../../src/core/trace/table.ts'
import type { TraceRowVM } from '../types.ts'

// 第 2 步：追踪表预览（双层表头 + vmerge rowspan）+ 列显隐/顺序配置 + 执行结果编辑 + 复制/下载（12 v2，2026-11-28 列配置）

const fullSpec = computed(() => store.traceSpec)
/** 投影后的追踪表（列显隐/顺序按 store.traceCols；null = 全量原序）。编辑写回 fullSpec */
const viewSpec = computed<TraceTable | null>(() => {
  const t = fullSpec.value
  if (t === null) return null
  return store.traceCols !== null ? applyTraceCols(t, store.traceCols) : t
})
const spec = computed(() => viewSpec.value)
const rows = computed<TraceRowVM[]>(() => spec.value?.rows ?? [])
const headTop = computed(() => (spec.value ? headRowsOf(spec.value.heads)[0] : []))
const headSub = computed(() => (spec.value ? headRowsOf(spec.value.heads)[1] : []))
const totalCols = computed(() => spec.value?.heads.reduce((a, g) => a + g.cols.length, 0) ?? 0)

// —— 列设置抽屉（2026-11-29 重构：全列常驻，取消勾选=灰显原地保留不再消失） ——
const colDrawer = ref(false)
/** 全量叶子列（label = 组名·子列名） */
const allCols = computed(() => {
  const t = fullSpec.value
  if (t === null) return []
  const vars = t.vars ?? t.heads.flatMap(g => g.cols)
  const labels: string[] = []
  for (const g of t.heads) {
    for (const c of g.cols) labels.push(g.group !== '' ? g.group + '·' + c : c)
  }
  return vars.map((v, i) => ({ v, label: labels[i] ?? v }))
})
/** 抽屉工作副本 = 全量列的启用序（未勾选的列也占位，位置=显示序；勾选集 = 顺序表头） */
const draftOrder = ref<string[]>([])
const draftOff = ref<Set<string>>(new Set())
function openDrawer(): void {
  const t = fullSpec.value
  const vars = t ? (t.vars ?? t.heads.flatMap(g => g.cols)) : []
  if (store.traceCols !== null) {
    // 已有配置：配置序在前（=显示序），未勾选的列按全量序接在后（灰显区）
    const off = vars.filter(v => !store.traceCols.includes(v))
    draftOrder.value = [...store.traceCols, ...off]
    draftOff.value = new Set(off)
  } else {
    draftOrder.value = [...vars]
    draftOff.value = new Set()
  }
  colDrawer.value = true
}
function moveCol(i: number, dir: -1 | 1): void {
  const j = i + dir
  if (j < 0 || j >= draftOrder.value.length) return
  const a = draftOrder.value
  if (draftOff.value.has(a[i]) && draftOff.value.has(a[j])) return // 灰显区内部顺序无意义
  ;[a[i], a[j]] = [a[j], a[i]]
}
function toggleCol(v: string): void {
  const off = new Set(draftOff.value)
  if (off.has(v)) {
    // 勾回：仅在灰显区中它前面还有灰显列时后移到灰显区首（保持显示区纯勾选序）
    off.delete(v)
  } else {
    // 取消：原地灰显（位置不动，用户还能移回来）
    if (draftOrder.value.filter(x => !off.has(x)).length <= 1) return // 至少留一列
    off.add(v)
  }
  draftOff.value = off
}
function resetCols(): void {
  saveTraceCols(null)
  colDrawer.value = false
  showToast('已恢复默认列')
}
function applyCols(): void {
  const keep = draftOrder.value.filter(v => !draftOff.value.has(v))
  if (keep.length === 0) {
    showToast('至少保留一列')
    return
  }
  saveTraceCols(keep)
  colDrawer.value = false
  showToast('列配置已应用（复制/下载同步生效）')
}
/** 抽屉条目 = 全量列按 draftOrder（勾选+灰显同列展示） */
const draftEntries = computed(() => {
  const all = allCols.value
  return draftOrder.value.map(v => ({ v, label: (all.find(e => e.v === v) ?? { label: v }).label, on: !draftOff.value.has(v) }))
})

/** 预览分页（200/页，复制/下载不受此限）；页边界的合并块独立成格显示本行值，不出"悬空合并" */
const PAGE_SIZE = 200
const page = ref(0)
const pageCount = computed(() => Math.max(1, Math.ceil(rows.value.length / PAGE_SIZE)))
const previewRows = computed<TraceRowVM[]>(() => {
  const all = rows.value
  const at = page.value * PAGE_SIZE
  const seg = all.slice(at, at + PAGE_SIZE).map(r => ({
    cells: r.cells,
    span: r.span.map(x => x)
  }))
  for (let i = 0; i < seg.length; i++) {
    for (let c = 0; c < seg[i].span.length; c++) {
      if (seg[i].span[c] !== 0) continue
      let head = false
      for (let k = i - 1; k >= 0; k--) {
        if (seg[k].span[c] > 0) { head = seg[k].span[c] > i - k; break }
      }
      if (!head) seg[i].span[c] = 1
    }
  }
  return seg
})

onMounted(() => {
  if (!store.traceParsed) {
    // 直接刷新进入第 2 步（无解析数据）→ 回第 1 步
    store.traceScreen = 1
  }
})

/** 可编辑列（变量名在 spec.editableVars 里的预览列下标集合） */
const editableCols = computed<Set<number>>(() => {
  const t = spec.value
  if (t === null || t.editableVars === undefined) return new Set()
  const s = new Set<number>()
  t.vars?.forEach((v, i) => { if (t.editableVars!.includes(v)) s.add(i) })
  return s
})

/** 报告执行结果/说明作源 SRS 列编辑：预览行按变量名映射写回全量 rows，生成随请求发送 */
function onEditResult(i: number, e: Event): void {
  const v = (e.target as HTMLInputElement).value
  const view = viewSpec.value
  const full = fullSpec.value
  if (view === null || full === null) return
  const varName = view.vars?.[i]
  const fullCol = view.vars && full.vars ? full.vars.indexOf(varName) : -1
  if (varName !== undefined && fullCol >= 0 && fullCol < full.rows[i].cells.length) full.rows[i].cells[fullCol] = v
}

// —— 搜索定位（300+ 行找标识不用肉眼滚；只定位不过滤——vmerge 合并块一过滤就断裂） ——
const searchQ = ref('')
const hitRow = ref(-1)
function locate(dir: 1 | -1 = 1): void {
  const q = searchQ.value.trim().toUpperCase()
  const all = rows.value
  if (q === '' || all.length === 0) return
  let start = hitRow.value + dir
  if (start >= all.length) start = 0
  if (start < 0) start = all.length - 1
  for (let n = 0; n < all.length; n++) {
    const i = (start + n) % all.length
    if (all[i].cells.some(c => c.toUpperCase().includes(q))) {
      hitRow.value = i
      // 命中行不在当前页 → 切页后再滚动定位
      const pg = Math.floor(i / PAGE_SIZE)
      if (pg !== page.value) {
        page.value = pg
        void nextTick(() => {
          document.querySelectorAll('.pv-scroll tbody tr')[i - pg * PAGE_SIZE]?.scrollIntoView({ block: 'center' })
        })
      } else {
        document.querySelectorAll('.pv-scroll tbody tr')[i - pg * PAGE_SIZE]?.scrollIntoView({ block: 'center' })
      }
      return
    }
  }
  showToast('没有包含「' + searchQ.value.trim() + '」的行')
}
function clearSearch(): void {
  searchQ.value = ''
  hitRow.value = -1
}

/** 换数据源（重新解析/打开项目/切 tab）→ 回第 1 页并清高亮 */
watch(() => store.traceSpec, () => {
  page.value = 0
  hitRow.value = -1
})

// —— 未对上清单复制（落空告警的落地动作：一键带走人工补齐） ——
const missIssues = computed(() => store.traceIssues.filter(i => i.code === 'TRACE_ALIGN_MISS'))
async function copyMiss(): Promise<void> {
  const text = missIssues.value.map(i => i.message).join('\r\n')
  try {
    await navigator.clipboard.writeText(text)
    showToast('已复制 ' + missIssues.value.length + ' 条未对上清单')
  } catch {
    showToast('复制失败')
  }
}

/** 标识类列（变量名含 Id/标识/章节号）用等宽小字——长串视觉降噪（2026-11-29 用户反馈） */
const monoColIdx = computed(() => {
  const t = viewSpec.value
  if (t === null) return new Set<number>()
  const s = new Set<number>()
  t.vars?.forEach((v, i) => {
    if (v === 'caseId' || v === 'itemItemId' || v === 'outlineChapter' || v === 'sysChapter' || v === 'srsChapter' || v === 'taskBookChapter' || v === 'caseChapter' || v === 'no') s.add(i)
  })
  return s
})
function isMonoCol(c: number): boolean {
  return monoColIdx.value.has(c)
}

/** 复制表格：text/html（含 colspan/rowspan，Word 直贴成合并单元格）+ text/plain TSV 兜底 */
async function copyTable(): Promise<void> {
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  const st = 'border:1px solid #7f7f7f;padding:4px 6px;vertical-align:middle'
  // 表头
  let html = '<table border="1" cellspacing="0" style="border-collapse:collapse;font-family:宋体;font-size:10.5pt"><thead>'
  html += '<tr>' + headTop.value.map(h => `<th colspan="${h.colspan}" rowspan="${h.rowspan}" style="${st};background:#f2f2f2;font-family:黑体">${esc(h.text)}</th>`).join('') + '</tr>'
  if (headSub.value.length > 0) {
    html += '<tr>' + headSub.value.map(h => `<th style="${st};background:#f2f2f2;font-family:黑体">${esc(h.text)}</th>`).join('') + '</tr>'
  }
  html += '</thead><tbody>'
  const tsvRows: string[] = []
  for (const r of rows.value) {
    html += '<tr>'
    const tsv: string[] = []
    for (let c = 0; c < totalCols.value; c++) {
      if (r.span[c] === 0) {
        tsv.push('')
        continue
      }
      const rs = r.span[c] > 1 ? ` rowspan="${r.span[c]}"` : ''
      const text = r.cells[c]
      html += `<td${rs} style="${st}">${esc(text)}</td>`
      tsv.push(text)
    }
    html += '</tr>'
    tsvRows.push(tsv.join('\t'))
  }
  html += '</tbody></table>'
  const tsv = [...headTop.value.map(h => h.text), ...(headSub.value.length ? [headSub.value.map(h => h.text).join('\t')] : []), ...tsvRows].join('\r\n')
  try {
    await navigator.clipboard.write([
      new ClipboardItem({
        'text/html': new Blob([html], { type: 'text/html' }),
        'text/plain': new Blob([tsv], { type: 'text/plain' })
      })
    ])
    showToast('已复制到剪贴板，可直接粘贴进 Word（保留合并单元格）')
  } catch {
    try {
      await navigator.clipboard.writeText(tsv)
      showToast('已复制为文本表格（制表符分隔），粘贴后可转为表格')
    } catch {
      showToast('复制失败：请改用下载文档后从 Word 里复制')
    }
  }
}

/** 追踪表预览卡 hover 只作用边框（与工具一第二屏同轮移除跟随柔光，用户"挡视野"） */

/** 双层 sticky 表头第二行 top 动态测量（审计项：32px 硬编码在行高变化/缩放下会错位） */
const theadSubTop = ref(32)
let theadRO: ResizeObserver | undefined
function measureThead(): void {
  const tr = document.querySelector('.pv-scroll thead tr')
  if (tr) theadSubTop.value = Math.round(tr.getBoundingClientRect().height)
}
onMounted(() => {
  measureThead()
  theadRO = new ResizeObserver(measureThead)
  const thead = document.querySelector('.pv-scroll thead')
  if (thead) theadRO.observe(thead)
})
onUnmounted(() => theadRO?.disconnect())

async function download(): Promise<void> {
  const ok = await doTraceGenerate()
  if (!ok) return
  if (store.traceResult?.doc) {
    downloadBase64(store.traceResult.doc, store.traceResult.name)
  } else {
    // 大产物不附 base64（>10MB）：明确告知落盘位置，不再静默无反应
    showToast('产物较大未附下载，已落盘：' + (store.traceResult?.path ?? '数据/生成 目录'))
  }
}
</script>

<template>
  <div class="amb-wrap">
    <div class="amb" aria-hidden="true">
      <div class="amb-b1" /><div class="amb-b2" /><div class="amb-b3" /><div class="amb-dots" />
    </div>
    <div class="wrap">
    <div class="head">
      <h1 class="amb-title">追踪表</h1>
      <p class="sub">
        来源：<b>{{ store.tracePrimary.name }}</b>
        <template v-if="store.traceAlignOutline"> · 配对大纲：<b>{{ store.traceAlignOutline.name }}</b></template>
        · 追踪表 <b class="n">{{ rows.length }}</b> 行
      </p>
      <p v-if="editableCols.size > 0" class="sub edit-hint">
        <v-icon size="13">mdi-pencil</v-icon> {{ store.traceAlignKind === 'spec' ? '需求章节/描述列可直接编辑（留空待补），' : '' }}执行结果列可直接编辑（默认"通过"，对不上的行已留空），改完再复制或下载
      </p>
    </div>

    <!-- 追踪表预览 -->
    <div class="pv-card glass" :aria-busy="store.traceGenerating">
      <div class="pv-head">
        <span>表格预览</span>
        <span v-if="rows.length === 0" class="pv-note warn">没有可生成的行</span>
        <span v-else-if="pageCount > 1" class="pv-note">共 {{ rows.length }} 行，仅预览不完整内容，以下载文档与复制为准</span>
        <span class="pv-ops">
          <span v-if="missIssues.length > 0" class="pv-miss">
            <v-icon size="13" color="warning">mdi-alert-outline</v-icon>{{ missIssues.length }} 条未对上
            <v-btn size="x-small" variant="tonal" rounded="pill" prepend-icon="mdi-content-copy" @click="copyMiss">复制清单</v-btn>
          </span>
          <span class="pv-search">
            <input
              v-model="searchQ" class="s-input" placeholder="搜索标识/名称，回车定位"
              @keydown.enter.prevent="locate(1)" @keydown.esc.prevent="clearSearch"
            />
            <v-icon v-if="searchQ !== ''" size="13" class="s-clear" @click="clearSearch">mdi-close-circle</v-icon>
          </span>
          <v-btn size="x-small" variant="tonal" rounded="pill" prepend-icon="mdi-view-column" @click="openDrawer">列设置</v-btn>
        </span>
      </div>
      <div class="pv-scroll">
        <table>
          <thead>
            <tr><th v-for="(h, i) in headTop" :key="'t' + i" :colspan="h.colspan" :rowspan="h.rowspan">{{ h.text }}</th></tr>
            <tr v-if="headSub.length > 0"><th v-for="(h, i) in headSub" :key="'s' + i" :style="{ top: theadSubTop + 'px' }">{{ h.text }}</th></tr>
          </thead>
          <tbody>
            <tr v-for="(r, i) in previewRows" :key="page * PAGE_SIZE + i" :class="{ hit: page * PAGE_SIZE + i === hitRow }">
              <template v-for="c in totalCols" :key="c">
                <td v-if="r.span[c - 1] !== 0" :rowspan="r.span[c - 1] > 1 ? r.span[c - 1] : undefined" :class="{ num: c === 1, editable: editableCols.has(c - 1), mono: isMonoCol(c - 1) }">
                  <input
                    v-if="editableCols.has(c - 1)"
                    class="res-input" :value="r.cells[c - 1]"
                    @input="onEditResult(i, $event)"
                  />
                  <template v-else>{{ r.cells[c - 1] }}</template>
                </td>
              </template>
            </tr>
          </tbody>
        </table>
        <div v-if="rows.length === 0" class="pv-empty u-empty">暂无可显示的追踪表行</div>
      </div>
      <div v-if="pageCount > 1" class="pv-pager">
        <v-btn size="x-small" variant="tonal" rounded="pill" icon="mdi-chevron-left" :disabled="page === 0" @click="page--" />
        <span class="pg-info">第 <b>{{ page + 1 }}</b> / {{ pageCount }} 页 · 每页 {{ PAGE_SIZE }} 行</span>
        <v-btn size="x-small" variant="tonal" rounded="pill" icon="mdi-chevron-right" :disabled="page >= pageCount - 1" @click="page++" />
      </div>
    </div>

    <!-- 列设置抽屉：勾选显隐 + 上下移排序（2026-11-28 同事需求） -->
    <v-navigation-drawer v-model="colDrawer" location="right" temporary width="340" class="col-drawer">
      <div class="cd-head">
        <span>列设置</span>
        <v-btn icon="mdi-close" size="small" variant="text" @click="colDrawer = false" />
      </div>
      <div class="cd-tip">勾选=显示，取消=该行灰显保留（随时可勾回）；箭头调顺序，对复制与下载文档同样生效。</div>
      <TransitionGroup name="cdlist" tag="div" class="cd-list">
        <div v-for="(e, i) in draftEntries" :key="e.v" class="cd-row" :class="{ off: !e.on }">
          <v-checkbox
            density="compact" hide-details
            :model-value="e.on"
            @update:model-value="toggleCol(e.v)"
          />
          <span class="cd-label" :title="e.label">{{ e.label }}</span>
          <span class="cd-ops">
            <v-btn icon="mdi-arrow-up" size="x-small" variant="text" :disabled="i === 0" @click="moveCol(i, -1)" />
            <v-btn icon="mdi-arrow-down" size="x-small" variant="text" :disabled="i === draftEntries.length - 1" @click="moveCol(i, 1)" />
          </span>
        </div>
      </TransitionGroup>
      <div class="cd-acts">
        <v-btn variant="text" @click="resetCols">恢复默认</v-btn>
        <v-btn color="primary" rounded="pill" @click="applyCols">应用</v-btn>
      </div>
    </v-navigation-drawer>

    <!-- 操作区 -->
    <div class="acts">
      <v-btn color="primary" rounded="pill" size="large" :disabled="rows.length === 0" @click="copyTable">
        <v-icon size="17" class="mr-2">mdi-content-copy</v-icon>复制表格
      </v-btn>
      <v-btn
        color="primary" variant="tonal" rounded="pill" size="large"
        :disabled="rows.length === 0" :loading="store.traceGenerating" @click="download"
      >
        <v-icon size="17" class="mr-2">mdi-download</v-icon>下载追踪文档
      </v-btn>
    </div>
    <p class="hint">复制表格后可直接粘贴进 Word（保留表格格式与合并单元格）；下载的 .docx 与对应文档中的追踪表样式一致。</p>

    <!-- 生成结果：下载双轨 -->
    <v-card v-if="store.traceResult" rounded="14" elevation="1" class="res">
      <div class="res-row">
        <v-icon size="19" color="success">mdi-check-circle</v-icon>
        <b>{{ store.traceResult.name }}</b>
        <span class="kb">{{ store.traceResult.sizeKB }} KB</span>
      </div>
      <div v-if="store.traceResult.path" class="res-path">
        <v-icon size="15" class="mr-1">mdi-folder-outline</v-icon>{{ store.traceResult.path }}
      </div>
    </v-card>

    <div class="foot">离线运行，文档内容不出本机。</div>
    </div>
  </div>
</template>

<style scoped>
.wrap { position: relative; width: 100%; max-width: 1280px; margin: 0 auto; padding: 24px 24px 30px; }

/* ---- 页头 ---- */
.head { margin-bottom: 14px; animation: rise var(--cn-dur-4) var(--cn-ease-out) both; }
.head h1 {
  margin: 0; font-family: var(--cn-font-display);
  font-size: 24px; font-weight: 650; letter-spacing: -0.025em; color: var(--cn-fg);
}
.sub { margin: 7px 0 0; color: var(--cn-muted); font-size: 12px; line-height: 1.7; }
.sub b { color: var(--cn-fg-soft); font-weight: 600; }
.sub .n { color: var(--cn-accent); font-family: var(--cn-font-mono); }
.edit-hint { display: flex; align-items: center; gap: 4px; color: var(--cn-subtle); font-size: 11.5px; }

/* ---- 预览表卡（数据区实色承载） ---- */
.pv-card {
  margin-top: 4px;
  background: var(--cn-surface);
  border: 1px solid var(--cn-border);
  border-radius: var(--cn-r-3);
  box-shadow: var(--cn-shadow-1);
  overflow: hidden;
  animation: rise var(--cn-dur-4) var(--cn-ease-out) both;
  animation-delay: 60ms;
}
.pv-head {
  display: flex; align-items: center; justify-content: space-between; gap: 10px;
  padding: 11px 15px;
  border-bottom: 1px solid var(--cn-border);
  background: var(--cn-surface-soft);
  font-size: 12.5px; font-weight: 650; color: var(--cn-fg);
}
.pv-note { font-size: 10.5px; color: var(--cn-subtle); font-weight: 400; }
.pv-note.warn { color: var(--cn-warning); }
/* pv-head 右侧操作组：miss 计数 + 搜索框 + 列设置 */
.pv-ops { display: flex; align-items: center; gap: 8px; margin-left: auto; }
.pv-miss { display: flex; align-items: center; gap: 4px; font-size: 11px; color: var(--cn-warning); }
.pv-search { position: relative; display: flex; align-items: center; }
.s-input {
  width: 168px; padding: 4px 22px 4px 9px;
  border: 1px solid var(--cn-border); border-radius: 999px;
  background: var(--cn-surface); color: var(--cn-fg-soft); font-size: 11px;
  transition: border-color var(--cn-dur-1) var(--cn-ease-out), box-shadow var(--cn-dur-1) var(--cn-ease-out);
}
.s-input:focus { outline: none; border-color: var(--cn-accent); box-shadow: 0 0 0 3px rgba(47, 128, 232, 0.16); }
.s-clear { position: absolute; right: 7px; cursor: pointer; color: var(--cn-subtle); }
/* 搜索命中行高亮（定位后短暂驻留，改输入再定位即清） */
.pv-scroll tbody tr.hit td { background: #fdf3d8 !important; }
.v-theme--dark .pv-scroll tbody tr.hit td { background: #3a2f14 !important; }
/* 翻页条 */
.pv-pager {
  display: flex; align-items: center; justify-content: center; gap: 12px;
  padding: 9px 0 11px;
  border-top: 1px solid var(--cn-border);
  background: var(--cn-surface-soft);
}
.pg-info { font-size: 11.5px; color: var(--cn-muted); }
.pg-info b { color: var(--cn-accent); font-family: var(--cn-font-mono); }

.pv-scroll { max-height: 60vh; overflow: auto; background: var(--cn-surface); }
.pv-scroll table {
  width: 100%; border-collapse: separate; border-spacing: 0; table-layout: fixed;
  font-size: 12px; min-width: 920px;
}
.pv-scroll th,
.pv-scroll td {
  padding: 8px 9px;
  border-right: 1px solid var(--cn-border);
  border-bottom: 1px solid var(--cn-border);
  text-align: left; vertical-align: middle;
  line-height: 1.55;
}
/* 表头文字水平居中；序号列数据格水平居中（2026-11-29 用户反馈） */
.pv-scroll thead th { text-align: center; }
.pv-scroll td.num, .pv-scroll tbody td:first-child { text-align: center; }
.pv-scroll th:last-child, .pv-scroll td:last-child { border-right: 0; }
.pv-scroll thead th {
  position: sticky; top: 0; z-index: 2;
  height: 38px;
  background: #f4f9fe; color: #4c617b;
  font-weight: 650; font-size: 11.5px;
  white-space: nowrap;
  border-color: #c9d9ea;
}
.v-theme--dark .pv-scroll thead th { background: #172a43; color: #b7c9dc; border-color: var(--cn-border); }
/* 第二行表头：产品蓝锚定（v5 评审 009），替代原来的浅灰第二行 */
.pv-scroll thead tr:nth-child(2) th { z-index: 1; height: 34px; background: #173b62; color: #fff; }
.v-theme--dark .pv-scroll thead tr:nth-child(2) th { background: #0d1826; color: #e8f2fd; border-bottom: 2px solid var(--cn-accent); }
.pv-scroll tbody tr:hover td { background: #f4f9fd; }
.v-theme--dark .pv-scroll tbody tr:hover td { background: #12273c; }
.pv-scroll td { color: var(--cn-fg-soft); }
.pv-scroll td.num { font-family: var(--cn-font-mono); color: var(--cn-subtle); }
/* 序号列收窄到 4 位数字宽（2026-11-29 用户反馈）；合并场景 rowspan 格也在首列 */
.pv-scroll td.num, .pv-scroll tbody td:first-child { width: 44px; min-width: 44px; max-width: 44px; padding: 8px 4px; }
.pv-scroll thead th:first-child { width: 44px; min-width: 44px; max-width: 44px; padding: 8px 4px; }
/* 标识类长串：等宽小字号 + 按下划线/字符断行，不再挤成一团（2026-11-29 用户反馈） */
.pv-scroll td.mono {
  font-family: var(--cn-font-mono);
  font-size: 11px;
  color: var(--cn-subtle);
  word-break: break-all;
  line-height: 1.5;
}
.pv-empty { margin: 16px; padding: 28px 20px; font-size: 12px; }
.res-input {
  width: 100%; padding: 4px 6px;
  border: 1px solid transparent; border-radius: var(--cn-r-1);
  background: transparent; color: var(--cn-fg-soft); font: inherit;
  transition: border-color var(--cn-dur-1) var(--cn-ease-out), background var(--cn-dur-1) var(--cn-ease-out);
}
.res-input:hover { border-color: var(--cn-border-strong); background: var(--cn-surface-soft); }
.res-input:focus { outline: none; border-color: var(--cn-accent); background: var(--cn-surface); box-shadow: 0 0 0 3px rgba(47, 128, 232, 0.16); }

/* ---- 操作区 ---- */
.acts {
  display: flex; align-items: center; gap: 10px;
  margin-top: 14px;
  animation: rise var(--cn-dur-4) var(--cn-ease-out) both;
  animation-delay: 120ms;
}
.hint { margin: 10px 0 0; color: var(--cn-subtle); font-size: 11px; line-height: 1.7; }

/* ---- 生成结果 ---- */
.res {
  margin-top: 16px;
  background: var(--cn-surface);
  border: 1px solid var(--cn-border);
  border-radius: var(--cn-r-2);
  box-shadow: var(--cn-shadow-1);
}
.res-row { display: flex; align-items: center; gap: 8px; padding: 12px 14px; font-size: 12.5px; color: var(--cn-fg-soft); }
.res-row b { font-weight: 650; color: var(--cn-fg); }
.res-row .kb { color: var(--cn-subtle); font-family: var(--cn-font-mono); font-size: 10.5px; }
.res-path {
  display: flex; align-items: center; padding: 0 14px 12px;
  color: var(--cn-subtle); font-family: var(--cn-font-mono); font-size: 10px;
  word-break: break-all;
}

.foot { margin-top: 18px; text-align: center; color: var(--cn-subtle); font-family: var(--cn-font-mono); font-size: 10px; letter-spacing: 0.03em; }

@keyframes rise {
  from { opacity: 0; transform: translateY(14px); }
  to { opacity: 1; transform: translateY(0); }
}
@media (prefers-reduced-motion: reduce) {
  .head, .pv-card, .acts { animation: none; }
  .res-input { transition: none; }
}

/* ---- 列设置抽屉 ---- */
.col-drawer { padding: 0; }
.cd-head {
  display: flex; align-items: center; justify-content: space-between;
  padding: 14px 16px 8px; font-size: 14px; font-weight: 650; color: var(--cn-fg);
}
.cd-tip { padding: 0 16px 10px; font-size: 11px; color: var(--cn-subtle); line-height: 1.7; }
.cd-list { padding: 0 8px; max-height: calc(100vh - 190px); overflow-y: auto; }
.cd-row { display: flex; align-items: center; gap: 2px; }
.cd-row :deep(.v-checkbox) { flex: 0 0 auto; }
.cd-label { flex: 1 1 auto; font-size: 12px; color: var(--cn-fg-soft); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cd-ops { flex: 0 0 auto; display: flex; }
.cd-acts {
  display: flex; justify-content: flex-end; gap: 10px;
  padding: 12px 16px; border-top: 1px solid var(--cn-border);
}
.cd-row.off .cd-label { color: var(--cn-subtle); text-decoration: line-through; opacity: 0.55; }
.cd-row.off :deep(.v-checkbox .v-selection-control) { opacity: 0.55; }
/* 行重排 FLIP 动效（TransitionGroup move）+ 勾选状态过渡 */
.cdlist-move { transition: transform 0.24s cubic-bezier(0.2, 0, 0, 1); }
.cdlist-leave-active { display: none; }
.cdlist-enter-active { transition: opacity 0.18s var(--cn-ease-out); }
.cdlist-enter-from { opacity: 0; }
.cd-row { transition: background var(--cn-dur-1) var(--cn-ease-out); }
.cd-row.off { background: var(--cn-surface-soft); border-radius: var(--cn-r-1); }
</style>

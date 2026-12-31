<script setup lang="ts">
import { ref, computed, onMounted, watch } from 'vue'
import { store, doRegressGenerate, showToast, showError } from '../store.ts'
import { downloadBase64, openFolder } from '../api.ts'
import type { RegFailCase } from '../types.ts'

// 回归测试说明 第 2 步（F11/13）：不通过用例勾选 → 生成 → 结果卡
const selected = ref<string[]>([])
const allRowKeys = computed(() => store.regressDraft?.types.flatMap(t => t.cases.map(c => c.rowKey)) ?? [])
const allSelected = computed(() => selected.value.length === allRowKeys.value.length && allRowKeys.value.length > 0)

onMounted(() => {
  // 默认全选命中用例（未匹配项本就不在 types 里，不参与勾选）
  selected.value = [...allRowKeys.value]
})

/** 搜索（按用例名称 / 标识 / 所属测试项过滤；只影响显示，不影响勾选） */
const q = ref('')
const shownTypes = computed(() => {
  const d = store.regressDraft
  if (d === null) return []
  const k = q.value.trim().toLowerCase()
  if (k === '') return d.types
  return d.types
    .map(t => ({ ...t, cases: t.cases.filter(c => (c.mingcheng + ' ' + c.caseId + ' ' + c.itemName + ' ' + c.itemId).toLowerCase().includes(k)) }))
    .filter(t => t.cases.length > 0)
})
const shownCount = computed(() => shownTypes.value.reduce((n, t) => n + t.cases.length, 0))
/** 用例多时只渲染前 200 个，点「再显示」继续；搜索或草稿变了回到前 200 个 */
const ROW_STEP = 200
const limit = ref(ROW_STEP)
const visibleTypes = computed(() => {
  let left = limit.value
  const out: Array<{ typeName: string; reqChapter: string; cases: RegFailCase[] }> = []
  for (const t of shownTypes.value) {
    if (left <= 0) break
    const cases = t.cases.slice(0, left)
    out.push({ typeName: t.typeName, reqChapter: t.reqChapter, cases: cases })
    left -= cases.length
  }
  return out
})
const hiddenCount = computed(() => shownCount.value - visibleTypes.value.reduce((n, t) => n + t.cases.length, 0))
watch([q, () => store.regressDraft], () => { limit.value = ROW_STEP })

/** 在文件管理器里打开产物所在文件夹（服务端只接受数据目录内的路径） */
async function reveal(path: string | undefined): Promise<void> {
  if (path === undefined || path === '') return
  try {
    const r = await openFolder(path)
    if (!r.ok) showError(r.error ?? '无法打开文件夹')
  } catch {
    showError('无法打开文件夹：服务未响应')
  }
}

function toggle(c: RegFailCase): void {
  const i = selected.value.indexOf(c.rowKey)
  if (i >= 0) selected.value.splice(i, 1)
  else selected.value.push(c.rowKey)
}
function toggleAll(): void {
  selected.value = allSelected.value ? [] : [...allRowKeys.value]
}
function checked(c: RegFailCase): boolean {
  return selected.value.includes(c.rowKey)
}
/** 勾选按行键（标识+项标识+章节）：标识撞号时同号的两行可以分别勾选 */
function failStepsText(c: RegFailCase): string {
  return c.failSteps.length === c.stepCount ? '全部步骤' : '第 ' + c.failSteps.join('、') + ' 步'
}

async function generate(): Promise<void> {
  const ok = await doRegressGenerate(selected.value)
  if (ok) showToast('回归测试说明与回归测试记录已生成')
}

function download(f: { name: string; doc?: string }): void {
  if (f.doc) downloadBase64(f.doc, f.name)
}
function regenerate(): void {
  store.regressResult = null
}
</script>

<template>
  <div class="amb-wrap">
    <div class="amb" aria-hidden="true">
      <div class="amb-b1" /><div class="amb-b2" />
    </div>
    <div class="wrap">
    <template v-if="store.regressDraft === null">
      <div class="u-empty hero-empty">
        <v-icon size="26">mdi-history</v-icon>
        <b>还没有解析草稿</b>
        <span>回到第 1 步上传测试记录并配对大纲，再来这里勾选生成。</span>
        <v-btn size="small" variant="tonal" color="primary" @click="store.regressScreen = 1">返回第 1 步</v-btn>
      </div>
    </template>

    <template v-else-if="store.regressResult !== null">
      <!-- 生成结果卡（双产物：说明 + 记录） -->
      <div class="result-card glass">
        <div class="rc-head">
          <v-icon size="22" color="success">mdi-check-circle</v-icon>
          <div>
            <h2>回归测试文档已生成</h2>
            <p>回归测试说明（4.1 / 5 / 6 三章）与回归测试记录（第 2 章测试记录，实测预填期望、通过与否预填通过、时间按范围铺开）两份同时生成。</p>
          </div>
        </div>
        <div v-for="f in store.regressResult" :key="f.name" class="rc-file">
          <v-icon size="19" color="primary">mdi-file-word-box</v-icon>
          <div class="rc-file-main">
            <div class="rc-name">{{ f.name }}</div>
            <div class="rc-path">{{ f.path }}</div>
          </div>
          <span class="rc-size">{{ f.sizeKB }} KB</span>
          <button v-if="f.path" type="button" class="link" @click="reveal(f.path)">打开所在文件夹</button>
          <v-btn v-if="f.doc" size="small" variant="tonal" color="primary" @click="download(f)">
            <v-icon size="15" class="mr-1">mdi-download</v-icon>下载
          </v-btn>
        </div>
        <div class="rc-acts">
          <v-btn variant="text" @click="regenerate">
            <v-icon size="16" class="mr-1">mdi-refresh</v-icon>调整勾选重新生成
          </v-btn>
        </div>
      </div>
      <div class="foot">两份文件同时保存在上方路径，每次生成覆盖旧文件。</div>
    </template>

    <template v-else>
      <!-- 草稿勾选 -->
      <div class="hero">
        <h1 class="amb-title">勾选要回归的用例</h1>
        <p>
          记录 <b>{{ store.regressPrimary.name.replace(/\.docx$/i, '') }}</b>
          · 大纲 <b>{{ store.regressOutline.name.replace(/\.docx$/i, '') }}</b>
          · 共 {{ store.regressDraft.stats.failed }} 个不通过用例
          <button type="button" class="back1" @click="store.regressScreen = 1">← 返回重选文档</button>
        </p>
      </div>

      <div class="toolbar">
        <v-btn size="small" variant="tonal" color="primary" @click="toggleAll">
          {{ allSelected ? '取消全选' : '全选' }}
        </v-btn>
        <span class="count">已勾选 <b>{{ selected.length }}</b> / {{ allRowKeys.length }} 个用例</span>
        <v-text-field
          v-model="q" placeholder="搜索用例名称 / 标识 / 测试项" prepend-inner-icon="mdi-magnify"
          variant="solo-filled" density="compact" hide-details flat clearable class="q"
        />
        <span v-if="q.trim() !== ''" class="count">显示 {{ shownCount }} / {{ allRowKeys.length }}</span>
        <v-spacer />
        <v-btn color="primary" size="large" rounded="pill" :loading="store.regressGenerating" @click="generate">
          生成回归测试说明<v-icon size="17" class="ml-2">mdi-file-word-box</v-icon>
        </v-btn>
      </div>

      <!-- 未匹配告警行（默认不生成） -->
      <div v-if="store.regressDraft.unmatched.length > 0" class="u-alerts">
        <div v-for="u in store.regressDraft.unmatched" :key="u.recordCaseId" class="u-row">
          <v-icon size="15" color="warning">mdi-alert-outline</v-icon>
          <span><b>{{ u.recordCaseId }}</b>（{{ u.recordCaseName }}）在测试大纲中未找到对应用例，默认不生成，请人工核对</span>
        </div>
      </div>

      <!-- 类型分组清单 -->
      <div v-if="shownTypes.length === 0" class="no-match">没有匹配「{{ q.trim() }}」的用例</div>
      <div v-for="t in visibleTypes" :key="t.typeName" class="group glass">
        <div class="g-head">
          <v-icon size="15" color="primary">mdi-bookmark-outline</v-icon>
          <b>{{ t.typeName }}</b>
          <span class="g-chapter">产物小节 {{ t.reqChapter }} · {{ t.cases.length }} 个用例</span>
        </div>
        <div
          v-for="c in t.cases" :key="c.rowKey"
          class="row" :class="{ on: checked(c) }"
          role="checkbox" :aria-checked="checked(c)" tabindex="0"
          @click="toggle(c)" @keydown.enter="toggle(c)" @keydown.space.prevent="toggle(c)"
        >
          <span class="cb" :class="{ on: checked(c) }" aria-hidden="true">
            <v-icon v-if="checked(c)" size="13">mdi-check</v-icon>
          </span>
          <div class="r-main">
            <div class="r-name">{{ c.mingcheng }}<span class="r-id u-mono">{{ c.caseId }}</span></div>
            <div class="r-meta">
              <span>所属测试项：{{ c.itemName }}（{{ c.itemId }}）</span>
              <span class="r-fail">{{ failStepsText(c) }}不通过</span>
              <span v-if="c.problemId && c.problemId !== '/'">问题单 {{ c.problemId }}</span>
              <span class="r-req">→ 产物 {{ c.reqChapter }}</span>
            </div>
          </div>
        </div>
      </div>
      <button v-if="hiddenCount > 0" type="button" class="u-more" @click="limit += ROW_STEP">
        再显示 {{ Math.min(ROW_STEP, hiddenCount) }} 个用例（已显示 {{ shownCount - hiddenCount }} / {{ shownCount }}）
      </button>

      <div class="foot">用例属性一律「继承」（沿用上一轮步骤原文）；未勾选的用例不出现在产物中。</div>
    </template>
    </div>
  </div>
</template>

<style scoped>
.wrap { position: relative; width: 100%; max-width: 1240px; margin: 0 auto; padding: 24px 24px 30px; }
.hero { text-align: left; margin-bottom: 12px; animation: rise var(--cn-dur-4) var(--cn-ease-out) both; }
.hero h1 { margin: 0; font-family: var(--cn-font-display); font-size: 24px; font-weight: 650; letter-spacing: -0.025em; color: var(--cn-fg); }
.hero p { margin: 7px 0 0; color: var(--cn-muted); font-size: 12px; line-height: 1.7; }
.hero p b { color: var(--cn-fg-soft); font-weight: 600; }
.back1 { margin-left: 10px; border: 0; background: none; color: var(--cn-accent-text); font-size: 11.5px; cursor: pointer; }
.back1:hover { text-decoration: underline; }

.toolbar { display: flex; align-items: center; gap: 12px; margin: 10px 0 12px; }
.count { font-size: 12px; color: var(--cn-muted); white-space: nowrap; }
.q { flex: 0 1 280px; min-width: 180px; }
.no-match { padding: 18px 14px; border: 1px dashed var(--cn-border-strong); border-radius: var(--cn-r-3); color: var(--cn-muted); font-size: 12px; text-align: center; }
.link {
  flex: none; border: 0; background: none; padding: 4px 2px; min-height: 24px;
  color: var(--cn-accent-text); font: inherit; font-size: 11.5px; cursor: pointer;
}
.link:hover { text-decoration: underline; text-underline-offset: 3px; }
.count b { color: var(--cn-accent-text); }

.u-alerts { margin-bottom: 12px; border: 1px solid var(--cn-warning); border-radius: var(--cn-r-2); background: var(--cn-surface); overflow: hidden; }
.u-row { display: flex; align-items: center; gap: 8px; padding: 9px 13px; font-size: 12px; color: var(--cn-fg-soft); }
.u-row + .u-row { border-top: 1px solid var(--cn-border); }
.u-row b { color: var(--cn-fg); }

.group { background: var(--cn-surface); border: 1px solid var(--cn-border); border-radius: var(--cn-r-3); box-shadow: var(--cn-shadow-1); overflow: hidden; margin-bottom: 14px; }
.g-head { display: flex; align-items: center; gap: 7px; padding: 11px 14px; border-bottom: 1px solid var(--cn-border); font-size: 13px; }
.g-head b { color: var(--cn-fg); }
.g-chapter { font-size: 11px; color: var(--cn-subtle); }
.row { display: flex; align-items: center; gap: 11px; padding: 10px 14px; cursor: pointer; transition: background var(--cn-dur-1) var(--cn-ease-out); }
.row:hover { background: var(--cn-surface-soft); }
.row + .row { border-top: 1px solid var(--cn-border); }
.row.on { background: var(--cn-accent-soft); }
.cb {
  width: 18px; height: 18px; flex: none; border-radius: 5px;
  border: 1.5px solid var(--cn-border-strong); background: var(--cn-surface);
  display: grid; place-items: center; color: #fff;
  transition: background var(--cn-dur-1) var(--cn-ease-out), border-color var(--cn-dur-1) var(--cn-ease-out);
}
.cb.on { background: var(--cn-accent); border-color: var(--cn-accent); }
.r-main { flex: 1; min-width: 0; }
.r-name { font-size: 13px; font-weight: 600; color: var(--cn-fg); }
.r-id { margin-left: 8px; font-size: 11px; color: var(--cn-subtle); font-weight: 450; }
.r-meta { margin-top: 3px; display: flex; flex-wrap: wrap; gap: 4px 12px; font-size: 11.5px; color: var(--cn-subtle); }
.r-fail { color: var(--cn-danger-text); }
.r-req { color: var(--cn-accent-text); }

.hero-empty { margin: 60px auto 0; max-width: 420px; padding: 30px 24px; }
.result-card { padding: 18px 20px; max-width: 760px; }
.rc-head { display: flex; gap: 12px; align-items: flex-start; }
.rc-head h2 { margin: 0; font-size: 16px; font-weight: 650; color: var(--cn-fg); }
.rc-head p { margin: 5px 0 0; font-size: 12px; color: var(--cn-muted); line-height: 1.7; }
.rc-file { display: flex; align-items: center; gap: 10px; margin-top: 16px; padding: 12px 14px; border: 1px solid var(--cn-border); border-radius: var(--cn-r-2); background: var(--cn-surface-soft); }
.rc-file-main { flex: 1; min-width: 0; }
.rc-name { font-size: 13px; font-weight: 600; color: var(--cn-fg); }
.rc-path { margin-top: 3px; font-size: 11px; color: var(--cn-subtle); word-break: break-all; }
.rc-size { flex: none; font-size: 11.5px; color: var(--cn-muted); font-family: var(--cn-font-mono); }
.rc-acts { display: flex; gap: 10px; margin-top: 14px; }

.foot { margin-top: 16px; text-align: center; color: var(--cn-subtle); font-family: var(--cn-font-mono); font-size: 10px; letter-spacing: 0.03em; }

@keyframes rise {
  from { opacity: 0; transform: translateY(14px); }
  to { opacity: 1; transform: translateY(0); }
}
@media (prefers-reduced-motion: reduce) {
  .hero { animation: none; }
}
</style>

<script setup lang="ts">
import { nextTick, ref, watch } from 'vue'
import { CHANGELOG } from '../changelog.ts'

/** 首页顶栏的「更新日志」：按钮在「使用说明」左边，点开列出最近 10 个二段版本的更新内容。 */
const open = ref(false)
const bodyEl = ref<HTMLElement | null>(null)
// 每次打开都从最新一条看起（2026-12-31 已知：首次打开曾停在最底部）。
// 滚动容器是 v-card-text 里的原生 div（ref 放在组件上拿到的是组件实例，不是元素）；
// 对话框内容在打开后的下一拍挂载，再补一次 60ms 后的归零，覆盖入场过渡期间的布局。
function resetScroll(): void {
  if (bodyEl.value !== null) bodyEl.value.scrollTop = 0
}
watch(open, v => {
  if (!v) return
  void nextTick(resetScroll)
  setTimeout(resetScroll, 60)
})
</script>

<template>
  <button class="log-btn" title="更新日志" aria-label="更新日志" @click="open = true">
    <v-icon size="17">mdi-history</v-icon>更新日志
  </button>

  <v-dialog v-model="open" max-width="680">
    <v-card>
      <v-card-title class="log-title">
        更新日志
        <v-btn icon size="small" variant="text" aria-label="关闭" @click="open = false">
          <v-icon size="18">mdi-close</v-icon>
        </v-btn>
      </v-card-title>
      <v-card-text class="log-text">
        <div ref="bodyEl" class="log-body">
          <p class="log-hint">最近 10 个版本的更新内容（三段版本累计到所属的二段版本）。</p>
          <section v-for="e in CHANGELOG" :key="e.version" class="log-sec">
            <h3>v{{ e.version }}<span>{{ e.date }}</span></h3>
            <ul>
              <li v-for="it in e.items" :key="it.version"><b>{{ it.version }}</b>{{ it.text }}</li>
            </ul>
          </section>
        </div>
      </v-card-text>
    </v-card>
  </v-dialog>
</template>

<style scoped>
/* 与顶栏图标按钮同一套尺寸与状态色，只是带文字所以宽度自适应 */
.log-btn {
  height: 36px; margin-right: 6px; padding: 0 10px;
  border: 1px solid transparent; border-radius: var(--cn-r-2);
  background: transparent; color: var(--cn-muted);
  display: inline-flex; align-items: center; gap: 6px;
  font-size: 13px; cursor: pointer;
  transition: background var(--cn-dur-2) var(--cn-ease-out), color var(--cn-dur-2) var(--cn-ease-out);
}
.log-btn:hover { background: var(--cn-accent-soft); color: var(--cn-fg); }
.log-btn:active { transform: scale(0.97); }
.log-title { display: flex; align-items: center; justify-content: space-between; font-size: 16px; font-weight: 650; }
.log-text { padding-top: 4px; }
.log-body { max-height: 70vh; overflow-y: auto; }
.log-hint { margin: 0 0 12px; font-size: 12px; line-height: 1.7; color: var(--cn-muted); }
.log-sec { padding: 10px 0 2px; border-top: 1px solid var(--cn-border); }
.log-sec h3 { margin: 0 0 6px; font-size: 14px; font-weight: 650; color: var(--cn-fg); }
.log-sec h3 span { margin-left: 10px; font-size: 12px; font-weight: 400; color: var(--cn-muted); }
.log-sec ul { margin: 0; padding-left: 18px; }
.log-sec li { margin-bottom: 4px; font-size: 13px; line-height: 1.7; color: var(--cn-fg); }
.log-sec li b { margin-right: 8px; font-weight: 600; color: var(--cn-muted); }
</style>

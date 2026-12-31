<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { Issue } from '../types.ts'

/**
 * 问题 / 告警清单（各屏共用）：默认只显示前 limit 条，其余收在「展开全部」后面。
 * 告警上千条时全量渲染会让第一屏明显卡顿（合成大纲 1500 条告警实测），信息不丢、点开即看全部。
 */
const props = withDefaults(defineProps<{ issues: Issue[]; limit?: number; clickable?: boolean }>(), {
  limit: 20, clickable: false
})
const emit = defineEmits<{ pick: [issue: Issue] }>()

const expanded = ref(false)
const shown = computed(() => (expanded.value ? props.issues : props.issues.slice(0, props.limit)))
const hidden = computed(() => Math.max(0, props.issues.length - props.limit))
// 换了一批问题（重新解析 / 换项目）：回到折叠态
watch(() => props.issues, () => { expanded.value = false })

function pick(iss: Issue): void {
  if (props.clickable) emit('pick', iss)
}
</script>

<template>
  <v-alert
    v-for="(iss, i) in shown" :key="i"
    :type="iss.level === 'error' ? 'error' : iss.level === 'warning' ? 'warning' : 'info'"
    variant="outlined" density="compact" class="row-alert"
    :class="{ clickable }"
    :role="clickable ? 'button' : undefined" :tabindex="clickable ? 0 : undefined"
    @click="pick(iss)" @keydown.enter.prevent="pick(iss)" @keydown.space.prevent="pick(iss)"
  >
    <div class="iss-inner">
      <span class="iss-text">{{ iss.context ? '【' + iss.context + '】' : '' }}{{ iss.message }}</span>
      <v-icon v-if="clickable" size="14" class="go">mdi-chevron-right</v-icon>
    </div>
  </v-alert>
  <button v-if="hidden > 0 || (expanded && issues.length > limit)" type="button" class="u-more" @click="expanded = !expanded">
    {{ expanded ? '收起' : '展开全部 ' + issues.length + ' 条（还有 ' + hidden + ' 条未显示）' }}
  </button>
</template>

<style scoped>
.row-alert { font-size: 12.5px; text-align: left; }
.row-alert.clickable {
  cursor: pointer;
  transition: box-shadow var(--cn-dur-1) var(--cn-ease-out), background var(--cn-dur-1) var(--cn-ease-out);
}
.row-alert.clickable:hover, .row-alert.clickable:focus-visible { background: var(--cn-accent-soft); box-shadow: var(--cn-shadow-1); }
.iss-inner { display: flex; align-items: center; gap: 8px; }
.iss-text { flex: 1; text-align: left; }
.go { opacity: 0.4; flex: none; }
</style>

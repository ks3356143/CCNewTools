<script setup lang="ts">
import { progress } from '../progress.ts'
</script>

<template>
  <Teleport to="body">
    <div v-if="progress.active" class="gp-mask" role="status" aria-live="polite">
      <div class="gp-card">
        <div class="gp-head">
          <span class="gp-text">{{ progress.text }}</span>
          <span class="gp-meta">
            <span v-if="!progress.indeterminate" class="gp-pct">{{ progress.pct }}%</span>
            <span class="gp-time">已用时 {{ progress.elapsed }} 秒</span>
          </span>
        </div>
        <div class="gp-bar" :class="{ flow: progress.indeterminate }">
          <i :style="progress.indeterminate ? undefined : { width: progress.pct + '%' }" />
        </div>
        <div v-if="progress.indeterminate" class="gp-note">文档越大越慢，请稍候，不要关闭页面</div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.gp-mask {
  position: fixed; inset: 0; z-index: 3000;
  display: grid; place-items: center;
  background: rgba(15, 23, 42, 0.28);
}
.gp-card {
  width: min(460px, calc(100vw - 48px));
  padding: 16px 18px;
  background: var(--cn-surface);
  border: 1px solid var(--cn-border);
  border-radius: var(--cn-r-3);
  box-shadow: 0 14px 34px rgba(15, 23, 42, 0.18);
}
.gp-head { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; }
.gp-text { font-size: 13.5px; font-weight: 650; color: var(--cn-fg); }
.gp-meta { flex: none; display: flex; gap: 10px; font-size: 12px; color: var(--cn-muted); font-variant-numeric: tabular-nums; }
.gp-pct { color: var(--cn-accent); font-weight: 650; }
.gp-bar { position: relative; height: 5px; margin-top: 10px; border-radius: 3px; background: var(--cn-border); overflow: hidden; }
.gp-bar i { display: block; height: 100%; background: var(--cn-accent); border-radius: inherit; transition: width 240ms ease; }
.gp-bar.flow i { width: 36%; transition: none; animation: gp-flow 1.3s linear infinite; }
@keyframes gp-flow { from { transform: translateX(-100%); } to { transform: translateX(280%); } }
.gp-note { margin-top: 8px; font-size: 11.5px; color: var(--cn-muted); }
@media (prefers-reduced-motion: reduce) { .gp-bar.flow i { animation-duration: 2.6s; } }
</style>

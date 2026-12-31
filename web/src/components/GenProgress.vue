<script setup lang="ts">
import { progress, cancelProgress } from '../progress.ts'
</script>

<template>
  <Teleport to="body">
    <div v-if="progress.active" class="gp-mask" role="status" aria-live="polite">
      <div class="gp-card">
        <div class="gp-head">
          <span class="gp-text">{{ progress.text }}</span>
          <span class="gp-meta">
            <span v-if="progress.steps > 0" class="gp-step">步骤 {{ progress.step }} / {{ progress.steps }}</span>
            <span v-if="!progress.indeterminate" class="gp-pct">{{ progress.done }} / {{ progress.total }}</span>
            <span class="gp-time">已用时 {{ progress.elapsed }} 秒</span>
          </span>
        </div>
        <div class="gp-bar" :class="{ flow: progress.indeterminate }">
          <i :style="progress.indeterminate ? undefined : { width: progress.pct + '%' }" />
        </div>
        <div class="gp-foot">
          <span class="gp-note">{{ progress.indeterminate ? '文档越大越慢；取消后本次结果不会保存' : '正在按批次处理' }}</span>
          <button type="button" class="gp-cancel" :disabled="progress.cancelling" @click="cancelProgress">
            {{ progress.cancelling ? '正在取消…' : '取消' }}
          </button>
        </div>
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
  width: min(480px, calc(100vw - 48px));
  padding: 16px 18px;
  background: var(--cn-surface);
  border: 1px solid var(--cn-border);
  border-radius: var(--cn-r-3);
  box-shadow: 0 14px 34px rgba(15, 23, 42, 0.18);
}
.gp-head { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; }
.gp-text { font-size: 13.5px; font-weight: 650; color: var(--cn-fg); }
.gp-meta { flex: none; display: flex; gap: 10px; font-size: 12px; color: var(--cn-muted); font-variant-numeric: tabular-nums; }
.gp-step { color: var(--cn-fg-soft); }
.gp-pct { color: var(--cn-accent-text); font-weight: 650; }
.gp-bar { position: relative; height: 5px; margin-top: 10px; border-radius: 3px; background: var(--cn-border); overflow: hidden; }
.gp-bar i { display: block; height: 100%; background: var(--cn-accent); border-radius: inherit; transition: width 240ms ease; }
.gp-bar.flow i { width: 36%; transition: none; animation: gp-flow 1.3s linear infinite; }
@keyframes gp-flow { from { transform: translateX(-100%); } to { transform: translateX(280%); } }
.gp-foot { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-top: 10px; }
.gp-note { font-size: 11.5px; color: var(--cn-muted); }
.gp-cancel {
  flex: none; min-height: 28px; padding: 0 12px;
  border: 1px solid var(--cn-control-line); border-radius: var(--cn-r-2);
  background: var(--cn-surface); color: var(--cn-fg-soft); font: inherit; font-size: 12px; cursor: pointer;
  transition: border-color var(--cn-dur-1) var(--cn-ease-out), color var(--cn-dur-1) var(--cn-ease-out), background var(--cn-dur-1) var(--cn-ease-out);
}
.gp-cancel:hover:not(:disabled) { border-color: var(--cn-danger); color: var(--cn-danger-text); background: var(--cn-danger-soft); }
.gp-cancel:disabled { opacity: 0.6; cursor: default; }
@media (prefers-reduced-motion: reduce) { .gp-bar.flow i { animation-duration: 2.6s; } }
</style>

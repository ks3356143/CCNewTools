/** 项目删除组合式（工具二 / 三 / 四首屏共用，2027-01-02 抽取）：
 *  两击确认（3 秒自动还原）+ 连同同名同类型的旧版本一并删除（同名去重后被藏起来的旧版
 *  不一并删掉会立刻顶上来，看起来像没删掉，2026-11-29 / 2027-01-01 用户反馈） + toast + 刷新列表。 */
import { ref } from 'vue'
import { loadProjects, showError, showToast, store } from '../store.ts'
import { deleteProject } from '../api.ts'
import { sameNameSiblings, type ProjectMeta } from '../types.ts'
import { useConfirmTimer } from '../ui.ts'

/** 删除完成后的屏幕善后钩子：gone = 本次删掉的项目（首项为被点项目 + 同名旧版本）；
 *  返回字符串则覆盖默认 toast 文案（各屏的「当前解析记录已清空」等提示） */
export type ProjectGoneHook = (gone: ProjectMeta[], goneIds: Set<string>, p: ProjectMeta) => string | void

export function useProjectDeleter() {
  const delArmed = ref<string | null>(null)
  const confirm = useConfirmTimer(() => {
    delArmed.value = null
  })

  async function remove(key: string, p: ProjectMeta, onDeleted?: ProjectGoneHook): Promise<void> {
    if (delArmed.value !== key) {
      delArmed.value = key
      confirm.start()
      return
    }
    confirm.stop()
    delArmed.value = null
    const ok = await deleteProject(p.id).catch(() => false)
    if (!ok) {
      showError('删除失败')
      return
    }
    const gone: ProjectMeta[] = [p]
    for (const x of sameNameSiblings(store.projects, p)) {
      if (await deleteProject(x.id).catch(() => false)) gone.push(x)
    }
    const goneIds = new Set(gone.map(x => x.id))
    const custom = onDeleted?.(gone, goneIds, p)
    showToast(typeof custom === 'string' ? custom : gone.length > 1 ? `已删除项目（含 ${gone.length - 1} 个同名旧版本）` : '已删除项目')
    await loadProjects()
  }

  return { delArmed, remove }
}

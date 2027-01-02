/** 第一屏文件槽组合式（工具二 / 三 / 四首屏共用，2027-01-02 抽取）：
 *  一个上传入口的完整状态与动作——项目库选中（project）/ 新上传（fileName + fileRef）/ 校验错误 / 在途识别 / 候选列表。
 *  工具二 / 三的「配对大纲」、工具四的三个输入槽都是这个形态。 */
import { computed, ref, shallowRef } from 'vue'
import { store } from '../store.ts'
import { dedupeByName, type ProjectMeta } from '../types.ts'
import { checkDocx, pickedFile } from '../ui.ts'

export interface FileSlotOptions {
  /** 候选项目过滤（项目库列表）；默认大纲项目（outline / spec 都算大纲侧文档） */
  accept?: (p: ProjectMeta) => boolean
  /** 选完文件且格式预检通过后再做的服务端识别（工具四：reportPrecheck）；返回错误文案或 null */
  validate?: (f: File) => Promise<string | null>
}

export function useFileSlot(opts: FileSlotOptions = {}) {
  const busy = ref('')
  const err = ref('')
  const project = ref<ProjectMeta | null>(null)
  const fileName = ref('')
  /** 上传的文件本体（不能放进 reactive：File 代理会丢，用 shallowRef） */
  const fileRef = shallowRef<File | null>(null)
  const ready = computed(() => project.value !== null || fileName.value !== '')
  const label = computed(() => project.value?.name ?? fileName.value)
  const accept = opts.accept ?? ((p: ProjectMeta) => (p.sourceType ?? 'outline') === 'outline')
  const candidates = computed(() => dedupeByName(store.projects.filter(accept)))
  /** 在途序号：改选 / 重选 / 清除时作废还在预检中的文件，别让它稍后落槽盖掉后来的选择 */
  let seq = 0

  function cancelPending(): void {
    seq++
    busy.value = ''
  }

  /** 选文件统一入口（点按钮 / 拖放共用）：格式预检 → validate → 通过才落槽；返回是否落槽成功 */
  async function take(f: File | null): Promise<boolean> {
    if (f === null) return false
    const my = ++seq
    let bad = await checkDocx(f)
    if (bad === null && opts.validate !== undefined) {
      busy.value = f.name
      bad = await opts.validate(f)
    }
    if (my !== seq) return false
    busy.value = ''
    if (bad !== null) {
      err.value = bad
      return false
    }
    err.value = ''
    project.value = null
    fileName.value = f.name
    fileRef.value = f
    return true
  }

  function onFile(e: Event): void {
    void take(pickedFile(e))
  }

  /** 选中项目库里的项目（作废在途预检） */
  function pick(p: ProjectMeta): void {
    cancelPending()
    project.value = p
    fileName.value = ''
    fileRef.value = null
    err.value = ''
  }

  /** 重选（清空项目与上传文件） */
  function reset(): void {
    cancelPending()
    project.value = null
    fileName.value = ''
    fileRef.value = null
    err.value = ''
  }

  /** 只清空已选内容（保留错误展示位，工具四「清除」回归记录用） */
  function clear(): void {
    cancelPending()
    fileName.value = ''
    fileRef.value = null
    err.value = ''
  }

  /** 删掉的项目里含当前选中项时清掉选中态（alsoFileName：上传场景下也不保留名字） */
  function clearIfGone(goneIds: Set<string>, alsoFileName = false): boolean {
    if (project.value !== null && goneIds.has(project.value.id)) {
      project.value = null
      if (alsoFileName) fileName.value = ''
      return true
    }
    return false
  }

  return { busy, err, project, fileName, fileRef, ready, label, candidates, take, onFile, pick, reset, clear, cancelPending, clearIfGone }
}

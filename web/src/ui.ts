/**
 * 界面小工具（各屏共用）：文本格式化、上传取值、两段式确认计时、表格复制到剪贴板。
 */
import { computed, onBeforeUnmount, ref, watch } from 'vue'

/** 去 .docx 后缀用于展示 */
export function stripDocx(name: string): string {
  return name.replace(/\.docx$/i, '')
}

/** 文件名中间截断：前半段可省略，后半段（带扩展名与版本号）始终显示 */
export function fileNameHead(n: string): string {
  const s = stripDocx(n)
  return s.length > 8 ? s.slice(0, -6) : ''
}
export function fileNameTail(n: string): string {
  const s = stripDocx(n)
  return s.length > 8 ? s.slice(-6) : s
}

/** 本地时间 "M/D HH:mm" */
export function fmtTime(iso: string): string {
  const d = new Date(iso)
  if (isNaN(d.getTime())) return ''
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  return (d.getMonth() + 1) + '/' + d.getDate() + ' ' + hh + ':' + mm
}

/** 文件选择框取值：立即复位 value（否则失败后再次选同一个文件 value 不变、change 不触发），返回选中的第一个文件 */
export function pickedFile(e: Event): File | null {
  const el = e.target as HTMLInputElement
  const f = el.files?.[0] ?? null
  el.value = ''
  return f
}

/** 拖放取值：第一个文件 */
export function droppedFile(e: DragEvent): File | null {
  return e.dataTransfer?.files?.[0] ?? null
}

/** 上传大小预拦线（服务端 1GB 掐连接会表相为「无法连接」，前端先拦才能给准确文案） */
export const UPLOAD_MAX_BYTES = 900 * 1024 * 1024

/**
 * 上传前校验（各入口统一）：大小、扩展名、文件头。不合规的文件根本不发到服务端，
 * 返回给用户看的错误文案（null = 可以上传）。旧版 .doc 是同事最常犯的错，单独点名「另存为 .docx」。
 */
export async function checkDocx(f: File): Promise<string | null> {
  const name = f.name
  if (f.size === 0) return '「' + name + '」是空文件，请确认选对了文件'
  if (f.size > UPLOAD_MAX_BYTES) return '「' + name + '」超过 1GB 上限（' + (f.size / 1073741824).toFixed(2) + 'GB），请拆分后再试'
  if (!/\.docx$/i.test(name)) {
    return /\.doc$/i.test(name)
      ? '「' + name + '」是旧版 .doc 文档，请先在 Word 里另存为 .docx 再上传'
      : '只支持 .docx 文档，「' + name + '」不是'
  }
  // 文件头：.docx 是 zip（PK），旧版 .doc 是 OLE 复合文档（D0 CF 11 E0）——改扩展名骗不过去
  const head = new Uint8Array(await f.slice(0, 4).arrayBuffer())
  if (head.length >= 2 && head[0] === 0x50 && head[1] === 0x4b) return null
  if (head.length >= 4 && head[0] === 0xd0 && head[1] === 0xcf && head[2] === 0x11 && head[3] === 0xe0) {
    return '「' + name + '」是旧版 .doc 格式（只是改了扩展名），请先在 Word 里另存为 .docx'
  }
  return '「' + name + '」不是有效的 .docx 文件（文件内容不是 Word 文档）'
}

/**
 * 长列表折叠（各屏的最近项目、配对候选、告警清单共用）：默认只显示前 limit 项，其余收在「展开全部」后面；
 * 数据源换了（重新解析 / 换项目）就回到折叠态。模板里直接用返回的 shown / hidden / expanded / toggle。
 */
export function useFold<T>(source: () => T[], limit: number): {
  shown: { value: T[] }
  hidden: { value: number }
  expanded: { value: boolean }
  toggle: () => void
} {
  const expanded = ref(false)
  const all = computed(source)
  const shown = computed(() => (expanded.value ? all.value : all.value.slice(0, limit)))
  const hidden = computed(() => Math.max(0, all.value.length - limit))
  watch(all, () => { expanded.value = false })
  return { shown, hidden, expanded, toggle: () => { expanded.value = !expanded.value } }
}

/** 两段式确认的计时器：start() 后 ms 毫秒未再点自动还原；stop() 立即停表；组件卸载时清表 */
export function useConfirmTimer(reset: () => void, ms = 3000): { start: () => void; stop: () => void } {
  let timer: ReturnType<typeof setTimeout> | undefined
  const stop = (): void => {
    clearTimeout(timer)
    timer = undefined
  }
  onBeforeUnmount(stop)
  return {
    start: () => {
      stop()
      timer = setTimeout(reset, ms)
    },
    stop
  }
}

// —— 表格复制到剪贴板（Word 直贴）——

const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const CELL = 'border:1px solid #7f7f7f;padding:4px 6px;vertical-align:middle'
const TH = CELL + ';background:#f2f2f2;font-family:黑体'
const TABLE = '<table border="1" cellspacing="0" style="border-collapse:collapse;font-family:宋体;font-size:10.5pt">'

/** 复制方式：html=带格式（Word 直贴成表格）；text=制表符文本兜底；failed=剪贴板不可用 */
export type CopyResult = 'html' | 'text' | 'failed'

async function writeClipboard(html: string, tsv: string): Promise<CopyResult> {
  try {
    await navigator.clipboard.write([
      new ClipboardItem({
        'text/html': new Blob([html], { type: 'text/html' }),
        'text/plain': new Blob([tsv], { type: 'text/plain' })
      })
    ])
    return 'html'
  } catch {
    try {
      await navigator.clipboard.writeText(tsv)
      return 'text'
    } catch {
      return 'failed'
    }
  }
}

/** 复制普通表格（首行表头 + 数据行） */
export async function copyFlatTable(heads: string[], rows: string[][]): Promise<CopyResult> {
  let html = TABLE + '<thead><tr>' + heads.map(h => `<th style="${TH}">${esc(h)}</th>`).join('') + '</tr></thead><tbody>'
  const tsv: string[] = [heads.join('\t')]
  for (const r of rows) {
    html += '<tr>' + r.map(c => `<td style="${CELL}">${esc(c)}</td>`).join('') + '</tr>'
    tsv.push(r.join('\t'))
  }
  return writeClipboard(html + '</tbody></table>', tsv.join('\r\n'))
}

/** 复制带合并单元格的表格（双层表头 colspan/rowspan + 数据行纵向合并；span=0 的格不输出） */
export async function copyMergedTable(
  headTop: Array<{ text: string; colspan: number; rowspan: number }>,
  headSub: Array<{ text: string }>,
  rows: Array<{ cells: string[]; span: number[] }>,
  totalCols: number
): Promise<CopyResult> {
  let html = TABLE + '<thead><tr>' + headTop.map(h => `<th colspan="${h.colspan}" rowspan="${h.rowspan}" style="${TH}">${esc(h.text)}</th>`).join('') + '</tr>'
  if (headSub.length > 0) {
    html += '<tr>' + headSub.map(h => `<th style="${TH}">${esc(h.text)}</th>`).join('') + '</tr>'
  }
  html += '</thead><tbody>'
  const tsvRows: string[] = []
  for (const r of rows) {
    html += '<tr>'
    const tsv: string[] = []
    for (let c = 0; c < totalCols; c++) {
      if (r.span[c] === 0) {
        tsv.push('')
        continue
      }
      const rs = r.span[c] > 1 ? ` rowspan="${r.span[c]}"` : ''
      html += `<td${rs} style="${CELL}">${esc(r.cells[c])}</td>`
      tsv.push(r.cells[c])
    }
    html += '</tr>'
    tsvRows.push(tsv.join('\t'))
  }
  const tsv = [...headTop.map(h => h.text), ...(headSub.length ? [headSub.map(h => h.text).join('\t')] : []), ...tsvRows].join('\r\n')
  return writeClipboard(html + '</tbody></table>', tsv)
}

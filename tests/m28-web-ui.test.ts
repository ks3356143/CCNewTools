import { describe, test, expect } from 'bun:test'
import { stripDocx, fmtTime, pickedFile, droppedFile, checkDocx } from '../web/src/ui.ts'
import { remapDismissed } from '../web/src/suspect.ts'

/** M28 前端共用小工具（2026-12-26 全项目整理抽出的纯函数） */

describe('M28 文本格式化', () => {
  test('stripDocx：只剥结尾的 .docx（不分大小写）', () => {
    expect(stripDocx('测试大纲.docx')).toBe('测试大纲')
    expect(stripDocx('测试大纲.DOCX')).toBe('测试大纲')
    expect(stripDocx('大纲.docx.bak')).toBe('大纲.docx.bak')
    expect(stripDocx('大纲')).toBe('大纲')
  })

  test('fmtTime：本地时间 "M/D HH:mm"；非法时间返回空串', () => {
    expect(fmtTime(new Date(2026, 11, 26, 9, 5).toISOString())).toBe('12/26 09:05')
    expect(fmtTime(new Date(2026, 0, 3, 23, 59).toISOString())).toBe('1/3 23:59')
    expect(fmtTime('不是时间')).toBe('')
  })
})

describe('M28 上传取值', () => {
  test('pickedFile：取第一个文件并立即复位 value（同文件可重复选择）', () => {
    const f = { name: '大纲.docx' } as unknown as File
    const el = { files: [f], value: 'C:\\大纲.docx' } as unknown as HTMLInputElement
    expect(pickedFile({ target: el } as unknown as Event)).toBe(f)
    expect(el.value).toBe('')
  })

  test('pickedFile / droppedFile：没有文件返回 null', () => {
    expect(pickedFile({ target: { files: [], value: '' } } as unknown as Event)).toBeNull()
    expect(droppedFile({ dataTransfer: { files: [] } } as unknown as DragEvent)).toBeNull()
    expect(droppedFile({} as DragEvent)).toBeNull()
  })
})

describe('M28 上传前校验', () => {
  const fake = (name: string, head: number[], size = 4): File => ({
    name, size,
    slice: () => ({ arrayBuffer: async () => new Uint8Array(head).buffer })
  } as unknown as File)

  test('合规的 .docx（zip 文件头）放行', async () => {
    expect(await checkDocx(fake('大纲.docx', [0x50, 0x4b, 3, 4]))).toBeNull()
  })

  test('旧版 .doc、其它扩展名、改扩展名、空文件、超限都拦下并点名', async () => {
    expect(await checkDocx(fake('大纲.doc', [0xd0, 0xcf, 0x11, 0xe0]))).toContain('另存为 .docx')
    expect(await checkDocx(fake('纪要.txt', [0x50, 0x4b, 3, 4]))).toContain('只支持 .docx')
    expect(await checkDocx(fake('大纲.docx', [0xd0, 0xcf, 0x11, 0xe0]))).toContain('只是改了扩展名')
    expect(await checkDocx(fake('大纲.docx', [0x50, 0x4b, 3, 4], 0))).toContain('空文件')
    expect(await checkDocx(fake('大纲.docx', [0x50, 0x4b, 3, 4], 901 * 1024 * 1024))).toContain('超过 1GB')
    expect(await checkDocx(fake('大纲.docx', [1, 2, 3, 4]))).toContain('不是有效的 .docx')
  })
})

describe('M28 已确认步骤号随增删移动重映射', () => {
  test('在第 2 行后插入：其后的确认号 +1', () => {
    expect(remapDismissed([1, 3], 'insert', 1)).toEqual([1, 4])
    expect(remapDismissed([2], 'insert', 1)).toEqual([2])
  })

  test('删除第 2 行：它的确认作废，其后的确认号 -1', () => {
    expect(remapDismissed([1, 2, 3], 'delete', 1)).toEqual([1, 2])
    expect(remapDismissed([3], 'delete', 1)).toEqual([2])
  })

  test('第 2 行与第 3 行互换：两行的确认号跟着换', () => {
    expect(remapDismissed([2, 3], 'swap', 1, 1)).toEqual([3, 2])
    expect(remapDismissed([1, 3], 'swap', 1, 1)).toEqual([1, 2])
    expect(remapDismissed([1, 3], 'swap', 2, -1)).toEqual([1, 2])
  })
})

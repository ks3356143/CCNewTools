/**
 * 浏览器内置方法补齐（内网还有 Chromium / Edge 100）：下面三个数组方法 104~110 才有，
 * Vuetify 的日期选择器等组件会用到，缺了会在打开时直接报错。必须在任何组件代码之前执行（main.ts 第一行引入）。
 */
const proto = Array.prototype as unknown as Record<string, unknown>

if (typeof proto.toSorted !== 'function') {
  proto.toSorted = function <T>(this: T[], compare?: (a: T, b: T) => number): T[] {
    return [...this].sort(compare)
  }
}

if (typeof proto.toReversed !== 'function') {
  proto.toReversed = function <T>(this: T[]): T[] {
    return [...this].reverse()
  }
}

if (typeof proto.toSpliced !== 'function') {
  proto.toSpliced = function <T>(this: T[], start: number, deleteCount?: number, ...items: T[]): T[] {
    const copy = [...this]
    if (deleteCount === undefined) copy.splice(start)
    else copy.splice(start, deleteCount, ...items)
    return copy
  }
}

export {}

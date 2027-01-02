/** 原子写（先写临时文件再改名）：写到一半崩溃/断电只留 .tmp，不会把目标文件截成半截。
 *  Windows 上改名偶发被占用 / 杀软扫描短暂拦下（EPERM / EACCES / EBUSY）——短睡重试几次再抛
 *  （2027-01-02 加固：m4 存档测试曾偶发一次保存未生效）。 */
import { renameSync, writeFileSync } from 'node:fs'

const SLEEP_SAB = new SharedArrayBuffer(4)
const sleepSync = (ms: number): void => {
  Atomics.wait(new Int32Array(SLEEP_SAB), 0, 0, ms)
}

export function writeFileAtomic(path: string, data: string | Uint8Array): void {
  const tmp = path + '.tmp'
  writeFileSync(tmp, data)
  for (let attempt = 1; ; attempt++) {
    try {
      renameSync(tmp, path)
      return
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code
      if (attempt >= 5 || (code !== 'EPERM' && code !== 'EACCES' && code !== 'EBUSY')) throw e
      sleepSync(15 * attempt)
    }
  }
}

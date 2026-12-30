/**
 * 发版脚本：把 v1.9.3 的手工发版流程（1~9 步）脚本化
 *
 * 用法：
 *   bun scripts/发版.ts                          # 默认预演（dry-run）：只打印将要执行的操作，零副作用
 *   bun scripts/发版.ts --yes                    # 真正执行，版本号取 package.json 当前值
 *   bun scripts/发版.ts --yes --version 1.9.4    # 真正执行，并先把 package.json 版本改成 1.9.4
 *   bun scripts/发版.ts --version 1.9.4          # 预演「改成 1.9.4 再发版」的完整计划
 *   bun scripts/发版.ts --help                   # 查看全部参数
 *
 * 可选参数：
 *   --message <文本>   提交信息（默认「版本：<版本>」）
 *   --notes <文本>     Release 说明（默认「CCNewTools v<版本> 发布」）
 *   --allow-dirty      工作区有其他未提交改动时仍继续（仍然只提交 package.json）
 *   --skip-smoke       跳过第 5 步冒烟（产物无法在本机运行时用）
 *
 * 硬规则：
 *   - 不加 --yes 一律预演：不改文件、不提交、不推送、不上传、不发布
 *   - 任一步失败立即中止，并说明失败在哪一步
 *   - 上传后必须以 `gh release view --json assets` 的资产清单为唯一判据
 *     （踩坑：上传 EOF 假成功，退出码 0 但资产没上去）
 *   - digest 与本地 sha256 不一致一律中止，绝不发布
 *   - 产物文件名前缀必须是 ASCII 的 CCNewTools
 *     （踩坑 2026-10-03：GitHub 会剥离附件名里的非 ASCII 字符，中文名上传后只剩 _v…）
 */

import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'

const 根目录 = resolve(import.meta.dir, '..')
const 发布目录 = join(根目录, 'dist', '发布')
const 包文件 = join(根目录, 'package.json')
const 资产清单文件 = join(根目录, 'src', 'server', 'assets.ts')
const 资产清单相对路径 = 'src/server/assets.ts'

/** 产物文件名前缀：ASCII，GitHub 剥离非 ASCII 字符的历史踩坑 */
const 产物前缀 = 'CCNewTools'

/** 发版中止：任何一步不满足判据就抛它，主流程捕获后停在该步 */
class 发版中止 extends Error {}

/** 远端资产条目（gh release view --json assets 的字段子集） */
interface 远端资产 {
  name: string
  size: number
  state?: string
  digest?: string | null
  apiUrl?: string
}

interface 命令结果 {
  退出码: number
  标准输出: string
  标准错误: string
}

interface 产物定义 {
  文件名: string
  平台: string
}

// ───────────────────────── 参数解析 ─────────────────────────

const 原始参数 = process.argv.slice(2)
const 正式执行 = 原始参数.includes('--yes')
const 允许脏工作区 = 原始参数.includes('--allow-dirty')
const 跳过冒烟 = 原始参数.includes('--skip-smoke')
const 需要取值 = ['--version', '--message', '--notes']
const 布尔参数 = ['--yes', '--allow-dirty', '--skip-smoke', '--help']

function 取参数值(名: string): string | undefined {
  const 等号形式 = 原始参数.find((a) => a.startsWith(名 + '='))
  if (等号形式 !== undefined) return 等号形式.slice(名.length + 1)
  const 下标 = 原始参数.indexOf(名)
  if (下标 >= 0) return 原始参数[下标 + 1]
  return undefined
}

function 校验参数(): void {
  for (let i = 0; i < 原始参数.length; i++) {
    const 参数 = 原始参数[i]
    if (需要取值.includes(参数)) {
      const 值 = 原始参数[i + 1]
      if (值 === undefined || 值.startsWith('--')) throw new 发版中止(`参数 ${参数} 缺少取值`)
      i++
      continue
    }
    if (参数.startsWith('--') && 参数.includes('=')) {
      const 名 = 参数.slice(0, 参数.indexOf('='))
      if (!需要取值.includes(名)) throw new 发版中止(`未知参数：${参数}`)
      continue
    }
    if (!布尔参数.includes(参数)) throw new 发版中止(`未知参数：${参数}（用 --help 查看用法）`)
  }
}

function 打印用法(): void {
  console.log(`发版脚本用法：
  bun scripts/发版.ts                          预演（默认，零副作用）
  bun scripts/发版.ts --yes                    真正执行（版本号取 package.json）
  bun scripts/发版.ts --yes --version 1.9.4    真正执行并先改版本号
  bun scripts/发版.ts --version 1.9.4          预演改版本号后的完整计划

可选：--message <文本>  --notes <文本>  --allow-dirty  --skip-smoke  --help`)
}

// ───────────────────────── 基础工具 ─────────────────────────

/** 缩进打印（保持子命令输出的可读性） */
function 缩进(文本: string, 前缀 = '    '): string {
  return 文本
    .split(/\r?\n/)
    .filter((行) => 行.trim() !== '')
    .map((行) => 前缀 + 行)
    .join('\n')
}

/** 只取尾部若干行，避免 bun test 之类的长输出刷屏 */
function 尾部(文本: string, 行数: number): string {
  const 行 = 文本.split(/\r?\n/).filter((l) => l.trim() !== '')
  if (行.length <= 行数) return 行.join('\n')
  return ['…（前面省略 ' + (行.length - 行数) + ' 行）', ...行.slice(-行数)].join('\n')
}

/** 同步执行外部命令（不经 shell，避免中文路径/空格被二次解析） */
function 运行(命令: string[], 选项: { 打印?: boolean; 尾部行数?: number } = {}): 命令结果 {
  const 打印 = 选项.打印 !== false
  if (打印) console.log(`  $ ${命令.join(' ')}`)
  let 进程: ReturnType<typeof Bun.spawnSync>
  try {
    进程 = Bun.spawnSync(命令, { cwd: 根目录, stdout: 'pipe', stderr: 'pipe' })
  } catch (e) {
    throw new 发版中止(`无法执行命令「${命令.join(' ')}」：${e instanceof Error ? e.message : String(e)}`)
  }
  const 结果: 命令结果 = {
    退出码: 进程.exitCode ?? -1,
    标准输出: new TextDecoder().decode(进程.stdout),
    标准错误: new TextDecoder().decode(进程.stderr)
  }
  if (打印) {
    const 合并 = [结果.标准输出, 结果.标准错误].filter((t) => t.trim() !== '').join('\n')
    if (合并.trim() !== '') console.log(缩进(尾部(合并, 选项.尾部行数 ?? 20)))
  }
  return 结果
}

/** 执行命令并要求退出码为 0，否则中止（附带失败输出） */
function 必须成功(命令: string[], 说明: string, 选项: { 打印?: boolean; 尾部行数?: number } = {}): 命令结果 {
  const 结果 = 运行(命令, 选项)
  if (结果.退出码 !== 0) {
    const 合并 = [结果.标准错误, 结果.标准输出].filter((t) => t.trim() !== '').join('\n')
    throw new 发版中止(`${说明}失败（退出码 ${结果.退出码}）：${命令.join(' ')}\n${尾部(合并, 40)}`)
  }
  return 结果
}

/** 本地文件 sha256（与 GitHub 资产 digest 同格式：sha256:<hex>） */
async function 本地摘要(路径: string): Promise<string> {
  const 哈希 = new Bun.CryptoHasher('sha256')
  哈希.update(new Uint8Array(await Bun.file(路径).arrayBuffer()))
  return 'sha256:' + 哈希.digest('hex')
}

/** gh 走代理偶发 EOF / 超时 / 5xx：判据不变，只是多试几次（2026-12-30 v1.11.8 发版第 7 步实测遇到过） */
export const 网络抖动 = (文本: string): boolean => /EOF|timeout|timed out|connection reset|502|503|504|dial tcp|TLS handshake|temporarily unavailable|ECONNRESET|ETIMEDOUT/i.test(文本)

export function 带重试<T>(执行: () => T, 是抖动: (文本: string) => boolean = 网络抖动, 次数 = 5, 间隔毫秒 = 4000): T {
  let 最后: unknown
  for (let 次 = 1; 次 <= 次数; 次++) {
    try {
      return 执行()
    } catch (e) {
      最后 = e
      const 文本 = e instanceof Error ? e.message : String(e)
      if (次 === 次数 || !是抖动(文本)) break
      console.log(`  ⚠ 网络抖动（第 ${次} 次），${间隔毫秒 / 1000} 秒后重试：${尾部(文本, 1)}`)
      Bun.sleepSync(间隔毫秒)
    }
  }
  throw 最后
}

/** 读取 gh release 的资产清单（唯一判据） */
function 读取资产清单(标签: string): 远端资产[] {
  const 结果 = 带重试(() => 必须成功(['gh', 'release', 'view', 标签, '--json', 'assets'], '读取资产清单', { 打印: false }))
  const 数据 = JSON.parse(结果.标准输出) as { assets?: 远端资产[] }
  return 数据.assets ?? []
}

// ───────────────────────── 第 5 步：冒烟 ─────────────────────────

/**
 * 启动单文件产物（--no-open），断言：启动横幅版本号、/api/ping 的 version、首页 HTTP 200。
 * 数据目录用 CC_DATA_DIR 指到临时目录，冒烟结束后清掉，不污染 dist/发布/。
 */
export async function 冒烟(版本: string, 产物路径: string, 超时毫秒 = 30000): Promise<void> {
  if (!existsSync(产物路径)) throw new 发版中止(`冒烟产物不存在：${产物路径}`)
  const 临时数据目录 = join(tmpdir(), `ccnewtools-冒烟-${Date.now()}`)
  console.log(`  启动产物：${产物路径} --no-open`)
  console.log(`  冒烟数据目录（临时）：${临时数据目录}`)

  const 子进程 = Bun.spawn([产物路径, '--no-open'], {
    cwd: 根目录,
    stdout: 'pipe',
    stderr: 'pipe',
    env: { ...process.env, CC_DATA_DIR: 临时数据目录 }
  })

  let 累计输出 = ''
  const 排空 = async (流: ReadableStream<Uint8Array> | undefined | null): Promise<void> => {
    if (!流) return
    const 读取器 = 流.getReader()
    const 解码 = new TextDecoder()
    try {
      for (;;) {
        const { done, value } = await 读取器.read()
        if (done) break
        if (value) 累计输出 += 解码.decode(value, { stream: true })
      }
    } catch {
      /* 进程被杀后流中断属正常 */
    }
  }
  const 排空任务 = Promise.all([排空(子进程.stdout), 排空(子进程.stderr)])

  try {
    // 1. 等横幅里的实际监听地址（端口被占会自动顺延，必须从横幅读，不能写死 8300）
    let 端口: number | null = null
    const 截止 = Date.now() + 超时毫秒
    while (Date.now() < 截止) {
      const 匹配 = /服务已启动：\s*https?:\/\/127\.0\.0\.1:(\d+)/.exec(累计输出)
      if (匹配) {
        端口 = Number(匹配[1])
        break
      }
      if (子进程.exitCode !== null) {
        throw new 发版中止(`产物启动后提前退出（退出码 ${子进程.exitCode}）：\n${累计输出}`)
      }
      await Bun.sleep(200)
    }
    if (端口 === null) {
      throw new 发版中止(`等待启动横幅超时（${超时毫秒 / 1000} 秒）：\n${累计输出}`)
    }

    // 2. 横幅里的版本号
    if (!累计输出.includes(`v${版本}`)) {
      throw new 发版中止(`启动横幅里没有 v${版本}：\n${累计输出}`)
    }
    console.log(`  ✓ 横幅版本号：v${版本}（端口 ${端口}）`)

    // 3. /api/ping 的 version
    const ping响应 = await fetch(`http://127.0.0.1:${端口}/api/ping`)
    if (!ping响应.ok) throw new 发版中止(`/api/ping 返回 ${ping响应.status}`)
    const ping数据 = (await ping响应.json()) as { version?: string }
    if (ping数据.version !== 版本) {
      throw new 发版中止(`/api/ping 的 version 是 ${String(ping数据.version)}，应为 ${版本}`)
    }
    console.log(`  ✓ /api/ping version：${版本}`)

    // 4. 首页 200
    const 首页响应 = await fetch(`http://127.0.0.1:${端口}/`)
    await 首页响应.text()
    if (首页响应.status !== 200) {
      throw new 发版中止(`首页返回 ${首页响应.status}，应为 200`)
    }
    console.log('  ✓ 首页 HTTP 200')
  } finally {
    try {
      子进程.kill()
    } catch {
      /* 已退出 */
    }
    await Promise.race([子进程.exited, Bun.sleep(3000)])
    await 排空任务
    rmSync(临时数据目录, { recursive: true, force: true })
  }
}

// ───────────────────────── 主流程 ─────────────────────────

interface 步骤定义 {
  序号: number
  名称: string
  /** 只读步骤（预检）：预演模式下也实际执行，只读不写，出问题只警告不中止 */
  只读?: boolean
  预告: string[]
  执行: () => Promise<void> | void
}

async function 主流程(): Promise<void> {
  校验参数()
  if (原始参数.includes('--help')) {
    打印用法()
    return
  }

  const 包 = JSON.parse(readFileSync(包文件, 'utf8')) as { version: string }
  const 当前版本 = 包.version
  const 目标版本 = 取参数值('--version') ?? 当前版本
  if (!/^\d+\.\d+\.\d+$/.test(目标版本)) {
    throw new 发版中止(`版本号格式不对（应为 x.y.z）：${目标版本}`)
  }
  const 标签 = `v${目标版本}`
  const 提交信息 = 取参数值('--message') ?? `版本：${目标版本}`
  const 发布说明 = 取参数值('--notes') ?? `CCNewTools v${目标版本} 发布`

  const 产物列表: 产物定义[] = [
    { 文件名: `${产物前缀}_v${目标版本}_win-x64.exe`, 平台: 'Windows x64' },
    { 文件名: `${产物前缀}_v${目标版本}_linux-x64`, 平台: 'Linux x64' },
    { 文件名: `${产物前缀}_v${目标版本}_kylin-v10`, 平台: '麒麟 V10（linux 同二进制）' }
  ]

  const 分支结果 = 运行(['git', 'rev-parse', '--abbrev-ref', 'HEAD'], { 打印: false })
  const 当前分支 = 分支结果.标准输出.trim() || 'main'

  console.log('════════════════════════════════════════')
  console.log(正式执行 ? '【正式发版】将真正执行以下操作' : '【预演模式】未加 --yes：只打印计划，不改文件、不提交、不推送、不上传、不发布')
  console.log(`当前版本：${当前版本}　目标版本：${目标版本}　标签：${标签}　分支：${当前分支}`)
  console.log('════════════════════════════════════════')

  const 步骤: 步骤定义[] = [
    {
      序号: 0,
      名称: '预检（只读）',
      只读: true,
      预告: [
        '检查工作区是否干净（package.json 以外不应有未提交改动）',
        `检查本地是否已有标签 ${标签}`,
        '检查 gh CLI 是否可用且已登录',
        `检查远端是否已存在 ${标签} 的 Release`
      ],
      执行: () => {
        // 工作区
        const 状态 = 运行(['git', '-c', 'core.quotepath=false', 'status', '--porcelain'], { 打印: false })
        const 改动 = 状态.标准输出.split(/\r?\n/).filter((行) => 行.trim() !== '')
        const 其他改动 = 改动.filter((行) => !/package\.json"?$/.test(行.trim()))
        if (其他改动.length > 0) {
          const 清单 = 其他改动.slice(0, 10).join('\n')
          const 提示 = `工作区有 package.json 以外的未提交改动（发版只提交 package.json，产物却来自这些改动）：\n${清单}`
          if (!允许脏工作区) throw new 发版中止(提示 + '\n先提交或暂存；确实要继续请加 --allow-dirty')
          console.log('  ⚠ ' + 提示)
        } else {
          console.log('  ✓ 工作区干净（除 package.json）')
        }

        // 标签
        const 已有标签 = 运行(['git', 'tag', '--list', 标签], { 打印: false })
        if (已有标签.标准输出.trim() !== '') {
          throw new 发版中止(`本地已存在标签 ${标签}，不能重复发版（先删标签或换版本号）`)
        }
        console.log(`  ✓ 本地无标签 ${标签}`)

        // gh
        const gh版本 = 运行(['gh', '--version'], { 打印: false })
        if (gh版本.退出码 !== 0) throw new 发版中止('gh CLI 不可用（发版第 7~9 步依赖它）')
        const 登录 = 运行(['gh', 'auth', 'status'], { 打印: false })
        if (登录.退出码 !== 0) {
          throw new 发版中止('gh 未登录或令牌无权限：' + 尾部(登录.标准错误 || 登录.标准输出, 10))
        }
        console.log('  ✓ gh CLI 可用且已登录')

        // 远端 Release
        const 远端 = 运行(['gh', 'release', 'view', 标签, '--json', 'tagName'], { 打印: false })
        if (远端.退出码 === 0) {
          throw new 发版中止(`远端已存在 ${标签} 的 Release，不能覆盖（先手工删除或换版本号）`)
        }
        console.log(`  ✓ 远端无 ${标签} 的 Release`)
      }
    },
    {
      序号: 1,
      名称: '改 package.json 版本号',
      预告: [`把 package.json 的 version 由 ${当前版本} 改为 ${目标版本}`],
      执行: () => {
        if (目标版本 === 当前版本) {
          console.log(`  package.json 已是 ${目标版本}，无需修改`)
          return
        }
        const 原文 = readFileSync(包文件, 'utf8')
        const 匹配 = /("version"\s*:\s*")([^"]+)(")/.exec(原文)
        if (!匹配) throw new 发版中止('package.json 里找不到 version 字段')
        if (匹配[2] !== 当前版本) {
          throw new 发版中止(`package.json 的 version（${匹配[2]}）与预检读到的（${当前版本}）不一致，文件可能被并行修改`)
        }
        writeFileSync(包文件, 原文.replace(匹配[0], `${匹配[1]}${目标版本}${匹配[3]}`), 'utf8')
        const 复核 = JSON.parse(readFileSync(包文件, 'utf8')) as { version: string }
        if (复核.version !== 目标版本) throw new 发版中止('版本号写入后复核不一致')
        console.log(`  ✓ package.json version：${当前版本} → ${目标版本}`)
      }
    },
    {
      序号: 2,
      名称: '校验：单元测试 + 类型检查 + 前端构建',
      预告: ['bun test', 'bunx tsc --noEmit', 'npm run build（npm 不可用时用 bun run build，同一 vite build 脚本）'],
      执行: () => {
        必须成功(['bun', 'test'], '单元测试 bun test', { 尾部行数: 15 })
        console.log('  ✓ bun test 通过')
        必须成功(['bunx', 'tsc', '--noEmit'], '类型检查')
        console.log('  ✓ tsc --noEmit 通过')
        const npm可用 = 运行(['npm', '--version'], { 打印: false }).退出码 === 0
        if (npm可用) {
          必须成功(['npm', 'run', 'build'], '前端构建 npm run build', { 尾部行数: 15 })
        } else {
          console.log('  npm 不可用，回退 bun run build')
          必须成功(['bun', 'run', 'build'], '前端构建 bun run build', { 尾部行数: 15 })
        }
        console.log('  ✓ 前端构建通过（web/dist）')
      }
    },
    {
      序号: 3,
      名称: '打包：生成 assets.ts + 三平台单文件产物',
      预告: [
        'bun scripts/打包.ts',
        ...产物列表.map((p) => `产物：dist/发布/${p.文件名}（${p.平台}）`),
        '校验三个产物存在、文件名为纯 ASCII 且以 CCNewTools_v<版本> 开头'
      ],
      执行: () => {
        必须成功(['bun', 'scripts/打包.ts'], '打包脚本', { 尾部行数: 15 })
        for (const 产物 of 产物列表) {
          const 路径 = join(发布目录, 产物.文件名)
          if (!existsSync(路径)) throw new 发版中止(`产物缺失：dist/发布/${产物.文件名}`)
          if (!/^[\x20-\x7e]+$/.test(产物.文件名)) {
            throw new 发版中止(`产物文件名含非 ASCII 字符（GitHub 会剥离）：${产物.文件名}`)
          }
          if (!产物.文件名.startsWith(`${产物前缀}_v${目标版本}_`)) {
            throw new 发版中止(`产物文件名与预期前缀/版本不符：${产物.文件名}`)
          }
          console.log(`  ✓ ${产物.文件名}（${statSync(路径).size} 字节）`)
        }
      }
    },
    {
      序号: 4,
      名称: '还原 src/server/assets.ts 为空映射（发版检查单第 5 条）',
      预告: [
        `git checkout -- ${资产清单相对路径}`,
        '断言 assets.ts 不含 import 且 EMBEDDED_ASSETS 为空映射（v1.0.0 误提交生成形态导致崩溃）'
      ],
      执行: () => {
        必须成功(['git', 'checkout', '--', 资产清单相对路径], '还原 assets.ts')
        const 内容 = readFileSync(资产清单文件, 'utf8')
        if (/^\s*import\s/m.test(内容)) {
          throw new 发版中止('assets.ts 仍是生成形态（含 import），禁止提交——已中止')
        }
        if (!/EMBEDDED_ASSETS:\s*Record<string,\s*string>\s*=\s*\{\s*\}/.test(内容)) {
          throw new 发版中止('assets.ts 的 EMBEDDED_ASSETS 不是空映射，禁止提交——已中止')
        }
        const 残留 = 运行(['git', 'status', '--porcelain', '--', 资产清单相对路径], { 打印: false })
        if (残留.标准输出.trim() !== '') {
          throw new 发版中止('assets.ts 还原后仍有改动，提交前必须为空映射——已中止')
        }
        console.log('  ✓ assets.ts 已还原为空映射且工作区干净')
      }
    },
    {
      序号: 5,
      名称: '冒烟：产物启动 + 版本号 + /api/ping + 首页 200',
      预告: [
        '启动本机对应平台的产物（--no-open），数据目录指到临时目录',
        '断言横幅版本号 / /api/ping 的 version / 首页 HTTP 200'
      ],
      执行: async () => {
        if (跳过冒烟) {
          console.log('  ⚠ 已按 --skip-smoke 跳过冒烟（发版检查单第 2/3 条需另行人工验证）')
          return
        }
        const 平台产物 =
          process.platform === 'win32'
            ? join(发布目录, `${产物前缀}_v${目标版本}_win-x64.exe`)
            : process.platform === 'linux'
              ? join(发布目录, `${产物前缀}_v${目标版本}_linux-x64`)
              : null
        if (平台产物 === null) {
          throw new 发版中止(`当前平台（${process.platform}）没有可冒烟的产物；请在 Windows/Linux 上发版，或加 --skip-smoke`)
        }
        await 冒烟(目标版本, 平台产物)
      }
    },
    {
      序号: 6,
      名称: '提交 + 打标签 + 推送（commit 与 tag 都推）',
      预告: [
        'git add package.json',
        `git commit -m "${提交信息}"（package.json 无改动时跳过，标签打在当前 HEAD）`,
        `git tag ${标签}`,
        `git push origin ${当前分支}`,
        `git push origin ${标签}`
      ],
      执行: () => {
        必须成功(['git', 'add', 'package.json'], 'git add package.json')
        const 暂存 = 运行(['git', 'diff', '--cached', '--name-only'], { 打印: false })
        if (暂存.标准输出.trim() === '') {
          console.log('  package.json 无改动（版本号未变），跳过 commit，标签打在当前 HEAD')
        } else {
          必须成功(['git', 'commit', '-m', 提交信息], 'git commit')
        }
        必须成功(['git', 'tag', 标签], `打标签 ${标签}`)
        必须成功(['git', 'push', 'origin', 当前分支], `推送分支 ${当前分支}`)
        必须成功(['git', 'push', 'origin', 标签], `推送标签 ${标签}`)
        console.log(`  ✓ 已提交并推送 commit 与标签 ${标签}`)
      }
    },
    {
      序号: 7,
      名称: '创建草稿 Release + 逐个上传 + 逐个核对资产清单',
      预告: [
        `gh release create ${标签} --draft --title CCNewTools\ v${目标版本} --notes "${发布说明}"`,
        ...产物列表.map(
          (p) => `gh release upload ${标签} dist/发布/${p.文件名} --clobber，随后 gh release view ${标签} --json assets 核对`
        ),
        '判据：清单里必须有该文件名、state=uploaded、size 与本地一致；不符即中止（上传 EOF 假成功）'
      ],
      执行: () => {
        必须成功(
          ['gh', 'release', 'create', 标签, '--draft', '--title', `CCNewTools v${目标版本}`, '--notes', 发布说明],
          '创建草稿 Release'
        )
        console.log(`  ✓ 草稿 Release ${标签} 已创建`)
        for (const 产物 of 产物列表) {
          const 路径 = join(发布目录, 产物.文件名)
          const 本地字节 = statSync(路径).size
          // 上传命令可能因代理 EOF 报错但资产其实已上去（或反过来）：一律以资产清单为判据，最多试 3 次
          let 资产: 远端资产 | undefined
          for (let 次 = 1; 次 <= 3; 次++) {
            运行(['gh', 'release', 'upload', 标签, 路径, '--clobber'], { 尾部行数: 3 })
            资产 = 读取资产清单(标签).find((a) => a.name === 产物.文件名)
            if (资产 !== undefined && (资产.state === undefined || 资产.state === 'uploaded') && 资产.size === 本地字节) break
            if (次 === 3) {
              throw new 发版中止(`上传 ${产物.文件名} 三次都没在资产清单里落定（上传假成功）——已中止，草稿 Release 保留未发布`)
            }
            if (资产 !== undefined && 资产.apiUrl !== undefined) {
              // 残留了半截 / 旧的同名资产：--clobber 偶尔删不掉，按 apiUrl 删了再传
              console.log(`  ⚠ ${产物.文件名} 清单里状态不对（state=${资产.state ?? '未知'} size=${资产.size}），删除后重传`)
              运行(['gh', 'api', '--method', 'DELETE', 资产.apiUrl], { 打印: false })
            } else {
              console.log(`  ⚠ ${产物.文件名} 第 ${次} 次上传后清单里还没有它，重试`)
            }
            Bun.sleepSync(4000)
          }
          console.log(`  ✓ ${产物.文件名} 已在资产清单中（${本地字节} 字节，state=${资产?.state ?? '未知'}）`)
        }
        const 清单 = 读取资产清单(标签)
        if (清单.length !== 产物列表.length) {
          throw new 发版中止(
            `资产清单数量不符：远端 ${清单.length} 个 / 预期 ${产物列表.length} 个——已中止`
          )
        }
        console.log(`  ✓ 资产清单共 ${清单.length} 个，与预期一致`)
      }
    },
    {
      序号: 8,
      名称: 'digest 比对（本地 sha256 ↔ 远端 assets.digest）',
      预告: ['逐个计算 dist/发布/ 三个产物的 sha256，与 gh release view --json assets 的 digest 字段核对'],
      执行: async () => {
        const 清单 = 读取资产清单(标签)
        for (const 产物 of 产物列表) {
          const 资产 = 清单.find((a) => a.name === 产物.文件名)
          if (!资产) throw new 发版中止(`资产清单缺少 ${产物.文件名}——已中止`)
          if (!资产.digest) throw new 发版中止(`远端资产 ${产物.文件名} 没有 digest 字段——已中止`)
          const 本地 = await 本地摘要(join(发布目录, 产物.文件名))
          if (本地 !== 资产.digest) {
            throw new 发版中止(
              `digest 不一致，绝不发布：${产物.文件名}\n  本地 ${本地}\n  远端 ${资产.digest}`
            )
          }
          console.log(`  ✓ ${产物.文件名} ${本地}`)
        }
      }
    },
    {
      序号: 9,
      名称: '发布 Release + 终验',
      预告: [
        `gh release edit ${标签} --draft=false`,
        `gh release view ${标签} --json isDraft,assets,url 终验（isDraft=false、资产数量、digest）`
      ],
      执行: async () => {
        必须成功(['gh', 'release', 'edit', 标签, '--draft=false'], '发布 Release')
        const 结果 = 带重试(() => 必须成功(
          ['gh', 'release', 'view', 标签, '--json', 'isDraft,assets,url'],
          '终验读取 Release',
          { 打印: false }
        ))
        const 数据 = JSON.parse(结果.标准输出) as { isDraft: boolean; assets?: 远端资产[]; url?: string }
        if (数据.isDraft !== false) throw new 发版中止('终验失败：Release 仍是草稿')
        const 清单 = 数据.assets ?? []
        if (清单.length !== 产物列表.length) {
          throw new 发版中止(`终验失败：资产数量 ${清单.length} ≠ ${产物列表.length}`)
        }
        for (const 产物 of 产物列表) {
          const 资产 = 清单.find((a) => a.name === 产物.文件名)
          if (!资产) throw new 发版中止(`终验失败：资产清单缺少 ${产物.文件名}`)
          const 本地 = await 本地摘要(join(发布目录, 产物.文件名))
          if (资产.digest !== 本地) {
            throw new 发版中止(`终验失败：${产物.文件名} digest 不一致（远端 ${String(资产.digest)} / 本地 ${本地}）`)
          }
        }
        console.log(`  ✓ 已发布：${数据.url ?? 标签}（isDraft=false，${清单.length} 个资产，digest 全部一致）`)
      }
    }
  ]

  for (const 步骤项 of 步骤) {
    console.log(`\n───── 第 ${步骤项.序号} 步：${步骤项.名称} ─────`)
    const 本步只读 = 步骤项.只读 === true
    if (!正式执行 && !本步只读) {
      for (const 行 of 步骤项.预告) console.log(`  [预演] ${行}`)
      continue
    }
    try {
      await 步骤项.执行()
      if (正式执行) console.log(`✅ 第 ${步骤项.序号} 步完成：${步骤项.名称}`)
      else console.log('  （只读预检已实际执行，未产生任何改动）')
    } catch (e) {
      const 消息 = e instanceof Error ? e.message : String(e)
      if (!正式执行) {
        console.log(`  ⚠ 预检发现问题（正式执行时会在这一步中止）：\n${缩进(消息, '    ')}`)
        continue
      }
      console.error(`\n❌ 第 ${步骤项.序号} 步「${步骤项.名称}」失败：`)
      console.error(缩进(消息, '   '))
      if (步骤项.序号 >= 7) {
        console.error('   提示：草稿 Release 仍保留未发布，可核对后手工补传（gh release upload），或删除重发。')
      }
      console.error('已中止，后续步骤未执行。')
      process.exit(1)
    }
  }

  if (正式执行) {
    console.log(`\n🎉 发版完成：${标签}`)
  } else {
    console.log('\n预演结束：以上操作均未执行（未改文件、未提交、未推送、未上传、未发布）。')
    console.log('确认无误后加 --yes 真正执行，例如：')
    console.log(`  bun scripts/发版.ts --yes --version ${目标版本}`)
  }
}

// 仅作为入口脚本时跑主流程（导出 冒烟 供单独验证）
if (import.meta.main) {
  主流程().catch((e) => {
    const 消息 = e instanceof Error ? e.message : String(e)
    console.error(`\n❌ 发版中止：${消息}`)
    process.exit(1)
  })
}

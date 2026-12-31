<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, computed, watch } from 'vue'
import { useTheme } from 'vuetify'
import { store, scheduleSettingsSave, showToast, showError, goHome, restoreSession, saveSession } from './store.ts'
import { loadSettings, openFolder } from './api.ts'
import Screen0 from './screens/Screen0.vue'
import Screen1 from './screens/Screen1.vue'
import Screen2 from './screens/Screen2.vue'
import Screen3 from './screens/Screen3.vue'
import TraceScreen1 from './screens/TraceScreen1.vue'
import TraceScreen2 from './screens/TraceScreen2.vue'
import RegressScreen1 from './screens/RegressScreen1.vue'
import RegressScreen2 from './screens/RegressScreen2.vue'
import ReportScreen1 from './screens/ReportScreen1.vue'
import ReportScreen2 from './screens/ReportScreen2.vue'
import ToolsScreen from './screens/ToolsScreen.vue'
import GenProgress from './components/GenProgress.vue'
import Changelog from './components/Changelog.vue'
import { Toaster, toast as ding } from '@yusufceng1z/ding-vue'

// vite define 注入（来源根 package.json）；必须先绑到局部常量——模板里直接写裸标识符
// 会被 Vue 编译成 _ctx.__APP_VERSION__ 属性访问，define 的标识符替换匹配不上
const appVersion = __APP_VERSION__
/** 各视图的标题（顶栏与浏览器标签页共用） */
const TOOL_TITLE: Record<string, string> = {
  home: '测试文档工具集', convert: '大纲转换', trace: '追踪文档生成', regress: '回归测试说明', report: '报告统计与需求符合性', tools: '小工具集合'
}

const theme = useTheme()
// 顶栏 stepper 随工具切换（11-工具集首页：顶栏三态）
const STEPS = {
  convert: ['选择大纲', '核对与编辑', '生成文档'],
  trace: ['选大纲', '生成文档'],
  regress: ['选大纲与记录', '生成文档'],
  report: ['选输入并生成', '表38 预览与编辑']
} as const
// 使用说明对话框（08 交付物：内置界面，顶栏 ? 打开）
const about = ref(false)

/** 当前工具的步骤名与当前步（顶栏居中 stepper；首页态无 stepper） */
const curSteps = computed(() => (store.view === 'trace' ? STEPS.trace : store.view === 'regress' ? STEPS.regress : store.view === 'report' ? STEPS.report : STEPS.convert))
const curStep = computed(() => (store.view === 'trace' ? store.traceScreen : store.view === 'regress' ? store.regressScreen : store.view === 'report' ? store.reportScreen : store.screen))

onMounted(async () => {
  try {
    const s = await loadSettings()
    if (s.theme === 'dark' || s.theme === 'light') {
      store.theme = s.theme
      theme.global.name.value = s.theme
    }
  } catch {
    // 服务未就绪时忽略
  }
  // ding 弹层主题随应用（不跟系统——应用有自己的深浅切换）
  ding.configure({ theme: store.theme === 'dark' ? 'dark' : 'light' })
  // 禁用浏览器恢复横向滚动位置（F5 后画面被横移的诱因之一）
  if ('scrollRestoration' in history) history.scrollRestoration = 'manual'
  // 刷新恢复（sessionStorage：同标签刷新保留，新标签回首页）
  await restoreSession()
})

// 会话快照：视图 / 屏号 / 当前大纲 hash / 当前用例（项目存档本身不动）
watch(
  () => [store.view, store.screen, store.outline.hash, store.traceType, store.currentIdx] as const,
  () => saveSession()
)

// 浏览器标签页标题随工具变化（多开标签时好认）
watch(() => store.view, v => { document.title = v === 'home' ? TOOL_TITLE.home : (TOOL_TITLE[v] ?? '') + ' · ' + TOOL_TITLE.home }, { immediate: true })

// —— 浏览器后退键：在应用内回退（工具内屏号 / 首页），不再把用户带出应用 ——
// 每次视图或屏号变化压一条历史记录；后退时按记录恢复，守卫与点步进器相同（stepClick）。
interface NavState { view: string; screen: number; traceScreen: number; regressScreen: number; reportScreen: number }
function navSnapshot(): NavState {
  return { view: store.view, screen: store.screen, traceScreen: store.traceScreen, regressScreen: store.regressScreen, reportScreen: store.reportScreen }
}
function sameNav(a: NavState | null, b: NavState): boolean {
  return a !== null && a.view === b.view && a.screen === b.screen && a.traceScreen === b.traceScreen &&
    a.regressScreen === b.regressScreen && a.reportScreen === b.reportScreen
}
watch(
  () => [store.view, store.screen, store.traceScreen, store.regressScreen, store.reportScreen] as const,
  () => {
    const now = navSnapshot()
    // 后退 / 前进时状态已经由历史记录带到位（监听器是异步触发的，不能靠标志位区分），不再压新记录
    if (sameNav(history.state as NavState | null, now)) return
    history.pushState(now, '')
  }
)
function onPop(e: PopStateEvent): void {
  const s = e.state as NavState | null
  if (s === null || typeof s.view !== 'string') return
  if (s.view === 'home') {
    goHome()
    return
  }
  if (s.view !== store.view) store.view = s.view as typeof store.view
  if (s.view === 'tools') return
  const n = s.view === 'trace' ? s.traceScreen : s.view === 'regress' ? s.regressScreen : s.view === 'report' ? s.reportScreen : s.screen
  if (n === 1 || n === 2 || n === 3) stepClick(n)
}
onMounted(() => {
  history.replaceState(navSnapshot(), '')
  window.addEventListener('popstate', onPop)
})
onBeforeUnmount(() => window.removeEventListener('popstate', onPop))

/** 在文件管理器里打开数据文件夹（服务端只接受数据目录内的路径；空路径 = 数据目录本身） */
async function openDataFolder(): Promise<void> {
  try {
    const r = await openFolder('')
    if (!r.ok) showError(r.error ?? '无法打开数据文件夹')
  } catch {
    showError('无法打开数据文件夹：服务未响应')
  }
}

function toggleTheme(): void {
  store.theme = store.theme === 'dark' ? 'light' : 'dark'
  theme.global.name.value = store.theme
  ding.configure({ theme: store.theme === 'dark' ? 'dark' : 'light' })
  scheduleSettingsSave()
}

/** stepper 点击守卫（工具一守卫原样保留；工具二/工具三同构） */
function stepClick(n: number): void {
  // 工具四：第 1 页选输入并生成，第 2 页表38 预览与人工编辑（没生成过不让进）
  if (store.view === 'report') {
    if (n === 2 && store.reportResult === null) {
      showToast('请先生成报告')
      return
    }
    store.reportScreen = n as 1 | 2
    return
  }
  if (store.view === 'trace') {
    if (n === 1) {
      store.traceScreen = 1
      return
    }
    if (!store.traceParsed) {
      showToast('请先选择并解析大纲')
      return
    }
    store.traceScreen = 2
    return
  }
  if (store.view === 'regress') {
    if (n === 1) {
      store.regressScreen = 1
      return
    }
    if (store.regressDraft === null) {
      showToast('请先上传测试记录并完成解析')
      return
    }
    // 必填参数硬闸（2026-11-22 用户拍板"没填不能进下一步"）：人员与测试时间范围
    if (store.params.tester.trim() === '' || store.params.monitor.trim() === '' || (store.params.timeStart ?? '') === '' || (store.params.timeEnd ?? '') === '') {
      store.regressScreen = 1
      showToast('请先在第一屏填写测试人员、监测人员与测试时间范围')
      return
    }
    if (store.params.timeStart > store.params.timeEnd) {
      store.regressScreen = 1
      showToast('测试时间的止期不能早于起期')
      return
    }
    store.regressScreen = 2
    return
  }
  if (n === 1) {
    store.screen = 1
    return
  }
  if (!store.parsed) {
    showToast(store.outlineDeleted ? '文件已删除，请重新解析' : '请先选择并解析大纲')
    return
  }
  if (n === 3 && store.screen !== 3) {
    showToast('请先点击「生成文档」')
    return
  }
  store.screen = n as 2 | 3
}
</script>

<template>
  <v-app>
    <v-app-bar elevation="0" class="cn-bar">
      <!-- 工具态：左侧「‹ 工具集」返回；首页态：无 -->
      <button v-if="store.view !== 'home'" class="back" @click="goHome">
        <v-icon size="16">mdi-chevron-left</v-icon>
        <span>工具集</span>
      </button>
      <div class="brand">
        <div class="brand-mark"><v-icon size="17">mdi-file-word-box</v-icon></div>
        <span class="app-title">{{ TOOL_TITLE[store.view] }}</span>
        <span class="ver">v{{ appVersion }}</span>
        <span class="local-chip" title="解析、核对与生成都在本机完成"><i />本地引擎 · 离线可用</span>
      </div>
      <div class="spacer" />
      <nav v-if="store.view !== 'home' && store.view !== 'tools'" class="stepper">
        <template v-for="(t, i) in curSteps" :key="t">
          <button
            class="step"
            :class="{ active: curStep === i + 1, done: curStep > i + 1 }"
            @click="stepClick(i + 1)"
          >
            <span class="dot">
              <v-icon v-if="curStep > i + 1" size="12">mdi-check</v-icon>
              <template v-else>{{ i + 1 }}</template>
            </span>
            <span class="lbl">{{ t }}</span>
          </button>
          <span v-if="i < curSteps.length - 1" class="link" />
        </template>
      </nav>
      <div class="spacer" />
      <Changelog v-if="store.view === 'home'" />
      <button class="icon-btn" title="使用说明" aria-label="使用说明" @click="about = true">
        <v-icon size="17">mdi-help-circle-outline</v-icon>
      </button>
      <button class="icon-btn" :title="store.theme === 'dark' ? '切换浅色' : '切换深色'" :aria-label="store.theme === 'dark' ? '切换浅色主题' : '切换深色主题'" @click="toggleTheme">
        <v-icon size="17">{{ store.theme === 'dark' ? 'mdi-weather-sunny' : 'mdi-weather-night' }}</v-icon>
      </button>
    </v-app-bar>

    <v-main>
      <!-- 显式 duration：窗口隐藏时 CSS transitionend 不触发，mode="out-in" 会永久卡在
           leave 阶段（实测复现）——显式值让 Vue 用 setTimeout 定界，不依赖动画事件 -->
      <Transition name="screen" mode="out-in" :duration="{ enter: 240, leave: 180 }">
        <Screen0 v-if="store.view === 'home'" />
        <Screen1 v-else-if="store.view === 'convert' && store.screen === 1" />
        <Screen2 v-else-if="store.view === 'convert' && store.screen === 2" />
        <Screen3 v-else-if="store.view === 'convert'" />
        <RegressScreen1 v-else-if="store.view === 'regress' && store.regressScreen === 1" />
        <RegressScreen2 v-else-if="store.view === 'regress'" />
        <!-- 工具四两页：第 1 页常驻（v-show），切到第 2 页再回来输入与已上传文件都还在 -->
        <div v-else-if="store.view === 'report'">
          <ReportScreen1 v-show="store.reportScreen === 1" />
          <ReportScreen2 v-if="store.reportScreen === 2" />
        </div>
        <ToolsScreen v-else-if="store.view === 'tools'" />
        <TraceScreen1 v-else-if="store.traceScreen === 1" />
        <TraceScreen2 v-else />
      </Transition>
    </v-main>

    <!-- ding 弹层挂载点（2026-11-21 起替代 v-snackbar，主题随应用切换） -->
    <Toaster position="bottom-center" />

    <!-- 使用说明（08：一页说明内置界面，丢失手册也能自助） -->
    <v-dialog v-model="about" max-width="620">
      <v-card rounded="lg">
        <v-card-title class="d-flex align-center">
          <v-icon class="mr-2" color="primary">mdi-file-word-box</v-icon>
          <span>测试文档工具集</span>
          <span class="about-ver">v{{ appVersion }}</span>
          <v-spacer />
          <v-btn icon size="small" variant="text" @click="about = false">
            <v-icon>mdi-close</v-icon>
          </v-btn>
        </v-card-title>
        <v-divider />
        <v-card-text class="about-body">
          <div class="sec">打开界面</div>
          <p>双击 exe 启动后会<b>自动打开默认浏览器</b>进入界面；个别机器没设默认浏览器时不弹出，把黑色控制台窗口里显示的地址（默认
            <code>http://127.0.0.1:8300</code>，被占用时自动换下一个端口，以控制台显示为准）抄进浏览器即可。</p>

          <div class="sec">工具有哪些</div>
          <ul>
            <li><b>大纲转换</b>：导入测试大纲 → 核对与编辑 → 生成测试说明与测试记录两份 Word。</li>
            <li><b>追踪文档生成</b>：大纲 / 记录 / 回归说明 → 四类追踪表，复制表格贴入自己的文档。</li>
            <li><b>回归测试说明</b>：大纲 + 测试记录 → 筛出不通过用例 → 回归说明与回归记录。</li>
            <li><b>报告统计与需求符合性</b>：大纲 + 首轮 / 回归记录 → 测评报告（表38 可预览与人工编辑）。</li>
            <li><b>小工具集合</b>：说明↔记录互转、单元格填充 / 清空、提取右侧内容、记录交付体检、外发清理、测试项与用例统计。</li>
          </ul>

          <div class="sec">核对时的键盘操作</div>
          <p>Alt+↑ / ↓ 切换用例 · Ctrl+Enter 标记已核对并下一条 · Alt+S 跳到下一个可疑 · Ctrl+S 立即保存。步骤表里按 Esc 放弃本次修改；删除步骤后可在提示里点「撤销」。</p>

          <div class="sec">数据保存在哪里</div>
          <p>exe 旁边的 <code>数据/</code> 文件夹（上传的大纲副本、核对修改、参数设置都在里面，全程不联网）。<b>换电脑</b>：把
            exe 和 <code>数据/</code> 文件夹一起拷贝；<b>升级</b>：用新 exe 覆盖旧的，<code>数据/</code> 不用动。</p>
          <v-btn size="small" variant="tonal" color="primary" prepend-icon="mdi-folder-open-outline" class="mt-1" @click="openDataFolder">打开数据文件夹</v-btn>

          <div class="sec">常见问题</div>
          <ul>
            <li>只有黑窗口、没见着界面？浏览器没自动弹出时，用浏览器打开控制台里显示的地址即可。</li>
            <li>页面一片空白？浏览器版本太旧，请换 2022 年以后的 Chrome / Edge。</li>
            <li>公司代理环境打不开页面？在代理设置里"绕过本地地址"（把 127.0.0.1 加入例外）。</li>
            <li>首次运行被 Windows 蓝色提示拦截？点「更多信息」→「仍要运行」；杀毒软件误报时加入信任白名单。</li>
            <li>核对时的修改会丢吗？不会，自动保存；直接关闭窗口，下次打开项目继续。</li>
          </ul>
        </v-card-text>
      </v-card>
    </v-dialog>
  </v-app>
  <GenProgress />
</template>

<style scoped>
/* 顶栏 v2（视觉系统「工程仪器」）：实色表面 + 细底边。
   曾用 backdrop-filter 玻璃模糊，但在部分 Win10 / 老显卡驱动上顶栏持续闪烁
   （用户内网机器实测第二屏顶部闪烁）；顶栏下方本就是纯色页底，模糊无视觉收益，去掉该属性 */
.v-app-bar {
  background: var(--cn-surface) !important;
  border-bottom: 1px solid var(--cn-border);
  box-shadow: none !important;
  color: var(--cn-fg);
}
/* 「‹ 工具集」返回 */
.back {
  display: flex; align-items: center; gap: 1px;
  margin-left: 10px; padding: 5px 9px 5px 5px; border-radius: var(--cn-r-2);
  color: var(--cn-muted); font-size: 12.5px; cursor: pointer;
  background: none; border: 1px solid transparent;
  transition: background var(--cn-dur-2) var(--cn-ease-out), color var(--cn-dur-2) var(--cn-ease-out);
}
.back:hover { background: var(--cn-surface-soft); color: var(--cn-fg); border-color: var(--cn-border); }
.brand { display: flex; align-items: center; gap: 10px; }
.brand-mark {
  width: 30px; height: 30px; border-radius: var(--cn-r-2); margin-left: 8px;
  background: var(--cn-accent-strong);
  color: #fff;
  box-shadow: 0 2px 8px rgba(33, 108, 190, 0.3), inset 0 1px 0 rgba(255, 255, 255, 0.28);
  display: flex; align-items: center; justify-content: center;
}
.app-title {
  font-family: var(--cn-font-display);
  font-size: 14.5px; font-weight: 680; color: var(--cn-fg); letter-spacing: 0.01em;
}
/* 版本徽标（08：版本号三处可见之一）；__APP_VERSION__ 由 vite define 注入 */
.ver {
  font-size: 10px; color: var(--cn-subtle); margin-left: 2px;
  font-family: var(--cn-font-mono); letter-spacing: 0.05em;
  border: 1px solid var(--cn-border); border-radius: var(--cn-r-1); padding: 1px 7px;
}
.spacer { flex: 1; }
/* 工具内 stepper 绝对居中；首页态不渲染 */
.stepper { display: flex; align-items: center; position: absolute; left: 50%; top: 50%; transform: translate(-50%, -50%); }
.step {
  display: flex; align-items: center; gap: 7px; padding: 5px 9px;
  border-radius: var(--cn-r-2); color: var(--cn-muted);
  border: 1px solid transparent;
  transition: background var(--cn-dur-2) var(--cn-ease-out), color var(--cn-dur-2) var(--cn-ease-out);
}
.step:hover { background: var(--cn-surface-soft); color: var(--cn-fg); }
.dot {
  width: 20px; height: 20px; border-radius: 50%; flex: none;
  border: 1px solid var(--cn-border-strong);
  background: var(--cn-surface);
  display: flex; align-items: center; justify-content: center;
  font-family: var(--cn-font-mono);
  font-size: 10px; font-weight: 650;
  transition: background var(--cn-dur-2) var(--cn-ease-out), border-color var(--cn-dur-2) var(--cn-ease-out), color var(--cn-dur-2) var(--cn-ease-out);
}
.lbl { font-size: 12px; white-space: nowrap; }
.step.active { color: var(--cn-accent-text); font-weight: 650; }
.step.active .dot { border-color: var(--cn-accent); box-shadow: inset 0 0 0 4px var(--cn-accent-soft); color: var(--cn-accent-text); }
.step.done { color: var(--cn-success); }
.step.done .dot { background: var(--cn-success-soft); border-color: #a6d7bf; color: var(--cn-success); }
.link { width: 22px; height: 1px; background: var(--cn-border); margin: 0 3px; }
/* 顶栏图标按钮（帮助/主题）：32px 描边方钮 */
.local-chip {
  display: inline-flex; align-items: center; gap: 6px;
  height: 24px; padding: 0 9px; margin-left: 2px;
  border: 1px solid var(--cn-border); border-radius: 999px;
  background: var(--cn-surface-soft); color: var(--cn-muted);
  font-size: 11px; white-space: nowrap;
}
.local-chip i { width: 6px; height: 6px; border-radius: 50%; background: var(--cn-accent); flex: none; }
@media (max-width: 1280px) { .local-chip { display: none; } }

.icon-btn {
  width: 36px; height: 36px; margin-right: 6px;
  border: 1px solid transparent; border-radius: var(--cn-r-2);
  background: transparent; color: var(--cn-muted);
  display: grid; place-items: center; cursor: pointer;
  transition: background var(--cn-dur-2) var(--cn-ease-out), color var(--cn-dur-2) var(--cn-ease-out);
}
/* v5 评审 012：默认安静、hover 才上浅蓝，边框留给容器与表格 */
.icon-btn:hover { background: var(--cn-accent-soft); color: var(--cn-fg); }
.icon-btn:active { transform: scale(0.97); }
/* 屏切换：进入 240ms / 退出 180ms，横向 12px（只动 transform/opacity） */
.screen-enter-active { transition: opacity 0.24s var(--cn-ease-out), transform 0.24s var(--cn-ease-out); }
.screen-leave-active { transition: opacity 0.18s var(--cn-ease-out), transform 0.18s var(--cn-ease-out); }
.screen-enter-from { opacity: 0; transform: translateX(12px); }
.screen-leave-to { opacity: 0; transform: translateX(-8px); }
@media (prefers-reduced-motion: reduce) {
  .screen-enter-active, .screen-leave-active { transition: none; }
}
@media (max-width: 940px) { .lbl { display: none; } .link { width: 14px; } .back span { display: none; } }
/* 绝对居中的导航不感知两侧内容，窄窗口靠分档收缩防撞 */
@media (max-width: 700px) {
  .app-title { display: none; }
  .step { padding: 5px 6px; }
  .link { width: 10px; margin: 0 2px; }
  .brand-mark { margin-left: 2px; }
  .ver { margin-left: 4px; }
}
/* 使用说明对话框（v-dialog 传送到 body 渲染，scoped 属性编译期落在节点上，样式仍生效） */
.about-ver {
  font-size: 11px; margin-left: 8px;
  font-family: Consolas, monospace; letter-spacing: 0.4px;
  color: rgba(var(--v-theme-on-surface), 0.6);
}
.about-body { line-height: 1.8; font-size: 13.5px; padding-top: 14px; }
.about-body .sec {
  font-weight: 600; font-size: 13px; margin: 14px 0 2px;
  color: rgb(var(--v-theme-primary));
}
.about-body .sec:first-child { margin-top: 0; }
.about-body p { margin: 0 0 4px; }
.about-body ul { margin: 0; padding-left: 20px; }
.about-body li { margin-bottom: 4px; }
.about-body b { font-weight: 600; }
.about-body code {
  background: rgba(var(--v-theme-primary), 0.1); padding: 0 5px;
  border-radius: 4px; font-size: 12.5px;
}
</style>

#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
界面冒烟测试（CCNewTools 前端，Playwright 驱动）

============================ 怎么运行 ============================
    python tests/e2e/界面冒烟.py

可选环境变量：
    CC_BASE   服务地址，默认 http://127.0.0.1:8300

============================ 前置条件 ============================
 1. 本地服务已在跑（默认 8300），本脚本**不会**启动、也不会停止它；
    服务没起时脚本直接失败退出，不改动任何东西。
 2. 本机 Python 3 有 playwright 包且已装浏览器二进制
    （本机实测可用的是 chromium_headless_shell；未装时不要静默安装，按报错提示处理）。
 3. 本机有 bun（生成合成夹具用；只读仓库源码，不写仓库）。
 4. 夹具由 tests/e2e/生成测试记录夹具.ts 用仓库合成器（tests/helpers/ooxml.ts）
    生成到系统临时目录，**不使用任何真实业务文档**。

============================ 覆盖场景 ============================
 1 首页        4 张主流程大卡 + 7 张小工具小卡；点任意小卡直达对应 tab（逐张点验）
 2 小工具集合  7 个 tab 可切换（各自主按钮就位、说明文案互不相同）；换 tab 清空已选文件
 3 记录体检    未选文件点「开始体检」报错；上传合成记录后出结论条 + 四类计数筛选 + 明细表
 4 外发清理    三项复选存在；一项不勾点「开始清理」报错
 5 窄屏 390×844  首页栅格降单列、页面无横向溢出；页签轨不换行、可横向滚动、高亮块仍在
 6 深色主题    切换后首页背景色变化；**测完切回浅色**，并把服务端设置还原成开工前快照
 7 统计        未选文件点「开始统计」报错；上传合成记录后出两种用例口径的三档数；切轮次自动重算

============================ 副作用说明 ============================
 场景 6 会切换主题（主题存在服务端设置里）。脚本开头快照 /api/settings，
 收尾无论成败都把 params 原样写回、并把 theme 固定为 light，再二次校验。
 体检与清理只走内存/接口，不落盘、不改任何项目数据。

全部断言基于文本与状态（DOM 文本、computed 样式、几何、window.__store），
不依赖截图；失败时打印「场景 / 断言名 / 期望 / 实际」。退出码：全绿 0，有失败 1。
"""

import json
import os
import subprocess
import sys
import tempfile
import traceback
import urllib.request
from pathlib import Path

from playwright.sync_api import sync_playwright

BASE = os.environ.get('CC_BASE', 'http://127.0.0.1:8300').rstrip('/')
ROOT = Path(__file__).resolve().parents[2]
夹具脚本 = ROOT / 'tests' / 'e2e' / '生成测试记录夹具.ts'

桌面视口 = {'width': 1943, 'height': 970}
窄屏视口 = {'width': 390, 'height': 844}

主流程大卡 = ['大纲转换', '追踪文档生成', '回归测试说明', '报告统计与需求符合性']
# (首页小卡文案, tab 键, 该 tab 面板里的主按钮文案)
小工具 = [
    ('说明 → 记录', 'spec2rec', '生成测试记录'),
    ('记录 → 说明', 'rec2spec', '生成测试说明'),
    ('单元格填充 / 清空', 'cells', '填充'),
    ('提取右侧内容', 'extract', '提取'),
    ('记录交付体检', 'checkup', '开始体检'),
    ('外发清理', 'cleanup', '开始清理'),
    ('测试项与用例统计', 'stats', '开始统计'),
]
体检四类 = ['执行列未填', '人员时间未填', '编号与追踪', '未通过无问题单']
清理三项 = ['接受全部修订', '清空批注', '清文档属性']

try:
    sys.stdout.reconfigure(encoding='utf-8')
except Exception:
    pass


# ---------------------------------------------------------------- 断言记录

class 记录:
    def __init__(self):
        self.通过 = 0
        self.失败 = []

    def 断言(self, 场景, 名称, 期望, 实际, 条件=None):
        成立 = (期望 == 实际) if 条件 is None else bool(条件)
        if 成立:
            self.通过 += 1
            print(f'  [通过] {场景} / {名称}')
        else:
            self.失败.append((场景, 名称, 期望, 实际))
            print(f'  [失败] {场景} / {名称}')
            print(f'         期望：{期望!r}')
            print(f'         实际：{实际!r}')

    def 异常(self, 场景, err):
        self.失败.append((场景, '场景执行中断', '无异常', repr(err)))
        print(f'  [失败] {场景} / 场景执行中断')
        print('         期望：无异常')
        print(f'         实际：{err!r}')
        print(''.join(traceback.format_exception_only(type(err), err)).strip())


# ---------------------------------------------------------------- 页面小工具

def 文本(page, selector):
    return page.eval_on_selector_all(selector, 'els => els.map(e => e.textContent.trim())')


def 栅格列数(page, selector):
    值 = page.eval_on_selector(selector, 'e => getComputedStyle(e).gridTemplateColumns')
    return len([x for x in 值.split() if x.strip() != ''])


def 等待(page, 表达式, timeout=10000):
    page.wait_for_function(表达式, timeout=timeout)


def 打开首页(page):
    page.goto(BASE + '/', wait_until='networkidle')
    等待(page, "window.__store !== undefined && document.querySelector('.wrap') !== null")
    等待(page, "window.__store.view === 'home'")
    page.wait_for_timeout(400)


def 进小工具(page, 名称, tab):
    page.locator('.mini', has_text=名称).first.click()
    等待(page, f"window.__store.view === 'tools' && window.__store.toolsTab === '{tab}'")
    等待(page, "document.querySelector('.tabs .tab.on') !== null")
    page.wait_for_timeout(200)


def 回首页(page):
    page.locator('button.back').first.click()
    等待(page, "window.__store.view === 'home'")


def 选文件(page, 路径):
    # 2026-12-29 上传区统一后是 UploadZone（.uz-zone）：选完进入完成态，标题变「已选择文件」
    page.locator('input[type=file]').first.set_input_files(str(路径))
    等待(page, "document.querySelector('.uz-zone .uz-title')?.textContent.trim() === '已选择文件'")


def 切tab(page, 名称, 主按钮):
    page.locator('.tabs .tab', has_text=名称).first.click()
    等待(page, "document.querySelector('.tabs .tab.on') !== null && "
              f"document.querySelector('.tabs .tab.on').textContent.trim() === '{名称}'")
    等待(page, "document.querySelector('.panel') !== null && "
              f"document.querySelector('.panel').innerText.includes('{主按钮}')")
    page.wait_for_timeout(250)


def 读设置():
    with urllib.request.urlopen(BASE + '/api/settings', timeout=10) as r:
        return json.loads(r.read().decode('utf-8'))


def 写设置(params, theme):
    数据 = json.dumps({'params': params, 'theme': theme}, ensure_ascii=False).encode('utf-8')
    请求 = urllib.request.Request(BASE + '/api/settings', data=数据,
                                 headers={'Content-Type': 'application/json'}, method='POST')
    with urllib.request.urlopen(请求, timeout=10) as r:
        return json.loads(r.read().decode('utf-8'))


def 生成夹具():
    目录 = tempfile.mkdtemp(prefix='ccnewtools-e2e-')
    结果 = subprocess.run(['bun', str(夹具脚本), 目录], cwd=str(ROOT),
                        capture_output=True, text=True, encoding='utf-8')
    if 结果.returncode != 0:
        raise RuntimeError('生成夹具失败：' + (结果.stderr or 结果.stdout or '未知错误'))
    路径 = [x.strip() for x in 结果.stdout.splitlines() if x.strip()]
    if not 路径:
        raise RuntimeError('生成夹具失败：脚本没有输出产物路径')
    文件 = Path(路径[-1])
    if not 文件.exists():
        raise RuntimeError(f'生成夹具失败：产物不存在 {文件}')
    return 文件


# ---------------------------------------------------------------- 场景

def 场景1_首页(page, R):
    场景 = '1 首页'
    R.断言(场景, '当前视图', 'home', page.evaluate('window.__store.view'))
    R.断言(场景, '主流程大卡数量', 4, page.locator('.card').count())
    R.断言(场景, '主流程大卡名称', 主流程大卡, 文本(page, '.card h3'))
    R.断言(场景, '小工具小卡数量', 7, page.locator('.mini').count())
    R.断言(场景, '小工具小卡名称', [m[0] for m in 小工具], 文本(page, '.mini .mini-name'))
    R.断言(场景, '主次分区标题', ['主流程工具', '小工具'], 文本(page, '.group-title'))

    for 名称, tab, _ in 小工具:
        进小工具(page, 名称, tab)
        R.断言(场景, f'点「{名称}」直达 tab', tab, page.evaluate('window.__store.toolsTab'))
        R.断言(场景, f'点「{名称}」高亮 tab 文案', 名称,
              page.locator('.tabs .tab.on').first.inner_text().strip())
        R.断言(场景, f'点「{名称}」页面标题', '小工具集合',
              page.locator('.head .title').first.inner_text().strip())
        回首页(page)


def 场景2_小工具集合(page, R, 夹具):
    场景 = '2 小工具集合'
    进小工具(page, '说明 → 记录', 'spec2rec')
    R.断言(场景, 'tab 数量', 7, page.locator('.tabs .tab').count())
    R.断言(场景, 'tab 文案', [m[0] for m in 小工具], 文本(page, '.tabs .tab'))

    提示 = []
    for 名称, _, 主按钮 in 小工具:
        切tab(page, 名称, 主按钮)
        R.断言(场景, f'切到「{名称}」高亮 tab', 名称,
              page.locator('.tabs .tab.on').first.inner_text().strip())
        R.断言(场景, f'切到「{名称}」aria-selected', 'true',
              page.locator('.tabs .tab.on').first.get_attribute('aria-selected'))
        # 指示器是弹簧动画，等它落定再量几何
        page.wait_for_timeout(450)
        对齐 = page.evaluate("""() => {
            const on = document.querySelector('.tabs .tab.on').getBoundingClientRect()
            const ind = document.querySelector('.tab-ind').getBoundingClientRect()
            return Math.abs(on.x - ind.x) <= 2 && Math.abs(on.width - ind.width) <= 2
        }""")
        R.断言(场景, f'切到「{名称}」指示器与选中项对齐（≤2px）', True, 对齐)
        面板 = page.locator('.panel').first.inner_text().replace('\n', ' ')
        R.断言(场景, f'切到「{名称}」主按钮就位', f'面板含「{主按钮}」', 面板[:80],
              条件=(主按钮 in 面板))
        提示.append(page.locator('.hint').first.inner_text().strip())
    R.断言(场景, '七个 tab 的说明文案互不相同', 7, len(set(提示)))
    R.断言(场景, '宽屏页签轨不溢出（七个页签完整显示）', True,
          page.eval_on_selector('.tabs', 'e => e.scrollWidth <= e.clientWidth'))

    # 换 tab 清空已选文件
    切tab(page, '记录交付体检', '开始体检')
    选文件(page, 夹具)
    R.断言(场景, '选文件后显示文件名', 夹具.name,
          page.locator('.uz-hint b').first.inner_text().strip())
    R.断言(场景, '选文件后图标转已选态', 1, page.locator('.uz-icon.ok').count())
    切tab(page, '提取右侧内容', '提取')
    R.断言(场景, '换 tab 后回到未选态', '拖入文件，或点击选择',
          page.locator('.uz-zone .uz-title').first.inner_text().strip())
    R.断言(场景, '换 tab 后已选图标消失', 0, page.locator('.uz-icon.ok').count())
    R.断言(场景, '换 tab 后文件名已清空', f'不含「{夹具.name}」',
          page.locator('.uz-zone').first.inner_text().strip(),
          条件=(夹具.name not in page.locator('.uz-zone').first.inner_text()))


def 场景3_记录交付体检(page, R, 夹具):
    场景 = '3 记录交付体检'
    进小工具(page, '记录交付体检', 'checkup')

    page.locator('.panel button', has_text='开始体检').first.click()
    等待(page, "document.querySelector('.alert') !== null")
    R.断言(场景, '未选文件点开始体检报错', '请先选择 .docx 文档',
          page.locator('.alert').first.inner_text().strip())
    R.断言(场景, '未选文件时不出结论条', 0, page.locator('.verdict').count())

    选文件(page, 夹具)
    page.locator('.panel button', has_text='开始体检').first.click()
    page.wait_for_selector('.verdict', timeout=20000)
    page.wait_for_timeout(250)

    结论 = page.locator('.verdict').first.inner_text().replace('\n', ' ').strip()
    R.断言(场景, '结论条判定', '存在必须整改的问题', 结论,
          条件=('存在必须整改的问题' in 结论))
    R.断言(场景, '结论条为不合格样式', 1, page.locator('.verdict.bad').count())
    R.断言(场景, '结论条统计文案（2 例 / 3 步）', '含「2 例 / 3 步」', 结论,
          条件=('2 例 / 3 步' in 结论))

    计数文本 = 文本(page, '.check .chip')
    R.断言(场景, '筛选按钮数量（全部 + 四类）', 5, len(计数文本))
    R.断言(场景, '四类筛选按钮齐全', 体检四类,
          [k for k in 体检四类 if any(c.startswith(k) for c in 计数文本)],
          条件=all(any(c.startswith(k) for c in 计数文本) for k in 体检四类))

    def 取数(前缀):
        for c in 计数文本:
            if c.startswith(前缀):
                return int(c[len(前缀):].strip())
        return None

    全部 = 取数('全部')
    四类计数 = {k: 取数(k) for k in 体检四类}
    R.断言(场景, '四类计数均大于 0', '每类 > 0', 四类计数,
          条件=all(v is not None and v > 0 for v in 四类计数.values()))
    R.断言(场景, '四类计数之和等于全部', 全部,
          sum(v for v in 四类计数.values() if v is not None))

    R.断言(场景, '明细表表头', ['类别', '级别', '用例标识', '用例名称', '位置', '说明'],
          文本(page, '.check .preview thead th'))
    R.断言(场景, '全部筛选下明细行数', 全部, page.locator('.check .preview tbody tr').count())

    for k in 体检四类:
        page.locator('.check .chip', has_text=k).first.click()
        page.wait_for_timeout(200)
        R.断言(场景, f'点「{k}」后仅该按钮高亮', 1, page.locator('.check .chip.on').count())
        R.断言(场景, f'筛选「{k}」后明细行数', 四类计数[k],
              page.locator('.check .preview tbody tr').count())
        类别列 = page.eval_on_selector_all('.check .preview tbody tr td:first-child',
                                     'els => els.map(e => e.textContent.trim())')
        R.断言(场景, f'筛选「{k}」后每行类别一致', f'全为「{k}」', 类别列,
              条件=all(c == k for c in 类别列))

    page.locator('.check .chip', has_text='全部').first.click()
    page.wait_for_timeout(200)
    R.断言(场景, '点「全部」后恢复全量行数', 全部, page.locator('.check .preview tbody tr').count())
    R.断言(场景, '有明细时出现复制按钮', 1,
          page.locator('.panel button', has_text='复制问题清单').count())


def 场景4_外发清理(page, R, 夹具):
    场景 = '4 外发清理'
    进小工具(page, '外发清理', 'cleanup')
    R.断言(场景, '三项复选标签', 清理三项, 文本(page, '.checks .v-label'))
    R.断言(场景, '三项复选默认全勾', [True, True, True],
          page.eval_on_selector_all('.checks input[type=checkbox]', 'els => els.map(e => e.checked)'))

    选文件(page, 夹具)
    for 名称 in 清理三项:
        page.locator('.checks .v-label', has_text=名称).first.click()
        page.wait_for_timeout(100)
    R.断言(场景, '取消勾选后三项全不勾', [False, False, False],
          page.eval_on_selector_all('.checks input[type=checkbox]', 'els => els.map(e => e.checked)'))

    page.locator('.panel button', has_text='开始清理').first.click()
    等待(page, "document.querySelector('.alert') !== null")
    R.断言(场景, '一项不勾点开始清理报错', '请至少勾选一项清理内容',
          page.locator('.alert').first.inner_text().strip())
    R.断言(场景, '报错时不产出结果卡', 0, page.locator('.result').count())


def 场景5_窄屏(page, R):
    场景 = '5 窄屏 390×844'
    R.断言(场景, '视口宽度', 390, page.evaluate('window.innerWidth'))
    R.断言(场景, '首页主卡栅格降为单列', 1, 栅格列数(page, '.grid'))
    R.断言(场景, '首页小卡栅格降为单列', 1, 栅格列数(page, '.mini-grid'))

    左边界 = page.eval_on_selector_all('.card', 'els => els.map(e => Math.round(e.getBoundingClientRect().left))')
    R.断言(场景, '四张大卡左边界一致（纵向堆叠）', 1, len(set(左边界)))
    小卡左 = page.eval_on_selector_all('.mini', 'els => els.map(e => Math.round(e.getBoundingClientRect().left))')
    R.断言(场景, '七张小卡左边界一致（纵向堆叠）', 1, len(set(小卡左)))

    横向 = page.evaluate('[document.documentElement.scrollWidth, window.innerWidth]')
    R.断言(场景, '首页无横向溢出', f'scrollWidth === {横向[1]}', 横向[0],
          条件=(横向[0] == 横向[1]))

    进小工具(page, '记录交付体检', 'checkup')
    页签顶 = page.eval_on_selector_all('.tabs .tab', 'els => els.map(e => Math.round(e.getBoundingClientRect().top))')
    R.断言(场景, '七个页签同一行（不换行）', 1, len(set(页签顶)))
    R.断言(场景, '页签文字不折行', 'nowrap',
          page.eval_on_selector('.tabs .tab', 'e => getComputedStyle(e).whiteSpace'))
    R.断言(场景, '窄屏页签轨可横向滚动', True,
          page.eval_on_selector('.tabs', 'e => e.scrollWidth > e.clientWidth'))
    R.断言(场景, '滑动高亮块仍在', 'block',
          page.eval_on_selector('.tab-ind', 'e => getComputedStyle(e).display'))
    # 用 DOM click 触发切换：Playwright 的 click 会先把元素滚进视口，测不出工具自己的定位逻辑
    page.evaluate("document.querySelectorAll('.tabs .tab')[6].click()")
    page.wait_for_timeout(600)
    选中可见 = page.evaluate("""() => {
        const rail = document.querySelector('.tabs').getBoundingClientRect()
        const on = document.querySelector('.tabs .tab.on').getBoundingClientRect()
        return on.left >= rail.left - 1 && on.right <= rail.right + 1
    }""")
    R.断言(场景, '切到靠后页签后选中项自动滚入可视区', True, 选中可见)
    横向2 = page.evaluate('[document.documentElement.scrollWidth, window.innerWidth]')
    R.断言(场景, '小工具页无横向溢出', f'scrollWidth === {横向2[1]}', 横向2[0],
          条件=(横向2[0] == 横向2[1]))


def 场景6_深色主题(page, R, 设置快照):
    场景 = '6 深色主题'
    # 主题存在服务端：开工若不是浅色，先切回浅色再测
    if page.evaluate('window.__store.theme') != 'light':
        page.locator('button[aria-label="切换浅色主题"]').first.click()
        等待(page, "window.__store.theme === 'light'")
        page.wait_for_timeout(300)
    R.断言(场景, '已处于浅色主题', 'light', page.evaluate('window.__store.theme'))
    浅色底 = page.eval_on_selector('.wrap', 'e => getComputedStyle(e).backgroundColor')

    # 主题切换会把内存里的 params 一并写回服务端；先灌入服务端原值，避免覆盖用户设置
    if 设置快照.get('params') is not None:
        page.evaluate('(p) => { window.__store.params = p }', 设置快照.get('params'))

    page.locator('button[aria-label="切换深色主题"]').first.click()
    等待(page, "window.__store.theme === 'dark'")
    page.wait_for_timeout(350)
    深色底 = page.eval_on_selector('.wrap', 'e => getComputedStyle(e).backgroundColor')
    R.断言(场景, '切深色后首页背景色变化', f'不等于浅色底 {浅色底}', 深色底,
          条件=(浅色底 != 深色底))
    R.断言(场景, '切深色后根节点挂上深色主题类', True,
          page.eval_on_selector('.v-application', 'e => e.classList.contains("v-theme--dark")'),
          条件=page.eval_on_selector('.v-application', 'e => e.classList.contains("v-theme--dark")'))

    page.locator('button[aria-label="切换浅色主题"]').first.click()
    等待(page, "window.__store.theme === 'light'")
    page.wait_for_timeout(350)
    还原底 = page.eval_on_selector('.wrap', 'e => getComputedStyle(e).backgroundColor')
    R.断言(场景, '切回浅色后背景色还原', 浅色底, 还原底)
    R.断言(场景, '切回浅色后根节点深色主题类移除', False,
          page.eval_on_selector('.v-application', 'e => e.classList.contains("v-theme--dark")'))

    page.wait_for_timeout(1600)  # 等设置防抖落库（800ms）
    R.断言(场景, '服务端主题已回到浅色', 'light', 读设置().get('theme'))


def 场景7_测试项与用例统计(page, R, 夹具):
    场景 = '7 测试项与用例统计'
    进小工具(page, '测试项与用例统计', 'stats')

    page.locator('.panel button', has_text='开始统计').first.click()
    等待(page, "document.querySelector('.alert') !== null")
    R.断言(场景, '未选文件点开始统计报错', '请先选择 .docx 文档',
          page.locator('.alert').first.inner_text().strip())
    R.断言(场景, '未选文件时不出统计结果', 0, page.locator('.stats').count())

    选文件(page, 夹具)
    page.locator('.panel button', has_text='开始统计').first.click()
    page.wait_for_selector('.stats', timeout=20000)
    page.wait_for_timeout(250)

    R.断言(场景, '识别为说明/记录', 'doc', page.locator('.stats').first.get_attribute('data-kind'))
    头 = page.locator('.stats-head').first.inner_text().replace('\n', ' ').strip()
    R.断言(场景, '默认首轮', '含「首轮」', 头, 条件=('首轮' in 头))
    R.断言(场景, '说明/记录没有测试项块', 0, page.locator('.stats-block[data-kind="items"]').count())
    R.断言(场景, '表格口径 · 全部', '2',
          page.locator('.stats-block[data-kind="cases"] .stats-total .num').first.inner_text().strip())
    R.断言(场景, '步骤行口径 · 全部', '3',
          page.locator('.stats-block[data-kind="steps"] .stats-total .num').first.inner_text().strip())

    # 轮次切换后自动重算（同一份文件）
    page.locator('.rounds .round', has_text='回归').first.click()
    等待(page, "document.querySelector('.stats-head') !== null && "
               "document.querySelector('.stats-head').innerText.includes('回归')")
    头2 = page.locator('.stats-head').first.inner_text().replace('\n', ' ').strip()
    R.断言(场景, '切回归后结果标回归', '含「回归」', 头2, 条件=('回归' in 头2))
    R.断言(场景, '切回归后统计仍在', '2',
          page.locator('.stats-block[data-kind="cases"] .stats-total .num').first.inner_text().strip())


# ---------------------------------------------------------------- 主流程

def main():
    print('=' * 66)
    print('CCNewTools 界面冒烟')
    print(f'服务地址：{BASE}')
    print('=' * 66)

    try:
        设置快照 = 读设置()
    except Exception as e:
        print(f'[致命] 连不上本地服务 {BASE}：{e!r}')
        print('       请先启动服务（默认 8300），本脚本不会自行启动。')
        return 2

    try:
        夹具 = 生成夹具()
    except Exception as e:
        print(f'[致命] {e!r}')
        return 2
    print(f'合成夹具：{夹具}')
    print(f'设置快照：theme={设置快照.get("theme")!r}')
    print('-' * 66)

    R = 记录()
    浏览器 = None
    playwright = None
    try:
        playwright = sync_playwright().start()
        浏览器 = playwright.chromium.launch()

        def 跑(名字, 函数, 视口=桌面视口):
            print(f'\n▶ {名字}')
            上下文 = 浏览器.new_context(viewport=视口, reduced_motion='reduce')
            page = 上下文.new_page()
            page.set_default_timeout(15000)
            try:
                打开首页(page)
                函数(page, R)
            except Exception as e:
                R.异常(名字, e)
            finally:
                上下文.close()

        跑('1 首页', lambda p, r: 场景1_首页(p, r))
        跑('2 小工具集合', lambda p, r: 场景2_小工具集合(p, r, 夹具))
        跑('3 记录交付体检', lambda p, r: 场景3_记录交付体检(p, r, 夹具))
        跑('4 外发清理', lambda p, r: 场景4_外发清理(p, r, 夹具))
        跑('5 窄屏 390×844', lambda p, r: 场景5_窄屏(p, r), 视口=窄屏视口)
        跑('6 深色主题', lambda p, r: 场景6_深色主题(p, r, 设置快照))
        跑('7 测试项与用例统计', lambda p, r: 场景7_测试项与用例统计(p, r, 夹具))
    except Exception as e:
        R.异常('浏览器启动 / 场景调度', e)
    finally:
        try:
            if 浏览器 is not None:
                浏览器.close()
        except Exception:
            pass
        try:
            if playwright is not None:
                playwright.stop()
        except Exception:
            pass

        # 收尾：无论如何把 params 还原成开工前快照，主题固定为浅色
        print('\n▶ 收尾：还原服务端设置')
        try:
            原参数 = 设置快照.get('params')
            if 原参数 is not None:
                写设置(原参数, 'light')
            现 = 读设置()
            R.断言('收尾', '服务端主题为浅色', 'light', 现.get('theme'))
            if 原参数 is not None:
                R.断言('收尾', '服务端 params 与开工前一致', 原参数, 现.get('params'))
        except Exception as e:
            R.异常('收尾', e)

    print('\n' + '=' * 66)
    print(f'通过 {R.通过} 项，失败 {len(R.失败)} 项')
    if R.失败:
        print('\n失败清单：')
        for 场景, 名称, 期望, 实际 in R.失败:
            print(f'  - {场景} / {名称}')
            print(f'      期望：{期望!r}')
            print(f'      实际：{实际!r}')
        return 1
    print('全部通过')
    return 0


if __name__ == '__main__':
    sys.exit(main())

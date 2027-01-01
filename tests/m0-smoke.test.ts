import { describe, test, expect } from 'bun:test'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import PizZip from 'pizzip'
import Docxtemplater from 'docxtemplater'
import { DOMParser } from '@xmldom/xmldom'
import { zipSync, strToU8, unzipSync, strFromU8 } from 'fflate'
import { handle } from '../src/server/app.ts'
import { VERSION } from '../src/server/version.ts'
import { exeDirNotice } from '../src/server/store.ts'
import { IssueCollector } from '../src/core/domain.ts'

/** M0 冒烟：核心依赖在 Bun 下可用（实施计划 0.4） */

const PKG_VERSION = VERSION // 与 version.ts 同源（根 package.json），发版无需改此断言

const CONTENT_TYPES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`

const RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`

const DOCUMENT = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:body>
<w:p><w:r><w:t>标题：{title}</w:t></w:r></w:p>
<w:p><w:r><w:t>{#cases}</w:t></w:r></w:p>
<w:p><w:r><w:t>{no} - {name}</w:t></w:r></w:p>
<w:p><w:r><w:t>{/cases}</w:t></w:r></w:p>
</w:body>
</w:document>`

function minimalDocx(): Buffer {
  const zip = new PizZip()
  zip.file('[Content_Types].xml', CONTENT_TYPES)
  zip.file('_rels/.rels', RELS)
  zip.file('word/document.xml', DOCUMENT)
  return zip.generate({ type: 'nodebuffer' })
}

describe('M0 冒烟', () => {
  test('fflate 解压/压缩往返', () => {
    const raw = strToU8('中文内容 hello')
    const packed = zipSync({ 'a.txt': raw })
    const out = unzipSync(packed)
    expect(strFromU8(out['a.txt'])).toBe('中文内容 hello')
  })

  test('@xmldom/xmldom 解析 OOXML', () => {
    const doc = new DOMParser().parseFromString(DOCUMENT, 'application/xml')
    const paras = doc.getElementsByTagNameNS(
      'http://schemas.openxmlformats.org/wordprocessingml/2006/main',
      'p'
    )
    expect(paras.length).toBe(4)
  })

  test('docxtemplater 渲染最小 docx（含行循环）', () => {
    const zip = new PizZip(minimalDocx())
    const doc = new Docxtemplater(zip, { paragraphLoop: true, linebreaks: true })
    doc.render({
      title: 'M0 冒烟',
      cases: [
        { no: 1, name: '配置查询正常功能' },
        { no: 2, name: '配置新增正常功能' }
      ]
    })
    const out = doc.getZip().file('word/document.xml')!.asText()
    expect(out).toContain('标题：M0 冒烟')
    expect(out).toContain('1 - 配置查询正常功能')
    expect(out).toContain('2 - 配置新增正常功能')
    expect(out).not.toContain('{#cases}')
  })

  test('服务层 /api/ping', async () => {
    const server = Bun.serve({ port: 0, fetch: handle })
    try {
      const res = await fetch(new URL('/api/ping', server.url))
      const data = await res.json()
      expect(data.ok).toBe(true)
      expect(data.version).toBe(PKG_VERSION)
    } finally {
      server.stop(true)
    }
  })

  describe('exe 运行位置风险提示（v1.1.3，内网复查）', () => {
    test('临时目录内（压缩包直运行的典型形态）→ 警示', () => {
      const msg = exeDirNotice(
        'C:\\Users\\a\\AppData\\Local\\Temp\\Rar$EX0.123',
        'C:\\Users\\a\\AppData\\Local\\Temp'
      )
      expect(msg).toContain('临时目录')
      expect(msg).toContain('解压')
    })
    test('大小写与分隔符不敏感；恰好等于临时目录也警示', () => {
      expect(exeDirNotice('C:\\Users\\A\\AppData\\Local\\Temp\\', 'c:/users/a/appdata/local/temp')).toContain('临时目录')
    })
    test('网络共享 UNC 路径 → 提示多人共用风险', () => {
      expect(exeDirNotice('\\\\FileSrv\\共享\\工具')).toContain('网络共享')
    })
    test('普通目录 → 无提示（含名称前缀相似的目录不误报）', () => {
      expect(exeDirNotice('E:\\测评工具')).toBeNull()
      expect(exeDirNotice('D:\\')).toBeNull()
      expect(exeDirNotice('C:\\Users\\a\\AppData\\Local\\temporary-x', 'C:\\Users\\a\\AppData\\Local\\temp')).toBeNull()
    })
  })
})

describe('IssueCollector 计数', () => {
  test('error/warning/info 分别计数', () => {
    const c = new IssueCollector()
    c.error('E', '错误', '上下文')
    c.warning('W', '告警')
    c.info('I', '提示')
    c.info('I2', '提示2')
    expect(c.counts()).toEqual({ error: 1, warning: 1, info: 2 })
  })
})

/** 打包模板清单守门（2026-11-20 工具三联调踩坑）：scripts/打包.ts 的 tplFiles 必须覆盖
 *  模板/ 目录全部 .docx——漏登记的模板在开发态一切正常（回退磁盘），exe 编译态才炸
 *  （EMBEDDED_TEMPLATES 缺名 → 回退 exe 数据目录找不到文件）。 */
describe('M0 打包模板清单', () => {
  test('打包.ts 的 tplFiles 覆盖 模板/ 目录全部 .docx', () => {
    const pack = readFileSync(join(import.meta.dir, '../scripts/打包.ts'), 'utf8')
    const m = /const tplFiles = \[([^\]]*)\]/.exec(pack)
    expect(m).not.toBeNull()
    const listed = [...m![1].matchAll(/'([^']+)'/g)].map(x => x[1])
    // ~$ 开头的是 Word 打开文档时的占用文件（用户开着模板时发版跑测试不该因此中止）
    const onDisk = readdirSync(join(import.meta.dir, '../模板')).filter(f => f.endsWith('.docx') && !f.startsWith('~$'))
    // 回归/报告三个模板是涉密派生件、不入库（.gitignore）：干净克隆里 模板/ 没有它们，
    // 所以只校验「在盘上的都被登记」+「清单里仍登记着这三个」（清单不能因为文件不在就腐化）
    expect(onDisk.filter(f => !listed.includes(f))).toEqual([])
    for (const n of ['回归测试说明模板.docx', '回归测试记录模板.docx', '报告模板.docx']) {
      expect(listed).toContain(n)
    }
  })
})

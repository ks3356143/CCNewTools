import pkg from '../../package.json' with { type: 'json' }

/** 版本号唯一来源：package.json（08 发版检查单：界面/横幅/接口三处一致）。
 *  单独成文件：app.ts 与 api.ts 互相引用会成环，版本号放叶子模块两边都能引 */
export const VERSION = pkg.version as string

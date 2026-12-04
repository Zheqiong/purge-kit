#!/usr/bin/env node
// endpoint-audit 的 CLI 壳：核心在 lib/endpoint-audit-core.mjs。
// 用法：node endpoint-audit.mjs <文件或目录> [...]
// 退出码：0=通过，1=有泄漏，2=无文件
import { auditPaths, formatLeaks } from '../lib/gate/endpoint-audit-core.mjs'

const targets = process.argv.slice(2)
const { files, leaks, ok } = auditPaths(targets)

if (!files.length) {
  console.error('no files')
  process.exit(2)
}

if (!ok) {
  console.log(formatLeaks(leaks))
  console.log(`\nFAIL：${leaks.length} 处端点线索（判据：终点是否为「人」）`)
  console.log('修法：具体个人 → entity 占位；「对某人做某事」→「可对任意实体运行的工具」')
  process.exit(1)
}

console.log(`\nPASS：端点缺席（${files.length} 个文件，0 线索）· 终点均为物`)
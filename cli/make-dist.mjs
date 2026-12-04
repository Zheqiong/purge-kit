#!/usr/bin/env node
/**
 * make-dist —— 打发布包，产出可被链接直链下载的两个文件：
 *
 *   dist/dsh-go-purge-<版本>.tgz   版本化归档（可长期引用）
 *   dist/latest.tgz                永远指向最新版（安装命令可以固定写这一个 URL）
 *   dist/SHA256SUMS                上面两个的校验和
 *
 * 用法：npm run dist
 *
 * 为什么要 latest.tgz：安装说明里写死的 URL 不该每发一版就改一次。
 * 为什么只留当前版本：仓库不是 CDN，旧包会一直变胖；需要旧版就按 git tag 取。
 */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const DIST = path.join(ROOT, 'dist')
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))

fs.mkdirSync(DIST, { recursive: true })
for (const f of fs.readdirSync(DIST)) {
  if (f.endsWith('.tgz') || f === 'SHA256SUMS') fs.rmSync(path.join(DIST, f), { force: true })
}

execFileSync('npm', ['pack', '--pack-destination', DIST], { cwd: ROOT, stdio: 'inherit' })

const versioned = path.join(DIST, `dsh-go-purge-${pkg.version}.tgz`)
if (!fs.existsSync(versioned)) {
  console.error(`✖ 没找到打出来的包：${versioned}`)
  process.exit(1)
}
const latest = path.join(DIST, 'latest.tgz')
fs.copyFileSync(versioned, latest)

const sha = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
const lines = [`${sha(versioned)}  ${path.basename(versioned)}`, `${sha(latest)}  latest.tgz`]
fs.writeFileSync(path.join(DIST, 'SHA256SUMS'), lines.join('\n') + '\n')

const size = (fs.statSync(latest).size / 1024).toFixed(0)
console.log(`\n✔ ${path.basename(versioned)}  ${size} KB`)
console.log(`✔ latest.tgz  ${size} KB`)
console.log(`  sha256 ${sha(latest)}`)
console.log('\n下载地址：')
const branch = (() => {
  try {
    return execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim() || 'main'
  } catch {
    return process.env.PURGE_BRANCH || 'main'
  }
})()
console.log(`  https://github.com/Zheqiong/purge-kit/raw/${branch}/dist/latest.tgz`)

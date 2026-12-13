const { execFileSync } = require('node:child_process')
const { accessSync, constants, statSync } = require('node:fs')

// Reject binaries that would only work on the machine which built the app.
function checkMacBinary(file, arch) {
  if (!statSync(file).isFile()) throw new Error(`${file} 不是普通文件`)
  accessSync(file, constants.X_OK)

  const actualArchs = execFileSync('lipo', ['-archs', file], { encoding: 'utf-8' })
    .trim()
    .split(/\s+/)
  const requiredArchs = arch === 'universal' ? ['arm64', 'x86_64'] : [arch === 'x64' ? 'x86_64' : arch]
  if (!requiredArchs.every((value) => actualArchs.includes(value))) {
    throw new Error(`${file} 架构为 ${actualArchs.join(', ')}，需要 ${requiredArchs.join(', ')}`)
  }

  const dependencies = execFileSync('otool', ['-L', file], { encoding: 'utf-8' })
  for (const line of dependencies.split(/\r?\n/)) {
    const match = line.trim().match(/^(.+?)\s+\(compatibility version /)
    if (match && !match[1].startsWith('/usr/lib/') && !match[1].startsWith('/System/Library/')) {
      throw new Error(`${file} 依赖外部动态库 ${match[1]}，无法独立运行`)
    }
  }
}

module.exports = { checkMacBinary }

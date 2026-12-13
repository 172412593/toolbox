const { execFileSync } = require('node:child_process')
const { Arch } = require('electron-builder')
const path = require('node:path')

exports.default = async function beforePack(context) {
  if (context.electronPlatformName !== 'darwin') return
  const arch = Arch[context.arch]
  if (arch !== 'arm64' && arch !== 'x64') {
    throw new Error(`[beforePack] 不支持的 macOS 架构: ${arch}`)
  }

  // The universal target is first assembled as two temporary apps. Omitting
  // optional pnpm from both keeps their contents identical for the merge.
  const skipPnpm = process.env.TOOLBOX_MAC_SKIP_PNPM === '1' || context.appOutDir.endsWith('-temp')
  execFileSync(process.execPath, [path.join(__dirname, 'prepare-mac-binaries.mjs'), '--arch', arch, ...(skipPnpm ? ['--no-pnpm'] : [])], {
    cwd: context.packager.projectDir,
    stdio: 'inherit'
  })
}

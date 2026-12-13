const { execFileSync } = require('node:child_process')
const { readFileSync } = require('node:fs')
const { homedir } = require('node:os')
const { Arch } = require('electron-builder')
const path = require('node:path')
const { checkMacBinary } = require('./mac-binary-check.cjs')

function localIdentity(file) {
  let fingerprint
  try {
    fingerprint = readFileSync(file, 'utf8').trim()
  } catch (error) {
    if (error.code === 'ENOENT') return '-'
    throw error
  }
  if (!/^[0-9a-f]{40}$/i.test(fingerprint)) {
    throw new Error(`无效的本地签名证书指纹: ${file}`)
  }
  return fingerprint.toUpperCase()
}

exports.localIdentity = localIdentity
exports.default = async function afterPack(context) {
  if (context.electronPlatformName !== 'darwin') return
  const appName = `${context.packager.appInfo.productFilename}.app`
  const appPath = path.join(context.appOutDir, appName)
  const arch = Arch[context.arch]
  for (const name of ['ffmpeg', 'ffprobe', 'uv']) {
    const bin = path.join(appPath, 'Contents', 'Resources', 'bin', name)
    try {
      checkMacBinary(bin, arch)
    } catch (error) {
      throw new Error(`[afterPack] 内置 ${name} 校验失败: ${error.message}`)
    }
  }
  console.log(`[afterPack] 已验证 ffmpeg、ffprobe、uv (${arch})`)
  // electron-builder merges these temporary single-architecture apps before
  // emitting afterPack again for the universal app. Signing them here would
  // make their nested CodeResources differ and prevent the merge.
  if (context.appOutDir.endsWith('-temp')) return
  // An explicit electron-builder identity takes precedence over local signing.
  if (context.packager.platformSpecificBuildOptions.identity || process.env.CSC_NAME || process.env.CSC_LINK) return
  const identity = localIdentity(path.join(homedir(), '.config', 'toolbox', 'mac-signing-sha1'))
  console.log(`[afterPack] macOS 签名: ${identity === '-' ? 'ad-hoc' : identity}`)
  const options = { stdio: 'inherit' }
  execFileSync('/usr/bin/codesign', ['--force', '--deep', '--sign', identity, appPath], options)
  const verify = ['--verify', '--deep', '--strict']
  if (identity !== '-') {
    verify.push('-R', `=identifier "com.toolbox.desktop" and certificate leaf = H"${identity}"`)
  }
  execFileSync('/usr/bin/codesign', [...verify, appPath], options)
}

// Electron uses CoreAudio taps for macOS system audio starting with 14.2.
export function supportsSystemAudioCapture(platform: string, systemVersion: string): boolean {
  if (platform === 'win32') return true
  if (platform !== 'darwin') return false
  const match = /^(\d+)\.(\d+)/.exec(systemVersion)
  if (!match) return false
  const major = Number(match[1])
  const minor = Number(match[2])
  return major > 14 || (major === 14 && minor >= 2)
}

export function createDisplayCaptureGrant<T>(
  video: T,
  includeSystemAudio: boolean,
  platform: string,
  systemVersion: string
): { video: T; audio?: 'loopback' } {
  return includeSystemAudio && supportsSystemAudioCapture(platform, systemVersion)
    ? { video, audio: 'loopback' }
    : { video }
}

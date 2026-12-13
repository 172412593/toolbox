export function describeCaptureError(error: unknown): string {
  if (!(error instanceof Error)) return '启动录屏失败'
  if (error.name === 'NotAllowedError') return '屏幕录制权限被拒绝，请在系统设置中允许 ToolBox 录制屏幕'
  if (error.message === 'Invalid capture constraints') {
    return '无法启动屏幕采集，请刷新来源并检查系统屏幕录制权限'
  }
  return error.message || '启动录屏失败'
}

export function getSystemAudioTracks(stream: MediaStream, requested: boolean): MediaStreamTrack[] {
  if (!requested) return []
  const tracks = stream.getAudioTracks().filter((track) => track.readyState === 'live')
  if (tracks.length === 0) {
    throw new Error('未获取到系统声音，请检查系统音频录制权限，或关闭系统声音后重试')
  }
  return tracks
}

export async function acquireRecordingStreams(
  displayPromise: Promise<MediaStream>,
  microphonePromise: Promise<MediaStream> | null
): Promise<{ displayStream: MediaStream; micStream: MediaStream | null; micFailed: boolean }> {
  const acquired: MediaStream[] = []
  let abandoned = false
  let micFailed = false

  const track = (stream: MediaStream): MediaStream => {
    if (abandoned) stream.getTracks().forEach((item) => item.stop())
    else acquired.push(stream)
    return stream
  }

  const display = displayPromise.then(track)
  const mic = microphonePromise
    ? microphonePromise.then(track, () => {
        micFailed = true
        return null
      })
    : Promise.resolve(null)

  try {
    const [displayStream, micStream] = await Promise.all([display, mic])
    return { displayStream, micStream, micFailed }
  } catch (error) {
    abandoned = true
    acquired.forEach((stream) => stream.getTracks().forEach((item) => item.stop()))
    throw error
  }
}

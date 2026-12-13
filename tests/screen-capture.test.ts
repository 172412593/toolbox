import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createDisplayCaptureGrant, supportsSystemAudioCapture } from '../src/shared/capture-capabilities.ts'
import { acquireRecordingStreams, describeCaptureError, getSystemAudioTracks } from '../src/plugins/screen-recorder/capture-streams.ts'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

function fakeStream() {
  let stopped = 0
  return {
    stream: { getTracks: () => [{ stop: () => { stopped += 1 } }] } as unknown as MediaStream,
    stopped: () => stopped
  }
}

test('display capture uses loopback on supported systems and omits unavailable audio', () => {
  const source = { id: 'screen:0:0', name: 'Screen' }
  for (const [platform, version, requested] of [['darwin', '14.1', true], ['darwin', '14.2', false], ['win32', '10.0', false], ['linux', '6.0', true]] as const) {
    const result = createDisplayCaptureGrant(source, requested, platform, version)
    assert.equal(result.video, source)
    assert.equal(Object.hasOwn(result, 'audio'), false)
  }
  assert.deepEqual(createDisplayCaptureGrant(source, true, 'win32', '10.0'), { video: source, audio: 'loopback' })
  assert.deepEqual(createDisplayCaptureGrant(source, true, 'darwin', '14.2'), { video: source, audio: 'loopback' })
  assert.equal(supportsSystemAudioCapture('darwin', '14.1.9'), false)
  assert.equal(supportsSystemAudioCapture('darwin', '14.2'), true)
  assert.equal(supportsSystemAudioCapture('darwin', '27.2.1'), true)
  assert.equal(supportsSystemAudioCapture('darwin', 'unknown'), false)
  assert.equal(supportsSystemAudioCapture('win32', ''), true)
})

test('requested system audio must contain a live track', () => {
  const ended = { readyState: 'ended' } as MediaStreamTrack
  const live = { readyState: 'live' } as MediaStreamTrack
  const stream = (tracks: MediaStreamTrack[]) => ({ getAudioTracks: () => tracks }) as unknown as MediaStream
  assert.deepEqual(getSystemAudioTracks(stream([live]), false), [])
  assert.deepEqual(getSystemAudioTracks(stream([ended, live]), true), [live])
  assert.throws(() => getSystemAudioTracks(stream([]), true), /系统声音/)
  assert.throws(() => getSystemAudioTracks(stream([ended]), true), /系统声音/)
})

test('screen capture errors explain permission and source failures', () => {
  const permission = new Error('Permission denied')
  permission.name = 'NotAllowedError'
  assert.match(describeCaptureError(permission), /屏幕录制权限/)
  assert.match(describeCaptureError(new Error('Invalid capture constraints')), /刷新来源/)
})

test('failed screen capture releases a microphone stream even if permission resolves later', async () => {
  const display = deferred<MediaStream>()
  const mic = deferred<MediaStream>()
  const microphone = fakeStream()
  const result = acquireRecordingStreams(display.promise, mic.promise)
  display.reject(new Error('capture failed'))
  await assert.rejects(result, /capture failed/)
  mic.resolve(microphone.stream)
  await mic.promise
  await Promise.resolve()
  assert.equal(microphone.stopped(), 1)
})

test('failed screen capture stops an already acquired microphone', async () => {
  const display = deferred<MediaStream>()
  const microphone = fakeStream()
  const result = acquireRecordingStreams(display.promise, Promise.resolve(microphone.stream))
  await Promise.resolve()
  display.reject(new Error('capture failed'))
  await assert.rejects(result, /capture failed/)
  assert.equal(microphone.stopped(), 1)
})

test('microphone failure still permits screen-only recording', async () => {
  const display = fakeStream()
  const result = await acquireRecordingStreams(Promise.resolve(display.stream), Promise.reject(new Error('denied')))
  assert.equal(result.displayStream, display.stream)
  assert.equal(result.micStream, null)
  assert.equal(result.micFailed, true)
  assert.equal(display.stopped(), 0)
})

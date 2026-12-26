let recorder
let active

function invoke(api, options = {}) {
  return new Promise((resolve, reject) => api({ ...options, success: resolve, fail: reject }))
}

function supported() {
  return !!(wx.getRecorderManager && wx.getFileSystemManager && wx.authorize)
}

function privacyConsent() {
  return wx.requirePrivacyAuthorize ? invoke(wx.requirePrivacyAuthorize) : Promise.resolve()
}

function authorizeMicrophone() {
  return invoke(wx.authorize, { scope: 'scope.record' })
}

function readRecording(filePath) {
  const files = wx.getFileSystemManager()
  return invoke(options => files.readFile(options), { filePath, encoding: 'base64' }).then(result => result.data)
}

function removeRecording(filePath) {
  if (filePath) wx.getFileSystemManager().unlink({ filePath, fail() {} })
}

function finish(error, file) {
  const recording = active
  active = null
  if (recording && !recording.error && !error) {
    recording.resolve(file)
    return
  }
  removeRecording(file?.tempFilePath)
  recording?.reject(recording.error || error)
}

function initializeRecorder() {
  if (recorder) return
  recorder = wx.getRecorderManager()
  recorder.onStart(() => {
    if (!active) return
    active.started = true
    if (active.error) active.stop()
    else active.onStart()
  })
  recorder.onStop(file => finish(null, file))
  recorder.onError(() => finish(Error('录音失败，请重试或用文字输入')))
  recorder.onInterruptionBegin?.(() => active?.cancel('录音已中断，请重试'))
}

function record(onStart) {
  initializeRecorder()
  if (active) throw Error('上一段录音正在结束，请稍后再试')
  let resolve, reject
  const result = new Promise((ok, fail) => { resolve = ok; reject = fail })
  const recording = {
    resolve, reject, onStart,
    stop() {
      if (active !== recording || !recording.started || recording.stopping) return
      recording.stopping = true
      try {
        recorder.stop()
      } catch {
        finish(Error('录音失败，请重试或用文字输入'))
      }
    },
    cancel(message) {
      recording.error = Error(message || '已取消录音')
      recording.stop()
    },
  }
  active = recording
  // MP3 keeps 25 seconds of audio below the existing request size limit.
  try {
    recorder.start({ duration: 25_000, format: 'mp3', sampleRate: 16000, numberOfChannels: 1, encodeBitRate: 32000 })
  } catch {
    finish(Error('无法开始录音，请检查麦克风权限'))
  }
  return { result, stop: recording.stop, cancel: recording.cancel }
}

module.exports = { supported, privacyConsent, authorizeMicrophone, record, readRecording, removeRecording }

const { BrowserWindow } = require('electron')
const { userAgent, sleep } = require('./util')

/**
 * 在后台打开网页，并读取 watch 里关心的接口结果。
 * watch: [{ match, handle(body, url) }]，handle 有返回值时交给 onResult。
 */
class HiddenPage {
  constructor ({ partition, title, watch }, onResult) {
    this.watch = watch
    this.onResult = onResult
    this.window = new BrowserWindow({
      show: false, width: 1400, height: 950, autoHideMenuBar: true, title,
      webPreferences: { partition, sandbox: true, backgroundThrottling: false }
    })
    const { webContents } = this.window
    this.window.on('page-title-updated', e => e.preventDefault())
    webContents.setAudioMuted(true)
    webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    webContents.on('will-navigate', (e, url) => { if (!/^https:/.test(url)) e.preventDefault() })
  }

  async open (url) {
    // 空窗口没有渲染进程，调试命令会一直等待，所以先载入空白页
    await this.window.loadURL('about:blank')
    if (this.closed) return
    const dbg = this.window.webContents.debugger
    dbg.attach('1.3')
    const pending = new Map()
    dbg.on('message', async (_e, method, p) => {
      if (method === 'Network.responseReceived') {
        let host, pathname
        try { ({ host, pathname } = new URL(p.response.url)) } catch { return }
        const rule = this.watch.find(w => (host + pathname).includes(w.match))
        if (rule) pending.set(p.requestId, { rule, url: p.response.url })
      } else if (method === 'Network.loadingFinished' && pending.has(p.requestId)) {
        const { rule, url: from } = pending.get(p.requestId)
        pending.delete(p.requestId)
        try {
          const res = await dbg.sendCommand('Network.getResponseBody', { requestId: p.requestId })
          const text = res.base64Encoded ? Buffer.from(res.body, 'base64').toString() : res.body
          const result = rule.handle(JSON.parse(text), from)
          if (result && !this.closed) this.onResult(result)
        } catch { /* 预检请求或页面跳转后的响应读不到，忽略 */ }
      }
    })
    await dbg.sendCommand('Network.enable')
    // 页面自己的跳转会让 loadURL 报错，真正的失败由上层超时处理
    this.load(url)
  }

  load (url) { if (!this.closed) this.window.loadURL(url, { userAgent: userAgent() }).catch(() => {}) }
  async js (code) { return this.closed ? undefined : this.window.webContents.executeJavaScript(code).catch(() => undefined) }
  /** 反复检查直到有结果；超时返回 undefined。 */
  async until (check, ms, signal) {
    for (const end = Date.now() + ms; Date.now() < end && !this.closed;) {
      const value = await check()
      if (value) return value
      await sleep(300, signal)
    }
  }

  get closed () { return this.window.isDestroyed() }
  show () { if (!this.closed) { this.window.show(); this.window.focus() } }
  hide () { if (!this.closed) this.window.hide() }
  close () { if (!this.closed) this.window.destroy() }
}
module.exports = { HiddenPage }

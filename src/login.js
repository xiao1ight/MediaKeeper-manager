const { app, session, safeStorage } = require('electron')
const fs = require('fs')
const path = require('path')
const QRCode = require('qrcode')
const sites = require('./sites')
const { HiddenPage } = require('./page')
const { sleep, userAgent } = require('./util')

const QR_LIFETIME = 170_000
const VERIFY_HINT_AFTER = 15_000
const drawQr = url => QRCode.toDataURL(url, { width: 360, margin: 1 })

class Accounts {
  constructor (emit) {
    this.emit = emit
    this.file = path.join(app.getPath('userData'), 'accounts.json')
    this.running = new Map()
    try { this.saved = JSON.parse(fs.readFileSync(this.file, 'utf8')) } catch { this.saved = {} }
    for (const site of Object.values(sites)) {
      const ses = session.fromPartition(site.partition)
      ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false))
      ses.on('will-download', e => e.preventDefault())
    }
  }

  list () {
    return Object.entries(sites).map(([id, s]) => ({ id, name: s.name, app: s.app, ...this.public(id) }))
  }

  public (id) {
    const a = this.saved[id]
    return a ? { loggedIn: true, nickname: a.nickname, checkedAt: a.checkedAt } : { loggedIn: false }
  }

  save (id, value) {
    if (value) this.saved[id] = { ...this.saved[id], ...value }
    else delete this.saved[id]
    fs.writeFileSync(this.file + '.tmp', JSON.stringify(this.saved, null, 2))
    fs.renameSync(this.file + '.tmp', this.file)
  }

  send (id, data) { this.emit({ id, ...data }) }

  async succeed (id, nickname, extra) {
    this.save(id, { nickname, checkedAt: Date.now(), ...extra })
    const ses = session.fromPartition(sites[id].partition)
    await ses.cookies.flushStore()
    this.send(id, { state: 'ok', ...this.public(id) })
  }

  start (id) {
    this.cancel(id)
    const task = { cancelled: false, page: null }
    this.running.set(id, task)
    this.send(id, { state: 'loading' })
    const run = id === 'bilibili' ? this.loginBilibili(task) : this.loginByPage(id, task)
    run.catch(error => {
      if (!task.cancelled) this.send(id, { state: 'error', message: error.message })
    }).finally(() => {
      task.page?.close()
      if (this.running.get(id) === task) this.running.delete(id)
    })
  }

  cancel (id) {
    const task = this.running.get(id)
    if (!task) return
    task.cancelled = true
    task.page?.close()
    this.running.delete(id)
  }

  /** 平台要求短信或滑块验证时，把后台页面交给用户自己处理。 */
  showPage (id) { this.running.get(id)?.page?.show() }

  async bilibiliApi (url) {
    let response
    try {
      response = await session.fromPartition(sites.bilibili.partition).fetch(url, {
        credentials: 'include', signal: AbortSignal.timeout(15_000),
        headers: { 'User-Agent': userAgent(), Referer: sites.bilibili.home }
      })
    } catch { throw new Error('连不上 B 站，请检查网络。') }
    if (!response.ok) throw new Error(`B 站返回错误 ${response.status}，请稍后再试。`)
    return response.json()
  }

  async loginBilibili (task) {
    const base = 'https://passport.bilibili.com/x/passport-login/web/qrcode/'
    const { data } = await this.bilibiliApi(base + 'generate')
    const image = await drawQr(data.url)
    if (task.cancelled) return
    this.send('bilibili', { state: 'qr', image })
    let last
    while (!task.cancelled) {
      await sleep(1500)
      const poll = (await this.bilibiliApi(base + 'poll?qrcode_key=' + encodeURIComponent(data.qrcode_key))).data
      if (task.cancelled) return
      if (poll.code === 0) {
        // refresh_token 用来以后自动续期，加密后才写盘
        const refresh = poll.refresh_token && safeStorage.isEncryptionAvailable()
          ? safeStorage.encryptString(poll.refresh_token).toString('base64') : undefined
        const me = await this.bilibiliMe()
        if (!me) throw new Error('扫码成功，但没有拿到登录状态，请重试。')
        return this.succeed('bilibili', me.uname, { refresh })
      }
      if (poll.code === 86038) return this.send('bilibili', { state: 'expired' })
      if (poll.code === 86090 && last !== 86090) this.send('bilibili', { state: 'scanned' })
      last = poll.code
    }
  }

  async bilibiliMe () {
    const body = await this.bilibiliApi('https://api.bilibili.com/x/web-interface/nav')
    return body.data?.isLogin ? body.data : null
  }

  async loginByPage (id, task) {
    const site = sites[id]
    let qrAt = 0; let scannedAt = 0; let hinted = false; let done = null; let expired = false; let confirmedAt = 0
    task.page = new HiddenPage({ ...site, title: `${site.name}登录验证` }, async r => {
      if (task.cancelled || done) return
      if (r.state === 'confirmed' && confirmedAt === 0) confirmedAt = Date.now()
      if (r.state === 'ok') done = r
      else if (r.state === 'expired') expired = true
      else if (r.state === 'qr') {
        const image = r.image || await drawQr(r.url)
        if (task.cancelled || done) return
        qrAt = Date.now(); scannedAt = 0; hinted = false; expired = false
        this.send(id, { state: 'qr', image })
      } else if ((r.state === 'scanned' || r.state === 'confirmed') && !scannedAt) {
        scannedAt = Date.now()
        this.send(id, { state: 'scanned' })
      }
    })
    await task.page.open(site.loginPage)
    const startedAt = Date.now()
    let cookieAt = 0
    while (!task.cancelled) {
      await sleep(500)
      if (task.cancelled) return
      if (done) return this.succeed(id, done.nickname)
      if (task.page.closed) throw new Error('验证窗口被关掉了，还没登录成功。')
      if (site.cookie && !cookieAt) {
        const [cookie] = await task.page.window.webContents.session.cookies.get(site.cookie)
        if (cookie?.value) cookieAt = Date.now()
      }
      // 已经有登录 Cookie，只是昵称没读到，也算成功
      if (cookieAt && Date.now() - cookieAt > 12_000) return this.succeed(id, '')
      // 确认后页面若跳走而没读到账号信息，重新打开登录页再读一次
      if (confirmedAt > 0 && !site.cookie && Date.now() - confirmedAt > 8000) {
        confirmedAt = -1
        task.page.load(site.loginPage)
      }
      const showing = task.page.window.isVisible()
      if (scannedAt && !hinted && Date.now() - scannedAt > VERIFY_HINT_AFTER) {
        hinted = true
        this.send(id, { state: 'verify' })
      }
      if (showing || cookieAt) continue
      if (expired || (qrAt && !scannedAt && Date.now() - qrAt > QR_LIFETIME)) return this.send(id, { state: 'expired' })
      if (!qrAt && Date.now() - startedAt > 25_000 && !hinted) {
        hinted = true
        this.send(id, { state: 'blocked' })
      }
    }
  }

  /** 启动时确认登录还有效；打开一次网站也会让网站顺带更新 Cookie。 */
  async check (id) {
    if (!this.saved[id] || this.running.has(id)) return
    this.send(id, { state: 'checking', ...this.public(id) })
    let valid
    try {
      valid = id === 'bilibili' ? await this.bilibiliMe().then(me => !!me && me.uname) : await this.checkByPage(id)
    } catch { valid = undefined }
    if (this.running.has(id)) return
    if (valid === undefined) return this.send(id, { state: 'unknown', ...this.public(id) })
    if (valid === false) {
      this.save(id, null)
      return this.send(id, { state: 'lost', loggedIn: false })
    }
    await this.succeed(id, valid || this.saved[id].nickname)
  }

  /** 昵称 = 有效；false = 已掉线；undefined = 没能确认（例如断网）。 */
  async checkByPage (id) {
    const site = sites[id]
    let result
    const page = new HiddenPage({ ...site, title: site.name }, r => {
      if (r.state === 'ok') result = r.nickname
      else if (r.state === 'guest' && result === undefined) result = false
    })
    try {
      await page.open(site.home)
      for (let i = 0; i < 40 && !result; i++) await sleep(500)
      if (result === undefined && site.cookie) {
        const cookies = await page.window.webContents.session.cookies.get(site.cookie)
        if (!cookies.length) result = false
      }
      return result
    } finally { page.close() }
  }

  async logout (id) {
    this.cancel(id)
    const ses = session.fromPartition(sites[id].partition)
    await ses.clearStorageData()
    await ses.cookies.flushStore()
    this.save(id, null)
    this.send(id, { state: 'idle', loggedIn: false })
  }

  dispose () { for (const id of [...this.running.keys()]) this.cancel(id) }
}

module.exports = { Accounts }

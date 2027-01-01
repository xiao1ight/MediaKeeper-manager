const providers = {
  bilibili: require('./providers/bilibili'), douyin: require('./providers/douyin'), xiaohongshu: require('./providers/xiaohongshu')
}
const { Cancelled } = require('./util')

const SHORT = /^((www\.)?xhslink\.(com|cn)|v\.douyin\.com|b23\.tv)$/
const MARGIN = 2 * 86_400_000 // 发布时间可能早于真正可见的时间，多看两天

class Expired extends Error {}

/**
 * 展开一次短链接。短链服务器常有某条线路连不上，所以每隔一秒多开一条线路，谁先通用谁的。
 * 小红书的两个域名通用；http 只作最后备用，跳转结果之后仍会核对域名。
 */
async function expand (url, request = fetch, gap = 1200) {
  const xhs = /xhslink/.test(url.hostname)
  const hosts = xhs ? ['xhslink.cn', 'xhslink.com'] : [url.hostname]
  const rest = url.pathname + url.search
  const lines = [...hosts, ...hosts, ...hosts].map(h => `https://${h}${rest}`).concat(hosts.map(h => `http://${h}${rest}`))
  const stop = new AbortController()
  const timers = []
  try {
    return await Promise.any(lines.map(async (line, i) => {
      await new Promise(resolve => timers.push(setTimeout(resolve, i * gap)))
      if (stop.signal.aborted) throw new Cancelled()
      const r = await request(line, { redirect: 'manual', headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' }, signal: AbortSignal.any([stop.signal, AbortSignal.timeout(12_000)]) })
      r.body?.cancel().catch(() => {})
      const next = r.headers.get('location')
      if (!next) throw r.status < 500 && r.status !== 429 ? new Expired() : new Error('服务器忙')
      return new URL(next, line)
    }))
  } catch (error) {
    if (error.errors?.some(e => e instanceof Expired)) throw new Expired('短链接已失效，请重新复制一个')
    throw new Error(`连不上${xhs ? '小红书' : ''}短链接服务器，请过一会儿再试`)
  } finally { stop.abort(); timers.forEach(clearTimeout) }
}

/** 从分享文字里找出链接，短链接展开后交给对应平台识别。 */
async function parseLinks (text) {
  const found = [...new Set(String(text).slice(0, 50_000).match(/(?:https?:\/\/|(?<![\w/.])(?:www\.|v\.|space\.)?(?:xhslink|douyin|bilibili|xiaohongshu|b23)\.)[^\s，。；！、<>"'）)】]+/g) || [])]
  return Promise.all(found.map(async raw => {
    try {
      let url = new URL(/^https?:/.test(raw) ? raw : 'https://' + raw)
      for (let hop = 0; hop < 4 && SHORT.test(url.hostname); hop++) {
        url = await expand(url)
      }
      for (const [platform, p] of Object.entries(providers)) {
        const target = p.parse(url)
        if (target) return { platform, ...target }
      }
      return { raw, error: '不认识这个链接' }
    } catch (error) { return { raw, error: error instanceof TypeError ? '链接格式不对' : error.message } }
  }))
}

class Library {
  constructor (store, downloader, emit) {
    Object.assign(this, { store, downloader, emit, lists: new Map(), reading: new Map(), checking: new Set() })
    this.timer = setInterval(() => this.autoCheck(), 600_000)
  }

  context (signal, key) { return { signal, dynamics: this.store.settings.dynamics, notify: message => this.emit('list', { key, message }) } }
  publicWork (w) { const { extra, ...rest } = w; return { ...rest, state: this.store.stateOf(w.platform, w.id) } }

  async read (text) {
    this.stop()
    for (const key of this.lists.keys()) if (!key.startsWith('creator|')) this.lists.delete(key)
    const abort = this.abort = new AbortController()
    const targets = await parseLinks(text)
    if (abort.signal.aborted) return
    const bad = targets.filter(t => t.error)
    const seen = new Set()
    const good = targets.filter(t => !t.error && !seen.has(t.platform + t.kind + t.id) && seen.add(t.platform + t.kind + t.id))
    // 同一平台一个个读，不同平台同时读
    const queues = Object.values(Object.groupBy(good, t => t.platform))
    for (const t of good) {
      const key = t.kind === 'user' ? `${t.platform}:${t.id}` : `${t.platform}:works`
      if (!this.lists.has(key)) { this.lists.set(key, new Map()); this.emit('list', { key, platform: t.platform, kind: t.kind, start: true }) }
    }
    Promise.all(queues.map(async list => { for (const t of list) if (!abort.signal.aborted) await this.readOne(t, abort.signal) })).finally(() => { if (this.abort === abort) this.emit('list', { finished: true }) })
    return { bad: bad.map(({ raw, error }) => ({ raw, error })), count: good.length }
  }

  /** 收藏的博主直接读，不用链接。section 只对 B站有意义：videos 投稿，dynamics 动态。 */
  readCreator (platform, id, section) {
    const c = this.store.creator(platform, id)
    if (!c) throw new Error('这个博主已经取消收藏')
    if (!(providers[platform].sections || [undefined]).includes(section)) throw new Error('参数不对')
    const key = ['creator', platform, id, section || ''].join('|')
    this.reading.get(key)?.abort()
    const abort = new AbortController()
    this.reading.set(key, abort); this.lists.set(key, new Map())
    this.emit('list', { key, platform, kind: 'user', section, start: true })
    this.readOne({ platform, kind: 'user', id, token: c.token, section, key }, abort.signal).finally(() => { if (this.reading.get(key) === abort) this.reading.delete(key) })
  }

  stopCreator (key) { this.reading.get(key)?.abort(); this.reading.delete(key) }

  /** 列表里每个作品现在的状态，下载完后界面用它更新。 */
  states (key) { return Object.fromEntries([...this.lists.get(key)?.values() || []].map(w => [w.id, this.store.stateOf(w.platform, w.id)])) }

  async readOne (t, signal) {
    const key = t.key || (t.kind === 'user' ? `${t.platform}:${t.id}` : `${t.platform}:works`)
    const list = this.lists.get(key)
    const add = works => {
      const fresh = works.filter(w => !list.has(w.id))
      for (const w of fresh) list.set(w.id, w)
      this.store.saveStats(fresh)
      if (fresh.length) this.emit('list', { key, works: fresh.map(w => this.publicWork(w)) })
    }
    try {
      const p = providers[t.platform]
      if (t.kind === 'work') add([await p.work(t, this.context(signal, key))])
      else {
        for await (const step of p.user(t, { ...this.context(signal, key), ...(t.section && { section: t.section, dynamics: true }) })) {
          if (signal.aborted) return
          if (step.creator) this.emit('list', { key, creator: { ...step.creator, saved: !!this.store.creator(t.platform, t.id) } })
          if (step.total) this.emit('list', { key, total: step.total })
          if (step.works) add(step.works)
        }
      }
      if (t.kind === 'user') this.emit('list', { key, done: true })
    } catch (error) { if (!signal.aborted && !(error instanceof Cancelled)) this.emit('list', { key, error: error.message, done: t.kind === 'user' }) }
  }

  stop () { this.abort?.abort() }

  queue (items) {
    const works = items.map(({ platform, id, key }) => this.lists.get(key)?.get(id)).filter(Boolean)
    return this.downloader.add(works, { again: true })
  }

  saveCreator (c) { this.store.saveCreator({ platform: c.platform, id: c.id, name: c.name, avatar: c.avatar, token: c.token }); this.creatorsChanged() }
  removeCreator (platform, id) { this.store.removeCreator(platform, id); this.creatorsChanged() }
  creators () { return this.store.creators().map(c => ({ ...c, checking: this.checking.has(c.platform + ':' + c.id) })) }
  creatorsChanged () { this.emit('creators', this.creators()) }

  /** full = 查缺补漏：全部作品里没下过的都下；否则只下上次检查以后发布的。 */
  async check (platform, id, full) {
    const key = platform + ':' + id
    const c = this.store.creator(platform, id)
    if (!c || this.checking.has(key)) return
    this.checking.add(key); this.creatorsChanged()
    const startedAt = Date.now()
    const since = (c.checkedAt || c.addedAt) - MARGIN
    const works = []
    let message
    try {
      const context = { signal: undefined, dynamics: this.store.settings.dynamics, notify: text => { this.store.saveCreator({ ...this.store.creator(platform, id), message: text }); this.creatorsChanged() } }
      for (const section of providers[platform].sections || [undefined]) {
        let page = 0
        for await (const step of providers[platform].user({ id, token: c.token }, { ...context, section })) {
          if (!step.works) continue
          works.push(...step.works); page++
          this.store.saveStats(step.works)
          const times = step.times || step.works.map(w => w.time)
          // 第一页可能有置顶的旧作品，不能用来判断是否到头
          if (!full && page > 1 && times.every(t => t < since)) break
          if (!full && page === 1 && times.length && times.slice(-3).every(t => t < since)) break
        }
      }
      message = ''
    } catch (error) { message = error.message }
    const added = this.downloader.add(full ? works : works.filter(w => w.time >= since))
    const music = this.downloader.addMusic(works)
    const latest = this.store.creator(platform, id)
    if (latest) {
      this.store.saveCreator({
        ...latest, checkedAt: message ? latest.checkedAt : startedAt,
        message: (added ? `新加入 ${added} 个作品` : full ? '没有缺的作品' : '没有新作品') + (music ? `，补 ${music} 个 BGM` : '') + (message ? `；${message}` : '')
      })
    }
    this.checking.delete(key); this.creatorsChanged()
  }

  /** 重新读取本地库里各博主的点赞等数据，并给旧图集补 BGM。不会下载新作品。 */
  async refresh () {
    if (this.refreshing) return
    this.refreshing = true
    const people = this.store.db.prepare('SELECT platform, authorId AS id, MAX(author) AS name, COUNT(*) AS n FROM works WHERE status = \'done\' AND authorId IS NOT NULL GROUP BY platform, authorId').all()
    let updated = 0; let music = 0; const problems = []
    const tell = () => this.emit('refresh', { updated, music })
    try {
      await Promise.all(Object.values(Object.groupBy(people, p => p.platform)).map(async list => {
        for (const p of list) {
          const wanted = new Set(this.store.db.prepare('SELECT id FROM works WHERE status = \'done\' AND platform = ? AND authorId = ?').all(p.platform, p.id).map(r => r.id))
          try {
            for await (const step of providers[p.platform].user({ id: p.id, token: this.store.creator(p.platform, p.id)?.token }, { signal: undefined, dynamics: this.store.settings.dynamics, notify: text => this.emit('problem', text) })) {
              if (!step.works) continue
              const mine = step.works.filter(w => wanted.delete(w.id))
              this.store.saveStats(mine); updated += mine.length
              music += this.downloader.addMusic(mine); tell()
              if (!wanted.size) break
            }
          } catch (error) { problems.push(`${p.name}：${error.message}`) }
        }
      }))
    } finally { this.refreshing = false; this.emit('refresh', { updated, music, problems, finished: true }) }
  }

  async checkAll (full = false, due = () => true) {
    const groups = Object.values(Object.groupBy(this.store.creators().filter(due), c => c.platform))
    await Promise.all(groups.map(async list => { for (const c of list) await this.check(c.platform, c.id, full) }))
  }

  autoCheck () {
    const hours = this.store.settings.checkHours
    if (hours && !this.checking.size) this.checkAll(false, c => !this.downloader.coolingList().some(x => x.platform === c.platform && !x.rest) && Date.now() - (c.checkedAt || c.addedAt) > hours * 3_600_000)
  }

  close () { this.stop(); for (const a of this.reading.values()) a.abort(); clearInterval(this.timer) }
}
module.exports = { Library, parseLinks, expand, providers }

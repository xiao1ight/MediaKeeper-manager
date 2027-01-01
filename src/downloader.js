const { session } = require('electron')
const fs = require('fs')
const path = require('path')
const { Cancelled, Limited, sleep, between, run, probeVideo, qualityName } = require('./util')
const { PLATFORMS, fileName, folderFor, sniff, clean } = require('./naming')

const DAY = 86_400_000
const PER_PLATFORM = { bilibili: 2, douyin: 2, xiaohongshu: 1 }
const PAUSE = { bilibili: [800, 1800], douyin: [800, 2000], xiaohongshu: [10_000, 18_000] } // 小红书约 5 秒一个时，下到 60 个左右就被限流
const COOL = [60, 120, 240, 480] // 被限流后等多少分钟再试；据反馈可能要约 24 小时才解除
const BATCH = { xiaohongshu: { size: 30, rest: 30 * 60_000 } } // 连续下到 61 个被限过，别人也遇到同样的数字
const KEEP_FREE = 1 << 30
const TEMP = '.mediakeeper-temp'
const SEGMENT = 4 << 20
const LINES = 4
const SLOW = 60 << 10 // 每秒低于这个速度就换线路

const isAudio = f => /\.(mp3|m4a|aac|mp4a)$/i.test(f)
const musicPath = (base, inFolder, music, ext) => {
  const name = ('BGM ' + clean(music?.title || '', 40)).trim() + (ext || '.mp3')
  return inFolder ? path.join(base, name) : `${base}_${name}`
}

class NeedDecision extends Error {}
class DiskFull extends Error {}

/** 数字越小越先下。抖音原画大约只留三个月，快到期的最先下。 */
function priority (work, order, now = Date.now()) {
  if (order === 'new') return -work.time
  if (order === 'smart' && work.platform === 'douyin' && now - work.time > 110 * DAY) return work.time + 1e14
  return work.time
}

class Downloader {
  constructor (store, providers, emit) {
    Object.assign(this, { store, providers, emit, active: new Map(), paused: false, notice: '', waitUntil: {}, cooling: {}, counted: {}, pause: PAUSE, batches: BATCH })
    for (const [platform, p] of Object.entries(store.paces())) {
      if (p.counted) this.counted[platform] = p.counted
      if (p.cooling) { this.cooling[platform] = p.cooling; this.waitUntil[platform] = p.cooling.until }
    }
  }

  add (works, { again = false } = {}) {
    let count = 0
    this.store.db.exec('BEGIN')
    try {
      for (const w of works) {
        const state = this.store.stateOf(w.platform, w.id)
        if (!(state === 'new' || state === 'failed' || (again && ['gone', 'skipped'].includes(state)))) continue
        this.store.put({ ...w, status: 'queued', priority: priority(w, this.store.settings.order) }); count++
      }
      this.store.db.exec('COMMIT')
    } catch (error) { this.store.db.exec('ROLLBACK'); throw error }
    this.changed(); this.pump()
    return count
  }

  reorder () {
    for (const r of this.store.db.prepare('SELECT platform, id, time FROM works WHERE status = \'queued\'').all()) {
      this.store.sql('UPDATE works SET priority = ? WHERE platform = ? AND id = ?').run(priority(r, this.store.settings.order), r.platform, r.id)
    }
  }

  setStatus (from, to, decision) {
    this.store.db.prepare('UPDATE works SET status = ?, decision = COALESCE(?, decision), error = NULL, updatedAt = ? WHERE status = ?').run(to, decision ?? null, Date.now(), from)
    this.changed(); this.pump()
  }

  retry (platform, id) {
    const w = this.store.get(platform, id)
    if (w && ['failed', 'skipped'].includes(w.status)) { this.store.put({ ...w, status: 'queued', error: null, priority: -1e15 }); this.changed(); this.pump() }
  }

  cancel (platform, id) {
    const key = platform + ':' + id
    const w = this.store.get(platform, id)
    if (!w || w.status === 'done') return
    this.active.get(key)?.abort.abort()
    this.store.remove(platform, id)
    this.changed()
  }

  clearQueue () { this.store.db.exec('DELETE FROM works WHERE status = \'queued\''); this.changed() }

  setPaused (paused, notice = '') {
    this.paused = paused; this.notice = notice
    if (paused) for (const t of this.active.values()) t.abort.abort()
    this.changed(); this.pump()
  }

  pump () {
    if (this.paused || this.closed) return
    // 三个平台轮流占位，抖音原画会过期所以排最前
    for (let round = 1; round <= 2; round++) {
      for (const platform of ['douyin', 'xiaohongshu', 'bilibili']) {
        if (this.active.size >= this.store.settings.concurrency) return
        const mine = [...this.active.values()].filter(t => t.work.platform === platform).length
        if (!this.providers[platform] || mine >= Math.min(round, PER_PLATFORM[platform])) continue
        const next = this.store.row(this.store.sql('SELECT * FROM works WHERE status = \'queued\' AND platform = ? ORDER BY priority LIMIT 1').get(platform))
        if (!next) continue
        const wait = (this.waitUntil[platform] || 0) - Date.now()
        if (wait > 0) {
          this.timers ??= {}
          clearTimeout(this.timers[platform])
          this.timers[platform] = setTimeout(() => this.pump(), wait + 20)
          // 第一轮里只是在等间隔的平台，要给它留住位置
          if (round === 1 && mine === 0 && !this.cooling[platform]) return
          continue
        }
        this.waitUntil[platform] = Date.now() + between(...this.pause[platform])
        if (this.cooling[platform]?.rest) delete this.cooling[platform]
        this.countBatch(platform)
        this.start(next)
      }
    }
  }

  start (work) {
    const key = work.platform + ':' + work.id
    const task = { work, abort: new AbortController(), received: 0, total: 0, speed: 0, step: '读取信息' }
    this.active.set(key, task)
    this.store.put({ ...work, status: 'running' })
    this.changed()
    this.download(task).then(result => {
      this.store.put({ ...result, status: 'done', error: null })
      this.store.touchFolder(result.folder)
      if (this.cooling[work.platform] && !this.cooling[work.platform].rest) { delete this.cooling[work.platform]; this.savePace(work.platform) }
    }).catch(error => {
      const still = this.store.get(work.platform, work.id)
      if (!still) return // 用户取消了
      if (error instanceof Limited && !task.abort.signal.aborted) {
        this.store.put({ ...work, status: 'queued' }); this.cool(work.platform)
      } else if (task.abort.signal.aborted || error instanceof DiskFull) {
        this.store.put({ ...work, status: 'queued' })
        if (error instanceof DiskFull) this.setPaused(true, error.message)
      } else if (error instanceof NeedDecision) this.store.put({ ...work, status: error.message, quality: error.quality })
      else this.store.put({ ...work, status: 'failed', error: error.message })
    }).catch(error => { this.notice = '保存记录失败：' + error.message }).finally(() => {
      this.active.delete(key); this.changed(); this.pump()
    })
  }

  /** 平台限制访问时整个平台歇一会儿，任务留在队列里；连续被限就歇得更久。 */
  cool (platform) {
    const times = (this.cooling[platform]?.times || 0) + 1
    this.wait(platform, { times, until: Date.now() + COOL[Math.min(times, COOL.length) - 1] * 60_000 })
  }

  wait (platform, cooling) {
    this.cooling[platform] = cooling
    this.waitUntil[platform] = cooling.until
    this.savePace(platform)
  }

  /** 每开始一个就计数，满一批就休息。中间自然停了足够久则重新计。 */
  countBatch (platform) {
    const batch = this.batches[platform]
    if (!batch) return
    const now = Date.now()
    const last = this.counted[platform]
    const count = last && now - last.at < batch.rest ? last.count + 1 : 1
    this.counted[platform] = { count, at: now }
    if (count < batch.size) return this.savePace(platform)
    this.counted[platform] = { count: 0, at: now }
    this.wait(platform, { rest: batch.size, times: this.cooling[platform]?.times || 0, until: now + batch.rest })
  }

  /** 存下来，关掉重开后仍按原来的时间继续等。 */
  savePace (platform) { this.store.savePace(platform, { counted: this.counted[platform], cooling: this.cooling[platform] }) }

  /** 用户要求现在就试。仍被限的话会重新开始等，而且等得更久。 */
  resume (platform) {
    if (!this.cooling[platform]) return
    this.cooling[platform].until = 0; delete this.waitUntil[platform]
    this.savePace(platform); this.changed(); this.pump()
  }

  coolingList () {
    return Object.entries(this.cooling).filter(([, c]) => c.until > Date.now()).map(([platform, c]) => {
      const t = new Date(c.until)
      const day = t.toDateString() === new Date().toDateString() ? '' : '明天 '
      const at = `${day}${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`
      const name = PLATFORMS[platform]
      return { platform, rest: !!c.rest, text: c.rest ? `${name}已连续下了 ${c.rest} 个，休息一会儿，${at} 左右自动继续。` : `${name}暂时限制了访问，已自动暂停，${at} 左右再试。没下完的会保留，其他平台不受影响。` }
    })
  }

  async download (task) {
    const { signal } = task.abort
    const settings = this.store.settings
    const context = { signal, notify: text => { this.notice = text; this.changed() } }
    let info
    for (let attempt = 0; ; attempt++) {
      try { info = await this.providers[task.work.platform].resolve(task.work, context); break } catch (error) {
        if (signal.aborted || attempt === 1 || error instanceof Limited) throw error
        await sleep(3000, signal)
      }
    }
    if (info.original === false && task.work.decision !== 'best' && settings.noOriginal !== 'best') {
      throw Object.assign(new NeedDecision(settings.noOriginal === 'ask' ? 'ask' : 'skipped'), { quality: info.quality })
    }
    const work = { ...task.work, ...info, stats: info.stats ? { ...task.work.stats, ...info.stats } : task.work.stats, authorId: task.work.authorId || info.authorId, author: task.work.author || info.author }
    task.work = { ...task.work, title: work.title, author: work.author }
    const folder = folderFor(settings, work)
    const temp = this.openTemp(folder)
    try { return await this.fetchWork(task, info, work, folder, temp, settings) } finally { this.closeTemp(temp) }
  }

  /** 同一博主的几个任务共用一个临时文件夹，最后一个用完才能删。 */
  openTemp (folder) {
    const temp = path.join(folder, TEMP)
    this.temps ??= new Map()
    fs.mkdirSync(temp, { recursive: true })
    this.temps.set(temp, (this.temps.get(temp) || 0) + 1)
    this.hide(temp)
    return temp
  }

  closeTemp (temp) {
    const left = this.temps.get(temp) - 1
    if (left) return this.temps.set(temp, left)
    this.temps.delete(temp)
    try { fs.rmdirSync(temp) } catch { /* 里面还有没下完的部分，留着续传 */ }
  }

  async fetchWork (task, info, work, folder, temp, settings) {
    const { signal } = task.abort

    task.step = '下载'
    const parts = []
    for (const [i, file] of info.files.entries()) {
      task.step = info.files.length > 1 ? `下载 ${i + 1}/${info.files.length}` : '下载'
      const base = path.join(temp, `${work.platform}-${clean(work.id)}-${i}`)
      const main = await this.fetchFile(task, file, base)
      if (file.audio) {
        const audio = await this.fetchFile(task, { urls: file.audio, headers: file.headers, segmented: file.segmented }, base + 'a')
        task.step = '合并'; this.changed()
        const merged = base + '.merged.mp4'
        try {
          await run('ffmpeg', ['-v', 'error', '-y', '-i', main.path, '-i', audio.path, '-map', '0:v:0', '-map', '1:a:0', '-c', 'copy', '-strict', '-2', '-movflags', '+faststart', merged], { signal })
        } catch (error) {
          if (signal.aborted) throw new Cancelled()
          throw new Error(error.code === 'ENOENT' ? '没有找到 ffmpeg，无法合并 B站视频' : '合并失败：' + (error.detail || error.message))
        }
        await fs.promises.rm(main.path); await fs.promises.rm(audio.path)
        parts.push({ ...file, path: merged, ext: '.mp4' })
      } else parts.push({ ...file, ...main })
    }

    let quality = info.quality
    if (work.original && !/\d/.test(quality)) {
      const v = await probeVideo(parts[0].path)
      if (v) quality = '原画 ' + qualityName(v.width, v.height, v.fps)
    }
    if (work.platform === 'xiaohongshu' && parts.some(p => p.role === 'image' && p.source > 0 && p.source === p.urls.length - 1)) quality += '（部分为网页图）'
    if (signal.aborted) throw new Cancelled()

    let cover = null
    if (settings.cover && info.coverFile && work.type === 'video') {
      // 封面失败不影响视频
      try { cover = await this.fetchFile(task, info.coverFile, path.join(temp, `${work.platform}-${clean(work.id)}-c`), true) } catch { if (signal.aborted) throw new Cancelled() }
    }
    let music = null
    if (settings.music && info.musicFile) {
      // 配乐可能已下架，失败不影响图片；之后更新数据时会再试
      try { music = await this.fetchFile(task, info.musicFile, path.join(temp, `${work.platform}-${clean(work.id)}-m`), true) } catch { if (signal.aborted) throw new Cancelled() }
    }
    const files = await this.place(folder, fileName(settings.template, { ...work, quality }), parts, cover, work, settings, music)
    return { ...work, quality, folder, files, extra: {}, decision: null }
  }

  /** 把下载好的文件放到最终位置。重名时加序号，绝不覆盖已有文件。 */
  async place (folder, name, parts, cover, work, settings, music) {
    const ext = p => p.ext || (p.role === 'image' ? '.jpg' : '.mp4')
    const many = parts.length > 1
    const inFolder = many && (work.type === 'video' || settings.imageFolder)
    const digits = Math.max(2, String(parts.length).length)
    for (let n = 1; ; n++) {
      const base = n === 1 ? name : `${name} (${n})`
      let index = 0
      const targets = parts.map(p => {
        // 实况图和它的视频用同一个序号
        if (p.role !== 'live') index++
        const no = String(index).padStart(digits, '0')
        if (!many) return base + ext(p)
        const label = p.name ? `${no} ${clean(p.name, 60)}` : no
        return inFolder ? path.join(base, label + ext(p)) : `${base}_${label}${ext(p)}`
      })
      const coverName = cover && base + (inFolder ? path.sep + '封面' : '') + (cover.ext || '.jpg')
      const musicName = music && musicPath(base, inFolder, work.music, music.ext)
      const all = [...targets, ...(coverName ? [coverName] : []), ...(musicName ? [musicName] : [])]
      if (inFolder ? fs.existsSync(path.join(folder, base)) : all.some(t => fs.existsSync(path.join(folder, t)))) continue
      if (inFolder) await fs.promises.mkdir(path.join(folder, base))
      const time = new Date(work.time || Date.now())
      const sources = [...parts.map(p => p.path), ...(coverName ? [cover.path] : []), ...(musicName ? [music.path] : [])]
      for (const [i, target] of all.entries()) {
        const full = path.join(folder, target)
        await fs.promises.rename(sources[i], full)
        await fs.promises.utimes(full, time, time).catch(() => {})
      }
      return all
    }
  }

  /** 给以前下载、还没有配乐的图集补上 BGM。返回加入的数量。 */
  addMusic (works) {
    if (!this.store.settings.music) return 0
    this.musicQueue ??= new Map()
    let count = 0
    for (const w of works) {
      const key = w.platform + ':' + w.id
      if (w.type !== 'images' || !w.extra?.music?.length || this.musicQueue.has(key)) continue
      const have = this.store.get(w.platform, w.id)
      if (have?.status !== 'done' || !have.files[0] || !fs.existsSync(path.join(have.folder, have.files[0]))) continue
      if (have.files.some(f => isAudio(f) && fs.existsSync(path.join(have.folder, f)))) continue
      this.musicQueue.set(key, w); count++
    }
    this.musicRunning ??= this.runMusic().finally(() => { this.musicRunning = null })
    return count
  }

  async runMusic () {
    let added = 0; let failed = 0
    for (const [key, w] of this.musicQueue) {
      if (this.closed) return
      const task = { work: w, abort: this.musicAbort = new AbortController() }
      const have = this.store.get(w.platform, w.id)
      const temp = this.openTemp(have.folder)
      try {
        const music = await this.fetchFile(task, { urls: w.extra.music, headers: this.providers[w.platform].headers?.() || {} }, path.join(temp, `${w.platform}-${clean(w.id)}-m`), true)
        const inFolder = path.dirname(have.files[0]) !== '.'
        const base = inFolder ? path.dirname(have.files[0]) : have.files[0].slice(0, -path.extname(have.files[0]).length).replace(/_\d+$/, '')
        let name = musicPath(base, inFolder, w.music, music.ext)
        for (let n = 2; fs.existsSync(path.join(have.folder, name)); n++) name = musicPath(base, inFolder, w.music, ` (${n})${music.ext || '.mp3'}`)
        await fs.promises.rename(music.path, path.join(have.folder, name))
        this.store.setMusic(w.platform, w.id, [...have.files.filter(f => !isAudio(f)), name], w.music)
        this.store.touchFolder(have.folder); added++
      } catch { failed++ }
      this.musicQueue.delete(key)
      this.closeTemp(temp)
      this.onMusic?.({ left: this.musicQueue.size, added, failed })
      await sleep(between(150, 400))
    }
  }

  hide (dir) { run('attrib', ['+h', dir]).catch(() => {}) }

  async fetchFile (task, file, base, quiet) {
    if (file.role === 'text') { await fs.promises.writeFile(base + '.txt', file.text); return { path: base + '.txt', ext: '.txt' } }
    if (file.segmented) return this.segments(task, file, base + '.s')
    let last
    for (let attempt = 0; attempt < 3; attempt++) {
      for (const [source, url] of file.urls.entries()) {
        try { return { ...await this.stream(task, url, file.headers, `${base}.${source}`, quiet), source } } catch (error) {
          if (task.abort.signal.aborted) throw new Cancelled()
          if (error instanceof DiskFull) throw error
          last = error
        }
      }
      await sleep(1500 * (attempt + 1), task.abort.signal)
    }
    throw new Error('下载失败：' + (last?.message || '没有可用地址'))
  }

  /**
   * 分段同时下载，用于单连接很慢的 B站。哪一段慢了就换线路重下那一段。
   * 已完成的段记在 .map 里，中断后只补没完成的。
   */
  async segments (task, file, target) {
    const { signal } = task.abort
    const part = target + '.part'; const map = target + '.map'
    const request = (url, range, more) => session.fromPartition('persist:' + task.work.platform).fetch(url, { headers: { ...file.headers, Range: `bytes=${range}` }, credentials: 'omit', signal: AbortSignal.any([signal, ...more]) })
    let total = 0; let reason
    for (const url of [...file.urls, ...file.urls]) {
      try {
        const r = await request(url, '0-0', [AbortSignal.timeout(12_000)])
        total = r.status === 206 ? +(r.headers.get('content-range') || '').split('/')[1] || 0 : 0
        r.body?.cancel().catch(() => {})
        if (total) break
        reason = `服务器返回 ${r.status}`
      } catch (error) { if (signal.aborted) throw new Cancelled(); reason = '连接超时' }
    }
    if (!total) throw new Error('下载失败：' + reason)
    const count = Math.ceil(total / SEGMENT)
    let done = new Set()
    try {
      const saved = JSON.parse(await fs.promises.readFile(map, 'utf8'))
      if (saved.total === total && saved.segment === SEGMENT && fs.existsSync(part)) done = new Set(saved.done)
    } catch { /* 新下载 */ }
    const length = i => Math.min(SEGMENT, total - i * SEGMENT)
    const disk = await fs.promises.statfs(path.dirname(target))
    if (disk.bavail * disk.bsize < total + KEEP_FREE) throw new DiskFull(`磁盘空间不足（${path.parse(target).root}），已暂停下载`)
    const handle = await fs.promises.open(part, done.size ? 'r+' : 'w')
    const waiting = [...Array(count).keys()].filter(i => !done.has(i))
    Object.assign(task, { total, received: [...done].reduce((n, i) => n + length(i), 0) })
    const failed = new AbortController()
    let mark = Date.now(); let bytes = 0; let writing = Promise.resolve()

    const one = async (i, line) => {
      let error
      for (let attempt = 0; attempt < 8; attempt++) {
        const slow = new AbortController(); let got = 0; let recent = 0
        const watch = setInterval(() => { if (recent < SLOW * 5) slow.abort(); recent = 0 }, 5000)
        try {
          const r = await request(file.urls[(line + attempt) % file.urls.length], `${i * SEGMENT}-${i * SEGMENT + length(i) - 1}`, [slow.signal, failed.signal])
          if (r.status !== 206) throw new Error(`服务器返回 ${r.status}`)
          for await (const chunk of r.body) {
            if (got + chunk.length > length(i)) throw new Error('返回的内容不对')
            await handle.write(chunk, 0, chunk.length, i * SEGMENT + got)
            got += chunk.length; recent += chunk.length; bytes += chunk.length; task.received += chunk.length
            const elapsed = Date.now() - mark
            if (elapsed > 800) { task.speed = bytes / elapsed * 1000; mark = Date.now(); bytes = 0; this.changed() }
          }
          if (got !== length(i)) throw new Error('下载不完整')
          done.add(i)
          writing = writing.then(() => fs.promises.writeFile(map, JSON.stringify({ total, segment: SEGMENT, done: [...done] })))
          return
        } catch (e) {
          task.received -= got; error = slow.signal.aborted ? new Error('线路太慢') : e
          if (signal.aborted || failed.signal.aborted) throw new Cancelled()
        } finally { clearInterval(watch) }
        await sleep(400 * (attempt + 1), signal)
      }
      throw new Error('下载失败：' + error.message)
    }
    try {
      const workers = Array.from({ length: Math.min(LINES, waiting.length) }, async (_, line) => { while (waiting.length) await one(waiting.shift(), line) })
      await Promise.all(workers.map(w => w.catch(e => { failed.abort(); throw e }))).catch(async e => { await Promise.allSettled(workers); throw e })
    } finally { await writing.catch(() => {}); await handle.close() }
    await fs.promises.rename(part, target)
    await fs.promises.rm(map, { force: true })
    return { path: target, ext: '.mp4', source: 0 }
  }

  async stream (task, url, headers, target, quiet) {
    const { signal } = task.abort
    const part = target + '.part'
    // 记下续传对应的总大小；远端文件变了就从头下
    const note = part + '.size'
    let start = 0
    try { start = (await fs.promises.stat(part)).size } catch { /* 新下载 */ }
    const expected = +(await fs.promises.readFile(note, 'utf8').catch(() => 0))
    if (!expected || start > expected) start = 0
    const stalled = new AbortController()
    let timer = setTimeout(() => stalled.abort(), 30_000)
    try {
      const r = await session.fromPartition('persist:' + task.work.platform).fetch(url, {
        headers: { ...headers, Range: `bytes=${start && start === expected ? start - 1 : start}-` }, credentials: 'omit', signal: AbortSignal.any([signal, stalled.signal])
      })
      if (!r.ok) throw new Error(`服务器返回 ${r.status}`)
      const type = r.headers.get('content-type') || ''
      if (/text\/|json|xml/.test(type)) throw new Error('服务器返回的不是媒体文件')
      const range = (r.headers.get('content-range') || '').match(/bytes (\d+)-\d+\/(\d+)/)
      const total = range ? +range[2] : +r.headers.get('content-length') || 0
      const from = range ? +range[1] : 0
      if (range && from > 0 && total !== expected) { await fs.promises.rm(part, { force: true }); throw new Error('远端文件变了，重新下载') }
      const disk = await fs.promises.statfs(path.dirname(target))
      if (disk.bavail * disk.bsize < total - from + KEEP_FREE) throw new DiskFull(`磁盘空间不足（${path.parse(target).root}），已暂停下载`)
      if (total) await fs.promises.writeFile(note, String(total))
      const handle = await fs.promises.open(part, from ? 'r+' : 'w')
      let position = from
      if (!quiet) Object.assign(task, { received: from, total })
      let mark = Date.now(); let bytes = 0
      try {
        for await (const chunk of r.body) {
          clearTimeout(timer); timer = setTimeout(() => stalled.abort(), 30_000)
          await handle.write(chunk, 0, chunk.length, position)
          position += chunk.length; bytes += chunk.length
          if (!quiet) {
            task.received = position
            const elapsed = Date.now() - mark
            if (elapsed > 800) { task.speed = bytes / elapsed * 1000; mark = Date.now(); bytes = 0; this.changed() }
          }
        }
      } finally { await handle.close() }
      if (total && position !== total) throw new Error('下载不完整')
      if (!position) throw new Error('文件是空的')
      const head = Buffer.alloc(16)
      const f = await fs.promises.open(part, 'r'); await f.read(head, 0, 16, 0); await f.close()
      await fs.promises.rename(part, target)
      await fs.promises.rm(note, { force: true })
      return { path: target, ext: sniff(head) }
    } catch (error) {
      if (stalled.signal.aborted && !signal.aborted) throw new Error('连接超时')
      throw error
    } finally { clearTimeout(timer) }
  }

  changed () {
    if (this.pending || this.closed) return
    this.pending = setTimeout(() => { this.pending = null; if (!this.closed) this.emit(this.snapshot()) }, 250)
  }

  snapshot () {
    const counts = Object.fromEntries(this.store.sql('SELECT status, COUNT(*) AS n FROM works GROUP BY status').all().map(r => [r.status, r.n]))
    const pick = (where, order, limit) => this.store.db.prepare(`SELECT platform,id,author,title,time,type,cover,status,quality,original,error FROM works WHERE ${where} ORDER BY ${order} LIMIT ${limit}`).all().map(r => ({ ...r }))
    return {
      counts, paused: this.paused, notice: this.notice, cooling: this.coolingList(),
      running: [...this.active.values()].map(({ work, received, total, speed, step }) => ({ platform: work.platform, id: work.id, author: work.author, title: work.title, received, total, speed, step })),
      ask: pick('status = \'ask\'', 'time', 100), failed: pick('status = \'failed\'', 'updatedAt DESC', 100), queued: pick('status = \'queued\'', 'priority', 60),
      skipped: pick('status = \'skipped\'', 'updatedAt DESC', 60), done: pick('status = \'done\'', 'updatedAt DESC', 60)
    }
  }

  close () { this.closed = true; this.musicAbort?.abort(); for (const t of this.active.values()) t.abort.abort() }
}
module.exports = { Downloader, priority, TEMP }

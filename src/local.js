const { protocol, shell } = require('electron')
const crypto = require('crypto')
const fs = require('fs')
const path = require('path')
const { Readable } = require('stream')
const { run } = require('./util')
const { folderFor, PLATFORMS } = require('./naming')

const VIDEO = new Set(['.mp4', '.mov', '.m4v', '.webm', '.mkv', '.avi', '.flv', '.wmv', '.ts'])
const IMAGE = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif', '.avif', '.bmp', '.heic', '.heif'])
const MIME = { '.mp4': 'video/mp4', '.mov': 'video/mp4', '.m4v': 'video/mp4', '.webm': 'video/webm', '.mkv': 'video/x-matroska', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.gif': 'image/gif', '.avif': 'image/avif', '.bmp': 'image/bmp', '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.aac': 'audio/aac' }
const TINY_COVER = 8 << 10 // 平台给老作品的封面有时只有几 KB，很糊，不如截一帧
const AUDIO = new Set(['.mp3', '.m4a', '.aac'])
const ext = f => path.extname(f).toLowerCase()
const kind = f => VIDEO.has(ext(f)) ? 'video' : IMAGE.has(ext(f)) ? 'image' : AUDIO.has(ext(f)) ? 'audio' : null
const stem = f => f.slice(0, f.length - path.extname(f).length).toLowerCase()
const same = f => path.resolve(f).toLowerCase()
const sha = text => crypto.createHash('sha1').update(text).digest('hex').slice(0, 20)
/** 实况图和它的视频同名，合成一页：[图片序号, 视频序号]，没有的为 null。 */
function slidesOf (files) {
  const slides = []
  const byName = new Map()
  files.forEach((f, n) => {
    const name = stem(f); const k = kind(f)
    const s = byName.get(name)
    if (s && (k === 'video' ? s[1] : s[0]) === null) s[k === 'video' ? 1 : 0] = n
    else { const next = k === 'video' ? [null, n] : [n, null]; slides.push(next); byName.set(name, next) }
  })
  return slides
}
const inside = (dir, file) => { const r = path.relative(dir, file); return r === '' || (!r.startsWith('..') && !path.isAbsolute(r)) }

protocol.registerSchemesAsPrivileged([{ scheme: 'media', privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true } }])

/** 限制同时进行的任务数。 */
function limiter (max) {
  let active = 0; const waiting = []
  const next = () => { if (active < max && waiting.length) { active++; waiting.shift()() } }
  return async job => { await new Promise(resolve => { waiting.push(resolve); next() }); try { return await job() } finally { active--; next() } }
}

class LocalLibrary {
  constructor (store, cacheDir, emit) {
    Object.assign(this, { store, cacheDir, emit, items: new Map(), making: new Map() })
    this.limit = limiter(3)
    fs.mkdirSync(cacheDir, { recursive: true })
    store.db.exec('CREATE TABLE IF NOT EXISTS favorites (key TEXT PRIMARY KEY, at INTEGER)')
    protocol.handle('media', request => this.serve(request))
  }

  /** 只扫平台文件夹和用户添加的文件夹，避免下载位置设在盘根目录时扫整个硬盘。 */
  roots () {
    const { settings } = this.store
    const own = Object.keys(PLATFORMS).map(p => folderFor({ ...settings, byAuthor: false }, { platform: p }))
    const used = this.store.db.prepare('SELECT DISTINCT folder FROM works WHERE status = \'done\' AND folder IS NOT NULL').all().map(r => r.folder)
    const all = [...own, ...settings.libraryFolders, ...used]
    return all.filter((dir, i) => !all.some((other, j) => i !== j && inside(other, dir) && (same(other) !== same(dir) || j < i)))
  }

  async walk (dir, out, depth = 0) {
    let entries
    try { entries = await fs.promises.readdir(dir, { withFileTypes: true }) } catch { return }
    const files = []
    const dirs = []
    for (const e of entries) {
      if (/^[.$]/.test(e.name)) continue
      if (e.isDirectory()) dirs.push(path.join(dir, e.name))
      else if (e.isFile() && kind(e.name)) files.push(path.join(dir, e.name))
    }
    if (files.length) out.push({ dir, files })
    if (depth < 8) for (const d of dirs) await this.walk(d, out, depth + 1)
  }

  scan () {
    this.scanning ??= this.doScan().finally(() => { this.scanning = null })
    return this.scanning
  }

  async doScan () {
    const roots = this.roots()
    for (const dir of this.store.settings.libraryFolders) this.store.restore(dir)
    const folders = []
    for (const root of roots) await this.walk(root, folders)
    const all = new Map() // 小写路径 → 真实路径
    for (const f of folders) for (const file of f.files) all.set(same(file), file)
    const items = []
    const taken = new Set()
    for (const row of this.store.db.prepare('SELECT * FROM works WHERE status = \'done\'').all()) {
      const w = this.store.row(row)
      const shared = { key: `${w.platform}:${w.id}`, platform: w.platform, workId: w.id, title: w.title, author: w.author, time: w.time, added: w.updatedAt, type: w.type, quality: w.quality, original: w.original, stats: w.stats, text: w.text, dynamic: w.dynamic }
      // 只有文字的动态；文件不在了由下面的 stat 排除
      if (w.type === 'text') { if (w.files[0]) items.push({ ...shared, files: [path.join(w.folder, w.files[0])], cover: null, music: null }); continue }
      const files = w.files.map(f => same(path.join(w.folder, f))).filter(f => all.has(f))
      if (!files.length) continue
      for (const f of files) taken.add(f)
      const real = files.map(f => all.get(f))
      // 视频作品里的图片只会是封面
      const cover = w.type === 'video' ? real.find(f => kind(f) === 'image') : null
      const music = real.find(f => kind(f) === 'audio') || null
      const media = real.filter(f => f !== cover && kind(f) !== 'audio')
      if (!media.length) continue
      items.push({ ...shared, files: media, cover, music, song: w.music })
    }
    for (const { dir, files } of folders) this.group(dir, files.filter(f => !taken.has(same(f))), roots, items)
    const favorites = new Set(this.store.db.prepare('SELECT key FROM favorites').all().map(r => r.key))
    const next = new Map()
    const stat = limiter(32)
    await Promise.all(items.map(item => stat(async () => {
      try {
        const stats = await Promise.all(item.files.map(f => fs.promises.stat(f)))
        item.size = stats.reduce((n, s) => n + s.size, 0)
        item.time ||= +stats[0].mtime
        item.added ||= +stats[0].birthtime
        item.id = sha(same(item.files[0]))
        item.favorite = favorites.has(item.key)
        next.set(item.id, item)
      } catch { /* 扫描途中被移走 */ }
    })))
    this.items = next
    return this.list()
  }

  /** 不是本软件下载的文件：同名图片当封面；只有图片的文件夹算一个图集；其余各算一个。 */
  group (dir, files, roots, items) {
    const music = files.find(f => kind(f) === 'audio') || null
    files = files.filter(f => kind(f) !== 'audio')
    if (!files.length) return
    const base = { platform: 'local', author: path.basename(dir), quality: '', original: null, cover: null }
    const videos = files.filter(f => kind(f) === 'video')
    const images = files.filter(f => kind(f) === 'image')
    const byName = new Map(images.map(f => [stem(path.basename(f)), f]))
    const pairs = videos.filter(v => byName.has(stem(path.basename(v))))
    const isRoot = roots.some(r => same(r) === same(dir))
    if (!isRoot && images.length > 1 && pairs.length === videos.length && images.length > videos.length) {
      const parent = path.dirname(dir)
      items.push({ ...base, key: 'file:' + same(dir), type: 'images', title: path.basename(dir), author: path.basename(parent) || base.author, music, files: files.sort((a, b) => a.localeCompare(b, 'zh', { numeric: true })) })
      return
    }
    const covers = new Set()
    for (const v of videos) {
      const cover = byName.get(stem(path.basename(v))) || null
      if (cover) covers.add(cover)
      items.push({ ...base, key: 'file:' + same(v), type: 'video', title: path.basename(v, path.extname(v)), files: [v], cover })
    }
    for (const f of images) if (!covers.has(f)) items.push({ ...base, key: 'file:' + same(f), type: 'images', title: path.basename(f, path.extname(f)), files: [f] })
  }

  list () { return [...this.items.values()].map(({ files, cover, key, music, ...i }) => ({ ...i, music: !!music, media: files.map(kind), slides: i.type === 'text' ? [] : slidesOf(files) })) }
  item (id) { const i = this.items.get(id); if (!i) throw new Error('文件已经不在了，请刷新本地库'); return i }

  favorite (id, value) {
    const i = this.item(id)
    if (value) this.store.db.prepare('INSERT OR IGNORE INTO favorites VALUES (?, ?)').run(i.key, Date.now())
    else this.store.db.prepare('DELETE FROM favorites WHERE key = ?').run(i.key)
    i.favorite = value
  }

  /** 移到回收站。下载记录保留，所以查缺补漏不会又下回来。 */
  async trash (id) {
    const i = this.item(id)
    for (const f of [...i.files, ...(i.cover ? [i.cover] : []), ...(i.music ? [i.music] : [])]) if (fs.existsSync(f)) await shell.trashItem(f)
    const dir = path.dirname(i.files[0])
    if (i.files.length > 1) await fs.promises.rmdir(dir).catch(() => {}) // 只会删掉空文件夹
    this.items.delete(id)
  }

  async serve (request) {
    const none = status => new Response(null, { status })
    try {
      const url = new URL(request.url)
      const [, id, index] = url.pathname.split('/')
      const item = this.items.get(id)
      if (!item) return none(404)
      if (url.hostname === 'thumb') return await this.send(await this.thumb(item), request)
      if (url.hostname === 'music') return item.music ? await this.send(item.music, request) : none(404)
      const file = item.files[+index]
      if (url.hostname !== 'file' || !file) return none(404)
      if (/^\.hei[cf]$/.test(ext(file))) return await this.send(await this.convert(file, 'view', []), request)
      return await this.send(file, request)
    } catch { return none(404) }
  }

  async send (file, request) {
    const { size } = await fs.promises.stat(file)
    const headers = { 'content-type': MIME[ext(file)] || 'application/octet-stream', 'accept-ranges': 'bytes', 'cache-control': 'no-cache' }
    const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get('range') || '')
    let start = 0; let end = size - 1
    if (range && (range[1] || range[2])) {
      if (range[1]) { start = +range[1]; if (range[2]) end = Math.min(end, +range[2]) } else start = Math.max(0, size - range[2])
      if (start > end) return new Response(null, { status: 416, headers: { 'content-range': `bytes */${size}` } })
      headers['content-range'] = `bytes ${start}-${end}/${size}`
    }
    headers['content-length'] = String(end - start + 1)
    const stream = fs.createReadStream(file, { start, end })
    // 悬停一移开浏览器就会断开，要同时关掉文件，否则文件会一直被占用
    request.signal?.addEventListener('abort', () => stream.destroy(), { once: true })
    stream.on('error', () => {})
    return new Response(Readable.toWeb(stream), { status: range ? 206 : 200, headers })
  }

  async thumb (item) {
    let source = item.cover || item.files.find(f => kind(f) === 'image') || item.files[0]
    if (item.cover && (await fs.promises.stat(item.cover)).size < TINY_COVER) source = item.files[0]
    const scale = ['-vf', "scale='min(480,iw)':-2"]
    if (kind(source) === 'image') {
      try { return await this.convert(source, 'thumb', scale) } catch (error) { if (item.type !== 'video') throw error; source = item.files[0] }
    }
    try { return await this.convert(source, 'thumb', scale, ['-ss', '0.6']) } catch { return this.convert(source, 'thumb0', scale) }
  }

  /** 用 ffmpeg 转成 JPG 并缓存；源文件变了缓存自动失效。 */
  async convert (file, name, options, before = []) {
    const s = await fs.promises.stat(file)
    const target = path.join(this.cacheDir, `${sha(`${same(file)}|${s.mtimeMs}|${s.size}`)}-${name}.jpg`)
    if (fs.existsSync(target)) return target
    if (!this.making.has(target)) {
      this.making.set(target, this.limit(async () => {
        const temp = target.replace(/\.jpg$/, '.tmp.jpg')
        await run('ffmpeg', ['-v', 'error', '-y', ...before, '-i', file, ...options, '-frames:v', '1', '-q:v', '3', temp], { timeout: 40_000 })
        await fs.promises.rename(temp, target)
        return target
      }).finally(() => this.making.delete(target)))
    }
    return this.making.get(target)
  }

  /** 把已下载的作品搬到当前设置的位置。绝不覆盖；跨硬盘时先复制并核对大小，再删原文件。 */
  pendingMove () {
    let count = 0; let size = 0
    for (const { w, target } of this.moves()) {
      const files = w.files.map(f => path.join(w.folder, f)).filter(f => fs.existsSync(f))
      if (files.length) { count++; for (const f of files) size += fs.statSync(f).size }
    }
    return { count, size }
  }

  * moves () {
    for (const row of this.store.db.prepare('SELECT * FROM works WHERE status = \'done\' AND folder IS NOT NULL').all()) {
      const w = this.store.row(row)
      const target = folderFor(this.store.settings, w)
      if (same(target) !== same(w.folder)) yield { w, target }
    }
  }

  async move () {
    const list = [...this.moves()]
    let moved = 0; let skipped = 0
    const folders = new Set()
    for (const [n, { w, target }] of list.entries()) {
      const pairs = w.files.map(f => [path.join(w.folder, f), path.join(target, f)]).filter(([from]) => fs.existsSync(from))
      if (!pairs.length) continue
      if (pairs.some(([, to]) => fs.existsSync(to))) { skipped++; continue }
      const finished = []
      try {
        for (const [from, to] of pairs) {
          await fs.promises.mkdir(path.dirname(to), { recursive: true })
          try { await fs.promises.rename(from, to); finished.push([from, to, true]) } catch (error) {
            if (error.code !== 'EXDEV') throw error
            const s = await fs.promises.stat(from)
            finished.push([from, to, false])
            await fs.promises.copyFile(from, to, fs.constants.COPYFILE_EXCL)
            if ((await fs.promises.stat(to)).size !== s.size) throw new Error('复制后大小不一致')
            await fs.promises.utimes(to, s.atime, s.mtime)
          }
        }
      } catch (error) {
        // 这个作品没搬完整，全部退回，原文件保持不动
        for (const [from, to, renamed] of finished) await (renamed ? fs.promises.rename(to, from) : fs.promises.rm(to, { force: true })).catch(() => {})
        throw new Error(`搬到《${w.title.slice(0, 20)}》时停下了：${error.code === 'ENOSPC' ? '新位置空间不足' : error.message}。已搬 ${moved} 个，其余还在原位置。`)
      }
      this.store.sql('UPDATE works SET folder = ? WHERE platform = ? AND id = ?').run(target, w.platform, w.id)
      for (const [from, , renamed] of finished) if (!renamed) await fs.promises.rm(from).catch(() => {})
      for (const [from] of pairs) if (path.dirname(from) !== w.folder) await fs.promises.rmdir(path.dirname(from)).catch(() => {})
      folders.add(w.folder); this.store.touchFolder(target); moved++
      if (n % 5 === 0) this.emit('moving', { done: n + 1, total: list.length })
    }
    for (const dir of folders) {
      // 只剩记录、文件早已删掉的作品不算占用旧文件夹
      const used = this.store.db.prepare('SELECT * FROM works WHERE status = \'done\' AND folder = ?').all(dir).some(r => this.store.row(r).files.some(f => fs.existsSync(path.join(dir, f))))
      if (used) { this.store.touchFolder(dir); continue }
      await fs.promises.rm(path.join(dir, '.mediakeeper.json'), { force: true }).catch(() => {})
      await fs.promises.rmdir(dir).catch(() => {}) // 里面还有别的文件就保留
    }
    this.store.flush()
    this.emit('moving', { finished: true })
    return { moved, skipped }
  }
}
module.exports = { LocalLibrary, kind }

const { DatabaseSync } = require('node:sqlite')
const fs = require('fs')
const path = require('path')
const { validTemplate, PLATFORMS } = require('./naming')

const INDEX = '.mediakeeper.json'
const defaults = root => ({
  root, roots: { bilibili: '', douyin: '', xiaohongshu: '' }, byAuthor: true, template: '{日期} {标题}', imageFolder: true, cover: true, music: true, dynamics: true,
  noOriginal: 'best', order: 'smart', concurrency: 3, checkHours: 0, libraryFolders: []
})
const choices = { noOriginal: ['best', 'skip', 'ask'], order: ['smart', 'old', 'new'], concurrency: [1, 2, 3, 4, 5], checkHours: [0, 3, 6, 12, 24] }

function writeAtomic (file, text) {
  fs.writeFileSync(file + '.tmp', text)
  fs.renameSync(file + '.tmp', file)
}

class Store {
  constructor (dir, root) {
    fs.mkdirSync(dir, { recursive: true })
    this.settingsFile = path.join(dir, 'settings.json')
    let saved = {}
    try { saved = JSON.parse(fs.readFileSync(this.settingsFile, 'utf8')) } catch { /* 首次使用 */ }
    this.settings = { ...defaults(root), ...saved }
    this.db = new DatabaseSync(path.join(dir, 'library.db'))
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS works (
        platform TEXT, id TEXT, authorId TEXT, author TEXT, title TEXT, time INTEGER, type TEXT, cover TEXT, duration INTEGER, count INTEGER,
        extra TEXT, status TEXT, quality TEXT, original INTEGER, folder TEXT, files TEXT, error TEXT, decision TEXT, priority REAL, updatedAt INTEGER,
        PRIMARY KEY (platform, id));
      CREATE TABLE IF NOT EXISTS pace (platform TEXT PRIMARY KEY, data TEXT);
      CREATE INDEX IF NOT EXISTS by_status ON works (status, priority);
      CREATE TABLE IF NOT EXISTS creators (
        platform TEXT, id TEXT, name TEXT, avatar TEXT, token TEXT, checkedAt INTEGER, addedAt INTEGER, message TEXT, PRIMARY KEY (platform, id));
      UPDATE works SET status = 'queued' WHERE status = 'running';
      -- 旧版把限流误当成作品失败，放回队列
      UPDATE works SET status = 'queued', error = NULL WHERE status = 'failed' AND error LIKE '小红书没有返回作品内容%';`)
    const columns = this.db.prepare('PRAGMA table_info(works)').all().map(c => c.name)
    for (const c of ['stats', 'music']) if (!columns.includes(c)) this.db.exec(`ALTER TABLE works ADD COLUMN ${c} TEXT`)
    if (!columns.includes('text')) this.db.exec('ALTER TABLE works ADD COLUMN text TEXT; ALTER TABLE works ADD COLUMN dynamic INTEGER')
    this.dirty = new Set()
  }

  sql (text) { this.cache ??= new Map(); if (!this.cache.has(text)) this.cache.set(text, this.db.prepare(text)); return this.cache.get(text) }

  update (patch) {
    const next = { ...this.settings }
    for (const [key, value] of Object.entries(patch)) {
      if (choices[key]) { if (!choices[key].includes(value)) throw new Error('设置的值不对') } else if (key === 'template') {
        const problem = validTemplate(value)
        if (problem) throw new Error(problem)
      } else if (['byAuthor', 'imageFolder', 'cover', 'music', 'dynamics'].includes(key)) { if (typeof value !== 'boolean') throw new Error('设置的值不对') } else if (key === 'root') {
        if (!path.isAbsolute(value)) throw new Error('路径不对')
      } else if (key === 'roots') {
        for (const [p, dir] of Object.entries(value)) if (!PLATFORMS[p] || (dir && !path.isAbsolute(dir))) throw new Error('路径不对')
      } else if (key === 'libraryFolders') {
        if (!Array.isArray(value) || value.some(d => typeof d !== 'string' || !path.isAbsolute(d))) throw new Error('路径不对')
      } else throw new Error('未知设置')
      next[key] = value
    }
    writeAtomic(this.settingsFile, JSON.stringify(next, null, 2))
    this.settings = next
  }

  row (r) { return r && { ...r, extra: JSON.parse(r.extra || '{}'), files: JSON.parse(r.files || '[]'), stats: JSON.parse(r.stats || 'null'), music: JSON.parse(r.music || 'null'), original: r.original == null ? null : !!r.original, dynamic: !!r.dynamic } }
  get (platform, id) { return this.row(this.sql('SELECT * FROM works WHERE platform = ? AND id = ?').get(platform, id)) }
  put (w) {
    this.sql(`INSERT OR REPLACE INTO works (platform,id,authorId,author,title,time,type,cover,duration,count,extra,status,quality,original,folder,files,error,decision,priority,updatedAt,stats,music,text,dynamic)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(w.platform, w.id, w.authorId ?? null, w.author ?? '', w.title ?? '', w.time || 0, w.type, w.cover ?? null, w.duration || 0, w.count || 1,
      JSON.stringify(w.extra || {}), w.status, w.quality ?? null, w.original == null ? null : +w.original, w.folder ?? null, JSON.stringify(w.files || []), w.error ?? null, w.decision ?? null, w.priority || 0, Date.now(),
      w.stats ? JSON.stringify(w.stats) : null, w.music ? JSON.stringify(w.music) : null, w.text || null, w.dynamic ? 1 : null)
  }

  /** 更新已有作品的点赞等数据。列表给的项目可能较少，没给的保留上次的值。 */
  saveStats (works) {
    this.db.exec('BEGIN')
    try {
      for (const w of works) {
        if (!w.stats) continue
        const old = this.sql('SELECT stats FROM works WHERE platform = ? AND id = ?').get(w.platform, w.id)
        if (old && w.dynamic) this.sql('UPDATE works SET dynamic = 1, text = COALESCE(?, text) WHERE platform = ? AND id = ?').run(w.text || null, w.platform, w.id)
        if (old) this.sql('UPDATE works SET stats = ? WHERE platform = ? AND id = ?').run(JSON.stringify({ ...JSON.parse(old.stats || '{}'), ...w.stats }), w.platform, w.id)
      }
      this.db.exec('COMMIT')
    } catch (error) { this.db.exec('ROLLBACK'); throw error }
  }

  setMusic (platform, id, files, music) {
    this.sql('UPDATE works SET files = ?, music = ? WHERE platform = ? AND id = ?').run(JSON.stringify(files), JSON.stringify(music), platform, id)
  }

  paces () { return Object.fromEntries(this.db.prepare('SELECT * FROM pace').all().map(r => [r.platform, JSON.parse(r.data)])) }
  savePace (platform, data) { this.sql('INSERT OR REPLACE INTO pace VALUES (?, ?)').run(platform, JSON.stringify(data)) }

  remove (platform, id) { this.sql('DELETE FROM works WHERE platform = ? AND id = ?').run(platform, id) }

  /** 给列表标上状态：new 没下过；done 已下载；gone 下载过但文件不在了；其余是队列里的状态。 */
  stateOf (platform, id) {
    const r = this.sql('SELECT status, folder, files FROM works WHERE platform = ? AND id = ?').get(platform, id)
    if (!r) return 'new'
    if (r.status !== 'done') return r.status
    const main = JSON.parse(r.files || '[]')[0]
    return main && fs.existsSync(path.join(r.folder, main)) ? 'done' : 'gone'
  }

  creators () { return this.sql('SELECT c.*, (SELECT COUNT(*) FROM works w WHERE w.platform = c.platform AND w.authorId = c.id AND w.status = \'done\') AS done FROM creators c ORDER BY addedAt').all().map(r => ({ ...r })) }
  creator (platform, id) { const r = this.sql('SELECT * FROM creators WHERE platform = ? AND id = ?').get(platform, id); return r && { ...r } }
  saveCreator (c) {
    const old = this.creator(c.platform, c.id)
    const n = { checkedAt: 0, addedAt: Date.now(), message: '', ...old, ...c }
    this.sql('INSERT OR REPLACE INTO creators (platform,id,name,avatar,token,checkedAt,addedAt,message) VALUES (?,?,?,?,?,?,?,?)').run(n.platform, n.id, n.name ?? '', n.avatar ?? null, n.token ?? null, n.checkedAt, n.addedAt, n.message ?? '')
  }

  removeCreator (platform, id) { this.sql('DELETE FROM creators WHERE platform = ? AND id = ?').run(platform, id) }

  /** 每个下载文件夹里放一份隐藏索引，换电脑或重装后还能认出下载过什么。 */
  touchFolder (folder) {
    this.dirty.add(folder)
    this.timer ??= setTimeout(() => this.flush(), 4000)
  }

  flush () {
    clearTimeout(this.timer); this.timer = null
    for (const folder of this.dirty) {
      const rows = this.sql('SELECT * FROM works WHERE folder = ? AND status = \'done\'').all(folder).map(r => {
        const { platform, id, authorId, author, title, time, type, duration, count, quality, original, files, stats, music, text, dynamic } = this.row(r)
        return { platform, id, authorId, author, title, time, type, duration, count, quality, original, files, stats, music, text, dynamic }
      })
      const file = path.join(folder, INDEX)
      try {
        // 隐藏文件不能直接覆盖写入，所以先写新文件再替换
        writeAtomic(file, JSON.stringify({ version: 1, works: rows }))
        require('child_process').execFile('attrib', ['+h', file], { windowsHide: true }, () => {})
      } catch { /* 移动硬盘被拔掉等情况，数据库里仍有记录 */ }
    }
    this.dirty.clear()
  }

  /** 从文件夹的隐藏索引恢复记录，返回恢复的条数。 */
  restore (root) {
    let count = 0
    const visit = (dir, depth) => {
      let entries
      try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return }
      if (entries.some(e => e.name === INDEX)) {
        let data
        try { data = JSON.parse(fs.readFileSync(path.join(dir, INDEX), 'utf8')) } catch { data = null }
        for (const w of data?.works || []) {
          if (!PLATFORMS[w.platform] || typeof w.id !== 'string' || !Array.isArray(w.files)) continue
          if (w.files.some(f => typeof f !== 'string' || path.isAbsolute(f) || f.split(/[\\/]/).includes('..'))) continue
          if (!['new', 'gone'].includes(this.stateOf(w.platform, w.id))) continue
          if (!w.files[0] || !fs.existsSync(path.join(dir, w.files[0]))) continue
          this.put({ ...w, status: 'done', folder: dir }); count++
        }
      }
      if (depth < 3) for (const e of entries) if (e.isDirectory()) visit(path.join(dir, e.name), depth + 1)
    }
    visit(root, 0)
    return count
  }

  close () { this.flush(); this.db.close() }
}
module.exports = { Store, INDEX }

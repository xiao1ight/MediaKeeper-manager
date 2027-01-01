const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron')
const path = require('path')
const fs = require('fs')
const { pathToFileURL } = require('url')
const sites = require('./sites')
const { LocalLibrary } = require('./local') // 要在启动完成前登记 media 协议

/** 数据放在软件自己的文件夹里，移动文件夹时登录和记录都还在；那里不能写入时（例如 Program Files）才用系统的位置。 */
function dataFolder () {
  const dir = path.join(app.isPackaged ? path.dirname(process.execPath) : path.join(__dirname, '..'), 'data')
  try {
    fs.mkdirSync(dir, { recursive: true })
    const probe = path.join(dir, '.write-test')
    fs.writeFileSync(probe, ''); fs.rmSync(probe)
    return dir
  } catch { return path.join(app.getPath('appData'), 'MediaKeeper') }
}
app.setPath('userData', process.env.MEDIAKEEPER_DATA || dataFolder())
app.setName('MediaKeeper')

const page = path.join(__dirname, 'ui', 'index.html')
const HOME = 'https://github.com/xiao1ight/MediaKeeper-manager'
let window

function start () {
  const { Accounts } = require('./login')
  const { Store } = require('./store')
  const { Downloader } = require('./downloader')
  const { Library, providers } = require('./library')
  const { fileName, validTemplate, TOKENS } = require('./naming')
  const { run } = require('./util')

  const send = (channel, data) => { if (window && !window.isDestroyed()) window.webContents.send('event', channel, data) }
  const store = new Store(process.env.MEDIAKEEPER_STORE || app.getPath('userData'), path.join(app.getPath('videos'), 'MediaKeeper'))
  const accounts = new Accounts(data => send('account', data))
  const downloader = new Downloader(store, providers, data => send('tasks', data))
  const library = new Library(store, downloader, send)
  downloader.onMusic = data => send('music', data)

  const local = new LocalLibrary(store, path.join(process.env.MEDIAKEEPER_STORE || app.getPath('userData'), 'thumbs'), send)

  const site = id => { if (!Object.hasOwn(sites, id)) throw new Error('未知平台'); return id }
  const text = (v, max = 200) => { if (typeof v !== 'string' || v.length > max) throw new Error('参数不对'); return v }
  const ask = async (message, detail, button) => (await dialog.showMessageBox(window, { type: 'question', buttons: [button, '取消'], defaultId: 1, cancelId: 1, message, detail })).response === 0

  const openWork = (platform, id, type, token) => {
    const work = encodeURIComponent(id)
    // 转发和纯文字动态在 t.bilibili.com 才一定能打开
    if (platform === 'bilibili' && type === 'text') return shell.openExternal(`https://t.bilibili.com/${work}`)
    const pages = { bilibili: `https://www.bilibili.com/${/^\d+$/.test(id) ? 'opus' : 'video'}/${work}`, douyin: `https://www.douyin.com/${type === 'images' ? 'note' : 'video'}/${work}`, xiaohongshu: `https://www.xiaohongshu.com/explore/${work}` + (token ? `?xsec_token=${encodeURIComponent(token)}&xsec_source=pc_user` : '') }
    return shell.openExternal(pages[platform])
  }

  const methods = {
    accounts: () => accounts.list(),
    login: id => accounts.start(site(id)),
    cancelLogin: id => accounts.cancel(site(id)),
    verify: id => accounts.showPage(site(id)),
    logout: async id => { if (await ask(`退出${sites[site(id)].name}登录？`, '下次使用需要重新扫码。', '退出登录')) await accounts.logout(id) },

    read: input => library.read(text(input, 50_000)),
    stopRead: () => library.stop(),
    readCreator: (p, id, section) => library.readCreator(site(p), text(id), section ?? undefined),
    stopCreator: key => library.stopCreator(text(key)),
    states: key => library.states(text(key)),
    queue: items => { if (!Array.isArray(items)) throw new Error('参数不对'); return library.queue(items) },

    tasks: () => downloader.snapshot(),
    pause: value => downloader.setPaused(!!value),
    retry: (p, id) => downloader.retry(site(p), text(id)),
    resume: p => downloader.resume(site(p)),
    retryAll: () => downloader.setStatus('failed', 'queued'),
    decide: best => downloader.setStatus('ask', best ? 'queued' : 'skipped', best ? 'best' : undefined),
    takeSkipped: () => downloader.setStatus('skipped', 'queued', 'best'),
    cancelTask: (p, id) => downloader.cancel(site(p), text(id)),
    clearQueue: async () => { if (await ask('清空等待中的任务？', '正在下载的不受影响，已下载的文件不会删除。', '清空')) downloader.clearQueue() },
    reveal: (p, id) => {
      const w = store.get(site(p), text(id))
      const file = w?.files[0] && path.join(w.folder, w.files[0])
      if (file && fs.existsSync(file)) shell.showItemInFolder(file)
      else throw new Error('文件已经不在原来的位置')
    },

    library: () => local.scan(),
    refresh: () => { library.refresh() },
    favorite: (id, value) => local.favorite(text(id), !!value),
    revealItem: id => shell.showItemInFolder(local.item(text(id)).files[0]),
    openItem: async (id, index) => { const problem = await shell.openPath(local.item(text(id)).files[index | 0]); if (problem) throw new Error('没能打开：' + problem) },
    openWork: (key, id) => {
      const w = library.lists.get(text(key))?.get(text(id))
      if (w) return openWork(w.platform, w.id, w.type, w.extra?.token)
    },
    openHome: (p, id, section) => {
      const c = store.creator(site(p), text(id))
      if (!c) throw new Error('这个博主已经取消收藏')
      const who = encodeURIComponent(c.id)
      const homes = { bilibili: `https://space.bilibili.com/${who}${section === 'dynamics' ? '/dynamic' : ''}`, douyin: `https://www.douyin.com/user/${who}`, xiaohongshu: `https://www.xiaohongshu.com/user/profile/${who}${c.token ? `?xsec_token=${encodeURIComponent(c.token)}&xsec_source=app_share` : ''}` }
      return shell.openExternal(homes[p])
    },
    openPage: id => {
      const { platform, workId, type } = local.item(text(id))
      if (sites[platform]) return openWork(platform, workId, type)
    },
    trashItem: async id => {
      const i = local.item(text(id))
      if (!await ask(`把《${(i.title || '无标题').slice(0, 40)}》移到回收站？`, `共 ${i.files.length + (i.cover ? 1 : 0) + (i.music ? 1 : 0)} 个文件。` + (i.platform === 'local' ? '' : '以后查缺补漏不会再下它。'), '移到回收站')) return false
      await local.trash(i.id); return true
    },
    pendingMove: () => local.pendingMove(),
    moveFiles: async () => {
      if (downloader.active.size) throw new Error('请先等下载完成，或在任务页点暂停')
      const { count, size } = local.pendingMove()
      if (!count || !await ask(`把 ${count} 个已下载的作品搬到新位置？`, `约 ${(size / 1073741824).toFixed(1)} GB。换到另一个硬盘需要复制，会花一些时间，期间暂停下载。`, '搬过去')) return null
      const paused = downloader.paused
      downloader.setPaused(true, '正在搬文件，完成后继续')
      try { return await local.move() } finally { downloader.setPaused(paused) }
    },

    creators: () => library.creators(),
    saveCreator: c => library.saveCreator({ platform: site(c.platform), id: text(c.id), name: text(c.name), avatar: c.avatar ? text(c.avatar, 2000) : null, token: c.token ? text(c.token) : null }),
    removeCreator: async (p, id) => { if (await ask('取消收藏这个博主？', '已经下载的文件和记录都会保留。', '取消收藏')) library.removeCreator(site(p), text(id)) },
    check: (p, id, full) => { library.check(site(p), text(id), !!full) },
    checkAll: full => { library.checkAll(!!full) },

    about: () => ({ version: app.getVersion(), data: app.getPath('userData') }),
    openProject: () => shell.openExternal(HOME + '/releases'),
    settings: () => ({ ...store.settings, tokens: TOKENS }),
    saveSettings: patch => { store.update(patch); if ('order' in patch) downloader.reorder(); downloader.pump(); return store.settings },
    preview: template => {
      const error = validTemplate(template)
      return error ? { error } : { name: fileName(template, { platform: 'douyin', id: '7000000000000000001', author: '示例博主', title: '周末去海边看日落', time: Date.now(), quality: '原画 4K' }) }
    },
    chooseFolder: async current => {
      const r = await dialog.showOpenDialog(window, { properties: ['openDirectory', 'createDirectory'], defaultPath: current ? text(current, 500) : undefined })
      return r.canceled ? null : r.filePaths[0]
    },
    restore: async () => {
      const r = await dialog.showOpenDialog(window, { title: '选择以前的下载文件夹', properties: ['openDirectory'] })
      return r.canceled ? null : store.restore(r.filePaths[0])
    }
  }
  ipcMain.handle('call', async (event, name, ...args) => {
    if (event.senderFrame?.url !== pathToFileURL(page).href) throw new Error('来源不对')
    if (!Object.hasOwn(methods, name)) throw new Error('未知操作')
    try { return { value: await methods[name](...args) } } catch (error) { return { error: error.message } }
  })

  window = new BrowserWindow({
    width: 1240, height: 800, minWidth: 960, minHeight: 620, show: false, autoHideMenuBar: true, backgroundColor: '#f5f6f8',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), sandbox: true, contextIsolation: true, autoplayPolicy: 'no-user-gesture-required' }
  })
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', e => e.preventDefault())
  window.once('ready-to-show', () => window.show())
  // 后台页面也是窗口，主窗口关掉时要一起结束
  window.on('closed', () => { library.close(); downloader.close(); accounts.dispose(); app.quit() })
  app.on('will-quit', () => store.close())
  window.loadFile(page).then(() => {
    for (const { id, loggedIn } of accounts.list()) if (loggedIn) accounts.check(id)
    downloader.pump()
    setTimeout(() => library.autoCheck(), 30_000)
    run('ffmpeg', ['-version']).catch(() => send('problem', '没有找到 ffmpeg：B站视频无法合并，抖音原画也无法核对。'))
  })
}

if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance', () => { if (window) { if (window.isMinimized()) window.restore(); window.focus() } })
  app.whenReady().then(start)
  app.on('window-all-closed', () => app.quit())
}

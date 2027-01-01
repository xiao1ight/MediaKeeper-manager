const { session } = require('electron')
const { HiddenPage } = require('../page')
const { userAgent, probeVideo, qualityName, statsOf } = require('../util')

const PARTITION = 'persist:douyin'
const headers = () => ({ 'User-Agent': userAgent(), Referer: 'https://www.douyin.com/' })
const URL_LIFETIME = 2 * 3_600_000 // 普通档的地址会过期，原画不受影响

const originalUrl = uri => `https://www.douyin.com/aweme/v1/play/?video_id=${encodeURIComponent(uri)}&ratio=default&line=0`
const short = v => Math.min(v.width, v.height)

function toWork (a) {
  const video = a.video || {}
  const gears = (video.bit_rate || []).filter(b => b.play_addr?.url_list?.length).map(b => ({
    width: b.play_addr.width, height: b.play_addr.height, size: b.play_addr.data_size, fps: b.FPS, urls: b.play_addr.url_list
  })).sort((x, y) => short(y) - short(x) || y.size - x.size)
  const images = a.images?.map(i => ({ urls: [...(i.url_list || [])].reverse(), live: i.video?.play_addr?.url_list || null }))
  const cover = video.origin_cover?.url_list || video.cover?.url_list || []
  const n = a.statistics || {}
  // 图集的 video 字段里放的就是配乐地址
  const sound = a.music?.play_url?.url_list?.length ? a.music.play_url.url_list : /^https:/.test(video.play_addr?.uri || '') ? [video.play_addr.uri] : []
  return {
    // 抖音不公开播放量，网页接口固定给 0
    stats: statsOf({ play: n.play_count || undefined, like: n.digg_count, comment: n.comment_count, collect: n.collect_count, share: n.share_count }),
    music: images && sound.length ? { title: a.music?.title || '', author: a.music?.author || '' } : null,
    platform: 'douyin', id: a.aweme_id, authorId: a.author?.sec_uid, author: a.author?.nickname, title: a.desc || '',
    time: a.create_time * 1000, type: images ? 'images' : 'video', cover: images ? images[0]?.urls[0] : cover.at(-1),
    duration: Math.round((video.duration || 0) / 1000), count: images?.length || 1,
    extra: { uri: images ? undefined : video.play_addr?.uri, gears: images ? [] : gears.slice(0, 3), images, music: images ? sound : undefined, cover: [...cover].reverse(), at: Date.now() }
  }
}

/** 长时间没有数据，多半是滑块验证：把页面交给用户处理，完成后自动继续。 */
async function waitData (page, ready, { signal, notify }) {
  let value = await page.until(ready, 22_000, signal)
  if (value || page.closed) return value
  notify('抖音可能要做一次验证，请在弹出的窗口里完成，完成后会自动继续')
  page.show()
  value = await page.until(ready, 180_000, signal)
  page.hide()
  return value
}

async function fetchWork (id, context) {
  let found, missing
  const page = new HiddenPage({
    partition: PARTITION, title: '抖音验证',
    watch: [{ match: '/aweme/v1/web/aweme/detail/', handle: b => { if (b.aweme_detail) found = b.aweme_detail; else if (b.filter_detail) missing = true } }]
  }, () => {})
  try {
    await page.open('https://www.douyin.com/video/' + id)
    await waitData(page, () => found?.aweme_id === id || missing, context)
    if (missing) throw new Error('作品已删除或不可见')
    if (found?.aweme_id !== id) throw new Error('没读到作品信息')
    return toWork(found)
  } finally { page.close() }
}

/** 主页列表里混有别人发布的合作作品。归到正在看的博主名下，另外记下发布者；主页总数不含它们。 */
const ofCreator = (work, id, name) => !work.authorId || work.authorId === id ? work : { ...work, coop: work.author || '其他博主', authorId: id, author: name || work.author }

module.exports = {
  ofCreator,
  headers,
  parse (url) {
    if (!/(^|\.)douyin\.com$/.test(url.hostname) && !/(^|\.)iesdouyin\.com$/.test(url.hostname)) return
    const modal = url.searchParams.get('modal_id')
    if (/^\d+$/.test(modal || '')) return { kind: 'work', id: modal }
    const work = url.pathname.match(/\/(?:video|note|slides)\/(\d+)/)
    if (work) return { kind: 'work', id: work[1] }
    const user = url.pathname.match(/\/user\/([\w-]{20,})/)
    if (user) return { kind: 'user', id: user[1] }
  },

  work: (target, context) => fetchWork(target.id, context),

  async * user (target, context) {
    const pages = []
    let profile
    const page = new HiddenPage({
      partition: PARTITION, title: '抖音验证',
      watch: [
        { match: '/aweme/v1/web/aweme/post/', handle: (b, url) => { if (b.aweme_list && new URL(url).searchParams.get('sec_user_id') === target.id) pages.push(b) } },
        { match: '/aweme/v1/web/user/profile/other/', handle: b => { if (b.user?.sec_uid === target.id) profile = b.user } }
      ]
    }, () => {})
    try {
      await page.open('https://www.douyin.com/user/' + target.id)
      if (!await waitData(page, () => pages.length, context)) throw new Error('没读到这个博主的作品，请确认抖音已登录')
      await page.until(() => profile, 3000, context.signal)
      const first = pages[0].aweme_list.find(a => a.author?.sec_uid === target.id)?.author
      const who = profile || first
      yield { creator: { platform: 'douyin', id: target.id, name: who?.nickname || target.id, avatar: who?.avatar_thumb?.url_list?.[0] }, total: profile?.aweme_count }
      for (let i = 0; ; i++) {
        yield { works: pages[i].aweme_list.map(a => ofCreator(toWork(a), target.id, who?.nickname)), total: profile?.aweme_count }
        if (!pages[i].has_more) return
        let next = false
        for (let attempt = 0; attempt < 6 && !next; attempt++) {
          await page.js(`(()=>{const box=[...document.querySelectorAll('*')].filter(e=>e.clientHeight>400&&e.scrollHeight>e.clientHeight+200&&/(auto|scroll)/.test(getComputedStyle(e).overflowY)).sort((a,b)=>b.scrollHeight-a.scrollHeight)[0]||document.scrollingElement;if(${attempt}>1)box.scrollBy(0,-600);box.scrollTo(0,box.scrollHeight)})()`)
          next = await page.until(() => pages.length > i + 1, 3500, context.signal)
        }
        if (!next && !await waitData(page, () => pages.length > i + 1, context)) throw new Error(`只读到前 ${pages.reduce((n, p) => n + p.aweme_list.length, 0)} 条，抖音没有继续返回`)
      }
    } finally { page.close() }
  },

  async resolve (work, context) {
    const fresh = Date.now() - (work.extra.at || 0) < URL_LIFETIME
    const w = fresh ? work : { ...await fetchWork(work.id, context), author: work.author }
    const h = headers()
    const coverFile = w.extra.cover?.length && { urls: w.extra.cover, headers: h }
    if (w.type === 'images') {
      const files = w.extra.images.flatMap(i => [{ role: 'image', urls: i.urls, headers: h }, ...(i.live ? [{ role: 'live', urls: i.live, headers: h }] : [])])
      const musicFile = w.extra.music?.length && { urls: w.extra.music, headers: h }
      return { ...w, files, original: null, quality: `${w.count}张图`, coverFile, musicFile }
    }
    const top = w.extra.gears[0]
    const original = w.extra.uri && await this.original(w.extra.uri, top, context.signal)
    if (original) return { ...w, files: [{ role: 'video', urls: [originalUrl(w.extra.uri)], headers: h, size: original.size }], original: true, quality: '原画 ' + qualityName(original.width, original.height, original.fps), coverFile }
    if (!top) throw new Error('没有可下载的画质')
    return { ...w, files: [{ role: 'video', urls: top.urls, headers: h }], original: false, quality: qualityName(top.width, top.height, top.fps), coverFile }
  },

  /** 老视频请求原画时，抖音会给一个 720P 转码版，所以必须核对体积和分辨率。 */
  async original (uri, top, signal) {
    const h = headers()
    const r = await session.fromPartition(PARTITION).fetch(originalUrl(uri), { headers: { ...h, Range: 'bytes=0-0' }, signal: AbortSignal.any([AbortSignal.timeout(20_000), ...(signal ? [signal] : [])]) })
    const size = +(r.headers.get('content-range') || '').split('/')[1] || 0
    const video = (r.headers.get('content-type') || '').startsWith('video/')
    r.body?.cancel().catch(() => {})
    if (r.status >= 500 || r.status === 429 || r.status === 403) throw new Error(`抖音原画暂时取不到（${r.status}）`)
    if (!video || !size || (top && size <= top.size * 1.02)) return null
    const info = await probeVideo(originalUrl(uri), h)
    if (!info) throw new Error('没能核对抖音原画的分辨率')
    return !top || short(info) >= short(top) - 8 ? { ...info, size } : null
  }
}

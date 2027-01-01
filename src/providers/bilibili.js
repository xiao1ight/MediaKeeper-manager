const { session } = require('electron')
const crypto = require('crypto')
const { userAgent, sleep, between, qualityName, statsOf } = require('../util')

const REFERER = 'https://www.bilibili.com/'
const ses = () => session.fromPartition('persist:bilibili')
const headers = () => ({ 'User-Agent': userAgent(), Referer: REFERER })
const MIX = [46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35, 27, 43, 5, 49, 33, 9, 42, 19, 29, 28, 14, 39, 12, 38, 41, 13]
let key

async function get (url, signal) {
  const timeout = AbortSignal.timeout(20_000)
  const r = await ses().fetch(url, { credentials: 'include', headers: headers(), signal: signal ? AbortSignal.any([signal, timeout]) : timeout })
  if (r.status === 412) throw new Error('B站暂时限制了访问，请过一会儿再试')
  if (!r.ok) throw new Error(`B站返回错误 ${r.status}`)
  return r.json()
}

/** B站要求给部分接口的参数签名（wbi），密钥每天更换。 */
async function signed (path, params, signal) {
  if (!key || Date.now() - key.at > 3_600_000) {
    const { wbi_img: w } = (await get('https://api.bilibili.com/x/web-interface/nav', signal)).data
    const stem = u => u.split('/').pop().split('.')[0]
    const raw = stem(w.img_url) + stem(w.sub_url)
    key = { value: MIX.map(i => raw[i]).join(''), at: Date.now() }
  }
  const all = { ...params, wts: Math.floor(Date.now() / 1000) }
  const query = Object.keys(all).sort().map(k => encodeURIComponent(k) + '=' + encodeURIComponent(String(all[k]).replace(/[!'()*]/g, ''))).join('&')
  const sign = crypto.createHash('md5').update(query + key.value).digest('hex')
  return get(`https://api.bilibili.com${path}?${query}&w_rid=${sign}`, signal)
}

const https = url => url?.replace(/^(http:)?\/\//, 'https://')

async function detail (id, signal) {
  const r = await get('https://api.bilibili.com/x/web-interface/view?' + (/^av/i.test(id) ? 'aid=' + id.slice(2) : 'bvid=' + id), signal)
  if (r.code !== 0) throw new Error(r.code === -404 || r.code === 62002 ? '视频已删除或不可见' : `B站：${r.message}`)
  return r.data
}
const toWork = d => ({
  platform: 'bilibili', id: d.bvid, authorId: String(d.owner.mid), author: d.owner.name, title: d.title,
  time: d.pubdate * 1000, type: 'video', cover: https(d.pic), duration: d.duration, count: d.videos, extra: {},
  stats: statsOf({ play: d.stat?.view, like: d.stat?.like, coin: d.stat?.coin, collect: d.stat?.favorite, comment: d.stat?.reply, share: d.stat?.share, danmaku: d.stat?.danmaku })
})

const FEATURES = 'itemOpusStyle,listOnlyfans,opusBigCover,onlyfansVote,forwardListHidden,decorationCard,commentsNewVersion,onlyfansAssetsV2,ugcDelete,onlyfansQaCard'

/**
 * 把一条动态变成作品；不需要下载的返回 null。
 * 有图的下图片，没图的只留文字。跳过随投稿自动发的（视频列表里已经有）、直播和没有权限看的。
 */
const WORDS = ['DYNAMIC_TYPE_DRAW', 'DYNAMIC_TYPE_WORD', 'DYNAMIC_TYPE_FORWARD', 'DYNAMIC_TYPE_ARTICLE']
const wordsOf = d => {
  const o = d?.major?.opus
  return [o?.title, o?.summary?.text || d?.desc?.text].filter(Boolean).join('\n').trim()
}
/** 转发的动态后面附一句原内容，否则只剩“转发动态”看不懂。 */
function quoteOf (orig) {
  const d = orig?.modules?.module_dynamic
  const what = d?.major?.archive?.title || wordsOf(d).replace(/\s+/g, ' ')
  if (!what) return '转发的内容已看不到'
  return `转发 @${orig.modules.module_author?.name || ''}：${what}`
}

function fromDynamic (item) {
  const { module_author: a, module_dynamic: d, module_stat: n } = item.modules || {}
  if (!a || !d || item.visible === false) return null
  const major = d.major || {}
  const text = [wordsOf(d), item.type === 'DYNAMIC_TYPE_FORWARD' && quoteOf(item.orig)].filter(Boolean).join('\n\n')
  const title = text.split('\n')[0].trim()
  const base = {
    platform: 'bilibili', authorId: String(a.mid), author: a.name, time: a.pub_ts * 1000, dynamic: true, text,
    stats: statsOf({ like: n?.like?.count, comment: n?.comment?.count, share: n?.forward?.count })
  }
  if (item.type === 'DYNAMIC_TYPE_AV' && major.archive) {
    const v = major.archive
    // “动态视频”是直接发在动态里的；“投稿视频”就是普通投稿
    if (v.badge?.text !== '动态视频') return null
    return { ...base, id: v.bvid, title: v.title || title, type: 'video', cover: https(v.cover), duration: String(v.duration_text || '0').split(':').reduce((t, x) => t * 60 + +x, 0), count: 1, extra: {} }
  }
  if (!WORDS.includes(item.type)) return null
  const pics = (item.type !== 'DYNAMIC_TYPE_DRAW' ? [] : major.opus?.pics || major.draw?.items || []).map(p => ({ url: https(p.url || p.src)?.split('@')[0], live: https(p.live_url) || null })).filter(p => p.url)
  if (!pics.length) return text ? { ...base, id: item.id_str, title, type: 'text', cover: null, duration: 0, count: 1, extra: {} } : null
  return { ...base, id: item.id_str, title, type: 'images', cover: pics[0].url + '@480w.webp', duration: 0, count: pics.length, extra: { pics } }
}

async function readDynamic (id, signal) {
  const r = await get(`https://api.bilibili.com/x/polymer/web-dynamic/v1/detail?id=${id}&timezone_offset=-480&platform=web&features=${FEATURES}`, signal)
  if (r.code !== 0 || !r.data?.item) throw new Error(r.code === -352 ? 'B站暂时限制了访问，请过一会儿再试' : '动态已删除或不可见')
  return r.data.item
}

module.exports = {
  fromDynamic,
  // 检查更新时两部分要各自判断读到哪里为止
  sections: ['videos', 'dynamics'],

  parse (url) {
    const user = url.hostname === 'space.bilibili.com' && url.pathname.match(/^\/(\d+)/)
    if (user) return { kind: 'user', id: user[1] }
    const post = (url.hostname === 't.bilibili.com' && url.pathname.match(/^\/(\d{8,})/)) || (/(^|\.)bilibili\.com$/.test(url.hostname) && url.pathname.match(/^\/opus\/(\d{8,})/))
    if (post) return { kind: 'work', id: post[1] }
    const work = url.pathname.match(/\/video\/(BV[0-9A-Za-z]{10}|av\d+)/i)
    if (work) return { kind: 'work', id: work[1] }
  },

  async work (target, { signal }) {
    if (!/^\d+$/.test(target.id)) return toWork(await detail(target.id, signal))
    const item = await readDynamic(target.id, signal)
    const work = fromDynamic(item)
    if (work) return work
    const bvid = item.modules?.module_dynamic?.major?.archive?.bvid
    if (bvid) return toWork(await detail(bvid, signal))
    throw new Error('这条动态没有能保存的内容，可能是充电专属或直播')
  },

  async * user (target, context) {
    if (context.section !== 'dynamics') yield * this.videos(target, context)
    if (context.section !== 'videos' && context.dynamics !== false) yield * this.dynamics(target, context)
  },

  async * dynamics (target, { signal }) {
    let offset = ''
    for (;;) {
      const params = { host_mid: target.id, offset, timezone_offset: -480, platform: 'web', features: FEATURES, web_location: '333.1387' }
      let r = await signed('/x/polymer/web-dynamic/v1/feed/space', params, signal)
      if (r.code !== 0) { await sleep(6000, signal); key = null; r = await signed('/x/polymer/web-dynamic/v1/feed/space', params, signal) }
      if (r.code !== 0) throw new Error(`动态没有读完，B站拒绝了访问（${r.code}）`)
      const items = r.data.items || []
      this.spy?.(items) // 供 dev/dyn.js 核对原始数据
      // times 包含被跳过的动态，否则整页都是投稿时会误以为读到头了
      yield { works: items.map(fromDynamic).filter(Boolean), times: items.map(i => (i.modules?.module_author?.pub_ts || 0) * 1000) }
      if (!r.data.has_more || !r.data.offset || r.data.offset === offset) return
      offset = r.data.offset
      await sleep(between(1200, 2400), signal)
    }
  },

  async * videos (target, { signal }) {
    const card = await get('https://api.bilibili.com/x/web-interface/card?mid=' + target.id, signal)
    const name = card.data?.card?.name
    yield { creator: { platform: 'bilibili', id: target.id, name: name || target.id, avatar: https(card.data?.card?.face) } }
    let seen = 0
    for (let pn = 1; ; pn++) {
      const params = { mid: target.id, pn, ps: 30, order: 'pubdate', platform: 'web', web_location: 1550101 }
      let r = await signed('/x/space/wbi/arc/search', params, signal)
      if (r.code !== 0) { await sleep(6000, signal); key = null; r = await signed('/x/space/wbi/arc/search', params, signal) }
      if (r.code !== 0) throw new Error(`读到第 ${pn} 页时被 B站拒绝：${r.message}`)
      const list = r.data.list.vlist
      seen += list.length
      yield {
        total: r.data.page.count,
        works: list.map(v => ({
          platform: 'bilibili', id: v.bvid, authorId: target.id, author: name || v.author, title: v.title, time: v.created * 1000,
          type: 'video', cover: https(v.pic), duration: String(v.length).split(':').reduce((t, x) => t * 60 + +x, 0), count: 1, extra: {},
          stats: statsOf({ play: v.play, comment: v.comment, danmaku: v.video_review })
        }))
      }
      if (!list.length || seen >= r.data.page.count) return
      await sleep(between(900, 1800), signal)
    }
  },

  async resolve (work, { signal }) {
    if (work.type === 'text') return { files: [{ role: 'text', text: work.text }], original: null, quality: '文字' }
    if (/^\d+$/.test(work.id)) {
      const w = work.extra.pics ? work : { ...fromDynamic(await readDynamic(work.id, signal)), author: work.author }
      const files = w.extra.pics.flatMap(p => [{ role: 'image', urls: [p.url], headers: headers() }, ...(p.live ? [{ role: 'live', urls: [p.live], headers: headers() }] : [])])
      return { ...w, files, original: null, quality: `${w.count}张图` }
    }
    const d = await detail(work.id, signal)
    const parts = []
    for (const p of d.pages) {
      const r = await signed('/x/player/wbi/playurl', { bvid: d.bvid, cid: p.cid, qn: 127, fnval: 4048, fnver: 0, fourk: 1 }, signal)
      if (r.code !== 0 || !(r.data?.dash?.video?.length)) throw new Error(r.code === 87008 || d.is_upower_exclusive ? '充电专属视频，你的账号没有开通，无法下载' : `没有可下载的画质${r.message && !/^(0|OK)$/.test(r.message) ? '：' + r.message : ''}`)
      const { video, audio, flac, dolby } = r.data.dash
      const top = Math.max(...video.map(v => v.id))
      const best = video.filter(v => v.id === top).sort((a, b) => b.bandwidth - a.bandwidth)[0]
      const sound = flac?.audio || dolby?.audio?.[0] || [...(audio || [])].sort((a, b) => b.bandwidth - a.bandwidth)[0]
      const urls = s => [s.baseUrl || s.base_url, ...(s.backupUrl || s.backup_url || [])]
      const fps = Math.round(best.frameRate.split('/').reduce((a, b) => a / b))
      parts.push({
        role: 'video', name: d.pages.length > 1 ? p.part : '', urls: urls(best), audio: sound && urls(sound), headers: headers(), segmented: true,
        quality: qualityName(best.width, best.height, fps) + ({ 125: ' HDR', 126: ' 杜比视界' }[best.id] || '') + (flac?.audio ? ' 无损音质' : '')
      })
      if (d.pages.length > 1) await sleep(between(300, 700), signal)
    }
    return { ...toWork(d), author: work.author || d.owner.name, files: parts, original: null, quality: parts[0].quality, coverFile: { urls: [https(d.pic)], headers: headers() } }
  }
}

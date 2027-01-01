const { session } = require('electron')
const { HiddenPage } = require('../page')
const { userAgent, sleep, between, qualityName, statsOf, Limited } = require('../util')

const PARTITION = 'persist:xiaohongshu'
const PHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1'
const REFERER = 'https://www.xiaohongshu.com/'
const ORIGINAL_IMAGE = ['ci.xiaohongshu.com', 'sns-img-hw.xhscdn.com', 'sns-img-bd.xhscdn.com']
const headers = () => ({ 'User-Agent': userAgent(), Referer: REFERER })

/** 页面里是 JS 对象而不是 JSON：只替换引号外面的 undefined 和空集合。 */
function parseState (html) {
  const at = html.indexOf('__INITIAL_STATE__')
  if (at < 0) return null
  const start = html.indexOf('{', at)
  const end = html.indexOf('</script>', start)
  const text = html.slice(start, end).trim().replace(/;$/, '')
    .replace(/"(?:[^"\\]|\\.)*"|\bundefined\b|new (?:Set|Map)\(\[[^\]]*\]\)/g, m => m[0] === '"' ? m : 'null')
  try { return JSON.parse(text) } catch { return null }
}

// 作品 ID 的前 8 位是发布时间附近的时间戳；列表不给时间，先用它排序，下载时再换成准确时间
const roughTime = id => parseInt(id.slice(0, 8), 16) * 1000
const https = url => url?.replace(/^http:/, 'https:')
/** https://域名/时间/签名/<图片标识>!样式 → 图片标识 */
const imageToken = url => { const t = url?.split('/').slice(5).join('/').split('!')[0]; return t || null }
const streams = s => Object.values(s || {}).flat().filter(x => x?.masterUrl)
  .sort((a, b) => (b.width || 0) * (b.height || 0) - (a.width || 0) * (a.height || 0) || (b.size || 0) - (a.size || 0))
const streamUrls = s => [s.masterUrl, ...(s.backupUrls || [])].map(https)

/**
 * 原画标识只出现在手机版分享页里，而且带着登录去请求反而经常没有内容，
 * 所以这里用一个不带登录的独立会话。
 */
let lastGood // 最近一个能打开的作品，用来分清是被限流还是作品本身看不了
async function readNote (id, token, signal, { request, wait = [2500, 5000], checking = false } = {}) {
  let reason; let blocked = 0
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) await sleep(between(...wait) * attempt, signal)
    const ses = session.fromPartition('xhs-guest-' + attempt)
    const query = token ? `?xsec_token=${encodeURIComponent(token)}&xsec_source=app_share` : ''
    try {
      const r = await (request || ses.fetch.bind(ses))(`https://www.xiaohongshu.com/discovery/item/${id}${query}`, {
        credentials: 'include', headers: { 'User-Agent': PHONE, Referer: REFERER }, signal: AbortSignal.any([AbortSignal.timeout(20_000), ...(signal ? [signal] : [])])
      })
      // 被限流时不给作品，而是给一个登录程序的空壳页（打开后显示“安全限制 300011”）
      if (r.headers.get('x-fe-app') === 'felogin' || r.status === 429 || r.status === 461) {
        r.body?.cancel().catch(() => {})
        if (checking || ++blocked === 2) break
        continue
      }
      const state = parseState(await r.text())
      const note = state?.noteData?.data?.noteData || state?.note?.noteDetailMap?.[id]?.note
      if (note?.type && (note.noteId || id) === id) { lastGood = { id, token }; return note }
      reason = '作品可能已删除或不可见'
    } catch (error) {
      signal?.throwIfAborted()
      reason = '连不上小红书'
    }
  }
  if (blocked || checking) {
    const known = !checking && lastGood && lastGood.id !== id && await readNote(lastGood.id, lastGood.token, signal, { request, wait, checking: true }).then(() => true, () => false)
    if (known) throw new Error('这个作品不登录看不了，可能已删除或限制可见')
    throw new Limited('小红书暂时限制了访问，请过一会儿再试')
  }
  throw new Error(reason)
}

function toWork (n, id, token) {
  const user = n.user || {}
  const cover = https(n.imageList?.[0]?.url || n.imageList?.[0]?.urlDefault || n.imageList?.[0]?.infoList?.at(-1)?.url)
  const i = n.interactInfo || {}
  return {
    stats: statsOf({ like: i.likedCount, comment: i.commentCount, collect: i.collectedCount, share: i.shareCount }),
    platform: 'xiaohongshu', id, authorId: user.userId, author: user.nickname || user.nickName, title: n.title || (n.desc || '').split('\n')[0],
    time: n.time || roughTime(id), type: n.type === 'video' ? 'video' : 'images', cover, duration: n.video?.capa?.duration || 0,
    count: n.type === 'video' ? 1 : n.imageList?.length || 0, extra: { token }
  }
}

module.exports = {
  parseState,
  readNote,
  parse (url) {
    if (!/(^|\.)(xiaohongshu|rednote)\.com$/.test(url.hostname)) return
    const token = url.searchParams.get('xsec_token') || ''
    const user = url.pathname.match(/\/user\/profile\/([0-9a-f]{24})(?:\/([0-9a-f]{24}))?/)
    if (user?.[2]) return { kind: 'work', id: user[2], token }
    if (user) return { kind: 'user', id: user[1], token }
    const work = url.pathname.match(/\/(?:explore|discovery\/item)\/([0-9a-f]{24})/)
    if (work) return { kind: 'work', id: work[1], token }
  },

  async work (target, { signal }) { return toWork(await readNote(target.id, target.token, signal), target.id, target.token) },

  async * user (target, { signal, notify }) {
    const pages = []
    const page = new HiddenPage({
      partition: PARTITION, title: '小红书验证',
      watch: [{ match: '/api/sns/web/v1/user_posted', handle: b => { if (b.success && b.data?.notes) pages.push(b.data) } }]
    }, () => {})
    try {
      await page.open(`https://www.xiaohongshu.com/user/profile/${target.id}` + (target.token ? `?xsec_token=${encodeURIComponent(target.token)}&xsec_source=app_share` : ''))
      const read = () => page.js(`(()=>{const u=x=>x&&(x._rawValue??x._value??x.value??x);const s=window.__INITIAL_STATE__?.user;if(!s)return null;const info=u(s.userPageData)?.basicInfo;if(!info?.nickname)return null;const list=(u(s.notes)||[]).map(a=>u(a)||[])[0]||[];return {name:info.nickname,avatar:info.imageb||info.images,more:u(s.noteQueries)?.[0]?.hasMore,notes:list.map(x=>({id:x.id||x.noteCard?.noteId,token:x.xsecToken||x.noteCard?.xsecToken,type:x.noteCard?.type,title:x.noteCard?.displayTitle,cover:x.noteCard?.cover?.urlDefault,like:x.noteCard?.interactInfo?.likedCount}))}})()`)
      let first = await page.until(read, 22_000, signal)
      if (!first) {
        notify('小红书可能要做一次验证，请在弹出的窗口里完成，完成后会自动继续')
        page.show()
        first = await page.until(read, 180_000, signal)
        page.hide()
      }
      if (!first) throw new Error('没读到这个博主的作品，请确认小红书已登录')
      yield { creator: { platform: 'xiaohongshu', id: target.id, name: first.name, avatar: https(first.avatar), token: target.token } }
      const seen = new Set()
      const pack = notes => ({
        works: notes.filter(n => n.id && !seen.has(n.id) && seen.add(n.id)).map(n => ({
          platform: 'xiaohongshu', id: n.id, authorId: target.id, author: first.name, title: n.title || '', time: roughTime(n.id),
          type: n.type === 'video' ? 'video' : 'images', cover: https(n.cover), duration: 0, count: 1, stats: statsOf({ like: n.like }), extra: { token: n.token }
        }))
      })
      yield pack(first.notes)
      let more = pages.length ? pages.at(-1).has_more : first.more !== false
      for (let i = 0; more || i < pages.length;) {
        if (i < pages.length) {
          const p = pages[i++]
          more = p.has_more
          yield pack(p.notes.map(n => ({ id: n.note_id, token: n.xsec_token, type: n.type, title: n.display_title, cover: n.cover?.url_default, like: n.interact_info?.liked_count })))
          continue
        }
        await sleep(between(700, 1500), signal)
        let next = false
        for (let attempt = 0; attempt < 5 && !next; attempt++) {
          await page.js(`if(${attempt}>1)window.scrollBy(0,-900);window.scrollTo(0,document.body.scrollHeight)`)
          next = await page.until(() => pages.length > i, 3500, signal)
        }
        if (!next) throw new Error(`只读到前 ${seen.size} 条，小红书没有继续返回`)
      }
    } finally { page.close() }
  },

  async resolve (work, { signal }) {
    const note = await readNote(work.id, work.extra.token, signal)
    const w = { ...toWork(note, work.id, work.extra.token), author: work.author || note.user?.nickname }
    const h = headers()
    const images = (note.imageList || []).map(i => {
      const page = https(i.urlDefault || i.url || i.infoList?.find(x => x.imageScene?.includes('DFT'))?.url || i.infoList?.at(-1)?.url)
      const token = imageToken(page)
      return { urls: [// 同一张原图各台服务器不一定都有，逐个试；最后才用网页图
        ...(token ? ORIGINAL_IMAGE.map(host => `https://${host}/${token}`) : []), page].filter(Boolean), live: streams(i.stream)[0] }
    })
    const coverFile = images[0] && { urls: images[0].urls, headers: h }
    if (w.type === 'images') {
      const files = images.flatMap(i => [{ role: 'image', urls: i.urls, headers: h }, ...(i.live ? [{ role: 'live', urls: streamUrls(i.live), headers: h }] : [])])
      if (!files.length) throw new Error('没有读到图片')
      return { ...w, files, original: null, quality: `${images.length}张图`, coverFile }
    }
    const key = note.video?.consumer?.originVideoKey
    if (key) return { ...w, files: [{ role: 'video', urls: ['bd', 'hw'].map(c => `https://sns-video-${c}.xhscdn.com/${key.replace(/^\//, '')}`), headers: h }], original: true, quality: '原画', coverFile }
    const top = streams(note.video?.media?.stream)[0]
    if (!top) throw new Error('没有可下载的画质')
    return { ...w, files: [{ role: 'video', urls: streamUrls(top), headers: h }], original: false, quality: qualityName(top.width, top.height, 0), coverFile }
  }
}

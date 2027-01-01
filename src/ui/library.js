{
const BATCH = 60
const HOVER_DELAY = 180
let items = []; let view = []; let shown = 0; let loaded = false; let stale = true
const f = { text: '', platform: '', kind: '', author: '', type: '', only: '', sort: 'new' }
const NAMES = { ...PLATFORM, local: '本地文件' }
const OPEN = { image: '用默认图片查看器打开', video: '用默认播放器打开', text: '用默认文本程序打开' }
const thumb = i => `media://thumb/${i.id}`
const music = i => `media://music/${i.id}`
const file = (i, n) => `media://file/${i.id}/${n}`

async function scan () {
  $('rescan').disabled = true
  if (!loaded) $('libSum').textContent = '正在读取…'
  const list = await call('library')
  $('rescan').disabled = false
  if (!list) return
  items = list; loaded = true; stale = false
  controls(); apply()
}

function controls () {
  const select = (key, options) => { const s = el('select', { ariaLabel: key, onchange: () => { f[key] = s.value; if (key === 'platform') { f.author = ''; f.kind = '' } if (key === 'platform' || key === 'kind') controls(); apply() } }, ...options.map(([v, t]) => el('option', { value: v, textContent: t, selected: f[key] === v }))); return s }
  const scope = items.filter(i => (!f.platform || i.platform === f.platform) && (!f.kind || !!i.dynamic === (f.kind === 'dynamic')))
  const types = [['video', '视频'], ['images', '图片和图集'], ['text', '文字']].filter(([t]) => scope.some(i => i.type === t))
  const only = [['favorite', '我收藏的'], ...(scope.some(i => i.original != null) ? [['original', '只看原画'], ['lower', '非原画']] : [])]
  const heat = ['like', 'play', 'comment', 'collect', 'share'].filter(k => scope.some(i => i.stats?.[k] != null)).map(k => [k, STATS[k] + '最多'])
  if (!types.some(([t]) => t === f.type)) f.type = ''
  if (!only.some(([t]) => t === f.only)) f.only = ''
  if (STATS[f.sort] && !heat.some(([k]) => k === f.sort)) f.sort = 'new'
  const count = new Map()
  for (const i of items) if (!f.platform || i.platform === f.platform) count.set(i.author || '', (count.get(i.author || '') || 0) + 1)
  if (f.author && !count.has(f.author)) f.author = ''
  const search = el('input', { type: 'search', placeholder: '搜标题、动态文字或博主', value: f.text, oninput: () => { f.text = search.value; clearTimeout(search.timer); search.timer = setTimeout(apply, 200) } })
  $('libFilters').replaceChildren(search,
    select('platform', [['', '全部来源'], ...Object.entries(NAMES).filter(([p]) => p === f.platform || items.some(i => i.platform === p))]),
    f.platform === 'bilibili' ? select('kind', [['', '投稿和动态'], ['upload', '投稿'], ['dynamic', '动态']]) : '',
    select('author', [['', '全部博主'], ...[...count].filter(([a]) => a).sort((a, b) => b[1] - a[1]).map(([a, n]) => [a, `${a}（${n}）`])]),
    select('type', [['', '全部类型'], ...types]),
    select('only', [['', '不限'], ...only]),
    select('sort', [['new', '最新发布'], ['old', '最早发布'], ['added', '最近下载'], ...heat, ['size', '文件最大'], ['random', '随机']]))
}

function apply () {
  const text = f.text.trim().toLowerCase()
  view = items.filter(i => (!f.platform || i.platform === f.platform) && (!f.author || i.author === f.author) && (!f.type || i.type === f.type) && (!f.kind || !!i.dynamic === (f.kind === 'dynamic')) &&
    (!f.only || (f.only === 'favorite' ? i.favorite : f.only === 'original' ? i.original === true : i.original === false)) &&
    (!text || `${i.title} ${i.author} ${i.text || ''}`.toLowerCase().includes(text)))
  if (f.sort === 'random') { for (const i of view) i.rank = Math.random() }
  const by = STATS[f.sort] && ((a, b) => (b.stats?.[f.sort] ?? -1) - (a.stats?.[f.sort] ?? -1) || b.time - a.time)
  view.sort(by || { new: (a, b) => b.time - a.time, old: (a, b) => a.time - b.time, added: (a, b) => b.added - a.added, size: (a, b) => b.size - a.size, random: (a, b) => a.rank - b.rank }[f.sort])
  $('wall').classList.toggle('feed', f.kind === 'dynamic'); $('wall').classList.toggle('wide', f.platform === 'bilibili' && f.kind !== 'dynamic')
  shown = 0; $('wall').replaceChildren(); more()
  $('libSum').textContent = `${view.length} ${f.kind === 'dynamic' ? '条动态' : '个作品'}，共 ${size(view.reduce((n, i) => n + i.size, 0))}`
  if (!view.length) $('wall').append(el('p', { className: 'empty', textContent: !items.length ? '还没有内容。下载作品，或点“添加文件夹”读取电脑里已有的视频和图片。' : f.kind === 'dynamic' && !items.some(i => i.dynamic) ? '还没有下载过动态。在“博主”页点进博主，就能挑动态下载。' : '没有符合条件的内容，换个筛选试试。' }))
}
function more () { $('wall').append(...view.slice(shown, shown + BATCH).map(card)); shown = Math.min(view.length, shown + BATCH) }
new IntersectionObserver(e => { if (e[0].isIntersecting && shown < view.length) more() }, { root: document.querySelector('main'), rootMargin: '900px' }).observe($('more'))

function card (i) {
  const img = i.type === 'text' ? el('p', { className: 'say', textContent: i.text }) : el('img', { loading: 'lazy', alt: '', src: thumb(i), onerror: () => img.classList.add('broken') })
  const pictures = i.media.filter(m => m === 'image').length
  const box = el('div', { className: 'cover' }, img, i.favorite && el('em', { className: 'fav', textContent: '♥' }), el('i', { textContent: i.type === 'text' ? '文字' : i.type === 'images' ? (pictures > 1 ? `图集 ${pictures}` : '图片') : i.original ? '原画' : '视频' }))
  const stat = STATS[f.sort] ? f.sort : 'like'
  const heat = i.stats?.[stat] != null && `${stat === 'like' ? '♥' : STATS[stat]} ${big(i.stats[stat])}`
  const look = () => open(view.indexOf(i))
  const foot = el('small', { textContent: [heat, day(i.time), i.author].filter(Boolean).join(' · ') })
  // 动态：点文字去原网页看评论，点图片在软件里看
  const node = f.kind === 'dynamic'
    ? el('div', { className: 'card post' }, i.text && el('button', { className: 'say', title: '打开原网页，可以看评论', textContent: i.text, onclick: () => call('openPage', i.id) }),
      i.type !== 'text' && el('button', { className: 'look', ariaLabel: '查看图片或视频', onclick: look }, box), el('div', { className: 'row' }, foot, i.type === 'text' && el('button', { textContent: '全文', onclick: look })))
    : el('button', { className: 'card', title: i.title, onclick: look }, box, el('span', { textContent: i.title || '无标题' }), foot)
  if (i.type === 'text') return node
  let timer; let cycle
  // 悬停后稍等一下再播，快速划过时不会一路加载
  const hover = f.kind === 'dynamic' ? box : node
  hover.onpointerenter = () => { timer = setTimeout(() => { cycle = preview(i, box) }, HOVER_DELAY) }
  hover.onpointerleave = () => { clearTimeout(timer); cycle?.(); cycle = null }
  return node
}

/** 只移除元素不会马上放开文件，要先清掉地址。 */
function release (v) { v.pause(); v.removeAttribute('src'); v.load(); v.remove() }

/** 在封面上播放，返回停止函数。图集按顺序翻，实况那页播视频。 */
function preview (i, box) {
  let stopped = false; let timer; let shownNow = null
  const only = i.slides.length === 1
  if (only && i.slides[0][1] === null) return () => {}
  const bar = el('u'); box.append(bar)
  const drop = e => { if (e) e.tagName === 'VIDEO' ? release(e) : e.remove() }
  const swap = e => { if (stopped) return drop(e); e.classList.add('on'); drop(shownNow); shownNow = e }
  const step = k => {
    if (stopped) return
    const [picture, video] = i.slides[k]
    const next = () => step((k + 1) % i.slides.length)
    if (video !== null) {
      const v = el('video', { src: file(i, video), muted: true, loop: only, playsInline: true, className: 'live' })
      box.insertBefore(v, bar)
      v.onplaying = () => { v.onplaying = null; swap(v) }
      v.ontimeupdate = () => { bar.style.width = v.currentTime / v.duration * 100 + '%' }
      v.onended = next; v.onerror = () => { if (v.getAttribute('src')) timer = setTimeout(next, 600) }
      v.play().catch(() => {})
    } else {
      bar.style.width = 0
      const img = el('img', { className: 'live', alt: '' })
      img.onload = () => { if (!stopped) box.insertBefore(img, bar); swap(img); timer = setTimeout(next, 1100) }
      img.onerror = () => { timer = setTimeout(next, 600) }
      img.src = file(i, picture)
    }
  }
  step(!only && i.slides[0][1] === null ? 1 : 0)
  return () => { stopped = true; clearTimeout(timer); for (const e of box.querySelectorAll('.live')) drop(e); bar.remove() }
}

// ---- 查看页 ----
const GLIDE = 340
const STILL = 3000 // 图集里普通图片停留的时间
const remember = (key, value) => { try { localStorage.setItem(key, JSON.stringify(value)) } catch {} }
const recall = (key, value) => { try { return JSON.parse(localStorage.getItem(key)) ?? value } catch { return value } }
const sound = recall('sound', { value: 0.6, muted: false })
const options = recall('viewer', { live: true, auto: true })
const panels = new Map() // 作品 id → 面板；当前的和前后各一个提前准备好
let current = -1

/** 新的从一侧滑入，旧的滑出，两者同时在画面上，所以不会闪。 */
function glide (old, next, d, axis) {
  for (const e of next.parentNode.children) if (e !== old && e !== next && e.classList.contains('pane')) e.style.visibility = 'hidden'
  // 不能写 visible，否则会从隐藏的上层里露出来
  next.style.transition = 'none'; next.style.visibility = ''
  next.style.transform = `translate${axis}(${d * 100}%)`
  if (d) void next.offsetWidth
  next.style.transition = ''; next.style.transform = 'none'
  if (old && old !== next) old.style.transform = `translate${axis}(${-d * 100}%)`
}
function setSound (e) { e.volume = sound.value; e.muted = sound.muted }

function makePanel (i) {
  if (i.type === 'text') {
    const root = el('div', { className: 'pane panel' }, el('p', { className: 'page', textContent: i.text })); root.style.visibility = 'hidden'
    const none = () => {}
    return { root, step: none, toggle: none, many: false, start: none, stop: none, destroy: () => root.remove() }
  }
  const root = el('div', { className: 'pane panel' }, el('img', { className: 'blur', src: thumb(i), alt: '' }))
  root.style.visibility = 'hidden'
  const n = i.slides.length
  const album = i.type === 'images'
  const strip = el('div', { className: 'strip' }); root.append(strip)
  const slides = new Map()
  let at = 0; let active = false; let playing = true; let song = null; let timer; let raf; let stillAt = 0; let stillDone = 0

  const fail = (index, text) => el('p', { className: 'fail' }, text, el('button', { textContent: OPEN[i.media[index]], onclick: () => call('openItem', i.id, index) }))
  function build (k) {
    if (slides.has(k)) return slides.get(k)
    const [picture, video] = i.slides[k]
    const pane = el('div', { className: 'pane' }); pane.style.visibility = 'hidden'
    const s = { pane, video: null }
    if (picture !== null) s.img = pane.appendChild(el('img', { src: file(i, picture), alt: i.title, onerror: () => s.img.replaceWith(fail(picture, '这张图软件里看不了，')) }))
    if (video !== null && (options.live || picture === null)) {
      const v = s.video = pane.appendChild(el('video', { src: file(i, video), preload: 'auto', playsInline: true, loop: n === 1 }))
      if (album) v.muted = true
      // 视频真正开始动了再盖住图片
      v.onplaying = () => { if (s.img) s.img.style.opacity = 0 }
      v.onended = () => { if (active && playing && n > 1 && (options.auto || !album)) step(1); else if (album && active && playing) v.play().catch(() => {}) }
      v.onerror = () => { if (v.getAttribute('src')) { v.replaceWith(picture === null ? fail(video, '这个视频软件里放不了，') : ''); s.video = null; if (active && s === slides.get(at)) run() } }
      if (!album) v.onvolumechange = () => { if (active) { sound.value = v.volume; sound.muted = v.muted; remember('sound', sound) } }
    }
    strip.append(pane); slides.set(k, s)
    return s
  }
  function drop (k) { const s = slides.get(k); if (!s) return; if (s.video) release(s.video); s.pane.remove(); slides.delete(k) }
  const near = k => { const d = Math.abs(k - at); return Math.min(d, n - d) <= 1 }

  /** 播放当前这一页，其余全部停住。 */
  function run () {
    clearTimeout(timer)
    const s = build(at)
    for (const o of slides.values()) if (o !== s && o.video) { o.video.pause(); o.video.controls = false }
    if (!active || !playing) { s.video?.pause(); song?.pause(); return paint() }
    if (s.video) {
      if (album) { s.video.volume = sound.value; s.video.muted = !!song || sound.muted } else { setSound(s.video); s.video.controls = true }
      s.video.play().catch(() => {})
    } else if (n > 1 && options.auto) {
      stillAt = performance.now() - stillDone
      timer = setTimeout(() => step(1), STILL - stillDone)
    }
    song?.play().catch(() => {})
    paint()
  }
  function step (d) {
    if (n < 2) return
    const old = build(at)
    at = (at + d + n) % n; stillDone = 0
    const s = build(at)
    if (s.video) s.video.currentTime = 0
    glide(old.pane, s.pane, d, 'X')
    build((at + 1) % n); build((at - 1 + n) % n)
    setTimeout(() => { for (const k of [...slides.keys()]) if (!near(k)) drop(k) }, GLIDE + 40)
    run()
    if (active) openers(i)
  }
  function toggle () {
    if (!album) { const v = slides.get(at)?.video; if (v) v.paused ? v.play() : v.pause(); return }
    if (playing) stillDone = Math.min(STILL - 200, performance.now() - stillAt)
    playing = !playing; run()
  }

  // 图集自己的控制条：分段进度、暂停、音量
  let bar; let segments = []; let playButton; let muteButton; let range
  if (album) {
    const moving = i.slides.some(s => s[1] !== null)
    segments = n > 1 ? i.slides.map(() => el('i', {}, el('b'))) : []
    playButton = el('button', { onclick: toggle, ariaLabel: '播放或暂停' })
    muteButton = el('button', { ariaLabel: '静音', onclick: () => { sound.muted = !sound.muted; volume() } })
    range = el('input', { type: 'range', min: 0, max: 1, step: 0.02, ariaLabel: '音量', oninput: () => { sound.value = +range.value; sound.muted = false; volume() } })
    bar = el('div', { className: 'bar' }, el('div', { className: 'segments' }, ...segments),
      el('div', { className: 'row' }, el('div', {}, n > 1 || moving || i.music ? playButton : '', i.music ? el('span', { textContent: '♪ ' + (i.song?.title || 'BGM') }) : ''), el('div', {}, ...(i.music || moving ? [muteButton, range] : []))))
    root.append(bar)
    strip.onclick = e => { if (!e.target.closest('button')) toggle() }
    if (n > 1) root.append(el('button', { className: 'arrow left', textContent: '‹', ariaLabel: '上一张', onclick: () => step(-1) }), el('button', { className: 'arrow right', textContent: '›', ariaLabel: '下一张', onclick: () => step(1) }))
  } else if (n > 1) root.append(el('button', { className: 'arrow left', textContent: '‹', ariaLabel: '上一段', onclick: () => step(-1) }), el('button', { className: 'arrow right', textContent: '›', ariaLabel: '下一段', onclick: () => step(1) }))
  function volume () {
    if (song) setSound(song)
    const v = slides.get(at)?.video; if (v) { v.volume = sound.value; v.muted = !!song || sound.muted }
    remember('sound', sound); paint()
  }
  function paint () {
    if (!bar) return
    playButton.textContent = playing ? '暂停' : '播放'
    muteButton.textContent = sound.muted ? '已静音' : '静音'; range.value = sound.muted ? 0 : sound.value
    root.classList.toggle('paused', !playing)
  }
  function tick () {
    const v = slides.get(at)?.video
    const part = v ? v.currentTime / v.duration || 0 : !options.auto ? 1 : (playing ? performance.now() - stillAt : stillDone) / STILL
    segments.forEach((s, k) => { s.firstChild.style.transform = `scaleX(${k < at ? 1 : k > at ? 0 : Math.min(1, part)})` })
    raf = requestAnimationFrame(tick)
  }

  build(0).pane.style.visibility = ''
  return {
    root, step, toggle, many: n > 1, slide: () => i.slides[at],
    start () {
      active = true; playing = true; stillDone = 0
      if (i.music && !song) { song = new Audio(music(i)); song.loop = true; setSound(song) }
      if (n > 1) { build((at + 1) % n); build((at - 1 + n) % n) }
      cancelAnimationFrame(raf); if (segments.length) tick()
      run()
    },
    stop () { active = false; cancelAnimationFrame(raf); run() },
    destroy () { active = false; clearTimeout(timer); cancelAnimationFrame(raf); if (song) { release(song); song = null } for (const k of [...slides.keys()]) drop(k); root.remove() }
  }
}

function panel (index) {
  const i = view[index]
  if (!i) return null
  if (!panels.has(i.id)) { const p = makePanel(i); panels.set(i.id, p); $('stage').append(p.root) }
  return panels.get(i.id)
}
let tidyTimer
function tidy () {
  clearTimeout(tidyTimer)
  tidyTimer = setTimeout(() => {
    const keep = new Set([current - 1, current, current + 1].map(k => view[k]?.id))
    for (const [id, p] of panels) if (!keep.has(id)) { p.destroy(); panels.delete(id) }
    panel(current + 1); panel(current - 1)
  }, GLIDE + 40)
}
/** 按住方向键连翻时，马上清掉已经离得远的。 */
function trim () {
  const keep = new Set([-2, -1, 0, 1, 2].map(d => view[current + d]?.id))
  for (const [id, p] of panels) if (!keep.has(id)) { p.destroy(); panels.delete(id) }
}
function go (index, d) {
  const old = current >= 0 ? panels.get(view[current]?.id) : null
  current = index
  const next = panel(index)
  if (old && old !== next) old.stop()
  glide(old?.root, next.root, d, 'Y'); next.start(); info(); trim(); tidy()
}
function open (index) { if (!view[index]) return; $('viewer').hidden = false; go(index, 0) }
function closeAll () { clearTimeout(tidyTimer); for (const p of panels.values()) p.destroy(); panels.clear() }
function close () {
  closeAll(); $('viewer').hidden = true
  while (shown <= current && shown < view.length) more()
  $('wall').children[current]?.scrollIntoView({ block: 'nearest' }); current = -1
}
function turn (d) { if (view[current + d]) go(current + d, d) }
const here = () => panels.get(view[current]?.id)

const b = (textContent, onclick, more = {}) => el('button', { textContent, onclick, ...more })
/** 按正在看的这一页是图片还是视频给出对应的按钮；实况两样都有。 */
function openers (i) {
  const [picture, video] = here()?.slide?.() || [null, null]
  const open = (text, index) => b(text, () => call('openItem', i.id, index))
  $('openers').replaceChildren(...[
    i.type === 'text' && open(OPEN.text, 0),
    picture !== null && open(OPEN.image, picture),
    video !== null && open(picture === null ? OPEN.video : '用默认播放器打开实况', video)].filter(Boolean))
}
/** 只写这个作品真正用得上的操作。 */
function keys (i) {
  const many = i.slides.length > 1; const moving = i.type === 'video' || many || i.music || i.slides.some(s => s[1] !== null)
  const name = i.dynamic ? '动态' : '作品'
  return [i.type === 'text' ? `滚轮看完后会换到下一条，↑↓ 直接换` : `滚轮或 ↑↓ 换${name}`, many && (i.type === 'images' ? '←→ 换图片' : '←→ 换分段'), i.type !== 'text' && moving && '空格暂停', 'Esc 关闭'].filter(Boolean).join('，')
}

function info () {
  const i = view[current]
  const check = (key, text) => { const n = el('input', { type: 'checkbox', checked: options[key], onchange: () => { options[key] = n.checked; remember('viewer', options); const at = current; closeAll(); current = -1; go(at, 0) } }); return el('label', { className: 'check' }, n, text) }
  const stats = Object.entries(STATS).filter(([k]) => i.stats?.[k] != null)
  const lives = i.slides.filter(s => s[0] !== null && s[1] !== null).length
  $('info').replaceChildren(...[
    el('div', { className: 'row' }, el('small', { textContent: `${current + 1} / ${view.length}` }), b('关闭', close, { id: 'closeView' })),
    i.dynamic && i.type !== 'text' && i.text ? el('p', { className: 'say', textContent: i.text }) : el('h3', { textContent: i.type === 'text' ? '文字动态' : i.title || '无标题' }),
    el('p', { textContent: [i.author, NAMES[i.platform], day(i.time)].filter(Boolean).join(' · ') }),
    stats.length && el('div', { className: 'stats' }, ...stats.map(([k, name]) => el('div', { title: i.stats[k].toLocaleString('zh-CN') }, el('b', { textContent: big(i.stats[k]) }), el('small', { textContent: name })))),
    stats.length && el('small', { textContent: `${day(i.stats.at)} 读取` }),
    el('p', { textContent: [i.quality && i.quality + (i.original === false ? '（非原画）' : ''), lives && `${lives} 张实况`, size(i.size)].filter(Boolean).join(' · ') }),
    i.music && el('p', { textContent: `♪ ${[i.song?.title, i.song?.author].filter(Boolean).join(' - ') || 'BGM'}` }),
    lives && check('live', '实况图播放视频'), i.type === 'images' && i.slides.length > 1 && check('auto', '自动翻页'),
    b(i.favorite ? '♥ 已收藏' : '♡ 收藏', async e => { const button = e.target; await call('favorite', i.id, !i.favorite); i.favorite = !i.favorite; button.textContent = i.favorite ? '♥ 已收藏' : '♡ 收藏'; redraw(i) }),
    b('打开所在文件夹', () => call('revealItem', i.id)), el('div', { id: 'openers' }),
    i.platform !== 'local' && b(`去${NAMES[i.platform]}看原网页和评论`, () => call('openPage', i.id)),
    b('移到回收站', () => remove(i), { className: 'danger' }),
    el('div', { className: 'row' }, b(i.dynamic ? '↑ 上一条' : '↑ 上一个', () => turn(-1), { disabled: !current }), b(i.dynamic ? '↓ 下一条' : '↓ 下一个', () => turn(1), { disabled: current >= view.length - 1 })),
    el('small', { textContent: keys(i) })].filter(Boolean))
  openers(i)
}
function redraw (i) { const old = $('wall').children[view.indexOf(i)]; if (old) old.replaceWith(card(i)) }
async function remove (i) {
  // 正在播放的文件会被占用，先放开
  const at = view.indexOf(i); closeAll(); current = -1
  if (!await call('trashItem', i.id)) return go(at, 0)
  items = items.filter(x => x !== i)
  view.splice(at, 1)
  if (at < shown) { $('wall').children[at]?.remove(); shown-- }
  if (!view.length) return close()
  go(Math.min(at, view.length - 1), 0)
}

document.addEventListener('keydown', e => {
  if ($('viewer').hidden || !here()) return
  if (e.target.type === 'range' && e.key.startsWith('Arrow')) return
  if (e.key === 'Escape') close()
  else if (e.key === 'ArrowDown') turn(1)
  else if (e.key === 'ArrowUp') turn(-1)
  else if (e.key === 'ArrowRight' && here().many) here().step(1)
  else if (e.key === 'ArrowLeft' && here().many) here().step(-1)
  else if (e.key === ' ' && !e.target.closest('button, input')) here().toggle()
  else return
  e.preventDefault(); e.stopPropagation()
}, true)
let wheelAt = 0
$('stage').addEventListener('wheel', e => {
  // 长文字先滚动自己，到头了再换下一条
  const page = e.target.closest('.page')
  if (page && (e.deltaY > 0 ? page.scrollTop + page.clientHeight < page.scrollHeight - 2 : page.scrollTop > 0)) { wheelAt = Date.now(); return }
  e.preventDefault()
  if (Math.abs(e.deltaY) < 20 || Date.now() - wheelAt < GLIDE + 60) return
  wheelAt = Date.now(); turn(Math.sign(e.deltaY))
}, { passive: false })

$('refreshStats').onclick = () => { $('refreshStats').disabled = true; $('refreshStats').textContent = '正在读取…'; call('refresh') }
on('refresh', d => {
  $('refreshStats').textContent = d.finished ? '更新数据和 BGM' : `已更新 ${d.updated} 个…`
  $('refreshStats').disabled = !d.finished
  if (!d.finished) return
  toast(`更新了 ${d.updated} 个作品的数据` + (d.music ? `，正在补 ${d.music} 个 BGM` : '') + (d.problems.length ? `。${d.problems.join('；')}` : ''))
  if (!d.music) refill()
})
on('music', d => {
  $('libSum').textContent = d.left ? `正在补 BGM，还剩 ${d.left} 个` : `补好了 ${d.added} 个 BGM` + (d.failed ? `，${d.failed} 个没有下到` : '')
  if (!d.left) setTimeout(refill, 1500)
})
/** 正在看的时候不打断，等关掉后再刷新列表。 */
function refill () { stale = true; if (!$('library').hidden && $('viewer').hidden) scan() }

$('rescan').onclick = scan
$('addFolder').onclick = async () => {
  const s = await call('settings'); const dir = await call('chooseFolder', s.root)
  if (!dir) return
  if (!s.libraryFolders.includes(dir)) await call('saveSettings', { libraryFolders: [...s.libraryFolders, dir] })
  scan()
}
let doneCount
on('tasks', t => { const n = t.counts.done || 0; if (doneCount !== undefined && n !== doneCount) stale = true; doneCount = n })
document.addEventListener('browse', e => {
  Object.assign(f, { text: '', kind: '', type: '', only: '' }, e.detail)
  const ready = loaded && !stale
  show('library')
  if (ready) { controls(); apply() }
})
document.addEventListener('page', e => { if (e.detail === 'library' && (stale || !loaded)) scan() })
on('moving', d => { if (d.finished) stale = true })
}

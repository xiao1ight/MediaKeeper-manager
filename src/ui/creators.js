{
const TABS = { bilibili: [['dynamics', '动态'], ['videos', '投稿']] }
let list = []; let open = null // 正在看的博主：{ platform, id, section }
const same = (a, b) => !!a && !!b && a.platform === b.platform && a.id === b.id
const keyOf = o => ['creator', o.platform, o.id, o.section || ''].join('|')
const works = picker({ root: 'creatorWorks', bar: 'creatorBar', picked: 'creatorPicked', go: 'creatorGo' }, { detail: true, owns: key => key.startsWith('creator|'), changed: () => tabs() })
const button = (textContent, onclick, more) => el('button', { textContent, onclick, ...more })
const face = c => { const img = el('img', { src: c.avatar || '', alt: '', onerror: () => img.remove() }); return el('div', { className: 'face' }, el('span', { textContent: (c.name || '?')[0] }), img) }
const about = c => [PLATFORM[c.platform], `已下载 ${c.done}`, c.checking ? '正在检查…' : c.checkedAt ? '上次检查 ' + new Date(c.checkedAt).toLocaleString('zh-CN', { hour12: false }) : '还没检查过', c.message].filter(Boolean).join(' · ')
const actions = c => [
  button('检查更新', () => call('check', c.platform, c.id, false), { disabled: c.checking, title: '只下载新发布的' }),
  button('查缺补漏', () => call('check', c.platform, c.id, true), { disabled: c.checking, title: '对比全部作品，把没下过的都补上' }),
  button('取消收藏', () => call('removeCreator', c.platform, c.id), { disabled: c.checking })]

function draw (next) {
  if (!next) return
  list = next
  $('checkAll').disabled = !list.length || list.some(c => c.checking)
  $('creatorList').replaceChildren(...list.map(c => el('div', { className: 'task creator', onclick: e => { if (!e.target.closest('button:not(.name)')) enter(c) } }, face(c),
    el('div', { className: 'grow' }, button(c.name, null, { className: 'name' }), el('small', { textContent: about(c) })), ...actions(c))))
  if (!list.length) $('creatorList').append(el('p', { className: 'empty', textContent: '还没有收藏博主。在“下载”页读取博主主页后，点“收藏博主”。' }))
  if (open) list.some(c => same(c, open)) ? hero() : back()
}

function hero () {
  const c = list.find(c => same(c, open))
  $('creatorHero').replaceChildren(el('div', { className: 'task creator' }, face(c), el('div', { className: 'grow' }, el('h2', { textContent: c.name }), el('small', { textContent: about(c) }))),
    el('div', { className: 'heroActs' }, button('打开网页主页', () => call('openHome', c.platform, c.id, open.section), { className: 'main' }),
      button('看已下载的', () => document.dispatchEvent(new CustomEvent('browse', { detail: { platform: c.platform, author: c.name } })), { disabled: !c.done }), ...actions(c)))
}

function tabs () {
  if (!open) return
  const g = works.groups.get(keyOf(open))
  const names = TABS[open.platform] || []
  $('creatorTabs').replaceChildren(el('div', {}, ...names.map(([section, name]) => button(name, () => tab(section), { className: open.section === section ? 'on' : '', ariaPressed: String(open.section === section) }))),
    g && !g.done ? button('停止读取', () => { call('stopCreator', g.key); works.stop(g, '已停止，只显示读到的部分。') }) : button('重新读取', read))
}
const read = () => call('readCreator', open.platform, open.id, open.section)
function tab (section) {
  open.section = section
  if (section) try { localStorage.setItem('creatorTab', section) } catch {}
  const g = works.groups.get(keyOf(open))
  works.show(keyOf(open)); hero(); tabs()
  // 这次打开软件后读过的直接用，只更新下载状态
  if (g) works.refresh(g); else read()
}
function enter (c) {
  leave(c)
  open = { platform: c.platform, id: c.id }
  $('creatorHome').hidden = true; $('creatorPage').hidden = false; document.querySelector('main').scrollTop = 0
  const names = TABS[c.platform]
  let last; try { last = localStorage.getItem('creatorTab') } catch {}
  tab(names ? (names.find(([s]) => s === last) || names[0])[0] : undefined)
}
/** 换一个博主时，不再继续读上一个没读完的。 */
function leave (next) {
  for (const [key, g] of works.groups) if (!g.done && !key.startsWith(`creator|${next.platform}|${next.id}|`)) { call('stopCreator', key); g.node.remove(); works.groups.delete(key) }
}
function back () { open = null; works.show(null); $('creatorPage').hidden = true; $('creatorHome').hidden = false }

on('creators', draw); call('creators').then(draw)
$('checkAll').onclick = () => call('checkAll', false)
$('creatorBack').onclick = back

// 下载有进展时更新“等待中 / 已下载”
let seen; let timer
const update = () => { const g = open && !$('creators').hidden && works.groups.get(keyOf(open)); if (g) works.refresh(g) }
on('tasks', t => { const now = [t.counts.done, t.counts.failed, t.counts.queued].join(); if (now === seen) return; seen = now; timer ??= setTimeout(() => { timer = null; update() }, 2000) })
document.addEventListener('page', e => { if (e.detail === 'creators') { call('creators').then(draw); update() } })
}

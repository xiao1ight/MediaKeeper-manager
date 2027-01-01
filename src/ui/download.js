{
/** 一处可以挑选作品的列表。“下载”页和博主详情页各有一个。 */
const pickers = []
function picker (ids, more) {
  const p = { groups: new Map(), root: $(ids.root), bar: $(ids.bar), picked: $(ids.picked), go: $(ids.go), ...more }
  p.go.onclick = () => queue(p)
  p.reset = () => { p.groups.clear(); p.root.replaceChildren(); updateBar(p) }
  /** 只显示其中一组。 */
  p.show = key => { p.current = key; for (const g of p.groups.values()) g.node.hidden = g.key !== key; updateBar(p) }
  p.stop = (g, note) => { if (!g || g.done) return; g.done = true; g.stopped = true; g.note = note; head(g); p.changed?.() }
  p.refresh = async g => {
    const now = await call('states', g.key)
    for (const w of now ? g.works : []) if (now[w.id] && now[w.id] !== w.state) { w.state = now[w.id]; if (!canPick(w)) g.picked.delete(w.id); redraw(g, w) }
    head(g); updateBar(p)
  }
  pickers.push(p); return p
}
globalThis.picker = picker
const visible = p => [...p.groups.values()].filter(g => !g.node.hidden)
const redraw = (g, w) => { const old = g.cards.get(w.id); const hidden = old.hidden; const next = card(g, w); next.hidden = hidden; old.replaceWith(next) }

const STATE = { done: '已下载', gone: '下过，文件不在了', queued: '等待中', running: '下载中', failed: '失败过', ask: '等你决定', skipped: '没原画，已跳过' }
const main = picker({ root: 'groups', bar: 'bar', picked: 'picked', go: 'go' }, { owns: key => !key.startsWith('creator|') })
const canPick = w => ['new', 'failed', 'gone', 'skipped'].includes(w.state)

$('read').onclick = async () => {
  const text = $('links').value.trim()
  if (!text) return toast('先粘贴链接')
  main.reset()
  $('readMsg').textContent = '正在识别链接…'; busy(true)
  const r = await call('read', text)
  if (!r) return busy(false)
  $('readMsg').textContent = r.bad.map(b => `${b.error}：${b.raw.slice(0, 60)}`).join('\n') || (r.count ? '' : '没有找到链接')
  if (!r.count) busy(false)
}
$('stop').onclick = () => { call('stopRead'); busy(false); for (const g of main.groups.values()) main.stop(g, '已停止，只显示读到的部分') }
const busy = on => { $('read').disabled = on; $('stop').hidden = !on }

on('list', d => {
  if (d.finished) return busy(false)
  const p = pickers.find(p => p.owns(d.key))
  let g = p?.groups.get(d.key)
  if (d.start && p && (!g || p.detail)) {
    g?.node.remove()
    g = { p, key: d.key, platform: d.platform, kind: d.kind, section: d.section, works: [], cards: new Map(), picked: new Set(), filter: { state: p.detail ? 'all' : 'new', type: 'all', from: '', to: '', limit: '', sort: 'new' } }
    g.head = el('div', { className: 'ghead' }); g.grid = el('div', { className: 'grid' + (p.detail && d.platform === 'bilibili' ? d.section === 'dynamics' ? ' posts' : ' wide' : '') })
    g.node = el('section', { className: 'group', hidden: !!p.detail && p.current !== d.key }, g.head, g.grid)
    p.groups.set(d.key, g); p.root.append(g.node)
  }
  if (!g || g.stopped) return
  if (d.creator) g.creator = d.creator
  if (d.total) g.total = d.total
  if (d.message) g.note = d.message
  if (d.error) g.error = (g.error ? g.error + '；' : '') + d.error
  if (d.done) { g.done = true; g.note = ''; g.complete = !g.error }
  if (d.works) for (const w of d.works) { g.works.push(w); if (!p.detail && !g.touched && canPick(w) && matches(g, w)) g.picked.add(w.id); g.grid.append(card(g, w)); g.cards.get(w.id).hidden = !matches(g, w) }
  if (d.done && g.works.length) applyFilter(g, true)
  head(g); updateBar(p); if (d.done || d.start) p.changed?.()
})

function matches (g, w) {
  const f = g.filter
  if (f.state === 'new' && !['new', 'failed'].includes(w.state)) return false
  if (f.state === 'gone' && w.state !== 'gone') return false
  if (f.type === 'own' ? w.coop : f.type === 'dynamic' ? !w.dynamic : f.type === 'nodynamic' ? w.dynamic : f.type !== 'all' && w.type !== f.type) return false
  if (f.from && day(w.time) < f.from) return false
  if (f.to && day(w.time) > f.to) return false
  return true
}
/** 筛选同时决定显示和勾选，所见即所下。读完时的整理和详情页只保留用户自己勾的。 */
function applyFilter (g, tidy = false) {
  let left = g.filter.limit ? +g.filter.limit : Infinity
  const keep = g.p.detail || (tidy && g.touched) ? new Set(g.picked) : null
  g.picked.clear()
  const key = g.filter.sort
  const sorted = [...g.works].sort((a, b) => key === 'new' ? b.time - a.time : key === 'old' ? a.time - b.time : (b.stats?.[key] ?? -1) - (a.stats?.[key] ?? -1))
  g.grid.append(...sorted.map(w => g.cards.get(w.id)))
  for (const w of sorted) {
    const fits = matches(g, w) && left > 0
    if (fits) left--
    g.cards.get(w.id).hidden = !fits
    if (fits && canPick(w) && (!keep || keep.has(w.id))) g.picked.add(w.id)
  }
  sync(g)
}
function sync (g) {
  for (const [id, node] of g.cards) { const box = node.querySelector('input'); if (box) box.checked = g.picked.has(id) }
  head(g); updateBar(g.p)
}

function card (g, w) {
  const usable = canPick(w)
  const img = w.type === 'text' ? el('p', { className: 'say', textContent: w.text }) : el('img', { loading: 'lazy', alt: '', src: w.cover || '', onerror: () => img.remove() })
  const box = usable && el('input', { type: 'checkbox', checked: g.picked.has(w.id), onchange: () => { g.touched = true; g.picked[box.checked ? 'add' : 'delete'](w.id); head(g); updateBar(g.p) } })
  const node = el('label', { className: 'card' + (usable ? '' : ' off'), title: w.text || w.title },
    el('div', { className: 'cover' }, img, box, w.state !== 'new' && el('em', { textContent: STATE[w.state] }),
      el('i', { textContent: w.type === 'text' ? '文字' : w.type === 'images' ? (w.count > 1 ? `图集 ${w.count}` : '图片') : w.duration ? `${Math.floor(w.duration / 60)}:${String(Math.round(w.duration % 60)).padStart(2, '0')}` : '视频' })),
    !(g.section === 'dynamics' && w.type === 'text') && el('span', { textContent: (g.section === 'dynamics' && w.text) || w.title || '无标题' }), !g.section && w.dynamic && el('small', { textContent: '动态' }), w.coop && el('small', { textContent: '合作 · ' + w.coop }), el('small', { textContent: day(w.time) + (w.stats?.like != null ? ` · ♥ ${big(w.stats.like)}` : w.stats?.play != null ? ` · ▶ ${big(w.stats.play)}` : '') }),
    g.p.detail && el('button', { className: 'link', textContent: w.dynamic ? '原网页和评论' : '打开原网页', onclick: e => { e.preventDefault(); call('openWork', g.key, w.id) } }))
  g.cards.set(w.id, node)
  return node
}

function head (g) {
  const known = g.works.filter(w => w.state === 'done').length
  const coop = g.works.filter(w => w.coop).length
  const posts = g.kind === 'user' ? g.works.filter(w => w.dynamic).length : 0
  const own = g.works.length - coop - posts
  const text = [!g.p.detail && PLATFORM[g.platform], g.section === 'dynamics' ? `读到 ${posts} 条动态` : `读到 ${own}${g.total && g.kind === 'user' ? ' / ' + g.total : ''} 个`, coop && `另有 ${coop} 个合作作品`, !g.section && posts && `另有 ${posts} 条动态`, known && `已下载 ${known}`, !g.done && g.kind === 'user' && !g.error && '读取中…'].filter(Boolean).join(' · ')
  const field = (name, node) => el('label', {}, name, node)
  const select = (key, options) => { const s = el('select', { onchange: () => { g.filter[key] = s.value; applyFilter(g) } }, ...options.map(([v, t]) => el('option', { value: v, textContent: t, selected: g.filter[key] === v }))); return s }
  const input = (key, type, extra) => { const i = el('input', { type, value: g.filter[key], ...extra, onchange: () => { g.filter[key] = i.value; applyFilter(g) } }); return i }
  if (g.head.contains(document.activeElement) && ['INPUT', 'SELECT'].includes(document.activeElement.tagName) && !g.done) return
  g.head.replaceChildren(...[
    g.p.detail ? el('p', { className: 'sum', textContent: text }) : el('div', { className: 'row' }, el('div', {}, el('h3', { textContent: g.creator?.name || (g.kind === 'user' ? '正在读取博主…' : `${PLATFORM[g.platform]}作品`) }), el('p', { textContent: text })),
      g.creator && el('button', { textContent: g.creator.saved ? '已收藏' : '收藏博主', disabled: g.creator.saved, onclick: async () => { await call('saveCreator', g.creator); g.creator.saved = true; head(g) } })),
    g.note && el('p', { className: 'note', textContent: g.note }),
    g.complete && g.total > own && el('p', { className: 'note', textContent: `主页写着 ${g.total} 个，${PLATFORM[g.platform]}实际只给出 ${own} 个。列表已经读到底，少的 ${g.total - own} 个可能是已隐藏、限制可见或刚删除的作品。` }), g.error && el('p', { className: 'note bad', textContent: g.error }),
    g.works.length > 1 && el('div', { className: 'filters' },
      field('显示', select('state', [['new', '没下过的'], ['all', '全部'], ['gone', '文件不在了的']])), field('类型', select('type', [['all', '全部'], ...[['video', '视频'], ['images', '图片和图集']].filter(([t]) => t === g.filter.type || g.works.some(w => w.type === t)), ...(coop ? [['own', '不含合作']] : []), ...(g.section === 'dynamics' ? [['text', '文字']] : posts ? [['text', '文字'], ['dynamic', '只看动态'], ['nodynamic', '不含动态']] : [])])),
      field('从', input('from', 'date')), field('到', input('to', 'date')), field('排序', select('sort', [['new', '最新'], ['old', '最早'], ...['play', 'like', 'comment', 'collect'].filter(k => g.works.some(w => w.stats?.[k] != null)).map(k => [k, STATS[k] + '最多'])])), field('前几个', input('limit', 'number', { min: 1, placeholder: '不限' })),
      el('button', { textContent: '全选', onclick: () => { g.touched = true; for (const w of g.works) if (canPick(w) && !g.cards.get(w.id).hidden) g.picked.add(w.id); sync(g) } }),
      el('button', { textContent: '全不选', onclick: () => { g.touched = true; g.picked.clear(); sync(g) } }))
  ].filter(Boolean))
}
const unit = p => visible(p)[0]?.section === 'dynamics' ? '条' : '个'
function updateBar (p) {
  const n = visible(p).reduce((s, g) => s + g.picked.size, 0)
  p.bar.hidden = !visible(p).length; p.picked.textContent = `已选 ${n} ${unit(p)}`; p.go.disabled = !n
}
async function queue (p) {
  const list = visible(p)
  const n = await call('queue', list.flatMap(g => [...g.picked].map(id => ({ platform: g.platform, id, key: g.key }))))
  if (n === undefined) return
  for (const g of list) {
    for (const w of g.works) if (g.picked.has(w.id)) { w.state = 'queued'; redraw(g, w) }
    g.picked.clear(); head(g)
  }
  updateBar(p); toast(`已加入 ${n} ${unit(p) === '条' ? '条动态' : '个作品'}` + (p.detail ? '，可以在“任务”里看进度' : '')); if (!p.detail) show('tasks')
}
}

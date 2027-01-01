{
let s
const save = async patch => { const r = await call('saveSettings', patch); if (r) Object.assign(s, r); draw() }
const field = (name, help, ...nodes) => el('div', { className: 'field' }, el('div', {}, el('strong', { textContent: name }), help && el('p', { textContent: help })), el('div', { className: 'ctl' }, ...nodes))
const select = (key, options) => { const n = el('select', { ariaLabel: key, onchange: () => save({ [key]: typeof options[0][0] === 'number' ? +n.value : n.value }) }, ...options.map(([v, t]) => el('option', { value: v, textContent: t, selected: s[key] === v }))); return n }
const toggle = (key, text) => { const n = el('input', { type: 'checkbox', checked: s[key], onchange: () => save({ [key]: n.checked }) }); return el('label', { className: 'check' }, n, text) }
const folder = (value, pick, clear) => [el('code', { textContent: value || '跟随默认位置' }), el('button', { textContent: '选择…', onclick: async () => { const dir = await call('chooseFolder', value || s.root); if (dir) pick(dir) } }), clear && value && el('button', { textContent: '恢复默认', onclick: clear })]

const move = el('code')
let about = {}
call('about').then(a => { about = a || {}; if (s) draw() })
async function countMove () { const r = await call('pendingMove'); if (r) move.textContent = r.count ? `${r.count} 个作品还在旧位置，约 ${size(r.size)}` : '都在当前位置' }
async function moveFiles () { const r = await call('moveFiles'); if (r) toast(`搬好了 ${r.moved} 个作品` + (r.skipped ? `，${r.skipped} 个因为新位置有同名文件没搬` : '')); countMove() }
on('moving', d => { if (!d.finished) move.textContent = `正在搬 ${d.done} / ${d.total}` })
document.addEventListener('page', async e => { if (e.detail === 'settings' && s) { const r = await call('settings'); if (r) { s = r; draw() } } })

function draw () {
  countMove()
  const name = el('input', { type: 'text', value: s.template, ariaLabel: '文件命名', maxLength: 120 })
  const sample = el('p', { className: 'sample' })
  const preview = async () => { const r = await call('preview', name.value); if (!r) return; sample.textContent = r.error || '效果：' + r.name + '.mp4（图片和文字也按这个命名）'; sample.classList.toggle('bad', !!r.error); return !r.error }
  name.oninput = preview; name.onchange = async () => { if (await preview()) save({ template: name.value }) }
  preview()
  const root = (id) => folder(s.roots[id], dir => save({ roots: { ...s.roots, [id]: dir } }), () => save({ roots: { ...s.roots, [id]: '' } }))
  $('form').replaceChildren(
    el('h3', { textContent: '保存位置' }),
    field('默认位置', '每个平台会各建一个文件夹', ...folder(s.root, dir => save({ root: dir }))),
    ...Object.entries(PLATFORM).map(([id, n]) => field(n, '', ...root(id))),
    field('博主文件夹', '', toggle('byAuthor', '每个博主一个文件夹')),
    field('已下载的文件', '改了位置或博主文件夹后，可以把以前下载的一起搬过去', move, el('button', { textContent: '搬到新位置…', onclick: moveFiles })),
    el('h3', { textContent: '本地库' }),
    field('其他文件夹', '里面的视频和图片也会出现在本地库，原文件不会被改动', el('div', { className: 'stack folders' }, ...s.libraryFolders.map(dir => el('div', {}, el('code', { textContent: dir }), el('button', { textContent: '移除', onclick: () => save({ libraryFolders: s.libraryFolders.filter(d => d !== dir) }) }))),
      el('button', { textContent: '添加文件夹…', onclick: async () => { const dir = await call('chooseFolder', s.root); if (dir && !s.libraryFolders.includes(dir)) save({ libraryFolders: [...s.libraryFolders, dir] }) } }))),
    el('h3', { textContent: '命名和文件' }),
    field('文件命名', '点下面的词可以插入', el('div', { className: 'stack' }, name, el('div', { className: 'chips' }, ...s.tokens.map(t => el('button', { textContent: t, onclick: () => { const at = name.selectionStart ?? name.value.length; name.setRangeText(`{${t}}`, at, name.selectionEnd ?? at, 'end'); name.focus(); preview().then(ok => { if (ok) save({ template: name.value }) }) } }))), sample)),
    field('图集', '只有一张图时不建文件夹；关掉后，图片和视频放在一起', toggle('imageFolder', '每个图集单独一个文件夹')),
    field('封面', '和视频同名，放在旁边', toggle('cover', '下载视频封面')),
    field('图集音乐', '目前只有抖音提供，和图片放在一起', toggle('music', '下载图集的 BGM')),
    field('B站动态', '文字、图片、实况和动态视频，不含评论；随投稿一起发的会跳过', toggle('dynamics', '读取博主时包括动态')),
    el('h3', { textContent: '画质和下载' }),
    field('没有原画时', '抖音老视频常见，小红书偶尔', select('noOriginal', [['best', '下载最高画质，并标明非原画'], ['skip', '跳过不下'], ['ask', '合并成一次提醒，由我决定']])),
    field('下载顺序', '抖音原画大约只留三个月', select('order', [['smart', '快没原画的先下，其他从旧到新'], ['old', '从旧到新'], ['new', '从新到旧']])),
    field('同时下载', '太多容易被平台限制', select('concurrency', [1, 2, 3, 4, 5].map(n => [n, `${n} 个`]))),
    field('自动检查更新', '软件开着时才会检查收藏的博主', select('checkHours', [[0, '不自动检查'], [3, '每 3 小时'], [6, '每 6 小时'], [12, '每 12 小时'], [24, '每天']])),
    el('h3', { textContent: '下载记录' }),
    field('找回记录', '换电脑或重装后，从以前的下载文件夹找回，避免重复下载', el('button', { textContent: '选择文件夹…', onclick: async () => { const n = await call('restore'); if (n != null) toast(n ? `找回了 ${n} 条记录` : '没有找到新的记录') } })),
    el('h3', { textContent: '关于' }),
    field(`MediaKeeper ${about.version || ''}`, '新版本发布在 GitHub，更新时保留 data 文件夹即可', el('button', { textContent: '查看新版本', onclick: () => call('openProject') })))
}
call('settings').then(r => { s = r; draw() })
}

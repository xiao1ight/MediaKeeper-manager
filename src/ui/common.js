const $ = id => document.getElementById(id)
const PLATFORM = { bilibili: 'B站', douyin: '抖音', xiaohongshu: '小红书' }
const el = (tag, props = {}, ...children) => {
  const { data, ...rest } = props
  const node = Object.assign(document.createElement(tag), rest)
  if (data) Object.assign(node.dataset, data)
  node.append(...children.filter(c => c != null && c !== false))
  return node
}
const day = t => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }
const big = n => n >= 1e8 ? +(n / 1e8).toFixed(1) + '亿' : n >= 1e4 ? +(n / 1e4).toFixed(1) + '万' : String(n)
const STATS = { play: '播放', like: '点赞', comment: '评论', collect: '收藏', share: '分享', coin: '投币', danmaku: '弹幕' }
const size = n => n > 1e9 ? (n / 1073741824).toFixed(2) + ' GB' : n > 1e6 ? (n / 1048576).toFixed(1) + ' MB' : Math.round(n / 1024) + ' KB'

let toastTimer
function toast (text) {
  $('toast').textContent = text; $('toast').hidden = false
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { $('toast').hidden = true }, 5000)
}
/** 调用主程序；出错时提示并返回 undefined。 */
async function call (name, ...args) {
  const r = await api.call(name, ...args)
  if (r.error) { toast(r.error); return undefined }
  return r.value
}
const listeners = {}
const on = (channel, fn) => { (listeners[channel] ??= []).push(fn) }
api.on((channel, data) => listeners[channel]?.forEach(fn => fn(data)))
on('problem', toast)

function show (page) {
  for (const s of document.querySelectorAll('main > section')) s.hidden = s.id !== page
  for (const b of document.querySelectorAll('nav button')) { b.classList.toggle('on', b.dataset.page === page); b.toggleAttribute('aria-current', b.dataset.page === page) }
  document.dispatchEvent(new CustomEvent('page', { detail: page }))
}
document.querySelector('nav').onclick = e => { const b = e.target.closest('button'); if (b) show(b.dataset.page) }
show('download')

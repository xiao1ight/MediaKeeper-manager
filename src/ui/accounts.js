{
const state = {}

// 每种状态：二维码上的字、说明、按钮
const views = {
  idle: a => ['未登录', `登录后才能读取${a.name}博主的作品，并下载最高画质`, ['login']],
  loading: () => ['正在获取二维码…', '', ['cancel']],
  qr: a => ['', `打开${a.app} App 扫一扫`, ['cancel']],
  scanned: () => ['已扫码', '请在手机上点确认登录', ['cancel']],
  verify: a => ['等待验证', `如果手机上已确认，${a.name}可能还要验证一次身份`, ['verify', 'cancel']],
  blocked: a => ['没拿到二维码', `${a.name}可能要求先做验证，也可能是网络较慢`, ['verify', 'retry', 'cancel']],
  expired: () => ['二维码已过期', '', ['retry', 'cancel']],
  error: a => ['登录失败', a.message, ['retry'], true],
  lost: a => ['登录已失效', `${a.name}让这个账号下线了，请重新扫码`, ['login'], true],
  checking: a => [a.nickname || '已登录', '正在确认登录状态…', ['logout']],
  unknown: a => [a.nickname || '已登录', '暂时没能确认登录状态，下次启动会再检查', ['logout']],
  ok: a => [a.nickname || '已登录', '登录有效，失效时会提醒重新扫码', ['logout']]
}
const actions = {
  login: ['扫码登录', id => call('login', id), true],
  retry: ['重新获取二维码', id => call('login', id), true],
  verify: ['打开验证页面', id => call('verify', id), true],
  logout: ['退出登录', id => call('logout', id)],
  cancel: ['取消', async id => { await call('cancelLogin', id); update({ id, state: 'idle' }) }]
}

function update (data) {
  const a = state[data.id] = { ...state[data.id], ...data }
  const [label, message, buttons, bad] = (views[a.state] || views.idle)(a)
  const done = ['ok', 'checking', 'unknown'].includes(a.state)
  const showQr = a.image && ['qr', 'scanned', 'verify', 'expired'].includes(a.state)
  const box = el('div', { className: `box${showQr && label ? ' dim' : ''}${done ? ' done' : ''}` })
  if (showQr) box.append(el('img', { src: a.image, alt: `${a.name}登录二维码` }))
  if (label) box.append(el('span', { textContent: label }))
  const msg = el('p', { className: 'msg' + (bad ? ' bad' : ''), textContent: message })
  msg.setAttribute('role', 'status')
  a.node.replaceChildren(
    el('h3', { textContent: a.name }), box, msg,
    el('div', { className: 'acts' }, ...buttons.map(key => {
      const [text, run, main] = actions[key]
      return el('button', { textContent: text, className: main ? 'main' : '', onclick: () => run(a.id) })
    }))
  )
}

// 列表到达之前的通知先存着，避免漏掉
let early = []
on('account', data => early ? early.push(data) : update(data))

call('accounts').then(list => {
  for (const a of list) {
    const node = el('article')
    node.dataset.site = a.id
    $('cards').append(node)
    state[a.id] = { ...a, node }
    update({ id: a.id, state: a.loggedIn ? 'checking' : 'idle' })
  }
  const waiting = early
  early = null
  waiting.forEach(update)
})
}

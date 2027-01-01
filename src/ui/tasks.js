{
const button = (textContent, onclick, className = '') => el('button', { textContent, onclick, className })
const line = (w, detail, ...buttons) => el('div', { className: 'task' },
  el('b', { textContent: PLATFORM[w.platform] }), el('div', { className: 'grow' }, el('span', { textContent: w.title || '无标题', title: w.title }), el('small', {}, detail)), ...buttons)
const block = (title, rows, ...buttons) => rows.length ? el('section', { className: 'group' }, el('div', { className: 'row' }, el('h3', { textContent: title }), el('div', {}, ...buttons)), ...rows) : ''

function draw (t) {
  if (!t) return
  const c = k => t.counts[k] || 0
  const left = c('queued') + c('running')
  $('badge').hidden = !(left + c('ask')); $('badge').textContent = left + c('ask')
  $('taskSum').textContent = `剩余 ${left} · 已下载 ${c('done')}` + (c('failed') ? ` · 失败 ${c('failed')}` : '')
  $('pause').textContent = t.paused ? '继续' : '暂停'; $('pause').onclick = () => call('pause', !t.paused)
  $('clear').disabled = !c('queued')
  $('taskNote').hidden = !t.notice && !t.cooling.length
  $('taskNote').replaceChildren(...[t.notice && el('p', { textContent: t.notice }), ...t.cooling.map(c => el('div', { className: 'row' }, el('span', { textContent: c.text }), button(c.rest ? '不休息，继续下' : '现在试一次', () => call('resume', c.platform))))].filter(Boolean))
  const who = w => `${w.author || ''} · ${day(w.time)}`
  const more = (list, n) => n > list.length ? `（显示前 ${list.length} 个）` : ''
  $('taskList').replaceChildren(
    t.ask.length ? el('section', { className: 'group ask' }, el('div', { className: 'row' }, el('div', {}, el('h3', { textContent: `${c('ask')} 个作品没有原画` }), el('p', { textContent: '要下载现在能拿到的最高画质吗？' })),
      el('div', {}, button('跳过不下', () => call('decide', false)), button('下载最高画质', () => call('decide', true), 'main'))), ...t.ask.slice(0, 8).map(w => line(w, `${who(w)} · 最高 ${w.quality}`))) : '',
    block('正在下载', t.running.map(w => {
      const p = el('progress', { max: w.total || 1, value: w.total ? w.received : 0 })
      return line(w, el('span', {}, `${w.step}${w.total ? ` · ${size(w.received)} / ${size(w.total)}` : ''}${w.speed ? ` · ${size(w.speed)}/秒` : ''}`, p), button('取消', () => call('cancelTask', w.platform, w.id)))
    })),
    block(`失败 ${c('failed')}`, t.failed.map(w => line(w, el('span', { className: 'bad', textContent: w.error }), button('重试', () => call('retry', w.platform, w.id)), button('移除', () => call('cancelTask', w.platform, w.id)))), button('全部重试', () => call('retryAll'))),
    block(`等待 ${c('queued')}${more(t.queued, c('queued'))}`, t.queued.map(w => line(w, who(w), button('取消', () => call('cancelTask', w.platform, w.id))))),
    block(`没有原画，已跳过 ${c('skipped')}`, t.skipped.map(w => line(w, `${who(w)} · 最高 ${w.quality}`)), button('都下载最高画质', () => call('takeSkipped'))),
    block(`最近完成${more(t.done, c('done'))}`, t.done.map(w => line(w, el('span', {}, `${who(w)} · `, el('strong', { className: w.original === 1 ? 'good' : w.original === 0 ? 'warn' : '', textContent: w.quality + (w.original === 0 ? '（非原画）' : '') })), button('打开位置', () => call('reveal', w.platform, w.id)))))
  )
  if (!$('taskList').children.length) $('taskList').append(el('p', { className: 'empty', textContent: '还没有任务，去“下载”页粘贴链接，或在“博主”页点进收藏的博主挑作品。' }))
}
on('tasks', draw); call('tasks').then(draw)
$('clear').onclick = () => call('clearQueue')
}

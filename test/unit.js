// 用本地假服务器测试：命名、顺序、续传、去重、没有原画、重名、恢复记录。
const { app } = require('electron')
const fs = require('fs'), path = require('path'), http = require('http'), crypto = require('crypto'), assert = require('assert')
const out = path.join(__dirname, 'out', 'unit'); fs.rmSync(out, { recursive: true, force: true }); fs.mkdirSync(out, { recursive: true })
app.setPath('userData', path.join(out, 'profile'))
const report = path.join(__dirname, 'out', 'unit.txt'); fs.rmSync(report, { force: true })
const say = t => fs.appendFileSync(report, t + '\n')
setTimeout(() => { say('FAIL 超时'); app.exit(1) }, 55000)
const sleep = ms => new Promise(r => setTimeout(r, ms))
const until = async (f, ms = 15000) => { for (const e = Date.now() + ms; Date.now() < e;) { if (f()) return true; await sleep(50) } throw new Error('等不到：' + f) }
app.whenReady().then(async () => {
  const { Store } = require('../src/store'), { Downloader, priority } = require('../src/downloader'), { fileName, validTemplate, clean, sniff } = require('../src/naming')
  const { parseLinks } = require('../src/library'), { parseState } = require('../src/providers/xiaohongshu')
  const media = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), crypto.randomBytes(3_000_000)])
  const jpg = Buffer.concat([Buffer.from([255, 216, 255, 224]), crypto.randomBytes(5000)])
  const mp3 = Buffer.concat([Buffer.from('ID3\x04'), crypto.randomBytes(9000)])
  let cuts = 0; const ranges = []
  const server = http.createServer((q, r) => {
    if (q.url === '/404') { r.writeHead(404); return r.end() }
    if (q.url === '/html') { r.writeHead(200, { 'content-type': 'text/html' }); return r.end('<p>') }
    const body = q.url.startsWith('/img') ? jpg : q.url.startsWith('/bgm') ? mp3 : media
    const from = +(q.headers.range || 'bytes=0-').match(/\d+/)[0]; ranges.push([q.url, from])
    r.writeHead(206, { 'content-type': q.url.startsWith('/img') ? 'image/jpeg' : q.url.startsWith('/bgm') ? 'audio/mpeg' : 'video/mp4', 'content-range': `bytes ${from}-${body.length - 1}/${body.length}`, 'content-length': body.length - from })
    if (q.url === '/cut' && cuts++ < 1) { r.write(body.subarray(from, 1_000_000)); return setTimeout(() => r.destroy(), 200) }
    if (q.url === '/slow') { let p = from; const t = setInterval(() => { if (p >= body.length) { clearInterval(t); return r.end() } r.write(body.subarray(p, p += 150000)) }, 60); r.on('close', () => clearInterval(t)); return }
    r.end(body.subarray(from))
  }).listen(0, '127.0.0.1'); await new Promise(r => server.on('listening', r))
  const U = p => `http://127.0.0.1:${server.address().port}${p}`
  const spec = {}
  const provider = { resolve: async w => { const s = spec[w.id]; if (s.fail) throw new Error('假错误'); return { ...w, original: null, quality: '1080P', ...s } } }
  const V = p => [{ role: 'video', urls: [].concat(p).map(U), headers: {} }]
  let store = new Store(path.join(out, 'db'), path.join(out, 'dl'))
  const make = () => { const d = new Downloader(store, { douyin: provider }, () => {}); return d }
  let d = make()
  const W = (id, more) => ({ platform: 'douyin', id, authorId: 'a', author: '博主:甲', title: '标题 ' + id, time: +new Date(2026, 5, 1, 12), type: 'video', extra: {}, ...more })
  const go = async id => { d.waitUntil = {}; d.pump(); await until(() => !['queued', 'running'].includes(store.get('douyin', id)?.status)); return store.get('douyin', id) }
  const test = async (name, f) => { try { await f(); say('PASS ' + name) } catch (e) { say('FAIL ' + name + ' :: ' + e.stack.split('\n').slice(0, 3).join(' ')) } }

  await test('命名', () => {
    assert.equal(fileName('{日期} {标题}', W('1', { title: 'a/b:c*?"<>|\n  d. ' })), '2026-06-01 a b c d')
    assert.equal(clean('con'), '_con'); assert.equal(clean('..'), ''); assert.ok([...fileName('{标题}{标题}{标题}', W('1', { title: '长'.repeat(300) }))].length <= 110)
    assert.ok(validTemplate('{博主}')); assert.ok(validTemplate('{标题}/x')); assert.ok(validTemplate('{瞎写}{标题}')); assert.equal(validTemplate('{日期} {标题}'), undefined)
    assert.equal(sniff(Buffer.from('\0\0\0\x14ftypqt  \0\0\0\0', 'latin1')), '.mov')
  })
  await test('下载顺序', () => {
    const now = Date.now(), D = 864e5, P = (age, platform = 'douyin') => ({ platform, time: now - age * D, age })
    assert.deepEqual([P(400), P(5), P(80), P(200)].sort((a, b) => priority(a, 'smart', now) - priority(b, 'smart', now)).map(x => x.age), [80, 5, 400, 200])
    assert.deepEqual([P(5, 'bilibili'), P(400, 'bilibili')].sort((a, b) => priority(a, 'smart', now) - priority(b, 'smart', now)).map(x => x.age), [400, 5])
  })
  await test('链接识别', async () => {
    const r = await parseLinks('看 https://space.bilibili.com/100000001?x=1 和https://www.bilibili.com/video/BV1xx411c7mD/ ，https://www.douyin.com/user/MS4wLjABAAAA_example_example_00?a=1 https://www.douyin.com/note/7000000000000000001 https://www.xiaohongshu.com/explore/5f0000000000000000000001?xsec_token=ab%3D https://example.com/x')
    assert.deepEqual(r.map(x => x.platform ? x.platform + ' ' + x.kind : x.error), ['bilibili user', 'bilibili work', 'douyin user', 'douyin work', 'xiaohongshu work', '不认识这个链接']); assert.equal(r[4].token, 'ab=')
  })
  await test('短链接：线路不通时自动换、失效和连不上分开提示', async () => {
    const { expand } = require('../src/library'); const u = new URL('http://xhslink.com/o/abc?x=1'); const to = l => ({ status: l ? 302 : 404, headers: new Headers(l ? { location: l } : {}) }); const tried = []
    const hang = s => new Promise((resolve, reject) => s.addEventListener('abort', () => reject(new Error('停')), { once: true }))
    const r = await expand(u, async (l, o) => { tried.push(l); return tried.length < 3 ? hang(o.signal) : to('https://www.xiaohongshu.com/user/profile/1') }, 20)
    assert.equal(r.hostname, 'www.xiaohongshu.com'); assert.deepEqual(tried, ['https://xhslink.cn/o/abc?x=1', 'https://xhslink.com/o/abc?x=1', 'https://xhslink.cn/o/abc?x=1'])
    await assert.rejects(expand(u, async () => to(), 1), /已失效/); await assert.rejects(expand(u, async () => { throw new TypeError('fetch failed') }, 1), /连不上小红书/)
  })
  await test('小红书：分清限流和作品看不了', async () => {
    const { readNote } = require('../src/providers/xiaohongshu'); const { Limited } = require('../src/util'); const page = id => new Response(`<script>window.__INITIAL_STATE__={"noteData":{"data":{"noteData":{"type":"video","noteId":"${id}"}}}}</script>`); const shell = () => new Response('', { headers: { 'x-fe-app': 'felogin' } })
    const o = f => ({ request: async u => f(u.match(/item\/(\w+)/)[1]), wait: [1, 2] }); let n = 0
    assert.equal((await readNote('ok', '', undefined, o(page))).type, 'video'); await assert.rejects(readNote('x', '', undefined, o(() => { n++; return shell() })), Limited); assert.equal(n, 3)
    await assert.rejects(readNote('x', '', undefined, o(id => id === 'ok' ? page(id) : shell())), e => !(e instanceof Limited) && /不登录看不了/.test(e.message)); await assert.rejects(readNote('x', '', undefined, o(() => new Response('<p>'))), /已删除或不可见/)
  })
  await test('限流时暂停该平台、不算失败、到时间继续、不挡别的平台', async () => {
    const { Limited } = require('../src/util'); let limited = true; const d2 = new Downloader(store, { xiaohongshu: { resolve: async w => { if (limited) throw new Limited('限'); return { ...w, original: null, quality: '1', files: V('/v') } } }, bilibili: provider }, () => {}); spec.lb = { files: V('/v') }
    d.paused = true; d2.add([{ ...W('l1'), platform: 'xiaohongshu' }, { ...W('l2'), platform: 'xiaohongshu' }]); await until(() => d2.cooling.xiaohongshu); await until(() => !d2.active.size)
    assert.deepEqual(['l1', 'l2'].map(i => store.get('xiaohongshu', i).status), ['queued', 'queued']); assert.match(d2.snapshot().cooling[0].text, /小红书暂时限制/); assert.ok(d2.waitUntil.xiaohongshu - Date.now() > 59 * 60000)
    d2.add([{ ...W('lb'), platform: 'bilibili' }]); await until(() => store.get('bilibili', 'lb').status === 'done'); d2.cool('xiaohongshu'); assert.ok(d2.waitUntil.xiaohongshu - Date.now() > 119 * 60000)
    const d3 = new Downloader(store, d2.providers, () => {}); assert.equal(d3.waitUntil.xiaohongshu, d2.waitUntil.xiaohongshu); assert.equal(d3.cooling.xiaohongshu.times, 2); d3.close()
    limited = false; d2.resume('xiaohongshu'); await until(() => store.stateOf('xiaohongshu', 'l1') === 'done' || store.stateOf('xiaohongshu', 'l2') === 'done'); assert.deepEqual(d2.snapshot().cooling, []); assert.equal(store.paces().xiaohongshu.cooling, undefined); d2.close(); d.paused = false; for (const i of ['l1', 'l2']) { const f = store.get('xiaohongshu', i).folder; store.remove('xiaohongshu', i); if (f) store.touchFolder(f) }
  })
  await test('分批：满一批休息、不挡别的平台、重开继续等、自动继续', async () => {
    store.savePace('xiaohongshu', {}); let n = 0; const make2 = () => { const x = new Downloader(store, { xiaohongshu: { resolve: async w => { n++; return { ...w, original: null, quality: '1', files: V('/img') } } }, bilibili: provider }, () => {}); x.pause = { xiaohongshu: [1, 2], bilibili: [1, 2] }; x.batches = { xiaohongshu: { size: 3, rest: 2500 } }; return x }
    d.paused = true; const done = () => store.db.prepare("SELECT COUNT(*) n FROM works WHERE id LIKE 'b_' AND platform='xiaohongshu' AND status='done'").get().n; const ids = ['b1', 'b2', 'b3', 'b4', 'b5', 'b6', 'b7']
    let x = make2(); x.add(ids.map(i => ({ ...W(i), platform: 'xiaohongshu' }))); await until(() => done() === 3); await until(() => !x.active.size); assert.equal(n, 3); assert.match(x.snapshot().cooling[0].text, /已连续下了 3 个/); assert.equal(x.snapshot().cooling[0].rest, true)
    spec.bx = { files: V('/v') }; x.add([{ ...W('bx'), platform: 'bilibili' }]); await until(() => store.get('bilibili', 'bx').status === 'done'); assert.equal(n, 3)
    x.close(); x = make2(); x.pump(); await sleep(300); assert.equal(n, 3); await until(() => done() === 6, 6000); await until(() => !x.active.size); await sleep(200); assert.equal(n, 6)
    x.resume('xiaohongshu'); await until(() => done() === 7); x.close(); d.paused = false; const f = store.get('xiaohongshu', 'b1').folder; for (const i of ids) store.remove('xiaohongshu', i); store.touchFolder(f); store.savePace('xiaohongshu', {})
  })
  await test('B站动态：图片、动态视频和文字要，投稿和直播不要', async () => {
    const { fromDynamic, parse } = require('../src/providers/bilibili'); const mk = (type, d, more) => ({ id_str: '1000000000000000001', type, visible: true, modules: { module_author: { mid: 7, name: '甲', pub_ts: '1700000000' }, module_dynamic: d, module_stat: { like: { count: 5 } } }, ...more })
    const av = t => mk('DYNAMIC_TYPE_AV', { major: { archive: { bvid: 'BV1xx411c7mD', title: 'v', cover: '//i0.hdslb.com/a.jpg', duration_text: '01:05', badge: { text: t } } } }); const pics = [{ url: 'http://i0.hdslb.com/1.jpg@1x', live_url: 'http://i0.hdslb.com/1.mp4' }, { url: 'https://i0.hdslb.com/2.jpg' }]
    assert.equal(fromDynamic(av('投稿视频')), null); assert.equal(fromDynamic(av('动态视频')).id, 'BV1xx411c7mD'); assert.equal(fromDynamic(av('动态视频')).duration, 65)
    const w = fromDynamic(mk('DYNAMIC_TYPE_DRAW', { major: { opus: { summary: { text: '第一行\n第二行' }, pics } } })); assert.deepEqual([w.id, w.title, w.type, w.count, w.time, w.stats.like], ['1000000000000000001', '第一行', 'images', 2, 17e11, 5]); assert.deepEqual(w.extra.pics, [{ url: 'https://i0.hdslb.com/1.jpg', live: 'https://i0.hdslb.com/1.mp4' }, { url: 'https://i0.hdslb.com/2.jpg', live: null }])
    assert.equal(fromDynamic(mk('DYNAMIC_TYPE_DRAW', { major: { draw: { items: [{ src: 'http://i0.hdslb.com/3.png' }] } }, desc: { text: '旧' } })).title, '旧')
    assert.equal(w.text, '第一行\n第二行'); assert.equal(fromDynamic(mk('DYNAMIC_TYPE_LIVE_RCMD', { desc: { text: 'x' } })), null)
    const t1 = fromDynamic(mk('DYNAMIC_TYPE_WORD', { major: { opus: { title: '题', summary: { text: '文\n二' } } } })); assert.deepEqual([t1.type, t1.title, t1.text, t1.dynamic], ['text', '题', '题\n文\n二', true])
    assert.equal(fromDynamic(mk('DYNAMIC_TYPE_FORWARD', { desc: { text: '好看' } }, { orig: av('投稿视频') })).text, '好看\n\n转发 @甲：v'); assert.match(fromDynamic(mk('DYNAMIC_TYPE_FORWARD', { desc: { text: '好看' } }, { orig: { modules: {} } })).text, /已看不到$/)
    assert.equal(fromDynamic(mk('DYNAMIC_TYPE_DRAW', { major: { blocked: {} } })), null)
    for (const u of ['https://t.bilibili.com/1000000000000000001?x=1', 'https://www.bilibili.com/opus/1000000000000000001']) assert.deepEqual(parse(new URL(u)), { kind: 'work', id: '1000000000000000001' })
  })
  await test('文字动态：存成文本、带正文、能找回', async () => {
    const B = require('../src/providers/bilibili'); const x = new Downloader(store, { bilibili: B }, () => {}); const text = '今天不播\n明天见 [大哭]'
    d.paused = true; x.add([{ platform: 'bilibili', id: '1111111111', authorId: '7', author: '甲', title: '今天不播', time: 17e11, type: 'text', text, dynamic: true, extra: {} }]); await until(() => store.get('bilibili', '1111111111').status !== 'queued' && !x.active.size); x.close(); d.paused = false
    const w = store.get('bilibili', '1111111111'); assert.equal(w.status, 'done', w.error); assert.equal(fs.readFileSync(path.join(w.folder, w.files[0]), 'utf8'), text); assert.match(w.files[0], /今天不播\.txt$/); assert.deepEqual([w.text, w.dynamic, store.stateOf('bilibili', w.id)], [text, true, 'done'])
    store.saveStats([{ ...w, text: '改过', stats: { like: 9 } }]); assert.deepEqual([store.get('bilibili', w.id).text, store.get('bilibili', w.id).stats.like], ['改过', 9])
    store.flush(); const s2 = new Store(path.join(out, 'db3'), path.join(out, 'dl')); s2.restore(w.folder); assert.deepEqual([s2.get('bilibili', w.id).text, s2.get('bilibili', w.id).dynamic], ['改过', true]); s2.close()
  })
  await test('合作作品归到正在看的博主', () => {
    const { ofCreator } = require('../src/providers/douyin'); const own = { id: '1', authorId: 'a', author: '甲' }
    assert.equal(ofCreator(own, 'a', '甲'), own); assert.deepEqual(ofCreator({ id: '2', authorId: 'b', author: '乙' }, 'a', '甲'), { id: '2', authorId: 'a', author: '甲', coop: '乙' })
  })
  await test('小红书页面解析', () => { assert.deepEqual(parseState('<script>window.__INITIAL_STATE__={"a":undefined,"t":"x undefined \\"new Set([])\\"","s":new Set([]),"l":[undefined]}</script>'), { a: null, t: 'x undefined "new Set([])"', s: null, l: [null] }) })
  await test('下载、封面、内容一致', async () => {
    spec.a = { files: V('/v'), coverFile: { urls: [U('/img')], headers: {} } }; d.add([W('a')]); const r = await go('a')
    assert.equal(r.status, 'done', r.error); assert.deepEqual(r.files, ['2026-06-01 标题 a.mp4', '2026-06-01 标题 a.jpg'])
    assert.ok(fs.readFileSync(path.join(r.folder, r.files[0])).equals(media)); assert.ok(r.folder.endsWith(path.join('抖音', '博主 甲')))
  })
  await test('已下载的不会重复加入', () => assert.equal(d.add([W('a')], { again: true }), 0))
  await test('改名后也不会重复下载', () => { const r = store.get('douyin', 'a'); fs.renameSync(path.join(r.folder, r.files[0]), path.join(r.folder, '我改的名字.mp4')); assert.equal(store.stateOf('douyin', 'a'), 'gone'); assert.equal(d.add([W('a')]), 0); fs.renameSync(path.join(r.folder, '我改的名字.mp4'), path.join(r.folder, r.files[0])) })
  await test('断线后续传', async () => { spec.b = { files: V('/cut') }; d.add([W('b')]); const r = await go('b'); assert.equal(r.status, 'done', r.error); assert.ok(fs.readFileSync(path.join(r.folder, r.files[0])).equals(media)); assert.ok(ranges.filter(x => x[0] === '/cut')[1][1] > 0) })
  await test('暂停再继续', async () => { spec.c = { files: V('/slow') }; d.add([W('c')]); d.waitUntil = {}; d.pump(); await until(() => [...d.active.values()][0]?.received > 500000); d.setPaused(true); await until(() => !d.active.size); assert.equal(store.get('douyin', 'c').status, 'queued'); d.setPaused(false); const r = await go('c'); assert.equal(r.status, 'done', r.error); assert.ok(fs.readFileSync(path.join(r.folder, r.files[0])).equals(media)); assert.ok(ranges.filter(x => x[0] === '/slow').at(-1)[1] > 0) })
  await test('分段下载：坏线路、续传、内容一致', async () => {
    const big = crypto.randomBytes(18_000_000); let hits = []; let slow = true
    const s3 = http.createServer((q, r) => {
      if (q.url === '/bad') { r.writeHead(403); return r.end() }
      const [a, b] = q.headers.range.match(/\d+/g).map(Number); if (b > 0) hits.push(a)
      r.writeHead(206, { 'content-type': 'video/mp4', 'content-range': `bytes ${a}-${b}/${big.length}`, 'content-length': b - a + 1 })
      if (slow && a >= 8 << 20) return r.write(big.subarray(a, a + 1000)); r.end(big.subarray(a, b + 1))
    }).listen(0, '127.0.0.1'); await new Promise(r => s3.on('listening', r)); const B = p => `http://127.0.0.1:${s3.address().port}${p}`
    spec.s = { files: [{ role: 'video', urls: [B('/bad'), B('/ok')], headers: {}, segmented: true }] }
    d.add([W('s')]); d.waitUntil = {}; d.pump(); await until(() => [...d.active.values()][0]?.received >= 8 << 20); await sleep(300); d.setPaused(true); await until(() => !d.active.size)
    slow = false; hits = []; d.setPaused(false); const r = await go('s'); assert.equal(r.status, 'done', r.error)
    assert.ok(fs.readFileSync(path.join(r.folder, r.files[0])).equals(big)); assert.ok(hits.every(a => a >= 8 << 20), '已完成的段被重下'); s3.closeAllConnections(); s3.close()
  })
  await test('重名不覆盖', async () => { spec.d = spec.e = { files: V('/v') }; d.add([W('d', { title: '同名' })]); await go('d'); d.add([W('e', { title: '同名' })]); assert.equal((await go('e')).files[0], '2026-06-01 同名 (2).mp4') })
  await test('图集和实况', async () => { spec.f = { type: 'images', files: [{ role: 'image', urls: [U('/404'), U('/img')], headers: {} }, { role: 'live', urls: [U('/v')], headers: {} }, { role: 'image', urls: [U('/img2')], headers: {} }] }; d.add([W('f', { type: 'images' })]); const r = await go('f'); assert.deepEqual(r.files, ['01.jpg', '01.mp4', '02.jpg'].map(x => path.join('2026-06-01 标题 f', x)), r.error) })
  await test('图集平铺', async () => { store.update({ imageFolder: false }); spec.g = spec.f; d.add([W('g', { type: 'images' })]); assert.deepEqual((await go('g')).files, ['2026-06-01 标题 g_01.jpg', '2026-06-01 标题 g_01.mp4', '2026-06-01 标题 g_02.jpg']); store.update({ imageFolder: true }) })
  await test('数字换算', () => { const { count } = require('../src/util'); assert.deepEqual(['12,345', '1.2万', '10+', '', undefined, 0, '3亿', '赞'].map(count), [12345, 12000, 10, undefined, undefined, 0, 3e8, undefined]) })
  const pics = [{ role: 'image', urls: [U('/img')], headers: {} }, { role: 'live', urls: [U('/v')], headers: {} }]
  await test('图集带 BGM 和数据', async () => {
    spec.m = { type: 'images', files: pics, musicFile: { urls: [U('/404'), U('/bgm')], headers: {} }, music: { title: '歌/名', author: '甲' }, stats: { like: 5 } }
    d.add([W('m', { type: 'images', stats: { like: 3, share: 1 } })]); const r = await go('m'); assert.equal(r.status, 'done', r.error)
    assert.deepEqual(r.files, ['01.jpg', '01.mp4', 'BGM 歌 名.mp3'].map(x => path.join('2026-06-01 标题 m', x))); assert.deepEqual(r.stats, { like: 5, share: 1 }); assert.equal(r.music.author, '甲')
    store.saveStats([{ platform: 'douyin', id: 'm', stats: { like: 9 } }, { platform: 'douyin', id: '没有', stats: { like: 1 } }]); assert.deepEqual(store.get('douyin', 'm').stats, { like: 9, share: 1 }); assert.equal(store.get('douyin', '没有'), undefined)
  })
  await test('配乐下不了也不影响图集', async () => { spec.n = { ...spec.m, musicFile: { urls: [U('/404')], headers: {} } }; d.add([W('n', { type: 'images' })]); const r = await go('n'); assert.equal(r.status, 'done'); assert.equal(r.files.length, 2) })
  await test('给旧图集补 BGM，不重复补', async () => {
    const w = (id, u = '/bgm') => W(id, { type: 'images', music: { title: '曲' }, extra: { music: [U(u)] } })
    store.update({ imageFolder: false }); spec.o = { type: 'images', files: pics }; d.add([W('o', { type: 'images' })]); await go('o'); store.update({ imageFolder: true })
    assert.equal(d.addMusic([w('n'), w('o'), w('m'), w('没下过')]), 2); await d.musicRunning
    assert.equal(store.get('douyin', 'n').files.at(-1), path.join('2026-06-01 标题 n', 'BGM 曲.mp3')); assert.equal(store.get('douyin', 'o').files.at(-1), '2026-06-01 标题 o_BGM 曲.mp3')
    for (const id of ['n', 'o']) { const r = store.get('douyin', id); assert.ok(r.files.every(f => fs.existsSync(path.join(r.folder, f)))) }
    assert.equal(d.addMusic([w('n'), w('o')]), 0); store.update({ music: false }); fs.rmSync(path.join(store.get('douyin', 'o').folder, store.get('douyin', 'o').files.at(-1))); assert.equal(d.addMusic([w('o')]), 0); store.update({ music: true })
  })
  await test('同一文件夹连续补多个，临时文件夹不会被提前删', async () => {
    const ids = Array.from({ length: 12 }, (_, k) => 't' + k); for (const id of ids) { const dir = path.join(out, 'dl', '抖音', '乙'); fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, id + '.jpg'), 'x'); store.put({ ...W(id, { type: 'images' }), status: 'done', folder: dir, files: [id + '.jpg'] }) }
    const got = []; d.onMusic = x => got.push(x); d.addMusic(ids.map(id => W(id, { type: 'images', music: { title: '曲' }, extra: { music: [U('/bgm')] } }))); await d.musicRunning; d.onMusic = null
    assert.deepEqual(got.at(-1), { left: 0, added: 12, failed: 0 }); for (const id of ids) store.remove('douyin', id); store.touchFolder(path.join(out, 'dl', '抖音', '乙'))
  })
  await test('旧数据库自动升级且记录不丢', () => {
    const { DatabaseSync } = require('node:sqlite'); const p = path.join(out, 'old'); fs.mkdirSync(p); const o = new DatabaseSync(path.join(p, 'library.db'))
    o.exec("CREATE TABLE works (platform TEXT,id TEXT,authorId TEXT,author TEXT,title TEXT,time INTEGER,type TEXT,cover TEXT,duration INTEGER,count INTEGER,extra TEXT,status TEXT,quality TEXT,original INTEGER,folder TEXT,files TEXT,error TEXT,decision TEXT,priority REAL,updatedAt INTEGER,PRIMARY KEY(platform,id)); INSERT INTO works (platform,id,title,status,files) VALUES ('douyin','z','旧','done','[]')"); o.close()
    const s = new Store(p, p); assert.equal(s.get('douyin', 'z').title, '旧'); assert.equal(s.get('douyin', 'z').stats, null); assert.equal(s.get('douyin', 'z').dynamic, false); s.close(); const s3 = new Store(p, p); s3.close()
  })
  await test('没有原画：跳过、询问、再决定', async () => { spec.h = spec.i = { files: V('/v'), original: false }; store.update({ noOriginal: 'skip' }); d.add([W('h')]); assert.equal((await go('h')).status, 'skipped'); store.update({ noOriginal: 'ask' }); d.add([W('i')]); assert.equal((await go('i')).status, 'ask'); d.waitUntil = {}; d.setStatus('ask', 'queued', 'best'); const r = await go('i'); assert.equal(r.status, 'done'); assert.equal(r.original, false); assert.equal(store.get('douyin', 'h').status, 'skipped') })
  await test('网页内容不会当成视频', async () => { spec.j = { files: V('/html') }; d.add([W('j')]); const r = await go('j'); assert.equal(r.status, 'failed'); assert.match(r.error, /不是媒体文件/) })
  await test('三个平台轮流下载', async () => {
    const all = ['bilibili', 'douyin', 'xiaohongshu']; const d2 = new Downloader(store, Object.fromEntries(all.map(p => [p, provider])), () => {}); d2.pause = { bilibili: [800, 1800], douyin: [800, 2000], xiaohongshu: [2000, 4000] }
    const works = all.flatMap(p => [1, 2, 3].map(n => ({ ...W(p + n), platform: p }))); works.forEach(w => { spec[w.id] = { files: V('/slow') } })
    d.paused = true; d2.add(works); assert.deepEqual([...d2.active.values()].map(t => t.work.platform), ['douyin', 'xiaohongshu', 'bilibili'])
    await until(() => !store.db.prepare("SELECT COUNT(*) n FROM works WHERE status IN ('queued','running')").get().n, 25000); d2.close(); d.paused = false
    assert.equal(store.db.prepare("SELECT COUNT(*) n FROM works WHERE status='done' AND id GLOB '*[a-z][123]'").get().n, 9)
  })
  await test('没有残留临时文件', async () => { await sleep(300); const f = store.get('douyin', 'a').folder; assert.deepEqual(fs.existsSync(path.join(f, '.mediakeeper-temp')) ? fs.readdirSync(path.join(f, '.mediakeeper-temp')) : [], []) })
  await test('隐藏索引可重复写入并找回记录', async () => { store.flush(); await sleep(500); store.touchFolder(store.get('douyin', 'a').folder); store.flush(); const n = store.db.prepare("SELECT COUNT(*) n FROM works WHERE status='done'").get().n; const s2 = new Store(path.join(out, 'db2'), path.join(out, 'dl')); assert.equal(s2.restore(path.join(out, 'dl')), n); assert.equal(s2.stateOf('douyin', 'a'), 'done'); assert.equal(s2.restore(path.join(out, 'dl')), 0); s2.close() })
  await test('重启后继续未完成的任务', async () => { d.close(); spec.k = { files: V('/v') }; store.put({ ...W('k'), status: 'running' }); store.close(); store = new Store(path.join(out, 'db'), path.join(out, 'dl')); assert.equal(store.get('douyin', 'k').status, 'queued'); d = make(); assert.equal((await go('k')).status, 'done') })
  await test('设置校验', () => { assert.throws(() => store.update({ root: '相对' })); assert.throws(() => store.update({ order: 'x' })); assert.throws(() => store.update({ nope: 1 })) })
  d.close(); store.close(); server.close(); say('完成'); app.quit()
}).catch(e => { say('FAIL ' + e.stack); app.exit(1) })

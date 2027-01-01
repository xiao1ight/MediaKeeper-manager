// 本地库和搬文件的测试，全部用假文件。
const { app, shell } = require('electron')
const fs = require('fs'), path = require('path'), assert = require('assert'), { execFileSync } = require('child_process')
const { LocalLibrary } = require('../src/local')
const out = path.join(__dirname, 'out', 'local'); fs.rmSync(out, { recursive: true, force: true }); fs.mkdirSync(out, { recursive: true })
app.setPath('userData', path.join(out, 'profile'))
const report = path.join(__dirname, 'out', 'local.txt'); fs.rmSync(report, { force: true })
const say = t => fs.appendFileSync(report, t + '\n')
setTimeout(() => { say('FAIL 超时'); app.exit(1) }, 50000)
app.whenReady().then(async () => {
  const { Store } = require('../src/store')
  const store = new Store(path.join(out, 'db'), path.join(out, 'A'))
  const lib = new LocalLibrary(store, path.join(out, 'thumbs'), () => {})
  const test = async (n, f) => { try { await f(); say('PASS ' + n) } catch (e) { say('FAIL ' + n + ' :: ' + e.stack.split('\n').slice(0, 4).join(' ')) } }
  const ff = (f, ...a) => { fs.mkdirSync(path.dirname(f), { recursive: true }); execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=10', ...a, f]) }
  const vid = path.join(out, 'v.mp4'), pic = path.join(out, 'p.jpg'); ff(vid, '-t', '2', '-pix_fmt', 'yuv420p'); ff(pic, '-frames:v', '1')
  const put = (src, f) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.copyFileSync(src, f); return f }
  const D = path.join(out, 'A', '抖音', '甲'), X = path.join(out, 'X')
  const work = (id, type, files, more) => { for (const f of files) put(/mp4$/.test(f) ? vid : pic, path.join(D, f)); store.put({ platform: 'douyin', id, authorId: 'a', author: '甲', title: '作品' + id, time: 1e12, type, extra: {}, status: 'done', quality: '1080P', original: false, folder: D, files, ...more }) }
  work('1', 'video', ['a.mp4', 'a.jpg']); work('2', 'images', [path.join('图', '01.jpg'), path.join('图', '01.mp4'), path.join('图', '02.jpg'), path.join('图', 'BGM 曲.mp3')], { stats: { like: 7 }, music: { title: '曲' } }); work('3', 'video', ['c.mp4'])
  fs.rmSync(path.join(D, 'c.mp4'))
  put(vid, path.join(X, '旅行.mp4')); put(pic, path.join(X, '相册', 'a.mp3')); put(pic, path.join(X, '单曲.mp3')); put(pic, path.join(X, '旅行.jpg')); put(vid, path.join(X, '散.mp4')); for (const n of [10, 2, 1]) put(pic, path.join(X, '相册', n + '.jpg')); fs.writeFileSync(path.join(X, '说明.txt'), 'x')
  store.update({ libraryFolders: [X, path.join(X, '相册'), path.join(out, '不存在')] })
  const by = l => Object.fromEntries(l.map(i => [i.title, i])); let l

  await test('扫描：封面、图集、去重、忽略缺失和其他文件', async () => {
    l = by(await lib.scan()); assert.deepEqual(Object.keys(l).sort(), ['作品1', '作品2', '旅行', '散', '相册'].sort())
    assert.deepEqual(l['作品1'].media, ['video']); assert.deepEqual(l['作品2'].media, ['image', 'video', 'image']); assert.deepEqual(l['作品2'].slides, [[0, 1], [2, null]]); assert.ok(l['作品2'].music); assert.equal(l['作品2'].stats.like, 7); assert.deepEqual(l['作品1'].slides, [[null, 0]]); assert.equal(l['作品1'].music, false); assert.ok(l['相册'].music); assert.deepEqual(l['旅行'].media, ['video'])
    assert.deepEqual(lib.item(l['相册'].id).files.map(f => path.basename(f)), ['1.jpg', '2.jpg', '10.jpg'])
  })
  const get = (u, h = {}) => lib.serve(new Request(u, { headers: h }))
  await test('分段播放', async () => {
    const all = fs.readFileSync(vid), u = `media://file/${l['散'].id}/0`
    let r = await get(u); assert.equal(r.status, 200); assert.ok(Buffer.from(await r.arrayBuffer()).equals(all))
    r = await get(u, { range: 'bytes=100-199' }); assert.equal(r.status, 206); assert.ok(Buffer.from(await r.arrayBuffer()).equals(all.subarray(100, 200))); assert.equal(r.headers.get('content-range'), `bytes 100-199/${all.length}`)
    r = await get(u, { range: 'bytes=-50' }); assert.equal((await r.arrayBuffer()).byteLength, 50); assert.equal((await get(u, { range: `bytes=${all.length}-` })).status, 416)
  })
  await test('配乐播放', async () => { const r = await get(`media://music/${l['作品2'].id}/`); assert.equal(r.status, 200); assert.equal(r.headers.get('content-type'), 'audio/mpeg'); assert.equal((await get(`media://music/${l['作品1'].id}`)).status, 404) })
  await test('只给出库里的文件', async () => { for (const u of ['media://file/x/0', `media://file/${l['散'].id}/9`, 'media://file/../../v.mp4', `media://other/${l['散'].id}/0`]) assert.equal((await get(u)).status, 404) })
  await test('封面生成和缓存', async () => {
    const n = () => fs.readdirSync(path.join(out, 'thumbs')).length
    for (let k = 0; k < 2; k++) { const rs = await Promise.all(Object.values(l).map(i => get(`media://thumb/${i.id}`))); for (const r of rs) { assert.equal(r.status, 200); assert.equal(Buffer.from(await r.arrayBuffer())[0], 255) } assert.equal(n(), 5) }
  })
  await test('收藏在重新扫描后还在', async () => { lib.favorite(l['散'].id, true); l = by(await lib.scan()); assert.equal(l['散'].favorite, true); lib.favorite(l['散'].id, false); assert.equal(by(await lib.scan())['散'].favorite, false) })
  await test('搬文件：不覆盖、清理空文件夹、记录跟着变', async () => {
    const T = path.join(out, 'B', '抖音', '甲'); store.update({ root: path.join(out, 'B') }); assert.equal(lib.pendingMove().count, 2)
    fs.mkdirSync(T, { recursive: true }); fs.writeFileSync(path.join(T, 'a.jpg'), '别人的'); assert.deepEqual(await lib.move(), { moved: 1, skipped: 1 })
    assert.equal(fs.readFileSync(path.join(T, 'a.jpg'), 'utf8'), '别人的'); assert.ok(fs.existsSync(path.join(D, 'a.mp4')) && fs.existsSync(path.join(D, 'a.jpg'))); assert.equal(store.get('douyin', '2').folder, T); assert.ok(!fs.existsSync(path.join(D, '图')))
    fs.rmSync(path.join(T, 'a.jpg')); assert.deepEqual(await lib.move(), { moved: 1, skipped: 0 }); assert.equal(store.stateOf('douyin', '1'), 'done'); assert.ok(!fs.existsSync(D), '旧文件夹应清掉'); assert.equal(lib.pendingMove().count, 0)
  })
  await test('跨硬盘搬：先核对再删；中途失败全部退回', async () => {
    const rename = fs.promises.rename, copy = fs.promises.copyFile
    fs.promises.rename = async (a, b) => { if (/thumbs/.test(a) || /mediakeeper/.test(a)) return rename(a, b); throw Object.assign(new Error('x'), { code: 'EXDEV' }) }
    try {
      const from = path.join(out, 'B', '抖音', '甲'), to = path.join(out, 'C', '抖音', '甲'); store.update({ root: path.join(out, 'C') })
      let n = 0; fs.promises.copyFile = async (a, b, m) => { if (++n === 2) { fs.writeFileSync(b, 'half'); throw Object.assign(new Error('满'), { code: 'ENOSPC' }) } return copy(a, b, m) }
      await assert.rejects(lib.move(), /空间不足/); assert.ok(fs.existsSync(path.join(from, 'a.mp4')) && fs.existsSync(path.join(from, 'a.jpg'))); assert.ok(!fs.existsSync(path.join(to, 'a.mp4')) && !fs.existsSync(path.join(to, 'a.jpg'))); assert.equal(store.stateOf('douyin', '1'), 'done')
      fs.promises.copyFile = copy; assert.equal((await lib.move()).moved, 2); assert.ok(fs.readFileSync(path.join(to, 'a.mp4')).equals(fs.readFileSync(vid))); assert.ok(!fs.existsSync(from))
    } finally { fs.promises.rename = rename; fs.promises.copyFile = copy }
  })
  await test('移到回收站后不会又下回来', async () => {
    const real = shell.trashItem; const gone = []; shell.trashItem = async f => { gone.push(path.basename(f)); fs.rmSync(f) }
    l = by(await lib.scan()); await lib.trash(l['作品2'].id); shell.trashItem = real; assert.equal(gone.length, 4); assert.equal(store.stateOf('douyin', '2'), 'gone'); assert.ok(!by(await lib.scan())['作品2'])
  })
  store.close(); say('完成'); app.quit()
}).catch(e => { say('FAIL ' + e.stack); app.exit(1) })

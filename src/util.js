const { app } = require('electron')
const { execFile } = require('child_process')
const fs = require('fs')
const path = require('path')

const sleep = (ms, signal) => new Promise((resolve, reject) => {
  if (signal?.aborted) return reject(new Cancelled())
  const timer = setTimeout(done, ms)
  function done () { signal?.removeEventListener('abort', stop); resolve() }
  function stop () { clearTimeout(timer); reject(new Cancelled()) }
  signal?.addEventListener('abort', stop, { once: true })
})
const between = (a, b) => a + Math.random() * (b - a)
/** 平台暂时限制访问：不算作品失败，等一段时间再继续。 */
class Limited extends Error {}
class Cancelled extends Error { constructor () { super('已取消') } }

// 网站不认识 Electron 标识时会给出残缺页面，这里只留下内核本身的标识
const userAgent = () => app.userAgentFallback.replace(/ (Electron|media-keeper|MediaKeeper)\/\S+/g, '')

// 发布包自带 ffmpeg；从源码运行时用系统里装的
const bundled = name => {
  const file = path.join(process.resourcesPath || '', 'ffmpeg', name + '.exe')
  return fs.existsSync(file) ? file : name
}
const run = (file, args, options = {}) => new Promise((resolve, reject) => {
  execFile(/^ff(mpeg|probe)$/.test(file) ? bundled(file) : file, args, { windowsHide: true, maxBuffer: 1 << 24, ...options }, (error, stdout, stderr) => {
    if (error) { error.detail = String(stderr).trim().split('\n').at(-1); reject(error) } else resolve(stdout)
  })
})

/** 读取本地文件或网址里第一条视频流的参数。读不出返回 null。 */
async function probeVideo (source, headers = {}) {
  const args = ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=codec_name,width,height,avg_frame_rate', '-of', 'json']
  if (/^https:/.test(source)) {
    if (headers['User-Agent']) args.push('-user_agent', headers['User-Agent'])
    if (headers.Referer) args.push('-headers', `Referer: ${headers.Referer}\r\n`)
  }
  try {
    const s = JSON.parse(await run('ffprobe', [...args, source], { timeout: 25_000 })).streams[0]
    const [a, b] = s.avg_frame_rate.split('/').map(Number)
    return { codec: s.codec_name, width: s.width, height: s.height, fps: b ? Math.round(a / b) : 0 }
  } catch { return null }
}

function qualityName (width, height, fps) {
  const short = Math.min(width, height)
  const name = short >= 4300 ? '8K' : short >= 2000 ? '4K' : short >= 1400 ? '2K' : short >= 1000 ? '1080P' : short >= 700 ? '720P' : short + 'P'
  return fps > 40 ? `${name} ${fps}帧` : name
}

/** 平台给的数字可能是 12345、"1.2万"、"10+"。没有就返回 undefined。 */
function count (v) {
  const m = /^([\d.]+)\s*(万|亿|[wk])?/i.exec(String(v ?? '').replace(/,/g, ''))
  return m && !isNaN(+m[1]) ? Math.round(m[1] * ({ 万: 1e4, w: 1e4, k: 1e3, 亿: 1e8 }[m[2]?.toLowerCase()] || 1)) : undefined
}
/** 去掉平台没给的项，并记下读取时间。 */
function statsOf (values) {
  const given = Object.entries(values).map(([k, v]) => [k, count(v)]).filter(([, v]) => v !== undefined)
  return given.length ? { ...Object.fromEntries(given), at: Date.now() } : undefined
}

module.exports = { count, statsOf, sleep, between, Cancelled, Limited, userAgent, run, probeVideo, qualityName }

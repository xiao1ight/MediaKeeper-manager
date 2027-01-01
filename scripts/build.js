// 生成解压即用的发布包：dist/MediaKeeper 和 dist/MediaKeeper-<版本>-win-x64.zip
// ffmpeg 取自环境变量 FFMPEG_DIR（解压后的 ffmpeg 文件夹），没有设置就用 PATH 里的。
const { execFileSync } = require('child_process')
const fs = require('fs')
const path = require('path')
const root = path.join(__dirname, '..')
const dist = path.join(root, 'dist')
const { version } = require('../package.json')

function ffmpegFolder () {
  if (process.env.FFMPEG_DIR) return process.env.FFMPEG_DIR
  const exe = execFileSync('where', ['ffmpeg'], { encoding: 'utf8' }).split(/\r?\n/)[0]
  return path.dirname(path.dirname(fs.realpathSync(exe)))
}

async function main () {
  const { packager } = await import('@electron/packager')
  const stage = path.join(dist, 'stage', 'ffmpeg')
  fs.rmSync(path.join(dist, 'stage'), { recursive: true, force: true }); fs.mkdirSync(stage, { recursive: true })
  const from = ffmpegFolder()
  for (const name of ['ffmpeg.exe', 'ffprobe.exe']) fs.copyFileSync(path.join(from, 'bin', name), path.join(stage, name))
  // ffmpeg 是 GPL 软件，许可证和源码地址要一起带上
  for (const name of ['LICENSE', 'README.txt']) fs.copyFileSync(path.join(from, name), path.join(stage, name))

  const [made] = await packager({
    dir: root, out: dist, name: 'MediaKeeper', platform: 'win32', arch: 'x64', overwrite: true, asar: true, prune: true,
    icon: path.join(root, 'build', 'icon.ico'), extraResource: [stage], appVersion: version,
    win32metadata: { CompanyName: 'xiao1ight', FileDescription: 'MediaKeeper', ProductName: 'MediaKeeper' },
    ignore: [/^\/(test|scripts|build|docs|dist|data|dev)($|\/)/, /^\/\.git/, /^\/(README\.md|package-lock\.json)$/]
  })
  const locales = path.join(made, 'locales')
  for (const f of fs.readdirSync(locales)) if (!/^(zh-CN|en-US)\.pak$/.test(f)) fs.rmSync(path.join(locales, f))
  fs.renameSync(path.join(made, 'LICENSE'), path.join(made, 'LICENSE.electron.txt'))
  fs.copyFileSync(path.join(root, 'LICENSE'), path.join(made, 'LICENSE.txt'))
  const target = path.join(dist, 'MediaKeeper')
  fs.rmSync(target, { recursive: true, force: true }); fs.renameSync(made, target)
  const zip = path.join(dist, `MediaKeeper-${version}-win-x64.zip`)
  fs.rmSync(zip, { force: true })
  execFileSync(path.join(process.env.SystemRoot, 'System32', 'tar.exe'), ['-a', '-c', '-f', zip, '-C', dist, 'MediaKeeper'])
  fs.rmSync(path.join(dist, 'stage'), { recursive: true, force: true })
  console.log(zip, (fs.statSync(zip).size / 1048576).toFixed(0) + ' MB')
}
main().catch(error => { console.error(error); process.exit(1) })

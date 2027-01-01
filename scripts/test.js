// 两组测试同时跑，都用本地假数据，不联网也不需要登录。
const { spawnSync, spawn } = require('child_process')
const fs = require('fs')
const path = require('path')
const electron = require('electron')
const root = path.join(__dirname, '..')
fs.mkdirSync(path.join(root, 'test', 'out'), { recursive: true })
if (spawnSync('ffmpeg', ['-version'], { windowsHide: true }).error) { console.error('需要先安装 ffmpeg，并加入 PATH'); process.exit(1) }
let bad = 0
Promise.all(['unit', 'local'].map(name => new Promise(resolve => {
  spawn(electron, [path.join(root, 'test', name + '.js')], { stdio: 'ignore' }).on('exit', () => {
    const lines = fs.readFileSync(path.join(root, 'test', 'out', name + '.txt'), 'utf8').trim().split('\n')
    const failed = lines.filter(l => l.startsWith('FAIL'))
    console.log(`${name}：通过 ${lines.filter(l => l.startsWith('PASS')).length}，失败 ${failed.length}`); failed.forEach(l => console.log(l))
    if (failed.length || lines.at(-1) !== '完成') bad = 1
    resolve()
  })
}))).then(() => process.exit(bad))

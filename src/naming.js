const path = require('path')

const TOKENS = ['日期', '时间', '标题', '博主', '平台', 'ID', '画质']
const PLATFORMS = { bilibili: 'B站', douyin: '抖音', xiaohongshu: '小红书' }
const pad = n => String(n).padStart(2, '0')

/** 去掉 Windows 文件名不允许的内容。 */
function clean (text, max = 80) {
  let name = String(text ?? '').normalize('NFC').replace(/[\u0000-\u001f\u007f\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/g, ' ')
    .replace(/[<>:"/\\|?*]/g, ' ').replace(/\s+/g, ' ').trim()
  name = [...name].slice(0, max).join('').replace(/[. ]+$/, '')
  return /^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(name) ? '_' + name : name
}

function fileName (template, work) {
  const d = new Date(work.time || 0)
  const values = {
    日期: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`,
    时间: `${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}`,
    标题: clean(work.title, 60) || '无标题', 博主: clean(work.author, 30), 平台: PLATFORMS[work.platform], ID: work.id, 画质: work.type === 'images' ? '' : clean(work.quality, 20)
  }
  return clean(template.replace(/\{([^{}]+)\}/g, (all, key) => values[key] ?? all), 110) || work.id
}

function validTemplate (template) {
  if (typeof template !== 'string' || !template.trim() || template.length > 120) return '命名不能为空，也不能太长'
  const unknown = [...template.matchAll(/\{([^{}]*)\}/g)].map(m => m[1]).filter(t => !TOKENS.includes(t))
  if (unknown.length) return `不认识 {${unknown[0]}}`
  if (!/\{(标题|ID|时间|日期)\}/.test(template)) return '至少要包含日期、时间、标题或 ID，否则文件会重名'
  if (/[<>:"/\\|?*]/.test(template)) return '不能包含 < > : " / \\ | ? *'
}

const folderFor = (settings, work) => {
  const root = settings.roots[work.platform] || path.join(settings.root, PLATFORMS[work.platform])
  return settings.byAuthor ? path.join(root, clean(work.author, 40) || work.authorId || '未知博主') : root
}

/** 按文件开头判断真实格式。 */
function sniff (head) {
  const ascii = (a, b) => head.toString('latin1', a, b)
  if (head[0] === 0xff && head[1] === 0xd8) return '.jpg'
  if (ascii(1, 4) === 'PNG') return '.png'
  if (ascii(0, 3) === 'GIF') return '.gif'
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return '.webp'
  if (ascii(0, 3) === 'ID3' || (head[0] === 0xff && (head[1] & 0xe6) === 0xe2)) return '.mp3'
  if (head[0] === 0xff && (head[1] & 0xf6) === 0xf0) return '.aac'
  if (ascii(4, 8) === 'ftyp') {
    const brand = ascii(8, 12)
    if (brand === 'M4A ') return '.m4a'
    if (brand === 'qt  ') return '.mov'
    if (/^avi[fs]/.test(brand)) return '.avif'
    if (/^(hei|hev|mif1|msf1)/.test(brand)) return '.heic'
    return '.mp4'
  }
  return null
}

module.exports = { TOKENS, PLATFORMS, clean, fileName, validTemplate, folderFor, sniff }

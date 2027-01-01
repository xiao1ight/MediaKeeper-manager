// 三个平台的登录差异都收在这里。改版时只需要改对应的一段。
// watch：后台登录页里要读取的接口。handle 返回登录进展，返回空表示忽略。
const ok = nickname => ({ state: 'ok', nickname: nickname || '' })

module.exports = {
  bilibili: {
    name: 'B站', app: '哔哩哔哩', partition: 'persist:bilibili',
    home: 'https://www.bilibili.com/', loginPage: 'https://passport.bilibili.com/login'
  },
  douyin: {
    name: '抖音', app: '抖音', partition: 'persist:douyin',
    home: 'https://www.douyin.com/', loginPage: 'https://www.douyin.com/',
    cookie: { url: 'https://www.douyin.com/', name: 'sessionid' },
    watch: [
      { match: '/passport/web/get_qrcode/', handle: b => b.data?.qrcode && { state: 'qr', image: 'data:image/png;base64,' + b.data.qrcode } },
      { match: '/passport/web/check_qrconnect/', handle: b => ({ scanned: { state: 'scanned' }, confirmed: { state: 'confirmed' }, expired: { state: 'expired' } })[b.data?.status] },
      { match: '/aweme/v1/web/user/profile/self/', handle: b => b.user?.nickname && ok(b.user.nickname) }
    ]
  },
  xiaohongshu: {
    name: '小红书', app: '小红书', partition: 'persist:xiaohongshu',
    // 在海外打开主页会跳到 rednote.com，那边是另一套登录，所以检查登录也用登录页
    home: 'https://www.xiaohongshu.com/login', loginPage: 'https://www.xiaohongshu.com/login',
    watch: [
      { match: 'edith.xiaohongshu.com/api/sns/web/v1/login/qrcode/create', handle: b => b.data?.url && { state: 'qr', url: b.data.url } },
      { match: 'edith.xiaohongshu.com/api/qrcode/userinfo', handle: b => ({ 1: { state: 'scanned' }, 2: { state: 'confirmed' }, 3: { state: 'expired' } })[b.data?.codeStatus] },
      // 游客也有 user_id，必须排除 guest
      { match: 'edith.xiaohongshu.com/api/sns/web/v2/user/me', handle: b => b.success && b.data?.user_id && b.data.guest === false ? ok(b.data.nickname) : b.data && { state: 'guest' } }
    ]
  }
}

// 淘宝 / 天猫商品链接 → 抓取主图到本地缓存（供挑选后走 Tripo / Meshy 图生 3D）
// 说明：淘宝 PC 与 H5 未登录均强制拦截，无法纯 HTTP 免登录抓取。
// 因此服务端维护一个独立的 Chrome 实例（独立 profile，仅存本机，不进 Git/发布包），
// 首次未登录时把窗口弹到前台请用户扫码一次，之后长期复用登录态。

import fs from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'

const ALLOWED_HOST = h => /(^|\.)(taobao\.com|tmall\.com|tb\.cn)$/i.test(String(h || ''))
const IMAGE_HOST = h => /(^|\.)alicdn\.com$/i.test(String(h || ''))
export const CACHE_ROUTE = '/taobao-cache/'

// 从用户粘贴内容（支持整段分享文案）提取淘宝/天猫商品链接并解析 item id
// 对短链（如 tb.cn 或缺少 id 参数）做安全跟随重定向：每一跳都校验必须是淘宝/天猫域名，防 SSRF
export async function extractTaobaoItem(input, { fetchImpl = fetch } = {}) {
  const raw = String(input || '').trim()
  if (!raw || raw.length > 2000) throw Error('请粘贴淘宝或天猫商品链接')
  const m = raw.match(/https?:\/\/[^\s"'<>，。、（）()【】\[\]]+/i)
  const candidate = m ? m[0] : (/^[a-z0-9.-]+\.(taobao|tmall|tb\.cn)\.com?\//i.test(raw) ? 'https://' + raw : '')
  if (!candidate) throw Error('没找到链接，请粘贴完整商品网址（含 http）')
  let u
  try { u = new URL(candidate) } catch { throw Error('链接格式不正确') }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw Error('链接协议只支持 http/https')
  if (!ALLOWED_HOST(u.hostname)) throw Error('只支持淘宝（taobao.com）或天猫（tmall.com）链接')

  for (let hop = 0; hop < 6; hop++) {
    const direct = u.searchParams.get('id') || (u.pathname.match(/\/item\/(\d{8,20})\.htm/) || [])[1]
    if (direct && /^\d{8,20}$/.test(direct)) {
      return { id: direct, pageUrl: `https://item.taobao.com/item.htm?id=${direct}` }
    }
    // 短链或缺 id：只跟随一次 302 拿 Location，不下载整页
    let r
    try {
      r = await fetchImpl(u.href, { method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(12000), headers: { 'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148' } })
    } catch { throw Error('短链接跳转解析超时，请换完整的 item.taobao.com 商品链接') }
    const loc = r.headers.get('location')
    if (!loc) break
    let next
    try { next = new URL(loc, u.href) } catch { break }
    if ((next.protocol !== 'https:' && next.protocol !== 'http:') || !ALLOWED_HOST(next.hostname)) {
      throw Error('短链接跳转目标不是淘宝/天猫域名，已拦截')
    }
    u = next
  }
  throw Error('没能从链接里解析出商品 ID，请打开商品详情页后复制地址栏完整链接')
}

// 把淘宝图片缩略图 URL 还原成原图 URL，并过滤小图标
export function normalizeAlibabaImageUrl(raw) {
  let s = String(raw || '').trim().replace(/&amp;/g, '&')
  if (!s) return null
  if (s.startsWith('//')) s = 'https:' + s
  let u
  try { u = new URL(s) } catch { return null }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null
  if (!IMAGE_HOST(u.hostname)) return null
  let p = u.pathname
  // 常见形如 O1CN01..._!!123.jpg_120x120xzq90.jpg_.webp 或 .jpg_.webp
  p = p.replace(/\.(jpe?g|png|webp)_.*$/i, '.$1')
  p = p.replace(/_+\.webp$/i, '')
  const lower = p.toLowerCase()
  if (!/\.(jpe?g|png|webp)$/.test(lower)) return null
  // 过滤明确的图标/小尺寸标记（保留高分辨率原图）
  if (/tps-\d+-(\d+)/i.test(p)) {
    const m = p.match(/tps-\d+-(\d+)/i)
    if (m && Number(m[1]) < 160) return null
  }
  if (/[-_](40x40|50x50|60x60|80x80|100x100|120x120|150x150|200x200)(\.|_|$)/i.test(p)) return null
  return u.origin + p
}

// 在商品详情页上下文执行的提取脚本：优先缩略图列表顺序（即 5 张主图顺序），其次主图大图与初始数据
export const PAGE_EXTRACT_JS = `(() => {
  const rawHref = location.href
  const bodyText = document.body ? document.body.innerText.slice(0, 800) : ''
  const isGone = /error\\.item\\.(taobao|tmall)\\.com|\\/noitem/.test(rawHref) || /宝贝不存在|商品不存在|宝贝已下架/.test(bodyText)
  const titleEl = document.querySelector('[class*="mainTitle"], [class*="MainTitle"], [class*="ItemTitle"]')
  let title = (titleEl?.innerText || '').split('\\n').map(s => s.trim()).filter(Boolean)[0] || ''
  if (!title || title === '商品详情') title = (document.title || '').replace(/-(tmall\\.com)?天猫|-淘宝网.*|-tb\\.cn.*$/i, '').trim()
  title = title.replace(/\\s+/g, ' ').slice(0, 80)

  // 1) 最准：页面内嵌商品 JSON 的 images 数组（本品主图，天然排除推荐商品）
  let arrUrls = []
  const html = document.documentElement.innerHTML
  const re = /"images"\\s*:\\s*(\\[[^\\]]{20,3000}\\])/g
  let m, arrays = []
  while ((m = re.exec(html)) && arrays.length < 10) {
    try { const a = JSON.parse(m[1]); if (Array.isArray(a)) arrays.push(a) } catch {}
  }
  const good = arrays.filter(a => a.filter(x => typeof x === 'string' && x.includes('alicdn.com/')).length >= 3)
  const chosen = good.find(a => String(a[0]).includes('item_pic')) || good[0]
  if (chosen) arrUrls = chosen.filter(x => typeof x === 'string')

  // 2) 兜底：只看主图大图与主图容器内的缩略图，绝不全页扫 img（防止抓到猜你喜欢）
  let domUrls = []
  if (!arrUrls.length) {
    const big = [...document.querySelectorAll('img[class*="mainPic"]')].map(i => i.currentSrc || i.src || '')
    const wrap = document.querySelector('img[class*="mainPic"]')?.closest('[class*="innerWrap"], [class*="picWrap"], [class*="PicWrap"], [class*="gallery"]')
    const thumbs = wrap ? [...wrap.querySelectorAll('img')].map(i => i.currentSrc || i.src || '') : []
    domUrls = [...big, ...thumbs]
  }
  return JSON.stringify({ url: rawHref, title, urls: [...arrUrls, ...domUrls], isGone, readyState: document.readyState })
})()`

function findChromeBinary() {
  const candidates = [
    process.env.TAOBAO_CHROME_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'
  ].filter(Boolean)
  return candidates.find(p => existsSync(p)) || null
}

const sleep = ms => new Promise(r => setTimeout(r, ms))

// 极简 CDP 客户端（Node 22 内置 WebSocket）
async function connectCdp(wsUrl) {
  const ws = new WebSocket(wsUrl)
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('浏览器调试连接超时')), 10000)
    ws.addEventListener('open', () => { clearTimeout(timer); resolve() }, { once: true })
    ws.addEventListener('error', e => { clearTimeout(timer); reject(e) }, { once: true })
  })
  let seq = 0
  const pend = new Map()
  ws.addEventListener('message', ev => {
    let m
    try { m = JSON.parse(typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString('utf8')) } catch { return }
    if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id) }
  })
  const call = (method, params = {}, timeoutMs = 15000) => new Promise((resolve, reject) => {
    const id = ++seq
    const t = setTimeout(() => { if (pend.has(id)) { pend.delete(id); reject(Error('CDP 调用超时：' + method)) } }, timeoutMs)
    pend.set(id, m => { clearTimeout(t); resolve(m) })
    ws.send(JSON.stringify({ id, method, params }))
  })
  return { call, close: () => { try { ws.close() } catch {} } }
}

export function createTaobaoApi({ root, fetchImpl = fetch, chromePath = null, scrapeOnce: scrapeOverride = null } = {}) {
  const cacheDir = path.join(root, 'private', 'taobao-cache')
  const profileDir = path.join(root, 'private', 'taobao-browser')
  let port = 0
  let busy = false
  let pendingTabId = null // 留给用户扫码/滑块验证的标签，下次复用避免打断

  async function readPortFile() {
    try {
      const txt = await fs.readFile(path.join(profileDir, 'DevToolsActivePort'), 'utf8')
      const p = Number(txt.split(/\r?\n/)[0])
      return Number.isInteger(p) && p > 0 ? p : 0
    } catch { return 0 }
  }

  async function cdpAlive(p) {
    if (!p) return false
    try {
      const r = await fetchImpl(`http://127.0.0.1:${p}/json/version`, { signal: AbortSignal.timeout(2500) })
      return r.ok
    } catch { return false }
  }

  async function ensureBrowser() {
    if (await cdpAlive(port)) return port
    if (port && !(await cdpAlive(port))) port = 0
    const fromFile = await readPortFile()
    if (fromFile && await cdpAlive(fromFile)) { port = fromFile; return port }
    const bin = chromePath || findChromeBinary()
    if (!bin) throw Error('本机没找到 Chrome / Edge 浏览器，无法打开淘宝商品页')
    await fs.mkdir(profileDir, { recursive: true })
    const child = spawn(bin, [
      '--remote-debugging-port=0',
      '--user-data-dir=' + profileDir,
      '--no-first-run', '--no-default-browser-check',
      '--disable-session-crashed-bubble', '--hide-crash-restore-bubble',
      '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows',
      '--no-proxy-server', '--start-minimized',
      'about:blank'
    ], { detached: true, stdio: 'ignore' })
    child.unref()
    for (let i = 0; i < 40; i++) {
      await sleep(500)
      const p = (await readPortFile()) || port
      if (p && await cdpAlive(p)) { port = p; return p }
    }
    throw Error('淘宝专用浏览器启动超时，请检查安全软件是否拦截了 Chrome 启动')
  }

  async function listTargets(p) {
    const r = await fetchImpl(`http://127.0.0.1:${p}/json/list`, { signal: AbortSignal.timeout(5000) })
    return r.json()
  }

  async function surfaceWindow(p, cdp, targetId) {
    try {
      const w = await cdp.call('Browser.getWindowForTarget', { targetId })
      if (w?.result?.windowId !== undefined) {
        await cdp.call('Browser.setWindowBounds', { windowId: w.result.windowId, bounds: { windowState: 'normal' } })
      }
      await cdp.call('Page.bringToFront')
    } catch { /* 窗口置前台失败不影响后续重试 */ }
  }

  async function scrapeOnce(pageUrl, { budgetMs = 25000 } = {}) {
    const p = await ensureBrowser()
    const targets = await listTargets(p)
    let target = pendingTabId ? targets.find(t => t.id === pendingTabId && t.type === 'page') : null
    if (!target) {
      const r = await fetchImpl(`http://127.0.0.1:${p}/json/new?about:blank`, { method: 'PUT' })
      target = await r.json()
    }
    const cdp = await connectCdp(target.webSocketDebuggerUrl)
    let keepTab = false
    try {
      await cdp.call('Page.enable')
      await cdp.call('Runtime.enable')
      const curUrl = (await cdp.call('Runtime.evaluate', { expression: 'location.href', returnByValue: true })).result?.result?.value || ''
      // 复用扫码登录标签：若还在登录页，先原地等 6 秒让用户扫码跳转，避免频繁刷新换掉二维码；6 秒后再导航一次商品页（顺便探测是否已在别处登录）
      const reused = target.id === pendingTabId
      if (reused && /login\.taobao\.com/.test(curUrl)) {
        for (let i = 0; i < 6; i++) {
          await sleep(1000)
          const u2 = (await cdp.call('Runtime.evaluate', { expression: 'location.href', returnByValue: true })).result?.result?.value || ''
          if (!/login\.taobao\.com/.test(u2)) break
        }
        await cdp.call('Page.navigate', { url: pageUrl })
      } else if (reused || /about:blank/.test(curUrl) || !curUrl.includes('id=')) {
        await cdp.call('Page.navigate', { url: pageUrl })
      } else {
        await cdp.call('Page.reload')
      }
      const start = Date.now()
      while (Date.now() - start < budgetMs) {
        await sleep(1000)
        const ev = await cdp.call('Runtime.evaluate', { expression: PAGE_EXTRACT_JS, returnByValue: true }).catch(() => null)
        const val = ev?.result?.result?.value
        if (!val) continue
        let data
        try { data = JSON.parse(val) } catch { continue }
        if (data.isGone) {
          return { ok: false, code: 'ITEM_GONE', error: '该商品已下架或不存在（淘宝跳到了「宝贝不存在」页），请换一条在售商品链接。' }
        }
        const cur = String(data.url || '')
        if (/login\.taobao\.com|login\.tmall\.com/.test(cur)) {
          keepTab = true; pendingTabId = target.id
          await surfaceWindow(p, cdp, target.id)
          return { ok: false, code: 'NEED_LOGIN', error: '已弹出淘宝专用浏览器窗口，请用淘宝 App 扫码登录；登录成功后网页会自动继续，不用重复点。' }
        }
        if (/_____tmd_____|punish\?/.test(cur)) {
          keepTab = true; pendingTabId = target.id
          await surfaceWindow(p, cdp, target.id)
          return { ok: false, code: 'NEED_CAPTCHA', error: '触发了淘宝滑块验证：请到弹出的浏览器窗口拖动滑块完成验证，网页会自动重试。' }
        }
        const urls = [...new Set((data.urls || []).map(normalizeAlibabaImageUrl).filter(Boolean))]
        if (urls.length >= 1 && !/error\\./.test(cur)) {
          return { ok: true, title: (data.title || '').trim(), urls: urls.slice(0, 12) }
        }
      }
      keepTab = true
      return { ok: false, code: 'TIMEOUT', error: '商品页加载超时（20 秒未读到主图），可能是网络慢或页面结构变动，请稍后重试。' }
    } finally {
      cdp.close()
      if (!keepTab) {
        await fetchImpl(`http://127.0.0.1:${p}/json/close/${target.id}`).catch(() => {})
      }
    }
  }

  async function downloadToCache(itemId, urls) {
    await fs.mkdir(cacheDir, { recursive: true })
    const out = []
    const seen = new Set()
    for (const u of urls) {
      if (out.length >= 8) break
      const hash = createHash('sha1').update(u).digest('hex').slice(0, 10)
      if (seen.has(hash)) continue
      seen.add(hash)
      try {
        const r = await fetchImpl(u, { signal: AbortSignal.timeout(15000), headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36', Referer: 'https://item.taobao.com/' } })
        if (!r.ok) continue
        const ct = String(r.headers.get('content-type') || '').toLowerCase()
        let ext = ct.includes('png') ? 'png' : ct.includes('webp') ? 'webp' : ct.includes('jpeg') || ct.includes('jpg') ? 'jpg' : path.extname(new URL(u).pathname).slice(1).toLowerCase()
        if (!['jpg', 'jpeg', 'png', 'webp'].includes(ext)) continue
        if (ext === 'jpeg') ext = 'jpg'
        const buf = Buffer.from(await r.arrayBuffer())
        if (buf.length < 12000 || buf.length > 15 * 1024 * 1024) continue // 过滤小图标和空图
        const fname = `${itemId}-${hash}.${ext}`
        const full = path.join(cacheDir, fname)
        if (!existsSync(full)) await fs.writeFile(full, buf)
        out.push({ src: CACHE_ROUTE + fname, sourceUrl: u, bytes: buf.length, mime: `image/${ext === 'jpg' ? 'jpeg' : ext}` })
      } catch { /* 单张失败跳过 */ }
    }
    return out
  }

  async function handle(req, res, url, send) {
    const json = (code, obj) => { res.setHeader('Cache-Control', 'no-store'); return send(code, JSON.stringify(obj), '.json') }
    if (url.startsWith(CACHE_ROUTE) && (req.method === 'GET' || req.method === 'HEAD')) {
      const fname = url.slice(CACHE_ROUTE.length)
      if (!/^\d{8,20}-[0-9a-f]{10}\.(jpg|png|webp)$/.test(fname)) return json(404, { ok: false, error: 'Not found' })
      const full = path.join(cacheDir, fname)
      try {
        const buf = await fs.readFile(full)
        const ext = path.extname(fname).toLowerCase()
        res.setHeader('Cache-Control', 'max-age=3600')
        return send(200, buf, ext)
      } catch { return json(404, { ok: false, error: '缓存图片不存在，请重新抓取' }) }
    }
    if (url === '/api/taobao/images' && req.method === 'POST') {
      if (busy) return json(409, { ok: false, code: 'BUSY', error: '上一个淘宝页面正在读取中，请稍候…' })
      busy = true
      try {
        const chunks = []
        for await (const c of req) { chunks.push(c); if (Buffer.concat(chunks).length > 64 * 1024) throw Error('请求过大') }
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
        const item = await extractTaobaoItem(body.url, { fetchImpl })
        const scraped = scrapeOverride ? await scrapeOverride(item.pageUrl) : await scrapeOnce(item.pageUrl)
        if (!scraped.ok) {
          // 可恢复状态返回 200 + code，便于前端识别自动轮询
          return json(scraped.code === 'NEED_LOGIN' || scraped.code === 'NEED_CAPTCHA' ? 200 : 400, scraped)
        }
        const images = await downloadToCache(item.id, scraped.urls)
        if (!images.length) return json(400, { ok: false, code: 'NO_IMAGE', error: '页面读到了链接但原图下载失败，请换一条链接重试' })
        return json(200, { ok: true, itemId: item.id, title: scraped.title || `淘宝商品 ${item.id}`, images: images.map(({ mime, ...rest }) => rest) })
      } catch (e) {
        return json(400, { ok: false, error: e?.message || '抓取失败' })
      } finally {
        busy = false
      }
    }
    return json(404, { ok: false, error: 'Not found' })
  }

  // 供 /api/generate-model 直接读取已缓存的本地商品图
  async function readCachedImage(srcPath) {
    const m = new RegExp('^' + CACHE_ROUTE + '([A-Za-z0-9_-]+\\.(?:jpg|png|webp))$').exec(String(srcPath || ''))
    if (!m) return null
    const buf = await fs.readFile(path.join(cacheDir, m[1]))
    const ext = m[1].toLowerCase().endsWith('.png') ? 'png' : m[1].toLowerCase().endsWith('.webp') ? 'webp' : 'jpeg'
    return `data:image/${ext};base64,` + buf.toString('base64')
  }

  return { handle, readCachedImage, cacheDir, profileDir }
}

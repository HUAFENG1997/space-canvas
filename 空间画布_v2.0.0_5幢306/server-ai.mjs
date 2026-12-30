// AI 图生图本地服务：Key 只存服务端本地 ai.json（不进 Git / 发布包），成图持久化在本地 ai-gallery/ 目录。
import { readFile, writeFile, mkdir, readdir, unlink } from 'node:fs/promises'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import { spawn } from 'node:child_process'
import {
  defaultAiConfig, mergeAiConfig, publicAiConfig, buildAiPrompt,
  normalizeTier, nearestAspectRatio, sizedPixels, validateProviderUrl,
  buildSceneAnalysisPrompt, sanitizeSceneBrief
} from './src/ai-presets.js'

const MAX_BODY = 28 * 1024 * 1024
const MAX_IMAGE = 20 * 1024 * 1024
const ID_RE = /^\d{8}-\d{6}-[a-z0-9]{4}$/
const FILE_RE = /^\/ai-gallery\/([A-Za-z0-9_-]+\.(?:jpg|jpeg|png|webp))$/

export function parseDataUrl(value) {
  const m = /^data:image\/(jpeg|png);base64,([A-Za-z0-9+/=\r\n]+)$/.exec(String(value || ''))
  if (!m) throw Error('底图格式不正确，需要 PNG 或 JPG 的 dataURL')
  const buf = Buffer.from(m[2], 'base64')
  if (buf.length < 32) throw Error('底图内容为空或损坏')
  const isPng = buf[0] === 0x89 && buf[1] === 0x50
  const isJpg = buf[0] === 0xff && buf[1] === 0xd8
  if ((m[1] === 'png' && !isPng) || (m[1] === 'jpeg' && !isJpg)) throw Error('底图声明的格式与文件内容不符')
  if (buf.length > MAX_IMAGE) throw Error('底图超过 20 MB 上限')
  return { buf, ext: m[1] === 'png' ? 'png' : 'jpg', mime: m[1] === 'png' ? 'image/png' : 'image/jpeg' }
}

const BANANA_FIXED_SIZES = [
  '1024x1024', '832x1248', '1248x832', '864x1184', '1184x864',
  '896x1152', '1152x896', '768x1344', '1344x768', '1536x672'
]

// 遵循 Tripo v3 官方 image-to-image 参数约束（2026-12 核对）：
// - banana2: size ∈ {0.5K,1K,2K,4K} + aspect_ratio
// - banana_pro: size ∈ {1K,2K,4K} + aspect_ratio
// - banana: 仅固定像素 WxH + aspect_ratio
// - seedream_v5: 仅 size（2K/3K 或 3.69~10.40MP 的 WxH），不支持 aspect_ratio
// - chat_image_2 / 2.5: 仅 size（多档预设或满足规则的 WxH），不支持 aspect_ratio / quality 默认即可
export function buildTripoImageBody({ model = 'banana2', fileToken, prompt, w = 1440, h = 810, tier = '1K' } = {}) {
  const m = String(model || 'banana2').trim()
  const body = { model: m, input: fileToken, prompt, output_format: 'jpeg' }
  if (m.startsWith('banana')) {
    body.aspect_ratio = nearestAspectRatio(w, h)
    if (m === 'banana') {
      const r = w > 0 && h > 0 ? w / h : 16 / 9
      let best = BANANA_FIXED_SIZES[0], bestDiff = Infinity
      for (const s of BANANA_FIXED_SIZES) {
        const [bw, bh] = s.split('x').map(Number)
        const diff = Math.abs(Math.log(r / (bw / bh)))
        if (diff < bestDiff) { best = s; bestDiff = diff }
      }
      body.size = best
    } else {
      body.size = tier === '2K' ? '2K' : '1K'
    }
  } else if (m.startsWith('seedream')) {
    body.size = sizedPixels(w, h, tier === '2K' ? 6000000 : 3876000, 64, 10400000)
  } else if (/^chat_image_1(\.5)?$/.test(m)) {
    body.size = 'auto'
  } else if (m.startsWith('chat_image')) {
    body.size = sizedPixels(w, h, tier === '2K' ? 2200000 : 1050000, 16, 8294400)
  } else {
    body.size = sizedPixels(w, h, tier === '2K' ? 3876000 : 2000000, 64, 10400000)
  }
  return body
}

export function imageDimensions(buf) {
  if (buf.length >= 24 && buf[0] === 0x89 && buf[1] === 0x50) {
    return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) }
  }
  if (buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8) {
    let offset = 2
    while (offset + 9 < buf.length) {
      if (buf[offset] !== 0xff) { offset++; continue }
      const marker = buf[offset + 1]
      if (marker === 0xff) { offset++; continue }
      if (marker === 0xd8 || marker === 0xd9) { offset += 2; continue }
      const len = buf.readUInt16BE(offset + 2)
      if (len < 2) break
      if ((marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7) ||
          (marker >= 0xc9 && marker <= 0xcb) || (marker >= 0xcd && marker <= 0xcf)) {
        return { height: buf.readUInt16BE(offset + 5), width: buf.readUInt16BE(offset + 7) }
      }
      offset += 2 + len
    }
  }
  return { width: 0, height: 0 }
}

function sniffExt(buf, fallback = 'jpg') {
  if (buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8) return 'jpg'
  if (buf.length >= 4 && buf[0] === 0x89 && buf[1] === 0x50) return 'png'
  if (buf.length >= 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'webp'
  return fallback
}

function stamp(date = new Date()) {
  const p = n => String(n).padStart(2, '0')
  return `${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}-${p(date.getHours())}${p(date.getMinutes())}${p(date.getSeconds())}`
}

function cleanError(text, key) {
  let s = String(text || '未知错误')
  if (key) s = s.split(key).join('***')
  return s.replace(/[A-Za-z0-9+/]{80,}={0,2}/g, '[长编码已省略]').slice(0, 500)
}

function friendlyHttpError(status, raw, key) {
  let msg = raw
  try {
    const j = JSON.parse(raw)
    msg = j?.error?.message || j?.message || raw
    const code = j?.error?.code || j?.code
    if (status === 401 || code === 'AuthenticationError') msg = 'API Key 无效或与此接口地址不匹配（401）：' + msg
    else if (status === 429 || code === 'RateLimitExceeded') msg = '请求太频繁或达到套餐并发上限（429），请稍等几秒再点生成'
    else if (/UnsupportedModel|ModelNotOpen|model.*not.*(support|open)/i.test(String(code) + ' ' + msg)) {
      msg = '当前模型在此通道不可用（套餐通道只支持部分模型，请用套餐内模型如 doubao-seedream-5-0-flash-260915，或切换到按量通道）：' + msg
    }
  } catch {}
  if (status === 402 || code === 2010 || /余额不足|Insufficient balance|Overdue/i.test(String(msg))) {
    msg = '账户余额或套餐额度不足（Tripo 连上传底图也要求余额大于 0，请先到对应平台充值，或在「出图接口」切回火山套餐通道）：' + msg
  }
  return Error(`AI 接口返回错误（HTTP ${status}）：${cleanError(msg, key)}`)
}

async function readBody(req, limit = MAX_BODY) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > limit) throw Error('请求体过大')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(done, ms)
    function onAbort() { clearTimeout(timer); reject(signal.reason || Error('已取消')) }
    function done() { signal?.removeEventListener('abort', onAbort); resolve() }
    signal?.addEventListener('abort', onAbort, { once: true })
    if (signal?.aborted) onAbort()
  })
}

async function fetchWithTimeout(fetchImpl, url, init, ms, signal) {
  const signals = [AbortSignal.timeout(ms)]
  if (signal) signals.push(signal)
  return fetchImpl(url, { ...init, signal: signals.length === 1 ? signals[0] : AbortSignal.any(signals) })
}


// 从视觉模型返回文本中稳健提取 JSON（兼容 ```json 包裹或前后解释文字）
export function parseVisionJson(text) {
  const t = String(text || '').replace(/```json|```/gi, '').trim()
  const a = t.indexOf('{'), b = t.lastIndexOf('}')
  if (a < 0 || b <= a) return null
  try { return sanitizeSceneBrief(JSON.parse(t.slice(a, b + 1))) } catch { return null }
}

function defaultOpenFolder(dir) {
  const platform = process.platform
  const cmd = platform === 'win32' ? 'explorer.exe' : platform === 'darwin' ? 'open' : 'xdg-open'
  const child = spawn(cmd, [dir], { detached: true, stdio: 'ignore' })
  child.on('error', () => {})
  child.unref()
}

export function createAiStudio({ root, fetchImpl = fetch, openFolderImpl = null } = {}) {
  const configFile = path.join(root, 'ai.json')
  const galleryDir = path.join(root, 'ai-gallery')

  async function readConfig() {
    let raw
    try {
      raw = await readFile(configFile, 'utf8')
    } catch (e) {
      if (e.code !== 'ENOENT') throw Error('读取 ai.json 失败：' + e.message)
      const fresh = mergeAiConfig(defaultAiConfig())
      await mkdir(path.dirname(configFile), { recursive: true })
      await writeFile(configFile, JSON.stringify(fresh, null, 2), 'utf8')
      return fresh
    }
    try {
      return mergeAiConfig(JSON.parse(raw))
    } catch (e) {
      if (e instanceof SyntaxError) throw Error('ai.json 的 JSON 格式写错了，请检查标点（不能写注释）：' + e.message)
      throw e
    }
  }

  function effectiveKey(p) {
    if (p.apiKey) return p.apiKey
    return process.env.AI_IMAGE_API_KEY ||
      (p.kind === 'tripo' ? process.env.TRIPO_API_KEY : process.env.ARK_API_KEY) || ''
  }

  async function callArk({ p, apiKey, model, prompt, dataUrl, tier, signal }) {
    const base = p.baseUrl.replace(/\/+$/, '')
    const size = p.sizes?.[tier] || tier
    const baseBody = { model, prompt, image: dataUrl, size }
    const t0 = Date.now()
    let resp
    // 默认要 b64_json 省去二次下载 URL；个别中转不支持时退回 URL 下载
    resp = await fetchWithTimeout(fetchImpl, `${base}/images/generations`, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...baseBody, watermark: false, response_format: 'b64_json' })
    }, p.timeoutMs, signal)
    if (resp.status === 400) {
      const raw400 = await resp.clone().text()
      if (/response_format|watermark/i.test(raw400)) {
        resp = await fetchWithTimeout(fetchImpl, `${base}/images/generations`, {
          method: 'POST',
          headers: { Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json' },
          body: JSON.stringify(baseBody)
        }, p.timeoutMs, signal)
      }
    }
    if (!resp.ok) throw friendlyHttpError(resp.status, await resp.text(), apiKey)
    const body = await resp.json()
    const item = Array.isArray(body?.data) ? body.data[0] : null
    if (!item) throw Error('AI 接口未返回图片数据：' + cleanError(JSON.stringify(body).slice(0, 200), apiKey))
    const apiMs = Date.now() - t0
    let bytes
    if (item.b64_json) {
      bytes = Buffer.from(item.b64_json, 'base64')
    } else if (item.url) {
      const r2 = await fetchWithTimeout(fetchImpl, item.url, {}, 60000, signal)
      if (!r2.ok) throw Error('下载生成图片失败（HTTP ' + r2.status + '）')
      bytes = Buffer.from(await r2.arrayBuffer())
    } else {
      throw Error('AI 接口返回中没有 b64_json 或 url 字段')
    }
    return { bytes, apiMs, extraMs: 0, outSize: item.size || '', usage: body.usage || null }
  }

  async function callTripo({ p, apiKey, model, prompt, src, w, h, tier, signal }) {
    const base = p.baseUrl.replace(/\/+$/, '')
    const t0 = Date.now()
    // 1. 上传底图拿 file_token（Tripo 要求账户余额 > 0 才允许上传）
    const form = new FormData()
    form.append('file', new Blob([src.buf], { type: src.mime }), 'base.' + src.ext)
    const up = await fetchWithTimeout(fetchImpl, `${base}/files`, {
      method: 'POST', headers: { Authorization: 'Bearer ' + apiKey }, body: form
    }, 60000, signal)
    const upBody = await up.json().catch(() => ({}))
    if (!up.ok || upBody.code !== 0 || !upBody.data?.file_token) {
      throw friendlyHttpError(up.status || 400, JSON.stringify(upBody).slice(0, 400), apiKey)
    }
    const uploadMs = Date.now() - t0
    // 2. 按官方文档分模型组装参数（banana 系列才有 aspect_ratio；seedream / chat_image 只传 size）
    const body = buildTripoImageBody({ model, fileToken: upBody.data.file_token, prompt, w, h, tier })
    const tCreate = Date.now()
    const postTask = payload => fetchWithTimeout(fetchImpl, `${base}/generation/image-to-image`, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    }, 60000, signal)
    let created = await postTask(body)
    if (created.status === 400 && body.size && model.startsWith('banana')) {
      // 个别 banana 网关拒绝 size 与 aspect_ratio 同时出现，退回仅 aspect_ratio
      delete body.size
      created = await postTask(body)
    } else if (created.status === 400 && model.startsWith('seedream')) {
      body.size = '2K'
      created = await postTask(body)
    }
    const createRaw = await created.text()
    let createJson = null
    try { createJson = JSON.parse(createRaw) } catch {}
    if (!created.ok || (createJson && typeof createJson.code === 'number' && createJson.code !== 0)) {
      throw friendlyHttpError(created.ok ? 400 : created.status, createRaw, apiKey)
    }
    const taskId = createJson?.data?.task_id
    if (!taskId) throw Error('Tripo 未返回 task_id：' + cleanError(createRaw, apiKey))
    // 3. 轮询任务（1.5 秒一次）
    const deadline = Date.now() + p.timeoutMs
    while (Date.now() < deadline) {
      await sleep(1500, signal)
      const q = await fetchWithTimeout(fetchImpl, `${base}/tasks/${encodeURIComponent(taskId)}`, {
        headers: { Authorization: 'Bearer ' + apiKey }
      }, 30000, signal)
      const qRaw = await q.text()
      let qJson = null
      try { qJson = JSON.parse(qRaw) } catch {}
      if (!q.ok || (qJson && typeof qJson.code === 'number' && qJson.code !== 0)) {
        throw friendlyHttpError(q.ok ? 400 : q.status, qRaw, apiKey)
      }
      const data = qJson?.data
      if (!data) continue
      if (data?.status === 'success') {
        const url = data.output?.generated_image_url ||
          (typeof data.output === 'string' ? data.output : Object.values(data.output || {}).find(v => typeof v === 'string' && v.startsWith('http')))
        if (!url) throw Error('Tripo 任务成功但未找到图片下载地址')
        const rImg = await fetchWithTimeout(fetchImpl, url, {}, 60000, signal)
        if (!rImg.ok) throw Error('下载 Tripo 成图失败（HTTP ' + rImg.status + '）')
        const bytes = Buffer.from(await rImg.arrayBuffer())
        return {
          bytes, apiMs: Date.now() - tCreate, extraMs: uploadMs,
          outSize: '', usage: { credits_consumed: data.credits_consumed ?? null }
        }
      }
      if (data?.status === 'failed' || data?.status === 'cancelled') {
        throw Error('Tripo 任务失败：' + cleanError(data.error_message || data.message || JSON.stringify(data).slice(0, 200), apiKey))
      }
    }
    throw Error(`Tripo 出图超过 ${Math.round(p.timeoutMs / 1000)} 秒未完成，已停止等待`)
  }


  // 智能流水线第 1 步：视觉大模型看底图写「现场勘察报告」。失败或超时返回 null，绝不阻断出图。
  async function analyzeScene({ p, apiKey, analysisDataUrl, visionModel, signal }) {
    const base = p.baseUrl.replace(/\/+$/, '')
    try {
      const resp = await fetchWithTimeout(fetchImpl, `${base}/chat/completions`, {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: visionModel || 'doubao-seed-2.1-lite',
          thinking: { type: 'disabled' },
          max_tokens: 450,
          messages: [{
            role: 'user',
            content: [
              { type: 'image_url', image_url: { url: analysisDataUrl } },
              { type: 'text', text: buildSceneAnalysisPrompt() }
            ]
          }]
        })
      }, 25000, signal)
      if (!resp.ok) return null
      const body = await resp.json()
      const content = body?.choices?.[0]?.message?.content
      return parseVisionJson(typeof content === 'string' ? content : '')
    } catch { return null }
  }

  async function render(req, res, body, send) {
    const t0 = Date.now()
    const src = parseDataUrl(body.image)
    const { width: w, height: h } = imageDimensions(src.buf)
    const tier = normalizeTier(body.tier)
    const cfg = await readConfig()
    const providerId = body.provider && cfg.providers[body.provider] ? body.provider : cfg.active
    const p = cfg.providers[providerId]
    const apiKey = effectiveKey(p)
    if (!apiKey) throw Error(`「${p.label}」还没填 API Key。请点面板里的「接口设置」填入并保存，或直接编辑项目目录下的 ai.json。`)
    validateProviderUrl(p.baseUrl, apiKey, p.kind)
    const model = (typeof body.model === 'string' && body.model.trim()) || p.model
    if (!model) throw Error('模型 ID 不能为空，请填写模型名')
    const override = typeof body.promptOverride === 'string' ? body.promptOverride.trim() : ''
    if (override.length > 3200) throw Error('自定义提示词过长，请控制在 3200 字以内')
    if (override && override.length < 10) throw Error('自定义提示词太短，无法保证结构保留；请补充内容或恢复专业默认提示词')
    const controller = new AbortController()
    const onClose = () => { if (!res.writableEnded) controller.abort(Error('用户取消了本次出图')) }
    res.on('close', onClose)
    let out, prompt = '', promptSource = override ? 'custom' : 'template', sceneBrief = null, visionMs = 0
    try {
      if (!override && body.smartPrompt !== false && p.kind !== 'tripo') {
        let analysisDataUrl = body.image
        if (body.analysisImage) { try { parseDataUrl(body.analysisImage); analysisDataUrl = body.analysisImage } catch {} }
        const tv = Date.now()
        sceneBrief = await analyzeScene({ p, apiKey, analysisDataUrl, visionModel: cfg.smartVisionModel, signal: controller.signal })
        visionMs = Date.now() - tv
        if (sceneBrief) promptSource = 'vision-smart'
      }
      if (controller.signal.aborted) { res.off('close', onClose); return }
      prompt = override || buildAiPrompt({
        style: body.style, mood: body.mood || 'day', extra: body.extra, lensMm: Number(body.lensMm) || 0,
        roomName: String(body.roomName || '').slice(0, 40), roomKind: String(body.roomKind || '').slice(0, 30),
        sceneBrief
      })
      const args = { p, apiKey, model, prompt, dataUrl: body.image, src, w, h, tier, signal: controller.signal }
      out = p.kind === 'tripo' ? await callTripo(args) : await callArk(args)
    } catch (e) {
      if (controller.signal.aborted && !res.writableEnded) return
      throw e
    } finally {
      res.off('close', onClose)
    }
    const elapsedMs = Date.now() - t0
    const ext = sniffExt(out.bytes, 'jpg')
    const id = `${stamp()}-${randomBytes(2).toString('hex')}`
    await mkdir(galleryDir, { recursive: true })
    const resultName = `${id}.${ext}`
    const sourceName = `${id}-base.${src.ext}`
    await Promise.all([
      writeFile(path.join(galleryDir, resultName), out.bytes),
      writeFile(path.join(galleryDir, sourceName), src.buf)
    ])
    const record = {
      id, createdAt: new Date().toISOString(), provider: providerId, providerLabel: p.label,
      model, tier, style: body.style || 'keep', mood: body.mood || 'day', extra: String(body.extra || '').slice(0, 600),
      customPrompt: !!override, promptSource, sceneBrief, visionMs,
      outSize: out.outSize, elapsedMs, apiMs: out.apiMs, extraMs: out.extraMs || 0,
      usage: out.usage, ext, baseExt: src.ext, prompt
    }
    await writeFile(path.join(galleryDir, `${id}.json`), JSON.stringify(record, null, 2), 'utf8')
    const { prompt: _prompt, ...publicFields } = record
    const payload = {
      ...publicFields,
      resultUrl: '/ai-gallery/' + resultName, sourceUrl: '/ai-gallery/' + sourceName
    }
    send(200, JSON.stringify({ ok: true, item: payload }), '.json')
  }

  async function listGallery(send) {
    let names = []
    try { names = await readdir(galleryDir) } catch (e) { if (e.code !== 'ENOENT') throw e }
    const jsonFiles = names.filter(n => /^[\w-]+\.json$/.test(n)).slice(0, 500)
    const items = []
    await Promise.all(jsonFiles.map(async name => {
      try {
        const r = JSON.parse(await readFile(path.join(galleryDir, name), 'utf8'))
        if (!ID_RE.test(r.id)) return
        items.push({
          id: r.id, createdAt: r.createdAt, providerLabel: r.providerLabel, model: r.model,
          tier: r.tier, outSize: r.outSize, elapsedMs: r.elapsedMs, extra: r.extra,
          promptSource: r.promptSource || (r.customPrompt ? 'custom' : 'template'),
          resultUrl: `/ai-gallery/${r.id}.${r.ext}`, sourceUrl: `/ai-gallery/${r.id}-base.${r.baseExt}`
        })
      } catch {}
    }))
    items.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
    send(200, JSON.stringify({ ok: true, items: items.slice(0, 100), dirName: 'ai-gallery' }), '.json')
  }

  async function deleteItem(req, send) {
    const body = JSON.parse(await readBody(req, 65536) || '{}')
    const id = String(body.id || '')
    if (!ID_RE.test(id)) throw Error('画廊编号不合法')
    const safeUnlink = async name => { try { await unlink(path.join(galleryDir, name)) } catch {} }
    let ext = 'jpg', baseExt = 'jpg'
    try {
      const meta = JSON.parse(await readFile(path.join(galleryDir, `${id}.json`), 'utf8'))
      ext = meta.ext || 'jpg'; baseExt = meta.baseExt || 'jpg'
    } catch {}
    await Promise.all([
      safeUnlink(`${id}.json`), safeUnlink(`${id}.${ext}`), safeUnlink(`${id}-base.${baseExt}`),
      safeUnlink(`${id}.png`), safeUnlink(`${id}.webp`)
    ])
    send(200, JSON.stringify({ ok: true }), '.json')
  }

  return async function handleAi(req, res, send, url) {
    try {
      if (url === '/ai-gallery/') return send(404, 'Not found')
      const fileMatch = FILE_RE.exec(url)
      if (fileMatch && req.method === 'GET') {
        try {
          const buf = await readFile(path.join(galleryDir, fileMatch[1]))
          return send(200, buf, path.extname(fileMatch[1]).toLowerCase())
        } catch (e) {
          return send(e.code === 'ENOENT' ? 404 : 500, 'Not found')
        }
      }
      if (url === '/api/ai/config' && req.method === 'GET') {
        return send(200, JSON.stringify(publicAiConfig(await readConfig())), '.json')
      }
      if (url === '/api/ai/config' && req.method === 'POST') {
        const patch = JSON.parse(await readBody(req, 2 * 1024 * 1024) || '{}')
        const next = mergeAiConfig(await readConfig(), patch)
        await writeFile(configFile, JSON.stringify(next, null, 2), 'utf8')
        return send(200, JSON.stringify(publicAiConfig(next)), '.json')
      }
      if (url === '/api/ai/render' && req.method === 'POST') {
        return await render(req, res, JSON.parse(await readBody(req) || '{}'), send)
      }
      if (url === '/api/ai/gallery' && req.method === 'GET') {
        return await listGallery(send)
      }
      if (url === '/api/ai/gallery-delete' && req.method === 'POST') {
        return await deleteItem(req, send)
      }
      if (url === '/api/ai/open-gallery' && req.method === 'POST') {
        await mkdir(galleryDir, { recursive: true })
        ;(openFolderImpl || defaultOpenFolder)(galleryDir)
        return send(200, JSON.stringify({ ok: true }), '.json')
      }
      send(404, JSON.stringify({ ok: false, error: 'Not found' }), '.json')
    } catch (e) {
      const msg = e?.message === '请求体过大' ? '底图文件过大，请重试' : cleanError(e?.message || '出图失败')
      send(400, JSON.stringify({ ok: false, error: msg }), '.json')
    }
  }
}

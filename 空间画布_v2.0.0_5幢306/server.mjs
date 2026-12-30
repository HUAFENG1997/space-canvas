import { createServer } from 'node:http'
import { createHash } from 'node:crypto'
import { lstat, readFile, writeFile, rename, mkdir, rm, copyFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { validateProject } from './src/validate.js'
import { createStudio } from './scripts/studio.mjs'
import { createAiStudio } from './server-ai.mjs'
import { createTaobaoApi } from './server-taobao.mjs'

import { scans } from './src/catalog.js'
import { library } from './src/library.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const host = '127.0.0.1'
const mime = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.webp': 'image/webp', '.pdf': 'application/pdf',
  '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json', '.bin': 'application/octet-stream',
  '.ktx2': 'image/ktx2', '.hdr': 'image/vnd.radiance'
}
// 素材库根目录：优先项目内自带的裁剪目录，其次本机完整库（发布包只带用到的模型，本机可换全库素材）
const ASSET_ROOT = process.env.SPACE_ASSET_ROOT || 'D:/装修'
const LOONG_ROOTS = [path.join(here, 'models-loong'), path.join(ASSET_ROOT, 'loong-model')]
const CC0_ROOTS = [path.join(here, 'models-cc0'), path.join(ASSET_ROOT, '模型库')]

async function ordinary(file, dir = false, size = 0) {
  const stat = await lstat(file)
  if (dir ? !stat.isDirectory() : !stat.isFile() || stat.size > size) throw Error('文件类型或大小不符合要求')
}

async function hasLocal(root) {
  const folder = path.join(root, 'private')
  try {
    await ordinary(folder, true)
    await lstat(path.join(folder, 'project.json'))
    return true
  } catch (e) {
    if (e.code === 'ENOENT') return false
    throw Error('请检查 private 目录，不能使用符号链接')
  }
}

async function checkAsset(folder, name) {
  const directory = path.join(folder, 'assets')
  await ordinary(directory, true)
  const file = path.join(directory, name)
  await ordinary(file, false, 32 * 1024 * 1024)
  return file
}

// floor: '' 取根目录；'f2' 取 private/f2（5幢306 两层拆成两个单层项目，见 docs/FLOORS.md）
export async function loadProject({ root = here, example = false, floor = '' } = {}) {
  const f2 = floor === 'f2'
  const source = !example && await hasLocal(root) ? (f2 ? 'private/f2' : 'private') : 'example'
  const folder = path.join(root, source)
  const file = path.join(folder, 'project.json')
  let input
  try {
    await ordinary(folder, true)
    await ordinary(file, false, 4 * 1024 * 1024)
    input = JSON.parse(await readFile(file, 'utf8'))
  } catch {
    throw Error('检查 ' + source + '/project.json 的 JSON 格式、大小和文件类型。')
  }
  const baseProject = validateProject(input)
  // 可选户型覆盖层 structure.json：正交矩形房间级改墙/分房/门窗，原 project.json 不动；无效覆盖层只告警不阻塞启动
  let structure = null
  try {
    const sfile = path.join(folder, 'structure.json')
    await ordinary(sfile, false, 4 * 1024 * 1024)
    const parsed = JSON.parse(await readFile(sfile, 'utf8'))
    if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.rooms)) throw Error('结构须为 {version:1, rooms:[...]}')
    const merged = validateProject({ ...baseProject, rooms: parsed.rooms })
    structure = { version: 1, savedAt: parsed.savedAt || null, rooms: merged.rooms }
  } catch (e) {
    if (e && e.code !== 'ENOENT') console.warn('[structure] 忽略无效 structure.json：' + e.message)
  }
  const project = structure ? { ...baseProject, rooms: structure.rooms } : baseProject
  // 可选的家具摆位文件（4180 协议 v1 没有家具字段；furniture.json 由 scripts/import-v2.py 从 4179 摆位转换）
  let furniture = null
  try {
    const ffile = path.join(folder, 'furniture.json')
    await ordinary(ffile, false, 1024 * 1024)
    furniture = JSON.parse(await readFile(ffile, 'utf8'))
  } catch {}
  const files = [...project.materials.map(m => m.texture), ...project.rooms.map(r => r.drawing)]
  const assets = new Set(files.filter(Boolean))
  try {
    await Promise.all([...assets].map(name => checkAsset(folder, name)))
  } catch {
    throw Error('检查 ' + source + '/assets 中的图纸和贴图，须存在且为 32 MiB 以内的普通文件。')
  }
  // 手工编辑覆盖层（在页面里改的家具增删改/换模型写这里；furniture.json 保持只读基线）
  let edits = null
  try {
    const efile = path.join(folder, 'edits.json')
    await ordinary(efile, false, 2 * 1024 * 1024)
    const parsed = JSON.parse(await readFile(efile, 'utf8'))
    if (parseEdits(parsed)) edits = parseEdits(parsed)
  } catch {}
  return { source, project, baseProject, structure, assets, furniture, edits, folder }
}

// ---- 素材库目录（loong 白模 + CC0 模型库） ----------------------------------
async function isFile(file) {
  try { await ordinary(file, false, 256 * 1024 * 1024); return true } catch { return false }
}
async function readJson(file) {
  try { return JSON.parse(await readFile(file, 'utf8')) } catch { return null }
}
function loongEntry(item, base, prefix) {
  const d = item.dimensions || {}
  const raw = String(item.file || '')
  const file = /^(models|units)\//.test(raw) ? raw : prefix + raw
  if (!/^(models|units)\/[A-Za-z0-9_.-]+\.glb$/.test(file)) return null
  return {
    id: item.id, name: [item.name, item.label].filter(Boolean).join(' ').trim(), category: item.category || '',
    file, actions: Number(item.actions) || 0,
    w: Number(d.width) || .5, h: Number(d.height) || .5, d: Number(d.depth) || .5,
    origin: 'loong-model', source: 'loong'
  }
}
function cc0Entry(item) {
  const entry = String(item.entry || '')
  if (!/^[A-Za-z0-9_.-]+\.(glb|gltf)$/.test(entry)) return null
  const size = Array.isArray(item.size) ? item.size : [.5, .5, .5]
  const real = Array.isArray(item.realSize) ? item.realSize : null
  // CC0 清单的 size 是 GLB 原始包围盒 [宽,高,深]；realSize 是实物尺寸（mint 部分被归一化过，仅作参考）
  const w = (real ? real[0] : size[0]) || .5, h = (real ? real[1] : size[1]) || .5, d = (real ? real[2] : size[2]) || .5
  return {
    id: item.id, name: item.nameZh ? item.nameZh + ' · ' + item.name : String(item.name || item.id),
    category: item.category || '', entry, actions: 0, origin: item.origin || '', style: item.style || '',
    w: Number(w) || .5, h: Number(h) || .5, d: Number(d) || .5, source: 'cc0'
  }
}
async function buildAssets(folder = null) {
  const out = { loong: [], cc0: [], user: [] }
  for (const dir of LOONG_ROOTS) {
    const main = await readJson(path.join(dir, 'catalog.json'))
    const units = await readJson(path.join(dir, 'units', 'catalog.json'))
    if (!Array.isArray(main) && !Array.isArray(units)) continue
    const seen = new Set()
    const all = [...(main || []).map(it => [it, 'models/']), ...(units || []).map(it => [it, 'units/'])]
    for (const [item, prefix] of all) {
      const entry = loongEntry(item, dir, prefix)
      if (!entry || seen.has(entry.id)) continue
      if (!(await isFile(path.join(dir, entry.file)))) continue
      seen.add(entry.id)
      out.loong.push(entry)
    }
    break
  }
  for (const dir of CC0_ROOTS) {
    const manifest = await readJson(path.join(dir, 'manifest.json'))
    if (!Array.isArray(manifest?.models)) continue
    for (const item of manifest.models) {
      const entry = cc0Entry(item)
      if (!entry) continue
      if (!(await isFile(path.join(dir, entry.id, entry.entry)))) continue
      out.cc0.push(entry)
    }
    break
  }
  // 我的模型：private/imported.json + private/imported/<id>.glb（本地导入 / 商品图生成）
  if (folder) {
    for (const item of await readImported(folder)) {
      if (!(await isFile(path.join(folder, 'imported', item.id + '.glb')))) continue
      out.user.push({
        id: item.id, name: String(item.name || '我的模型').slice(0, 60), category: item.source === 'ai' ? 'AI 生成' : '本地导入',
        actions: 0, w: Number(item.w) || 1, h: Number(item.h) || 1, d: Number(item.d) || 1,
        origin: 'user', source: 'user'
      })
    }
  }
  return out
}

// ---- edits.json 校验与落盘 ---------------------------------------------------
const EDIT_KEYS = new Set(['t', 'x', 'z', 'w', 'd', 'h', 'r', 'model', 'name'])
function cleanNumber(value, fallback = null) {
  const n = Number(value)
  return Number.isFinite(n) ? Math.round(n * 1000) / 1000 : fallback
}
export function parseEdits(input) {
  if (!input || typeof input !== 'object' || input.version !== 1 || !input.rooms || typeof input.rooms !== 'object') return null
  const rooms = {}
  for (const [roomId, items] of Object.entries(input.rooms)) {
    if (!/^[A-Za-z0-9_-]{1,40}$/.test(roomId) || !Array.isArray(items) || items.length > 200) return null
    rooms[roomId] = []
    for (const raw of items) {
      if (!raw || typeof raw !== 'object') return null
      const item = {}
      for (const key of Object.keys(raw)) if (EDIT_KEYS.has(key)) item[key] = raw[key]
      if (typeof item.t !== 'string' || !/^[a-z0-9_-]{1,24}$/i.test(item.t)) return null
      item.x = cleanNumber(item.x); item.z = cleanNumber(item.z)
      item.r = cleanNumber(item.r, 0) ?? 0
      item.w = cleanNumber(item.w, .5) ?? .5; item.d = cleanNumber(item.d, .5) ?? .5; item.h = cleanNumber(item.h, .5) ?? .5
      if ([item.x, item.z, item.w, item.d, item.h].some(v => v === null || Math.abs(v) > 60)) return null
      if (item.w < 0 || item.d < 0 || item.h <= 0) return null
      if (item.model !== undefined) {
        if (typeof item.model !== 'string' || !/^(loong|cc0|user):[A-Za-z0-9_.-]{1,80}$/.test(item.model)) return null
      } else delete item.model
      if (item.name !== undefined) {
        if (typeof item.name !== 'string' || item.name.length > 60) delete item.name
      }
      rooms[roomId].push(item)
    }
  }
  return { version: 1, savedAt: new Date().toISOString(), rooms }
}
async function writeEdits(folder, payload) {
  await mkdir(folder, { recursive: true })
  const file = path.join(folder, 'edits.json')
  const prev = path.join(folder, 'edits.prev.json')
  try { await rename(file, prev) } catch {}
  const tmp = path.join(folder, 'edits.tmp.json')
  await writeFile(tmp, JSON.stringify(payload, null, 1), 'utf8')
  await rename(tmp, file)
}
async function writeStructure(folder, payload) {
  await mkdir(folder, { recursive: true })
  const file = path.join(folder, 'structure.json')
  const prev = path.join(folder, 'structure.prev.json')
  // 用 copyFile 原地覆盖备份，不先 rm（避免触发环境的安全删除配额，也不产生文件删除空窗）
  try { await copyFile(file, prev) } catch (e) { if (e?.code !== 'ENOENT') throw e }
  const tmp = path.join(folder, 'structure.tmp.json')
  await writeFile(tmp, JSON.stringify(payload, null, 1), 'utf8')
  await rename(tmp, file)
}
async function revertStructure(folder) {
  const file = path.join(folder, 'structure.json')
  const prev = path.join(folder, 'structure.prev.json')
  try { await rename(file, prev) } catch (e) { if (e?.code !== 'ENOENT') throw e }
}
async function readBody(req, limit = 4 * 1024 * 1024) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > limit) throw Error('too large')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}

// ---- 我的模型：本地 GLB 导入 + 商品图生成（Meshy 图生 3D） --------------------------
const MAX_MODEL = 80 * 1024 * 1024
const MAX_IMAGE = 28 * 1024 * 1024
function cleanModelName(raw, fallback = '我的模型') {
  const s = String(raw || '').replace(/\.(glb|gltf)$/i, '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40)
  return s || fallback
}
async function readRaw(req, limit) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > limit) throw Error('too large')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}
async function readImported(folder) {
  const list = await readJson(path.join(folder, 'imported.json'))
  return Array.isArray(list) ? list.filter(x => x && /^[A-Za-z0-9_-]{1,60}$/.test(x.id || '')) : []
}
async function writeImported(folder, list) {
  await mkdir(folder, { recursive: true })
  const tmp = path.join(folder, 'imported.tmp.json')
  await writeFile(tmp, JSON.stringify(list, null, 1), 'utf8')
  await rename(tmp, path.join(folder, 'imported.json'))
}
async function saveImported(folder, { name, buffer, source }) {
  const id = 'u-' + createHash('sha1').update(name + Date.now() + Math.random()).digest('hex').slice(0, 10)
  await mkdir(path.join(folder, 'imported'), { recursive: true })
  await writeFile(path.join(folder, 'imported', id + '.glb'), buffer)
  const list = await readImported(folder)
  list.push({ id, name, source, w: 1, h: 1, d: 1, at: new Date().toISOString() })
  await writeImported(folder, list)
  return { id, name, source, w: 1, h: 1, d: 1 }
}
async function meshyConfig(dir = here) {
  const file = await readJson(path.join(dir, 'ai3d.json'))
  const key = process.env.MESHY_API_KEY || (typeof file?.meshyKey === 'string' ? file.meshyKey.trim() : '')
  const base = String(process.env.MESHY_BASE || file?.meshyBase || 'https://api.meshy.cn/openapi/v2').replace(/\/+$/, '')
  const model = process.env.MESHY_MODEL || file?.meshyModel || 'meshy-7.5'
  return { key, base, model }
}

// 图生 3D 模型白名单与 P 系列默认面数上限（官方 v3 文档 2026-12 核对）
const MODEL_3D_MODELS = new Set(['P1-20260311', 'P2-20260801', 'v3.5-20261108', 'v3.1-20260211', 'v3.0-20250812'])

export async function modelGenConfig(dir = here) {
  const file = (await readJson(path.join(dir, 'ai3d.json'))) || {}
  const aiFile = (await readJson(path.join(dir, 'ai.json'))) || {}
  const tp = aiFile?.providers?.tripo || {}
  const explicit = String(process.env.MODEL_3D_PROVIDER || file.provider || '').trim().toLowerCase()
  const provider = explicit === 'meshy' || (!explicit && (file.meshyKey || process.env.MESHY_API_KEY)) ? 'meshy' : 'tripo'
  if (provider === 'meshy') return { provider, ...(await meshyConfig(dir)) }
  // 默认直接复用 ai.json 里已保存的 Tripo Key；也可用 ai3d.json 的 tripoKey 或环境变量覆盖
  const key = String(process.env.TRIPO_API_KEY || file.tripoKey || tp.apiKey || '').trim()
  const base = String(process.env.TRIPO_BASE || file.tripoBase || tp.baseUrl || 'https://openapi.tripo3d.com/v3').replace(/\/+$/, '')
  const model = String(process.env.TRIPO_3D_MODEL || file.tripoModel || 'P1-20260311').trim()
  return { provider, key, base, model }
}

export function buildTripoModelBody({ model = 'P1-20260311', fileToken, faceLimit = 0 } = {}) {
  const m = String(model || 'P1-20260311').trim()
  const body = { model: m, input: fileToken, texture: true, pbr: true, auto_size: true, texture_quality: 'standard', delight: true }
  if (m.startsWith('P1')) body.face_limit = faceLimit || 18000
  else if (m.startsWith('P2')) body.face_limit = faceLimit || 25000
  else if (faceLimit >= 20000) body.face_limit = faceLimit
  return body
}

function cleanTriposError(text, key) {
  let s = String(text || '请求失败')
  if (key) s = s.split(key).join('***')
  return s.slice(0, 300)
}

async function tripoJson(cfg, pathname, { method = 'GET', body = null, timeoutMs = 60000, form = null } = {}) {
  const headers = { Authorization: 'Bearer ' + cfg.key }
  if (body) headers['Content-Type'] = 'application/json'
  const res = await fetch(cfg.base + pathname, {
    method, headers, body: form || (body ? JSON.stringify(body) : undefined), signal: AbortSignal.timeout(timeoutMs)
  })
  const raw = await res.text()
  let j = null
  try { j = JSON.parse(raw) } catch {}
  if (!res.ok || !j || (typeof j.code === 'number' && j.code !== 0)) {
    const code = j?.code
    const msg = j?.message || cleanTriposError(raw, cfg.key)
    if (code === 2010 || res.status === 402 || /insufficient balance/i.test(msg)) {
      throw Error('Tripo 账户余额不足：请充值后再试（' + msg + '）')
    }
    if (res.status === 401 || code === 2001) throw Error('Tripo API Key 无效或已过期（401），请检查 ai.json 里的 tripo.apiKey')
    throw Error(`Tripo 接口返回错误（HTTP ${res.status}${code ? ' / ' + code : ''}）：${msg}`)
  }
  return j
}
async function meshyFetch(cfg, pathname, init = {}) {
  const res = await fetch(cfg.base + pathname, {
    ...init, headers: { Authorization: 'Bearer ' + cfg.key, 'Content-Type': 'application/json', ...(init.headers || {}) },
    signal: AbortSignal.timeout(init.method === 'POST' ? 60000 : 30000)
  })
  const text = await res.text()
  let body = null
  try { body = JSON.parse(text) } catch {}
  if (!res.ok) throw Error('Meshy ' + res.status + '：' + ((body && (body.message || body.task_error?.message)) || text.slice(0, 160) || '请求失败'))
  return body || {}
}

// Serve only these modules and the current manifest's assets. Never expose a directory.
const modules = new Map([
  ...['main.js', 'walk.js', 'workspace.js', 'controls.js', 'cabinet.js', 'photos.js', 'photos.css', 'records.js',
    'records.css', 'controls.css', 'ui.css', 'studio.js', 'frame.js', 'progressive.js', 'scene.js', 'surfaces.js', 'furnish.js', 'plan.js', 'style.css',
    'accents.js', 'fixtures.js', 'layout.js', 'models.js', 'modelmap.js', 'kinematics.js', 'bath.js', 'openings.js', 'interior.js', 'lighting.js', 'optics.js', 'lounge.js', 'window.js',
    'catalog.js', 'library.js', 'pattern.js', 'start.js', 'start.css', 'validate.js', 'themes.js', 'structure-edit.js',
    'ai-picture.js', 'ai-presets.js', 'ai-picture.css']
    .map(name => ['/src/' + name, 'src/' + name]),
  ...['kitchen', 'vanity', 'lounge']
    .map(name => ['/samples/' + name + '.jpg', 'docs/' + name + '-v1.1.0.jpg']),
  ...[...scans.values()].map(url => [url, url.slice(1)]),
  ...['three.module.js', 'three.core.js']
    .map(name => ['/vendor/' + name, 'node_modules/three/build/' + name]),
  ...['geometries/RoundedBoxGeometry.js', 'objects/Reflector.js', 'environments/RoomEnvironment.js',
    'loaders/GLTFLoader.js', 'utils/BufferGeometryUtils.js']
    .map(name => ['/vendor/addons/' + name, 'node_modules/three/examples/jsm/' + name])
])

export async function createViewer({ root = here, example = false, floor = '', studio = false, studioOptions, taobaoOptions = {}, aiOptions } = {}) {
  const render = studio === true ? await createStudio({ root: here, ...studioOptions }) : null
  const { project, source, assets: projectAssets, folder } = await loadProject({ root, example, floor })
  // 同端口切楼层（?floor=2 / ?floor=1）：私有数据以 private 为根，导入的模型两层共用；edits 按楼层分开写
  const baseFolder = source.startsWith('private') ? path.join(root, 'private') : folder
  const floorOf = req => {
    const q = new URL(req.url, 'http://local').searchParams.get('floor')
    if (q === '2' || q === 'f2') return 'f2'
    if (q === '1' || q === 'f1') return ''
    return floor
  }
  const folderFor = fl => fl === 'f2' ? path.join(baseFolder, 'f2') : baseFolder
  let assetLibrary = await buildAssets(baseFolder)
  const refreshAssets = async () => { assetLibrary = await buildAssets(baseFolder) }
  const aiJobs = new Map()
  const aiPicture = createAiStudio({ root, ...(aiOptions || {}) })
  const taobaoApi = createTaobaoApi({ root, ...taobaoOptions })
  const html = await readFile(path.join(here, 'index.html'), 'utf8')
  const map = html.match(/<script type="importmap">([\s\S]*?)<\/script>/)[1]
  const hash = createHash('sha256').update(map).digest('base64')
  const payloadFor = async (fl = floor) => {
    const now = await loadProject({ root, example, floor: fl })
    const body = { project: now.project, source: now.source }
    if (now.furniture) body.furniture = now.furniture
    if (now.edits) body.edits = now.edits
    return JSON.stringify(body)
  }

  return createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
    res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self' 'sha256-" + hash +
      "'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'")
    const send = (status, data, ext = '') => {
      res.writeHead(status, { 'Content-Type': mime[ext] || 'text/plain; charset=utf-8' })
      res.end(data)
    }
    const local = host + ':' + req.socket.localPort
    if (req.headers.host !== local ||
        (req.headers.origin && req.headers.origin !== 'http://' + local) ||
        ['cross-site', 'same-site'].includes(req.headers['sec-fetch-site'])) return send(403, 'Forbidden')
    if (req.url === '/api/studio' || req.url === '/api/frame') {
      if (req.url === '/api/studio' && (req.method === 'GET' || req.method === 'HEAD')) {
        return send(200, JSON.stringify({ enabled: !!render }), '.json')
      }
      if (req.method === 'POST' && studio === true) {
        if (!render) return send(503, 'Renderer unavailable')
        return render(req, res, send)
      }
    }
    const url = req.url.split('?')[0]
    // AI 效果图（火山 / Tripo / 自定义图生图，Key 仅保存在服务端 ai.json）
    if (url.startsWith('/ai-gallery/') || url === '/api/ai/config' || url === '/api/ai/render' ||
        url === '/api/ai/gallery' || url === '/api/ai/gallery-delete' ||
        url === '/api/ai/open-gallery') {
      return aiPicture(req, res, send, url)
    }
    // 编辑写回：只接受本机同源请求，写 private/edits.json（写前把旧文件改名成 edits.prev.json 备份）
    if (url === '/api/edits' && req.method === 'POST') {
      try {
        const efolder = folderFor(floorOf(req))
        const body = JSON.parse(await readBody(req))
        if (body && body.revert === true) {
          const file = path.join(efolder, 'edits.json')
          const prev = path.join(efolder, 'edits.prev.json')
          try { await rename(file, prev) } catch {}
          return send(200, JSON.stringify({ ok: true, edits: null }), '.json')
        }
        const clean = parseEdits(body)
        if (!clean) return send(400, JSON.stringify({ ok: false, error: 'edits 数据格式不合法' }), '.json')
        await writeEdits(efolder, clean)
        return send(200, JSON.stringify({ ok: true, edits: clean }), '.json')
      } catch (e) {
        return send(400, JSON.stringify({ ok: false, error: '写入失败：' + (e?.message || '未知错误') }), '.json')
      }
    }
    // 我的模型：本地 GLB 导入（raw body，?name=文件名）
    // 户型结构覆盖层：GET 返回原始与当前合并房间；POST {version:1, rooms} 校验后写 structure.json，{revert:true} 恢复原始 project.json 户型
    if (url === '/api/structure' && (req.method === 'GET' || req.method === 'POST')) {
      try {
        const fl = floorOf(req)
        const now = await loadProject({ root, example, floor: fl })
        if (now.source === 'example') return send(400, JSON.stringify({ ok: false, error: '示例项目不写回户型文件' }), '.json')
        if (req.method === 'GET') {
          return send(200, JSON.stringify({
            ok: true, active: !!now.structure, baseRooms: now.baseProject.rooms, rooms: now.project.rooms,
            savedAt: now.structure?.savedAt || null
          }), '.json')
        }
        const sfolder = folderFor(fl)
        const body = JSON.parse(await readBody(req))
        if (body && body.revert === true) {
          await revertStructure(sfolder)
          return send(200, JSON.stringify({ ok: true, active: false, rooms: now.baseProject.rooms }), '.json')
        }
        if (!body || body.version !== 1 || !Array.isArray(body.rooms)) {
          return send(400, JSON.stringify({ ok: false, error: 'structure 数据格式不合法（须为 {version:1, rooms:[...]}）' }), '.json')
        }
        // 完整协议校验：矩形不重叠、门窗尺寸合法、材质与管线引用仍成立
        validateProject({ ...now.baseProject, rooms: body.rooms })
        const payload = { version: 1, savedAt: new Date().toISOString(), rooms: body.rooms }
        await writeStructure(sfolder, payload)
        return send(200, JSON.stringify({ ok: true, active: true, rooms: payload.rooms, savedAt: payload.savedAt }), '.json')
      } catch (e) {
        return send(400, JSON.stringify({ ok: false, error: '保存户型失败：' + (e?.message || '未知错误') }), '.json')
      }
    }
    if (url === '/api/import-model' && req.method === 'POST') {
      try {
        const name = cleanModelName(new URL(req.url, 'http://local').searchParams.get('name'))
        const buffer = await readRaw(req, MAX_MODEL)
        if (buffer.length < 20 || buffer.subarray(0, 4).toString('ascii') !== 'glTF') return send(400, JSON.stringify({ ok: false, error: '需要 .glb 文件（glTF 二进制）' }), '.json')
        const model = await saveImported(baseFolder, { name, buffer, source: 'file' })
        await refreshAssets()
        return send(200, JSON.stringify({ ok: true, model }), '.json')
      } catch (e) {
        return send(400, JSON.stringify({ ok: false, error: e?.message === 'too large' ? '文件超过 80 MB，请先压缩或减面' : '导入失败：' + (e?.message || '未知错误') }), '.json')
      }
    }
    // 回写导入模型的实物尺寸（前端加载后量出包围盒）
    if (url === '/api/import-model/meta' && req.method === 'POST') {
      try {
        const body = JSON.parse(await readBody(req))
        const list = await readImported(baseFolder)
        const item = list.find(x => x.id === body?.id)
        if (!item) return send(404, JSON.stringify({ ok: false, error: '模型不存在' }), '.json')
        for (const key of ['w', 'h', 'd']) {
          const n = Number(body?.[key])
          if (Number.isFinite(n) && n >= 0.02 && n <= 20) item[key] = Math.round(n * 1000) / 1000
        }
        await writeImported(baseFolder, list)
        await refreshAssets()
        return send(200, JSON.stringify({ ok: true, model: item }), '.json')
      } catch (e) { return send(400, JSON.stringify({ ok: false, error: e?.message || '保存失败' }), '.json') }
    }
    // 淘宝商品链接抓主图与本地图片缓存（Cookie 仅存本机 private/taobao-browser，不进发布包）
    if (url === '/api/taobao/images' || url.startsWith('/taobao-cache/')) {
      return taobaoApi.handle(req, res, url, send)
    }
    // 商品图生成模型（Tripo / Meshy 图生 3D）：GET 无参=配置状态；POST 创建任务；GET ?id=轮询任务
    if (url === '/api/generate-model') {
      const queryId = new URL(req.url, 'http://local').searchParams.get('id')
      if (req.method === 'GET' && !queryId) {
        const cfg = await modelGenConfig(root)
        return send(200, JSON.stringify({ configured: !!cfg.key, provider: cfg.provider, base: cfg.base, model: cfg.model, hasKey: !!cfg.key }), '.json')
      }
      if (req.method === 'POST') {
        const cfg = await modelGenConfig(root)
        if (!cfg.key) return send(400, JSON.stringify({ ok: false, error: '还没配置图生 3D 的 API Key：可直接在 ai.json 的 providers.tripo.apiKey 填 Tripo Key，或新建 ai3d.json 写 {"tripoKey":"你的 Tripo Key"}（也兼容 {"provider":"meshy","meshyKey":"..."}），保存后无需重启。' }), '.json')
        try {
          const body = JSON.parse(await readBody(req, 30 * 1024 * 1024))
          let image = String(body?.image || '')
          if (image.startsWith('/taobao-cache/')) {
            try { image = (await taobaoApi.readCachedImage(image)) || '' } catch { image = '' }
          }
          const mImg = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=\s]+)$/.exec(image)
          if (!mImg || image.length > MAX_IMAGE) return send(400, JSON.stringify({ ok: false, error: '请上传 20 MB 以内的 PNG / JPG / WebP 图片' }), '.json')
          const name = cleanModelName(body?.name, 'AI 生成模型')
          const now = Date.now()
          for (const [k, v] of aiJobs) if (now - v.at > 45 * 60 * 1000) aiJobs.delete(k)
          if (cfg.provider === 'tripo') {
            const model = body?.model !== undefined ? String(body.model).trim() : cfg.model
            if (!MODEL_3D_MODELS.has(model)) return send(400, JSON.stringify({ ok: false, error: '不支持的 Tripo 图生 3D 模型：' + model + '（可选 P1-20260311 / P2-20260801 / v3.5-20261108 等）' }), '.json')
            const ext = mImg[1] === 'jpeg' ? 'jpg' : mImg[1]
            const imgBuf = Buffer.from(mImg[2].replace(/\s+/g, ''), 'base64')
            if (!imgBuf.length || imgBuf.length > 20 * 1024 * 1024) return send(400, JSON.stringify({ ok: false, error: '图片内容为空或超过 20 MB' }), '.json')
            const form = new FormData()
            form.append('file', new Blob([imgBuf], { type: 'image/' + mImg[1] }), 'product.' + ext)
            const up = await tripoJson(cfg, '/files', { method: 'POST', form })
            const fileToken = up?.data?.file_token
            if (!fileToken) throw Error('Tripo 上传未返回 file_token')
            const payload = buildTripoModelBody({ model, fileToken })
            let task
            try {
              task = await tripoJson(cfg, '/generation/image-to-model', { method: 'POST', body: payload })
            } catch (e) {
              // 400 参数预校验失败（未扣费）时退回最精简官方示例参数再试一次
              if (!/HTTP 400/.test(e?.message || '')) throw e
              task = await tripoJson(cfg, '/generation/image-to-model', {
                method: 'POST', body: { model, input: fileToken, texture: true, pbr: true }
              })
            }
            const taskId = task?.data?.task_id
            if (!taskId) throw Error('Tripo 未返回 task_id')
            const job = 'j-' + createHash('sha1').update(taskId + Date.now()).digest('hex').slice(0, 10)
            aiJobs.set(job, { provider: 'tripo', task: taskId, model, base: cfg.base, name, at: now, status: 'running', progress: 0 })
            return send(200, JSON.stringify({ ok: true, job, provider: 'tripo', model }), '.json')
          }
          const task = await meshyFetch(cfg, '/image-to-3d', { method: 'POST', body: JSON.stringify({ image_url: image, ai_model: cfg.model, should_texture: true, texture_model: 'meshy-7', target_formats: ['glb'] }) })
          if (!task?.id) throw Error('服务未返回任务编号')
          const job = 'j-' + createHash('sha1').update(task.id + Date.now()).digest('hex').slice(0, 10)
          aiJobs.set(job, { provider: 'meshy', task: task.id, name, at: now, status: 'running', progress: 0 })
          return send(200, JSON.stringify({ ok: true, job, provider: 'meshy' }), '.json')
        } catch (e) { return send(400, JSON.stringify({ ok: false, error: '创建生成任务失败：' + (e?.message || '未知错误') }), '.json') }
      }
      if (req.method === 'GET' && queryId) {
        const job = aiJobs.get(queryId)
        if (!job) return send(404, JSON.stringify({ ok: false, error: '任务不存在或已过期' }), '.json')
        if (job.status === 'done') return send(200, JSON.stringify({ ok: true, status: 'done', progress: 100, model: job.model, credits: job.credits ?? null, provider: job.provider }), '.json')
        if (job.status === 'failed') return send(200, JSON.stringify({ ok: true, status: 'failed', error: job.error }), '.json')
        try {
          if (job.provider === 'tripo') {
            const cur = await modelGenConfig(root)
            const tcfg = { base: job.base || cur.base, key: cur.key }
            const res = await tripoJson(tcfg, '/tasks/' + encodeURIComponent(job.task))
            const data = res?.data || {}
            const st = String(data.status || '').toLowerCase()
            if (st === 'success') {
              const out = data.output || {}
              const glbUrl = out.model_url || out.pbr_model_url ||
                Object.values(out).find(v => typeof v === 'string' && /^https?:\/\//.test(v) && /\.glb(\?|$)/i.test(v))
              if (!glbUrl) throw Error('Tripo 任务成功但返回中没有 GLB 下载地址')
              const dl = await fetch(glbUrl, { signal: AbortSignal.timeout(180000) })
              if (!dl.ok) throw Error('下载生成模型失败（HTTP ' + dl.status + '）')
              const buffer = Buffer.from(await dl.arrayBuffer())
              if (buffer.length < 20 || buffer.subarray(0, 4).toString('ascii') !== 'glTF') throw Error('下载到的文件不是 GLB')
              if (buffer.length > MAX_MODEL) throw Error('生成模型超过 80 MB，无法入库')
              job.model = await saveImported(baseFolder, { name: job.name, buffer, source: 'ai' })
              job.credits = data.credits_consumed ?? null
              job.status = 'done'
              await refreshAssets()
              return send(200, JSON.stringify({ ok: true, status: 'done', progress: 100, model: job.model, credits: job.credits, provider: 'tripo' }), '.json')
            }
            if (st === 'failed' || st === 'cancelled' || st === 'canceled') {
              job.status = 'failed'
              const code = data.error_code ? '（错误码 ' + data.error_code + '）' : ''
              job.error = (data.error_message || '生成失败（' + st + '）') + code + (data.error_code === 20081 ? '：图片疑似版权受限，换一张自有商品图重试' : '')
              return send(200, JSON.stringify({ ok: true, status: 'failed', error: job.error }), '.json')
            }
            job.progress = Number(data.progress) || job.progress || 0
            return send(200, JSON.stringify({ ok: true, status: 'running', progress: job.progress }), '.json')
          }
          const mcfg = await meshyConfig(root)
          const task = await meshyFetch(mcfg, '/tasks/' + encodeURIComponent(job.task))
          const status = String(task?.status || '').toUpperCase()
          if (status === 'SUCCEEDED') {
            const glbUrl = task?.output?.model_urls?.glb
            if (!glbUrl) throw Error('任务成功但没有 GLB 下载地址')
            const res = await fetch(glbUrl, { signal: AbortSignal.timeout(180000) })
            if (!res.ok) throw Error('下载生成模型失败（HTTP ' + res.status + '）')
            const buffer = Buffer.from(await res.arrayBuffer())
            if (buffer.length < 20 || buffer.subarray(0, 4).toString('ascii') !== 'glTF') throw Error('下载到的文件不是 GLB')
            if (buffer.length > MAX_MODEL) throw Error('生成模型超过 80 MB，无法入库')
            job.model = await saveImported(baseFolder, { name: job.name, buffer, source: 'ai' })
            job.status = 'done'
            await refreshAssets()
            return send(200, JSON.stringify({ ok: true, status: 'done', progress: 100, model: job.model }), '.json')
          }
          if (status === 'FAILED' || status === 'CANCELED' || status === 'CANCELLED') {
            job.status = 'failed'
            job.error = task?.task_error?.message || '生成失败（' + status + '）'
            return send(200, JSON.stringify({ ok: true, status: 'failed', error: job.error }), '.json')
          }
          job.progress = Number(task?.progress) || 0
          return send(200, JSON.stringify({ ok: true, status: 'running', progress: job.progress }), '.json')
        } catch (e) {
          return send(200, JSON.stringify({ ok: true, status: 'running', progress: job.progress, note: e?.message || '' }), '.json')
        }
      }
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(405, 'Read only')
    if (url === '/') return send(200, await readFile(path.join(here, 'index.html'), 'utf8'), '.html')
    if (url === '/api/project') {
      try { return send(200, await payloadFor(floorOf(req)), '.json') } catch { return send(500, '{"error":"project"}', '.json') }
    }
    if (url === '/api/assets') { await refreshAssets(); return send(200, JSON.stringify(assetLibrary), '.json') }
    if (url.startsWith('/assets-loong/')) {
      const rel = url.slice('/assets-loong/'.length)
      if (!/^(models|units)\/[A-Za-z0-9_.-]{1,80}\.glb$/.test(rel)) return send(404, 'Not found')
      for (const dir of LOONG_ROOTS) {
        const file = path.join(dir, rel)
        try {
          if (await isFile(file)) return send(200, await readFile(file), '.glb')
        } catch {}
      }
      return send(404, 'Not found')
    }
    if (url.startsWith('/assets-cc0/')) {
      const rest = url.slice('/assets-cc0/'.length).split('/')
      if (rest.length < 2) return send(404, 'Not found')
      const id = rest[0], inner = rest.slice(1).join('/')
      const known = assetLibrary.cc0.some(m => m.id === id)
      if (!known || !/^[A-Za-z0-9_./-]{1,120}$/.test(inner) || inner.includes('..')) return send(404, 'Not found')
      for (const dir of CC0_ROOTS) {
        const base = path.join(dir, id)
        const file = path.join(base, inner)
        if (!file.startsWith(base + path.sep)) continue
        try {
          if (await isFile(file)) {
            const ext = path.extname(file).toLowerCase()
            return send(200, await readFile(file), mime[ext] ? ext : '')
          }
        } catch {}
      }
      return send(404, 'Not found')
    }
    if (url.startsWith('/assets-user/')) {
      const m = url.match(/^\/assets-user\/([A-Za-z0-9_-]{1,60})\.glb$/)
      if (!m) return send(404, 'Not found')
      await refreshAssets()
      if (!assetLibrary.user.some(x => x.id === m[1])) return send(404, 'Not found')
      try {
        const file = path.join(baseFolder, 'imported', m[1] + '.glb')
        if (await isFile(file)) return send(200, await readFile(file), '.glb')
      } catch {}
      return send(404, 'Not found')
    }
    try {
      let file
      if (modules.has(url)) {
        file = path.join(here, modules.get(url))
        if (url.startsWith('/textures/') || url.startsWith('/samples/')) {
          await ordinary(path.dirname(file), true)
          await ordinary(file, false, 2 * 1024 * 1024)
        }
      }
      else if (url.startsWith('/assets/')) {
        const fl = floorOf(req)
        const ctx = fl === floor ? { assets: projectAssets, folder } : await loadProject({ root, example, floor: fl })
        if (ctx.assets.has(url.slice(8))) {
          await ordinary(ctx.folder, true)
          file = await checkAsset(ctx.folder, url.slice(8))
        }
      }
      if (file) return send(200, await readFile(file), path.extname(file).toLowerCase())
    } catch { /* No local paths in responses. */ }
    send(404, 'Not found')
  })
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const example = process.argv.includes('--example')
  const floor = (process.argv.includes('--floor2') || process.env.FLOOR === '2') ? 'f2' : ''
  try {
    if (process.argv.includes('--check')) {
      const { project, source } = await loadProject({ example, floor })
      console.log(source, '·', project.rooms.length, '个房间 ·', project.materials.length, '款项目材质 ·', library.length, '款公共材质 ·', project.routes.length, '条线路')
    } else {
      const port = Number(process.env.PORT || 4178)
      if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('端口不合法')
      const studio = process.argv.includes('--studio')
      const server = await createViewer({ example, floor, studio })
      if (studio) {
        // Closing active responses also stops their renderer and removes its temporary files.
        const stop = () => {
          server.close()
          server.closeAllConnections()
        }
        process.once('SIGINT', stop)
        process.once('SIGTERM', stop)
      }
      server.on('error', () => {
        console.error('启动失败，请更换未占用的 PORT。')
        process.exitCode = 1
      })
      server.listen(port, host, () => console.log('Room Canvas · http://' + host + ':' + port + (floor ? ' · 二层' : '')))
    }
  } catch (e) {
    console.error(e.message)
    process.exitCode = 1
  }
}

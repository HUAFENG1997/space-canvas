import { buildCatalog, imageUrl, matches } from './catalog.js'
import { drawPattern } from './pattern.js'
import { mountGuide } from './start.js'
import { mountStudio } from './studio.js'
import { mountAiPicture } from './ai-picture.js'
import { validateProject } from './validate.js'
import { drawPlan } from './plan.js'
import { SIDE_NAMES, removeOpening, updateOpening } from './structure-edit.js'
import { cabinetControls, cabinetFit, cabinetParts } from './cabinet.js'
import { defaults, follow, nextLayout, storage, validSun, validatePlans, workspaceKey } from './workspace.js'
import { drawCabinet, drawSun, stick, addSample } from './controls.js'
import { mountRecords } from './records.js'
import { solar } from './walk.js'
import { createScene } from './scene.js'
import { setAssets, assetLists, assetMeta, thumbFor, loadRef } from './models.js'
import { TYPE_LABEL, pickLoong } from './modelmap.js'
import { THEMES, QUESTIONS, themeById, themeFinishes, themeOrder, reasonFor, resolveThemeMaterials, DEFAULT_THEME } from './themes.js'

const $ = selector => document.querySelector(selector)
const all = selector => document.querySelectorAll(selector)
const surfaces = { floor: '地面', wall: '墙面', wood: '木饰面' }

// 楼层：同一端口用 ?floor=2 / ?floor=1 切一层二层（4182 不带参数时由服务端默认二层）；切层在页面内完成，不整页刷新
const FLOOR_KEY = 'rc-floor-4180'
const floorParam = () => {
  const q = new URLSearchParams(location.search).get('floor')
  return q === '2' || q === 'f2' ? '2' : q === '1' || q === 'f1' ? '1' : ''
}
const storedFloor = () => { try { const v = localStorage.getItem(FLOOR_KEY); return v === '1' || v === '2' ? v : '' } catch { return '' } }
const floorUrl = (url, fl) => fl ? url + (url.includes('?') ? '&' : '?') + 'floor=' + fl : url
const initialFloor = floorParam() || storedFloor()
let floorId = initialFloor || '1'

const motion = matchMedia('(prefers-reduced-motion: reduce)')

function el(tag, text = '', cls = '') {
  const item = document.createElement(tag)
  item.textContent = text
  if (cls) item.className = cls
  return item
}
function button(text, fn, cls) {
  const b = el('button', text, cls)
  b.addEventListener('click', fn)
  return b
}
function pressed(item, value) {
  item.setAttribute('aria-pressed', String(value))
}
const ICONS = {
  back: '<path d="M20 12H4m7-7-7 7 7 7"/>',
  search: '<circle cx="11" cy="11" r="6"/><path d="m15.5 15.5 4 4"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  swap: '<path d="M4 8h13l-3-3m6 11H7l3 3"/>',
  copy: '<rect x="8" y="8" width="11" height="12" rx="2"/><path d="M5 16V6a2 2 0 0 1 2-2h9"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3m-9 0 1 13h10l1-13M10 11v6m4-6v6"/>',
  open: '<path d="M4 5h7v14H4zM13 5h7v14h-7zM12 3v18"/>',
  undo: '<path d="M9 7 4 12l5 5"/><path d="M4 12h10a5 5 0 0 1 0 10h-2"/>',
  redo: '<path d="m15 7 5 5-5 5"/><path d="M20 12H10a5 5 0 0 0 0 10h2"/>',
  reset: '<path d="M4 12a8 8 0 1 0 2.4-5.7"/><path d="M4 4v5h5"/>',
  spark: '<path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z"/><path d="M19 15.5l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8z"/>'
}
function icon(name) {
  const span = el('span', '', 'ico')
  span.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[name] || ''}</svg>`
  return span
}
function iconButton(name, text, fn, cls = '') {
  const b = button(text, fn, cls)
  b.prepend(icon(name))
  return b
}
let toast
function notify(text) {
  clearTimeout(toast)
  if (text) toast = setTimeout(() => { $('#status').textContent = '' }, 5600)
  $('#status').textContent = text
  $('#status').hidden = !text
}
function download(project) {
  const content = JSON.stringify(project, null, 2)
  if (new Blob([content]).size > 4 * 1024 * 1024) throw Error('导出超过 4 MB，请减少贴图。')
  validateProject(project)
  const a = el('a')
  a.href = URL.createObjectURL(new Blob([content], { type: 'application/json' }))
  a.download = 'project.json'
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 5000)
}

const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
const calm = () => motion.matches || document.body.classList.contains('reduce')

let live = null       // 当前楼层会话：{ dispose, ready }
let switching = false

function ensureVeil() {
  let veil = $('#floor-veil')
  if (!veil) {
    veil = el('div', '', 'floor-veil')
    veil.id = 'floor-veil'
    veil.hidden = true
    veil.setAttribute('role', 'status')
    veil.setAttribute('aria-live', 'polite')
    const card = el('div', '', 'floor-veil-card')
    const dots = el('span', '', 'floor-veil-dots')
    dots.append(el('i'), el('i'), el('i'))
    card.append(dots, el('strong', '前往二层'), el('small', '正在切换楼层…'))
    veil.append(card)
    document.body.append(veil)
  }
  return veil
}

// 页内切层：幕布淡入 → 拉新楼层数据 → 释放旧场景/面板/监听 → 挂载新楼层 → 等首帧 → 幕布淡出
async function openFloor(next, { push = false } = {}) {
  if (switching || (next !== '1' && next !== '2')) return false
  if (next === floorId) { notify('当前已经是' + (next === '2' ? '二层' : '一层')); return true }
  switching = true
  const label = next === '2' ? '二层' : '一层'
  const veil = ensureVeil()
  veil.querySelector('strong').textContent = '前往' + label
  veil.hidden = false
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  veil.classList.add('show')
  await wait(calm() ? 0 : 220)
  let payload
  try {
    const res = await fetch(floorUrl('/api/project', next))
    if (!res.ok) throw Error()
    payload = await res.json()
  } catch {
    veil.classList.remove('show')
    await wait(calm() ? 0 : 240)
    veil.hidden = true
    switching = false
    notify('切换到' + label + '失败，请确认服务还在运行')
    return false
  }
  try { live?.dispose?.() } catch {}
  live = null
  floorId = next
  try { localStorage.setItem(FLOOR_KEY, next) } catch {}
  if (push) {
    const u = new URL(location.href)
    u.searchParams.set('floor', next)
    u.searchParams.delete('room')
    history.pushState({ floor: next }, '', u)
  }
  for (const b of all('#floors [data-floor]')) pressed(b, b.dataset.floor === next)
  try {
    live = await start(payload)
    await live?.ready?.()
  } catch (err) {
    notify('加载' + label + '失败：' + (err?.message || '请刷新重试'))
  }
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  veil.classList.remove('show')
  await wait(calm() ? 0 : 260)
  veil.hidden = true
  switching = false
  return true
}

function switchFloor(next) {
  if (next !== '1' && next !== '2') return
  if (switching) return
  if (next === floorId) { notify('当前已经是' + (next === '2' ? '二层' : '一层')); return }
  return openFloor(next, { push: true })
}

async function start({ project, source, furniture = null, edits = null }) {
  const panel = $('#panel')
  const lifetime = new AbortController()
  const myFloor = source === 'private/f2' ? '2' : '1'
  const api = url => floorUrl(url, myFloor)
  floorId = myFloor
  if (source === 'private' || source === 'private/f2') {
    try { localStorage.setItem(FLOOR_KEY, floorId) } catch {}
    if (!floorParam()) {
      const u = new URL(location.href)
      u.searchParams.set('floor', floorId)
      history.replaceState(null, '', u)
    }
  }
  const assetCatalog = await fetch(api('/api/assets')).then(r => r.ok ? r.json() : { loong: [], cc0: [] }).catch(() => ({ loong: [], cc0: [] }))
  setAssets(assetCatalog)
  const catalog = buildCatalog(project)
  const thumbnails = new Map()
  let group = '', query = ''
  $('#rooms').replaceChildren()
  $('#plan').replaceChildren()
  panel.scrollTop = 0
  const rooms = project.rooms
  const getRoom = id => rooms.find(r => r.id === id)
  const base = Object.fromEntries(rooms.map(r => [r.id, r.finishes]))
  const plans = { A: structuredClone(base), B: structuredClone(base) }
  let mode = 'real', room = null, route = null, tool = '', scheme = 'A'
  let lighting = 'day', surface = 'wood', scope = '', reduced = false
  let scene, canRender = true, studio, records, record
  let layout = {}, doors = {}, part = '', soft = true, walk = false, sun = { ...defaults }
  // ---- 家具编辑（edits.json 覆盖层）----
  const baseRooms = furniture?.rooms ? structuredClone(furniture.rooms) : null
  let roomFurniture = (baseRooms || edits?.rooms) ? { ...structuredClone(baseRooms || {}), ...structuredClone(edits?.rooms || {}) } : null
  let editsActive = !!edits
  let editing = false, sel = null, assetMode = '', assetTab = 'loong', assetQuery = ''
  const assetCat = { loong: 'all', cc0: 'all', user: 'all' }
  let ai = { loaded: false, configured: false, provider: '', model: '' }, aiOpen = false, aiFile = null, aiName = '', aiModel = '', aiJob = null, aiTimer = null, importing = false
  let aiSource = 'file', aiTbUrl = '', aiTbImages = null, aiTbSelected = '', aiTbBusy = false, aiTbMsg = '', aiTbTimer = null, aiTbRetries = 0, aiTbAutoName = ''
  const CC0_CAT = { tv: '电视', av: '影音', kitchen: '厨房', laundry: '清洁家政', appliance: '家电', bed: '床', bath: '卫浴', work: '办公电竞', seating: '沙发座椅', table: '桌几', storage: '收纳柜', lamp: '灯具', decor: '软装装饰', plant: '绿植' }
  let undoStack = [], redoStack = [], saveEditsTimer = null
  const WALL_KEY = 'rc-wall-base-4180'
  const QUALITY_KEY = 'rc-quality-4180'
  const QUALITY_TEXT = {
    auto: '自动（按帧率自适应）',
    eco: '流畅 · 0.7× 分辨率 · 1024 阴影 · 3 次采样',
    standard: '均衡 · 1.25× 分辨率 · 1536 阴影 · 8 次采样',
    high: '精致 · 1.75× 超采样 · 2048 阴影 · 17 次采样'
  }
  try {
    const q = $('#quality'), saved = localStorage.getItem(QUALITY_KEY)
    if (saved && [...q.options].some(o => o.value === saved)) q.value = saved
  } catch {}
  let wallBase = (() => { try { const v = Number(localStorage.getItem(WALL_KEY)); return Number.isFinite(v) && v >= .3 && v <= 3.2 ? v : 1.6 } catch { return 1.6 } })()
  // ---- 家具主题（整件着色 PBR）与智能配色 ----
  const THEME_KEY = 'rc-theme-4180'
  let themeId = (() => { try { const v = localStorage.getItem(THEME_KEY); return THEMES.some(t => t.id === v) ? v : DEFAULT_THEME } catch { return DEFAULT_THEME } })()
  const currentTheme = () => themeById(themeId)
  let themeSnapshot = null      // 最近一次套用/恢复前的快照 { plans, scheme, themeId }
  let paletteStage = 'ask', paletteAnswers = { feel: '', light: '', wood: '' }, paletteOrder = [], paletteIndex = 0, paletteApplied = false
  const themeSwatch = id => catalog.materials.find(m => m.id === id)?.color || '#cccccc'
  const signal = lifetime.signal
  // ---- 户型结构编辑（structure.json 独立覆盖层，不动 project.json）----
  let structureEditMode = false
  let structureTool = 'wall'           // wall 拖墙 | split 画隔墙 | opening 门窗
  let openingKind = 'door'
  let selectedOpening = null           // {roomId, side, index}
  let structureBaseRooms = null
  let structureActiveSaved = false
  let structureUndo = [], structureRedo = []
  let structureSaveQueue = Promise.resolve()
  let structureStatusText = ''
  let structureBar = null

  async function loadStructureInfo() {
    try {
      const r = await fetch(api('/api/structure'))
      const d = await r.json()
      if (r.ok && d.ok) {
        structureBaseRooms = structuredClone(d.baseRooms)
        structureActiveSaved = !!d.active
        renderPlanBar()
      }
    } catch {}
  }
  loadStructureInfo()

  const planEditBridge = {
    tool: structureTool, openingKind, selectedOpening, baseProject: project,
    onCommit: (nextRooms, label, meta = {}) => applyStructureChange(nextRooms, {
      label, history: true, select: meta.select || null, keepSelection: !!meta.select, quiet: false, addedId: meta.addedId
    }),
    onSelectOpening: ref => {
      selectedOpening = ref
      planEditBridge.selectedOpening = ref
      renderPlanSurface()
      renderPlanBar()
    },
    onRoomClick: () => {},
    onDragStatus: text => { const node = $('#plan-drag-status'); if (node) node.textContent = text },
    onError: msg => notify(msg)
  }

  function applyRoomsLocal(nextRooms) {
    // 原地替换数组内容：project.rooms、studio、records 持有的都是同一数组引用
    rooms.splice(0, rooms.length, ...structuredClone(nextRooms))
    if (roomFurniture) for (const r of rooms) if (!Array.isArray(roomFurniture[r.id])) roomFurniture[r.id] = []
    for (const r of rooms) {
      if (!base[r.id]) base[r.id] = structuredClone(r.finishes)
      for (const k of ['A', 'B']) if (!plans[k][r.id]) plans[k][r.id] = structuredClone(r.finishes)
    }
    const ids = new Set(rooms.map(r => r.id))
    for (const k of Object.keys(plans.A)) if (!ids.has(k)) { delete plans.A[k]; delete plans.B[k] }
    if (scope && !getRoom(scope)) scope = ''
    const sel = $('#rooms')
    sel.replaceChildren(new Option('全屋视角', ''))
    for (const r of rooms) sel.add(new Option(r.name, r.id))
    sel.value = room || ''
  }

  function outOfBoundsFurniture() {
    if (!roomFurniture) return 0
    let n = 0
    for (const r of rooms) {
      for (const it of roomFurniture[r.id] || []) {
        if (!(it.x >= -0.08 && it.x <= r.width + 0.08 && it.z >= -0.08 && it.z <= r.depth + 0.08)) n++
      }
    }
    return n
  }

  function rebuildSceneForRooms() {
    if (!scene) return
    scene.rebuildStructure(rooms, roomFurniture || furniture?.rooms || null)
    scene.setWallBase(wallBase)
    scene.update({ ...state(), instant: true })
  }

  function setStructureStatus(text) {
    structureStatusText = text
    const node = $('#plan-save-status')
    if (node) node.textContent = text
  }

  function persistRooms(nextRooms, prevRooms) {
    const snapshot = structuredClone(nextRooms)
    structureSaveQueue = structureSaveQueue.catch(() => {}).then(async () => {
      setStructureStatus('正在保存…')
      const r = await fetch(api('/api/structure'), {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ version: 1, rooms: snapshot })
      })
      const d = await r.json().catch(() => ({}))
      if (!r.ok || !d.ok) throw Error(d.error || '保存失败')
      structureActiveSaved = true
      setStructureStatus('已写入 structure.json')
    }).catch(err => {
      notify('户型保存失败，已回退本次改动：' + err.message)
      if (JSON.stringify(rooms) === JSON.stringify(snapshot) && prevRooms) {
        applyRoomsLocal(prevRooms)
        rebuildSceneForRooms()
        render()
      }
      setStructureStatus('保存失败')
    })
  }

  function applyStructureChange(nextRooms, { label = '改墙体', history = true, select = null, keepSelection = false, quiet = false } = {}) {
    const prev = structuredClone(rooms)
    if (JSON.stringify(prev) === JSON.stringify(nextRooms)) return true
    try { validateProject({ ...project, rooms: nextRooms }) } catch (e) { notify('无法应用：' + e.message); return false }
    if (history) {
      structureUndo.push({ rooms: prev, label })
      if (structureUndo.length > 50) structureUndo.shift()
      structureRedo = []
    }
    applyRoomsLocal(nextRooms)
    selectedOpening = keepSelection && select ? { ...select } : null
    planEditBridge.selectedOpening = selectedOpening
    rebuildSceneForRooms()
    persistRooms(nextRooms, prev)
    render()
    if (!quiet) {
      const oob = outOfBoundsFurniture()
      notify(label + ' · 已同步 3D' + (oob ? `；有 ${oob} 件家具中心超出新房间范围，可在「编辑」里微调` : ''))
    }
    return true
  }

  function undoStructure() {
    const item = structureUndo.pop()
    if (!item) { notify('没有可撤销的改墙步骤'); return }
    structureRedo.push({ rooms: structuredClone(rooms), label: item.label })
    applyStructureChange(item.rooms, { history: false, quiet: true })
    notify('已撤销：' + item.label)
  }
  function redoStructure() {
    const item = structureRedo.pop()
    if (!item) { notify('没有可重做的改墙步骤'); return }
    structureUndo.push({ rooms: structuredClone(rooms), label: item.label })
    applyStructureChange(item.rooms, { history: false, quiet: true })
    notify('已重做：' + item.label)
  }

  async function revertStructureAll() {
    const unchanged = structureBaseRooms && JSON.stringify(rooms) === JSON.stringify(structureBaseRooms)
    if (!structureActiveSaved && unchanged) { notify('当前已经是原始户型'); return }
    if (!confirm('恢复原始户型：丢弃当前层全部墙体/门窗结构修改（不动家具摆位、贴图方案与 project.json）。继续？')) return
    try {
      const r = await fetch(api('/api/structure'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ revert: true }) })
      const d = await r.json()
      if (!r.ok || !d.ok) throw Error(d.error || '恢复失败')
      structureUndo.push({ rooms: structuredClone(rooms), label: '恢复原始前' })
      structureRedo = []
      structureActiveSaved = false
      applyRoomsLocal(d.rooms)
      selectedOpening = null
      planEditBridge.selectedOpening = null
      rebuildSceneForRooms()
      render()
      notify('已恢复原始户型，3D 已同步')
    } catch (e) { notify('恢复原始失败：' + e.message) }
  }

  function renderPlanSurface() {
    if (mode !== 'plan') return
    planEditBridge.tool = structureTool
    planEditBridge.openingKind = openingKind
    planEditBridge.selectedOpening = selectedOpening
    drawPlan($('#plan'), project, enter, room, structureEditMode ? planEditBridge : null)
  }

  function renderPlanBar() {
    if (!structureBar) {
      structureBar = el('div', '', 'plan-editbar')
      structureBar.id = 'plan-edit-bar'
      $('.stage').append(structureBar)
    }
    const planar = mode === 'plan'
    structureBar.hidden = !planar
    if (!planar) return
    structureBar.replaceChildren()
    const row1 = el('div', '', 'bar-row')
    if (!structureEditMode) {
      const enterBtn = button('改墙体 / 画线', () => {
        structureEditMode = true
        selectedOpening = null
        loadStructureInfo()
        render()
      }, 'primary')
      enterBtn.id = 'plan-edit-enter'
      row1.append(enterBtn, el('span', '点房间看尺寸 · 点「改墙体」可拖墙、画隔墙、改门窗', 'hint'))
      structureBar.append(row1)
      return
    }
    const exitBtn = button('退出改墙', () => {
      structureEditMode = false
      selectedOpening = null
      planEditBridge.selectedOpening = null
      render()
    })
    exitBtn.id = 'plan-edit-exit'
    row1.append(exitBtn)
    for (const [id, title] of [['wall', '拖墙'], ['split', '画隔墙'], ['opening', '门窗']]) {
      const b = button(title, () => { structureTool = id; planEditBridge.tool = id; selectedOpening = null; planEditBridge.selectedOpening = null; render() })
      b.dataset.planTool = id
      pressed(b, structureTool === id)
      row1.append(b)
    }
    row1.append(el('span', '', 'sep'))
    const uBtn = button('撤销', undoStructure); uBtn.disabled = !structureUndo.length; uBtn.id = 'plan-struct-undo'
    const rBtn = button('重做', redoStructure); rBtn.disabled = !structureRedo.length
    const revBtn = button('恢复原始', () => { revertStructureAll() }); revBtn.id = 'plan-struct-revert'
    const go3d = button('去 3D 看效果', () => switchMode('real'), 'primary')
    go3d.id = 'plan-go-3d'
    row1.append(uBtn, rBtn, revBtn, go3d, el('span', structureStatusText, 'status'))
    row1.lastChild.id = 'plan-save-status'
    structureBar.append(row1)

    const row2 = el('div', '', 'bar-row sub')
    const dragStatus = el('span', '', 'drag-status')
    dragStatus.id = 'plan-drag-status'
    if (structureTool === 'wall') {
      row2.append(el('span', '拖动绿色虚线墙：相邻房间一起伸缩并保持矩形不重叠；靠近其他墙自动对齐（5cm 步进）。', 'hint'), dragStatus)
    } else if (structureTool === 'split') {
      row2.append(el('span', '在房间内横拉或竖拉一条贯通线，松手把房间分成两间（不要穿过门窗；新墙默认无门，用「门窗」开门洞）。', 'hint'), dragStatus)
    } else {
      for (const [k, label] of [['door', '门'], ['window', '窗'], ['passage', '敞口']]) {
        const b = button(label, () => { openingKind = k; planEditBridge.openingKind = k; renderPlanBar() })
        pressed(b, openingKind === k)
        b.dataset.openingKind = k
        row2.append(b)
      }
      row2.append(el('span', '点墙线加洞口（共墙自动对齐对侧）· 点色条选中、拖动改位置：', 'hint'))
      const selRoom = selectedOpening ? getRoom(selectedOpening.roomId) : null
      const gap = selRoom?.openings?.[selectedOpening.index]
      if (selRoom && gap && gap.side === selectedOpening.side) {
        const span = ['left', 'right'].includes(gap.side) ? selRoom.depth : selRoom.width
        row2.append(el('span', `${selRoom.name}·${SIDE_NAMES[gap.side]} `, 'hint'))
        const kindSel = el('select')
        for (const [k, label] of [['door', '门'], ['window', '窗'], ['passage', '敞口']]) kindSel.add(new Option(label, k))
        kindSel.value = gap.kind
        kindSel.setAttribute('aria-label', '洞口类型')
        kindSel.onchange = () => {
          const res = updateOpening(rooms, selectedOpening, { kind: kindSel.value }, project)
          if (!res.ok) { notify(res.error); renderPlanBar(); return }
          applyStructureChange(res.rooms, { label: '改洞口类型', keepSelection: true, select: selectedOpening, quiet: true })
        }
        const wIn = el('input')
        wIn.type = 'number'; wIn.min = '0.3'; wIn.max = String(span); wIn.step = '0.05'; wIn.value = String(gap.width)
        wIn.setAttribute('aria-label', '洞口宽度（米）')
        wIn.onchange = () => {
          const res = updateOpening(rooms, selectedOpening, { width: Number(wIn.value) }, project)
          if (!res.ok) { notify(res.error); renderPlanBar(); return }
          applyStructureChange(res.rooms, { label: '改洞口宽度', keepSelection: true, select: selectedOpening, quiet: true })
        }
        const delBtn = button('删除洞口', () => {
          const res = removeOpening(rooms, selectedOpening)
          if (!res.ok) { notify(res.error); return }
          applyStructureChange(res.rooms, { label: '删除门窗洞口', quiet: true })
          notify('洞口已删除并同步 3D')
        })
        delBtn.classList.add('danger')
        row2.append(kindSel, el('span', '宽', 'hint'), wIn, el('span', 'm', 'hint'), delBtn)
      }
      row2.append(dragStatus)
    }
    const oob = outOfBoundsFurniture()
    structureBar.append(row2)
    if (oob) structureBar.append(el('div', `提示：有 ${oob} 件家具中心超出改后房间范围，点「去 3D 看效果」后用「编辑」微调位置。`, 'bar-row warn'))
  }

  const key = await workspaceKey(source, project)
  const db = storage(key)
  const personal = []
  const preset = {
    fabric: source === 'example' ? 'almond' : catalog.entries.find(m => m.code === '1001' && m.surface === 'wall')?.id,
    counter: catalog.entries.find(m => m.code === 'Sand Storm' && m.surface === 'wall')?.id
  }
  let issue, saveTimer, adHoc = false
  try {
    const saved = await db.load()
    if (saved) {
      const list = saved.samples
      validateProject({ ...project, materials: [...project.materials, ...list] })
      validatePlans(rooms, [...catalog.materials, ...list], saved.plans)
      for (const item of list) { catalog.register(item); personal.push(item) }
      Object.assign(plans, saved.plans)
      if (validSun(saved.sun)) sun = saved.sun
      if (saved.scheme === 'B') scheme = 'B'
      if (saved.lighting === 'night') lighting = 'night'
      layout = saved.layout ?? {}
      doors = saved.doors ?? {}
      soft = saved.soft !== false
    }
  } catch {
    adHoc = true
    issue = '本地方案暂不可用。旧记录未覆盖，请手动导出方案。'
  }
  function persist() {
    clearTimeout(saveTimer)
    if (adHoc) { notify(issue); return }
    db.save({ samples: personal, plans, scheme, lighting, sun, layout, doors, soft })
      .catch(() => notify('保存失败，请手动导出方案。'))
  }
  function choose(id, selected) {
    for (const r of selected) plans[scheme][r.id][part || surface] = id
    persist()
    render()
  }
  function toggle(id, action) {
    const data = getRoom(id)
    if (!cabinetControls(data).some(item => item.id === action)) return
    if (action === 'move' && !cabinetFit(data,layout[id])?.fits) return
    layout = { ...layout, [id]: nextLayout(layout[id] || {},action) }
    persist()
    render()
  }
  function pick({id, action, surface: key, door}) {
    if (door) {
      doors = { ...doors, [door]: !doors[door] }
      persist()
      render()
    } else if (action && tool !== 'finish') toggle(id, action)
    else if (key && mode === 'real') {
      records.hide()
      tool = 'finish'
      scope = id
      part = Object.hasOwn(cabinetParts(getRoom(id)), key) ? key : ''
      surface = part ? (['counter','fabric','back'].includes(part) ? 'wall' : 'wood') : key
      if (!Object.hasOwn(surfaces, surface)) surface = 'wood'
      group = query = ''
      panel.scrollTop = 0
      render()
    }
  }
  const getState = () => structuredClone({ mode, room, lighting, sun, plans, scheme, layout, doors, soft, view:scene?.view() })
  function state() {
    return { mode, room, lighting, sun, finishes:plans[scheme], layout, soft, doors, defaults:preset,
      record, route:record?.id, reduced: motion.matches || reduced, quality: $('#quality').value }
  }
  async function restore(data) {
    if (!data || (data.room && !getRoom(data.room)) || !['real','model'].includes(data.mode) ||
        !['A','B'].includes(data.scheme) || !validSun(data.sun) || !data.view) throw Error('无法恢复此机位。')
    validatePlans(rooms,catalog.materials,data.plans)
    records.hide()
    Object.assign(plans,data.plans)
    ;({mode, room, lighting, sun, scheme, layout, doors, soft} = data)
    scope = room || ''
    record = null
    tool = part = ''
    walk = false
    persist()
    render()
    scene.restoreView(data.view)
    await scene.ready()
  }
  let taking = Promise.resolve()
  function captureVariant({lighting: light, scheme: option, render: offline, signal: request}) {
    const run = async () => {
      request?.throwIfAborted()
      const original = getState()
      const pair = { ...original, scheme:option || scheme, lighting:light || lighting }
      if (light) pair.sun = { ...sun, enabled:false }
      try {
        scene.update({ ...state(), lighting:pair.lighting, sun:pair.sun, finishes:plans[pair.scheme], instant:true })
        await scene.ready()
        request?.throwIfAborted()
        const src = scene.snapshot()
        const payload = offline ? scene.frameSource()?.() : null
        return {src, state:pair, payload}
      } finally {
        if (!signal.aborted) scene.update({ ...state(), instant:true })
      }
    }
    const result = taking.then(run)
    taking = result.then(() => {}, () => {})
    return result
  }
  function forgetRoute() { record = route = null }
  function hideExtras() {
    $('#extras').hidden = true
    $('#more').setAttribute('aria-expanded', 'false')
  }
  function archive(tab) {
    hideExtras()
    tool = ''
    const owner = room
    if (tab === 'lines') { mode = 'model'; room = null; walk = false }
    records.show(tab, owner)
    render()
  }

  function enter(id) {
    records?.hide()
    forgetRoute()
    walk = false
    part = ''
    room = id || null
    scope = room || ''
    if (mode === 'plan') tool = room ? 'sheet' : ''
    else if (tool !== 'finish') tool = ''
    render()
  }
  function home() {
    mode = 'real'
    tool = ''
    enter(null)
  }
  function switchMode(next) {
    records.hide()
    forgetRoute()
    tool = part = ''
    mode = next
    if (mode === 'plan') room = null
    render()
  }
  function show(next) {
    records.hide()
    forgetRoute()
    tool = tool === next ? '' : next
    part = ''
    panel.scrollTop = 0
    if (tool === 'finish') {
      mode = 'real'
      scope = room || ''
    } else if (tool === 'palette') {
      mode = 'real'
    } else if (mode === 'plan') room = null
    render()
  }

  function finishes() {
    const target = el('select')
    target.setAttribute('aria-label', '应用范围')
    target.add(new Option('全屋同步', ''))
    for (const r of rooms) target.add(new Option('仅' + r.name, r.id))
    target.value = scope
    target.onchange = () => { scope = target.value; part = ''; render() }
    const parts = scope ? cabinetParts(getRoom(scope)) : {}
    if (!Object.hasOwn(parts, part)) part = ''
    const picker = el('select', '', 'part-picker')
    picker.setAttribute('aria-label','换材部位')
    picker.add(new Option('房间整体', ''))
    for (const [id, title] of Object.entries(parts)) picker.add(new Option(title, id))
    picker.value = part
    picker.onchange = () => {
      part = picker.value
      if (part) {
        surface = ['counter','fabric','back'].includes(part) ? 'wall' : 'wood'
        if (room === scope) scene.focus(part)
      }
      query = group = ''
      render()
    }

    const tabs = el('div', '', 'tabs categories')
    for (const [id, label] of Object.entries(surfaces)) {
      const b = button(label, () => {
        if (surface === id) return
        surface = id
        query = group = ''
        panel.scrollTop = 0
        render()
      })
      b.dataset.surface = id
      pressed(b, surface === id)
      tabs.append(b)
    }
    const selected = rooms.filter(r => !scope || scope === r.id)
    const current = catalog.entries.find(m => selected.every(r =>
      follow(plans[scheme][r.id], part || surface, preset[part]) === m.id))
    const pool = catalog.entries.filter(m => m.surface === surface)
    const search = el('input')
    search.type = 'search'
    search.autocomplete = 'off'
    search.placeholder = '品牌、色号或名称'
    search.setAttribute('aria-label', '搜索材质')
    search.value = query
    const filter = el('select')
    filter.setAttribute('aria-label', '筛选材质')
    filter.add(new Option('全部', ''))
    for (const tag of new Set(pool.map(m => m.group))) filter.add(new Option(tag, tag))
    if (surface === 'wall') {
      filter.add(new Option('热门漆色', '品牌热门色'))
      filter.add(new Option('年度趋势', '2026'))
    }
    filter.value = group
    const tools = el('div', '', 'filter-bar')
    tools.append(search, filter)
    const summary = el('div', '', 'swatch-info')
    const badge = el('span', '', 'sample-dot')
    if (current) badge.style.backgroundColor = current.color
    else badge.classList.add('mixed')
    const label = el('div')
    label.append(el('strong', current ? current.name + ' · ' + current.color.toUpperCase() : '各房间搭配不同'))
    label.append(el('small', current ? [current.basis, current.method || '项目材质'].filter(Boolean).join(' · ') :
      '选择色样可统一当前范围'))
    summary.append(badge, label)
    const count = el('span', '', 'result-count')
    count.setAttribute('role', 'status')
    summary.append(count)
    const grid = el('div', '', 'samples')
    const hints = el('div', '', 'more-matches')
    function populate() {
      const options = pool.filter(m => matches(m, query) && (!group || m.group === group || m.basis?.startsWith(group)))
      grid.replaceChildren()
      hints.replaceChildren()
      count.textContent = options.length + ' 款'
      if (!options.length) {
        hints.append(el('p', '这一类没有匹配的材质。'))
        if (group || query) hints.append(button('清空筛选', () => {
          search.value = query = filter.value = group = ''
          populate()
          search.focus()
        }))
      }
      if (query.trim()) {
        for (const [key, title] of Object.entries(surfaces)) {
          if (key === surface) continue
          const n = catalog.entries.filter(m => m.surface === key && matches(m, query)).length
          if (n) hints.append(button(title + '有 ' + n + ' 款 →', () => {
            surface = key
            group = ''
            panel.scrollTop = 0
            render()
          }))
        }
      }
      for (const m of options) {
        const b = button('', () => {
          choose(m.id, selected)
        })
        b.dataset.material = m.id
        const swatch = el('i')
        swatch.style.backgroundColor = m.color
        const image = imageUrl(m)
        if (image) swatch.style.backgroundImage = 'url("' + image + '")'
        else if (m.pattern && m.pattern !== 'plain') {
          if (!thumbnails.has(m.id)) thumbnails.set(m.id, drawPattern(m, 128).toDataURL())
          swatch.style.backgroundImage = 'url("' + thumbnails.get(m.id) + '")'
        }
        const brand = { 'Benjamin Moore': '本杰明摩尔', 'Sherwin-Williams': '宣伟' }[m.brand] || m.brand?.split(' ')[0]
        const ref = [brand, m.code !== m.name && m.code].filter(Boolean).join(' ')
        const detail = [m.name, m.english, m.brand, m.code, m.method, m.color.toUpperCase()].filter(Boolean).join(' · ')
        b.title = detail
        b.setAttribute('aria-label', detail)
        b.append(swatch, el('strong', m.name), el('small', ref || m.color.toUpperCase()))
        pressed(b, current?.id === m.id)
        grid.append(b)
      }
    }
    search.oninput = () => { query = search.value; populate(); panel.scrollTop = 0 }
    search.onkeydown = event => {
      if (event.key === 'Escape' && query) {
        event.preventDefault()
        event.stopPropagation()
        search.value = query = ''
        populate()
      }
    }
    filter.onchange = () => { group = filter.value; populate(); panel.scrollTop = 0 }
    populate()
    const head = el('div', '', 'finish-head')
    head.append(target, tabs)
    if (Object.keys(parts).length) head.append(picker)
    head.append(tools, summary)
    const add = button('＋ 添加样板', () => addSample(surface, item => {
      validateProject({ ...project, materials:[...project.materials,...personal,item] })
      catalog.register(item)
      personal.push(item)
      scene?.register(item)
      query = group = ''
      choose(item.id, selected)
    }), 'add-sample')
    const actions = el('div', '', 'finish-actions')
    const save = button('导出方案 ' + scheme, () => {
      try {
        const output = catalog.exportProject(plans[scheme])
        if (source === 'preview') output.title = '单间试配'
        download(output)
      }
      catch (error) { notify(error.message) }
    }, 'primary')
    save.title = '导出含尺寸、线路和素材文件名的个人项目，请妥善保管。'
    actions.append(button(part ? '恢复联动' : '还原' + surfaces[surface], () => {
      for (const r of selected) {
        if (part) delete plans[scheme][r.id][part]
        else plans[scheme][r.id][surface] = base[r.id][surface]
      }
      persist()
      render()
    }, 'muted part-reset'), save)
    panel.append(head, add, hints, grid, el('p', '导出含户型、选用的样板和项目线路，请妥善保管。'), actions)
  }

  function sheet() {
    const data = getRoom(room)
    panel.append(el('h3', '房间尺寸'), el('p', '宽 ' + data.width + ' m　进深 ' + data.depth + ' m'),
      el('p', '层高 ' + data.height + ' m　面积 ' + (data.width * data.depth).toFixed(2) + ' m²'))
    if (data.drawing) {
      const a = el('a', '打开本地图纸')
      a.href = '/assets/' + encodeURIComponent(data.drawing)
      a.target = '_blank'
      a.rel = 'noopener noreferrer'
      if (!/\.pdf$/i.test(data.drawing)) {
        const img = el('img')
        img.src = a.href
        img.alt = data.name + '图纸'
        a.prepend(img)
      }
      panel.append(a)
    }
    panel.append(button('图纸与记录', () => archive('files')), button('查看铺贴', () => archive('paving')))
    panel.append(button('进入 3D 实景', () => switchMode('real'), 'primary'))
  }

  // ---- 编辑模式：数据、写回、面板 -------------------------------------------
  const r3 = v => Math.round(Number(v) * 1000) / 1000
  function itemsOf(id) {
    if (!roomFurniture) return []
    if (!Array.isArray(roomFurniture[id])) roomFurniture[id] = []
    return roomFurniture[id]
  }
  // 添加/替换素材落到的房间：选中的家具所在房间 → 当前所在房间 → 全屋视角默认客厅
  function targetRoomId() {
    return sel?.roomId || room || (roomFurniture?.living ? 'living' : project.rooms.find(r => roomFurniture && roomFurniture[r.id])?.id)
  }
  function resolvedModel(it, roomId) {
    if (it.model) return it.model
    return pickLoong(it.t, it, getRoom(roomId)?.kind, assetMeta)?.ref || ''
  }
  function pushUndo() {
    if (!roomFurniture) return
    undoStack.push(structuredClone({ rooms: roomFurniture, sel }))
    if (undoStack.length > 60) undoStack.shift()
    redoStack.length = 0
  }
  function ensureEdits() {
    if (!roomFurniture) roomFurniture = {}
    if (!editsActive) { roomFurniture = structuredClone(roomFurniture); editsActive = true }
  }
  function saveEdits() {
    clearTimeout(saveEditsTimer)
    saveEditsTimer = null
    if (!editsActive || !roomFurniture) return Promise.resolve()
    return fetch(api('/api/edits'), { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ version: 1, rooms: roomFurniture }) })
      .then(r => r.json().then(d => { if (!r.ok || !d.ok) throw Error(d.error || '保存失败') }))
      .catch(err => notify('保存失败：' + err.message))
  }
  function queueSave() { clearTimeout(saveEditsTimer); saveEditsTimer = setTimeout(saveEdits, 320) }
  function refreshRoom(roomId) { scene?.applyItems(roomId, itemsOf(roomId)) }
  function refreshAllRooms() {
    if (!roomFurniture) return
    for (const r of project.rooms) scene?.applyItems(r.id, Array.isArray(roomFurniture[r.id]) ? roomFurniture[r.id] : [])
  }
  function setFurnitureTheme(id) {
    themeId = id
    try { localStorage.setItem(THEME_KEY, themeId) } catch {}
    scene?.setTheme(currentTheme())
    refreshAllRooms()
  }
  function applyTheme(id) {
    const theme = themeById(id)
    themeSnapshot = { plans: structuredClone(plans), scheme, themeId }
    setFurnitureTheme(theme.id)
    const map = resolveThemeMaterials(themeFinishes(theme, rooms), new Set(catalog.materials.map(m => m.id)))
    for (const r of rooms) plans[scheme][r.id] = map[r.id]
    persist()
    paletteApplied = true
    const at = paletteOrder.findIndex(t => t.id === theme.id)
    if (at >= 0) paletteIndex = at
    notify('已套用「' + theme.name + '」：' + theme.tagline)
    render()
  }
  function undoTheme() {
    if (!themeSnapshot) return
    const snap = themeSnapshot
    themeSnapshot = null
    for (const key of ['A', 'B']) Object.assign(plans[key], structuredClone(snap.plans[key]))
    scheme = snap.scheme
    setFurnitureTheme(snap.themeId)
    persist()
    paletteApplied = false
    render()
    notify('已撤销上次套用')
  }
  function resetFinishes() {
    themeSnapshot = { plans: structuredClone(plans), scheme, themeId }
    for (const r of rooms) plans[scheme][r.id] = { ...base[r.id] }
    setFurnitureTheme(DEFAULT_THEME)
    persist()
    paletteApplied = false
    render()
    notify('已恢复原始材质与默认家具配色')
  }
  const editCallbacks = {
    onSelect(info) {
      if (info) {
        const same = sel && sel.roomId === info.roomId && sel.index === info.index
        if (!same) pushUndo()
        sel = { roomId: info.roomId, index: info.index }
      } else sel = null
      if (editing) { if (info && !tool) tool = 'edit'; render() }
    },
    onMove({ roomId, index, x, z }) {
      const it = roomFurniture?.[roomId]?.[index]
      if (!it) return
      it.x = r3(x); it.z = r3(z)
      queueSave()
    },
    onMoveEnd({ moved }) { if (moved && editing) render() }
  }
  function setEditing(on) {
    if (on && !baseRooms) { notify('这个项目没有家具数据（furniture.json）'); return }
    editing = on
    if (on) { ensureEdits(); tool = 'edit' } else { if (tool === 'edit' || tool === 'assets') tool = ''; sel = null }
    scene?.setEditMode(editing, editCallbacks)
    render()
  }
  function applySnapshot(snap) {
    roomFurniture = snap.rooms
    sel = snap.sel || null
    refreshAllRooms()
    if (editing) scene?.setEditMode(true, editCallbacks)
    if (sel) scene?.selectItem(sel.roomId, sel.index)
    saveEdits()
    render()
  }
  function undo() {
    if (!undoStack.length) return
    redoStack.push(structuredClone({ rooms: roomFurniture, sel }))
    applySnapshot(undoStack.pop())
  }
  function redo() {
    if (!redoStack.length) return
    undoStack.push(structuredClone({ rooms: roomFurniture, sel }))
    applySnapshot(redoStack.pop())
  }
  function revertEdits() {
    if (!baseRooms) return
    if (!confirm('恢复基线会丢弃全部手工编辑（private/edits.json）。继续？')) return
    fetch(api('/api/edits'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ revert: true }) })
      .catch(() => notify('恢复基线失败'))
    editsActive = false
    roomFurniture = structuredClone(baseRooms)
    sel = null; undoStack = []; redoStack = []
    refreshAllRooms()
    if (editing) scene?.setEditMode(true, editCallbacks)
    render()
    notify('已恢复基线（furniture.json）')
  }
  function numField(label, value, step, onCommit) {
    const wrap = document.createElement('label')
    wrap.append(document.createTextNode(label))
    const input = document.createElement('input')
    input.type = 'number'; input.step = String(step); input.value = String(value)
    input.addEventListener('change', () => { const v = Number(input.value); if (Number.isFinite(v)) onCommit(v); else render() })
    wrap.append(input)
    return wrap
  }
  function editPanel() {
    const roomId = sel?.roomId || room || null
    const addRow = el('div', '', 'control-row')
    addRow.append(iconButton('plus', '添加家具', () => { assetMode = 'add'; assetQuery = ''; tool = 'assets'; render() }, 'edit-add'))
    const it = sel ? itemsOf(sel.roomId)[sel.index] : null
    if (!it) {
      panel.append(el('p', '点场景里的家具选中；拖动选中件即可移动。空白处左键拖 / 右键拖 / Alt+左键拖转视角，滚轮缩放。', 'edit-tip'))
      panel.append(addRow)
    } else {
      const meta = assetMeta(resolvedModel(it, sel.roomId))
      const label = it.name || TYPE_LABEL[it.t] || '自定义'
      const sub = meta && meta.name && !label.includes(meta.name) ? ' · ' + meta.name : ''
      const card = el('div', '', 'edit-card')
      card.append(el('small', `${getRoom(sel.roomId)?.name || sel.roomId} · 选中家具`, 'edit-kicker'))
      card.append(el('strong', `${label}${sub}`))
      if (meta) card.append(el('small', `${Number(meta.w).toFixed(2)}×${Number(meta.d).toFixed(2)}×${Number(meta.h).toFixed(2)} m${meta.actions ? ' · 可开合 ' + meta.actions + ' 处' : ''}`))
      panel.append(card)
      const grid = el('div', '', 'measure')
      const commit = (key, v) => { pushUndo(); it[key] = r3(v); refreshRoom(sel.roomId); queueSave(); render() }
      grid.append(
        numField('X 东西向 m', it.x, .01, v => commit('x', v)),
        numField('Z 南北向 m', it.z, .01, v => commit('z', v)),
        numField('旋转 °', it.r || 0, 1, v => commit('r', v)),
        numField('宽 m', it.w, .05, v => commit('w', v)),
        numField('深 m', it.d, .05, v => commit('d', v)),
        numField('高 m', it.h, .05, v => commit('h', v))
      )
      panel.append(grid)
      const row = el('div', '', 'control-row edit-actions')
      row.append(
        iconButton('swap', '换素材', () => { assetMode = 'replace'; assetQuery = ''; tool = 'assets'; render() }),
        iconButton('copy', '复制', () => {
          pushUndo()
          const copy = { ...it, x: r3(it.x + .35), z: r3(it.z + .35) }
          itemsOf(sel.roomId).push(copy)
          const index = itemsOf(sel.roomId).length - 1
          sel = { roomId: sel.roomId, index }
          refreshRoom(sel.roomId); queueSave(); render(); scene?.selectItem(sel.roomId, index)
        }),
        iconButton('trash', '删除', () => {
          pushUndo()
          itemsOf(sel.roomId).splice(sel.index, 1)
          sel = null
          refreshRoom(roomId); queueSave(); render()
        }, 'danger')
      )
      if (scene?.hasMotion(sel.roomId, sel.index)) row.append(iconButton('open', '开合', () => { scene.toggleOpen(sel.roomId, sel.index); render() }))
      panel.append(row)
      panel.append(addRow)
    }
    const hist = el('div', '', 'control-row edit-history')
    const undoBtn = iconButton('undo', '撤销', undo); undoBtn.disabled = !undoStack.length
    const redoBtn = iconButton('redo', '重做', redo); redoBtn.disabled = !redoStack.length
    const resetBtn = iconButton('reset', '恢复基线', revertEdits)
    resetBtn.title = '丢弃 edits.json，回到 furniture.json 原始摆放'
    hist.append(undoBtn, redoBtn, resetBtn)
    panel.append(el('div', '', 'edit-divider'))
    panel.append(hist)
    panel.append(el('p', `编辑写入 private/${source === 'private/f2' ? 'f2/' : ''}edits.json（原 furniture.json 不动）。`, 'edit-note'))
  }
  // ---- 我的模型：导入 / 商品图生成 -------------------------------------------
  function fileDataUrl(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result || ''))
      reader.onerror = () => reject(Error('读取图片失败'))
      reader.readAsDataURL(file)
    })
  }
  async function refreshUserAssets() {
    const fresh = await fetch(api('/api/assets')).then(r => r.ok ? r.json() : null).catch(() => null)
    if (fresh) setAssets(fresh)
  }
  async function measureUserModel(id) {
    try {
      const inst = await loadRef('user:' + id)
      let { x, y, z } = inst.size || {}
      if (![x, y, z].every(v => Number.isFinite(v) && v > 1e-4)) return
      // 有的模型以厘米为单位：最大边超过 4 m 视为厘米，换算成米
      if (Math.max(x, y, z) > 4) { x /= 100; y /= 100; z /= 100 }
      const clamp = v => Math.min(20, Math.max(0.02, v))
      await fetch(api('/api/import-model/meta'), { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, w: clamp(x), h: clamp(y), d: clamp(z) }) }).catch(() => null)
    } catch {}
  }
  function pickImportFiles() {
    document.querySelector('#asset-import-input')?.click()
  }
  async function importFiles(files) {
    if (importing) return
    importing = true
    let done = 0, lastError = ''
    for (const file of files) {
      try {
        if (!/\.glb$/i.test(file.name)) throw Error(file.name + '：只支持 .glb（单个二进制 GLB 文件）')
        if (file.size > 80 * 1024 * 1024) throw Error(file.name + '：超过 80 MB，请先压缩或减面')
        notify('正在导入 ' + file.name + ' …')
        const res = await fetch(api('/api/import-model?name=' + encodeURIComponent(file.name)), { method: 'POST', headers: { 'Content-Type': 'model/gltf-binary' }, body: file })
        const data = await res.json().catch(() => ({}))
        if (!res.ok || !data.ok) throw Error(file.name + '：' + (data.error || '导入失败'))
        await refreshUserAssets()
        await measureUserModel(data.model.id)
        done++
      } catch (err) { lastError = err.message || '导入失败' }
    }
    importing = false
    await refreshUserAssets()
    if (done) { assetTab = 'user'; assetCat.user = 'all'; assetQuery = ''; notify('已导入 ' + done + ' 个模型' + (lastError ? '；' + lastError : '')) }
    else notify(lastError || '没有导入任何模型')
    if (tool === 'assets') render()
  }
  async function loadAiConfig() {
    if (ai.loaded) return
    try {
      const data = await fetch(api('/api/generate-model')).then(r => r.ok ? r.json() : null)
      if (data) {
        ai = { loaded: true, configured: !!data.configured, provider: data.provider || 'tripo', model: data.model || '' }
        if (!aiModel) aiModel = ai.model || 'P1-20260311'
      } else ai = { loaded: true, configured: false, provider: 'tripo', model: '' }
    } catch { ai = { loaded: true, configured: false, provider: 'tripo', model: '' } }
    if (aiOpen && tool === 'assets') render()
  }
  function pollAiJob(id) {
    clearTimeout(aiTimer)
    const started = Date.now()
    const tick = async () => {
      if (!aiJob || aiJob.id !== id) return
      try {
        const res = await fetch(api('/api/generate-model?id=' + encodeURIComponent(id)))
        const data = await res.json().catch(() => ({}))
        if (!aiJob || aiJob.id !== id) return
        if (data.status === 'done') {
          aiJob = { ...aiJob, status: 'done', progress: 100, model: data.model, credits: data.credits }
          await refreshUserAssets()
          if (data.model?.id) await measureUserModel(data.model.id)
          await refreshUserAssets()
          assetTab = 'user'; assetCat.user = 'all'; assetQuery = ''
          notify('已生成模型：' + (data.model?.name || aiJob.name))
          if (tool === 'assets') render()
          return
        }
        if (data.status === 'failed') {
          aiJob = { ...aiJob, status: 'failed', error: data.error || '生成失败' }
          if (tool === 'assets') render()
          return
        }
        if (data.progress && data.progress !== aiJob.progress) {
          aiJob = { ...aiJob, progress: data.progress }
          if (tool === 'assets') render()
        }
        if (Date.now() - started > 20 * 60 * 1000) {
          aiJob = { ...aiJob, status: 'failed', error: '等待超过 20 分钟，可稍后到 Tripo / Meshy 网站控制台查看任务结果' }
          if (tool === 'assets') render()
          return
        }
        aiTimer = setTimeout(tick, 4000)
      } catch { aiTimer = setTimeout(tick, 6000) }
    }
    aiTimer = setTimeout(tick, 3000)
  }
  function stopTbAuto() { if (aiTbTimer) { clearTimeout(aiTbTimer); aiTbTimer = null } }
  async function fetchTaobaoImages(auto = false) {
    stopTbAuto()
    if (aiTbBusy) return
    if (!aiTbUrl.trim()) { notify('先粘贴淘宝或天猫商品链接'); return }
    aiTbBusy = true
    if (!auto) { aiTbRetries = 0; aiTbMsg = '正在打开淘宝商品页读取主图…' }
    if (tool === 'assets') render()
    try {
      const res = await fetch(api('/api/taobao/images'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url: aiTbUrl }) })
      const data = await res.json().catch(() => ({}))
      if (data.code === 'NEED_LOGIN' || data.code === 'NEED_CAPTCHA') {
        aiTbMsg = data.error || '请在弹出的窗口完成登录/验证，网页会自动继续…'
        aiTbRetries++
        if (aiTbRetries <= 45 && aiOpen && aiSource === 'taobao') {
          aiTbTimer = setTimeout(() => { aiTbBusy = false; fetchTaobaoImages(true) }, 4000)
          return
        }
        aiTbMsg += '（等待超时，操作完成后请再点一次「读取商品图」）'
        return
      }
      if (!res.ok || !data.ok) { aiTbMsg = data.error || '抓图失败，请换链接重试'; return }
      aiTbImages = data.images || []
      aiTbSelected = aiTbImages[0]?.src || ''
      aiTbMsg = `已抓到 ${aiTbImages.length} 张商品图（第 1 张已默认选中，点缩略图可换）。挑单件最清楚的一张生成，避开海报大字/组合套装图。`
      if (aiTbImages.length) {
        const t = (data.title || '').replace(/\s+/g, ' ').slice(0, 24).trim()
        if (!aiName || aiName === aiTbAutoName) { aiName = t; aiTbAutoName = t }
      }
    } catch (e) {
      aiTbMsg = e?.message || '网络请求失败'
    } finally {
      aiTbBusy = false
      if (tool === 'assets') render()
    }
  }
  function aiForm() {
    const box = el('div', '', 'ai-form')
    if (!ai.loaded) { box.append(el('p', '正在检查图生 3D 服务…', 'edit-note')); return box }
    if (!ai.configured) {
      box.append(el('p', '还没配置图生 3D 的 Key。有 Tripo Key 的话直接写进 ai.json 的 providers.tripo.apiKey（或在程序目录新建 ai3d.json 写下面任一种格式），保存后立刻生效、不用重启：', 'ai-tip'))
      box.append(el('code', '{ "tripoKey": "tsk_你的Tripo Key" }'))
      box.append(el('code', '{ "provider": "meshy", "meshyKey": "你的Meshy Key" }'))
      return box
    }
    if (aiJob) {
      if (aiJob.status === 'running') {
        box.append(el('p', `正在生成「${aiJob.name}」（${aiJob.progress || 0}%）…通常 1–3 分钟，可先继续看房。`, 'ai-status'))
      } else if (aiJob.status === 'failed') {
        box.append(el('p', '生成失败：' + (aiJob.error || '未知原因'), 'ai-status err'))
        box.append(button('重新选图', () => { aiJob = null; if (tool === 'assets') render() }, 'ai-reset'))
      } else {
        const cTxt = aiJob.credits !== null && aiJob.credits !== undefined ? `（消耗 ${aiJob.credits} 积分）` : ''
        box.append(el('p', `已生成「${aiJob.model?.name || aiJob.name}」${cTxt}，已放进「我的模型」。`, 'ai-status ok'))
        box.append(button('再生成一个', () => { aiJob = null; if (tool === 'assets') render() }, 'ai-reset'))
      }
      return box
    }
    const isTripo = ai.provider !== 'meshy'
    box.append(el('p', isTripo
      ? `图生 3D 走 Tripo（扣 Tripo 余额，非按量现金）。选一张正面、背景干净的商品图（JPG/PNG/WebP ≤ 20 MB），约 1–3 分钟生成带 PBR 贴图的 3D 模型放进「我的模型」，尺寸自动估算、入库后可改。`
      : '选一张商品图（正面、背景干净，JPG/PNG/WebP ≤ 20 MB），约 1–2 分钟生成带贴图的 3D 模型并放进「我的模型」。', 'ai-tip'))
    let modelSel = null
    if (isTripo) {
      modelSel = document.createElement('select')
      modelSel.className = 'ai-model-sel'
      const opts = [
        ['P1-20260311', 'P1 经济低模 · 约 ¥3.50/个（50 积分，推荐）'],
        ['P2-20260801', 'P2 高精度四边面 · 约 ¥7.70/个（110 积分）'],
        ['v3.5-20261108', 'H3.5 旗舰细节 · 约 ¥2.80 起/个（面数偏高）']
      ]
      for (const [v, t] of opts) modelSel.add(new Option(t, v))
      modelSel.value = opts.some(o => o[0] === aiModel) ? aiModel : 'P1-20260311'
      aiModel = modelSel.value
      modelSel.onchange = () => { aiModel = modelSel.value }
    }
    const srcTabs = el('div', '', 'ai-src-tabs')
    for (const [id, label] of [['file', '上传商品图'], ['taobao', '淘宝链接']]) {
      const b = button(label, () => { if (aiSource === id) return; aiSource = id; stopTbAuto(); if (tool === 'assets') render() }, id === aiSource ? 'active' : '')
      b.type = 'button'
      srcTabs.append(b)
    }
    box.prepend(srcTabs)
    const fileLabel = el('label', '', 'ai-file')
    const fileName = el('span', aiFile ? aiFile.name : '选择商品图…')
    const fi = document.createElement('input'); fi.type = 'file'; fi.accept = 'image/png,image/jpeg,image/webp'
    fi.addEventListener('change', () => { aiFile = fi.files[0] || null; fileName.textContent = aiFile ? aiFile.name : '选择商品图…' })
    fileLabel.append(fileName, fi)
    const nameInput = document.createElement('input'); nameInput.type = 'text'; nameInput.maxLength = 30
    nameInput.placeholder = '模型名称（可留空）'; nameInput.value = aiName
    nameInput.addEventListener('input', () => { aiName = nameInput.value })

    let tbWrap = null
    if (aiSource === 'taobao') {
      tbWrap = el('div', '', 'ai-tb-wrap')
      const tbInput = document.createElement('input')
      tbInput.type = 'url'; tbInput.placeholder = '粘贴淘宝/天猫商品链接或分享文案…'
      tbInput.value = aiTbUrl
      tbInput.addEventListener('input', () => { aiTbUrl = tbInput.value })
      tbInput.addEventListener('keydown', e => { if (e.key === 'Enter' && !aiTbBusy) fetchTaobaoImages() })
      const tbBtn = button(aiTbBusy ? '正在读取…' : '读取商品图', () => fetchTaobaoImages(), 'ai-tb-fetch')
      tbBtn.type = 'button'; tbBtn.disabled = aiTbBusy
      tbWrap.append(tbInput, tbBtn)
      if (aiTbMsg) tbWrap.append(el('p', aiTbMsg, 'ai-tb-msg'))
      if (aiTbImages?.length) {
        const grid = el('div', '', 'ai-tb-grid')
        aiTbImages.forEach((im, idx) => {
          const item = document.createElement('button')
          item.type = 'button'
          item.className = 'ai-tb-thumb' + (im.src === aiTbSelected ? ' active' : '')
          item.title = `第 ${idx + 1} 张主图，点击选用`
          const img = document.createElement('img')
          img.src = im.src; img.alt = `主图 ${idx + 1}`; img.loading = 'lazy'
          const tag = el('span', String(idx + 1))
          item.append(img, tag)
          item.onclick = () => { aiTbSelected = im.src; if (tool === 'assets') render() }
          grid.append(item)
        })
        tbWrap.append(grid)
      }
    }

    const go = iconButton('spark', '生成 3D 模型', async () => {
      const isTb = aiSource === 'taobao'
      if (isTb && !aiTbSelected) { notify('先点「读取商品图」并选一张主图'); return }
      if (!isTb && !aiFile) { notify('先选一张商品图'); return }
      if (!isTb && aiFile.size > 20 * 1024 * 1024) { notify('图片超过 20 MB，请压缩后再试'); return }
      go.disabled = true
      try {
        const image = isTb ? aiTbSelected : await fileDataUrl(aiFile)
        const name = aiName || (isTb ? '淘宝商品模型' : aiFile.name.replace(/\.[^.]+$/, ''))
        const res = await fetch(api('/api/generate-model'), { method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ image, name, model: isTripo ? (modelSel?.value || aiModel) : undefined }) })
        const data = await res.json().catch(() => ({}))
        if (!res.ok || !data.ok) throw Error(data.error || '创建任务失败')
        aiJob = { id: data.job, name, status: 'running', progress: 0 }
        aiFile = null; aiTbImages = null; aiTbSelected = ''; aiTbMsg = ''
        stopTbAuto()
        pollAiJob(data.job)
        notify('已提交生成任务，约 1–3 分钟')
        if (tool === 'assets') render()
      } catch (err) { notify(err.message || '生成失败'); go.disabled = false }
    }, 'primary ai-go')
    if (tbWrap) box.append(tbWrap)
    else box.append(fileLabel)
    box.append(nameInput)
    if (modelSel) box.append(modelSel)
    box.append(go)
    return box
  }
  function assetPanel() {
    const replace = assetMode === 'replace' && sel
    const roomIdForAdd = targetRoomId()
    const addRoom = getRoom(roomIdForAdd)
    const back = button('返回编辑', () => { tool = 'edit'; render() }, 'asset-back')
    back.prepend(icon('back'))
    panel.append(back)
    panel.append(el('p', replace
      ? '选一个素材替换选中家具（自动贴合原占地，位置与朝向保留）。'
      : `在「${addRoom?.name || '房间'}」添加一件素材，添加后可拖动摆位。`, 'asset-tip'))
    const bar = el('div', '', 'filter-bar asset-bar')
    const tabs = el('div', '', 'tabs asset-tabs')
    const lists = assetLists()
    const catName = (tab, m) => tab === 'loong' ? (m.category || '其他') : tab === 'user' ? (m.category || '本地导入') : (CC0_CAT[m.category] || m.category || '其他')
    for (const [key, label] of [['loong', 'loong 白模'], ['cc0', 'CC0 素材'], ['user', '我的模型']]) {
      const b = button(`${label} ${lists[key]?.length || 0}`, () => { assetTab = key; render() })
      b.setAttribute('aria-pressed', String(assetTab === key))
      tabs.append(b)
    }
    const searchWrap = el('div', '', 'asset-search')
    searchWrap.append(icon('search'))
    const input = document.createElement('input')
    input.type = 'search'; input.placeholder = '搜名称 / 类别 / 尺寸'; input.value = assetQuery
    input.setAttribute('aria-label', '搜索素材')
    input.addEventListener('input', () => { assetQuery = input.value.trim(); renderList() })
    searchWrap.append(input)
    bar.append(tabs, searchWrap)
    panel.append(bar)
    // 我的模型：本地 GLB 导入 + 商品图生成（Meshy）
    const imp = el('div', '', 'import-bar')
    imp.append(
      iconButton('plus', '导入 GLB', () => pickImportFiles(), 'import-btn'),
      iconButton('spark', '商品图生成', () => { aiOpen = !aiOpen; if (aiOpen) loadAiConfig(); panel.scrollTop = 0; render() }, 'import-btn')
    )
    panel.append(imp)
    const fileInput = document.createElement('input')
    fileInput.type = 'file'; fileInput.id = 'asset-import-input'; fileInput.accept = '.glb,model/gltf-binary'
    fileInput.multiple = true; fileInput.hidden = true
    fileInput.addEventListener('change', () => { const files = [...(fileInput.files || [])]; if (files.length) importFiles(files) })
    panel.append(fileInput)
    if (aiOpen) panel.append(aiForm())
    const chips = el('div', '', 'asset-chips')
    const count = el('p', '', 'asset-count')
    const list = el('div', '', 'asset-grid')
    const more = el('div', '', 'asset-more')
    panel.append(chips, count, list, more)

    let limit = 24, lastKey = '', observer = null
    function sizeText(m) {
      const n = v => Number(v || 0).toFixed(2)
      return `${n(m.w)}×${n(m.d)}×${n(m.h)} m`
    }
    function renderList() {
      const all = lists[assetTab] || []
      const tab = assetTab
      if (assetCat[tab] !== 'all' && !all.some(m => catName(tab, m) === assetCat[tab])) assetCat[tab] = 'all'
      const cats = new Map()
      for (const m of all) { const k = catName(tab, m); cats.set(k, (cats.get(k) || 0) + 1) }
      const ordered = [...cats.entries()].sort((a, b) => b[1] - a[1])
      if (tab === 'cc0') ordered.sort((a, b) => (Object.values(CC0_CAT).indexOf(a[0]) + 1 || 99) - (Object.values(CC0_CAT).indexOf(b[0]) + 1 || 99))
      const chipRow = [['all', '全部', all.length], ...ordered.map(([k, n]) => [k, k, n])].map(([key, label, n]) => {
        const b = button(`${label} ${n}`, () => { assetCat[tab] = key; renderList(); chips.scrollTop = 0 })
        b.setAttribute('aria-pressed', String(assetCat[tab] === key))
        return b
      })
      chips.replaceChildren(...chipRow)
      const activeChip = chips.querySelector('[aria-pressed=true]')
      chips.scrollLeft = 0
      if (activeChip) {
        const cr = chips.getBoundingClientRect(), ar = activeChip.getBoundingClientRect()
        chips.scrollLeft = Math.max(0, chips.scrollLeft + (ar.left - cr.left) - (chips.clientWidth - ar.width) / 2)
      }
      const cat = assetCat[tab]
      const q = assetQuery.toLowerCase()
      const matched = all.filter(m => (cat === 'all' || catName(tab, m) === cat) &&
        (!q || (m.name + ' ' + catName(tab, m) + ' ' + m.category + ' ' + m.id).toLowerCase().includes(q)))
      const key = [tab, cat, q].join('|')
      if (key !== lastKey) { limit = 24; lastKey = key; panel.scrollTop = 0 }
      count.textContent = `${cat === 'all' ? '全部' : cat} · ${matched.length} 件${q ? `（搜索「${assetQuery}」）` : ''}`
      observer?.disconnect()
      const shown = matched.slice(0, limit)
      const curRef = replace ? resolvedModel(itemsOf(roomIdForAdd)[sel.index], roomIdForAdd) : ''
      const cards = shown.map(m => {
        const card = el('button', '', 'asset-card')
        card.type = 'button'
        card.title = `${m.name} · ${sizeText(m)}${m.actions ? ' · 可开合 ' + m.actions + ' 处' : ''}`
        const thumb = el('span', '', 'asset-thumb')
        const img = document.createElement('img')
        img.alt = ''; img.decoding = 'async'
        thumb.append(img)
        if (m.actions) thumb.append(el('i', '可开合', 'asset-badge'))
        if (replace && m.ref === curRef) card.classList.add('current')
        card.append(thumb, el('strong', m.name), el('small', sizeText(m)))
        card.onclick = () => chooseAsset(m)
        card._lazy = () => thumbFor(m).then(url => { if (url) { img.src = url; img.onload = () => img.classList.add('loaded') } })
        return card
      })
      list.replaceChildren(...cards)
      if (!cards.length) list.append(el('p', '没有匹配的素材，换个关键词或分类试试。', 'asset-empty'))
      if ('IntersectionObserver' in window) {
        observer = new IntersectionObserver(entries => {
          for (const e of entries) if (e.isIntersecting) { observer.unobserve(e.target); e.target._lazy?.() }
        }, { root: panel, rootMargin: '160px 0px' })
        for (const c of cards) observer.observe(c)
      } else for (const c of cards) c._lazy?.()
      const remain = matched.length - shown.length
      more.replaceChildren()
      if (remain > 0) {
        const b = button(`显示更多（还剩 ${remain} 件）`, () => { limit += 36; renderList() }, 'asset-more-btn')
        more.append(b)
      }
    }
    renderList()
  }
  function chooseAsset(m) {
    const roomId = targetRoomId()
    if (!roomId) { notify('没有可用房间'); return }
    ensureEdits()
    const items = itemsOf(roomId)
    pushUndo()
    const ref = assetTab + ':' + m.id
    if (assetMode === 'replace' && sel) {
      const it = items[sel.index]
      if (!it) return
      it.model = ref; it.name = m.name
      it.w = r3(m.w); it.d = r3(m.d); it.h = r3(m.h)
      refreshRoom(roomId); queueSave()
      tool = 'edit'; render()
      notify('已换素材：' + m.name)
    } else {
      const r = getRoom(roomId)
      const item = { t: 'custom', model: ref, name: m.name, x: r3(r.width / 2), z: r3(r.depth / 2), w: r3(m.w), d: r3(m.d), h: r3(m.h), r: 0 }
      items.push(item)
      const index = items.length - 1
      sel = { roomId, index }
      refreshRoom(roomId); queueSave()
      tool = 'edit'; render(); scene?.selectItem(roomId, index)
      notify('已添加：' + m.name + '，拖到想要的位置')
    }
  }

  function palettePanel() {
    if (paletteStage === 'ask') {
      panel.append(el('p', '回答 3 个小问题，按你的偏好推荐一套全屋配色；不想细选就点「说不好」，下面两题帮你挑。', 'palette-lead'))
      for (const q of QUESTIONS) {
        const block = el('section', '', 'palette-q')
        block.append(el('h3', q.title))
        const opts = el('div', '', 'palette-opts' + (q.key === 'feel' ? ' cols' : ''))
        for (const [key, label, desc] of q.options) {
          const b = button('', () => {
            paletteAnswers = { ...paletteAnswers, [q.key]: paletteAnswers[q.key] === key ? '' : key }
            panel.scrollTop = 0
            render()
          }, 'palette-opt')
          b.type = 'button'
          b.append(el('strong', label))
          if (desc) b.append(el('small', desc))
          pressed(b, paletteAnswers[q.key] === key)
          opts.append(b)
        }
        block.append(opts)
        panel.append(block)
      }
      const ready = !!(paletteAnswers.feel || paletteAnswers.light || paletteAnswers.wood)
      const go = iconButton('spark', '推荐一套配色', () => {
        if (!ready) { notify('先选一下想要的感觉，或点「说不好」'); return }
        if (paletteAnswers.feel === 'unsure' && !paletteAnswers.light && !paletteAnswers.wood) { notify('点了「说不好」后，再选一下明暗或木色，我好判断'); return }
        paletteOrder = themeOrder(paletteAnswers)
        paletteIndex = 0
        paletteStage = 'result'
        paletteApplied = false
        panel.scrollTop = 0
        render()
      }, 'palette-go primary')
      go.disabled = !ready
      panel.append(go)
      panel.append(el('p', '推荐来自本地 6 套主题（奶油原木 / 日式原木 / 北欧浅色 / 现代深色 / 中古胡桃 / 侘寂）；不联网，也不改户型与家具摆位。', 'edit-note'))
      return
    }
    if (!paletteOrder.length) { paletteOrder = THEMES.slice(); paletteIndex = Math.max(0, paletteOrder.findIndex(t => t.id === themeId)) }
    const theme = paletteOrder[paletteIndex] || currentTheme()
    const card = el('div', '', 'theme-card')
    card.append(el('small', theme.en, 'edit-kicker'))
    card.append(el('strong', theme.name))
    card.append(el('p', reasonFor(theme, paletteAnswers), 'theme-reason'))
    const sw = el('div', '', 'theme-swatches')
    for (const [label, color] of [['墙面', themeSwatch(theme.finishes.wall)], ['地面', themeSwatch(theme.finishes.floor)], ['木饰面', themeSwatch(theme.finishes.wood)], ['布艺', theme.slots.fabric], ['木作', theme.slots.wood], ['金属', theme.slots.metal]]) {
      const item = el('span', '', 'theme-sw')
      const dot = el('i'); dot.style.background = color
      item.append(dot, el('small', label))
      sw.append(item)
    }
    card.append(sw)
    panel.append(card)
    const applied = themeId === theme.id && paletteApplied
    const row = el('div', '', 'control-row palette-actions')
    row.append(
      iconButton('spark', applied ? '已套用到全屋' : '一键套用到全屋', () => applyTheme(theme.id), 'primary palette-apply'),
      button('换一套', () => { paletteIndex = (paletteIndex + 1) % paletteOrder.length; paletteApplied = false; panel.scrollTop = 0; render() }, 'palette-next')
    )
    panel.append(row)
    panel.append(el('p', '套用会一起替换：墙面 / 地面 / 木饰面（卫生间、阳台瓷砖保留）+ 全部家具配色。', 'edit-note'))
    const acts = el('div', '', 'control-row palette-undo')
    const un = iconButton('undo', '撤销上次套用', undoTheme, 'muted'); un.disabled = !themeSnapshot
    acts.append(un, iconButton('reset', '恢复原始材质', resetFinishes, 'muted'))
    panel.append(acts)
    panel.append(el('div', '', 'edit-divider'))
    panel.append(el('p', '其他 5 套主题（点一下预览）', 'palette-sub'))
    const others = el('div', '', 'theme-list')
    for (const t of THEMES) {
      if (t.id === theme.id) continue
      const b = button('', () => { paletteOrder = THEMES.slice(); paletteIndex = paletteOrder.findIndex(x => x.id === t.id); paletteApplied = false; panel.scrollTop = 0; render() }, 'theme-alt')
      b.type = 'button'
      const dots = el('span', '', 'theme-dots')
      for (const c of [themeSwatch(t.finishes.wall), themeSwatch(t.finishes.floor), t.slots.fabric, t.slots.wood]) { const i = el('i'); i.style.background = c; dots.append(i) }
      b.append(dots, el('strong', t.name))
      others.append(b)
    }
    panel.append(others)
  }

  function render() {
    studio?.activity()
    const planar = mode === 'plan'
    const hasCabinet = !!room && !!cabinetControls(getRoom(room)).length
    if (tool === 'cabinet' && !hasCabinet) tool = ''
    $('#local-tools').hidden = planar || !room
    $('#cabinet').hidden = !hasCabinet
    $('#stick').hidden = !walk || planar || !room
    $('#sun').hidden = mode !== 'real'
    $('#soft').hidden = $('#reset-view').hidden = planar
    $('#soft').textContent = soft ? '隐藏软装' : '显示软装'
    pressed($('#cabinet'), tool === 'cabinet')
    pressed($('#walk'), walk)
    pressed($('#sun'), tool === 'sun' || sun.enabled)
    const less = motion.matches || reduced
    const focused = document.activeElement?.dataset
    const scroll = panel.scrollTop
    document.body.classList.toggle('reduce', less)
    $('#title').textContent = room ? getRoom(room).name : '空间画布'
    $('#source').textContent = room ? '返回全屋 · Esc' : project.title
    $('#back').hidden = !room
    $('#rooms').value = room || ''
    $('#view').hidden = planar
    $('#plan').hidden = !planar
    $('#time').hidden = mode !== 'real'
    $('#schemes').hidden = mode !== 'real'
    $('#reduce').disabled = motion.matches
    pressed($('#reduce'), less)
    pressed($('#materials'), tool === 'finish')
    pressed($('#palette'), tool === 'palette')
    $('#floors').hidden = source === 'example'
    for (const b of all('#floors [data-floor]')) pressed(b, b.dataset.floor === floorId)
    $('#wallh').hidden = planar
    { const el = $('#wallh'); const opt = [...el.options].reduce((a, o) => Math.abs(Number(o.value) - wallBase) < Math.abs(Number(a.value) - wallBase) ? o : a); el.value = opt.value }
    pressed($('#edit'), editing)
    pressed($('#lines'), !$('#records').hidden && $('#records').dataset.recordsTab === 'lines')
    for (const b of all('[data-mode]')) pressed(b, b.dataset.mode === mode)
    for (const b of all('[data-light]')) pressed(b, !sun.enabled && b.dataset.light === lighting)
    for (const b of all('[data-scheme]')) pressed(b, b.dataset.scheme === scheme)
    $('.work').classList.toggle('open', !!tool)
    $('aside').inert = !tool
    const interior = mode === 'real' && !!room
    $('#quality').hidden = mode !== 'real'
    $('#guide').hidden = source !== 'example' || interior
    $('#camera-detail').hidden = !interior
    $('#hint').textContent = editing && !planar ? '编辑：拖家具移动 · 空白/右键/Alt 左键转视角 · Ctrl+Z 撤销' :
      room && !planar ? 'WASD 移动　拖动环视' : planar ? '点房间查看尺寸和图纸' :
      route ? '拖动查看走向 · Esc 收起线路' : '点房间进入 · 拖动旋转 · 滚轮缩放'
    $('#heading').textContent = tool === 'finish' ? '材质搭配' : tool === 'palette' ? '智能配色' : tool === 'edit' ? '编辑家具' : tool === 'assets' ? '素材库' : tool === 'cabinet' ? '门柜与收纳' : tool === 'sun' ? '日照与灯光' : getRoom(room)?.name || ''
    panel.classList.toggle('finishing', tool === 'finish')
    panel.classList.toggle('assets', tool === 'assets')
    panel.replaceChildren()
    if (tool === 'finish') finishes()
    if (tool === 'palette') palettePanel()
    if (tool === 'edit') editPanel()
    if (tool === 'assets') assetPanel()
    if (tool === 'cabinet') {
      const data = getRoom(room)
      drawCabinet(panel,data,layout[room] || {}, id => toggle(room,id), dims => {
        layout = { ...layout, [room]:{...layout[room],...dims, move:0,pet:0,empty:0,fold:1} }
        persist()
        render()
      }, () => scene.focus(Object.keys(cabinetParts(data))[0]))
    }
    if (tool === 'sun') drawSun(panel,sun,next => {
      sun = next
      lighting = !sun.enabled || solar(sun).day > .42 ? 'day' : 'night'
      pressed($('#sun'), true)
      for (const b of all('[data-light]')) pressed(b, !sun.enabled && b.dataset.light === lighting)
      scene?.update(state())
      studio?.activity()
      clearTimeout(saveTimer)
      saveTimer = setTimeout(persist,180)
    })
    if (tool === 'sheet') sheet()
    panel.scrollTop = scroll
    for (const key of ['material', 'surface', 'route']) {
      if (focused?.[key]) panel.querySelector('[data-' + key + '="' + focused[key] + '"]')?.focus({ preventScroll: true })
    }
    if (planar) {
      scene?.pause(true)
      renderPlanSurface()
      renderPlanBar()
      return
    }
    renderPlanBar()
    if (!canRender) return switchMode('plan')
    if (!scene) {
      try {
        scene = createScene($('#view'), { ...project, materials: catalog.materials }, { onRoom: enter, onError: notify,
          onPick:pick, onActivity:() => studio?.activity(), furniture: roomFurniture ? { rooms: roomFurniture } : furniture, theme: currentTheme(),
          onWalk:id => { room = scope = id; part = ''; render() } })
      } catch {
        canRender = false
        notify('当前浏览器无法启动三维视图，请检查 WebGL 2。平面仍可用。')
        return switchMode('plan')
      }
    }
    scene.pause(false)
    scene.setWallBase(wallBase)
    scene.setEditMode(editing, editCallbacks)
    scene.update(state())
  }

  // 调试/验收钩子（只读状态 + 少量入口）
  window.__app = {
    scene: () => scene, enter, setEditing, saveEdits, undo, redo,
    get editing() { return editing }, get sel() { return sel }, get tool() { return tool }, get room() { return room },
    get wallBase() { return wallBase }, get roomFurniture() { return roomFurniture }, get editsActive() { return editsActive },
    applyTheme, undoTheme, resetFinishes, get themeId() { return themeId }, get paletteStage() { return paletteStage },
    get paletteOrder() { return paletteOrder.map(t => t.id) }, set paletteStage(v) { paletteStage = v }, get paletteAnswers() { return paletteAnswers }, set paletteAnswers(v) { paletteAnswers = v },
    get undoDepth() { return undoStack.length }, get floor() { return floorId }, switchFloor,
    get structureEditMode() { return structureEditMode }, setStructureEditMode(on) { structureEditMode = !!on; render() },
    get structureRooms() { return structuredClone(rooms) }, get selectedOpening() { return selectedOpening },
    applyStructureRooms(next, label = '改墙体') { return applyStructureChange(next, { label }) }, undoStructure, redoStructure
  }
  $('#rooms').add(new Option('全屋视角', ''))
  for (const r of rooms) $('#rooms').add(new Option(r.name, r.id))
  $('#rooms').onchange = e => enter(e.target.value)
  $('#quality').onchange = e => {
    try { localStorage.setItem(QUALITY_KEY, e.target.value) } catch {}
    render()
    notify('画质：' + (QUALITY_TEXT[e.target.value] || e.target.value))
  }
  $('#back').onclick = home
  $('#materials').onclick = () => show('finish')
  $('#palette').onclick = () => { show('palette'); }
  $('#edit').onclick = () => setEditing(!editing)
  $('#palette').hidden = source === 'example'
  $('#floors').hidden = source === 'example'
  $('#floors').onclick = e => {
    const b = e.target.closest('button[data-floor]')
    if (b) switchFloor(b.dataset.floor)
  }
  $('#wallh').onchange = e => {
    wallBase = Number(e.target.value) || 1.6
    try { localStorage.setItem(WALL_KEY, String(wallBase)) } catch {}
    scene?.setWallBase(wallBase)
  }
  $('#lines').onclick = () => archive('lines')
  $('#sun').onclick = () => show('sun')
  $('#cabinet').onclick = () => show('cabinet')
  $('#walk').onclick = () => { walk = !walk; render(); $('#view canvas')?.focus() }
  $('#more').onclick = () => {
    $('#extras').hidden = !$('#extras').hidden
    $('#more').setAttribute('aria-expanded', !$('#extras').hidden)
  }
  document.addEventListener('pointerdown', e => { if (!e.target.closest('#extras,#more')) hideExtras() },{signal})
  $('#extras').onclick = hideExtras
  $('#files').onclick = () => archive('files')
  $('#paving').onclick = () => archive('paving')
  $('#history').onclick = () => { records.hide(); studio.history() }
  $('#soft').onclick = () => { soft = !soft; persist(); render() }
  $('#reset-view').onclick = () => scene?.reset()
  stick($('#stick'),(x,y) => scene?.joystick(x,y),signal)
  $('#close').onclick = () => show('')
  $('#reduce').onclick = () => { reduced = !reduced; render() }
  for (const b of all('[data-mode]')) b.onclick = () => switchMode(b.dataset.mode)
  for (const b of all('[data-light]')) b.onclick = () => { lighting = b.dataset.light; sun = {...sun,enabled:false}; persist(); render() }
  for (const b of all('[data-scheme]')) b.onclick = () => { scheme = b.dataset.scheme; persist(); render() }
  const picture = $('#picture')
  records = mountRecords({panel:$('#records'),project,source,key,signal,notify,close:render,
    focusRoute: selection => {
      record = selection
      route = selection?.id || null
      if (record) { room = null; mode = 'model'; tool = ''; walk = false }
      render()
    } })
  const moreShots = $('#more-shots')
  const setMoreShots = open => {
    $('#picture').classList.toggle('all-tabs', open)
    moreShots.setAttribute('aria-expanded', String(open))
    moreShots.textContent = open ? '收起 ▴' : '更多 ▾'
  }
  moreShots.onclick = () => setMoreShots(!$('#picture').classList.contains('all-tabs'))
  $('#picture').addEventListener('close', () => setMoreShots(false), { signal })
  studio = mountStudio({
    rooms, plans, materials:catalog.materials, signal, key, notify, getState, restore, captureVariant, host:$('#view'),
    pauseScene: value => scene?.pause(value),
    current: () => ({ room, scheme, lighting, snapshot: mode === 'plan' ? null : () => scene.snapshot(),
      frame: mode === 'real' ? () => scene.frameSource() : null })
  })
  mountAiPicture({
    signal, notify,
    current: () => ({ snapshot: mode === 'plan' ? null : (opts) => scene?.snapshot(opts) }),
    switchToReal: () => { if (mode !== 'real') switchMode('real') },
    roomInfo: () => {
      const rid = scene?.view()?.room || room
      const r = rooms.find(x => x.id === rid)
      return r ? { id: r.id, name: r.name, kind: r.kind } : {}
    }
  })
  signal.addEventListener('abort', () => {
    clearTimeout(saveTimer)
    records.dispose()
    db.close()
  },{once:true})
  window.addEventListener('keydown', e => {
    if (e.key !== 'Escape' || e.defaultPrevented || e.repeat || e.isComposing || picture.open) return
    if (document.querySelector('dialog[open]')) return
    if (!$('#extras').hidden) return hideExtras()
    if (!$('#records').hidden) { records.hide(); return }
    if (editing) {
      if (tool === 'assets') { tool = 'edit'; render(); return }
      if (sel) { sel = null; scene?.selectItem(null); render(); return }
      show(''); return
    }
    if (tool && tool !== 'sheet') show('')
    else if (room) home()
  }, { signal: lifetime.signal })
  window.addEventListener('keydown', e => {
    if (!structureEditMode || mode !== 'plan') return
    const tag = e.target?.tagName
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); structureEditMode = false; selectedOpening = null; planEditBridge.selectedOpening = null; render(); return }
    if (!(e.ctrlKey || e.metaKey) || e.defaultPrevented) return
    const key = e.key.toLowerCase()
    if (key === 'z') { e.preventDefault(); e.stopPropagation(); if (e.shiftKey) redoStructure(); else undoStructure() }
    else if (key === 'y') { e.preventDefault(); e.stopPropagation(); redoStructure() }
  }, { capture: true, signal: lifetime.signal })
  window.addEventListener('keydown', e => {
    if (!editing || e.defaultPrevented) return
    if (e.target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName)) return
    if (!(e.ctrlKey || e.metaKey)) return
    const key = e.key.toLowerCase()
    if (key === 'z') { e.preventDefault(); if (e.shiftKey) redo(); else undo() }
    else if (key === 'y') { e.preventDefault(); redo() }
  }, { signal: lifetime.signal })
  motion.addEventListener('change', render, { signal: lifetime.signal })
  // 防顶栏/底栏消失：锁死 main 与根窗口滚动偏移（聚焦按钮、捏合缩放锚点都可能暗中滚动它们）
  const mainEl = document.querySelector('main')
  function pinViewport() {
    if (mainEl && (mainEl.scrollLeft || mainEl.scrollTop)) { mainEl.scrollLeft = 0; mainEl.scrollTop = 0 }
    if (scrollX || scrollY) {
      if (document.scrollingElement) { document.scrollingElement.scrollLeft = 0; document.scrollingElement.scrollTop = 0 }
      scrollTo(0, 0)
    }
  }
  // 捏合缩放（visualViewport）平移无法用 scrollTo/reload 复位：此时自动把顶/底栏吸附到可见视口上下边缘，并给出恢复胶囊
  let recoverBtn = null, barsPinned = false, savedH = '', savedF = ''
  function syncPinchBadge() {
    pinViewport()
    const vv = window.visualViewport
    const pinched = vv && (vv.scale > 1.02 || vv.offsetLeft > 4 || vv.offsetTop > 4)
    const headerEl = document.querySelector('header'), footerEl = document.querySelector('footer')
    if (pinched && headerEl && footerEl) {
      if (!barsPinned) { savedH = headerEl.style.cssText; savedF = footerEl.style.cssText; barsPinned = true }
      const w = Math.max(240, vv.width - 16)
      Object.assign(headerEl.style, { position: 'fixed', left: '8px', top: '8px', width: w + 'px', zIndex: '1100', margin: '0' })
      const fh = footerEl.offsetHeight || 56
      Object.assign(footerEl.style, { position: 'fixed', left: '8px', top: Math.max(80, vv.height - fh - 8) + 'px', width: w + 'px', zIndex: '1100', margin: '0' })
    } else if (barsPinned && headerEl && footerEl) {
      headerEl.style.cssText = savedH
      footerEl.style.cssText = savedF
      barsPinned = false
    }
    if (pinched && !recoverBtn) {
      recoverBtn = document.createElement('button')
      recoverBtn.type = 'button'
      recoverBtn.id = 'zoom-recover'
      recoverBtn.textContent = '当前为视图放大模式 · 点此尝试恢复 100%'
      recoverBtn.title = '提示：按 Ctrl+0 也可复位缩放；即使缩放未复位，顶栏和底栏也会自动吸附在屏幕内'
      recoverBtn.onclick = () => {
        pinViewport()
        const meta = document.querySelector('meta[name="viewport"]')
        if (meta) {
          meta.content = 'width=device-width,initial-scale=1,maximum-scale=1'
          setTimeout(() => { meta.content = 'width=device-width,initial-scale=1' }, 120)
        }
        setTimeout(() => {
          if (window.visualViewport && window.visualViewport.scale > 1.02) {
            try { saveEdits() } catch {}
            location.reload()
          } else pinViewport()
        }, 260)
      }
      document.body.append(recoverBtn)
    } else if (!pinched && recoverBtn) {
      recoverBtn.remove()
      recoverBtn = null
    }
    if (recoverBtn && vv) {
      recoverBtn.style.left = (vv.width / 2) + 'px'
      recoverBtn.style.top = '84px'
      recoverBtn.style.transform = 'translateX(-50%)'
    }
  }
  window.addEventListener('scroll', syncPinchBadge, { capture: true, passive: true, signal: lifetime.signal })
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', syncPinchBadge, { signal: lifetime.signal })
    window.visualViewport.addEventListener('scroll', syncPinchBadge, { signal: lifetime.signal })
  }
  const pinTimer = setInterval(syncPinchBadge, 500)
  lifetime.signal.addEventListener('abort', () => {
    clearInterval(pinTimer)
    recoverBtn?.remove(); recoverBtn = null
    if (barsPinned) {
      const h = document.querySelector('header'), f = document.querySelector('footer')
      if (h) h.style.cssText = savedH
      if (f) f.style.cssText = savedF
      barsPinned = false
    }
  }, { once: true })
  syncPinchBadge()
  window.addEventListener('pagehide', e => { if (!e.persisted) scene?.dispose() }, { signal: lifetime.signal })
  $('#guide').hidden = source !== 'example'
  if (source === 'example') mountGuide(async data => {
    const preset = rooms.find(r => r.kind === data.kind) || rooms[0]
    const preview = validateProject({
      version: 1, title: '单间预览',
      rooms: [{ ...data, id: 'room-1', x: 0, z: 0, finishes: { ...preset.finishes } }],
      materials: project.materials, routes: []
    })
    lifetime.abort()
    scene?.dispose()
    $('#start-guide')?.remove()
    $('#guide').onclick = null
    await start({ project: preview, source: 'preview' })
  })
  document.body.dataset.source = source
  notify(issue || '')
  if (source === 'example') {
    const requested = new URLSearchParams(location.search).get('room')
    if (getRoom(requested)) return enter(requested)
  }
  render()
  return {
    ready() {
      if (!scene) return wait(0)
      return Promise.race([Promise.resolve(scene.ready()).catch(() => {}), wait(1200)])
    },
    dispose() {
      try { clearTimeout(saveEditsTimer); saveEdits() } catch {}
      clearTimeout(saveTimer)
      clearTimeout(aiTimer)
      hideExtras()
      const picture = $('#picture')
      if (picture?.open) picture.close()
      lifetime.abort()
      scene?.dispose()
      scene = null
      structureBar?.remove()
      structureBar = null
      $('#view').replaceChildren()
      document.body.classList.remove('reduce')
      notify('')
    }
  }
}

window.addEventListener('popstate', () => {
  const q = floorParam() || '1'
  if (q !== floorId && !switching) openFloor(q, { push: false })
})

fetch(floorUrl('/api/project', initialFloor)).then(r => {
  if (!r.ok) throw Error()
  return r.json()
}).then(async payload => {
  live = await start(payload)
}).catch(() => notify('空间加载失败，请运行 npm run check 检查本地数据。'))

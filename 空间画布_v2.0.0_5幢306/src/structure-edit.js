// 正交矩形房间级户型编辑纯函数：供平面编辑层（浏览器）与服务端单测共用。
// 约定：axis 'x' 表示位于 x=at 的竖直墙线（沿 X 平移），axis 'z' 表示位于 z=at 的水平墙线（沿 Z 平移）。
import { validateProject } from './validate.js'

const EPS = 1e-4
export const SNAP = 0.05
export const MIN_ROOM = 0.5
export const MIN_OPENING = 0.3
export const OPENING_KINDS = ['door', 'window', 'passage']

export const round4 = n => Math.round(Number(n) * 10000) / 10000
export const snapCoord = (v, step = SNAP) => round4(Math.round(Number(v) / step) * step)
const clone = value => structuredClone(value)
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v))

export function validateRoomSet(baseProject, rooms) {
  try {
    validateProject({ ...baseProject, rooms })
    return { ok: true }
  } catch (error) {
    return { ok: false, error: String(error?.message || error) }
  }
}

// 墙边几何：line 为该墙所在的世界直线坐标，origin 为该墙 start 计量的世界起点，inward 与 openings.js 一致。
export function edgeGeom(room, side) {
  switch (side) {
    case 'left': return { room, side, vertical: true, line: room.x, origin: room.z, length: room.depth, inward: 1 }
    case 'right': return { room, side, vertical: true, line: round4(room.x + room.width), origin: room.z, length: room.depth, inward: -1 }
    case 'top': return { room, side, vertical: false, line: room.z, origin: room.x, length: room.width, inward: 1 }
    case 'bottom': return { room, side, vertical: false, line: round4(room.z + room.depth), origin: room.x, length: room.width, inward: -1 }
    default: throw Error('未知墙边 ' + side)
  }
}

export const SIDE_NAMES = { left: '左墙', right: '右墙', top: '上墙', bottom: '下墙' }

export function worldGap(room, side, start, width) {
  const e = edgeGeom(room, side)
  return { vertical: e.vertical, line: e.line, a: round4(e.origin + start), b: round4(e.origin + start + width) }
}

// 收集可拖动的水平/竖直墙线：同一直线上首尾相接的墙段合并成一条贯通线。
export function collectWallLines(rooms) {
  const groups = new Map()
  const add = (key, axis, at, a, b) => {
    const k = axis + ':' + at.toFixed(4)
    if (!groups.has(k)) groups.set(k, { axis, at, vertical: axis === 'x', intervals: [] })
    groups.get(k).intervals.push([Math.min(a, b), Math.max(a, b)])
  }
  for (const r of rooms) {
    add('x:' + round4(r.x), 'x', round4(r.x), r.z, r.z + r.depth)
    add('x:' + round4(r.x + r.width), 'x', round4(r.x + r.width), r.z, r.z + r.depth)
    add('z:' + round4(r.z), 'z', round4(r.z), r.x, r.x + r.width)
    add('z:' + round4(r.z + r.depth), 'z', round4(r.z + r.depth), r.x, r.x + r.width)
  }
  const lines = []
  for (const g of groups.values()) {
    g.intervals.sort((a, b) => a[0] - b[0])
    const runs = []
    for (const [a, b] of g.intervals) {
      const last = runs[runs.length - 1]
      if (last && a <= last[1] + EPS) last[1] = Math.max(last[1], b)
      else runs.push([a, b])
    }
    for (const [a, b] of runs) {
      lines.push({ id: `${g.axis}:${g.at.toFixed(4)}:${a.toFixed(4)}`, axis: g.axis, at: g.at, vertical: g.vertical, from: round4(a), to: round4(b) })
    }
  }
  return lines.sort((a, b) => a.axis.localeCompare(b.axis) || a.at - b.at || a.from - b.from)
}

const intervalOverlap = (a0, a1, b0, b1) => Math.min(a1, b1) - Math.max(a0, b0) > EPS

// 在 preferred 附近找一段不与已有洞口重叠的 [start, start+width]（优先 preferred 本身，再按 5cm 网格向两侧找）。
function placeNonOverlap(gaps, preferred, width, span, excludeIndex = -1) {
  if (width > span - EPS) return null
  const maxStart = Math.max(0, span - width)
  const preferredClamped = clamp(round4(preferred), 0, maxStart)
  const candidates = [preferredClamped]
  for (let k = 1; k <= Math.ceil(span / SNAP) + 4; k++) {
    for (const v of [preferredClamped - k * SNAP, preferredClamped + k * SNAP]) {
      const s = round4(v)
      if (s >= -EPS && s <= maxStart + EPS) candidates.push(clamp(s, 0, maxStart))
    }
  }
  for (const g of gaps) {
    for (const v of [g.start - width, g.start + g.width, g.start + g.width - width]) {
      if (v >= -EPS && v <= maxStart + EPS) candidates.push(round4(clamp(v, 0, maxStart)))
    }
  }
  const seen = new Set()
  for (const raw of candidates) {
    const s = round4(clamp(raw, 0, maxStart))
    if (seen.has(s)) continue
    seen.add(s)
    const clash = gaps.some((o, i) => i !== excludeIndex && s < o.start + o.width - EPS && o.start < s + width - EPS)
    if (!clash) return s
  }
  return null
}

function overlapsExisting(gaps, start, width, excludeIndex = -1) {
  return gaps.some((o, i) => i !== excludeIndex && start < o.start + o.width - EPS && o.start < start + width - EPS)
}

// 把墙线收窄到抓住点所在的「正长度重叠连通段」：矩形房间单边只能整条平移，
// 若 A 边与 B、C 两段分别搭接，则拖 A 必须连同与 A 段搭接的 B/C 一起动（端点相触不算连通），否则会产生重叠。
export function segmentAtGrab(rooms, line, grabAlong) {
  const intervals = []
  for (const r of rooms) {
    if (line.axis === 'x') {
      const onLine = Math.abs(r.x - line.at) < EPS || Math.abs(round4(r.x + r.width) - line.at) < EPS
      if (onLine) intervals.push([r.z, r.z + r.depth])
    } else {
      const onLine = Math.abs(r.z - line.at) < EPS || Math.abs(round4(r.z + r.depth) - line.at) < EPS
      if (onLine) intervals.push([r.x, r.x + r.width])
    }
  }
  const seed = intervals.filter(([a, b]) => grabAlong >= a - 0.005 && grabAlong <= b + 0.005)
  if (!seed.length) return line
  const inGroup = new Set(seed)
  for (let changed = true; changed;) {
    changed = false
    const lo = Math.min(...[...inGroup].map(t => t[0])), hi = Math.max(...[...inGroup].map(t => t[1]))
    for (const iv of intervals) {
      if (inGroup.has(iv)) continue
      if (intervalOverlap(iv[0], iv[1], lo, hi)) { inGroup.add(iv); changed = true }
    }
  }
  const from = round4(Math.min(...[...inGroup].map(t => t[0])))
  const to = round4(Math.max(...[...inGroup].map(t => t[1])))
  return { ...line, from, to }
}

// 墙长改变时重排该边洞口：优先保留原洞口宽度并按比例位置排布、去重叠；总宽放不下时才等比缩宽。
// 墙边长度变化时保持洞口「世界坐标」不动：start' = start - 墙边原点沿 start 轴的移动量。
// 两侧共墙的两个房间按同一世界坐标换算，天然不会产生左右侧洞口相对漂移；
// 只有洞口因此伸出新墙端或互相重叠时，才最小幅度收回墙内（保持原宽度优先，仅实在放不下才缩宽）。
function refitSideGaps(sideGaps, originDelta, newSpan) {
  if (!sideGaps.length || newSpan < 0.1) return sideGaps.map(g => ({ ...g }))
  const raw = sideGaps.map(o => ({ side: o.side, kind: o.kind, start: round4(o.start - originDelta), width: round4(Math.min(o.width, newSpan)) }))
  const fits = list => {
    for (let i = 0; i < list.length; i++) {
      const a = list[i]
      if (a.start < -EPS || a.start + a.width > newSpan + EPS) return false
      for (let j = i + 1; j < list.length; j++) {
        const b = list[j]
        if (a.start < b.start + b.width - EPS && b.start < a.start + a.width - EPS) return false
      }
    }
    return true
  }
  if (fits(raw)) return raw.map(r => ({ ...r }))
  const placed = []
  for (const item of raw) {
    let width = round4(Math.min(item.width, newSpan))
    let start = placeNonOverlap(placed, clamp(item.start, 0, Math.max(0, round4(newSpan - width))), width, newSpan)
    if (start === null) {
      for (let w = round4(width - SNAP); w >= MIN_OPENING - EPS; w = round4(w - SNAP)) {
        const ww = Math.max(MIN_OPENING, w)
        const s = placeNonOverlap(placed, clamp(item.start, 0, Math.max(0, round4(newSpan - ww))), ww, newSpan)
        if (s !== null) { width = ww; start = s; break }
      }
    }
    if (start === null) start = clamp(round4(item.start), 0, Math.max(0, round4(newSpan - width)))
    placed.push({ side: item.side, start: round4(start), width: width, kind: item.kind })
  }
  return placed
}

// 移动一条贯通墙线，返回离目标位置最近且通过完整项目校验的结果（遇最小房宽/门窗边界自动截停）。
export function moveWallLine(rooms, line, rawDelta, baseProject) {
  const targetRaw = line.at + Number(rawDelta || 0)
  let targetAt = snapCoord(targetRaw)
  // 靠近其他墙线坐标时吸附对齐
  const peers = []
  for (const r of rooms) {
    if (line.axis === 'x') peers.push(round4(r.x), round4(r.x + r.width))
    else peers.push(round4(r.z), round4(r.z + r.depth))
  }
  for (const p of peers) if (Math.abs(p - line.at) > 0.2 && Math.abs(p - targetRaw) < 0.12) { targetAt = p; break }
  const wantedDelta = round4(targetAt - line.at)
  const build = delta => rooms.map(r => {
    const n = { ...r }
    if (line.axis === 'x') {
      const touchLeft = Math.abs(r.x - line.at) < EPS
      const touchRight = Math.abs(round4(r.x + r.width) - line.at) < EPS
      if ((touchLeft || touchRight) && intervalOverlap(r.z, r.z + r.depth, line.from, line.to)) {
        if (touchLeft) { n.x = round4(r.x + delta); n.width = round4(r.width - delta) }
        else n.width = round4(r.width + delta)
      }
    } else {
      const touchTop = Math.abs(r.z - line.at) < EPS
      const touchBottom = Math.abs(round4(r.z + r.depth) - line.at) < EPS
      if ((touchTop || touchBottom) && intervalOverlap(r.x, r.x + r.width, line.from, line.to)) {
        if (touchTop) { n.z = round4(r.z + delta); n.depth = round4(r.depth - delta) }
        else n.depth = round4(r.depth + delta)
      }
    }
    // 平行于移动方向的边长或起点变化时，按世界坐标保持洞口原位（被移动的墙本身上的洞口不动）
    if (r.openings?.length) {
      const sides = line.axis === 'x' ? ['top', 'bottom'] : ['left', 'right']
      const originDelta = line.axis === 'x' ? round4(n.x - r.x) : round4(n.z - r.z)
      const newSpan = line.axis === 'x' ? n.width : n.depth
      const oldSpan = line.axis === 'x' ? r.width : r.depth
      if (Math.abs(originDelta) > EPS || Math.abs(newSpan - oldSpan) > EPS) {
        const map = {}, idx = {}
        for (const s of sides) { map[s] = refitSideGaps(r.openings.filter(o => o.side === s), originDelta, newSpan); idx[s] = 0 }
        n.openings = r.openings.map(o => map[o.side] ? map[o.side][idx[o.side]++] : { ...o })
      }
    }
    return n
  })
  if (Math.abs(wantedDelta) < EPS) return { ok: true, changed: false, rooms: clone(rooms), delta: 0, line }
  const direct = build(wantedDelta)
  if (validateRoomSet(baseProject, direct).ok) return { ok: true, changed: true, rooms: direct, delta: wantedDelta, line }
  // 二分搜索能容纳的最大位移（例如墙另一侧重叠洞口、最小 0.5m 房宽）
  let lo = 0, hi = Math.abs(wantedDelta), best = null
  const sign = Math.sign(wantedDelta)
  for (let i = 0; i < 18 && hi - lo > 1e-4; i++) {
    const mid = (lo + hi) / 2
    const d = round4(sign * mid)
    const check = validateRoomSet(baseProject, build(d))
    if (check.ok) { lo = mid; best = { delta: d, rooms: build(d) } } else hi = mid
  }
  if (!best || Math.abs(best.delta) < EPS) {
    return { ok: false, changed: false, rooms: clone(rooms), delta: 0, error: '已到墙线可移动的极限（受最小房宽 0.5m、门窗尺寸或管线约束）', line }
  }
  return { ok: true, changed: true, rooms: best.rooms, delta: best.delta, clamped: true, line }
}

function nextRoomId(rooms) {
  const ids = new Set(rooms.map(r => r.id))
  for (let i = 1; i < 1000; i++) if (!ids.has('room-' + i)) return 'room-' + i
  throw Error('无法生成新的房间 ID')
}

function nextRoomName(rooms) {
  const names = new Set(rooms.map(r => r.name))
  for (let i = 1; i < 1000; i++) if (!names.has('隔间 ' + i)) return '隔间 ' + i
  return '隔间 ' + Date.now()
}

// 在矩形房间内部画一条贯通分割线：axis 'z' 水平切（z=at），axis 'x' 竖直切（x=at），分成两个矩形房间。
export function splitRoom(rooms, roomId, axis, rawAt, baseProject, options = {}) {
  const src = rooms.find(r => r.id === roomId)
  if (!src) return { ok: false, error: '未找到要分割的房间' }
  if (axis !== 'x' && axis !== 'z') return { ok: false, error: '分割线必须是水平或竖直方向' }
  const start0 = axis === 'x' ? src.x : src.z
  const span = axis === 'x' ? src.width : src.depth
  let cut = snapCoord(rawAt)
  let cutOffset = cut - start0
  // 切口贴近原有门窗边界时吸齐，避免把洞口切成碎条
  for (const o of src.openings || []) {
    if (o.side !== (axis === 'x' ? 'top' : 'left') && o.side !== (axis === 'x' ? 'bottom' : 'right')) continue
    for (const bound of [o.start, o.start + o.width]) {
      if (Math.abs(cutOffset - bound) < 0.06 && bound >= MIN_ROOM && span - bound >= MIN_ROOM) {
        cutOffset = bound
        cut = round4(start0 + cutOffset)
      }
    }
  }
  if (cutOffset < MIN_ROOM - EPS || span - cutOffset < MIN_ROOM - EPS) {
    return { ok: false, error: `分割线离两边太近：切出的两间都要至少 ${MIN_ROOM}m 宽/深` }
  }
  // 门窗沿线段方向分布检查：贯通线不能横穿洞口内部
  const crossSides = axis === 'x' ? ['top', 'bottom'] : ['left', 'right']
  for (const side of crossSides) {
    for (const o of src.openings || []) {
      if (o.side !== side) continue
      if (o.start < cutOffset - EPS && cutOffset < o.start + o.width - EPS) {
        return { ok: false, error: '分割线穿过了门窗洞口内部，请换个位置（或先移开该洞口）' }
      }
    }
  }
  const openingsA = [], openingsB = []
  for (const o of src.openings || []) {
    if (axis === 'x') {
      if (o.side === 'left') openingsA.push({ ...o })
      else if (o.side === 'right') openingsB.push({ ...o })
      else {
        if (o.start + o.width <= cutOffset + EPS) openingsA.push({ ...o })
        else if (o.start >= cutOffset - EPS) openingsB.push({ ...o, start: round4(o.start - cutOffset) })
      }
    } else {
      if (o.side === 'top') openingsA.push({ ...o })
      else if (o.side === 'bottom') openingsB.push({ ...o })
      else {
        if (o.start + o.width <= cutOffset + EPS) openingsA.push({ ...o })
        else if (o.start >= cutOffset - EPS) openingsB.push({ ...o, start: round4(o.start - cutOffset) })
      }
    }
  }
  const baseExtra = { finishes: clone(src.finishes), height: src.height }
  const a = { ...clone(src), openings: openingsA }
  const b = {
    id: nextRoomId(rooms), name: options.name || nextRoomName(rooms), kind: 'empty',
    x: round4(axis === 'x' ? cut : src.x), z: round4(axis === 'z' ? cut : src.z),
    width: round4(axis === 'x' ? src.x + src.width - cut : src.width),
    depth: round4(axis === 'z' ? src.z + src.depth - cut : src.depth),
    ...clone(baseExtra), openings: openingsB
  }
  if (axis === 'x') a.width = round4(cut - src.x)
  else a.depth = round4(cut - src.z)
  if (!openingsA.length) a.openings = []
  const next = rooms.flatMap(r => r.id === roomId ? [a, b] : [r])
  const check = validateRoomSet(baseProject, next)
  if (!check.ok) return { ok: false, error: check.error }
  return { ok: true, rooms: next, addedId: b.id, aId: a.id, cut }
}

// 找点到最近墙边的投影（供「在墙边点击加门窗」使用）
export function nearestRoomEdge(rooms, px, pz, maxDist = 0.35) {
  let best = null
  for (const r of rooms) {
    for (const side of ['top', 'right', 'bottom', 'left']) {
      const e = edgeGeom(r, side)
      const rawAlong = e.vertical ? pz - e.origin : px - e.origin
      const along = clamp(rawAlong, 0, e.length)
      const cx = e.vertical ? e.line : e.origin + along
      const cz = e.vertical ? e.origin + along : e.line
      const dist = Math.hypot(px - cx, pz - cz)
      if (dist <= maxDist && (!best || dist < best.dist)) {
        best = { roomId: r.id, side, dist, start: round4(along), length: e.length, vertical: e.vertical, x: cx, z: cz }
      }
    }
  }
  return best
}

// 与指定洞口共墙对齐的相邻房间内洞口（用于同步改/删两侧，保持门洞可通行）
export function findMirrors(rooms, room, side, start, width) {
  const g = worldGap(room, side, start, width)
  const myInward = edgeGeom(room, side).inward
  const found = []
  for (const n of rooms) {
    if (n.id === room.id) continue
    for (const ns of ['left', 'right', 'top', 'bottom']) {
      const e = edgeGeom(n, ns)
      if (e.vertical !== g.vertical || Math.abs(e.line - g.line) > 0.02 || e.inward === myInward) continue
      const eStart = e.origin
      const overlap = Math.min(g.b, eStart + e.length) - Math.max(g.a, eStart)
      if (overlap < width - 0.03) continue
      for (let i = 0; i < (n.openings || []).length; i++) {
        const o = n.openings[i]
        if (o.side !== ns) continue
        const oa = nPos(n, ns, o.start)
        if (Math.abs(oa - g.a) < 0.15 && Math.abs(o.width - width) < 0.15) {
          found.push({ roomId: n.id, side: ns, index: i, start: o.start, width: o.width, kind: o.kind })
        }
      }
    }
  }
  return found
}

function nPos(room, side, start) { return edgeGeom(room, side).origin + start }

// 计算若加某洞口，需要同步在内墙另一侧落位的相邻房间目标位置（不写入）
function mirrorTargetsForAdd(rooms, room, side, start, width) {
  const g = worldGap(room, side, start, width)
  const myInward = edgeGeom(room, side).inward
  const targets = []
  for (const n of rooms) {
    if (n.id === room.id) continue
    for (const ns of ['left', 'right', 'top', 'bottom']) {
      const e = edgeGeom(n, ns)
      if (e.vertical !== g.vertical || Math.abs(e.line - g.line) > 0.02 || e.inward === myInward) continue
      const overlap0 = Math.max(g.a, e.origin), overlap1 = Math.min(g.b, e.origin + e.length)
      if (overlap1 - overlap0 <= 0.03) continue // 只是在墙角擦过，不算共墙
      if (overlap1 - overlap0 < width - 0.03) {
        return { error: '洞口有一部分伸出了相邻墙面的长度，请往里挪一点' }
      }
      const nStart = round4((g.a) - e.origin)
      if (nStart < -EPS || nStart + width > e.length + EPS) {
        return { error: '对侧墙长度放不下对齐的洞口，请调整位置' }
      }
      const gaps = n.openings || []
      const identical = gaps.some(o => o.side === ns && Math.abs(o.start - nStart) < 0.04 && Math.abs(o.width - width) < 0.04)
      if (identical) continue // 对侧已经有同一个洞口
      if (overlapsExisting(gaps.filter(o => o.side === ns), nStart, width)) {
        return { error: '对侧墙面同一位置已有门窗/洞口，请先错开或删掉对侧洞口' }
      }
      targets.push({ roomId: n.id, side: ns, start: nStart, width, kind: null })
    }
  }
  return { targets }
}

export function addOpening(rooms, input, baseProject, { mirror = true } = {}) {
  const src = rooms.find(r => r.id === input.roomId)
  if (!src) return { ok: false, error: '未找到洞口所属房间' }
  const side = input.side
  if (!['top', 'right', 'bottom', 'left'].includes(side)) return { ok: false, error: '未知墙边方向' }
  const kind = input.kind || 'door'
  if (!OPENING_KINDS.includes(kind)) return { ok: false, error: '未知洞口类型' }
  const span = edgeGeom(src, side).length
  const width = round4(clamp(Number(input.width) || 0.9, MIN_OPENING, span))
  const start = placeNonOverlap((src.openings || []).filter(o => o.side === side), Number(input.start) || 0, width, span)
  if (start === null) return { ok: false, error: `这面墙（${span.toFixed(2)}m）剩余长度放不下宽 ${width.toFixed(2)}m 的洞口，可缩小宽度或先移开其他洞口` }

  const next = clone(rooms)
  const addedRefs = []
  const put = (roomId, sSide, st, w, k) => {
    const r = next.find(x => x.id === roomId)
    if (!r.openings) r.openings = []
    r.openings.push({ side: sSide, start: round4(st), width: round4(w), kind: k })
    addedRefs.push({ roomId, side: sSide, index: r.openings.length - 1 })
  }
  put(src.id, side, start, width, kind)
  if (mirror) {
    const mt = mirrorTargetsForAdd(rooms, src, side, start, width)
    if (mt.error) return { ok: false, error: mt.error }
    for (const t of mt.targets) put(t.roomId, t.side, t.start, t.width, kind)
  }
  const check = validateRoomSet(baseProject, next)
  if (!check.ok) return { ok: false, error: check.error }
  return { ok: true, rooms: next, ref: addedRefs[0], addedRefs }
}

function locateRoomAndGap(rooms, ref) {
  const room = rooms.find(r => r.id === ref?.roomId)
  if (!room) return {}
  const gap = room.openings?.[ref.index]
  if (!gap || gap.side !== ref.side) return {}
  return { room, gap }
}

export function updateOpening(rooms, ref, patch, baseProject, { mirror = true } = {}) {
  const found = locateRoomAndGap(rooms, ref)
  if (!found.room) return { ok: false, error: '洞口不存在（可能已撤销）' }
  const { room, gap } = found
  const kind = patch.kind || gap.kind
  if (!OPENING_KINDS.includes(kind)) return { ok: false, error: '未知洞口类型' }
  const span = edgeGeom(room, ref.side).length
  const width = round4(clamp(Number(patch.width) || gap.width, MIN_OPENING, span))
  const desiredStart = patch.start !== undefined ? Number(patch.start) : gap.start + (gap.width - width) / 2
  const sideIndices = room.openings.map((o, i) => ({ o, i })).filter(x => x.o.side === ref.side)
  const startIdx = sideIndices.findIndex(x => x.i === ref.index)
  const sideList = sideIndices.map(x => x.o)
  const finalStart = placeNonOverlap(sideList, desiredStart, width, span, startIdx)
  if (finalStart === null) return { ok: false, error: '该位置与同面墙其他洞口重叠，放不下' }

  const next = clone(rooms)
  const nr = next.find(r => r.id === ref.roomId)
  const oldStart = gap.start
  const applyGap = (roomId, side, idx, st, w, k) => {
    const r = next.find(x => x.id === roomId)
    r.openings[idx] = { side, start: round4(st), width: round4(w), kind: k }
  }
  applyGap(room.id, ref.side, ref.index, finalStart, width, kind)
  if (mirror) {
    const mirrors = findMirrors(rooms, room, ref.side, oldStart, gap.width)
    const worldStart = round4(edgeGeom(room, ref.side).origin + finalStart) // 源洞口沿墙 start 方向的世界坐标
    for (const m of mirrors) {
      const mr = next.find(x => x.id === m.roomId)
      const me = edgeGeom(mr, m.side)
      const nSpan = me.length
      const nStart = round4(worldStart - me.origin) // 按源洞口世界坐标精确对齐，消除历史偏移
      const others = mr.openings.filter((o, i) => o.side === m.side && i !== m.index)
      if (overlapsExisting(others, nStart, width)) return { ok: false, error: '对侧洞口改宽或移动后会与旁边的洞口重叠' }
      applyGap(m.roomId, m.side, m.index, nStart, width, kind)
    }
  }
  const check = validateRoomSet(baseProject, next)
  if (!check.ok) return { ok: false, error: check.error }
  return { ok: true, rooms: next }
}

export function removeOpening(rooms, ref, { mirror = true } = {}) {
  const found = locateRoomAndGap(rooms, ref)
  if (!found.room) return { ok: false, error: '洞口不存在（可能已删除）' }
  const { room, gap } = found
  const removeSet = new Map([[ref.roomId, new Set([ref.index])]])
  if (mirror) {
    for (const m of findMirrors(rooms, room, ref.side, gap.start, gap.width)) {
      if (!removeSet.has(m.roomId)) removeSet.set(m.roomId, new Set())
      removeSet.get(m.roomId).add(m.index)
    }
  }
  const next = rooms.map(r => removeSet.has(r.id) ? { ...clone(r), openings: (r.openings || []).filter((_, i) => !removeSet.get(r.id).has(i)) } : clone(r))
  return { ok: true, rooms: next, removed: removeSet.get(ref.roomId).size }
}

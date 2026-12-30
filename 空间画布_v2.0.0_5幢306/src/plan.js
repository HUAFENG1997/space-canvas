import { apertures, edges } from './openings.js'
import {
  addOpening, collectWallLines, edgeGeom, moveWallLine, nearestRoomEdge, segmentAtGrab, snapCoord, splitRoom, updateOpening
} from './structure-edit.js'

const svgNS = 'http://www.w3.org/2000/svg'
const accent = '#325c50'
const ink = '#303d38'
const muted = '#5b6963'
const observers = new WeakMap()

function attrs(node, values) {
  for (const [key, value] of Object.entries(values)) node.setAttribute(key, value)
}

function add(parent, tag, values = {}, text) {
  const node = parent.ownerDocument.createElementNS(svgNS, tag)
  attrs(node, values)
  if (text !== undefined) node.textContent = text
  parent.append(node)
  return node
}

// 窄空间优先保留房名。完整名称和面积始终可通过悬停或辅助技术获取。
function fit(name, width, size) {
  const chars = Array.from(name)
  const units = chars.map(c => c.codePointAt(0) > 255 ? 1.05 : 0.72)
  const limit = width / size
  if (units.reduce((a, b) => a + b, 0) <= limit) return name
  let n = 0, used = 1
  while (n < chars.length && used + units[n] <= limit) used += units[n++]
  return n ? chars.slice(0, n).join('') + '…' : ''
}

function dimension(group, length, label, size, transform) {
  const y = -1.55 * size
  const half = length / 2
  const gap = size * (label.length * 0.33 + 0.55)
  const tick = size * 0.25
  const g = add(group, 'g', { transform })
  if (half <= gap + tick) return
  add(g, 'path', {
    d: `M0 -7 V${y - 6} M${length} -7 V${y - 6} M0 ${y} H${half - gap} M${half + gap} ${y} H${length}`,
    stroke: '#9da9a2', fill: 'none'
  })
  for (const x of [0, length]) {
    add(g, 'path', { d: `M${x - tick} ${y + tick} l${2 * tick} ${-2 * tick}`, stroke: muted, 'stroke-width': 1.5 })
  }
  add(g, 'text', { x: half, y, fill: muted, 'font-size': size, 'font-weight': 500 }, label)
}

// Stroke each solid wall segment once visually. The drawing stays outside the
// hit targets, so a click beside an opening still selects the underlying room.
function drawStructure(group, rooms, scale) {
  const weight = Math.max(.095, 2 / scale)
  const stroke = (parent, d, width, color) =>
    add(parent, 'path', { d, stroke: color, 'stroke-width': width, fill: 'none' })
  const lines = []
  for (const room of rooms) {
    for (const { x, z, length, vertical, gaps } of edges(room)) {
      function wall(a, b) {
        if (b - a < .00001) return
        lines.push(vertical ? 'M' + x + ' ' + (z + a) + 'V' + (z + b)
          : 'M' + (x + a) + ' ' + z + 'H' + (x + b))
      }
      let cursor = 0
      for (const gap of gaps) {
        wall(cursor, gap.start)
        cursor = gap.start + gap.width
      }
      wall(cursor, length)
    }
  }
  stroke(group, lines.join(' '), weight, ink).setAttribute('stroke-linecap', 'square')
  for (const { x, z, width: w, kind, inward, vertical } of apertures(rooms)) {
    if (kind === 'passage') continue
    const transform = vertical ? 'matrix(0 1 ' + inward + ' 0 ' + x + ' ' + z + ')'
      : 'matrix(1 0 0 ' + inward + ' ' + x + ' ' + z + ')'
    const g = add(group, 'g', { transform })
    const pen = Math.max(.016, 1 / scale)
    if (kind === 'window' || w > 1.15) {
      stroke(g, 'M0 -.034H' + w + 'M0 .034H' + w + 'M' + w / 2 + ' -.05v.1', pen, '#6d817b')
    } else {
      stroke(g, 'M0 0A' + w + ' ' + w + ' 0 0 0 ' + w + ' ' + w, pen, '#bbc1b8')
      stroke(g, 'M' + w + ' 0V' + w, pen * 1.5, '#8b9990')
    }
  }
}

/** 世界坐标按同一比例映射到平面，x 向右、z 向下。selected 为当前房间 ID。edit 可选：墙体结构编辑模式。 */
export function drawPlan(host, project, onRoom, selected = null, edit = null) {
  observers.get(host)?.disconnect()
  host.replaceChildren()
  const { rooms, materials } = project
  const left = Math.min(...rooms.map(r => r.x))
  const top = Math.min(...rooms.map(r => r.z))
  const width = Math.max(...rooms.map(r => r.x + r.width)) - left
  const depth = Math.max(...rooms.map(r => r.z + r.depth)) - top
  const colors = new Map(materials.map(m => [m.id, m.color]))
  const wide = width.toFixed(2) + ' m'
  const deep = depth.toFixed(2) + ' m'
  const svg = add(host, 'svg', {
    class: 'plan-view', width: '100%', height: '100%', role: 'group',
    'aria-label': '平面图，总宽 ' + wide + '，总深 ' + deep,
    'text-anchor': 'middle', 'dominant-baseline': 'central', 'font-family': 'inherit'
  })
  svg.style.display = 'block'
  svg.style.userSelect = 'none'
  const guides = add(svg, 'g', { 'aria-hidden': 'true', 'pointer-events': 'none' })
  const structured = rooms.some(r => r.openings?.length)
  const walls = structured ? null : add(svg, 'g', { 'aria-hidden': 'true', 'pointer-events': 'none', fill: 'none', stroke: ink })
  const labels = add(svg, 'g', { 'pointer-events': 'none', 'aria-hidden': 'true' })
  const plots = rooms.map(room => {
    const active = selected === room.id
    const area = (room.width * room.depth).toFixed(2) + ' m²'
    const wall = walls && add(walls, 'rect')
    const group = add(svg, 'g', {
      class: 'plan-room', 'data-room': room.id, role: 'button', tabindex: 0,
      'aria-pressed': active, 'aria-label': room.name, 'aria-description': area, cursor: 'pointer'
    })
    add(group, 'title', {}, room.name + ' · ' + area)
    const base = add(group, 'rect', { fill: '#fdfdfa', stroke: structured ? 'none' : ink, 'stroke-width': 1.6 })
    const tint = add(group, 'rect', { 'pointer-events': 'none' })
    const outline = add(group, 'rect', { fill: 'none', stroke: accent, 'pointer-events': 'none' })
    const caption = add(labels, 'g', structured ? { 'paint-order': 'stroke', stroke: '#f9f7f1', 'stroke-width': 3 } : {})
    const title = add(caption, 'text', { 'font-weight': 600 })
    const note = add(caption, 'text', { fill: active ? accent : muted }, area)
    let hover = false, focus = false
    function highlight() {
      const emphasized = hover || focus
      attrs(tint, {
        fill: active || emphasized ? accent : colors.get(room.finishes.floor),
        opacity: active ? 0.17 : emphasized ? 0.09 : 0.14
      })
      attrs(outline, { 'stroke-width': focus ? 3 : active ? 2 : 1, opacity: active || emphasized ? 1 : 0 })
      title.setAttribute('fill', active || emphasized ? accent : ink)
    }
    highlight()
    group.addEventListener('pointerenter', () => { hover = true; highlight() })
    group.addEventListener('pointerleave', () => { hover = false; highlight() })
    group.addEventListener('focus', () => { focus = true; highlight() })
    group.addEventListener('blur', () => { focus = false; highlight() })
    group.addEventListener('click', () => { if (edit) edit.onRoomClick?.(room.id); else onRoom(room.id) })
    group.addEventListener('keydown', event => {
      if (event.key !== 'Enter' && event.key !== ' ') return
      event.preventDefault()
      if (!event.repeat) { if (edit) edit.onRoomClick?.(room.id); else onRoom(room.id) }
    })

    return (x, y, scale, size) => {
      const w = room.width * scale, h = room.depth * scale
      const box = { width: w, height: h }
      const padding = Math.min(4, w / 4, h / 4)
      const font = Math.max(11, Math.min(size * 1.42, w / 4.5, h / 3))
      const both = h > font * 3 && w > size * (area.length * 0.62 + 1.3)
      if (wall) attrs(wall, { x, y, ...box, 'stroke-width': size * 0.44 })
      group.setAttribute('transform', `translate(${x} ${y})`)
      const offset = room.kind === 'entry' && room.openings?.some(g => g.side === 'right' && g.kind === 'door')
        ? Math.min(w * .24, Math.max(0, (w - font * 2.5) / 2)) : 0
      caption.setAttribute('transform', `translate(${x - offset} ${y})`)
      attrs(base, box)
      attrs(tint, box)
      attrs(outline, { x: padding, y: padding, width: w - 2 * padding, height: h - 2 * padding })
      attrs(title, { x: w / 2, y: h / 2 - (both ? font * 0.64 : 0), 'font-size': font })
      title.textContent = h >= font + 10 ? fit(room.name, w - (structured ? 8 : 16), font) : ''
      attrs(note, { x: w / 2, y: h / 2 + font * 0.75, 'font-size': size, display: both ? 'inline' : 'none' })
    }
  })

  const structure = structured && add(svg, 'g', { 'aria-hidden': 'true', 'pointer-events': 'none' })
  svg.append(labels)

  // ---- 可选的墙体编辑层（edit 非空时启用；只读模式完全走上面的原逻辑）----
  let currentScale = 1, previewRooms = project.rooms
  let activeDrag = null, suppressClick = false
  const previewGroup = edit ? add(svg, 'g', { 'data-plan-preview': '1', 'aria-hidden': 'true', 'pointer-events': 'none' }) : null
  if (previewGroup) { if (structure) svg.insertBefore(previewGroup, structure); else svg.append(previewGroup) }
  const editLayer = edit ? add(svg, 'g', { class: 'plan-edit-layer', 'aria-label': '墙体编辑交互层' }) : null
  if (edit) labels.setAttribute('display', 'none')

  const strokeAttrs = { fill: 'none', 'vector-effect': 'non-scaling-stroke' }
  function worldPoint(event) {
    const ctm = editLayer?.getScreenCTM()
    if (!ctm) return { x: 0, z: 0 }
    const p = new DOMPoint(event.clientX, event.clientY).matrixTransform(ctm.inverse())
    return { x: p.x, z: p.y }
  }
  function selectedIs(ref) {
    const s = edit?.selectedOpening
    return !!s && !!ref && s.roomId === ref.roomId && s.side === ref.side && s.index === ref.index
  }
  function drawEditContent(list) {
    if (!edit || !previewGroup || !editLayer) return
    previewGroup.replaceChildren()
    editLayer.replaceChildren()
    for (const room of list) {
      add(previewGroup, 'rect', { x: room.x, y: room.z, width: room.width, height: room.depth, fill: '#fdfdfa', stroke: 'none' })
    }
    // 编辑态下房间名称与当前尺寸（用世界坐标变换 + 反比字号，屏幕字号恒定）
    for (const room of list) {
      const wPx = room.width * currentScale, dPx = room.depth * currentScale
      const g = add(editLayer, 'g', { transform: `translate(${room.x + room.width / 2} ${room.z + room.depth / 2})`, 'pointer-events': 'none', 'text-anchor': 'middle' })
      const fs = Math.max(11 / currentScale, Math.min(17 / currentScale, wPx / (Array.from(room.name).length + 1.5)))
      add(g, 'text', { y: wPx > 70 && dPx > 56 ? -8 / currentScale : 0, 'font-size': fs, 'font-weight': 650, fill: ink, 'paint-order': 'stroke', stroke: '#f9f7f1', 'stroke-width': 3 / currentScale }, room.name)
      if (wPx > 92 && dPx > 58) add(g, 'text', { y: 10 / currentScale, 'font-size': 11.5 / currentScale, fill: muted, 'paint-order': 'stroke', stroke: '#f9f7f1', 'stroke-width': 3 / currentScale }, `${room.width.toFixed(2)} × ${room.depth.toFixed(2)}m`)
    }

    if (edit.tool === 'wall') {
      for (const line of collectWallLines(list)) {
        const x2 = line.vertical ? line.at : line.to, y2 = line.vertical ? line.to : line.at
        const x1 = line.vertical ? line.at : line.from, y1 = line.vertical ? line.from : line.at
        add(editLayer, 'path', { d: `M${x1} ${y1}L${x2} ${y2}`, stroke: 'rgba(50,92,80,.42)', 'stroke-width': 2, 'stroke-dasharray': '6 4', ...strokeAttrs, 'pointer-events': 'none' })
        const hit = add(editLayer, 'path', {
          d: `M${x1} ${y1}L${x2} ${y2}`, stroke: 'rgba(0,0,0,0)', 'stroke-width': 20, ...strokeAttrs,
          'pointer-events': 'stroke', 'data-wall-line': line.id, cursor: line.vertical ? 'col-resize' : 'row-resize'
        })
        hit.addEventListener('pointerdown', event => {
          if (event.button !== 0) return
          event.preventDefault(); event.stopPropagation()
          const startPt = worldPoint(event)
          const localLine = segmentAtGrab(list, line, line.axis === 'x' ? startPt.z : startPt.x)
          activeDrag = { type: 'wall', line: localLine, baseRooms: list.map(r => structuredClone(r)), startPt, lastRooms: list, moved: false }
          svg.setPointerCapture?.(event.pointerId)
        })
      }
    } else if (edit.tool === 'split') {
      for (const room of list) {
        const rect = add(editLayer, 'rect', {
          x: room.x, y: room.z, width: room.width, height: room.depth,
          fill: 'rgba(0,0,0,0)', 'pointer-events': 'all', 'data-split-room': room.id, cursor: 'crosshair'
        })
        rect.addEventListener('pointerdown', event => {
          if (event.button !== 0) return
          event.preventDefault(); event.stopPropagation()
          activeDrag = { type: 'split', roomId: room.id, baseRooms: list.map(r => structuredClone(r)), origin: worldPoint(event), current: worldPoint(event) }
          svg.setPointerCapture?.(event.pointerId)
        })
      }
    } else if (edit.tool === 'opening') {
      // 底层墙线点击区：点墙面空白处在点击位置加门/窗/敞口
      for (const room of list) {
        for (const side of ['top', 'right', 'bottom', 'left']) {
          const e = edgeGeom(room, side)
          const x2 = e.vertical ? e.line : e.origin + e.length, y2 = e.vertical ? e.origin + e.length : e.line
          const hit = add(editLayer, 'path', {
            d: `M${e.vertical ? e.line : e.origin} ${e.vertical ? e.origin : e.line}L${x2} ${y2}`,
            stroke: 'rgba(0,0,0,0)', 'stroke-width': 22, ...strokeAttrs, 'pointer-events': 'stroke', cursor: 'copy'
          })
          hit.addEventListener('click', event => {
            if (suppressClick) return
            event.stopPropagation()
            const p = worldPoint(event)
            const near = nearestRoomEdge(previewRooms, p.x, p.z, 0.45)
            if (!near) return
            const defaultW = edit.openingKind === 'window' ? 1.2 : edit.openingKind === 'passage' ? 1.2 : 0.9
            const res = addOpening(previewRooms, { roomId: near.roomId, side: near.side, start: near.start - defaultW / 2, width: defaultW, kind: edit.openingKind }, edit.baseProject)
            if (!res.ok) { edit.onError?.(res.error); return }
            if (edit.onCommit?.(res.rooms, '新增门窗洞口', { select: res.ref }) === false) return
          })
        }
      }
      // 已有洞口色条：点击选中，沿墙拖动改位置
      const kindColors = { door: '#d97706', window: '#2563eb', passage: '#2d8a68' }
      list.forEach(room => (room.openings || []).forEach((o, index) => {
        const e = edgeGeom(room, o.side)
        const ref = { roomId: room.id, side: o.side, index }
        const sel = selectedIs(ref)
        const x1 = e.vertical ? e.line : e.origin + o.start, y1 = e.vertical ? e.origin + o.start : e.line
        const x2 = e.vertical ? e.line : e.origin + o.start + o.width, y2 = e.vertical ? e.origin + o.start + o.width : e.line
        if (sel) add(editLayer, 'path', { d: `M${x1} ${y1}L${x2} ${y2}`, stroke: '#fef08a', 'stroke-width': 16, ...strokeAttrs, 'pointer-events': 'none' })
        const bar = add(editLayer, 'path', {
          d: `M${x1} ${y1}L${x2} ${y2}`, stroke: kindColors[o.kind] || accent, 'stroke-width': sel ? 10 : 7, ...strokeAttrs,
          'pointer-events': 'stroke', 'data-opening-handle': `${room.id}:${o.side}:${index}`, cursor: 'grab'
        })
        bar.addEventListener('click', ev => ev.stopPropagation())
        bar.addEventListener('pointerdown', event => {
          if (event.button !== 0) return
          event.preventDefault(); event.stopPropagation()
          activeDrag = { type: 'opening', ref, origStart: o.start, baseRooms: list.map(r => structuredClone(r)), startPt: worldPoint(event), lastRooms: list, moved: false }
          svg.setPointerCapture?.(event.pointerId)
        })
      }))
    }
  }

  function drawSplitPreview(drag) {
    drawEditContent(drag.baseRooms)
    const room = drag.baseRooms.find(r => r.id === drag.roomId)
    if (!room) return
    const dx = drag.current.x - drag.origin.x, dz = drag.current.z - drag.origin.z
    // 横拉画水平隔墙（axis 'z'，切口为水平线 z=at），竖拉画竖直隔墙（axis 'x'）
    const axis = Math.abs(dx) >= Math.abs(dz) ? 'z' : 'x'
    const at = axis === 'x' ? Math.round(drag.current.x * 20) / 20 : Math.round(drag.current.z * 20) / 20
    drag.axis = axis; drag.at = at
    const x1 = axis === 'x' ? at : room.x, y1 = axis === 'x' ? room.z : at
    const x2 = axis === 'x' ? at : room.x + room.width, y2 = axis === 'x' ? room.z + room.depth : at
    add(editLayer, 'path', { d: `M${x1} ${y1}L${x2} ${y2}`, stroke: '#d97706', 'stroke-width': 4, ...strokeAttrs, 'pointer-events': 'none' })
    const label = axis === 'x'
      ? `分成 ${(at - room.x).toFixed(2)}m + ${(room.x + room.width - at).toFixed(2)}m`
      : `分成 ${(at - room.z).toFixed(2)}m + ${(room.z + room.depth - at).toFixed(2)}m`
    const cx = (x1 + x2) / 2, cy = (y1 + y2) / 2
    const g = add(editLayer, 'g', { transform: `translate(${cx} ${cy - 18 / currentScale})`, 'pointer-events': 'none', 'text-anchor': 'middle' })
    add(g, 'text', { 'font-size': 13 / currentScale, 'font-weight': 700, fill: '#b45309', 'paint-order': 'stroke', stroke: '#fff', 'stroke-width': 4 / currentScale }, label)
    edit.onDragStatus?.(`隔墙位置 ${at.toFixed(2)}m · ${label}`)
  }

  function commitDrag(nextRooms, label, meta) {
    activeDrag = null
    edit.onDragStatus?.('')
    const ok = edit.onCommit?.(nextRooms, label, meta)
    if (ok === false) {
      previewRooms = project.rooms
      drawEditContent(previewRooms)
      structure && (structure.replaceChildren(), drawStructure(structure, project.rooms, currentScale))
    }
  }

  if (edit && editLayer) {
    svg.addEventListener('pointermove', event => {
      const d = activeDrag
      if (!d) return
      event.preventDefault()
      if (d.type === 'wall') {
        const p = worldPoint(event)
        const rawDelta = d.line.axis === 'x' ? p.x - d.startPt.x : p.z - d.startPt.z
        if (Math.abs(rawDelta) > 0.03) d.moved = true
        const res = moveWallLine(d.baseRooms, d.line, rawDelta, edit.baseProject)
        if (res.ok) {
          previewRooms = res.rooms
          d.lastRooms = res.rooms
          if (structure) { structure.replaceChildren(); drawStructure(structure, res.rooms, currentScale) }
          drawEditContent(res.rooms)
          edit.onDragStatus?.(`墙线位置 ${(d.line.at + res.delta).toFixed(2)}m（移动 ${res.delta >= 0 ? '+' : ''}${res.delta.toFixed(2)}m）${res.clamped ? ' · 已到可移动边界' : ''}`)
        }
      } else if (d.type === 'split') {
        d.current = worldPoint(event)
        if (Math.hypot(d.current.x - d.origin.x, d.current.z - d.origin.z) > 0.05) d.moved = true
        if (d.moved) drawSplitPreview(d)
      } else if (d.type === 'opening') {
        const p = worldPoint(event)
        const refRoom = d.baseRooms.find(r => r.id === d.ref.roomId)
        if (!refRoom) return
        const vertical = edgeGeom(refRoom, d.ref.side).vertical
        const delta = vertical ? p.z - d.startPt.z : p.x - d.startPt.x
        if (Math.abs(delta) > 0.03) d.moved = true
        if (!d.moved) return
        const res = updateOpening(d.baseRooms, d.ref, { start: snapCoord(d.origStart + delta) }, edit.baseProject)
        if (res.ok) {
          previewRooms = res.rooms
          d.lastRooms = res.rooms
          if (structure) { structure.replaceChildren(); drawStructure(structure, res.rooms, currentScale) }
          drawEditContent(res.rooms)
          edit.onDragStatus?.(`洞口已移动（按 Ctrl+Z 可撤销）`)
        }
      }
    })
    const endDrag = event => {
      const d = activeDrag
      if (!d) return
      activeDrag = null
      try { if (svg.hasPointerCapture?.(event.pointerId)) svg.releasePointerCapture(event.pointerId) } catch {}
      if (d.moved) {
        suppressClick = true
        setTimeout(() => { suppressClick = false }, 60)
      }
      edit.onDragStatus?.('')
      if (d.type === 'wall') {
        if (!d.moved || !d.lastRooms) return
        commitDrag(d.lastRooms, '拖动墙线改位置')
      } else if (d.type === 'split') {
        if (!d.moved) return
        const res = splitRoom(d.baseRooms, d.roomId, d.axis, d.at, edit.baseProject)
        if (!res.ok) { edit.onError?.(res.error); drawEditContent(project.rooms); return }
        commitDrag(res.rooms, '画隔墙分房', { select: null, addedId: res.addedId })
      } else if (d.type === 'opening') {
        if (d.moved && d.lastRooms) { commitDrag(d.lastRooms, '移动门窗洞口'); return }
        edit.onSelectOpening?.(selectedIs(d.ref) ? null : d.ref)
        previewRooms = project.rooms
        drawEditContent(previewRooms)
      }
    }
    svg.addEventListener('pointerup', endDrag)
    svg.addEventListener('pointercancel', event => {
      if (!activeDrag) return
      activeDrag = null
      edit.onDragStatus?.('')
      previewRooms = project.rooms
      drawEditContent(previewRooms)
      if (structure) { structure.replaceChildren(); drawStructure(structure, project.rooms, currentScale) }
    })
    svg.addEventListener('click', event => {
      if (!edit || edit.tool !== 'opening' || suppressClick) return
      if (event.target.closest?.('[data-opening-handle]')) return
      // 点在空白画布（非墙线）时取消当前选中的洞口
      if (!event.target.closest?.('path')) {
        edit.onSelectOpening?.(null)
        drawEditContent(project.rooms)
      }
    })
  }

  function layout(w, h) {
    if (!w || !h) return
    const edge = Math.min(w, h)
    const size = Math.max(11, Math.min(15, edge / 45))
    const margin = Math.min(edge * 0.15, size * 2.4 + edge * 0.028)
    const scale = Math.min((w - 2 * margin) / width, (h - 2 * margin) / depth)
    currentScale = scale
    const x = (w - width * scale) / 2, y = (h - depth * scale) / 2
    svg.setAttribute('viewBox', `0 0 ${w} ${h}`)
    guides.replaceChildren()
    if (structure) {
      structure.replaceChildren()
      structure.setAttribute('transform', 'translate(' + (x - left * scale) + ' ' + (y - top * scale) + ') scale(' + scale + ')')
      drawStructure(structure, previewRooms, scale)
    }
    if (editLayer) {
      const tr = `translate(${x - left * scale} ${y - top * scale}) scale(${scale})`
      previewGroup.setAttribute('transform', tr)
      editLayer.setAttribute('transform', tr)
      previewRooms = project.rooms
      drawEditContent(previewRooms)
    }
    dimension(guides, width * scale, wide, size, `translate(${x} ${y})`)
    dimension(guides, depth * scale, deep, size, `translate(${x} ${y + depth * scale}) rotate(-90)`)
    rooms.forEach((room, i) => plots[i](x + (room.x - left) * scale, y + (room.z - top) * scale, scale, size))
  }
  layout(host.clientWidth, host.clientHeight)
  if (typeof ResizeObserver !== 'undefined') {
    const observer = new ResizeObserver(([entry]) => {
      if (svg.parentNode !== host) return observer.disconnect()
      layout(entry.contentRect.width, entry.contentRect.height)
    })
    observer.observe(host)
    observers.set(host, observer)
  }
}

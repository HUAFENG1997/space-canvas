// start is measured from the top of a vertical wall or the left of a horizontal one.
export function edges(room) {
  return [
    ['top', room.x, room.z, room.width, false, 1],
    ['right', room.x + room.width, room.z, room.depth, true, -1],
    ['bottom', room.x, room.z + room.depth, room.width, false, -1],
    ['left', room.x, room.z, room.depth, true, 1]
  ].map(([side, x, z, length, vertical, inward]) => ({
    side, x, z, length, vertical, inward,
    gaps: (room.openings ?? []).filter(o => o.side === side).sort((a, b) => a.start - b.start)
  }))
}

// Both sides of an internal opening should coincide, even with offset room origins.
// Wall edits can leave opposite sides a few millimetres apart; match by shared wall
// line and interval overlap instead of exact float equality so passages stay linked.
export function apertures(rooms) {
  const items = []
  for (const room of rooms) {
    for (const { x, z, vertical, inward, gaps } of edges(room)) {
      for (const { start, width, kind } of gaps) {
        items.push({ roomId: room.id, vertical, inward, width, kind, line: vertical ? x : z,
          s0: vertical ? z + start : x + start, s1: (vertical ? z + start : x + start) + width, partner: null, emitted: false })
      }
    }
  }
  const candidates = []
  for (let i = 0; i < items.length; i++) {
    for (let j = i + 1; j < items.length; j++) {
      const a = items[i], b = items[j]
      if (a.roomId === b.roomId || a.vertical !== b.vertical || a.inward === b.inward || a.kind !== b.kind) continue
      if (Math.abs(a.line - b.line) > 0.05) continue
      const overlap = Math.min(a.s1, b.s1) - Math.max(a.s0, b.s0)
      // Doors keep a tight tolerance (two offset doors are different doorways);
      // open passages tolerate centimetre-scale drift via shared overlap.
      const ok = a.kind === 'door'
        ? (Math.abs(a.s0 - b.s0) <= 0.01 && Math.abs(a.width - b.width) <= 0.02 && overlap > 0)
        : overlap >= Math.min(0.15, Math.min(a.width, b.width) * 0.6)
      if (!ok) continue
      candidates.push({ i, j, overlap })
    }
  }
  candidates.sort((p, q) => q.overlap - p.overlap || p.i - q.i || p.j - q.j)
  for (const { i, j } of candidates) {
    if (!items[i].partner && !items[j].partner) {
      items[i].partner = items[j]
      items[j].partner = items[i]
    }
  }
  const result = []
  for (const item of items) {
    if (item.emitted) continue
    if (item.partner) {
      const p = item.partner
      item.emitted = p.emitted = true
      const start = Math.max(item.s0, p.s0)
      const width = +(Math.min(item.s1, p.s1) - start).toFixed(4)
      const line = item.line
      result.push({ x: item.vertical ? line : +start.toFixed(4), z: item.vertical ? +start.toFixed(4) : line,
        vertical: item.vertical, inward: item.inward, width, kind: item.kind, from: item.roomId, to: p.roomId })
    } else {
      item.emitted = true
      result.push({ x: item.vertical ? item.line : item.s0, z: item.vertical ? item.s0 : item.line,
        vertical: item.vertical, inward: item.inward, width: item.width, kind: item.kind, from: item.roomId })
    }
  }
  return result
}

// In an open-plan interior the camera should see across the adjacent zones.
export function connectedAreas(rooms) {
  const areas = new Map(rooms.map(room => [room.id, new Set([room.id])]))
  for (const { from, to, kind } of apertures(rooms)) {
    if (kind !== 'passage' || !to) continue
    const group = areas.get(from)
    for (const id of areas.get(to)) {
      group.add(id)
      areas.set(id, group)
    }
  }
  return areas
}

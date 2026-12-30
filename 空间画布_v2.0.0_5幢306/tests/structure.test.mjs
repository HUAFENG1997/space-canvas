import assert from 'node:assert/strict'
import { once } from 'node:events'
import { access, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createViewer, loadProject } from '../server.mjs'
import { validateProject } from '../src/validate.js'
import { apertures, connectedAreas } from '../src/openings.js'
import { paths } from '../src/walk.js'
import {
  addOpening, collectWallLines, moveWallLine, nearestRoomEdge, round4, removeOpening, segmentAtGrab, splitRoom, updateOpening
} from '../src/structure-edit.js'

const finishes = { floor: 'floor', wall: 'wall', wood: 'wood' }
const materials = [
  { id: 'floor', name: '地板', surface: 'floor', color: '#d6c6ad' },
  { id: 'wall', name: '白墙', surface: 'wall', color: '#f4f2ec' },
  { id: 'wood', name: '木色', surface: 'wood', color: '#a47b54' }
]

function baseProject() {
  return {
    version: 1, title: '改墙测试',
    rooms: [
      { id: 'left', name: '左房', kind: 'lounge', x: 0, z: 0, width: 4, depth: 4, height: 3, finishes: { ...finishes },
        openings: [{ side: 'top', start: 1, width: 1.2, kind: 'window' }, { side: 'right', start: 1.5, width: 0.9, kind: 'door' }] },
      { id: 'right', name: '右房', kind: 'sleep', x: 4, z: 0, width: 3, depth: 4, height: 3, finishes: { ...finishes },
        openings: [{ side: 'left', start: 1.5, width: 0.9, kind: 'door' }, { side: 'bottom', start: 0.8, width: 0.9, kind: 'door' }] }
    ],
    materials, routes: []
  }
}

test('墙线采集合并共线墙段，拖动贯通墙线联动邻房且不重叠', () => {
  const base = baseProject()
  const lines = collectWallLines(base.rooms)
  const shared = lines.find(l => l.axis === 'x' && Math.abs(l.at - 4) < 1e-6)
  assert.ok(shared)
  assert.equal(shared.from, 0)
  assert.equal(shared.to, 4)
  const res = moveWallLine(base.rooms, shared, 0.32, base) // 吸附 5cm -> +0.30
  assert.equal(res.ok, true)
  assert.equal(res.delta, 0.3)
  assert.equal(res.rooms[0].width, 4.3)
  assert.equal(res.rooms[1].x, 4.3)
  assert.equal(res.rooms[1].width, 2.7)
  const topWin = res.rooms[0].openings.find(o => o.side === 'top')
  assert.equal(topWin.width, 1.2, '上墙窗宽度保留')
  assert.ok(topWin.start + topWin.width <= res.rooms[0].width + 1e-6, '上墙窗仍在墙内')
  validateProject({ ...base, rooms: res.rooms })

  // 向左超极限拖动 -> 左房宽截停在最小 0.5m，两房仍贴齐不重叠
  const clamped = moveWallLine(base.rooms, shared, -3.8, base)
  assert.equal(clamped.ok, true)
  assert.ok(Math.abs(clamped.rooms[0].width - 0.5) < 0.02, '左房宽应停在 0.5m，实际 ' + clamped.rooms[0].width)
  assert.equal(clamped.rooms[0].x + clamped.rooms[0].width, clamped.rooms[1].x)
  validateProject({ ...base, rooms: clamped.rooms })

  // 向右超极限拖动 -> 右房宽截停在约 0.5m
  const minW = moveWallLine(base.rooms, shared, 4, base)
  assert.equal(minW.ok, true)
  assert.ok(Math.abs(minW.rooms[1].width - 0.5) < 0.02, '右房宽应停在约 0.5m，实际 ' + minW.rooms[1].width)
  validateProject({ ...base, rooms: minW.rooms })
})

test('T 型搭接按正重叠连通分量划分拖动段，移动后不产生跨房间重叠', () => {
  const base = baseProject()
  const rooms = [
    base.rooms[0], // left x0..4 z0..4
    { ...base.rooms[1], id: 'r1', x: 4, z: 0, width: 2, depth: 2.2, openings: [] },
    { ...base.rooms[1], id: 'r2', x: 4, z: 2.2, width: 2, depth: 1.8, openings: [] }
  ]
  const line = collectWallLines(rooms).find(l => l.axis === 'x' && l.at === 4)
  // 点在 z=3.0（r2 段），r1/r2 在 x=4 处都搭接 left 的 [0,4]，连通段为 [0,4]；若只有 r1/r2 彼此搭接另算
  const seg = segmentAtGrab(rooms, line, 3.0)
  const res = moveWallLine(rooms, seg, 0.2, base)
  assert.equal(res.ok, true, res.error)
  validateProject({ ...base, rooms: res.rooms })
  assert.ok(seg.from === 0 && Math.abs(seg.to - 4) < 1e-6, 'left 房右边整段属于同一连通组，实际 ' + JSON.stringify(seg))

  // 真实 5幢306 同构 T 型：左房[1.52,6.04]，右A[1.52,6.04]，右B1[6.04,8.7] + 底房[8.7,12.02] -> 两段独立
  const f1 = { id: 'f1', name: '甲', kind: 'lounge', x: 0, z: 1.52, width: 4.69, depth: 4.52, height: 3, finishes: { ...finishes }, openings: [] }
  const f2 = { id: 'f2', name: '乙', kind: 'sleep', x: 4.69, z: 1.52, width: 3.08, depth: 4.52, height: 3, finishes: { ...finishes }, openings: [] }
  const d = { id: 'd', name: '餐', kind: 'dining', x: 0, z: 6.04, width: 4.69, depth: 3.13, height: 3, finishes: { ...finishes }, openings: [] }
  const pa = { id: 'pa', name: '道', kind: 'entry', x: 4.69, z: 6.04, width: 1.01, depth: 2.66, height: 3, finishes: { ...finishes }, openings: [] }
  const en = { id: 'en', name: '玄', kind: 'entry', x: 4.69, z: 8.7, width: 1.74, depth: 3.32, height: 3, finishes: { ...finishes }, openings: [] }
  const group = [f1, f2, d, pa, en]
  const ln = collectWallLines(group).find(l => l.axis === 'x' && l.at === 4.69)
  const sTop = segmentAtGrab(group, ln, 4.0)
  const sBottom = segmentAtGrab(group, ln, 7.0)
  assert.equal(sTop.from, 1.52); assert.equal(sTop.to, 6.04)
  assert.equal(sBottom.from, 6.04); assert.equal(sBottom.to, 12.02)
  assert.equal(moveWallLine(group, sTop, 0.25, base).ok, true)
  const bottomMove = moveWallLine(group, sBottom, 0.15, base)
  assert.equal(bottomMove.ok, true, bottomMove.error)
  validateProject({ ...base, rooms: bottomMove.rooms })
})

test('画贯通线分房：门窗按位置分配、切口不穿洞口、新墙为实心', () => {
  const base = baseProject()
  const src = {
    ...base.rooms[0], width: 4, depth: 4,
    openings: [
      { side: 'top', start: 0.5, width: 1.2, kind: 'window' },
      { side: 'bottom', start: 1.2, width: 0.9, kind: 'door' },
      { side: 'left', start: 0.4, width: 0.8, kind: 'door' },
      { side: 'right', start: 2.6, width: 1.0, kind: 'passage' }
    ]
  }
  const rooms = [src]
  const ok = splitRoom(rooms, src.id, 'z', 2.02, base, {})
  assert.equal(ok.ok, true, ok.error)
  const [a, b] = ok.rooms
  assert.equal(a.depth, 2)
  assert.equal(b.depth, 2)
  assert.equal(b.z, 2)
  assert.equal(b.kind, 'empty')
  assert.notEqual(b.id, a.id)
  assert.deepEqual(a.openings.map(o => o.side).sort(), ['left', 'top'])
  assert.deepEqual(b.openings.map(o => o.side).sort(), ['bottom', 'right'])
  assert.equal(b.openings.find(o => o.side === 'right').start, 0.6)
  assert.ok(!(a.openings || []).some(o => o.side === 'bottom'), '新隔墙在 A 的 bottom 侧应为实心')
  assert.ok(!(b.openings || []).some(o => o.side === 'top'), '新隔墙在 B 的 top 侧应为实心')
  validateProject({ ...base, rooms: ok.rooms })

  const cross = splitRoom(rooms, src.id, 'z', 0.8, base, {})
  assert.equal(cross.ok, false)
  assert.match(cross.error, /门窗/)
  const narrow = splitRoom(rooms, src.id, 'z', 0.2, base, {})
  assert.equal(narrow.ok, false)
})

test('门窗洞口增改删在共墙两侧自动同步，外墙只加单侧，移动沿墙吸附且不重叠', () => {
  const base = baseProject()
  const added = addOpening(base.rooms, { roomId: 'left', side: 'right', start: 0.05, width: 1.0, kind: 'passage' }, base)
  assert.equal(added.ok, true, added.error)
  assert.equal(added.rooms[0].openings.length, 3)
  assert.equal(added.rooms[1].openings.length, 3)
  const mirror = added.rooms[1].openings.find(o => o.kind === 'passage')
  assert.ok(mirror)
  assert.equal(mirror.start, added.ref ? added.rooms[0].openings[added.ref.index].start : NaN)

  const upd = updateOpening(added.rooms, added.ref, { kind: 'window', width: 0.8 }, base)
  assert.equal(upd.ok, true, upd.error)
  const ref = upd.rooms[0].openings[added.ref.index]
  assert.equal(ref.kind, 'window')
  const mUpd = upd.rooms[1].openings.find(o => o.kind === 'window')
  assert.ok(mUpd)
  assert.equal(mUpd.width, 0.8)
  assert.equal(mUpd.start, ref.start)

  // 拖动洞口避开原有门洞 [1.5, 2.4]
  const moved = updateOpening(upd.rooms, added.ref, { start: 1.8 }, base)
  assert.equal(moved.ok, true, moved.error)
  const mg = moved.rooms[0].openings[added.ref.index]
  assert.ok(mg.start + mg.width <= 1.5 + 1e-4 || mg.start >= 2.4 - 1e-4, '洞口不应与原门重叠')

  const del = removeOpening(upd.rooms, added.ref)
  assert.equal(del.ok, true)
  assert.equal(del.rooms[0].openings.length, 2)
  assert.equal(del.rooms[1].openings.length, 2)

  const ext = addOpening(base.rooms, { roomId: 'left', side: 'bottom', start: 1, width: 1.2, kind: 'window' }, base)
  assert.equal(ext.ok, true)
  assert.equal(ext.rooms[0].openings.length, 3)
  assert.equal(ext.rooms[1].openings.length, 2)

  // 点墙边拾取
  const near = nearestRoomEdge(base.rooms, 4.08, 0.6, 0.3)
  assert.equal(near.roomId, 'left')
  assert.equal(near.side, 'right')
  assert.equal(near.start, 0.6)
})

async function setupServer(t) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'rc-struct-')))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const writeRootProject = async folder => {
    await mkdir(folder, { recursive: true })
    const base = baseProject()
    await writeFile(join(folder, 'project.json'), JSON.stringify(base), 'utf8')
    return base
  }
  const base = await writeRootProject(join(dir, 'private'))
  await writeRootProject(join(dir, 'private', 'f2'))
  const server = await createViewer({ root: dir })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const port = server.address().port
  t.after(() => { server.closeAllConnections?.(); server.close() })
  const req = async (path, method = 'GET', body) => {
    const r = await fetch(`http://127.0.0.1:${port}${path}`, {
      method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined
    })
    return { status: r.status, data: await r.json() }
  }
  return { dir, base, req, port }
}

test('structure API：写入覆盖层、原 project.json 不动、校验拒绝重叠、恢复原始与二层隔离', async t => {
  const { dir, base, req, port } = await setupServer(t)
  // 前端新模块必须在静态白名单内，否则浏览器 404 整个页面无法启动
  const modResp = await fetch(`http://127.0.0.1:${port}/src/structure-edit.js`)
  assert.equal(modResp.status, 200)
  const info = await req('/api/structure')
  assert.equal(info.status, 200)
  assert.equal(info.data.active, false)
  assert.equal(info.data.baseRooms.length, 2)

  // 拖墙后提交
  const shared = collectWallLines(base.rooms).find(l => l.axis === 'x' && Math.abs(l.at - 4) < 1e-6)
  const moved = moveWallLine(base.rooms, shared, 0.5, base).rooms
  const saved = await req('/api/structure', 'POST', { version: 1, rooms: moved })
  assert.equal(saved.status, 200, JSON.stringify(saved.data))
  assert.equal(saved.data.active, true)
  const rawOnDisk = JSON.parse(await readFile(join(dir, 'private', 'structure.json'), 'utf8'))
  assert.equal(rawOnDisk.rooms[0].width, 4.5)

  // /api/project 返回体字段集合不变，但 rooms 已是合并后结构
  const proj = await req('/api/project')
  assert.deepEqual(Object.keys(proj.data).sort(), ['project', 'source'])
  assert.equal(proj.data.project.rooms[0].width, 4.5)
  const reloaded = await loadProject({ root: dir })
  assert.equal(reloaded.project.rooms[0].width, 4.5)
  assert.equal(reloaded.baseProject.rooms[0].width, 4)
  const baseFile = JSON.parse(await readFile(join(dir, 'private', 'project.json'), 'utf8'))
  assert.equal(baseFile.rooms[0].width, 4)

  // 重叠/非法数据拒绝且不改盘
  const bad = structuredClone(moved)
  bad[1].x = 1
  bad[1].width = 5
  const rejected = await req('/api/structure', 'POST', { version: 1, rooms: bad })
  assert.equal(rejected.status, 400)
  assert.equal(rejected.data.ok, false)
  const afterBad = JSON.parse(await readFile(join(dir, 'private', 'structure.json'), 'utf8'))
  assert.equal(afterBad.rooms[0].width, 4.5)

  // 二层独立覆盖层
  const f2Save = await req('/api/structure?floor=2', 'POST', { version: 1, rooms: base.rooms.map(r => ({ ...r, height: 2.8 })) })
  assert.equal(f2Save.status, 200)
  const f2Disk = JSON.parse(await readFile(join(dir, 'private', 'f2', 'structure.json'), 'utf8'))
  assert.equal(f2Disk.rooms[0].height, 2.8)
  assert.equal(JSON.parse(await readFile(join(dir, 'private', 'structure.json'), 'utf8')).rooms[0].width, 4.5)

  // 恢复原始 -> structure.json 改名为 .prev 备份，接口回到原始房间
  const rev = await req('/api/structure', 'POST', { revert: true })
  assert.equal(rev.status, 200)
  assert.equal(rev.data.active, false)
  assert.equal(rev.data.rooms[0].width, 4)
  await assert.rejects(access(join(dir, 'private', 'structure.json')))
  assert.ok(JSON.parse(await readFile(join(dir, 'private', 'structure.prev.json'), 'utf8')).rooms[0].width === 4.5)
  const afterRev = await req('/api/project')
  assert.equal(afterRev.data.project.rooms[0].width, 4)
})

test('拖墙保持洞口世界坐标原位：同长边不挪宽、共墙两侧不漂移', () => {
  // 复刻二层阳台/主卧/卧室共墙格局：master [0,4.52]x[1.2,6.31]，balcony [4.52,7.83]x[1.2,2.85]，bedroom2 在下
  const rooms = [
    { id: 'm', name: '主卧', kind: 'sleep', x: 0, z: 1.2, width: 4.52, depth: 5.11, height: 2.8, finishes, openings: [{ side: 'right', start: 0.52, width: 1, kind: 'passage' }] },
    { id: 'b', name: '阳台', kind: 'balcony', x: 4.52, z: 1.2, width: 3.31, depth: 1.65, height: 2.8, finishes, openings: [{ side: 'left', start: 0.52, width: 1, kind: 'passage' }, { side: 'bottom', start: 0.39, width: 2.71, kind: 'passage' }] },
    { id: 'w', name: '次卧', kind: 'sleep', x: 4.52, z: 2.85, width: 3.31, depth: 3.34, height: 2.8, finishes, openings: [{ side: 'top', start: 0.39, width: 2.71, kind: 'passage' }] }
  ]
  const base = { version: 1, title: 't', rooms, materials, routes: [] }
  // 拖动 x=4.52 竖墙向右 +0.25m：主卧变宽、阳台/次卧左移，底边洞口世界位置应保持 x=4.91..7.62
  const line = collectWallLines(rooms).find(l => l.axis === 'x' && Math.abs(l.at - 4.52) < 1e-6)
  const seg = segmentAtGrab(rooms, line, 2.0)
  const res = moveWallLine(rooms, seg, 0.23, base)
  assert.equal(res.ok, true)
  const b = res.rooms.find(r => r.id === 'b')
  const w = res.rooms.find(r => r.id === 'w')
  const m = res.rooms.find(r => r.id === 'm')
  const bBottom = b.openings.find(o => o.side === 'bottom')
  const wTop = w.openings.find(o => o.side === 'top')
  assert.equal(b.x, 4.75)
  assert.equal(round4(b.x + bBottom.start), 4.91) // 世界起点不变
  assert.equal(bBottom.width, 2.71) // 宽度不被压缩
  assert.equal(round4(w.x + wTop.start), 4.91) // 对侧也保持同一世界位置
  assert.equal(wTop.width, 2.71)
  // 竖墙上的共墙门洞不因墙沿自身平移而挪动，两侧依然完全对齐
  const mRight = m.openings.find(o => o.side === 'right'), bLeft = b.openings.find(o => o.side === 'left')
  assert.equal(mRight.start, bLeft.start)
  assert.equal(mRight.width, 1)
  assert.equal(bLeft.width, 1)
  validateProject({ ...base, rooms: res.rooms })
})

test('共墙洞口有历史错位时，改宽/移动自动按世界坐标对齐自愈', () => {
  const rooms = [
    { id: 'm', name: '主卧', kind: 'sleep', x: 0, z: 1.2, width: 4.52, depth: 5.11, height: 2.8, finishes, openings: [{ side: 'right', start: 0.0946, width: 1.45, kind: 'passage' }] },
    { id: 'b', name: '阳台', kind: 'balcony', x: 4.52, z: 1.2, width: 3.31, depth: 1.6, height: 2.8, finishes, openings: [{ side: 'left', start: 0.0637, width: 1.45, kind: 'passage' }] }
  ]
  const base = { version: 1, title: 't', rooms, materials, routes: [] }
  // 主卧右墙 passage index 0 改宽为 1.0
  const res = updateOpening(rooms, { roomId: 'm', side: 'right', index: 0 }, { width: 1.0 }, base)
  assert.equal(res.ok, true)
  const m = res.rooms.find(r => r.id === 'm'), b = res.rooms.find(r => r.id === 'b')
  const mo = m.openings[0], bo = b.openings[0]
  const mWorldStart = m.z + mo.start
  const bWorldStart = b.z + bo.start
  assert.ok(Math.abs(mWorldStart - bWorldStart) < 1e-6) // 两侧世界起点完全相等
  assert.equal(mo.width, bo.width)
  assert.equal(mo.width, 1)
  validateProject({ ...base, rooms: res.rooms })
})

test('共墙洞口几毫米偏差仍按重叠配对：连通分组正确且能走通，多洞口不错配', () => {
  const fin = { floor: 'floor', wall: 'wall', wood: 'wood' }
  const rooms = [
    { id: 'balcony', name: '阳台', kind: 'balcony', x: 0, z: 0, width: 7.77, depth: 1.52, height: 2.8, finishes: fin,
      openings: [{ side: 'top', start: 0, width: 7.48, kind: 'window' }, { side: 'bottom', start: 0, width: 4.69, kind: 'passage' }, { side: 'bottom', start: 5.3, width: 0.9, kind: 'passage' }] },
    { id: 'living', name: '客厅', kind: 'lounge', x: 0, z: 1.52, width: 4.7, depth: 4.52, height: 2.8, finishes: fin,
      openings: [{ side: 'top', start: 0.005, width: 4.69, kind: 'passage' }] },
    { id: 'bedroom', name: '卧室', kind: 'sleep', x: 4.7, z: 1.52, width: 3.07, depth: 4.52, height: 2.8, finishes: fin,
      openings: [{ side: 'top', start: 0.6066, width: 0.9, kind: 'passage' }] }
  ]
  const matched = apertures(rooms).filter(a => a.kind === 'passage' && a.to)
  assert.equal(matched.length, 2) // 恰好两对，不重复配也不漏配
  assert.ok(matched.every(a => a.from === 'balcony' && (a.to === 'living' || a.to === 'bedroom')))
  const areas = connectedAreas(rooms)
  assert.ok(areas.get('balcony').has('living') && areas.get('balcony').has('bedroom'))
  assert.deepEqual([...areas.get('bedroom')].sort(), ['balcony', 'bedroom', 'living'])
  // 行走穿越：从阳台穿过客厅重叠通道进入 living，不能穿到错位区间（x=5.5 无客厅洞）
  const pm = paths(rooms)
  const p1 = { id: 'balcony', x: 1.0, y: 1.1, z: 1.3 }
  const out1 = pm.move(p1, 0, 0.5)
  assert.equal(out1.id, 'living')
  // 卧室小通道中心附近也能走过去（5.55m 在重叠区间 5.3066..6.2 内）
  const p2 = { id: 'balcony', x: 5.55, y: 1.1, z: 1.3 }
  const out2 = pm.move(p2, 0, 0.5)
  assert.equal(out2.id, 'bedroom')
})

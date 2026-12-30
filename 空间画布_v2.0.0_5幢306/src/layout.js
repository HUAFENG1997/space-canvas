// 4180 协议 v1 没有家具字段；本模块读取 private/**/furniture.json（或 edits.json 覆盖层）。
// 每件家具按 modelmap.js 的映射换成 loong 白模（可开合，GLB 异步加载，加载前后先用程序几何兜底），
// 没有映射的台面小件（显示器/水槽/灶/镜子/吊柜）用本文件里的程序几何。
import * as THREE from 'three'
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js'
import { loadRef, assetMeta, fitInstance } from './models.js'
import { pickLoong, placementFor } from './modelmap.js'
import { mechanisms } from './kinematics.js'
import { themeById, DEFAULT_THEME, slotFor, SLOT_SPEC } from './themes.js'

const DEG = Math.PI / 180

// 主题材质按「主题 id + 槽位」缓存共享：同一套主题下所有家具共用少量材质，切主题重建不泄漏。
const themedMaterials = new Map()
function modelMaterial(theme, slot) {
  const key = theme.id + '|' + slot
  if (themedMaterials.has(key)) return themedMaterials.get(key)
  const spec = SLOT_SPEC[slot] || SLOT_SPEC.lacquer
  const mat = new THREE.MeshStandardMaterial({
    color: new THREE.Color(theme.slots[slot] || '#cfcfcf'),
    roughness: spec.rough, metalness: spec.metal,
    ...(spec.transparent ? { transparent: true, opacity: spec.opacity, depthWrite: spec.depthWrite === false } : {})
  })
  mat.name = 'theme:' + slot
  themedMaterials.set(key, mat)
  return mat
}
// 按 GLB 原材质名 + 家具类别给每个 mesh 换主题材质；loong 264 件实测材质名只有 7 种（Plaster/Glass/Porcelain/Chalk linen/Ivory boucle/Matte plaster/Warm plaster）。
function dressModel(clone, type, theme) {
  clone.traverse(obj => {
    if (!obj.isMesh) return
    obj.castShadow = true
    obj.receiveShadow = true
    const list = Array.isArray(obj.material) ? obj.material : [obj.material]
    const mapped = list.map(m => modelMaterial(theme, slotFor(type, m?.name)))
    obj.material = Array.isArray(obj.material) ? mapped : mapped[0]
    if (mapped.some(m => m.transparent)) obj.castShadow = false
  })
}

export function furnishLayout(group, room, items, materials, options = {}) {
  const { onChange = () => {} } = options
  if (!Array.isArray(items)) return
  const theme = themeById(options.theme?.id || options.theme || DEFAULT_THEME)
  const S = theme.slots
  const wood = materials.wood
  const finish = (color, roughness = .82, metalness = 0, extra = {}) =>
    new THREE.MeshStandardMaterial({ color: new THREE.Color(color), roughness, metalness, ...extra })
  const M = {
    wood,
    darkwood: finish(S.woodDark, .72),
    whitewood: finish(S.lacquer, .7),
    cream: finish(S.fabric, .93),
    sand: finish(S.fabricAlt, .94),
    grey: finish(S.neutral, .94),
    sage: finish(S.accent, .93),
    linen: finish(S.linen, .95),
    rug: finish(S.rug, .97),
    dark: finish(S.dark, .45, .35),
    steel: finish(S.steel, .3, .6),
    brass: finish(S.brass, .34, .62),
    stone: finish(S.ceramic, .42),
    porcelain: finish(S.porcelain, .22),
    appliance: finish(S.appliance, .38, .06),
    ceramic: finish(S.ceramic, .5),
    glass: finish(S.glass, .06, 0, { transparent: true, opacity: .26, depthWrite: false }),
    screen: finish(S.screen, .28, .2),
    leaf: finish(S.leaf, .8),
    pot: finish(S.pot, .85),
  }
  function attachModel(item, it, plan) {
    let cancelled = false
    item.userData.cancel = () => { cancelled = true }
    loadRef(plan.ref).then(inst => {
      if (cancelled) return
      const rotated = Math.abs(plan.fix) % 180 === 90
      const { sx, sy, sz } = fitInstance(inst.size, it, { rotated, mode: plan.mode })
      const holder = new THREE.Group()
      holder.rotation.y = plan.fix * DEG
      holder.position.y = plan.y || 0
      holder.name = 'model'
      const fit = new THREE.Group()
      fit.scale.set(sx, sy, sz)
      const clone = inst.scene.clone(true)
      dressModel(clone, it.t, theme)
      fit.add(clone)
      holder.add(fit)
      for (const child of [...item.children]) item.remove(child)
      item.add(holder)
      try { item.userData.motions = mechanisms(holder) } catch { item.userData.motions = [] }
      item.userData.open = false
      item.userData.modelRef = plan.ref
      item.userData.modelSize = inst.size
      onChange(item)
    }).catch(() => { /* 素材缺失就保留程序几何兜底 */ })
  }
  const geoCache = new Map()
  const rounded = (w, h, d, r) => {
    const key = [w, h, d, r].map(v => v.toFixed(3)).join('|')
    if (!geoCache.has(key)) geoCache.set(key, new RoundedBoxGeometry(w, h, d, r > .03 ? 2 : 1, r))
    return geoCache.get(key)
  }
  function box(parent, mat, x, y, z, w, h, d, r = 0) {
    const m = new THREE.Mesh(r > 0 ? rounded(w, h, d, r) : new THREE.BoxGeometry(w, h, d), mat)
    m.position.set(x, y, z)
    m.castShadow = m.receiveShadow = true
    if (mat === M.glass) m.userData.noCast = true
    parent.add(m)
    return m
  }
  function cyl(parent, mat, x, y, z, rt, rb, h, seg = 24) {
    const m = new THREE.Mesh(new THREE.CylinderGeometry(rt, rb, h, seg), mat)
    m.position.set(x, y, z)
    m.castShadow = m.receiveShadow = true
    parent.add(m)
    return m
  }
  function disc(parent, mat, x, y, z, r, h) { return cyl(parent, mat, x, y, z, r, r, h, 28) }

  // ---- 柜门通用：在 +Z 面做 n 扇门 + 拉手 -----------------------------------
  function doors(g, w, h, d, y0, mat = wood, handle = M.brass, n = Math.max(2, Math.round(w / .55))) {
    const gap = .012, fw = (w - gap * (n + 1)) / n, fh = h - gap * 2
    for (let i = 0; i < n; i++) {
      const x = -w / 2 + gap + fw / 2 + i * (fw + gap)
      box(g, mat, x, y0 + h / 2, d / 2 + .011, fw, fh, .022, .004)
      const edge = i % 2 ? (i === 0 ? -1 : 1) : 1
      box(g, handle, x + edge * (fw / 2 - .04), y0 + h * .62, d / 2 + .03, .016, Math.min(.2, h * .22), .016, .004)
    }
  }
  function legs(g, mat, w, d, top, r = .022, inset = .04) {
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      cyl(g, mat, sx * (w / 2 - inset), top / 2, sz * (d / 2 - inset), r * .8, r, top, 12)
    }
  }
  function plant(g, x, z, size = .5) {
    const pot = size * .3
    cyl(g, M.pot, x, pot / 2, z, size * .14, size * .11, pot, 20)
    cyl(g, M.leaf, x, pot + size * .02, z, size * .1, size * .12, .02, 14)
    for (let i = 0; i < 7; i++) {
      const a = i * 2.4, sp = size * (.06 + .018 * i)
      const leaf = new THREE.Mesh(new THREE.SphereGeometry(1, 9, 6), i % 3 ? M.leaf : M.sage)
      leaf.scale.set(size * .13, size * .02, size * .055)
      leaf.position.set(x + Math.cos(a) * sp, pot + size * (.34 + .07 * i), z + Math.sin(a) * sp)
      leaf.rotation.set(.55 - i * .09, -a, .75)
      leaf.castShadow = true
      g.add(leaf)
      cyl(g, M.leaf, x + Math.cos(a) * sp * .5, pot + size * (.16 + .03 * i), z + Math.sin(a) * sp * .5, .004, .005, size * (.3 + .07 * i), 6)
    }
  }

  // ---- 各件家具（局部坐标：+X 宽、+Z 正面；y 向上） --------------------------
  const T = {}
  T.bed = (g, it) => {
    const w = it.w, d = it.d
    box(g, wood, 0, .14, 0, w - .04, .24, d - .04, .03)                       // 床架
    box(g, M.cream, -.02, .41, 0, w - .1, .26, d - .1, .08)                    // 床垫
    box(g, M.linen, -.02, .56, 0, w - .12, .12, d - .06, .06)                  // 被子
    box(g, M.cream, -w * .18, .585, 0, w * .52, .1, d - .02, .05)              // 叠被
    const throwMat = room.id === 'master' ? M.sage : M.grey
    box(g, throwMat, -w / 2 + .24, .58, 0, .34, .045, d - .04, .02)            // 床尾毯
    for (const s of [-1, 1]) {
      const p = box(g, M.sand, w / 2 - .34, .5 + .13, s * d * .24, .4, .15, d * .34, .07)
      p.rotation.z = -.22
      p.rotation.x = s * .04
    }
    box(g, wood, w / 2 + .025, .52, 0, .07, 1.04, d + .06, .025)               // 床头板
    legs(g, M.darkwood, w - .16, d - .16, .12, .02, .05)
  }
  T.nightstand = (g, it) => {
    const { w, d, h } = it
    box(g, wood, 0, h / 2 + .02, 0, w, h - .06, d, .02)
    box(g, M.darkwood, 0, h - .012, 0, w + .02, .028, d + .02, .008)
    box(g, M.brass, 0, h * .58, d / 2 + .012, w * .34, .02, .02, .006)
    legs(g, M.dark, w, d, .07, .014, .035)
  }
  T.tablelamp = (g, it) => {
    cyl(g, M.brass, 0, .09, 0, .055, .07, .16, 16)
    cyl(g, M.dark, 0, .18, 0, .012, .012, .06, 10)
    const shade = new THREE.Mesh(new THREE.CylinderGeometry(.085, .12, .16, 20, 1, true), new THREE.MeshStandardMaterial({ color: 0xf6ecd9, roughness: .9, side: THREE.DoubleSide }))
    shade.position.y = .28
    shade.castShadow = true
    g.add(shade)
  }
  T.wardrobe = (g, it) => {
    const { w, d, h } = it
    box(g, M.dark, 0, .04, 0, w - .02, .08, d - .04)
    box(g, wood, 0, h / 2 + .06, 0, w, h - .12, d - .02, .012)
    doors(g, w, h - .16, d, .08, wood, M.brass, Math.max(2, Math.round(w / .5)))
  }
  T.cabinet = T.wardrobe
  T.shoe = (g, it) => {
    const { w, d, h } = it
    box(g, M.dark, 0, .04, 0, w - .02, .08, d - .04)
    box(g, wood, 0, h / 2 + .05, 0, w, h - .1, d - .02, .01)
    doors(g, w, h - .12, d, .06, wood, M.brass, Math.max(2, Math.round(w / .4)))
    box(g, M.linen, 0, h + .015, d / 2 - .2, w - .08, .04, .26, .015)
  }
  T.sideboard = (g, it) => {
    const { w, d, h } = it
    box(g, wood, 0, h / 2 + .08, 0, w, h - .1, d - .04, .012)
    box(g, M.darkwood, 0, h + .02, 0, w + .02, .035, d, .01)
    for (const s of [-1, 1]) box(g, M.brass, s * w * .18, h * .55, d / 2 + .005, .016, .12, .016, .004)
    legs(g, M.darkwood, w, d, .12, .018, .05)
  }
  T.sofa = (g, it) => {
    const { w, d } = it
    for (const s of [-1, 1]) for (const t of [-1, 1]) cyl(g, M.darkwood, s * (w / 2 - .1), .07, t * (d / 2 - .1), .02, .03, .14, 12)
    box(g, M.cream, 0, .24, .02, w - .14, .22, d - .12, .06)                    // 底座
    box(g, M.cream, 0, .58, -d / 2 + .11, w - .14, .5, .2, .07)                 // 靠背
    for (const s of [-1, 1]) box(g, M.cream, s * (w / 2 - .09), .5, .02, .18, .48, d - .06, .06) // 扶手
    const n = Math.max(2, Math.round((w - .4) / .95))
    const cw = (w - .36) / n
    for (let i = 0; i < n; i++) {
      const x = -(w - .36) / 2 + cw / 2 + i * cw
      box(g, M.linen, x, .43, .06, cw - .03, .15, d - .3, .06)                  // 坐垫
      const back = box(g, M.linen, x, .66, -d / 2 + .24, cw - .05, .34, .16, .06)
      back.rotation.x = -.12
      if (i === 1 || (n === 2 && i === 0)) box(g, M.sage, x + .12, .68, -d / 2 + .36, .38, .3, .12, .05).rotation.x = -.3
      if (i === 0 || (n === 2 && i === 1)) box(g, M.sand, x - .18, .7, -d / 2 + .36, .34, .26, .11, .05).rotation.x = -.34
    }
  }
  T.armchair = (g, it) => {
    const { w, d } = it
    for (const s of [-1, 1]) for (const t of [-1, 1]) cyl(g, M.darkwood, s * (w / 2 - .1), .1, t * (d / 2 - .1), .018, .028, .2, 12)
    box(g, M.grey, 0, .32, 0, w - .08, .2, d - .08, .06)
    box(g, M.grey, 0, .6, -d / 2 + .1, w - .1, .5, .17, .07)
    for (const s of [-1, 1]) box(g, M.grey, s * (w / 2 - .07), .5, 0, .14, .36, d - .1, .05)
    box(g, M.linen, 0, .46, .04, w - .24, .13, d - .28, .06)
  }
  T.ottoman = (g, it) => {
    box(g, M.cream, 0, .2, 0, it.w, .34, it.d, .09)
    legs(g, M.darkwood, it.w, it.d, .1, .018, .05)
  }
  T.coffee = (g, it) => {
    const { w, d, h } = it
    box(g, M.darkwood, 0, h - .022, 0, w, .045, d, .015)
    box(g, M.stone, .0, h + .012, 0, w - .12, .022, d - .12, .01)
    box(g, wood, 0, .16, 0, w - .14, .03, d - .14, .01)
    for (const s of [-1, 1]) for (const t of [-1, 1]) box(g, M.dark, s * (w / 2 - .05), .09, t * (d / 2 - .05), .03, .18, .03, .006)
  }
  T.side = (g, it) => {
    const { w, d, h } = it
    box(g, wood, 0, h - .02, 0, w, .04, d, .012)
    box(g, wood, 0, h * .56, 0, w - .06, h * .28, d - .06, .01)
    legs(g, M.darkwood, w, d, h - .04, .016, .04)
  }
  T.dtable = (g, it) => {
    const { w, d, h } = it
    box(g, wood, 0, h - .025, 0, w, .05, d, .014)
    for (const s of [-1, 1]) for (const t of [-1, 1]) box(g, M.darkwood, s * (w / 2 - .09), (h - .05) / 2, t * (d / 2 - .09), .07, h - .05, .07, .01)
    cyl(g, M.porcelain, 0, h + .07, 0, .1, .07, .14, 18)
    for (let i = 0; i < 3; i++) cyl(g, i % 2 ? M.leaf : M.sage, Math.cos(i * 2.1) * .07, h + .19, Math.sin(i * 2.1) * .07, .002, .05, .24, 8)
  }
  T.chair = (g, it) => {
    const { w, d, h } = it
    box(g, M.grey, 0, h * .53, 0, w, .06, d, .02)
    const bx = box(g, wood, 0, h * .78, d / 2 - .035, w, h * .36, .045, .015)
    bx.rotation.x = .08
    for (const s of [-1, 1]) for (const t of [-1, 1]) cyl(g, M.darkwood, s * (w / 2 - .035), (h * .53 - .03) / 2, t * (d / 2 - .04), .014, .02, h * .53 - .03, 10)
  }
  T.gchair = (g, it) => {
    const { w, d, h } = it
    for (let i = 0; i < 5; i++) {
      const a = i * Math.PI * 2 / 5
      const bar = box(g, M.dark, Math.sin(a) * .14, .03, Math.cos(a) * .14, .05, .035, .28, .012)
      bar.rotation.y = a
      cyl(g, M.dark, Math.sin(a) * .27, .025, Math.cos(a) * .27, .028, .028, .05, 10)
    }
    cyl(g, M.dark, 0, .23, 0, .028, .032, .36, 14)
    box(g, M.grey, 0, .45, 0, w, .09, d, .04)
    const back = box(g, M.grey, 0, h * .82, d / 2 - .06, w * .92, h * .44, .09, .04)
    back.rotation.x = .12
  }
  T.desk = (g, it) => {
    // 正面（坐人侧）为 -Z
    const { w, d, h } = it
    box(g, wood, 0, h - .022, 0, w, .045, d, .012)
    box(g, M.darkwood, 0, h - .07, d / 2 - .04, w - .16, .06, .05, .01)
    for (const s of [-1, 1]) {
      box(g, M.dark, s * (w / 2 - .05), (h - .045) / 2, 0, .05, h - .045, d - .1, .012)
    }
    box(g, M.dark, 0, .18, d / 2 - .12, w - .16, .04, .04, .01)
    // 抽屉柜
    const dw = .42
    box(g, wood, w / 2 - .3, (h - .045) / 2 + .02, .04, dw, h - .12, d - .14, .012)
    for (const y of [h * .32, h * .56, h * .8]) box(g, M.brass, w / 2 - .3, y, -d / 2 + .115, dw * .34, .018, .018, .005)
  }
  T.monitor = (g, it) => {
    // 屏幕朝 -Z，摆在 0.74m 高的电竞桌上
    const { w, h } = it, y0 = .74
    box(g, M.dark, 0, y0 + .07, .05, .22, .022, .16, .008)
    box(g, M.dark, 0, y0 + h * .42, .03, .05, h * .8, .035, .008)
    box(g, M.dark, 0, y0 + h * .62, .014, w, h * .58, .028, .008)
    box(g, M.screen, 0, y0 + h * .62, -.016, w - .03, h * .53, .004)
  }
  T.kbase = (g, it) => {
    const { w, d, h } = it
    box(g, M.dark, 0, .05, 0, w - .04, .1, d - .06)
    box(g, wood, 0, h / 2 + .05, 0, w, h - .08, d - .02, .008)
    doors(g, w, h - .12, d, .07, wood, M.steel, Math.max(2, Math.round(w / .5)))
    box(g, M.stone, 0, h + .04, 0, w + .01, .035, d + .03, .01)
  }
  T.kupper = (g, it) => {
    const { w, d, h } = it
    const y0 = 1.52
    box(g, wood, 0, y0 + h / 2, 0, w, h, d, .008)
    for (let i = 0; i < Math.max(2, Math.round(w / .5)); i++) {
      const n = Math.max(2, Math.round(w / .5)), fw = (w - .02) / n
      box(g, wood, -w / 2 + fw / 2 + i * fw, y0 + h / 2, d / 2 + .01, fw - .012, h - .02, .02, .004)
    }
  }
  T.ksink = (g, it) => {
    const { w, d } = it
    box(g, M.steel, 0, .915, 0, w, .014, d, .006)
    box(g, M.dark, 0, .921, 0, w - .08, .008, d - .08, .006)
    cyl(g, M.steel, w * .28, .96, 0, .014, .016, .09, 10)
    box(g, M.steel, w * .2, 1.0, 0, .14, .02, .022, .008)
  }
  T.stove = (g, it) => {
    const { w, d } = it
    box(g, M.screen, 0, .915, 0, w, .014, d, .008)
    for (const s of [-1, 1]) {
      disc(g, M.steel, 0, .924, s * d * .22, .11, .008)
      disc(g, M.dark, 0, .93, s * d * .22, .1, .008)
    }
  }
  T.fridge = (g, it) => {
    // 正面 -X
    const { w, d, h } = it
    box(g, M.appliance, 0, h / 2, 0, w, h, d, .03)
    box(g, M.dark, -w / 2 - .002, h * .62, 0, .01, .012, d - .04)
    for (const s of [-1, 1]) box(g, M.steel, -w / 2 - .022, h * .7, s * (d / 2 - .06), .022, .34, .028, .008)
    box(g, M.dark, 0, .02, 0, w - .04, .04, d - .04)
    box(g, M.steel, -w / 2 - .004, h * .3, 0, .008, .5, d - .06, .002)
  }
  T.laundry = (g, it) => {
    // 正面 -Z
    const { w, d, h } = it
    box(g, M.dark, 0, .05, 0, w - .04, .1, d - .06)
    box(g, wood, 0, h / 2 + .04, 0, w, h - .08, d - .02, .01)
    doors(g, w, h - .12, d, .06, wood, M.steel, Math.max(2, Math.round(w / .5)))
    box(g, M.stone, 0, h + .03, 0, w + .01, .035, d + .02, .01)
    // 洗衣池/台盆
    box(g, M.porcelain, w * .22, h + .055, 0, .5, .04, d * .66, .02)
    box(g, M.ceramic, w * .22, h + .06, 0, .42, .035, d * .54, .02)
    cyl(g, M.steel, w * .22, h + .12, -d * .3, .014, .016, .14, 10)
  }
  T.vanity = (g, it) => {
    if (room.kind === 'bath') {
      const { w, d, h } = it
      const y0 = .12
      box(g, M.dark, 0, .05, d * .05, w - .06, .1, d - .18)
      box(g, wood, 0, y0 + (h - y0) / 2 - .03, 0, w, h - y0 - .06, d - .02, .01)
      for (const s of [-1, 1]) box(g, M.steel, s * w * .22, h * .62, d / 2 + .01, .014, .16, .018, .005)
      box(g, M.stone, 0, h - .02, 0, w + .02, .04, d + .02, .012)
      box(g, M.ceramic, 0, h + .03, .02, w * .56, .09, d * .58, .03)
      box(g, M.porcelain, 0, h + .05, .02, w * .46, .06, d * .46, .03)
      cyl(g, M.steel, 0, h + .13, -d * .34, .013, .016, .16, 10)
      box(g, M.steel, 0, h + .19, -d * .2, .024, .024, d * .34, .008)
    } else if (room.kind === 'balcony') {
      // 阳台洗手台：白色柜体 + 石台面 + 圆盆
      const { w, d, h } = it
      box(g, wood, 0, h / 2, 0, w, h - .04, d, .012)
      box(g, M.stone, 0, h + .015, 0, w + .02, .035, d + .02, .01)
      const basin = new THREE.Mesh(new THREE.CylinderGeometry(d * .32, d * .24, .11, 24, 1, true), new THREE.MeshStandardMaterial({ color: 0xf7f3ed, roughness: .25, side: THREE.DoubleSide }))
      basin.position.set(0, h + .085, 0)
      g.add(basin)
      cyl(g, M.steel, 0, h + .13, -d * .3, .014, .016, .14, 10)
      box(g, M.steel, 0, h + .2, -d * .17, .026, .024, d * .3, .008)
      box(g, M.brass, 0, h * .56, d / 2 + .012, w * .3, .018, .018, .005)
    } else {
      // 梳妆台：薄台面 + 抽屉 + 镜位
      const { w, d, h } = it
      box(g, wood, 0, h - .025, 0, w, .05, d, .012)
      box(g, wood, 0, h - .13, 0, w - .08, .16, d - .06, .01)
      box(g, M.brass, 0, h - .13, d / 2 - .01, w * .3, .02, .018, .006)
      for (const s of [-1, 1]) box(g, M.darkwood, s * (w / 2 - .05), (h - .05) / 2, 0, .05, h - .05, d - .06, .012)
      const mir = box(g, M.steel, 0, h + .42, -d / 2 + .03, w * .62, .64, .03, .02)
      mir.rotation.x = -.06
      box(g, M.glass, 0, h + .42, -d / 2 + .048, w * .56, .58, .012, .01)
    }
  }
  T.mirror = (g, it) => {
    const { w, h } = it
    const y = 1.32
    box(g, M.darkwood, 0, y, 0, w, h, .03, .012)
    box(g, M.glass, 0, y, .018, w - .05, h - .05, .01, .008)
  }
  T.toilet = (g, it) => {
    // 正面 +X（水箱在 -X）
    const { w, d, h } = it
    const tank = box(g, M.porcelain, -w / 2 + .11, .58, 0, .2, .52, d * .9, .05)
    box(g, M.porcelain, -w / 2 + .27, .22, 0, w * .5, .3, d * .72, .12)
    const lid = cyl(g, M.porcelain, -w / 2 + .34, .4, 0, d * .4, d * .38, .05, 24)
    lid.scale.x = 1.18
    box(g, M.porcelain, -w / 2 + .28, .42, 0, w * .52, .035, d * .78, .13)
    box(g, M.steel, -w / 2 + .08, .72, 0, .03, .02, .08, .006)
    box(g, M.ceramic, -w / 2 + .3, .05, 0, w * .5, .1, d * .6, .03)
  }
  T.shower = (g, it) => {
    const { w, d, h } = it
    box(g, M.ceramic, 0, .035, 0, w, .07, d, .02)
    box(g, M.porcelain, 0, .075, 0, w - .12, .02, d - .16, .01)
    const gh = Math.min(h, 2.02)
    // 玻璃在 -Z 与 -X 两侧，+X/-Z 角做立杆花洒
    box(g, M.glass, 0, gh / 2 + .07, -d / 2 + .02, w, gh, .014)
    box(g, M.glass, w / 2 - .02, gh / 2 + .07, 0, .014, gh, d - .04)
    for (const x of [-w / 2 + .02, w / 2 - .02]) box(g, M.dark, x, gh / 2 + .07, -d / 2 + .025, .028, gh, .024, .006)
    box(g, M.dark, 0, gh + .07, -d / 2 + .025, w, .03, .03, .008)
    box(g, M.dark, w / 2 - .025, gh / 2 + .07, 0, .024, gh, .028, .006)
    cyl(g, M.steel, w / 2 - .09, 1.0, d / 2 - .1, .02, .02, 1.9, 10)
    box(g, M.steel, w / 2 - .22, 1.94, d / 2 - .1, .28, .02, .2, .01)
    cyl(g, M.steel, w / 2 - .09, 1.08, d / 2 - .16, .035, .035, .06, 14)
    disc(g, M.steel, 0, .086, -d / 2 + .3, .04, .008)
  }
  T.bench = (g, it) => {
    const { w, d, h } = it
    for (const s of [-1, 1]) box(g, wood, s * (w / 2 - .08), (h - .06) / 2, 0, .06, h - .06, d - .08, .012)
    box(g, wood, 0, h - .03, 0, w, .05, d, .012)
    box(g, M.grey, 0, h + .03, 0, w - .08, .07, d - .05, .025)
  }
  T.rail = (g, it) => {
    // 阳台晾衣架：两侧 A 形立架 + 两道横杆
    const { w, d, h } = it
    for (const s of [-1, 1]) {
      const x = s * (w / 2 - .03)
      box(g, M.dark, x, h / 2, 0, .035, h, .04, .012)
      box(g, M.dark, x, .025, 0, .045, .05, d, .014)
      const brace = box(g, M.dark, x, h * .3, 0, .03, .03, d * 1.1, .008)
      brace.rotation.x = .5
    }
    for (const y of [h - .02, h * .62]) cyl(g, M.dark, 0, y, 0, .02, .02, w, 12).rotation.z = Math.PI / 2
    for (const s of [-1, 1]) box(g, M.dark, s * w * .22, h / 2, 0, .03, h, .03, .01)
  }
  T.washer = (g, it) => {
    // 正面 -X
    const { w, d, h } = it
    box(g, M.appliance, 0, h / 2, 0, w, h, d, .035)
    const door = cyl(g, M.steel, -w / 2 - .004, h * .46, 0, .2, .2, .03, 28)
    door.rotation.z = Math.PI / 2
    const glass = cyl(g, M.glass, -w / 2 - .02, h * .46, 0, .15, .15, .012, 24)
    glass.rotation.z = Math.PI / 2
    box(g, M.dark, -w / 2 - .004, h * .84, 0, .012, .07, d * .8, .004)
    box(g, M.dark, -w / 2 - .012, h * .9, 0, .012, .026, d * .5, .004)
  }
  T.floorlamp = (g) => {
    disc(g, M.dark, 0, .015, 0, .13, .03)
    cyl(g, M.dark, 0, .82, 0, .015, .018, 1.6, 12)
    const shade = new THREE.Mesh(new THREE.CylinderGeometry(.14, .2, .28, 22, 1, true), new THREE.MeshStandardMaterial({ color: 0xf6ecd9, roughness: .92, side: THREE.DoubleSide }))
    shade.position.y = 1.6
    shade.castShadow = true
    g.add(shade)
  }
  T.plant = (g, it) => plant(g, 0, 0, it.w || .5)
  T.rug = (g, it) => {
    const { w, d } = it
    if (w > 0 && d > 0) box(g, M.rug, 0, .012, 0, w, .022, d, .008)
  }
  T.carpet = T.rug
  T.stool = (g, it) => {
    const { w, h } = it
    cyl(g, M.cream, 0, h - .04, 0, w / 2, w / 2 - .02, .08, 20)
    for (const s of [-1, 1]) for (const t of [-1, 1]) cyl(g, M.darkwood, s * w * .3, (h - .08) / 2, t * w * .3, .014, .018, h - .08, 10)
  }

  const g = new THREE.Group()
  g.name = 'layout'
  items.forEach((it, index) => {
    const build = T[it.t]
    const plan = it.model
      ? placementFor(it.t, it, room.kind, it.model, assetMeta)
      : pickLoong(it.t, it, room.kind, assetMeta)
    if (!build && !plan) return
    const item = new THREE.Group()
    item.position.set(it.x, 0, it.z)
    item.rotation.y = (plan ? plan.k : (it.t === 'chair' ? -1 : 1)) * (it.r || 0) * DEG
    item.userData.furniture = it.t
    item.userData.itemIndex = index
    item.userData.roomId = room.id
    g.add(item)
    if (build) build(item, it)
    if (plan) attachModel(item, it, plan)
  })
  group.add(g)
  return g
}

// 给场景做开合切换：0 全关 / 1 全开
export function setItemOpen(item, open) {
  const controls = item.userData.motions
  if (!controls || !controls.length) return false
  const target = open ? 1 : 0
  for (const c of controls) { try { c.set(target) } catch {} }
  item.userData.open = open
  return true
}

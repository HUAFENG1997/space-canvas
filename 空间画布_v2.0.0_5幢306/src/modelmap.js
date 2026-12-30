// 家具类型 → loong 白模（可开合）映射表：朝向修正、贴合方式、候选型号。
// fix：模型相对家具语义正面（+Z）的额外 yaw 修正（度）；k：4179 数据里 r 的旋转方向系数（餐椅取反）；
// mode：stretch 水平贴满家具盒 / height 按高度等比 / natural 原尺寸；y：离地高度（台面小件）。
// 没有模型的类型（中枢点小件）由 layout.js 用程序几何兜底，等 3D 里有对应件再补。
export const TYPE_LABEL = {
  bed: '床', nightstand: '床头柜', tablelamp: '台灯', wardrobe: '衣柜', cabinet: '储物柜',
  shoe: '鞋柜', sideboard: '餐边柜', sofa: '沙发', armchair: '扶手椅', ottoman: '脚凳',
  coffee: '茶几', side: '边几', dtable: '餐桌', chair: '餐椅', gchair: '电竞椅',
  desk: '书桌', monitor: '显示器', kbase: '地柜', kupper: '吊柜', ksink: '水槽',
  stove: '灶具', fridge: '冰箱', laundry: '洗衣台', vanity: '洗手台/梳妆台', mirror: '镜子',
  toilet: '马桶', shower: '淋浴间', bench: '换鞋凳', rail: '晾衣架', washer: '洗衣机',
  floorlamp: '落地灯', plant: '绿植', rug: '地毯', carpet: '地毯', stool: '圆凳'
}

export const SPEC = {
  bed:        { fix: -90, mode: 'stretch', ids: ['bed-1800', 'bed-1500', 'bed-2000'] },
  nightstand: { fix: 0, mode: 'stretch', ids: ['bedside'] },
  tablelamp:  { fix: 0, mode: 'natural', y: 0.49, ids: ['table-lamp', 'life-moon', 'life-mushroom'] },
  wardrobe:   { fix: 0, mode: 'stretch', ids: ['court-wardrobe', 'home-hinged', 'home-sliding', 'storage-wardrobe'] },
  cabinet:    { fix: 0, mode: 'stretch', ids: ['court-wardrobe', 'home-hinged', 'home-sliding', 'storage-wardrobe'] },
  shoe:       { fix: 0, mode: 'stretch', ids: ['home-flip', 'home-shoe', 'home-bench', 'entry-bench-1000'] },
  sideboard:  { fix: 90, mode: 'stretch', ids: ['storage-sideboard', 'home-sideboard', 'design-buffet', 'line-float', 'design-low'] },
  sofa:       { fix: 0, mode: 'stretch', ids: ['sofa-four', 'sofa-triple', 'sofa-double', 'sectional-chaise-left'] },
  armchair:   { fix: 0, mode: 'stretch', ids: ['lounge', 'form-hearth', 'armchair', 'form-sand', 'form-ribbon'] },
  ottoman:    { fix: 0, mode: 'stretch', ids: ['bed-bench-1200', 'bed-bench-1500', 'form-spool'] },
  coffee:     { fix: 90, mode: 'stretch', ids: ['organic', 'nesting', 'form-terrace', 'form-vault', 'form-crescent'] },
  side:       { fix: 0, mode: 'stretch', ids: ['side-table', 'form-orbit', 'form-flute', 'form-lens', 'form-nest'] },
  dtable:     { fix: 0, mode: 'stretch', ids: ['dining-round-1500', 'dining-round-1200', 'dining-round-1800', 'court-banquet', 'form-halo'] },
  chair:      { fix: 180, k: -1, mode: 'stretch', ids: ['dining-chair', 'spindle-chair', 'form-arch', 'form-float', 'form-sheet'] },
  gchair:     { fix: 180, mode: 'stretch', ids: ['office-chair', 'form-pivot'] },
  desk:       { fix: 180, mode: 'stretch', ids: ['desk-1800', 'desk-1500', 'desk-1200', 'form-inlet'] },
  kbase:      { fix: 0, mode: 'stretch', ids: ['kitchen-base', 'kitchen-drawers', 'kitchen-worktop', 'kitchen-sink', 'kitchen-hob'] },
  fridge:     { fix: -90, mode: 'stretch', ids: ['fridge', 'mini-fridge'] },
  laundry:    { fix: 180, mode: 'stretch', ids: ['utility-sink', 'laundry'] },
  washer:     { fix: 0, mode: 'stretch', ids: ['laundry'] },
  toilet:     { fix: 90, mode: 'stretch', ids: ['toilet', 'wall-wc'] },
  shower:     { fix: 0, mode: 'panel', ids: ['screen-1400', 'screen-1000', 'screen-1800'] },
  bench:      { fix: 0, mode: 'stretch', ids: ['entry-bench-1000', 'form-bridge', 'form-perch', 'entry-bench-1200'] },
  rail:       { fix: 0, mode: 'stretch', ids: ['utility-drying'] },
  floorlamp:  { fix: 0, mode: 'height', ids: ['floor-lamp', 'life-bridge', 'life-reach'] },
  plant:      { fix: 0, mode: 'height', ids: ['tree', 'life-fern', 'life-olive', 'life-garden'] },
  rug:        { fix: 0, mode: 'stretch', ids: ['rug-2400', 'rug-2000', 'rug-1600'] },
  carpet:     { fix: 0, mode: 'stretch', ids: ['rug-2000', 'rug-2400', 'rug-1600'] },
  stool:      { fix: 0, mode: 'stretch', ids: ['form-trivet', 'stool', 'form-spool', 'form-fold'] }
}

// 洗手台/梳妆台按房间类型分开选：主卧是带镜梳妆台，卫浴/阳台是浴室柜
const VANITY = {
  sleep: { fix: 0, mode: 'stretch', ids: ['vanity-1000', 'vanity-1200', 'court-dresser'] },
  default: { fix: 0, mode: 'stretch', ids: ['basin-cabinet-800', 'bath-vanity', 'bath-doors', 'bath-washstand', 'basin-cabinet-1200'] }
}

function dist(meta, item, fix, mode) {
  const { sx, sy, sz } = fit(
    { x: meta.w, y: meta.h, z: meta.d }, item, fix, mode)
  if (mode === 'natural') return Math.abs(Math.log(Math.max(.05, item.h) / Math.max(.05, meta.h)))
  return Math.abs(Math.log(sx)) + Math.abs(Math.log(sz)) + 0.6 * Math.abs(Math.log(sy))
}
function fit(size, item, fix, mode) {
  const rotated = Math.abs(fix) % 180 === 90
  const w = Math.max(.05, item.w || .5), d = Math.max(.05, item.d || .5), h = Math.max(.02, item.h || .5)
  if (mode === 'natural') return { sx: 1, sy: 1, sz: 1 }
  if (mode === 'height') { const s = Math.min(2.5, Math.max(.3, h / Math.max(.05, size.y))); return { sx: s, sy: s, sz: s } }
  if (mode === 'panel') {
    const sx = (rotated ? d : w) / Math.max(.02, size.x)
    return { sx, sy: Math.min(2.5, Math.max(.3, h / Math.max(.05, size.y))), sz: sx }
  }
  const sx = (rotated ? d : w) / Math.max(.02, size.x)
  const sz = (rotated ? w : d) / Math.max(.02, size.z)
  const sy = Math.min(1.25, Math.max(.45, Math.min(sx, sz)))
  return { sx, sy, sz }
}

// 返回 { ref, fix, k, mode, y }；lookup(ref) -> meta{dims} 或 null
export function pickLoong(type, item, roomKind, lookup) {
  const spec = type === 'vanity' ? (VANITY[roomKind] || VANITY.default) : SPEC[type]
  if (!spec) return null
  let best = null
  for (const id of spec.ids) {
    const meta = lookup('loong:' + id)
    if (!meta) continue
    const score = dist(meta, item, spec.fix || 0, spec.mode)
    if (!best || score < best.score) best = { id, score }
  }
  if (!best) return null
  return { ref: 'loong:' + best.id, fix: spec.fix || 0, k: spec.k || 1, mode: spec.mode, y: spec.y || 0 }
}

// 编辑模式换模型时：给定类型与素材元数据，给出朝向/贴合参数（保持该类型的语义正面）
export function placementFor(type, item, roomKind, ref, lookup) {
  const meta = lookup(ref)
  if (!meta) return null
  const spec = (type === 'vanity' ? (VANITY[roomKind] || VANITY.default) : SPEC[type]) || { fix: 0, mode: 'stretch' }
  // 允许按素材自身长宽比自动多转 90°，减少拉伸
  let fix = spec.fix || 0
  const mode = spec.mode === 'natural' || spec.mode === 'height' ? 'stretch' : (spec.mode || 'stretch')
  if (mode === 'stretch') {
    const flat = (f) => { const r = Math.abs(f) % 180 === 90; return Math.abs(Math.log((r ? item.d : item.w) / meta.w)) + Math.abs(Math.log((r ? item.w : item.d) / meta.d)) }
    if (flat(fix + 90) + 0.15 < flat(fix)) fix += 90
  }
  return { ref, fix, k: spec.k || 1, mode, y: spec.y || 0 }
}

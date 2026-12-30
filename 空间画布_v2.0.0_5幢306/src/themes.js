// 整屋主题：6 套「材质套系」= 墙漆/地面/木饰面（走材质库 lib-* 或项目材质 id）+ 家具材质槽色板。
// 家具白模（loong）无 UV，按类别与 GLB 材质名映射到槽位后整件上色（见 layout.js slotFor）。
// 智能配色的「先问偏好再推荐」也在这里：recommendTheme(answers) 给 1 套 + 理由，themeOrder(answers) 给排序（换一套时用）。
// 纯数据 + 纯函数，不依赖 three，可直接在 node 测试。

export const DEFAULT_THEME = 'cream'

// 材质槽的物理参数（粗糙度/金属度）；颜色来自每套主题的 slots。
export const SLOT_SPEC = {
  fabric:    { rough: .93, metal: 0 },
  rug:       { rough: .97, metal: 0 },
  wood:      { rough: .66, metal: 0 },
  woodDark:  { rough: .68, metal: 0 },
  lacquer:   { rough: .55, metal: 0 },
  metal:     { rough: .34, metal: .72 },
  steel:     { rough: .28, metal: .8 },
  dark:      { rough: .5, metal: .3 },
  ceramic:   { rough: .32, metal: 0 },
  appliance: { rough: .42, metal: .04 },
  leaf:      { rough: .82, metal: 0 },
  glass:     { rough: .06, metal: 0, transparent: true, opacity: .28, depthWrite: false }
}

// 材质槽中文名（面板里展示色卡用）
export const SLOT_NAME = {
  fabric: '布艺', wood: '木作', lacquer: '烤漆', metal: '金属', ceramic: '陶瓷石材', rug: '地毯', glass: '玻璃'
}

export const THEMES = [
  {
    id: 'cream', name: '奶油原木', en: 'Cream & Oak', feel: '奶油', light: 'bright', wood: 'light',
    tagline: '暖白墙 + 浅橡木 + 米白布艺 + 黄铜点缀',
    reason: '暖调的奶油墙打底，浅橡木家具配米白布艺，整体明亮柔和，最不容易翻车。',
    finishes: { wall: 'lib-paint-jotun-1519-wall', floor: 'floor-oak', wood: 'wood-oak' },
    slots: {
      fabric: '#e8decd', fabricAlt: '#d9c8ae', linen: '#efe7d9', neutral: '#b9ad9b', accent: '#9aa88c',
      rug: '#d8cdb8', wood: '#c9a374', woodDark: '#7d5f40', lacquer: '#f1e9da', dark: '#2f2c29',
      steel: '#a8a49c', metal: '#3b3733', brass: '#b08b55', ceramic: '#e9e2d6', porcelain: '#f6f2ea', appliance: '#eeece6',
      screen: '#15191c', leaf: '#5f7a52', pot: '#c7b79c', glass: '#d7e4e2'
    }
  },
  {
    id: 'japanese', name: '日式原木', en: 'Japandi Oak', feel: '日式', light: 'bright', wood: 'light',
    tagline: '障子暖白 + 暖棕木地板 + 亚麻布艺 + 苔绿点缀',
    reason: '低饱和的暖白配原木和亚麻，线条干净，安静又有生活气。',
    finishes: { wall: 'lib-paint-sw-7042-wall', floor: 'lib-scan-wood_floor-floor', wood: 'lib-scan-oak_veneer_01-wood' },
    slots: {
      fabric: '#d8d2c2', fabricAlt: '#c2b49b', linen: '#e4ddcd', neutral: '#9b9483', accent: '#7f8c6d',
      rug: '#c9bda4', wood: '#c49a66', woodDark: '#6a4e33', lacquer: '#ece5d6', dark: '#2b2825',
      steel: '#9c9890', metal: '#38322b', brass: '#a8814f', ceramic: '#e6dfd1', porcelain: '#f4efe5', appliance: '#e9e7e0',
      screen: '#141514', leaf: '#4f6b45', pot: '#b9a68a', glass: '#d3e0dd'
    }
  },
  {
    id: 'nordic', name: '北欧浅色', en: 'Nordic White', feel: '北欧', light: 'bright', wood: 'light',
    tagline: '柔和米白 + 浅橡木 + 哑光白柜 + 雾青灰蓝点缀',
    reason: '白墙浅木打底，灰蓝与雾青做点缀，空间显大、显得干净利落。',
    finishes: { wall: 'lib-paint-sw-7008-wall', floor: 'floor-oak', wood: 'wood-white' },
    slots: {
      fabric: '#eef0ee', fabricAlt: '#d7d9d6', linen: '#f4f5f3', neutral: '#a9b1b4', accent: '#8ea6a8',
      rug: '#d9d7cf', wood: '#d8c2a2', woodDark: '#8a6f50', lacquer: '#f6f6f3', dark: '#2d3033',
      steel: '#b4b7b9', metal: '#3f4448', brass: '#b9ae95', ceramic: '#eef0ef', porcelain: '#f8faf9', appliance: '#f1f2f2',
      screen: '#131619', leaf: '#5d7d62', pot: '#d2cabf', glass: '#d9e7ec'
    }
  },
  {
    id: 'modern', name: '现代深色', en: 'Modern Slate', feel: '现代', light: 'deep', wood: 'dark',
    tagline: '暖石灰墙 + 暖灰石纹地 + 哑光黑柜 + 深灰绒布',
    reason: '灰调墙面配哑光黑与深灰绒布，黄铜只做小面积点缀，沉稳有质感。',
    finishes: { wall: 'lib-paint-jotun-1973-wall', floor: 'lib-finish-warm-floor', wood: 'lib-board-ink-wood' },
    slots: {
      fabric: '#59616a', fabricAlt: '#7a838c', linen: '#8c949c', neutral: '#4f555a', accent: '#b08b55',
      rug: '#565a5e', wood: '#6b5138', woodDark: '#3c2f24', lacquer: '#2f3337', dark: '#1e2124',
      steel: '#9ea3a8', metal: '#23272b', brass: '#b89155', ceramic: '#d9d5cc', porcelain: '#ecebe7', appliance: '#3a3f44',
      screen: '#0e1113', leaf: '#4c6a4e', pot: '#6d6a64', glass: '#aebfc6'
    }
  },
  {
    id: 'walnut', name: '中古胡桃', en: 'Mid-century Walnut', feel: '复古', light: 'deep', wood: 'dark',
    tagline: '奶咖白墙 + 胡桃木地板 + 焦糖布艺 + 墨绿芥末黄',
    reason: '胡桃木搭配焦糖色与墨绿，复古但不老气，适合喜欢点颜色的人。',
    finishes: { wall: 'lib-paint-bm-oc-45-wall', floor: 'floor-walnut', wood: 'lib-scan-american_walnut_veneer-wood' },
    slots: {
      fabric: '#b9875f', fabricAlt: '#d3a97e', linen: '#e2d3bb', neutral: '#6e6257', accent: '#5f7a62',
      rug: '#8a6a4c', wood: '#7a5438', woodDark: '#4b3324', lacquer: '#e8d9c3', dark: '#2a231d',
      steel: '#a59a89', metal: '#3a2e25', brass: '#b8894e', ceramic: '#e3d5be', porcelain: '#f1e9db', appliance: '#e4decf',
      screen: '#14110f', leaf: '#5c6f4a', pot: '#b4815a', glass: '#d6dccf'
    }
  },
  {
    id: 'wabi', name: '侘寂', en: 'Wabi-Sabi', feel: '侘寂', light: 'mid', wood: 'mid',
    tagline: '淡雾灰墙 + 暖白洞石地 + 石灰褐木 + 陶土色',
    reason: '灰米与陶土做主调，粗亚麻和风化木都很低调，适合想要安静氛围的人。',
    finishes: { wall: 'lib-paint-sw-9166-wall', floor: 'lib-finish-cream-floor', wood: 'lib-board-rock-wood' },
    slots: {
      fabric: '#cfc6b4', fabricAlt: '#b5a892', linen: '#ddd5c4', neutral: '#8e8679', accent: '#a47b5f',
      rug: '#c2b6a1', wood: '#a58f76', woodDark: '#6f5d4a', lacquer: '#d9d1c2', dark: '#3a352f',
      steel: '#9a948a', metal: '#4a423a', brass: '#a58a63', ceramic: '#ded6c7', porcelain: '#efebe2', appliance: '#e3ded4',
      screen: '#181513', leaf: '#6a7358', pot: '#b09b84', glass: '#d3d8d1'
    }
  }
]

export const THEME_MAP = new Map(THEMES.map(t => [t.id, t]))

export function themeById(id) {
  return THEME_MAP.get(id) || THEME_MAP.get(DEFAULT_THEME)
}

// 问答选项（面板与推荐共用）
export const QUESTIONS = [
  {
    key: 'feel', title: '想要什么感觉？',
    options: [
      ['cream', '温柔奶油', '明亮、柔软、不挑家具'],
      ['japandi', '日式自然', '原木 + 亚麻，干净安静'],
      ['nordic', '北欧明亮', '白墙浅木，空间显大'],
      ['modern', '现代利落', '灰调 + 黑色，沉稳有质感'],
      ['midcentury', '复古中古', '胡桃木 + 焦糖色，有温度'],
      ['wabi', '安静侘寂', '灰米 + 陶土，粗粝不张扬'],
      ['unsure', '说不好', '按下面两题帮我挑']
    ]
  },
  {
    key: 'light', title: '整体想要多亮？',
    options: [['bright', '明亮通透', '浅墙、浅木、浅布艺'], ['mid', '适中', '有深有浅更耐看'], ['deep', '沉稳偏深', '深色家具、深木色']]
  },
  {
    key: 'wood', title: '木色偏好？',
    options: [['light', '浅木色', '原木、浅橡木'], ['mid', '中等木色', '橡木、柚木'], ['dark', '深木色', '胡桃、黑橡'], ['none', '不要木色', '白柜、烤漆、岩板']]
  }
]

const FEEL = { cream: 'cream', japandi: 'japanese', nordic: 'nordic', modern: 'modern', midcentury: 'walnut', wabi: 'wabi' }
const LABEL = { bright: '明亮通透', mid: '适中', deep: '沉稳偏深', light: '浅木色', dark: '深木色', none: '不要木色' }

function score(answers) {
  const s = { cream: 0, japanese: 0, nordic: 0, modern: 0, walnut: 0, wabi: 0 }
  const { light, wood } = answers || {}
  if (light === 'bright') Object.assign(s, { cream: s.cream + 2, nordic: s.nordic + 3, japanese: s.japanese + 2, wabi: s.wabi + 1 })
  if (light === 'mid') Object.assign(s, { japanese: s.japanese + 2, cream: s.cream + 1, wabi: s.wabi + 1, modern: s.modern + 1 })
  if (light === 'deep') Object.assign(s, { modern: s.modern + 3, walnut: s.walnut + 2, wabi: s.wabi + 1 })
  if (wood === 'light') Object.assign(s, { japanese: s.japanese + 3, cream: s.cream + 2, nordic: s.nordic + 2 })
  if (wood === 'mid') Object.assign(s, { cream: s.cream + 2, wabi: s.wabi + 2, walnut: s.walnut + 1 })
  if (wood === 'dark') Object.assign(s, { walnut: s.walnut + 3, modern: s.modern + 2, wabi: s.wabi + 1 })
  if (wood === 'none') Object.assign(s, { nordic: s.nordic + 3, modern: s.modern + 2 })
  return s
}

// 排序：指定了 feel（非 unsure）时它排第一；其余按 light+wood 打分降序，同分按 THEMES 顺序。
export function themeOrder(answers = {}) {
  const s = score(answers)
  const picked = FEEL[answers.feel]
  const rank = id => (id === picked ? 100 : 0) + (s[id] || 0)
  return THEMES.slice().sort((a, b) => rank(b.id) - rank(a.id))
}

export function recommendTheme(answers = {}) {
  const order = themeOrder(answers)
  const theme = order[0]
  return { theme, alternatives: order.slice(1), reason: reasonsFor(theme, answers) }
}

export function reasonFor(theme, answers = {}) {
  return reasonsFor(theme, answers)
}

function reasonsFor(theme, answers) {
  const bits = []
  const feel = QUESTIONS[0].options.find(([k]) => k === answers.feel)?.[1]
  if (feel && answers.feel !== 'unsure') bits.push('你选了「' + feel + '」')
  if (answers.light) bits.push(LABEL[answers.light])
  if (answers.wood) bits.push(LABEL[answers.wood])
  const head = bits.length ? bits.join(' · ') + '，' : ''
  return head + '推荐「' + theme.name + '」：' + theme.reason
}

// 每个房间的材质映射：湿区（卫生间/厨房/阳台）保留瓷砖，其余跟随主题。
export function themeFinishes(theme, rooms = []) {
  const out = {}
  for (const r of rooms || []) {
    const kind = r.kind || ''
    let floor = theme.finishes.floor, wall = theme.finishes.wall, wood = theme.finishes.wood
    if (kind === 'bath') { floor = 'floor-tile-bath'; wall = 'wall-tile'; wood = 'wood-white' }
    else if (kind === 'kitchen') { floor = 'floor-tile-warm' }
    else if (kind === 'balcony') { floor = 'floor-balcony' }
    out[r.id] = { floor, wall, wood }
  }
  return out
}

// 私有 project.json 的自定义材质 ID 在官方合成示例或其他自建项目中可能不存在；
// 缺失时回退到公共材质库（lib-*）等价材质。私有 ID 存在时原样保留，不改变私有项目表现。
const MATERIAL_FALLBACKS = {
  'floor-oak': 'lib-scan-wood_floor-floor',
  'floor-walnut': 'lib-finish-plank-floor',
  'floor-tile-warm': 'lib-scan-interior_tiles-floor',
  'floor-tile-bath': 'lib-scan-interior_tiles-floor',
  'floor-balcony': 'lib-scan-terrazzo_tiles-floor',
  'wall-paint': 'lib-paint-jotun-1519-wall',
  'wall-warm': 'lib-finish-warm-wall',
  'wall-grey': 'lib-finish-silver-wall',
  'wall-tile': 'lib-scan-interior_tiles-wall',
  'wood-oak': 'lib-scan-oak_veneer_01-wood',
  'wood-white': 'lib-board-crystal-wood'
}
export function resolveThemeMaterials(map, materialIds) {
  const has = materialIds instanceof Set ? id => materialIds.has(id) : id => !!materialIds?.includes?.(id)
  const out = {}
  for (const [roomId, m] of Object.entries(map || {})) {
    out[roomId] = {}
    for (const [k, id] of Object.entries(m)) {
      if (has(id)) out[roomId][k] = id
      else if (MATERIAL_FALLBACKS[id] && has(MATERIAL_FALLBACKS[id])) out[roomId][k] = MATERIAL_FALLBACKS[id]
      else out[roomId][k] = id
    }
  }
  return out
}

// 家具类别 + GLB 材质名 → 材质槽。
// 实测 loong 264 件：224 单材质、36 双材质、4 三材质；材质名只有 7 种（Plaster / Glass / Porcelain / Matte plaster / Chalk linen / Ivory boucle / Warm plaster）。
const TYPE_SLOT = {
  sofa: 'fabric', armchair: 'fabric', ottoman: 'fabric', bed: 'fabric', chair: 'fabric',
  gchair: 'fabric', bench: 'fabric', stool: 'fabric', rug: 'rug', carpet: 'rug',
  wardrobe: 'wood', cabinet: 'wood', shoe: 'wood', sideboard: 'wood', nightstand: 'wood',
  kbase: 'wood', kupper: 'wood', laundry: 'wood', desk: 'wood', dtable: 'wood',
  coffee: 'wood', side: 'wood', vanity: 'wood',
  fridge: 'appliance', washer: 'appliance',
  monitor: 'dark', stove: 'dark', rail: 'dark',
  ksink: 'steel', floorlamp: 'metal', tablelamp: 'metal', mirror: 'metal',
  toilet: 'ceramic', shower: 'ceramic', plant: 'leaf'
}

export function slotFor(type, materialName) {
  const n = String(materialName || '').toLowerCase()
  if (n.includes('glass')) return 'glass'
  if (n.includes('porcelain') || n.includes('ceramic')) return 'ceramic'
  if (/linen|boucle|fabric|velvet|wool|leather|cloth/.test(n)) return 'fabric'
  if (/metal|steel|iron|brass|bronze/.test(n)) return 'metal'
  if (/wood|oak|walnut|timber/.test(n)) return 'wood'
  return TYPE_SLOT[type] || 'lacquer'
}

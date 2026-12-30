import test from 'node:test'
import assert from 'node:assert/strict'
import { THEMES, DEFAULT_THEME, SLOT_SPEC, SLOT_NAME, themeById, themeFinishes, themeOrder, recommendTheme, reasonFor, resolveThemeMaterials, slotFor, QUESTIONS } from '../src/themes.js'
import { buildCatalog } from '../src/catalog.js'
import { loadProject } from '../server.mjs'

const { project } = await loadProject({})
const catalog = buildCatalog(project)
const materialIds = new Set(catalog.materials.map(m => m.id))
const hex = /^#[0-9a-f]{6}$/i

test('6 套主题齐全、色板与材质引用有效', () => {
  assert.equal(THEMES.length, 6)
  assert.equal(new Set(THEMES.map(t => t.id)).size, 6)
  assert.ok(themeById(DEFAULT_THEME))
  assert.equal(themeById('nope').id, DEFAULT_THEME)
  for (const t of THEMES) {
    assert.ok(t.name && t.tagline && t.reason && t.en)
    for (const key of ['wall', 'floor', 'wood']) {
      const resolved = resolveThemeMaterials({ r: { [key]: t.finishes[key] } }, materialIds).r[key]
      assert.ok(materialIds.has(resolved), `${t.id} finishes.${key}=${t.finishes[key]} 解析后仍不在材质目录`)
      if (materialIds.has(t.finishes[key])) assert.equal(resolved, t.finishes[key])
    }
    for (const slot of Object.keys(SLOT_SPEC)) assert.match(t.slots[slot], hex, `${t.id} slots.${slot}`)
    for (const slot of ['fabricAlt', 'linen', 'neutral', 'accent', 'woodDark', 'lacquer', 'dark', 'steel', 'metal', 'brass', 'porcelain', 'appliance', 'screen', 'leaf', 'pot']) {
      assert.match(t.slots[slot], hex, `${t.id} slots.${slot}`)
    }
    assert.equal(Object.keys(t.slots).length, 20)
  }
  assert.ok(Object.keys(SLOT_NAME).length >= 6)
})

test('themeFinishes：湿区保留瓷砖，其他房间跟随主题', () => {
  const theme = themeById('walnut')
  const rooms = [
    { id: 'living', kind: 'lounge' }, { id: 'bath', kind: 'bath' }, { id: 'kitchen', kind: 'kitchen' },
    { id: 'balcony', kind: 'balcony' }, { id: 'bedroom', kind: 'sleep' }, { id: 'hall', kind: 'empty' }
  ]
  const out = themeFinishes(theme, rooms)
  assert.deepEqual(out.living, { floor: theme.finishes.floor, wall: theme.finishes.wall, wood: theme.finishes.wood })
  assert.deepEqual(out.bath, { floor: 'floor-tile-bath', wall: 'wall-tile', wood: 'wood-white' })
  assert.deepEqual(out.kitchen, { floor: 'floor-tile-warm', wall: theme.finishes.wall, wood: theme.finishes.wood })
  assert.deepEqual(out.balcony, { floor: 'floor-balcony', wall: theme.finishes.wall, wood: theme.finishes.wood })
  assert.deepEqual(out.bedroom, out.living)
  assert.deepEqual(out.hall, out.living)
  const resolved = resolveThemeMaterials(out, materialIds)
  for (const id of Object.values(resolved).flatMap(r => Object.values(r))) assert.ok(materialIds.has(id), id)
})

test('推荐：指定风格直接命中；说不好时按明暗+木色打分', () => {
  const direct = { cream: 'cream', japandi: 'japanese', nordic: 'nordic', modern: 'modern', midcentury: 'walnut', wabi: 'wabi' }
  for (const [feel, id] of Object.entries(direct)) {
    const r = recommendTheme({ feel, light: 'deep', wood: 'dark' })
    assert.equal(r.theme.id, id)
    assert.equal(r.alternatives.length, 5)
    assert.ok(r.reason.includes(r.theme.name))
  }
  assert.equal(recommendTheme({ feel: 'unsure', light: 'bright', wood: 'none' }).theme.id, 'nordic')
  assert.equal(recommendTheme({ feel: 'unsure', light: 'bright', wood: 'light' }).theme.id, 'japanese')
  assert.equal(recommendTheme({ feel: 'unsure', light: 'mid', wood: 'mid' }).theme.id, 'cream')
  assert.equal(recommendTheme({ feel: 'unsure', light: 'deep', wood: 'dark' }).theme.id, 'modern')
  assert.equal(recommendTheme({}).theme.id, 'cream')
  const order = themeOrder({ feel: 'wabi', light: 'bright', wood: 'light' })
  assert.equal(order.length, 6)
  assert.equal(order[0].id, 'wabi')
  assert.notEqual(order[1].id, 'wabi')
  assert.ok(reasonFor(themeById('nordic'), { light: 'bright', wood: 'none' }).includes('「北欧浅色」'))
})

test('slotFor：GLB 材质名优先，再由家具类别补位', () => {
  assert.equal(slotFor('sofa', 'Plaster'), 'fabric')
  assert.equal(slotFor('wardrobe', 'Plaster'), 'wood')
  assert.equal(slotFor('sofa', 'Glass'), 'glass')
  assert.equal(slotFor('wardrobe', 'Glass'), 'glass')
  assert.equal(slotFor('bed', 'Chalk linen'), 'fabric')
  assert.equal(slotFor('bed', 'Ivory boucle'), 'fabric')
  assert.equal(slotFor('bed', 'Porcelain'), 'ceramic')
  assert.equal(slotFor('toilet', 'Plaster'), 'ceramic')
  assert.equal(slotFor('plant', 'Plaster'), 'leaf')
  assert.equal(slotFor('fridge', 'Plaster'), 'appliance')
  assert.equal(slotFor('monitor', 'Plaster'), 'dark')
  assert.equal(slotFor('floorlamp', 'Plaster'), 'metal')
  assert.equal(slotFor('rug', 'Plaster'), 'rug')
  assert.equal(slotFor('custom', 'Plaster'), 'lacquer')
  assert.equal(slotFor(undefined, undefined), 'lacquer')
})

test('问答选项覆盖 6 套风格 + 说不好', () => {
  const feel = QUESTIONS.find(q => q.key === 'feel')
  assert.equal(feel.options.length, 7)
  assert.equal(feel.options.at(-1)[0], 'unsure')
  assert.deepEqual(QUESTIONS.find(q => q.key === 'light').options.map(o => o[0]), ['bright', 'mid', 'deep'])
  assert.deepEqual(QUESTIONS.find(q => q.key === 'wood').options.map(o => o[0]), ['light', 'mid', 'dark', 'none'])
})

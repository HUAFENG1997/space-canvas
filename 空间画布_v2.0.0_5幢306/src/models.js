// 素材库加载器：loong 白模（可开合，GLB 内嵌 extras.motion，由 kinematics.js 驱动）
// 与 CC0 模型库（mint / Poly Haven，整件替换用）。目录与 URL 由 /api/assets 下发。
import * as THREE from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { mechanisms } from './kinematics.js'

const loader = new GLTFLoader()
let metas = new Map()      // ref -> meta
let lists = { loong: [], cc0: [], user: [] }
const cache = new Map()    // ref -> Promise<{ scene, controls }>

export function setAssets(assets) {
  metas = new Map()
  lists = { loong: [], cc0: [], user: [] }
  for (const item of assets?.loong || []) {
    const meta = { ...item, ref: 'loong:' + item.id, url: '/assets-loong/' + item.file }
    metas.set(meta.ref, meta)
    lists.loong.push(meta)
  }
  for (const item of assets?.cc0 || []) {
    const meta = { ...item, ref: 'cc0:' + item.id, url: '/assets-cc0/' + item.id + '/' + item.entry }
    metas.set(meta.ref, meta)
    lists.cc0.push(meta)
  }
  for (const item of assets?.user || []) {
    const meta = { ...item, ref: 'user:' + item.id, url: '/assets-user/' + item.id + '.glb' }
    if (
      !metas.has(meta.ref) && /^[A-Za-z0-9_-]{1,60}$/.test(meta.id || '')) {
      metas.set(meta.ref, meta)
      lists.user.push(meta)
    }
  }
  cache.clear()
}

export function assetLists() { return lists }
export function assetMeta(ref) { return metas.get(ref) || null }

function prepare(gltf) {
  const scene = gltf.scene || gltf.scenes[0]
  let controls = []
  try { controls = mechanisms(scene) } catch (e) { controls = [] }
  let box = new THREE.Box3().setFromObject(scene)
  if (box.isEmpty()) box = new THREE.Box3(new THREE.Vector3(-.5, 0, -.5), new THREE.Vector3(.5, .5, .5))
  // 归一：底面落在 y=0，水平中心移到原点（loong 本来就是 floor-center，CC0 有些模型带偏移）
  const center = box.getCenter(new THREE.Vector3())
  scene.position.x -= center.x
  scene.position.z -= center.z
  scene.position.y -= box.min.y
  scene.updateMatrixWorld(true)
  box = new THREE.Box3().setFromObject(scene)
  const size = box.getSize(new THREE.Vector3())
  scene.traverse(obj => {
    if (!obj.isMesh) return
    obj.castShadow = true
    obj.receiveShadow = true
    const m = obj.material
    if (m) for (const mat of [m].flat()) {
      // 模型自身开合需要原材质，不动；只关掉透明材质的投影污染
      if (mat.transparent) obj.castShadow = false
    }
  })
  return { scene, controls, size }
}

export function loadRef(ref) {
  const meta = metas.get(ref)
  if (!meta) return Promise.reject(new Error('未知素材 ' + ref))
  if (!cache.has(ref)) {
    const task = new Promise((resolve, reject) => {
      loader.load(meta.url, gltf => {
        try { resolve(prepare(gltf)) } catch (e) { reject(e) }
      }, undefined, err => reject(err || new Error('素材加载失败 ' + ref)))
    })
    cache.set(ref, task)
  }
  return cache.get(ref)
}

// 计算把素材实例塞进 item 盒（局部 X=w、Z=d、Y=h）的缩放（作用在模型自身坐标轴上）。
// rotated = 模型在 item 局部里被额外转了 90°/270°（X 对应 item 的 d，Z 对应 item 的 w）。
// stretch: 水平拉满、高度随水平较小比例并夹在 0.45~1.25；height: 按高度等比；natural: 原尺寸。
export function fitInstance(size, item, { rotated = false, mode = 'stretch' } = {}) {
  const w = Math.max(.05, item.w || .5), d = Math.max(.05, item.d || .5), h = Math.max(.02, item.h || .5)
  const sx0 = Math.max(.02, size.x), sy0 = Math.max(.02, size.y), sz0 = Math.max(.02, size.z)
  let sx, sy, sz
  if (mode === 'natural') {
    sx = sy = sz = 1
  } else if (mode === 'height') {
    sx = sy = sz = Math.min(2.5, Math.max(.3, h / sy0))
  } else if (mode === 'panel') {
    sx = sz = (rotated ? d : w) / sx0
    sy = Math.min(2.5, Math.max(.3, h / sy0))
  } else {
    sx = (rotated ? d : w) / sx0
    sz = (rotated ? w : d) / sz0
    sy = Math.min(1.25, Math.max(.45, Math.min(sx, sz)))
  }
  return { sx, sy, sz }
}

// ---- 素材缩略图：独立离屏小渲染器，按需渲染并缓存 dataURL（失败返回 null，界面降级为占位图） ----
const TW = 240, TH = 168
const thumbs = new Map()
let thumbChain = Promise.resolve()
let rig = null

function thumbnailRig() {
  if (rig) return rig
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, preserveDrawingBuffer: true })
  renderer.setPixelRatio(1)
  renderer.setSize(TW, TH, false)
  renderer.outputColorSpace = THREE.SRGBColorSpace
  renderer.toneMapping = THREE.ACESFilmicToneMapping
  renderer.toneMappingExposure = 1.04
  renderer.setClearColor(0xdde5ef, 1)
  const scene = new THREE.Scene()
  scene.add(new THREE.HemisphereLight(0xffffff, 0x8493a6, 1.7))
  const key = new THREE.DirectionalLight(0xffffff, 2.7)
  key.position.set(2.3, 4.2, 3.2)
  scene.add(key)
  const rim = new THREE.DirectionalLight(0xbcd3ff, 0.85)
  rim.position.set(-3.2, 1.6, -2.6)
  scene.add(rim)
  const camera = new THREE.PerspectiveCamera(26, TW / TH, .01, 300)
  // 地面椭圆软阴影，让白模不“飘”
  const c = document.createElement('canvas')
  c.width = c.height = 128
  const g = c.getContext('2d')
  const grad = g.createRadialGradient(64, 64, 2, 64, 64, 62)
  grad.addColorStop(0, 'rgba(24,34,48,.46)')
  grad.addColorStop(.55, 'rgba(24,34,48,.16)')
  grad.addColorStop(1, 'rgba(24,34,48,0)')
  g.fillStyle = grad
  g.fillRect(0, 0, 128, 128)
  const shadow = new THREE.Mesh(new THREE.PlaneGeometry(1, 1),
    new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(c), transparent: true, depthWrite: false }))
  shadow.rotation.x = -Math.PI / 2
  scene.add(shadow)
  rig = { renderer, scene, camera, shadow }
  return rig
}

async function renderThumb(meta) {
  const r = thumbnailRig()
  const inst = await loadRef(meta.ref)
  const root = inst.scene, size = inst.size
  r.scene.add(root)
  const center = new THREE.Vector3(0, size.y * .5, 0)
  const dir = new THREE.Vector3(.72, .5, 1.05).normalize()
  const right = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), dir).normalize()
  const up = new THREE.Vector3().crossVectors(dir, right).normalize()
  const tanV = Math.tan(THREE.MathUtils.degToRad(r.camera.fov) * .5), tanH = tanV * (TW / TH)
  // 紧贴包围盒八个角求最小机位距离，避免按外接球取景导致小模型在缩略图里太小
  const p = new THREE.Vector3()
  let dist = 0
  for (const x of [0, size.x]) for (const y of [0, size.y]) for (const z of [0, size.z]) {
    p.set(x - size.x / 2, y, z - size.z / 2).sub(center)
    const along = p.dot(dir)
    dist = Math.max(dist, along + Math.abs(p.dot(right)) / tanH, along + Math.abs(p.dot(up)) / tanV)
  }
  dist = Math.max(dist, .12) * 1.12
  r.camera.position.copy(center).addScaledVector(dir, dist)
  r.camera.lookAt(center)
  r.shadow.position.set(0, .006, 0)
  r.shadow.scale.set(size.x * 1.5 + .3, size.z * 1.5 + .3, 1)
  r.renderer.render(r.scene, r.camera)
  r.scene.remove(root)
  return r.renderer.domElement.toDataURL('image/jpeg', .84)
}

export function thumbFor(meta) {
  const ref = typeof meta === 'string' ? meta : meta?.ref
  const m = typeof meta === 'string' ? metas.get(ref) : meta
  if (!m) return Promise.resolve(null)
  if (thumbs.has(ref)) return thumbs.get(ref)
  const task = thumbChain.then(() => renderThumb(m)).catch(() => null)
  thumbChain = task.then(() => undefined)
  thumbs.set(ref, task)
  return task
}

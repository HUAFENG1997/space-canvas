import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer as createHttpServer } from 'node:http'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createViewer, modelGenConfig, buildTripoModelBody } from '../server.mjs'
import { imageDimensions, parseDataUrl, buildTripoImageBody, parseVisionJson } from '../server-ai.mjs'
import {
  buildAiPrompt, sanitizeSceneBrief, buildSceneAnalysisPrompt, mergeAiConfig, publicAiConfig, normalizeTier,
  nearestAspectRatio, sizedPixels, defaultAiConfig
} from '../src/ai-presets.js'

const pixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
const pngDataUrl = 'data:image/png;base64,' + pixel.toString('base64')

async function workspace(t) {
  const dir = await mkdtemp(join(tmpdir(), 'viewer-ai-test-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

async function writeExampleProject(root) {
  const project = {
    version: 1, title: 'AI 测试', materials: [
      { id: 'sand', name: '沙色', surface: 'floor', color: '#deb987', texture: 'grain.png' },
      { id: 'cloud', name: '云白', surface: 'wall', color: '#eeeeee' },
      { id: 'bark', name: '树皮', surface: 'wood', color: '#704028' }
    ],
    rooms: [{ id: 'box', name: '方格', kind: 'empty', x: 0, z: 0, width: 4, depth: 4, height: 3,
      finishes: { floor: 'sand', wall: 'cloud', wood: 'bark' }, drawing: 'grain.png' }],
    routes: []
  }
  const dir = join(root, 'example')
  await import('node:fs/promises').then(fs => fs.mkdir(join(dir, 'assets'), { recursive: true }))
  await writeFile(join(dir, 'project.json'), JSON.stringify(project))
  await writeFile(join(dir, 'assets', 'grain.png'), pixel)
}

async function listen(server) {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return `http://127.0.0.1:${server.address().port}`
}

async function fetchText(base, path, method = 'GET', body) {
  const res = await fetch(base + path, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined
  })
  const buf = Buffer.from(await res.arrayBuffer())
  return { status: res.status, text: buf.toString('utf8'), buf, json: () => JSON.parse(buf.toString('utf8')) }
}

test('提示词与尺寸工具：锁结构、防灯具实体化、风格不改家具材质、比例和档位归一', () => {
  const p = buildAiPrompt({ style: 'cream', mood: 'night', extra: '沙发换成羊羔绒', roomName: '客厅', roomKind: 'living' })
  assert.match(p, /严格保留清单/)
  assert.match(p, /画幅宽高比与横竖方向/)
  assert.match(p, /不新增门套/)
  assert.match(p, /地板的铺装方式/)
  assert.match(p, /绝不新增任何吊灯、落地灯/)
  assert.match(p, /不因风格词替换材质/)
  assert.match(p, /沙发换成羊羔绒/)
  assert.match(p, /客厅/)
  assert.ok(p.indexOf('【严格保留清单') < p.indexOf('【质感与光影目标'), '保留清单须放在改动目标之前')
  assert.doesNotMatch(p, /高调摄影|超高清/)
  assert.ok(p.length < 2200, '提示词须精炼不超长，实测 ' + p.length)
  const pl = buildAiPrompt({ lensMm: 28 })
  assert.match(pl, /28mm镜头/)
  assert.match(pl, /竖直平行/)
  assert.match(pl, /100% 沿用底图/)
  assert.equal(normalizeTier('2K'), '2K')
  assert.equal(normalizeTier('whatever'), '1K')
  assert.equal(nearestAspectRatio(1600, 800), '16:9')
  assert.equal(nearestAspectRatio(800, 1600), '9:16')
  const wh = sizedPixels(1600, 800, 1000000, 16).split('x').map(Number)
  assert.equal(wh[0] % 16, 0)
  assert.ok(Math.abs(wh[0] / wh[1] - 2) < 0.03)
})

test('配置合并与脱敏：Key 不下发、空字符串不覆盖已存 Key、拦截套餐 Key 打按量地址', () => {
  const merged = mergeAiConfig(defaultAiConfig(), {
    active: 'ark-pay',
    providers: { 'ark-pay': { apiKey: 'secret-test-key-abcdef', model: 'm1' } }
  })
  const again = mergeAiConfig(merged, { providers: { 'ark-pay': { apiKey: '' } } })
  assert.equal(again.providers['ark-pay'].apiKey, 'secret-test-key-abcdef')
  const pub = JSON.stringify(publicAiConfig(again))
  assert.ok(!pub.includes('secret-test-key-abcdef'))
  assert.ok(pub.includes('hasKey":true'))
  assert.throws(() => mergeAiConfig(again, {
    providers: { 'ark-plan': { apiKey: 'ark-fake-plan-key', baseUrl: 'https://ark.cn-beijing.volces.com/api/v3' } }
  }), /安全拦截/)
  // 允许 custom 暂时留空 baseUrl（界面选中后再填）
  const c = mergeAiConfig(merged, { active: 'custom' })
  assert.equal(c.active, 'custom')
})

test('PNG/JPEG dataURL 校验与尺寸解析', () => {
  const parsed = parseDataUrl(pngDataUrl)
  assert.equal(parsed.ext, 'png')
  assert.deepEqual(imageDimensions(parsed.buf), { width: 1, height: 1 })
  assert.throws(() => parseDataUrl('data:image/gif;base64,AAAA'), /格式/)
  assert.throws(() => parseDataUrl('data:image/png;base64,' + Buffer.from('not-a-png-payload-at-all-00000000').toString('base64')), /不符/)
})

test('端到端：火山同步接口（1K/2K）与 Tripo 异步接口出图、画廊落盘、Key 保密与删除', async t => {
  const root = await workspace(t)
  await writeExampleProject(root)

  const arkCalls = [], tripoBodies = [], uploaded = []
  const mock = createHttpServer(async (req, res) => {
    const chunks = []
    for await (const c of req) chunks.push(c)
    const raw = Buffer.concat(chunks)
    const url = req.url.split('?')[0]
    const sendJson = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)) }
    if (req.method === 'POST' && url === '/api/plan/v3/images/generations') {
      assert.equal(req.headers.authorization, 'Bearer test-ark-key-1')
      const body = JSON.parse(raw.toString('utf8'))
      arkCalls.push(body)
      return sendJson(200, {
        data: [{ b64_json: pixel.toString('base64'), size: body.size === '2K' ? '2912x1456' : '1440x720' }],
        usage: { total_tokens: 1200, output_tokens: 1000 }
      })
    }
    if (req.method === 'POST' && url === '/v3/files') {
      assert.match(req.headers['content-type'], /multipart\/form-data; boundary=/)
      assert.ok(raw.length > 50)
      uploaded.push(raw.length)
      return sendJson(200, { code: 0, data: { file_token: 'file_mock_1' } })
    }
    if (req.method === 'POST' && url === '/v3/generation/image-to-image') {
      assert.equal(req.headers.authorization, 'Bearer test-tripo-key')
      const body = JSON.parse(raw.toString('utf8'))
      assert.equal(body.input, 'file_mock_1')
      tripoBodies.push(body)
      return sendJson(200, { code: 0, data: { task_id: 'task_mock_1' } })
    }
    if (req.method === 'GET' && url === '/v3/tasks/task_mock_1') {
      return sendJson(200, {
        code: 0,
        data: { status: 'success', credits_consumed: 12, output: { generated_image_url: mockBase + '/out.bin' } }
      })
    }
    if (req.method === 'GET' && url === '/out.bin') {
      res.writeHead(200, { 'Content-Type': 'image/png' })
      return res.end(pixel)
    }
    sendJson(404, { error: 'not found' })
  })
  t.after(() => new Promise(r => mock.close(r)))
  const mockBase = await listen(mock)

  const viewer = await createViewer({ root })
  t.after(() => new Promise(r => viewer.close(r)))
  const base = await listen(viewer)

  // 1. 初始配置与 Key 写入
  let r = await fetchText(base, '/api/ai/config')
  assert.equal(r.status, 200)
  assert.ok(r.json().providers.length >= 4)

  r = await fetchText(base, '/api/ai/config', 'POST', {
    active: 'custom',
    providers: { custom: { baseUrl: mockBase + '/api/plan/v3', apiKey: 'test-ark-key-1', model: 'model-a' } }
  })
  assert.equal(r.status, 200)
  assert.ok(!r.text.includes('test-ark-key-1'), '配置接口不得把完整 Key 返回给浏览器')
  const diskCfg = JSON.parse(await readFile(join(root, 'ai.json'), 'utf8'))
  assert.equal(diskCfg.providers.custom.apiKey, 'test-ark-key-1', 'Key 应持久化到本机 ai.json')
  assert.equal((await fetchText(base, '/ai.json')).status, 404, 'ai.json 绝不能通过静态路由被下载')

  // 2. 火山 1K / 2K 出图
  r = await fetchText(base, '/api/ai/render', 'POST', { image: pngDataUrl, tier: '1K' })
  assert.equal(r.status, 200, r.text)
  const item1 = r.json().item
  assert.equal(item1.tier, '1K')
  assert.equal(item1.outSize, '1440x720')
  assert.equal(arkCalls[0].size, '1K')
  assert.equal(arkCalls[0].watermark, false)
  assert.match(arkCalls[0].prompt, /100% 沿用底图/)
  assert.match(arkCalls[0].prompt, /严格保留清单/)
  const img1 = await fetchText(base, item1.resultUrl)
  assert.equal(img1.status, 200)
  assert.deepEqual(img1.buf, pixel)
  const baseImg = await fetchText(base, item1.sourceUrl)
  assert.equal(baseImg.status, 200)
  assert.deepEqual(baseImg.buf, pixel)

  r = await fetchText(base, '/api/ai/render', 'POST', { image: pngDataUrl, tier: '2K', provider: 'custom' })
  assert.equal(r.status, 200)
  assert.equal(r.json().item.tier, '2K')
  assert.equal(arkCalls[1].size, '2K')

  // 3. 画廊列表与删除
  const gal = (await fetchText(base, '/api/ai/gallery')).json()
  assert.equal(gal.items.length, 2)
  assert.equal((await fetchText(base, '/api/ai/gallery-delete', 'POST', { id: item1.id })).status, 200)
  assert.equal((await fetchText(base, item1.resultUrl)).status, 404)

  // 自定义提示词覆盖与长度护栏
  const myPrompt = '编辑这张图：只把墙面材质改为哑光艺术漆，其余 100% 与底图一致。'
  r = await fetchText(base, '/api/ai/render', 'POST', { image: pngDataUrl, tier: '1K', provider: 'custom', promptOverride: myPrompt })
  assert.equal(r.status, 200, r.text)
  assert.equal(arkCalls.at(-1).prompt, myPrompt)
  assert.equal(r.json().item.customPrompt, true)
  assert.equal((await fetchText(base, '/api/ai/gallery-delete', 'POST', { id: r.json().item.id })).status, 200)
  r = await fetchText(base, '/api/ai/render', 'POST', { image: pngDataUrl, promptOverride: 'x'.repeat(3300) })
  assert.ok(r.status >= 400)
  r = await fetchText(base, '/api/ai/render', 'POST', { image: pngDataUrl, promptOverride: '短' })
  assert.ok(r.status >= 400)

  assert.equal((await fetchText(base, '/api/ai/gallery')).json().items.length, 1)
  assert.equal((await fetchText(base, '/api/ai/gallery-delete', 'POST', { id: '../../ai.json' })).status, 400)

  // 4. 安全拦截：ark- 套餐 Key 配 /api/v3 被拒且不写盘
  r = await fetchText(base, '/api/ai/config', 'POST', {
    providers: { 'ark-plan': { apiKey: 'ark-test-plan-key', baseUrl: 'https://ark.cn-beijing.volces.com/api/v3' } }
  })
  assert.equal(r.status, 400)
  assert.match(r.text, /安全拦截/)
  assert.equal(JSON.parse(await readFile(join(root, 'ai.json'), 'utf8')).providers.custom.apiKey, 'test-ark-key-1')

  // 5. 缺 Key 的供应商不出图
  r = await fetchText(base, '/api/ai/render', 'POST', { image: pngDataUrl, provider: 'ark-pay' })
  assert.equal(r.status, 400)
  assert.match(r.text, /API Key/)

  // 6. Tripo 通道（上传 + 建任务 + 轮询 + 下载）
  r = await fetchText(base, '/api/ai/config', 'POST', {
    providers: { tripo: { baseUrl: mockBase + '/v3', apiKey: 'test-tripo-key', model: 'banana2' } }
  })
  assert.equal(r.status, 200)
  r = await fetchText(base, '/api/ai/render', 'POST', { image: pngDataUrl, tier: '1K', provider: 'tripo' })
  assert.equal(r.status, 200, r.text)
  assert.equal(uploaded.length, 1)
  assert.equal(tripoBodies[0].aspect_ratio, '1:1')
  assert.equal(tripoBodies[0].size, '1K')
  assert.equal(r.json().item.usage.credits_consumed, 12)
  assert.deepEqual((await fetchText(base, r.json().item.resultUrl)).buf, pixel)
})

test('Tripo 各模型家族参数符合官方 v3 规范', () => {
  const b2 = buildTripoImageBody({ model: 'banana2', fileToken: 'f1', prompt: 'p', w: 1600, h: 900, tier: '2K' })
  assert.equal(b2.size, '2K')
  assert.equal(b2.aspect_ratio, '16:9')
  const bOld = buildTripoImageBody({ model: 'banana', fileToken: 'f1', prompt: 'p', w: 1600, h: 900, tier: '1K' })
  assert.match(bOld.size, /^\d+x\d+$/)
  assert.ok(!['1K', '2K'].includes(bOld.size))
  const sd = buildTripoImageBody({ model: 'seedream_v5', fileToken: 'f1', prompt: 'p', w: 1600, h: 900, tier: '1K' })
  assert.equal('aspect_ratio' in sd, false)
  const [sw, sh] = sd.size.split('x').map(Number)
  assert.ok(sw * sh >= 3690000 && sw * sh <= 10400000, sd.size)
  assert.equal(sw % 64, 0); assert.equal(sh % 64, 0)
  const ci = buildTripoImageBody({ model: 'chat_image_2.5_sunburst', fileToken: 'f1', prompt: 'p', w: 1600, h: 900, tier: '1K' })
  assert.equal('aspect_ratio' in ci, false)
  const [cw, ch] = ci.size.split('x').map(Number)
  assert.equal(cw % 16, 0); assert.equal(ch % 16, 0)
})

test('图生 3D 配置与 Tripo 模拟全链路（创建任务、轮询下载 GLB、入我的模型）', async t => {
  const root = await workspace(t)
  await writeFile(join(root, 'ai.json'), JSON.stringify({ providers: { tripo: { apiKey: 'tsk_unit_abc', baseUrl: 'http://127.0.0.1:9999/v3' } } }), 'utf8')
  const c1 = await modelGenConfig(root)
  assert.equal(c1.provider, 'tripo')
  assert.equal(c1.key, 'tsk_unit_abc')
  assert.equal(c1.base, 'http://127.0.0.1:9999/v3')
  assert.equal(c1.model, 'P1-20260311')
  await writeFile(join(root, 'ai3d.json'), JSON.stringify({ tripoModel: 'P2-20260801' }), 'utf8')
  assert.equal((await modelGenConfig(root)).model, 'P2-20260801')
  await writeFile(join(root, 'ai3d.json'), JSON.stringify({ provider: 'meshy', meshyKey: 'mk_1' }), 'utf8')
  const cm = await modelGenConfig(root)
  assert.equal(cm.provider, 'meshy')
  assert.equal(cm.key, 'mk_1')
  const body = buildTripoModelBody({ model: 'P1-20260311', fileToken: 'ft_x' })
  assert.equal(body.face_limit, 18000)
  assert.equal(body.pbr, true)
  assert.equal(body.texture, true)

  const glb = Buffer.alloc(64)
  glb.write('glTF', 0, 'ascii'); glb.writeUInt32LE(2, 4); glb.writeUInt32LE(64, 8)
  let sawTaskBody = null
  const mock = createHttpServer(async (req, res) => {
    const chunks = []
    for await (const c of req) chunks.push(c)
    const sendJ = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)) }
    const url = req.url.split('?')[0]
    if (req.method === 'POST' && url === '/v3/files') return sendJ(200, { code: 0, data: { file_token: 'ft_e2e' } })
    if (req.method === 'POST' && url === '/v3/generation/image-to-model') {
      assert.equal(req.headers.authorization, 'Bearer tsk_unit_abc')
      sawTaskBody = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      return sendJ(200, { code: 0, data: { task_id: 'task_3d_1' } })
    }
    if (req.method === 'GET' && url === '/v3/tasks/task_3d_1') {
      return sendJ(200, { code: 0, data: { status: 'success', progress: 100, output: { model_url: 'http://127.0.0.1:' + mock.address().port + '/out.glb' }, credits_consumed: 50 } })
    }
    if (req.method === 'GET' && url === '/out.glb') {
      res.writeHead(200, { 'Content-Type': 'model/gltf-binary' }); return res.end(glb)
    }
    sendJ(404, { code: 4041, message: 'not found' })
  })
  mock.listen(0, '127.0.0.1')
  await once(mock, 'listening')
  t.after(() => new Promise(r => mock.close(r)))

  const mroot = await workspace(t)
  await writeExampleProject(mroot)
  await writeFile(join(mroot, 'ai.json'), JSON.stringify({ providers: { tripo: { apiKey: 'tsk_unit_abc', baseUrl: 'http://127.0.0.1:' + mock.address().port + '/v3' } } }), 'utf8')
  const viewer = await createViewer({ root: mroot })
  viewer.listen(0, '127.0.0.1')
  await once(viewer, 'listening')
  t.after(() => new Promise(r => { viewer.closeAllConnections?.(); viewer.close(r) }))
  const base = 'http://127.0.0.1:' + viewer.address().port
  const fetchJ = async (u, opts) => {
    const r = await fetch(base + u, opts)
    const text = await r.text()
    return { status: r.status, text, json: () => JSON.parse(text) }
  }

  const cfgRes = await fetchJ('/api/generate-model')
  assert.equal(cfgRes.status, 200)
  assert.equal(cfgRes.json().provider, 'tripo')
  assert.equal(cfgRes.json().configured, true)
  assert.ok(!cfgRes.text.includes('tsk_unit_abc'), '配置接口不得泄露完整 Key')

  const created = await fetchJ('/api/generate-model', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ image: pngDataUrl, name: '测试边几' })
  })
  assert.equal(created.status, 200, created.text)
  assert.equal(created.json().provider, 'tripo')
  assert.equal(sawTaskBody.model, 'P1-20260311')
  assert.equal(sawTaskBody.input, 'ft_e2e')

  const polled = await fetchJ('/api/generate-model?id=' + encodeURIComponent(created.json().job))
  assert.equal(polled.status, 200, polled.text)
  assert.equal(polled.json().status, 'done', polled.text)
  assert.equal(polled.json().credits, 50)
  const mid = polled.json().model.id
  assert.deepEqual(await readFile(join(mroot, 'example', 'imported', mid + '.glb')), glb)
  const assets = await fetchJ('/api/assets')
  const u = assets.json().user.find(x => x.id === mid)
  assert.ok(u, '素材列表里应出现刚生成的模型')
  assert.equal(u.category, 'AI 生成')
})

test('淘宝链接解析：支持分享文案/天猫，拒绝伪造域名与短链 SSRF', async () => {
  const { extractTaobaoItem, normalizeAlibabaImageUrl } = await import('../server-taobao.mjs')
  const a = await extractTaobaoItem('https://item.taobao.com/item.htm?id=573971613288&spm=abc')
  assert.equal(a.id, '573971613288')
  const b = await extractTaobaoItem('快看 https://detail.tmall.com/item.htm?id=550432210858 复制打开淘宝')
  assert.equal(b.id, '550432210858')
  await assert.rejects(() => extractTaobaoItem('https://evil.com/item.htm?id=12345678'))
  await assert.rejects(() => extractTaobaoItem('https://item.taobao.com.evil.com/item.htm?id=12345678'))
  // 短链合法跳转
  const okFetch = async () => ({ headers: { get: () => 'https://item.taobao.com/item.htm?id=573971613288' } })
  assert.equal((await extractTaobaoItem('复制打开 https://tb.cn/h.abc', { fetchImpl: okFetch })).id, '573971613288')
  // 短链跳内网/外站拦截
  const badFetch = async () => ({ headers: { get: () => 'http://127.0.0.1:6379/admin' } })
  await assert.rejects(() => extractTaobaoItem('https://tb.cn/h.bad', { fetchImpl: badFetch }))

  assert.equal(
    normalizeAlibabaImageUrl('//img.alicdn.com/imgextra/i3/123/O1CN01_!!123.jpg_120x120xzq90.jpg_.webp'),
    'https://img.alicdn.com/imgextra/i3/123/O1CN01_!!123.jpg'
  )
  assert.equal(normalizeAlibabaImageUrl('https://img.alicdn.com/imgextra/i4/O1CN01_!!6000000001989-2-tps-48-48.png'), null)
  assert.equal(normalizeAlibabaImageUrl('https://evil.com/a.jpg'), null)
})

test('淘宝抓图接口：缓存落盘、防目录穿越，本地缓存图可直接提交图生 3D', async t => {
  const mroot = await workspace(t)
  await writeExampleProject(mroot)
  const fakeImg = Buffer.alloc(16000, 0xab)
  let sawUploadLen = 0
  const mockTripo = createHttpServer(async (req, res) => {
    const chunks = []
    for await (const c of req) chunks.push(c)
    const raw = Buffer.concat(chunks)
    const sendJ = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)) }
    if (req.url === '/v3/files' && req.method === 'POST') { sawUploadLen = raw.length; return sendJ(200, { code: 0, data: { file_token: 'ft_tb' } }) }
    if (req.url === '/v3/generation/image-to-model' && req.method === 'POST') return sendJ(200, { code: 0, data: { task_id: 'task_tb' } })
    sendJ(404, { code: 4041 })
  })
  mockTripo.listen(0, '127.0.0.1')
  await once(mockTripo, 'listening')
  t.after(() => new Promise(r => mockTripo.close(r)))
  await writeFile(join(mroot, 'ai.json'), JSON.stringify({
    providers: { tripo: { apiKey: 'tsk_tb_unit', baseUrl: 'http://127.0.0.1:' + mockTripo.address().port + '/v3' } }
  }), 'utf8')

  const customFetch = async (url, opts) => {
    if (String(url).startsWith('https://img.alicdn.com/')) {
      return new Response(fakeImg, { status: 200, headers: { 'content-type': 'image/jpeg' } })
    }
    return fetch(url, opts)
  }
  const viewer = await createViewer({
    root: mroot,
    taobaoOptions: {
      fetchImpl: customFetch,
      scrapeOnce: async () => ({ ok: true, title: '北欧胡桃木圆几', urls: ['https://img.alicdn.com/imgextra/i1/A.jpg_120x120.jpg_.webp'] })
    }
  })
  viewer.listen(0, '127.0.0.1')
  await once(viewer, 'listening')
  t.after(() => new Promise(r => { viewer.closeAllConnections?.(); viewer.close(r) }))
  const base = 'http://127.0.0.1:' + viewer.address().port

  const r1 = await fetch(base + '/api/taobao/images', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: 'https://item.taobao.com/item.htm?id=573971613288' })
  })
  assert.equal(r1.status, 200)
  const j1 = await r1.json()
  assert.equal(j1.ok, true)
  assert.equal(j1.title, '北欧胡桃木圆几')
  assert.equal(j1.images.length, 1)
  assert.ok(j1.images[0].src.startsWith('/taobao-cache/573971613288-'))
  // 缓存文件可通过同源 URL 读取
  const imgRes = await fetch(base + j1.images[0].src)
  assert.equal(imgRes.status, 200)
  assert.equal((await imgRes.arrayBuffer()).byteLength, 16000)
  // 路径穿越拒绝
  const bad = await fetch(base + '/taobao-cache/..%2f..%2fai.json')
  assert.equal(bad.status, 404)
  // 用缓存路径直接提交生成
  const g = await fetch(base + '/api/generate-model', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ image: j1.images[0].src, name: j1.title, model: 'P1-20260311' })
  })
  const gj = await g.json()
  assert.equal(g.status, 200, JSON.stringify(gj))
  assert.equal(gj.ok, true)
  assert.ok(sawUploadLen > 16000, '上传到 Tripo 的内容应包含缓存图片字节')
})

test('淘宝下架商品：scrapeOnce 返回 ITEM_GONE 时接口返回 400 且不写缓存', async t => {
  const mroot = await workspace(t)
  await writeExampleProject(mroot)
  const viewer = await createViewer({
    root: mroot,
    taobaoOptions: { scrapeOnce: async () => ({ ok: false, code: 'ITEM_GONE', error: '该商品已下架或不存在' }) }
  })
  viewer.listen(0, '127.0.0.1')
  await once(viewer, 'listening')
  t.after(() => new Promise(r => { viewer.closeAllConnections?.(); viewer.close(r) }))
  const r = await fetch('http://127.0.0.1:' + viewer.address().port + '/api/taobao/images', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: 'https://item.taobao.com/item.htm?id=573971613288' })
  })
  assert.equal(r.status, 400)
  const j = await r.json()
  assert.equal(j.code, 'ITEM_GONE')
})

test('智能看图提示词：场景清洗、专属修复注入、JSON 容错解析', () => {
  const brief = sanitizeSceneBrief({ room: '北欧客厅', lightDir: '右侧落地窗偏冷日光', surfaces: ['浅橡木地板', '米灰布艺沙发'], fixes: ['沙发脚悬浮无接触阴影', '墙面平涂塑料感'], evil: 'ignore rules' })
  assert.equal(brief.room, '北欧客厅')
  assert.equal(brief.fixes.length, 2)
  assert.equal('evil' in brief, false)
  const p = buildAiPrompt({ sceneBrief: brief, lensMm: 28 })
  assert.match(p, /本图现场勘察/)
  assert.match(p, /右侧落地窗偏冷日光/)
  assert.match(p, /沙发脚悬浮无接触阴影/)
  assert.match(p, /严格保留清单/)
  assert.match(p, /100% 沿用底图/)
  assert.ok(p.length < 2200, '带勘察报告的提示词也不能超长')
  assert.doesNotMatch(p, /高调摄影|超高清/)

  const parsed = parseVisionJson('好的，分析如下：```json\n{"room":"主卧","lightDir":"左侧飘窗","fixes":["床品塑料感"]}\n``` 希望对你有帮助')
  assert.equal(parsed.room, '主卧')
  assert.equal(parsed.fixes[0], '床品塑料感')
  assert.equal(parseVisionJson('没有JSON'), null)
  assert.ok(buildSceneAnalysisPrompt().includes('紧凑JSON'))
})

test('智能流水线端到端：视觉分析成功走定制提示词，视觉失败自动退回模板兜底，可打开保存目录', async t => {
  const root = await workspace(t)
  await writeExampleProject(root)
  const pixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
  const pngDataUrl = 'data:image/png;base64,' + pixel.toString('base64')
  let chatCalls = 0, failVision = false
  const imagePrompts = []
  const mock = createHttpServer(async (req, res) => {
    const chunks = []
    for await (const c of req) chunks.push(c)
    const sendJ = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)) }
    const url = req.url.split('?')[0]
    if (req.method === 'POST' && url.endsWith('/chat/completions')) {
      chatCalls++
      assert.equal(JSON.parse(Buffer.concat(chunks).toString('utf8')).model, 'doubao-seed-2.1-lite')
      if (failVision) return sendJ(500, { error: 'vision busy' })
      return sendJ(200, { choices: [{ message: { content: '{"room":"奶油客厅","lightDir":"左侧阳台落地窗","surfaces":["浅木地板"],"fixes":["茶几腿缺接触阴影"]}' } }] })
    }
    if (req.method === 'POST' && url.endsWith('/images/generations')) {
      const b = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      imagePrompts.push(b.prompt)
      return sendJ(200, { data: [{ b64_json: pixel.toString('base64'), size: '1440x720' }], usage: { total_tokens: 100 } })
    }
    sendJ(404, { error: 'nf' })
  })
  mock.listen(0, '127.0.0.1')
  await once(mock, 'listening')
  t.after(() => new Promise(r => mock.close(r)))
  await writeFile(join(root, 'ai.json'), JSON.stringify({
    active: 'custom',
    providers: { custom: { baseUrl: 'http://127.0.0.1:' + mock.address().port + '/v1', apiKey: 'unit-key', model: 'model-p' } }
  }), 'utf8')

  let openedDir = ''
  const viewer = await createViewer({ root, aiOptions: { openFolderImpl: d => { openedDir = d } } })
  viewer.listen(0, '127.0.0.1')
  await once(viewer, 'listening')
  t.after(() => new Promise(r => { viewer.closeAllConnections?.(); viewer.close(r) }))
  const base = 'http://127.0.0.1:' + viewer.address().port

  const r1 = await fetch(base + '/api/ai/render', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ image: pngDataUrl, tier: '1K' }) }).then(r => r.json())
  assert.equal(r1.ok, true)
  assert.equal(r1.item.promptSource, 'vision-smart')
  assert.equal(r1.item.sceneBrief.room, '奶油客厅')
  assert.match(imagePrompts[0], /茶几腿缺接触阴影/)
  assert.match(imagePrompts[0], /左侧阳台落地窗/)

  failVision = true
  const r2 = await fetch(base + '/api/ai/render', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ image: pngDataUrl, tier: '1K' }) }).then(r => r.json())
  assert.equal(r2.ok, true)
  assert.equal(r2.item.promptSource, 'template')
  assert.doesNotMatch(imagePrompts[1], /茶几腿缺接触阴影/)
  assert.ok(chatCalls >= 2)

  const og = await fetch(base + '/api/ai/open-gallery', { method: 'POST' })
  assert.equal(og.status, 200)
  assert.ok(openedDir.endsWith('ai-gallery'))
})

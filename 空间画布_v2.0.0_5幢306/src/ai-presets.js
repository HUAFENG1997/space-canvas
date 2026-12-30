// 共享的 AI 出图预设、默认配置与参数工具。浏览器与 Node 通用，纯函数、不依赖 Node API。

export const AI_STYLES = {
  keep: '忠于原方案',
  cream: '奶油原木色调',
  modern: '现代简约色调',
  warm: '温润原木色调'
}

export const AI_MOODS = {
  day: '明亮日光',
  night: '暖光夜景',
  current: '跟随画面光线'
}

// 风格只微调色温与白平衡倾向，不指定家具款式/面料，避免与底图冲突而替换家具（Seedream 参考图优先原则）
const STYLE_TEXT = {
  keep: '装修风格、色彩体系、墙面与家具固有色 100% 沿用底图，不更换任何材质品类与颜色，只做真实感升级。',
  cream: '整体色调仅通过白平衡与色温微调向暖白奶油色调靠拢（柔和暖白、浅暖木色温）；家具与墙面的材质品类、款式和固有色仍以底图为准，不因风格词替换材质。',
  modern: '整体色调仅通过白平衡微调向干净中性暖灰靠拢（冷暖克制、对比干净）；家具与墙面的材质品类、款式和固有色仍以底图为准，不因风格词替换材质。',
  warm: '整体色调仅通过白平衡微调向温润原木暖意靠拢（柔和大地色温）；家具与墙面的材质品类、款式和固有色仍以底图为准，不因风格词替换材质。'
}

const MOOD_TEXT = {
  day: '以底图原有窗户采光方向与阴影落点为唯一依据（底图物理光影优先于文字描述，不改变光的来向、不另造窗户），将自然日光优化至约5200K中性微暖色温：受光面通透明亮、光斑边缘柔和自然，背光面保留真实明暗衰减与阴影层次，窗外亮部保留景深层次、不过曝成死白。本项只描述光线效果，画面中不出现任何新增灯具实体。',
  night: '将底图已有物体表面的受光氛围调整为约3000K温馨暖光夜景（琥珀暖白光线），环境整体亮度柔和降低，明暗过渡自然、暗部深邃但不死黑，窗外呈深蓝灰夜色微光。光线只作用于底图已存在的墙面、地面与家具表面，绝不新增任何吊灯、落地灯、台灯、壁灯或发光灯带实体，底图已有灯具的数量与位置保持不变。',
  current: '光照方向、阴影位置、明暗分布与昼夜关系严格跟随底图现状，只把原本平光发灰的CG光照细化为真实物理光比、柔和半影、自然反光衰减与窗外景深层次。'
}

function roomHintText(roomName, roomKind) {
  const s = `${roomKind || ''} ${roomName || ''}`
  if (/厨|kitchen/i.test(s)) return '本画面为厨房：橱柜门扇分格与把手、台面边缘轮廓、水槽龙头及每件厨电的位置尺寸严格不变。'
  if (/卫|浴|厕|bath|toilet/i.test(s)) return '本画面为卫浴：台盆柜、马桶、淋浴房/浴缸的位置尺寸、玻璃隔断与墙地砖规格分缝严格不变。'
  if (/卧|bed/i.test(s)) return '本画面为卧室：床的位置朝向与尺寸、床头软包/背景造型、床品轮廓与衣柜门缝分格严格不变。'
  if (/客厅|起居|lounge|living/i.test(s)) return '本画面为客厅：沙发组合、茶几、电视柜/背景墙分格与吊顶筒灯孔位的位置比例严格不变。'
  return ''
}

// 清洗视觉模型输出的场景勘察报告，只取短文本字段、限制长度，防模型输出失控或提示词注入
export function sanitizeSceneBrief(raw) {
  if (!raw || typeof raw !== 'object') return null
  const clean = s => String(s || '').replace(/[\r\n"]/g, ' ').trim().slice(0, 90)
  const list = (v, n) => (Array.isArray(v) ? v.map(clean).filter(Boolean).slice(0, n) : [])
  const brief = {
    room: clean(raw.room),
    lightDir: clean(raw.lightDir),
    surfaces: list(raw.surfaces, 4),
    fixes: list(raw.fixes, 4)
  }
  return (brief.room || brief.lightDir || brief.fixes.length) ? brief : null
}

export function buildSceneAnalysisPrompt() {
  return '分析这张室内三维渲染底图，只输出紧凑JSON（不要markdown代码块、不要多余解释）：{"room":"房间类型与风格","lightDir":"窗户/采光口在画面中的具体方位与现有光线方向强弱","surfaces":["底图真实存在的主要材质与颜色1","2","3"],"fixes":["这张CG图最影响真实感的具体问题1（如接触阴影缺失/物体悬浮/材质均质塑料/光影平/反光假）","具体问题2","具体问题3"]}。只写底图里真实能看到的东西，严禁编造不存在的灯具或窗户，总字数控制在260字以内。'
}

// 遵循 Seedream 图生图规范：任务置顶（权重最高）→ 逐项保留清单（长于改动清单）→ 材质/光影目标状态 → 精简排除项
// sceneBrief：视觉大模型对当前底图的实拍级勘察结果，使提示词因图制宜而非固定套话
export function buildAiPrompt({ style = 'keep', mood = 'day', extra = '', lensMm = 0, roomName = '', roomKind = '', sceneBrief = null } = {}) {
  const brief = sanitizeSceneBrief(sceneBrief)
  const styleText = STYLE_TEXT[style] || STYLE_TEXT.keep
  const moodText = MOOD_TEXT[mood] || MOOD_TEXT.day
  const mm = Number(lensMm)
  const lensClause = Number.isFinite(mm) && mm >= 16 && mm <= 50
    ? `透视与镜头成像对应全画幅相机${Math.round(mm)}mm镜头（f/8光圈、ISO100）的水平平视效果，所有竖直墙线与门框窗框竖边严格竖直平行，无广角拉伸变形`
    : '镜头透视关系与原图保持一致，校正底图过度的广角拉伸感，使墙面与门框竖线自然竖直'
  const roomHint = roomHintText(roomName, roomKind)
  const preserve = [
    '1. 机位与画幅：画幅宽高比与横竖方向、取景范围、裁切边界、相机位置与朝向完全不变；' + lensClause + '。',
    '2. 建筑结构：每面墙的位置、层高、吊顶造型与高度、踢脚线、梁柱位置完全不变；每一个门洞和窗洞的位置与宽高尺寸完全不变；门套/垭口按原图有无严格执行（原图无门套就不新增门套，不添加垭口线条）；门扇数量、位置与开启角度、窗框分格完全不变。',
    '3. 地面与硬装：地板的铺装方式（直铺或拼花）、铺向、板宽比例与拼缝走向完全不变；地砖规格与分缝完全不变；墙面分色边界与硬装材质品类不变。',
    '4. 家具与陈设：所有家具、家电、灯具、窗帘、挂画与摆件的数量、位置、尺寸比例、朝向、款式、材质品类与固有颜色完全不变；不新增、不删除、不挪动任何家具或软装（含地毯、绿植、抱枕、挂画），窗外建筑与景物轮廓不变。' + roomHint
  ].join('\n')

  const briefBlock = brief ? `
【本图现场勘察（来自视觉模型对底图的实拍分析，光影与材质修复以此为据）】
${brief.room ? `空间实况：${brief.room}。` : ''}${brief.lightDir ? `实际采光与光向：${brief.lightDir}（严格顺应该方向与窗户位置，不另造光源方向）。` : ''}${brief.surfaces.length ? `底图已有材质色彩基准：${brief.surfaces.join('、')}，全部保持原色不换料。` : ''}
本图专属质感与光影修复（仅修复光影材质表现，绝不移动或增减物体）：${brief.fixes.length ? brief.fixes.map((t, i) => `${i + 1}) ${t}`).join('；') + '。' : '消除材质均质塑料感与家具悬浮感。'}
` : ''

  const prompt = `编辑这张图：把这张三维室内图重绘为「屋主刚装修完、准备入住的家」的专业室内摄影实景照片（全画幅相机 RAW 原片质感，自然纪实，非样板间效果图）。只升级材质肌理、物理光影与摄影质感，画面物体、结构、位置与构图与底图 100% 一致。

【严格保留清单·最高优先级】
${preserve}
${briefBlock}
【质感与光影目标】
${moodText}
${styleText}
神级自然光影（写光不写灯，不新增任何灯具实体）：阳光与室内漫射光遵循真实物理平方反比衰减与墙面二次反弹光（邻近墙面被染上极轻微环境暖色反光），窗框与家具投下边缘柔和、过渡细腻的半影；每个柜脚、床脚、桌椅落地处与墙角都有扎实柔和的环境光遮蔽接触阴影，彻底消除CG悬浮感；玻璃与金属边缘有精准克制的高光，窗外景物带真实空气透视与轻微镜头景深，明暗层次通透有张力而暗部细节干净不死黑。
高解析材质细节：乳胶漆墙面有细微滚涂肌理与哑光漫反射（非塑料平涂）；木地板与木柜呈现真实尺度的木纹走向、导管微孔与温润光泽；布艺、床品、窗帘可见经纬纱线肌理与自然垂坠褶皱；皮面有细腻毛孔纹理；石材有天然细微斑点与柔光反射；画面中心到边缘同样锐利干净，RAW 色彩科学、白平衡准确、饱和度克制自然、带极轻微胶片颗粒。入住实景的温度感来自真实自然光、空气通透度与生活化光影氛围，而不是添加新物件。

【纯净画面要求】
地面上的浅色亮块是阳光光斑或材质反光，必须保持为连续完整的地面材质与铺装拼缝纹理，不得画成地毯或地垫。画面无文字、无水印、无标志，无CG塑料感、无游戏引擎感、无过度磨皮涂抹感、无插画概念图感。只改变质感与光影表现，其余与底图完全一致。`

  const supplement = String(extra || '').trim()
    ? '\n\n【补充要求】（在不违背上述保留清单的前提下生效）：' + String(extra).trim().slice(0, 600)
    : ''
  return prompt + supplement
}

export function defaultAiConfig() {
  return {
    version: 1,
    active: 'ark-plan',
    defaultTier: '1K',
    defaultStyle: 'keep',
    providers: {
      'ark-plan': {
        label: '火山套餐通道（扣套餐额度）',
        kind: 'ark',
        baseUrl: 'https://ark.cn-beijing.volces.com/api/plan/v3',
        apiKey: '',
        model: 'doubao-seedream-5-0-pro',
        sizes: { '1K': '1K', '2K': '2K' },
        timeoutMs: 180000
      },
      'ark-pay': {
        label: '火山按量通道（现金计费）',
        kind: 'ark',
        baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
        apiKey: '',
        model: 'doubao-seedream-5-0-flash-260915',
        sizes: { '1K': '1K', '2K': '2K' },
        timeoutMs: 120000
      },
      tripo: {
        label: 'Tripo 图生图 · banana2（余额计费）',
        kind: 'tripo',
        baseUrl: 'https://openapi.tripo3d.com/v3',
        apiKey: '',
        model: 'banana2',
        sizes: { '1K': '1K', '2K': '2K' },
        timeoutMs: 150000
      },
      custom: {
        label: '自定义接口（OpenAI 兼容）',
        kind: 'ark',
        baseUrl: '',
        apiKey: '',
        model: '',
        sizes: { '1K': '1K', '2K': '2K' },
        timeoutMs: 120000
      }
    }
  }
}

export function normalizeTier(tier) {
  return tier === '2K' ? '2K' : '1K'
}

// 合并用户配置：缺省字段回落默认；apiKey 传空字符串视为不修改，传 clearKey:true 才清除
export function mergeAiConfig(current, patch = {}) {
  const base = defaultAiConfig()
  const src = current && typeof current === 'object' ? current : {}
  const srcProviders = src.providers && typeof src.providers === 'object' ? src.providers : {}
  const providers = {}
  for (const id of Object.keys(base.providers)) {
    providers[id] = mergeProvider(base.providers[id], srcProviders[id], patch.providers?.[id])
  }
  // 允许配置文件里额外自定义新的供应商条目（例如第二家兼容接口）
  for (const [id, p] of Object.entries(srcProviders)) {
    if (providers[id] || !/^[\w-]{1,32}$/.test(id) || !p || typeof p !== 'object') continue
    providers[id] = mergeProvider({ label: id, kind: 'ark', baseUrl: '', apiKey: '', model: '', sizes: { '1K': '1K', '2K': '2K' }, timeoutMs: 120000 }, p, patch.providers?.[id])
  }
  const active = providers[patch.active] ? patch.active : (providers[src.active] ? src.active : base.active)
  const defaultTier = patch.defaultTier ? normalizeTier(patch.defaultTier) : normalizeTier(src.defaultTier || base.defaultTier)
  const smartVisionModel = String(patch.smartVisionModel || src.smartVisionModel || 'doubao-seed-2.1-lite').trim()
  return { version: 1, active, defaultTier, smartVisionModel, providers }
}

function mergeProvider(def, saved = {}, update = {}) {
  const s = saved && typeof saved === 'object' ? saved : {}
  const u = update && typeof update === 'object' ? update : {}
  const pick = (key, fallback) => {
    if (typeof u[key] === 'string') return u[key].trim()
    if (typeof s[key] === 'string') return s[key].trim()
    return fallback
  }
  let apiKey = typeof s.apiKey === 'string' ? s.apiKey.trim() : ''
  if (u.clearKey === true) apiKey = ''
  else if (typeof u.apiKey === 'string' && u.apiKey.trim()) apiKey = u.apiKey.trim()
  const kind = pick('kind', def.kind) === 'tripo' ? 'tripo' : 'ark'
  const baseUrl = pick('baseUrl', def.baseUrl)
  if (baseUrl) validateProviderUrl(baseUrl, apiKey, kind)
  const timeoutRaw = Number(u.timeoutMs || s.timeoutMs || def.timeoutMs)
  const timeoutMs = Math.min(600000, Math.max(10000, Number.isFinite(timeoutRaw) ? timeoutRaw : def.timeoutMs))
  return {
    label: pick('label', def.label) || def.label,
    kind,
    baseUrl,
    apiKey,
    model: pick('model', def.model),
    sizes: { '1K': '1K', '2K': '2K' },
    timeoutMs
  }
}

export function validateProviderUrl(baseUrl, apiKey, kind = 'ark') {
  if (!baseUrl) throw Error('接口地址（baseUrl）不能为空')
  let url
  try { url = new URL(baseUrl) } catch { throw Error('接口地址不是合法的 URL') }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw Error('接口地址只支持 http 或 https')
  // 防止把 ark- 套餐专属 Key 打到按量 /api/v3 地址产生套餐外现金扣费
  if (kind !== 'tripo' && apiKey?.startsWith('ark-') && /volces\.com$/i.test(url.hostname) &&
      /\/api\/v3\/?$/i.test(url.pathname)) {
    throw Error('安全拦截：以 ark- 开头的套餐 Key 不能直连按量地址 /api/v3（可能产生现金扣费）。套餐请用 …/api/plan/v3 地址；若已换成普通按量 Key（纯 UUID 格式），请确认 Key 已更新。')
  }
}

export function maskKey(key) {
  if (!key) return ''
  if (key.length <= 10) return key.slice(0, 2) + '****'
  return key.slice(0, 7) + '…' + key.slice(-4)
}

// 给浏览器看的脱敏配置（绝不下发完整 apiKey）
export function publicAiConfig(cfg) {
  const providers = Object.entries(cfg.providers).map(([id, p]) => ({
    id, label: p.label, kind: p.kind, baseUrl: p.baseUrl, model: p.model,
    sizes: p.sizes, timeoutMs: p.timeoutMs, hasKey: !!p.apiKey, keyHint: maskKey(p.apiKey)
  }))
  return { ok: true, active: cfg.active, defaultTier: cfg.defaultTier, providers, styles: AI_STYLES, moods: AI_MOODS }
}

const RATIOS = [['1:1', 1], ['4:5', 0.8], ['5:4', 1.25], ['3:4', 0.75], ['4:3', 4 / 3], ['2:3', 2 / 3], ['3:2', 1.5], ['9:16', 9 / 16], ['16:9', 16 / 9], ['21:9', 21 / 9]]

export function nearestAspectRatio(width, height) {
  const r = width > 0 && height > 0 ? width / height : 16 / 9
  let best = RATIOS[0][0], bestDiff = Infinity
  for (const [name, value] of RATIOS) {
    const diff = Math.abs(Math.log(r / value))
    if (diff < bestDiff) { best = name; bestDiff = diff }
  }
  return best
}

// 按目标总像素与底图宽高比算精确尺寸，roundTo 取像素对齐粒度
export function sizedPixels(width, height, targetPixels, roundTo = 16, maxPixels = 10000000) {
  const ratio = width > 0 && height > 0 ? width / height : 16 / 9
  const target = Math.min(maxPixels, Math.max(targetPixels * 1.02, targetPixels))
  const w = Math.round(Math.sqrt(target * ratio) / roundTo) * roundTo
  const h = Math.round((w / ratio) / roundTo) * roundTo
  return `${w}x${h}`
}

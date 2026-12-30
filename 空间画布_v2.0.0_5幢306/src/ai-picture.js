// 3D 视图一键 AI 出图悬浮面板：出图前直接选 1K / 2K，非模态不挡转视角，结果滑块对比并落盘本机画廊。
import { normalizeTier, AI_STYLES, AI_MOODS, buildAiPrompt } from './ai-presets.js'

const PREFS_KEY = 'ai-picture-prefs-v1'

function el(tag, className, text) {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

function loadPrefs() {
  try { return JSON.parse(localStorage.getItem(PREFS_KEY) || '{}') || {} } catch { return {} }
}
function savePrefs(patch) {
  try { localStorage.setItem(PREFS_KEY, JSON.stringify({ ...loadPrefs(), ...patch })) } catch {}
}

async function postJson(url, payload, signal) {
  const r = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal
  })
  const text = await r.text()
  let data
  try { data = JSON.parse(text) } catch { throw Error('服务端返回异常（HTTP ' + r.status + '）') }
  if (!r.ok || !data.ok) throw Error(data.error || ('请求失败 HTTP ' + r.status))
  return data
}

// 把 WebGL 的 PNG 快照缩到长边 1920 以内再转 JPG，减少上传与接口处理耗时
function snapshotToJpeg(snapshotFn, snapOpts) {
  const dataUrl = snapshotFn(snapOpts)
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => {
      try {
        const scale = Math.min(1, 1920 / Math.max(img.naturalWidth, img.naturalHeight))
        const w = Math.max(16, Math.round(img.naturalWidth * scale))
        const h = Math.max(16, Math.round(img.naturalHeight * scale))
        const c = document.createElement('canvas')
        c.width = w; c.height = h
        c.getContext('2d').drawImage(img, 0, 0, w, h)
        const aScale = Math.min(1, 1024 / Math.max(img.naturalWidth, img.naturalHeight))
        const ac = document.createElement('canvas')
        ac.width = Math.max(16, Math.round(img.naturalWidth * aScale))
        ac.height = Math.max(16, Math.round(img.naturalHeight * aScale))
        ac.getContext('2d').drawImage(img, 0, 0, ac.width, ac.height)
        resolve({ dataUrl: c.toDataURL('image/jpeg', 0.9), width: w, height: h, analysisDataUrl: ac.toDataURL('image/jpeg', 0.8) })
      } catch (e) { reject(e) }
    }
    img.onerror = () => reject(Error('读取三维截图失败，请重试'))
    img.src = dataUrl
  })
}

function buildSplit(resultUrl, sourceUrl, ratio, onReady) {
  const stage = el('div', 'ai-split')
  if (ratio) stage.style.aspectRatio = String(ratio)
  const a = new Image(), b = new Image()
  a.src = resultUrl; a.alt = 'AI 效果图'
  b.src = sourceUrl; b.alt = '3D 原图底图'
  a.onload = () => {
    if (a.naturalWidth && a.naturalHeight) stage.style.aspectRatio = `${a.naturalWidth}/${a.naturalHeight}`
    onReady?.()
  }
  const tagA = el('span', '', 'AI 效果图')
  const tagB = el('span', '', '3D 原图')
  const bar = el('i')
  bar.setAttribute('aria-hidden', 'true')
  const input = el('input')
  input.type = 'range'; input.min = 0; input.max = 100; input.value = 50
  input.setAttribute('aria-label', '左右拖动对比 AI 效果图与 3D 原图')
  input.oninput = () => stage.style.setProperty('--split', input.value + '%')
  stage.append(a, b, tagA, tagB, bar, input)
  return stage
}

export function mountAiPicture({ signal, current, switchToReal, notify, roomInfo }) {
  const openBtn = document.querySelector('#ai-picture-btn')
  if (!openBtn) return { open() {}, dispose() {} }

  const prefs = loadPrefs()
  let cfg = null
  let tier = normalizeTier(prefs.tier || '2K')
  let style = AI_STYLES[prefs.style] ? prefs.style : 'keep'
  let mood = AI_MOODS[prefs.mood] ? prefs.mood : 'day'
  let lensMm = [28, 24, 35, 0].includes(Number(prefs.lensMm)) ? Number(prefs.lensMm) : 28
  let providerId = prefs.provider || ''
  // 自定义提示词仅在本次页面会话内生效，不写入 localStorage，避免隔天忘记还原而一直用旧提示词
  let customPrompt = ''
  let currentBase = null // { dataUrl, width, height }
  let lastItem = null
  let viewerMode = 'single'
  let job = null, timer = null
  let clearKeyNext = false

  const panel = el('section', 'ai-panel')
  panel.id = 'ai-panel'
  panel.hidden = true
  panel.setAttribute('aria-label', 'AI 效果图出图面板')

  const head = el('div', 'ai-head')
  head.append(el('strong', '', 'AI 效果图'))
  const headActions = el('div', 'ai-head-actions')
  const collapseBtn = el('button', '', '收起')
  collapseBtn.type = 'button'
  const closeBtn = el('button', '', '关闭')
  closeBtn.type = 'button'
  headActions.append(collapseBtn, closeBtn)
  head.append(headActions)

  const body = el('div', 'ai-body')

  // 1. 档位（一开始就选 1K 或 2K）
  const tierWrap = el('div')
  tierWrap.append(el('span', 'ai-label', '出图清晰度（出图前先选好）'))
  const tierBox = el('div', 'ai-tier')
  const tierBtns = {}
  for (const [id, title, sub] of [['2K', '2K 超清（推荐）', '约 2900 宽 · 超清入住实景'], ['1K', '1K 极速', '约 1440 宽 · 快速看效果']]) {
    const b = el('button')
    b.type = 'button'
    b.dataset.tier = id
    b.append(el('b', '', title), el('small', '', sub))
    b.onclick = () => setTier(id)
    tierBtns[id] = b
    tierBox.append(b)
  }
  tierWrap.append(tierBox)

  // 1.5 出图镜头：默认标准 28mm，抓底图时自动水平机位消除广角拉伸
  const lensField = el('label', 'ai-field ai-lens-field')
  lensField.append(el('span', '', '出图镜头（控制广角变形）'))
  const lensSel = el('select')
  for (const [v, t] of [
    ['28', '28mm 标准镜头（推荐 · 接近肉眼、比例准）'],
    ['24', '24mm 小广角（小房间看得更全、畸变已收敛）'],
    ['35', '35mm 中长焦（几乎零畸变、适合局部特写）'],
    ['0', '跟随当前屏幕视角（不额外矫正）']
  ]) lensSel.add(new Option(t, v))
  lensSel.value = String(lensMm)
  lensSel.onchange = () => { lensMm = Number(lensSel.value); savePrefs({ lensMm }); updateEstimate(); syncPromptPreview() }
  lensField.append(lensSel)
  lensField.append(el('small', 'ai-lens-hint', '选好焦段后，点生成会自动拍一张该镜头、相机水平的底图（不改变你正在看的视角）。'))

  // 2. 风格与光线
  const row2 = el('div', 'ai-row2')
  const styleField = el('label', 'ai-field'), moodField = el('label', 'ai-field')
  styleField.append(el('span', '', '风格色调（默认不改家具色）'))
  moodField.append(el('span', '', '光线氛围（决定光影气质）'))
  const styleSel = el('select'), moodSel = el('select')
  for (const [v, t] of Object.entries(AI_STYLES)) styleSel.add(new Option(t, v))
  for (const [v, t] of Object.entries(AI_MOODS)) moodSel.add(new Option(t, v))
  styleSel.value = style; moodSel.value = mood
  styleSel.onchange = () => { style = styleSel.value; savePrefs({ style }); syncPromptPreview() }
  moodSel.onchange = () => { mood = moodSel.value; savePrefs({ mood }); syncPromptPreview() }
  styleField.append(styleSel); moodField.append(moodSel)
  row2.append(styleField)

  // 画质模式快捷切换（火山通道）：Pro 画质优先 vs Flash 极速省额度
  const modelPresetWrap = el('div')
  modelPresetWrap.append(el('span', 'ai-label', '画质模式（默认 Pro，追求真实感与神级光影）'))
  const modelPresetBox = el('div', 'ai-tier ai-model-presets')
  const mpBtns = {}
  for (const [key, title, sub, modelId] of [
    ['pro', 'Pro 画质优先（推荐）', '光影材质最逼真 · 套餐燃料值较高', 'doubao-seedream-5-0-pro'],
    ['flash', 'Flash 极速省额度', '速度快省燃料 · 日常快速预览', 'doubao-seedream-5-0-flash-260915']
  ]) {
    const b = el('button')
    b.type = 'button'
    b.append(el('b', '', title), el('small', '', sub))
    b.onclick = () => setModelPreset(key)
    mpBtns[key] = b
    modelPresetBox.append(b)
  }
  modelPresetWrap.append(modelPresetBox)
  modelPresetBox.dataset.modelIds = '1'
  const MODEL_PRESETS = { pro: 'doubao-seedream-5-0-pro', flash: 'doubao-seedream-5-0-flash-260915' }

  function currentModelPresetKey() {
    const v = modelInput.value.trim()
    if (v === MODEL_PRESETS.pro) return 'pro'
    if (v === MODEL_PRESETS.flash || v.startsWith('doubao-seedream-5-0-flash')) return 'flash'
    return ''
  }
  function syncModelPresetButtons() {
    const k = currentModelPresetKey()
    for (const [key, b] of Object.entries(mpBtns)) b.setAttribute('aria-pressed', String(key === k))
  }
  function setModelPreset(key) {
    if (!MODEL_PRESETS[key]) return
    modelInput.value = MODEL_PRESETS[key]
    modelInput.dispatchEvent(new Event('change'))
    syncModelPresetButtons()
    updateEstimate()
  }
  // 3. 供应商 + 模型 + 接口设置
  const providerLine = el('div', 'ai-provider-line')
  const provField = el('label', 'ai-field'), modelField = el('label', 'ai-field')
  provField.append(el('span', '', '出图接口（可换平台）'))
  modelField.append(el('span', '', '模型 ID'))
  const provSel = el('select'), modelInput = el('input')
  modelInput.type = 'text'
  modelInput.placeholder = '模型名（可点右侧下拉选常用型号）'
  const modelList = el('datalist')
  modelList.id = 'ai-model-suggestions'
  modelInput.setAttribute('list', modelList.id)
  modelField.append(modelList)
  provField.append(provSel); modelField.append(modelInput)
  providerLine.append(provField, modelField)

  const settings = el('details', 'ai-details')
  settings.append(el('summary', '', '接口设置 · 换 API / 改 Key（保存在本机 ai.json）'))
  const setBody = el('div', 'ai-details-body')
  const urlField = el('label', 'ai-field')
  urlField.append(el('span', '', '接口地址 Base URL'))
  const urlInput = el('input')
  urlInput.type = 'text'
  urlInput.placeholder = 'https://…/v3'
  urlField.append(urlInput)
  const keyField = el('div', 'ai-field')
  keyField.append(el('span', '', 'API Key（留空则不修改已保存的 Key）'))
  const keyLine = el('div', 'ai-key-line')
  const keyInput = el('input')
  keyInput.type = 'password'
  keyInput.autocomplete = 'off'
  keyInput.placeholder = '粘贴 API Key'
  const showKeyBtn = el('button', '', '显示')
  showKeyBtn.type = 'button'
  showKeyBtn.onclick = () => {
    const next = keyInput.type === 'password' ? 'text' : 'password'
    keyInput.type = next
    showKeyBtn.textContent = next === 'text' ? '隐藏' : '显示'
  }
  const clearKeyBtn = el('button', '', '清除')
  clearKeyBtn.type = 'button'
  clearKeyBtn.onclick = () => { clearKeyNext = true; keyInput.value = ''; setStatus('已标记清除当前接口的 Key，点「保存接口设置」生效。') }
  keyLine.append(keyInput, showKeyBtn, clearKeyBtn)
  keyField.append(keyLine)
  const saveSettingsBtn = el('button', 'ai-settings-save', '保存接口设置')
  saveSettingsBtn.type = 'button'
  const settingsNote = el('div', 'ai-settings-note')
  setBody.append(urlField, keyField, saveSettingsBtn, settingsNote)
  settings.append(setBody)

  // 4. 补充提示词（折叠）
  const extraDetails = el('details', 'ai-details')
  extraDetails.append(el('summary', '', '补充要求（可选，例如：窗帘更轻薄一些）'))
  const extraBody = el('div', 'ai-details-body')
  const extraInput = el('textarea')
  extraInput.placeholder = '可不填。默认已带专业室内摄影提示词与逐项结构保留清单（门窗、机位、地板、家具均锁定）。'
  extraInput.addEventListener('input', () => syncPromptPreview())
  extraBody.append(extraInput)
  extraDetails.append(extraBody)

  // 4b. 专业提示词实时预览 / 会话级自定义
  const promptDetails = el('details', 'ai-details ai-prompt-details')
  const promptSummary = el('summary', '', '专业提示词预览（已按 Seedream 规范生成，可查看/临时修改）')
  promptDetails.append(promptSummary)
  const promptBody = el('div', 'ai-details-body')
  const promptBadgeLine = el('div', 'ai-prompt-toolbar')
  const promptBadge = el('span', 'ai-prompt-badge', '自动专业模板')
  const promptActions = el('div', 'ai-prompt-btns')
  const copyPromptBtn = el('button', '', '复制')
  copyPromptBtn.type = 'button'
  const resetPromptBtn = el('button', '', '恢复默认提示词')
  resetPromptBtn.type = 'button'
  promptActions.append(copyPromptBtn, resetPromptBtn)
  promptBadgeLine.append(promptBadge, promptActions)
  const promptArea = el('textarea', 'ai-prompt-area')
  promptArea.rows = 10
  promptArea.spellcheck = false
  const promptNote = el('small', 'ai-lens-hint', '不手动改动时，每次出图都自动套用服务端最新专业提示词；手动改过即进入「自定义模式」，仅本次打开页面期间有效，点「恢复默认提示词」立即还原。')
  promptBody.append(promptBadgeLine, promptArea, promptNote)
  promptDetails.append(promptBody)

  function currentRoomCtx() {
    try { return roomInfo?.() || {} } catch { return {} }
  }
  function defaultPromptText() {
    const r = currentRoomCtx()
    return buildAiPrompt({ style, mood, extra: extraInput.value, lensMm, roomName: r.name || '', roomKind: r.kind || '' })
  }
  function syncPromptPreview(force = false) {
    if (!force && promptArea.dataset.dirty === '1') return
    promptArea.value = defaultPromptText()
    promptArea.dataset.dirty = '0'
    promptBadge.textContent = '自动专业模板（实时同步当前选项）'
    promptBadge.classList.remove('custom')
  }
  promptArea.addEventListener('input', () => {
    const val = promptArea.value.trim()
    const isDefault = val === defaultPromptText().trim()
    customPrompt = isDefault ? '' : val
    promptArea.dataset.dirty = isDefault ? '0' : '1'
    promptBadge.textContent = isDefault ? '自动专业模板（实时同步当前选项）' : '自定义提示词生效中（仅本次会话）'
    promptBadge.classList.toggle('custom', !isDefault)
  })
  resetPromptBtn.onclick = () => { customPrompt = ''; syncPromptPreview(true) }
  copyPromptBtn.onclick = async () => {
    try { await navigator.clipboard.writeText(promptArea.value); copyPromptBtn.textContent = '已复制 ✓'; setTimeout(() => { copyPromptBtn.textContent = '复制' }, 1500) }
    catch { promptArea.select() }
  }

  // 5. 运行按钮与状态
  const runBtn = el('button', 'ai-run', '生成 AI 效果图')
  runBtn.type = 'button'
  const status = el('p', 'ai-status', '转到想看的角度 → 点一键生成：AI 自动看图分析光线与材质、定制提示词，出图后自动全屏预览并永久保存到本机。')
  status.setAttribute('role', 'status')
  const estimate = el('div', 'ai-estimate', '')
  const autoLabel = el('label', 'ai-auto')
  const autoCheck = el('input')
  autoCheck.type = 'checkbox'
  autoCheck.checked = prefs.autoGrab !== false
  autoCheck.onchange = () => savePrefs({ autoGrab: autoCheck.checked })
  autoLabel.append(autoCheck, document.createTextNode('每次生成前自动抓取最新三维视角（推荐）'))
  const smartLabel = el('label', 'ai-auto')
  const smartCheck = el('input')
  smartCheck.type = 'checkbox'
  smartCheck.checked = prefs.smartPrompt !== false
  smartCheck.onchange = () => { savePrefs({ smartPrompt: smartCheck.checked }); updateEstimate() }
  smartLabel.append(smartCheck, document.createTextNode('智能看图定制提示词（视觉大模型先分析光向与材质短板，多约 6 秒，推荐开）'))

  // 6. 结果展示区
  const stage = el('div', 'ai-preview-stage')
  const meta = el('div', 'ai-meta')
  const actions = el('div', 'ai-meta-actions')
  const viewToggle = el('button', '', '滑块对比原图')
  viewToggle.type = 'button'
  viewToggle.onclick = () => {
    if (!lastItem) return
    viewerMode = viewerMode === 'compare' ? 'single' : 'compare'
    renderViewer()
  }
  const zoomBtn = el('button', '', '全屏看大图')
  zoomBtn.type = 'button'
  zoomBtn.onclick = () => { if (lastItem) openLightbox() }
  const downloadLink = el('a', 'ai-download', '下载原图到电脑')
  actions.append(viewToggle, zoomBtn, downloadLink)
  const saveInfo = el('div', 'ai-save-info')
  const saveInfoText = el('div', 'ai-save-text')
  saveInfoText.append(
    el('b', '', '如何保存？不用手动存，每张都自动永久保存。'),
    el('span', '', '成图和当时的 3D 底图会自动存进本机项目目录下的 ai-gallery 文件夹，刷新、关机都不丢，下面画廊随时回看。需要拷到别处再点「下载原图」。')
  )
  const openFolderBtn = el('button', 'ai-open-folder', '打开图片保存文件夹')
  openFolderBtn.type = 'button'
  openFolderBtn.onclick = async () => {
    try {
      await postJson('/api/ai/open-gallery', {})
      notify?.('已打开本机图片保存文件夹（ai-gallery）')
    } catch (e) { setStatus('打开文件夹失败：' + e.message, 'error') }
  }
  saveInfo.append(saveInfoText, openFolderBtn)
  stage.hidden = meta.hidden = actions.hidden = true

  // 全屏大图灯箱：出图完成自动弹出，直接看入住效果，可切对比、下载或打开保存目录
  const lb = el('div', 'ai-lightbox')
  lb.hidden = true
  const lbCard = el('div', 'ai-lb-card')
  const lbHead = el('div', 'ai-lb-head')
  const lbTitle = el('strong', '', '入住实景效果预览')
  const lbClose = el('button', 'ai-lb-close', '关闭预览（Esc）')
  lbClose.type = 'button'
  lbClose.onclick = () => closeLightbox()
  lbHead.append(lbTitle, lbClose)
  const lbBody = el('div', 'ai-lb-body')
  const lbFoot = el('div', 'ai-lb-foot')
  const lbToggle = el('button', '', '对比 3D 底图')
  lbToggle.type = 'button'
  const lbDownload = el('a', 'ai-lb-btn primary', '下载原图到电脑')
  const lbFolder = el('button', '', '打开保存文件夹')
  lbFolder.type = 'button'
  lbFolder.onclick = () => openFolderBtn.click()
  lbToggle.onclick = () => {
    viewerMode = viewerMode === 'compare' ? 'single' : 'compare'
    renderViewer()
    renderLightboxBody()
  }
  lbFoot.append(lbToggle, lbDownload, lbFolder, el('span', 'ai-lb-tip', '图片已自动保存在本机，无需下载也不会丢'))
  lbCard.append(lbHead, lbBody, lbFoot)
  lb.append(lbCard)
  lb.addEventListener('click', e => { if (e.target === lb) closeLightbox() })
  document.body.append(lb)
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && !lb.hidden) { e.stopPropagation(); closeLightbox() }
  }, { signal, capture: true })

  function renderLightboxBody() {
    if (!lastItem) return
    lbBody.replaceChildren()
    if (viewerMode === 'compare' && lastItem.sourceUrl) {
      lbBody.append(buildSplit(lastItem.resultUrl, lastItem.sourceUrl, null))
    } else {
      const img = new Image()
      img.className = 'ai-lb-img'
      img.src = lastItem.resultUrl
      img.alt = 'AI 入住实景效果图'
      lbBody.append(img)
    }
    lbToggle.textContent = viewerMode === 'compare' ? '单看 AI 效果图' : '对比 3D 底图'
    const ext = /\.(png|jpg|jpeg|webp)(\?|$)/i.exec(lastItem.resultUrl)?.[1] || 'jpg'
    lbDownload.href = lastItem.resultUrl
    lbDownload.download = `入住实景效果图-${lastItem.tier}-${lastItem.id}.${ext}`
    lbTitle.textContent = `入住实景效果预览 · ${lastItem.tier} · ${lastItem.outSize ? lastItem.outSize + ' · ' : ''}已自动保存到本机`
  }
  function openLightbox() {
    if (!lastItem) return
    renderLightboxBody()
    lb.hidden = false
  }
  function closeLightbox() { lb.hidden = true }

  // 7. 本机画廊
  const galWrap = el('div')
  const galHead = el('div', 'ai-gal-head')
  galHead.append(el('span', '', '本机画廊（点击任意一张全屏看 · 已自动保存）'))
  const galRefresh = el('button', '', '刷新')
  galRefresh.type = 'button'
  galHead.append(galRefresh)
  const gallery = el('div', 'ai-gallery')
  galWrap.append(galHead, gallery)

  const advanced = el('details', 'ai-details ai-advanced')
  advanced.append(el('summary', '', '高级设置（镜头 / 风格色调 / 接口模型 / 提示词，默认都不用改）'))
  const advBody = el('div', 'ai-details-body')
  advBody.append(lensField, row2, providerLine, settings, extraDetails, promptDetails)
  advanced.append(advBody)
  body.append(tierWrap, modelPresetWrap, moodField, advanced, runBtn, status, smartLabel, autoLabel, estimate, stage, meta, actions, saveInfo, galWrap)
  panel.append(head, body)
  document.body.append(panel)

  function setStatus(text, kind = '') {
    status.textContent = text
    status.className = 'ai-status' + (kind ? ' ' + kind : '')
  }

  function activeProvider() {
    if (!cfg) return null
    return cfg.providers.find(p => p.id === (providerId && cfg.providers.some(x => x.id === providerId) ? providerId : cfg.active)) || cfg.providers[0]
  }

  function syncProviderFields() {
    const p = activeProvider()
    if (!p) return
    providerId = p.id
    provSel.value = p.id
    if (document.activeElement !== modelInput) modelInput.value = p.model || ''
    if (document.activeElement !== urlInput) urlInput.value = p.baseUrl || ''
    keyInput.placeholder = p.hasKey ? `已保存 ${p.keyHint}（留空不修改）` : '尚未保存 Key，请在此填入'
    clearKeyNext = false
    syncModelOptions(p)
    const warn = p.id === 'ark-plan'
      ? '当前为套餐通道：只能调用套餐内模型（默认 doubao-seedream-5-0-flash），费用走订阅燃料值抵扣，Base URL 必须是 …/api/plan/v3。'
      : p.kind === 'tripo'
        ? '当前为 Tripo 通道（banana2 即 Nano Banana 2，擅长商品图与材质细节）：Key 已保存在 ai.json，但账户余额须大于 0（实测 0 元时连上传底图都会拒绝）。模型可填 banana2 / banana_pro / seedream_v5 等。'
        : `当前接口：${p.baseUrl || '（未填）'} · ${p.hasKey ? 'Key 已保存在服务端 ai.json' : '尚未填 Key'}`
    settingsNote.textContent = warn + ' 密钥只存本机服务端文件，不会进 Git 或发布包。'
    modelPresetWrap.style.display = p.kind === 'tripo' ? 'none' : ''
    syncModelPresetButtons()
    updateEstimate()
  }

  function syncModelOptions(p) {
    if (!p) return
    let list = []
    if (p.kind === 'tripo') {
      list = ['banana2', 'banana_pro', 'banana', 'seedream_v5', 'chat_image_2.5_flare', 'chat_image_2.5_sunburst', 'chat_image_2']
    } else if (p.id === 'ark-plan') {
      list = ['doubao-seedream-5-0-flash-260915', 'doubao-seedream-5-5-261028']
    } else {
      list = ['doubao-seedream-5-0-flash-260915', 'doubao-seedream-5-5-261028', 'doubao-seedream-5-0-pro-260628']
    }
    modelList.replaceChildren(...list.map(m => {
      const o = document.createElement('option'); o.value = m; return o
    }))
  }

  function updateEstimate() {
    const p = activeProvider()
    if (p?.kind === 'tripo') {
      const m = (modelInput.value || p.model || '').trim()
      if (m.startsWith('seedream')) {
        estimate.textContent = `Tripo 的 ${m} 最低约 369 万像素（2K 级）且不支持独立比例参数，会自动按底图比例算像素尺寸；异步出图耗时随 Tripo 队列波动。`
      } else {
        estimate.textContent = `Tripo ${m || 'banana2'}：${tier} 档并跟随底图比例。Tripo 是异步任务（1.5 秒轮询），耗时随队列波动，不保证 10 秒内；账户余额须大于 0。`
      }
    } else {
      const isPro = currentModelPresetKey() === 'pro' || modelInput.value.includes('pro')
      const vTime = smartCheck.checked ? '含智能看图约 5～8 秒 + ' : ''
      estimate.textContent = isPro
        ? `Pro 画质模式（${tier}）：${vTime}追求真实光影与材质极限，耗时会比 Flash 略长（具体以实测计时为准），出图完自动全屏预览。`
        : tier === '1K'
          ? `Flash 极速模式（1K）：${vTime}生图约 10～12 秒，自动保持底图画幅比例。`
          : `Flash 极速模式（2K）：${vTime}生图约 13～16 秒，自动保持底图画幅比例。`
    }
    runBtn.textContent = `一键生成入住实景图（${tier}）`
  }

  function setTier(next) {
    tier = normalizeTier(next)
    for (const id of Object.keys(tierBtns)) tierBtns[id].setAttribute('aria-pressed', String(id === tier))
    savePrefs({ tier })
    updateEstimate()
  }

  function applyConfig(data) {
    cfg = data
    styleSel.replaceChildren(...Object.entries(data.styles || { cream: '奶油原木' }).map(([k, v]) => new Option(v, k)))
    moodSel.replaceChildren(...Object.entries(data.moods || { day: '明亮日光' }).map(([k, v]) => new Option(v, k)))
    if (data.styles && !data.styles[style]) style = 'cream'
    if (data.moods && !data.moods[mood]) mood = 'day'
    styleSel.value = style; moodSel.value = mood
    provSel.replaceChildren(...data.providers.map(p => new Option(p.label, p.id)))
    if (!providerId || !data.providers.some(p => p.id === providerId)) providerId = data.active
    syncProviderFields()
  }

  async function refreshConfig() {
    const r = await fetch('/api/ai/config')
    const data = await r.json()
    if (!r.ok || !data.ok) throw Error(data.error || '读取接口配置失败')
    applyConfig(data)
  }

  function renderViewer() {
    if (!lastItem) {
      if (currentBase) {
        stage.replaceChildren()
        const img = new Image()
        img.className = 'full'; img.src = currentBase.dataUrl; img.alt = '当前三维底图'
        stage.append(img)
        stage.hidden = false
      } else {
        stage.hidden = true
      }
      meta.hidden = actions.hidden = true
      return
    }
    stage.hidden = meta.hidden = actions.hidden = false
    if (viewerMode === 'compare') {
      stage.replaceChildren(buildSplit(lastItem.resultUrl, lastItem.sourceUrl, currentBase ? `${currentBase.width}/${currentBase.height}` : null))
    } else {
      const img = new Image()
      img.className = 'full'; img.src = lastItem.resultUrl; img.alt = 'AI 效果图'
      stage.replaceChildren(img)
    }
    viewToggle.textContent = viewerMode === 'compare' ? '单看 AI 图' : '滑块对比原图'
    syncModelPresetButtons()
    downloadLink.href = lastItem.resultUrl
    const ext = /\.(png|jpg|jpeg|webp)(\?|$)/i.exec(lastItem.resultUrl)?.[1] || 'jpg'
    downloadLink.download = `AI效果图-${lastItem.tier}-${lastItem.id}.${ext}`
    const chips = [
      lastItem.tier + ' 档',
      lastItem.outSize ? '尺寸 ' + lastItem.outSize : '',
      `总耗时 ${(lastItem.elapsedMs / 1000).toFixed(1)}s`
    ]
    if (lastItem.usage?.total_tokens) chips.push(`套餐 tokens ${lastItem.usage.total_tokens}`)
    if (lastItem.usage?.credits_consumed != null) chips.push(`扣积分 ${lastItem.usage.credits_consumed}`)
    meta.replaceChildren(...chips.filter(Boolean).map(t => el('span', 'ai-chip', t)))
  }

  async function loadGallery() {
    try {
      const r = await fetch('/api/ai/gallery')
      const data = await r.json()
      gallery.replaceChildren()
      if (!data.items?.length) {
        gallery.append(el('p', 'ai-empty', '还没有出图记录，生成的图会自动存到这里。'))
        return
      }
      for (const item of data.items.slice(0, 60)) {
        const card = el('div', 'ai-card')
        const open = el('button')
        open.type = 'button'
        open.style.padding = '0'; open.style.display = 'block'; open.style.width = '100%'
        const img = new Image()
        img.loading = 'lazy'; img.src = item.resultUrl; img.alt = 'AI 历史成图'
        open.append(img, el('small', '', `${item.tier} · ${(item.elapsedMs / 1000).toFixed(1)}s`))
        open.onclick = () => {
          lastItem = item
          viewerMode = 'single'
          renderViewer()
          openLightbox()
          setStatus(`正在全屏查看历史成图（${item.tier}），已自动保存在本机画廊。`, 'ok')
        }
        const del = el('button', 'ai-card-del', '×')
        del.type = 'button'
        del.title = '删除这张历史图'
        del.onclick = async e => {
          e.stopPropagation()
          try {
            await postJson('/api/ai/gallery-delete', { id: item.id })
            if (lastItem?.id === item.id) { lastItem = null; renderViewer() }
            loadGallery()
          } catch (err) { setStatus(err.message, 'error') }
        }
        card.append(open, del)
        gallery.append(card)
      }
    } catch {}
  }

  function stopTimer() {
    if (timer) clearInterval(timer)
    timer = null
  }

  async function runRender() {
    if (job) {
      job.abort()
      return
    }
    const controller = job = new AbortController()
    runBtn.classList.add('running')
    const started = Date.now()
    const tick = () => {
      const s = ((Date.now() - started) / 1000).toFixed(1)
      runBtn.textContent = `生成中… ${s}s（点此取消）`
    }
    tick()
    timer = setInterval(tick, 100)
    try {
      let base = null
      if (autoCheck.checked || !currentBase) {
        setStatus('正在抓取当前三维画面…')
        if (!current().snapshot) {
          switchToReal?.()
          await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 150))))
        }
        if (!current().snapshot) throw Error('请先切到 3D 实景或 3D 灰模视图再生成')
        base = await snapshotToJpeg(current().snapshot, lensMm ? { lens: lensMm, levelPitch: true } : {})
        currentBase = base
        lastItem = null
        renderViewer()
      }
      const useSmart = smartCheck.checked && !customPrompt
      setStatus(useSmart
        ? `智能流水线进行中：视觉大模型先分析画面光向与材质短板 → 定制专属提示词 → ${tier} 出图。期间你可以继续转视角。`
        : `正在用 ${tier} 档生成 AI 效果图。生成期间你可以继续转视角或缩起面板。`)
      const p = activeProvider()
      const rctx = currentRoomCtx()
      const data = await postJson('/api/ai/render', {
        image: currentBase.dataUrl, analysisImage: currentBase.analysisDataUrl || currentBase.dataUrl,
        smartPrompt: smartCheck.checked,
        tier, style, mood, lensMm: lensMm || 0,
        roomName: rctx.name || '', roomKind: rctx.kind || '',
        extra: extraInput.value, promptOverride: customPrompt || '',
        provider: providerId || p?.id, model: modelInput.value.trim()
      }, controller.signal)
      if (controller.signal.aborted) return
      lastItem = data.item
      viewerMode = 'single'
      renderViewer()
      openLightbox()
      const secs = (data.item.elapsedMs / 1000).toFixed(1)
      const briefTxt = data.item.sceneBrief
        ? `（AI 看图识别：${[data.item.sceneBrief.room, data.item.sceneBrief.lightDir].filter(Boolean).join(' · ').slice(0, 40)}）` : ''
      const srcTxt = data.item.promptSource === 'vision-smart' ? `AI 定制提示词已生效${briefTxt}` : (data.item.promptSource === 'custom' ? '自定义提示词' : '智能看图未成功，已自动用专业模板兜底')
      setStatus(`已完成，用时 ${secs} 秒。${srcTxt}。图片已自动保存到本机 ai-gallery 文件夹。`, 'ok')
      loadGallery()
      if (panel.hidden) notify?.(`AI 效果图已生成（${secs} 秒），点击右上角「AI 出图」查看`)
    } catch (err) {
      if (controller.signal.aborted) setStatus('已取消本次生成请求。')
      else setStatus(err.message || '生成失败，请检查接口与 Key 设置', 'error')
    } finally {
      if (job === controller) job = null
      stopTimer()
      runBtn.classList.remove('running')
      updateEstimate()
    }
  }

  async function saveSettings() {
    const id = providerId || cfg?.active
    if (!id) return
    saveSettingsBtn.disabled = true
    try {
      const entry = { baseUrl: urlInput.value.trim(), model: modelInput.value.trim() }
      if (keyInput.value.trim()) entry.apiKey = keyInput.value.trim()
      if (clearKeyNext) entry.clearKey = true
      await postJson('/api/ai/config', { active: id, providers: { [id]: entry } })
      await refreshConfig()
      keyInput.value = ''
      saveSettingsBtn.textContent = '已保存 ✓'
      setTimeout(() => { saveSettingsBtn.textContent = '保存接口设置' }, 1800)
      setStatus('接口设置已写入本机 ai.json，下次出图立即生效。', 'ok')
    } catch (e) {
      setStatus('保存配置失败：' + e.message, 'error')
    } finally {
      saveSettingsBtn.disabled = false
    }
  }

  provSel.onchange = async () => {
    providerId = provSel.value
    savePrefs({ provider: providerId })
    syncProviderFields()
    try { await postJson('/api/ai/config', { active: providerId }) } catch {}
  }
  modelInput.oninput = () => { updateEstimate(); syncModelPresetButtons() }
  modelInput.onchange = async () => {
    updateEstimate()
    const id = providerId || cfg?.active
    if (!id || !modelInput.value.trim()) return
    try {
      await postJson('/api/ai/config', { providers: { [id]: { model: modelInput.value.trim() } } })
      await refreshConfig()
    } catch (e) { setStatus(e.message, 'error') }
  }
  saveSettingsBtn.onclick = saveSettings
  runBtn.onclick = runRender
  galRefresh.onclick = loadGallery
  collapseBtn.onclick = () => {
    const collapsed = panel.classList.toggle('collapsed')
    collapseBtn.textContent = collapsed ? '展开' : '收起'
  }

  function setOpen(open) {
    panel.hidden = !open
    openBtn.setAttribute('aria-pressed', String(open))
    if (open) {
      collapseBtn.textContent = '收起'
      panel.classList.remove('collapsed')
      if (!cfg) {
        refreshConfig().catch(e => setStatus('读取配置失败：' + e.message, 'error'))
        loadGallery()
      }
      if (!lastItem && !currentBase && current().snapshot) {
        snapshotToJpeg(current().snapshot).then(b => {
          if (!currentBase) { currentBase = b; renderViewer() }
        }).catch(() => {})
      }
    }
  }

  openBtn.onclick = () => setOpen(panel.hidden)
  closeBtn.onclick = () => setOpen(false)

  // 点顶栏「编辑 / 换材 / 智能配色 / 水电」时自动收起 AI 面板，绝不遮挡编辑工作区
  document.addEventListener('click', e => {
    if (!panel.hidden && e.target?.closest?.('#edit, #materials, #palette, #lines')) setOpen(false)
  }, { signal })
  syncPromptPreview(true)

  // 输入框打字时拦截按键，防止触发 3D 漫游 WASD 移动
  const stopKey = e => {
    const tag = e.target?.tagName
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') e.stopPropagation()
  }
  panel.addEventListener('keydown', stopKey)
  panel.addEventListener('keyup', stopKey)

  setTier(tier)
  updateEstimate()

  const dispose = () => {
    job?.abort()
    stopTimer()
    panel.remove()
  }
  signal.addEventListener('abort', dispose, { once: true })
  return { open: () => setOpen(true), close: () => setOpen(false), dispose }
}

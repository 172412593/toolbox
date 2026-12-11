(() => {
  'use strict'

  const tb = window.toolboxPlugin
  const UI_PREFS_KEY = 'tb_oss_zip_uploader_ui_prefs_v1'
  const STREAM_PREFIX = '__OSS_EVENT__:'

  const state = {
    activeProfileId: 'default',
    profiles: [],
    config: {
      id: 'default',
      name: '默认方案（海外硅谷）',
      loginName: '',
      accessKeyId: '',
      hasAccessKeySecret: false,
      accessKeySecretMasked: '',
      region: 'oss-us-west-1',
      bucket: '',
      customDomain: '',
      defaultPrefix: '',
      accelerate: false,
      concurrency: 5,
      cacheControl: '',
      forbidOverwrite: false
    },
    sourceSession: null, // { sourceType, sourcePaths, zipPath, zipName, zipSize, commonRootFolder, files, junkCount, totalUncompressedSize }
    selectedIds: new Set(),
    fileStatuses: new Map(), // id -> { status, error?, result? }
    isUploading: false,
    profileOpInFlight: false,
    lastBatchResult: null,
    activeResultTab: 'urls',
    configFeedbackState: { type: '', message: '' },
    workspacesByProfile: new Map(), // profileId -> isolated workspace snapshot
    history: [],
    streamLineBuffer: ''
  }

  const $ = (id) => document.getElementById(id)

  const els = {
    profileTabsBar: $('profileTabsBar'),
    topNewProfileBtn: $('topNewProfileBtn'),
    headerRegionBadge: $('headerRegionBadge'),
    headerRegionDot: $('headerRegionDot'),
    headerRegionText: $('headerRegionText'),
    headerAccountBadge: $('headerAccountBadge'),
    headerConfigStatus: $('headerConfigStatus'),
    toggleHistoryBtn: $('toggleHistoryBtn'),
    historyCountBadge: $('historyCountBadge'),

    profileSelect: $('profileSelect'),
    newProfileBtn: $('newProfileBtn'),
    duplicateProfileBtn: $('duplicateProfileBtn'),
    deleteProfileBtn: $('deleteProfileBtn'),
    profileName: $('profileName'),
    dirtyBadge: $('dirtyBadge'),

    toggleRamPasteBtn: $('toggleRamPasteBtn'),
    ramPasteBox: $('ramPasteBox'),
    ramPasteInput: $('ramPasteInput'),
    parseRamBtn: $('parseRamBtn'),
    closeRamPasteBtn: $('closeRamPasteBtn'),

    configForm: $('configForm'),
    loginName: $('loginName'),
    accessKeyId: $('accessKeyId'),
    accessKeySecret: $('accessKeySecret'),
    secretSavedBadge: $('secretSavedBadge'),
    toggleSecretVisibility: $('toggleSecretVisibility'),
    regionSelect: $('regionSelect'),
    regionTypeTag: $('regionTypeTag'),
    customRegionInput: $('customRegionInput'),
    bucket: $('bucket'),
    fetchBucketsBtn: $('fetchBucketsBtn'),
    bucketPicker: $('bucketPicker'),
    customDomain: $('customDomain'),
    domainFormulaCode: $('domainFormulaCode'),
    concurrency: $('concurrency'),
    cacheControl: $('cacheControl'),
    accelerate: $('accelerate'),
    forbidOverwrite: $('forbidOverwrite'),
    saveConfigBtn: $('saveConfigBtn'),
    testConnectionBtn: $('testConnectionBtn'),
    configFeedback: $('configFeedback'),

    targetFolder: $('targetFolder'),
    folderDomainChip: $('folderDomainChip'),
    btnPrefixToday: $('btnPrefixToday'),
    btnPrefixTimestamp: $('btnPrefixTimestamp'),
    btnPrefixZipName: $('btnPrefixZipName'),
    btnPrefixClear: $('btnPrefixClear'),
    optIgnoreJunk: $('optIgnoreJunk'),
    optStripRoot: $('optStripRoot'),
    optStripRootWrap: $('optStripRootWrap'),
    optStripRootLabel: $('optStripRootLabel'),
    optFlatten: $('optFlatten'),
    optEncodeUrl: $('optEncodeUrl'),

    dropzone: $('dropzone'),
    dropzoneIdle: $('dropzoneIdle'),
    dropzoneLoading: $('dropzoneLoading'),
    pickZipBtn: $('pickZipBtn'),
    pickFolderBtn: $('pickFolderBtn'),
    pickFilesBtn: $('pickFilesBtn'),
    zipSummary: $('zipSummary'),
    sourceTypeTag: $('sourceTypeTag'),
    zipFileName: $('zipFileName'),
    zipMetaText: $('zipMetaText'),
    changeZipBtn: $('changeZipBtn'),
    clearZipBtn: $('clearZipBtn'),
    zipErrorAlert: $('zipErrorAlert'),

    previewPanel: $('previewPanel'),
    fileSearchInput: $('fileSearchInput'),
    selectAllBtn: $('selectAllBtn'),
    deselectAllBtn: $('deselectAllBtn'),
    collisionWarning: $('collisionWarning'),
    masterCheckbox: $('masterCheckbox'),
    fileTableBody: $('fileTableBody'),
    selectionSummary: $('selectionSummary'),
    uploadTargetHint: $('uploadTargetHint'),
    dryRunBtn: $('dryRunBtn'),
    retryFailedBtn: $('retryFailedBtn'),
    cancelUploadBtn: $('cancelUploadBtn'),
    startUploadBtn: $('startUploadBtn'),
    progressWrap: $('progressWrap'),
    progressText: $('progressText'),
    progressPercent: $('progressPercent'),
    progressBar: $('progressBar'),

    resultPanel: $('resultPanel'),
    resultTitle: $('resultTitle'),
    resultSubtitle: $('resultSubtitle'),
    copyCurrentOutputBtn: $('copyCurrentOutputBtn'),
    downloadJsonBtn: $('downloadJsonBtn'),
    resultTextView: $('resultTextView'),
    resultOutputArea: $('resultOutputArea'),
    resultTableView: $('resultTableView'),
    resultTableBody: $('resultTableBody'),

    historyBackdrop: $('historyBackdrop'),
    historyDrawer: $('historyDrawer'),
    historyList: $('historyList'),
    clearHistoryBtn: $('clearHistoryBtn'),
    closeHistoryBtn: $('closeHistoryBtn'),
    toast: $('toast')
  }

  // ---------------- Utilities ----------------
  let toastTimer = null
  function showToast(message) {
    els.toast.textContent = message
    els.toast.classList.add('show')
    clearTimeout(toastTimer)
    toastTimer = setTimeout(() => {
      els.toast.classList.remove('show')
    }, 2400)
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
  }

  function formatBytes(bytes) {
    const n = Number(bytes) || 0
    if (n < 1024) return `${n} B`
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
    if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(2)} MB`
    return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`
  }

  function normalizeFolder(str) {
    return String(str || '')
      .trim()
      .replace(/\\/g, '/')
      .replace(/^\/+|\/+$/g, '')
      .replace(/\/+/g, '/')
  }

  function normalizeRegion(raw) {
    let clean = String(raw || '').trim()
    if (!clean) return 'oss-us-west-1'
    clean = clean.replace(/^https?:\/\//i, '').replace(/\/.*$/, '')
    clean = clean.replace(/\.aliyuncs\.com$/i, '')
    return clean || 'oss-us-west-1'
  }

  function isDomesticRegion(regionId) {
    const id = normalizeRegion(regionId).toLowerCase()
    return id.startsWith('oss-cn-') && id !== 'oss-cn-hongkong'
  }

  function getActiveRegion() {
    if (els.regionSelect.value === '__custom__') {
      return normalizeRegion(els.customRegionInput.value || 'oss-us-west-1')
    }
    return normalizeRegion(els.regionSelect.value || 'oss-us-west-1')
  }

  function normalizeDomain(rawDomain, bucket, region) {
    const raw = String(rawDomain || '').trim()
    if (raw) {
      const withProto = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`
      return withProto.replace(/\/+$/, '')
    }
    if (bucket && region) {
      const ep = region.includes('.') ? region : `${region}.aliyuncs.com`
      return `https://${bucket}.${ep}`
    }
    return ''
  }

  function getCurrentDomain() {
    return normalizeDomain(els.customDomain.value, els.bucket.value.trim(), getActiveRegion())
  }

  function buildUrlFromPath(objectPath) {
    const domain = getCurrentDomain()
    const cleanPath = String(objectPath || '').replace(/^\/+/, '')
    const encodedPath = cleanPath
      .split('/')
      .map((seg) => encodeURIComponent(seg))
      .join('/')
    const pathPart = els.optEncodeUrl.checked ? encodedPath : cleanPath
    return domain ? `${domain}/${pathPart}` : `/${pathPart}`
  }

  function computeTargetObjectPath(file) {
    let rel = file.path
    const stripRoot =
      els.optStripRoot.checked && state.sourceSession && state.sourceSession.commonRootFolder
    if (stripRoot) {
      const prefix = `${state.sourceSession.commonRootFolder}/`
      if (rel.startsWith(prefix)) {
        rel = rel.slice(prefix.length)
      }
    }
    if (els.optFlatten.checked) {
      rel = file.name
    }
    if (!rel) rel = file.name
    const folder = normalizeFolder(els.targetFolder.value)
    return folder ? `${folder}/${rel}` : rel
  }

  function getCredentialsPayload() {
    return {
      id: state.activeProfileId,
      profileId: state.activeProfileId,
      name: els.profileName.value.trim() || state.config.name || '默认方案',
      loginName: els.loginName.value.trim(),
      accessKeyId: els.accessKeyId.value.trim(),
      accessKeySecret: els.accessKeySecret.value.trim(),
      region: getActiveRegion(),
      bucket: els.bucket.value.trim(),
      customDomain: els.customDomain.value.trim(),
      defaultPrefix: normalizeFolder(els.targetFolder.value),
      accelerate: els.accelerate.checked,
      concurrency: Math.max(1, Math.min(10, Number(els.concurrency.value) || 5)),
      cacheControl: els.cacheControl.value,
      forbidOverwrite: els.forbidOverwrite.checked
    }
  }

  function setConfigFeedback(type, message) {
    state.configFeedbackState = { type: type || '', message: message || '' }
    if (!message) {
      els.configFeedback.className = 'alert hidden'
      els.configFeedback.textContent = ''
      return
    }
    const cls = type === 'ok' ? 'alert-ok' : type === 'warn' ? 'alert-warn' : 'alert-error'
    els.configFeedback.className = `alert ${cls}`
    els.configFeedback.textContent = message
  }

  async function copyText(text, okMessage = '已复制到剪贴板') {
    if (!text) {
      showToast('没有可复制的内容')
      return
    }
    try {
      if (tb && typeof tb.copyText === 'function') {
        await tb.copyText(text)
      } else {
        await navigator.clipboard.writeText(text)
      }
      showToast(okMessage)
    } catch {
      const ta = document.createElement('textarea')
      ta.value = text
      document.body.appendChild(ta)
      ta.select()
      document.execCommand('copy')
      ta.remove()
      showToast(okMessage)
    }
  }

  async function openExternalUrl(url) {
    if (!url || !/^https?:\/\//i.test(url)) return
    if (tb && typeof tb.openExternal === 'function') {
      await tb.openExternal(url)
    } else {
      window.open(url, '_blank', 'noopener,noreferrer')
    }
  }

  async function callBackend(input) {
    const res = await tb.runScript(input)
    if (!res.ok) {
      throw new Error(res.error || res.stderr || '后端脚本执行失败')
    }
    const data = res.result
    if (!data || typeof data !== 'object') {
      throw new Error('后端未返回结构化数据')
    }
    if (data.ok === false && data.error) {
      throw new Error(data.error)
    }
    return data
  }

  // ---------------- Header, Profile & Domain Sync ----------------
  function applyRegionToSelect(region) {
    const normalized = normalizeRegion(region)
    const hasPreset = Array.from(els.regionSelect.options).some((opt) => opt.value === normalized)
    if (hasPreset) {
      els.regionSelect.value = normalized
      els.customRegionInput.classList.add('hidden')
    } else {
      els.regionSelect.value = '__custom__'
      els.customRegionInput.value = normalized
      els.customRegionInput.classList.remove('hidden')
    }
  }

  function refreshHeaderAndDomainUI() {
    const region = getActiveRegion()
    const domestic = isDomesticRegion(region)
    const loginName = els.loginName.value.trim()
    const hasAk = Boolean(els.accessKeyId.value.trim())
    const hasSk = Boolean(els.accessKeySecret.value.trim()) || state.config.hasAccessKeySecret
    const hasBucket = Boolean(els.bucket.value.trim())

    els.headerRegionDot.className = `region-dot ${domestic ? 'domestic' : 'overseas'}`
    els.headerRegionText.textContent = `${domestic ? '国内' : '海外'} · ${region}`
    els.regionTypeTag.className = `region-type-tag ${domestic ? 'domestic' : 'overseas'}`
    els.regionTypeTag.textContent = domestic ? '国内节点' : '海外节点'

    if (loginName) {
      els.headerAccountBadge.textContent = loginName
      els.headerAccountBadge.title = `登录名称: ${loginName}`
      els.headerAccountBadge.classList.remove('hidden')
    } else {
      els.headerAccountBadge.classList.add('hidden')
    }

    if (hasAk && hasSk && hasBucket) {
      els.headerConfigStatus.textContent = '配置就绪'
      els.headerConfigStatus.className = 'pill pill-status ok'
    } else {
      els.headerConfigStatus.textContent = '待完善配置'
      els.headerConfigStatus.className = 'pill pill-status warn'
    }

    const domain = getCurrentDomain()
    const folder = normalizeFolder(els.targetFolder.value)
    const displayDomain = domain || 'https://<请填写域名>'
    els.folderDomainChip.textContent = `${displayDomain}/`
    els.folderDomainChip.title = `${displayDomain}/`
    els.domainFormulaCode.textContent = folder
      ? `${displayDomain}/${folder}/<文件path>`
      : `${displayDomain}/<文件path>`

    // Update target hint next to upload button so multi-config users never upload to wrong bucket
    if (els.uploadTargetHint) {
      const pName = els.profileName.value.trim() || state.config.name || '默认方案'
      const bucketLabel = els.bucket.value.trim() || '未填 Bucket'
      els.uploadTargetHint.textContent = `目标：[${domestic ? '国内' : '海外'}] ${pName} · ${bucketLabel} (${region})`
    }

    // Track unsaved changes badge
    if (els.dirtyBadge && state.config) {
      els.dirtyBadge.classList.toggle('hidden', !isCurrentProfileDirty())
    }

    saveUiPrefs()
  }

  function isCurrentProfileDirty() {
    if (!state.config) return false
    const c = state.config
    const region = getActiveRegion()
    return (
      els.profileName.value.trim() !== (c.name || '') ||
      els.loginName.value.trim() !== (c.loginName || '') ||
      els.accessKeyId.value.trim() !== (c.accessKeyId || '') ||
      els.accessKeySecret.value.trim() !== '' ||
      region !== normalizeRegion(c.region || 'oss-us-west-1') ||
      els.bucket.value.trim() !== (c.bucket || '') ||
      els.customDomain.value.trim() !== (c.customDomain || '') ||
      normalizeFolder(els.targetFolder.value) !== normalizeFolder(c.defaultPrefix || '') ||
      els.accelerate.checked !== Boolean(c.accelerate) ||
      Number(els.concurrency.value || 5) !== Number(c.concurrency || 5) ||
      els.cacheControl.value !== (c.cacheControl || '') ||
      els.forbidOverwrite.checked !== Boolean(c.forbidOverwrite)
    )
  }

  function createEmptyWorkspaceSnapshot() {
    return {
      sourceSession: null,
      selectedIds: new Set(),
      fileStatuses: new Map(),
      lastBatchResult: null,
      activeResultTab: 'urls',
      fileSearch: '',
      zipError: '',
      configFeedback: { type: '', message: '' },
      progress: { visible: false, text: '准备上传...', percent: '0%', width: '0%', done: false },
      retryFailed: { visible: false, text: '仅重试失败项' },
      optIgnoreJunk: els.optIgnoreJunk.checked,
      optStripRoot: true,
      optFlatten: els.optFlatten.checked,
      optEncodeUrl: els.optEncodeUrl.checked
    }
  }

  function captureCurrentWorkspaceSnapshot() {
    return {
      sourceSession: state.sourceSession,
      selectedIds: new Set(state.selectedIds),
      fileStatuses: new Map(state.fileStatuses),
      lastBatchResult: state.lastBatchResult,
      activeResultTab: state.activeResultTab,
      fileSearch: els.fileSearchInput.value,
      zipError: els.zipErrorAlert.classList.contains('hidden') ? '' : els.zipErrorAlert.textContent,
      configFeedback: { ...state.configFeedbackState },
      progress: {
        visible: !els.progressWrap.classList.contains('hidden'),
        text: els.progressText.textContent || '准备上传...',
        percent: els.progressPercent.textContent || '0%',
        width: els.progressBar.style.width || '0%',
        done: els.progressBar.classList.contains('done')
      },
      retryFailed: {
        visible: !els.retryFailedBtn.classList.contains('hidden'),
        text: els.retryFailedBtn.textContent || '仅重试失败项'
      },
      optIgnoreJunk: els.optIgnoreJunk.checked,
      optStripRoot: els.optStripRoot.checked,
      optFlatten: els.optFlatten.checked,
      optEncodeUrl: els.optEncodeUrl.checked
    }
  }

  function applyWorkspaceSnapshot(wsInput) {
    const ws = wsInput || createEmptyWorkspaceSnapshot()
    state.sourceSession = ws.sourceSession
    state.selectedIds = new Set(ws.selectedIds || [])
    state.fileStatuses = new Map(ws.fileStatuses || [])
    state.lastBatchResult = ws.lastBatchResult || null
    state.activeResultTab = ws.activeResultTab || 'urls'

    els.fileSearchInput.value = ws.fileSearch || ''
    els.optIgnoreJunk.checked = typeof ws.optIgnoreJunk === 'boolean' ? ws.optIgnoreJunk : true
    els.optFlatten.checked = Boolean(ws.optFlatten)
    els.optEncodeUrl.checked = typeof ws.optEncodeUrl === 'boolean' ? ws.optEncodeUrl : true
    setZipError(ws.zipError || '')
    setConfigFeedback(ws.configFeedback?.type || '', ws.configFeedback?.message || '')

    // Close transient sidebar popovers on tab switch
    els.ramPasteBox.classList.add('hidden')
    els.bucketPicker.classList.add('hidden')

    if (ws.sourceSession) {
      const data = ws.sourceSession
      if (data.commonRootFolder) {
        els.optStripRootWrap.classList.remove('hidden')
        els.optStripRoot.disabled = false
        els.optStripRoot.checked = typeof ws.optStripRoot === 'boolean' ? ws.optStripRoot : true
        els.optStripRootLabel.textContent = `去除顶层单目录（${data.commonRootFolder}/）`
      } else {
        els.optStripRoot.checked = false
        els.optStripRoot.disabled = true
        els.optStripRootLabel.textContent = '去除顶层单目录（无统一顶层目录）'
      }
      els.sourceTypeTag.textContent = data.sourceType === 'zip' ? 'ZIP' : '本地文件'
      els.zipFileName.textContent = data.zipName
      const sizeText =
        data.sourceType === 'zip'
          ? `压缩包 ${formatBytes(data.zipSize)} · 有效文件 ${data.totalFiles} 个（解压后 ${formatBytes(data.totalUncompressedSize)}）`
          : `有效文件 ${data.totalFiles} 个 · 共 ${formatBytes(data.totalUncompressedSize)}`
      els.zipMetaText.textContent = `${sizeText}${data.junkCount ? ` · 忽略垃圾 ${data.junkCount} 个` : ''}`
      els.zipSummary.classList.remove('hidden')
      els.btnPrefixZipName.classList.remove('hidden')
      els.previewPanel.classList.remove('hidden')
      renderFileTable()
    } else {
      els.optStripRoot.checked = true
      els.optStripRoot.disabled = false
      els.optStripRootLabel.textContent = '去除顶层单目录'
      els.zipSummary.classList.add('hidden')
      els.btnPrefixZipName.classList.add('hidden')
      els.previewPanel.classList.add('hidden')
      els.collisionWarning.classList.add('hidden')
      els.fileTableBody.innerHTML = ''
    }

    // Restore progress & retry button
    if (ws.progress && ws.progress.visible) {
      els.progressWrap.classList.remove('hidden')
      els.progressText.textContent = ws.progress.text
      els.progressPercent.textContent = ws.progress.percent
      els.progressBar.style.width = ws.progress.width
      els.progressBar.classList.toggle('done', Boolean(ws.progress.done))
    } else {
      els.progressWrap.classList.add('hidden')
      els.progressBar.style.width = '0%'
      els.progressBar.classList.remove('done')
      els.progressPercent.textContent = '0%'
      els.progressText.textContent = '准备上传...'
    }

    if (ws.retryFailed && ws.retryFailed.visible) {
      els.retryFailedBtn.textContent = ws.retryFailed.text
      els.retryFailedBtn.classList.remove('hidden')
    } else {
      els.retryFailedBtn.classList.add('hidden')
    }

    // Restore Card 3 result panel & active output tab
    document.querySelectorAll('.tab-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.tab === state.activeResultTab)
    })
    if (state.lastBatchResult) {
      renderResultPanel(state.lastBatchResult)
    } else {
      els.resultPanel.classList.add('hidden')
      els.resultOutputArea.value = ''
      els.resultTableBody.innerHTML = ''
    }
  }

  async function autoSaveCurrentProfileIfDirty() {
    if (!state.activeProfileId || !isCurrentProfileDirty()) return false
    const saved = await callBackend({
      action: 'save_config',
      profile: getCredentialsPayload()
    })
    if (saved && saved.config) {
      state.config = saved.config
      if (Array.isArray(saved.profiles)) state.profiles = saved.profiles
    }
    return true
  }

  function saveUiPrefs() {
    try {
      const prefs = {
        optIgnoreJunk: els.optIgnoreJunk.checked,
        optFlatten: els.optFlatten.checked,
        optEncodeUrl: els.optEncodeUrl.checked
      }
      localStorage.setItem(UI_PREFS_KEY, JSON.stringify(prefs))
    } catch {
      // ignore
    }
  }

  function loadUiPrefs() {
    try {
      const raw = localStorage.getItem(UI_PREFS_KEY)
      if (!raw) return
      const prefs = JSON.parse(raw)
      if (typeof prefs.optIgnoreJunk === 'boolean') els.optIgnoreJunk.checked = prefs.optIgnoreJunk
      if (typeof prefs.optFlatten === 'boolean') els.optFlatten.checked = prefs.optFlatten
      if (typeof prefs.optEncodeUrl === 'boolean') els.optEncodeUrl.checked = prefs.optEncodeUrl
    } catch {
      // ignore
    }
  }

  function applyConfigState(data, { switchWorkspace = false } = {}) {
    if (!data || !data.config) return
    const nextProfileId = data.activeProfileId || data.config.id || 'default'
    state.activeProfileId = nextProfileId
    state.profiles = Array.isArray(data.profiles) ? data.profiles : [data.config]
    state.config = data.config

    // Render top quick-switch profile pills
    if (els.profileTabsBar) {
      els.profileTabsBar.innerHTML = state.profiles
        .map((p) => {
          const dom = isDomesticRegion(p.region)
          const active = p.id === state.activeProfileId
          const tip = `${p.name} · ${dom ? '国内' : '海外'} (${p.region})${p.bucket ? ` · ${p.bucket}` : ''}`
          return `
            <button
              type="button"
              role="tab"
              aria-selected="${active ? 'true' : 'false'}"
              class="profile-tab-pill ${active ? 'active' : ''} ${dom ? 'is-domestic' : ''}"
              data-profile-id="${escapeHtml(p.id)}"
              title="${escapeHtml(tip)}"
            >
              <span class="region-dot ${dom ? 'domestic' : 'overseas'}"></span>
              <span>${escapeHtml(p.name)}</span>
              ${p.bucket ? `<span class="profile-tab-bucket">${escapeHtml(p.bucket)}</span>` : ''}
            </button>`
        })
        .join('')

      els.profileTabsBar.querySelectorAll('.profile-tab-pill').forEach((btn) => {
        btn.addEventListener('click', () => {
          switchProfile(btn.dataset.profileId)
        })
      })
    }

    // Render sidebar profile selector
    els.profileSelect.innerHTML = state.profiles
      .map((p) => {
        const tag = isDomesticRegion(p.region) ? '[国内]' : '[海外]'
        const label = `${tag} ${p.name}${p.bucket ? ` (${p.bucket})` : ''}`
        return `<option value="${escapeHtml(p.id)}" ${p.id === state.activeProfileId ? 'selected' : ''}>${escapeHtml(label)}</option>`
      })
      .join('')
    els.deleteProfileBtn.disabled = state.profiles.length <= 1
    resetDeleteConfirm()

    const c = state.config
    els.profileName.value = c.name || '默认方案'
    els.loginName.value = c.loginName || ''
    els.accessKeyId.value = c.accessKeyId || ''
    els.accessKeySecret.value = ''
    els.accessKeySecret.type = 'password'
    els.toggleSecretVisibility.textContent = '显示'
    if (c.hasAccessKeySecret) {
      els.accessKeySecret.placeholder = `已保存 (${c.accessKeySecretMasked})，留空保持不变`
      els.secretSavedBadge.classList.remove('hidden')
    } else {
      els.accessKeySecret.placeholder = '输入 AccessKey Secret'
      els.secretSavedBadge.classList.add('hidden')
    }

    applyRegionToSelect(c.region || 'oss-us-west-1')
    els.bucket.value = c.bucket || ''
    els.customDomain.value = c.customDomain || ''
    els.accelerate.checked = Boolean(c.accelerate)
    els.concurrency.value = String(c.concurrency || 5)
    els.cacheControl.value = c.cacheControl || ''
    els.forbidOverwrite.checked = Boolean(c.forbidOverwrite)
    els.targetFolder.value = c.defaultPrefix || ''

    if (Array.isArray(data.history)) {
      state.history = data.history
      renderHistory()
    }

    refreshHeaderAndDomainUI()
    if (switchWorkspace) {
      const savedWs = state.workspacesByProfile.get(nextProfileId)
      applyWorkspaceSnapshot(savedWs || createEmptyWorkspaceSnapshot())
    } else {
      renderFileTable()
    }
  }

  // ---------------- Config Actions ----------------
  async function loadServerConfig() {
    try {
      const data = await callBackend({ action: 'get_config' })
      loadUiPrefs()
      applyConfigState(data)
    } catch (err) {
      setConfigFeedback('error', `无法读取本地配置：${err.message}`)
    }
  }

  async function saveConfig(e) {
    if (e) e.preventDefault()
    els.saveConfigBtn.disabled = true
    setConfigFeedback('', '')
    try {
      const data = await callBackend({
        action: 'save_config',
        profile: getCredentialsPayload()
      })
      applyConfigState(data)
      setConfigFeedback('ok', data.message || '配置已保存至本机用户目录，下次打开自动加载。')
      showToast('配置保存成功')
    } catch (err) {
      setConfigFeedback('error', err.message)
    } finally {
      els.saveConfigBtn.disabled = false
    }
  }

  async function createNewProfile() {
    if (state.isUploading) {
      showToast('当前方案正在上传中，请等待完成或先停止上传后再新建')
      return
    }
    if (state.profileOpInFlight) return
    state.profileOpInFlight = true
    const prevProfileId = state.activeProfileId
    const nextIdx = state.profiles.length + 1
    // Default new profile to domestic Hangzhou if current is overseas, else US Silicon Valley
    const suggestDomestic = !isDomesticRegion(getActiveRegion())
    const region = suggestDomestic ? 'oss-cn-hangzhou' : 'oss-us-west-1'
    const name = suggestDomestic ? `国内方案 ${nextIdx}` : `海外方案 ${nextIdx}`
    try {
      state.workspacesByProfile.set(prevProfileId, captureCurrentWorkspaceSnapshot())
      await autoSaveCurrentProfileIfDirty()
      const data = await callBackend({
        action: 'save_config',
        profile: {
          id: `prof_${Date.now().toString(36)}`,
          name,
          region,
          loginName: '',
          accessKeyId: '',
          accessKeySecret: '',
          bucket: '',
          customDomain: '',
          defaultPrefix: '',
          accelerate: false
        }
      })
      applyConfigState(data, { switchWorkspace: true })
      setConfigFeedback('ok', `已新建方案「${name}」，请填入凭证后点击保存。`)
      els.profileName.focus()
      els.profileName.select()
    } catch (err) {
      setConfigFeedback('error', err.message)
    } finally {
      state.profileOpInFlight = false
    }
  }

  async function switchProfile(profileId) {
    if (!profileId || profileId === state.activeProfileId) return
    if (state.isUploading) {
      showToast('当前方案正在上传中，请等待完成或先停止上传后再切换')
      els.profileSelect.value = state.activeProfileId
      return
    }
    if (state.profileOpInFlight) return
    state.profileOpInFlight = true
    const prevProfileId = state.activeProfileId
    const prevProfileName = els.profileName.value.trim() || state.config.name || '当前方案'
    try {
      state.workspacesByProfile.set(prevProfileId, captureCurrentWorkspaceSnapshot())
      const autoSaved = await autoSaveCurrentProfileIfDirty()
      const data = await callBackend({ action: 'switch_profile', profileId })
      applyConfigState(data, { switchWorkspace: true })
      showToast(
        autoSaved
          ? `已自动保存「${prevProfileName}」，切换至「${data.config.name}」`
          : `已切换方案：${data.config.name}`
      )
    } catch (err) {
      els.profileSelect.value = state.activeProfileId
      setConfigFeedback('error', err.message)
    } finally {
      state.profileOpInFlight = false
    }
  }

  let deleteConfirmArmed = false
  let deleteConfirmTimer = null
  function resetDeleteConfirm() {
    deleteConfirmArmed = false
    clearTimeout(deleteConfirmTimer)
    if (els.deleteProfileBtn) {
      els.deleteProfileBtn.textContent = '删除'
      els.deleteProfileBtn.classList.remove('btn-danger')
      els.deleteProfileBtn.classList.add('btn-ghost')
    }
  }

  async function duplicateCurrentProfile() {
    if (state.isUploading) {
      showToast('当前方案正在上传中，请等待完成或先停止上传后再复制')
      return
    }
    if (state.profileOpInFlight) return
    state.profileOpInFlight = true
    const prevProfileId = state.activeProfileId
    try {
      state.workspacesByProfile.set(prevProfileId, captureCurrentWorkspaceSnapshot())
      await autoSaveCurrentProfileIfDirty()
      const data = await callBackend({
        action: 'duplicate_profile',
        profileId: prevProfileId
      })
      applyConfigState(data, { switchWorkspace: true })
      setConfigFeedback('ok', data.message || '已复制当前方案，可直接修改地域、Bucket 与域名后保存。')
      showToast(`已复制方案：${data.config.name}`)
      els.profileName.focus()
      els.profileName.select()
    } catch (err) {
      setConfigFeedback('error', err.message)
    } finally {
      state.profileOpInFlight = false
    }
  }

  async function removeCurrentProfile() {
    if (state.profiles.length <= 1) return
    if (state.isUploading) {
      showToast('当前方案正在上传中，请先停止上传后再删除')
      return
    }
    if (!deleteConfirmArmed) {
      deleteConfirmArmed = true
      els.deleteProfileBtn.textContent = '确认删除?'
      els.deleteProfileBtn.classList.remove('btn-ghost')
      els.deleteProfileBtn.classList.add('btn-danger')
      clearTimeout(deleteConfirmTimer)
      deleteConfirmTimer = setTimeout(resetDeleteConfirm, 3500)
      return
    }
    resetDeleteConfirm()
    if (state.profileOpInFlight) return
    state.profileOpInFlight = true
    const deletingId = state.activeProfileId
    try {
      const data = await callBackend({
        action: 'delete_profile',
        profileId: deletingId
      })
      state.workspacesByProfile.delete(deletingId)
      applyConfigState(data, { switchWorkspace: true })
      showToast('已删除方案')
    } catch (err) {
      setConfigFeedback('error', err.message)
    } finally {
      state.profileOpInFlight = false
    }
  }

  async function testConnection() {
    els.testConnectionBtn.disabled = true
    els.testConnectionBtn.textContent = '连接中...'
    setConfigFeedback('', '')
    try {
      const data = await callBackend({
        action: 'test_connection',
        profileId: state.activeProfileId,
        credentials: getCredentialsPayload()
      })
      setConfigFeedback('ok', data.message || '连接成功！')
      if (Array.isArray(data.buckets) && data.buckets.length > 0) {
        renderBucketPicker(data.buckets)
      }
    } catch (err) {
      setConfigFeedback('error', err.message)
    } finally {
      els.testConnectionBtn.disabled = false
      els.testConnectionBtn.textContent = '测试连接'
    }
  }

  async function fetchBuckets() {
    els.fetchBucketsBtn.disabled = true
    els.fetchBucketsBtn.textContent = '查询中...'
    setConfigFeedback('', '')
    try {
      const data = await callBackend({
        action: 'list_buckets',
        profileId: state.activeProfileId,
        credentials: getCredentialsPayload()
      })
      if (!data.buckets || data.buckets.length === 0) {
        setConfigFeedback('warn', '当前账号下未查到可见 Bucket，可直接手动输入 Bucket 名称。')
        els.bucketPicker.classList.add('hidden')
      } else {
        renderBucketPicker(data.buckets)
        setConfigFeedback('ok', `已加载 ${data.buckets.length} 个 Bucket（点击可自动同步所属地域）。`)
      }
    } catch (err) {
      setConfigFeedback('error', err.message)
    } finally {
      els.fetchBucketsBtn.disabled = false
      els.fetchBucketsBtn.textContent = '获取列表'
    }
  }

  function renderBucketPicker(buckets) {
    const activeRegion = getActiveRegion()
    const sorted = [...buckets].sort((a, b) => {
      const aMatch = a.region === activeRegion ? 0 : 1
      const bMatch = b.region === activeRegion ? 0 : 1
      return aMatch - bMatch || a.name.localeCompare(b.name)
    })

    els.bucketPicker.innerHTML = sorted
      .map(
        (b) => `
        <button type="button" class="bucket-chip ${b.region === activeRegion ? 'matched' : ''}" data-bucket="${escapeHtml(b.name)}" data-region="${escapeHtml(b.region)}">
          <span>${escapeHtml(b.name)}</span>
          <small>${escapeHtml(b.region)}</small>
        </button>`
      )
      .join('')
    els.bucketPicker.classList.remove('hidden')

    els.bucketPicker.querySelectorAll('.bucket-chip').forEach((btn) => {
      btn.addEventListener('click', () => {
        els.bucket.value = btn.dataset.bucket
        if (btn.dataset.region) {
          applyRegionToSelect(btn.dataset.region)
        }
        els.bucketPicker.classList.add('hidden')
        refreshHeaderAndDomainUI()
        renderFileTable()
        showToast(`已选择 Bucket: ${btn.dataset.bucket}`)
      })
    })
  }

  // ---------------- RAM Text / CSV Parser ----------------
  function parseRamCredentials() {
    const raw = els.ramPasteInput.value.trim()
    if (!raw) {
      showToast('请先粘贴阿里云 RAM 文本或 CSV 内容')
      return
    }

    let loginName = ''
    let akId = ''
    let akSecret = ''

    const loginMatch = raw.match(/(?:登录名称|User\s*Name|UserPrincipalName)\s*[:：,\t]\s*([^\s,]+)/i)
    if (loginMatch) loginName = loginMatch[1].trim()

    const akMatch = raw.match(/(?:AccessKey\s*ID|AccessKeyId)\s*[:：,\t]\s*([A-Za-z0-9]+)/i)
    if (akMatch) akId = akMatch[1].trim()

    const skMatch = raw.match(/(?:AccessKey\s*Secret|AccessKeySecret)\s*[:：,\t]\s*([A-Za-z0-9]+)/i)
    if (skMatch) akSecret = skMatch[1].trim()

    if (!akId || !akSecret) {
      const lines = raw
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean)
      for (const line of lines) {
        const cols = line.split(/[,\t]+/).map((c) => c.trim().replace(/^"|"$/g, ''))
        const akIdx = cols.findIndex((c) => /^LTAI[A-Za-z0-9]{12,}$/.test(c))
        if (akIdx !== -1) {
          akId = cols[akIdx]
          if (cols[akIdx + 1] && cols[akIdx + 1].length >= 16) {
            akSecret = cols[akIdx + 1]
          }
          if (!loginName && akIdx > 0 && cols[0] && !/user\s*name/i.test(cols[0])) {
            loginName = cols[0]
          }
          break
        }
      }
    }

    if (!akId) {
      const ltai = raw.match(/\b(LTAI[A-Za-z0-9]{12,32})\b/)
      if (ltai) akId = ltai[1]
    }

    let filled = 0
    if (loginName) {
      els.loginName.value = loginName
      filled += 1
    }
    if (akId) {
      els.accessKeyId.value = akId
      filled += 1
    }
    if (akSecret) {
      els.accessKeySecret.value = akSecret
      filled += 1
    }

    if (filled === 0) {
      showToast('未识别出有效凭证，请手动填入下方表单')
      return
    }

    els.ramPasteBox.classList.add('hidden')
    els.ramPasteInput.value = ''
    refreshHeaderAndDomainUI()
    showToast(`已自动识别并填入 ${filled} 项信息，请核对后点击「保存配置」`)
  }

  // ---------------- Source Inspection (Zero-Copy Local Paths) ----------------
  function setZipError(msg) {
    if (!msg) {
      els.zipErrorAlert.className = 'alert hidden mt-10'
      els.zipErrorAlert.textContent = ''
      return
    }
    els.zipErrorAlert.className = 'alert alert-error mt-10'
    els.zipErrorAlert.textContent = msg
  }

  async function inspectPaths(paths) {
    const cleanPaths = (Array.isArray(paths) ? paths : [paths]).filter(Boolean)
    if (cleanPaths.length === 0) return
    if (state.isUploading) {
      showToast('正在上传中，请等待完成或先停止上传')
      return
    }

    setZipError('')
    els.dropzoneIdle.classList.add('hidden')
    els.dropzoneLoading.classList.remove('hidden')

    try {
      const data = await callBackend({ action: 'inspect', paths: cleanPaths })
      state.sourceSession = data
      state.fileStatuses.clear()
      state.selectedIds.clear()

      for (const item of data.files) {
        if (!els.optIgnoreJunk.checked || !item.isJunk) {
          state.selectedIds.add(item.id)
        }
        state.fileStatuses.set(item.id, { status: 'pending' })
      }

      if (data.commonRootFolder) {
        els.optStripRootWrap.classList.remove('hidden')
        els.optStripRoot.disabled = false
        els.optStripRoot.checked = true
        els.optStripRootLabel.textContent = `去除顶层单目录（${data.commonRootFolder}/）`
      } else {
        els.optStripRoot.checked = false
        els.optStripRoot.disabled = true
        els.optStripRootLabel.textContent = '去除顶层单目录（无统一顶层目录）'
      }

      els.sourceTypeTag.textContent = data.sourceType === 'zip' ? 'ZIP' : '本地文件'
      els.zipFileName.textContent = data.zipName
      const sizeText =
        data.sourceType === 'zip'
          ? `压缩包 ${formatBytes(data.zipSize)} · 有效文件 ${data.totalFiles} 个（解压后 ${formatBytes(data.totalUncompressedSize)}）`
          : `有效文件 ${data.totalFiles} 个 · 共 ${formatBytes(data.totalUncompressedSize)}`
      els.zipMetaText.textContent = `${sizeText}${data.junkCount ? ` · 忽略垃圾 ${data.junkCount} 个` : ''}`
      els.zipSummary.classList.remove('hidden')
      els.btnPrefixZipName.classList.remove('hidden')
      els.previewPanel.classList.remove('hidden')
      els.retryFailedBtn.classList.add('hidden')
      els.progressWrap.classList.add('hidden')

      renderFileTable()
      showToast(`已解析 ${data.totalFiles} 个文件，请核对路径后点击上传`)
    } catch (err) {
      setZipError(err.message)
    } finally {
      els.dropzoneLoading.classList.add('hidden')
      els.dropzoneIdle.classList.remove('hidden')
    }
  }

  async function pickZipFile() {
    const picked = await tb.pickPath({
      title: '选择要上传到阿里云 OSS 的 ZIP 压缩包',
      mode: 'file',
      filters: [{ name: 'ZIP 压缩包', extensions: ['zip'] }]
    })
    if (picked) await inspectPaths([picked])
  }

  async function pickFolder() {
    const picked = await tb.pickPath({
      title: '选择要批量上传的本地文件夹',
      mode: 'directory'
    })
    if (picked) await inspectPaths([picked])
  }

  async function pickMultipleFiles() {
    const picked = await tb.pickPaths({
      title: '选择一个或多个本地文件上传到 OSS',
      mode: 'file'
    })
    if (Array.isArray(picked) && picked.length > 0) {
      await inspectPaths(picked)
    }
  }

  function clearSourceSession() {
    state.sourceSession = null
    state.selectedIds.clear()
    state.fileStatuses.clear()
    state.lastBatchResult = null
    els.zipSummary.classList.add('hidden')
    els.btnPrefixZipName.classList.add('hidden')
    els.previewPanel.classList.add('hidden')
    els.collisionWarning.classList.add('hidden')
    els.progressWrap.classList.add('hidden')
    els.retryFailedBtn.classList.add('hidden')
    els.resultPanel.classList.add('hidden')
    els.fileTableBody.innerHTML = ''
    els.resultOutputArea.value = ''
    els.resultTableBody.innerHTML = ''
    setZipError('')
  }

  // ---------------- Preview Table ----------------
  function getVisibleFiles() {
    if (!state.sourceSession) return []
    const keyword = els.fileSearchInput.value.trim().toLowerCase()
    const ignoreJunk = els.optIgnoreJunk.checked
    return state.sourceSession.files.filter((f) => {
      if (ignoreJunk && f.isJunk) return false
      if (!keyword) return true
      const targetPath = computeTargetObjectPath(f).toLowerCase()
      return f.name.toLowerCase().includes(keyword) || targetPath.includes(keyword)
    })
  }

  function renderFileTable() {
    if (!state.sourceSession) return
    const visible = getVisibleFiles()

    const pathCounts = new Map()
    let selectedBytes = 0
    for (const f of state.sourceSession.files) {
      if (!state.selectedIds.has(f.id)) continue
      if (els.optIgnoreJunk.checked && f.isJunk) continue
      selectedBytes += f.size || 0
      const p = computeTargetObjectPath(f)
      pathCounts.set(p, (pathCounts.get(p) || 0) + 1)
    }
    const collisions = [...pathCounts.entries()].filter(([, count]) => count > 1)
    if (collisions.length > 0) {
      els.collisionWarning.textContent = `注意：检测到 ${collisions.length} 组重名目标路径（例如 ${collisions[0][0]}），后上传的文件将覆盖先上传的文件。建议取消「扁平化」或调整重名文件。`
      els.collisionWarning.classList.remove('hidden')
    } else {
      els.collisionWarning.classList.add('hidden')
    }

    const activeSelectedCount = state.sourceSession.files.filter(
      (f) => state.selectedIds.has(f.id) && (!els.optIgnoreJunk.checked || !f.isJunk)
    ).length

    els.selectionSummary.textContent = `已选 ${activeSelectedCount} 个文件 · 共 ${formatBytes(selectedBytes)}`
    els.startUploadBtn.disabled = state.isUploading || activeSelectedCount === 0
    els.dryRunBtn.disabled = state.isUploading || activeSelectedCount === 0

    const allVisibleSelected =
      visible.length > 0 && visible.every((f) => state.selectedIds.has(f.id))
    els.masterCheckbox.checked = allVisibleSelected

    if (visible.length === 0) {
      els.fileTableBody.innerHTML =
        '<tr><td colspan="5" style="text-align:center;color:var(--tb-text-3);padding:24px;">没有匹配的文件</td></tr>'
      return
    }

    els.fileTableBody.innerHTML = visible
      .map((f) => {
        const checked = state.selectedIds.has(f.id) ? 'checked' : ''
        const targetPath = computeTargetObjectPath(f)
        const previewUrl = buildUrlFromPath(targetPath)
        const st = state.fileStatuses.get(f.id) || { status: 'pending' }

        let statusHtml = '<span class="status-tag status-pending">待上传</span>'
        if (st.status === 'uploading') {
          statusHtml = '<span class="status-tag status-uploading">上传中...</span>'
        } else if (st.status === 'done') {
          statusHtml = '<span class="status-tag status-done">已上传</span>'
        } else if (st.status === 'error') {
          statusHtml = `<span class="status-tag status-error">失败</span><div class="error-tip">${escapeHtml(st.error || '')}</div>`
        }

        const displayUrl =
          st.status === 'done' && st.result
            ? els.optEncodeUrl.checked
              ? st.result.url
              : st.result.rawUrl
            : previewUrl

        return `
          <tr data-file-id="${f.id}" class="${f.isJunk ? 'is-junk' : ''}">
            <td class="col-check">
              <input type="checkbox" class="row-checkbox" data-id="${f.id}" ${checked} ${state.isUploading ? 'disabled' : ''} />
            </td>
            <td>
              <div class="file-name-cell">${escapeHtml(f.name)}</div>
              <div class="file-mime">${escapeHtml(f.contentType)}</div>
            </td>
            <td>
              <div class="path-line">${escapeHtml(targetPath)}</div>
              <div class="url-line">${
                st.status === 'done'
                  ? `<a class="url-link" data-open-url="${escapeHtml(displayUrl)}" href="#">${escapeHtml(displayUrl)}</a>`
                  : escapeHtml(displayUrl)
              }</div>
            </td>
            <td class="col-size">${formatBytes(f.size)}</td>
            <td class="col-status" id="status-cell-${f.id}">${statusHtml}</td>
          </tr>`
      })
      .join('')

    els.fileTableBody.querySelectorAll('.row-checkbox').forEach((cb) => {
      cb.addEventListener('change', () => {
        const id = Number(cb.dataset.id)
        if (cb.checked) state.selectedIds.add(id)
        else state.selectedIds.delete(id)
        renderFileTable()
      })
    })

    els.fileTableBody.querySelectorAll('.url-link').forEach((a) => {
      a.addEventListener('click', (e) => {
        e.preventDefault()
        openExternalUrl(a.dataset.openUrl)
      })
    })
  }

  function updateSingleRowStatus(id) {
    const cell = document.getElementById(`status-cell-${id}`)
    if (!cell) return
    const st = state.fileStatuses.get(id) || { status: 'pending' }
    if (st.status === 'uploading') {
      cell.innerHTML = '<span class="status-tag status-uploading">上传中...</span>'
    } else if (st.status === 'done') {
      cell.innerHTML = '<span class="status-tag status-done">已上传</span>'
    } else if (st.status === 'error') {
      cell.innerHTML = `<span class="status-tag status-error">失败</span><div class="error-tip">${escapeHtml(st.error || '')}</div>`
    } else {
      cell.innerHTML = '<span class="status-tag status-pending">待上传</span>'
    }
  }

  // ---------------- Streaming Upload Execution ----------------
  function handleUploadEvent(ev) {
    if (ev.type === 'file_start') {
      state.fileStatuses.set(ev.id, { status: 'uploading' })
      updateSingleRowStatus(ev.id)
    } else if (ev.type === 'file_done') {
      state.fileStatuses.set(ev.file.id, { status: 'done', result: ev.file })
      updateSingleRowStatus(ev.file.id)
      const pct = Math.round((ev.completed / Math.max(1, ev.total)) * 100)
      els.progressBar.style.width = `${pct}%`
      els.progressPercent.textContent = `${pct}%`
      els.progressText.textContent = `已完成 ${ev.completed} / ${ev.total}：${ev.file.name}`
    } else if (ev.type === 'file_error') {
      state.fileStatuses.set(ev.file.id, { status: 'error', error: ev.file.error })
      updateSingleRowStatus(ev.file.id)
      const pct = Math.round((ev.completed / Math.max(1, ev.total)) * 100)
      els.progressBar.style.width = `${pct}%`
      els.progressPercent.textContent = `${pct}%`
      els.progressText.textContent = `处理 ${ev.completed} / ${ev.total}（${ev.file.name} 失败）`
    } else if (ev.type === 'complete') {
      els.progressBar.style.width = '100%'
      els.progressBar.classList.add('done')
      els.progressPercent.textContent = '100%'
      const secs = ((ev.durationMs || 0) / 1000).toFixed(2)
      els.progressText.textContent = `${ev.dryRun ? '[模拟模式] ' : ''}完成！成功 ${ev.succeededCount} 个，失败 ${ev.failedCount} 个，耗时 ${secs}s`
    }
  }

  function processStreamChunk(text) {
    state.streamLineBuffer += String(text || '')
    const lines = state.streamLineBuffer.split(/\r?\n/)
    state.streamLineBuffer = lines.pop() || ''
    for (const line of lines) {
      const trimmed = line.trim()
      if (!trimmed.startsWith(STREAM_PREFIX)) continue
      try {
        const ev = JSON.parse(trimmed.slice(STREAM_PREFIX.length))
        handleUploadEvent(ev)
      } catch {
        // ignore malformed stream line
      }
    }
  }

  async function runBatchUpload({ dryRun = false, onlyFileIds = null } = {}) {
    if (!state.sourceSession || state.isUploading) return

    const creds = getCredentialsPayload()
    if (!dryRun) {
      const hasSecret = Boolean(creds.accessKeySecret) || state.config.hasAccessKeySecret
      if (!creds.accessKeyId || !hasSecret) {
        setConfigFeedback('error', '请先在左侧填写 AccessKey ID 和 AccessKey Secret')
        els.accessKeyId.focus()
        return
      }
      if (!creds.bucket) {
        setConfigFeedback('error', '请先在左侧填写目标 Bucket 名称')
        els.bucket.focus()
        return
      }
    }

    const idsToUpload = onlyFileIds
      ? onlyFileIds
      : state.sourceSession.files
          .filter((f) => state.selectedIds.has(f.id) && (!els.optIgnoreJunk.checked || !f.isJunk))
          .map((f) => f.id)

    if (idsToUpload.length === 0) {
      showToast('请至少勾选一个要上传的文件')
      return
    }

    state.isUploading = true
    state.streamLineBuffer = ''
    setZipError('')
    els.startUploadBtn.disabled = true
    els.dryRunBtn.disabled = true
    els.retryFailedBtn.classList.add('hidden')
    els.cancelUploadBtn.classList.remove('hidden')
    els.progressWrap.classList.remove('hidden')
    els.progressBar.classList.remove('done')
    els.progressBar.style.width = '2%'
    els.progressText.textContent = dryRun
      ? `正在模拟校验 ${idsToUpload.length} 个文件...`
      : `正在向 ${creds.region} / ${creds.bucket} 并发上传 ${idsToUpload.length} 个文件...`
    els.progressPercent.textContent = '0%'

    for (const id of idsToUpload) {
      state.fileStatuses.set(id, { status: 'pending' })
    }
    renderFileTable()

    try {
      const res = await tb.runScript({
        action: 'upload',
        sourceType: state.sourceSession.sourceType,
        zipPath: state.sourceSession.zipPath,
        sourcePaths: state.sourceSession.sourcePaths,
        folder: normalizeFolder(els.targetFolder.value),
        customDomain: els.customDomain.value.trim(),
        profileId: state.activeProfileId,
        selectedFileIds: idsToUpload,
        ignoreJunk: els.optIgnoreJunk.checked,
        stripRoot: els.optStripRoot.checked,
        flatten: els.optFlatten.checked,
        concurrency: Number(els.concurrency.value) || 5,
        cacheControl: els.cacheControl.value,
        forbidOverwrite: els.forbidOverwrite.checked,
        dryRun,
        credentials: creds
      })

      if (res.cancelled) {
        els.progressText.textContent = '上传已手动中止'
        showToast('上传已中止')
        return
      }
      if (!res.ok) {
        throw new Error(res.error || res.stderr || '批量上传失败')
      }
      let finalPayload = res.result
      if (!finalPayload || typeof finalPayload !== 'object') {
        throw new Error('上传脚本未返回有效结果')
      }
      if (finalPayload.ok === false && finalPayload.error && !Array.isArray(finalPayload.files)) {
        throw new Error(finalPayload.error)
      }

      if (
        onlyFileIds &&
        state.lastBatchResult &&
        state.lastBatchResult.zipPath === finalPayload.zipPath
      ) {
        const mergedMap = new Map()
        for (const f of state.lastBatchResult.files || []) mergedMap.set(f.id, f)
        for (const f of finalPayload.files || []) mergedMap.set(f.id, f)
        const mergedFiles = [...mergedMap.values()].sort((a, b) => a.id - b.id)
        finalPayload = {
          ...finalPayload,
          files: mergedFiles,
          urls: mergedFiles.map((f) => f.url),
          rawUrls: mergedFiles.map((f) => f.rawUrl),
          succeededCount: mergedFiles.length
        }
      }

      state.lastBatchResult = finalPayload
      renderResultPanel(finalPayload)

      if (Array.isArray(finalPayload.history)) {
        state.history = finalPayload.history
        renderHistory()
      }

      if (finalPayload.failedCount > 0) {
        els.retryFailedBtn.textContent = `仅重试失败项 (${finalPayload.failedCount})`
        els.retryFailedBtn.classList.remove('hidden')
        showToast(`完成：成功 ${finalPayload.succeededCount}，失败 ${finalPayload.failedCount}`)
      } else {
        els.retryFailedBtn.classList.add('hidden')
        showToast(
          dryRun
            ? `模拟校验完成：共 ${finalPayload.succeededCount} 个文件`
            : `全部 ${finalPayload.succeededCount} 个文件已上传成功！`
        )
      }
    } catch (err) {
      setZipError(err.message)
      els.progressText.textContent = `上传中断：${err.message}`
    } finally {
      state.isUploading = false
      els.cancelUploadBtn.classList.add('hidden')
      renderFileTable()
    }
  }

  // ---------------- Result Output Panel ----------------
  function getResultUrls(result) {
    const useEncoded = els.optEncodeUrl.checked
    return (result.files || []).map((f) => (useEncoded ? f.url : f.rawUrl))
  }

  function buildFormattedOutput(result, tab) {
    const useEncoded = els.optEncodeUrl.checked
    const files = result.files || []

    if (tab === 'urls') {
      return getResultUrls(result).join('\n')
    }
    if (tab === 'json-array') {
      return JSON.stringify(getResultUrls(result), null, 2)
    }
    if (tab === 'json-map') {
      const mapObj = {}
      for (const f of files) {
        mapObj[f.path] = useEncoded ? f.url : f.rawUrl
      }
      return JSON.stringify(mapObj, null, 2)
    }
    if (tab === 'json-full') {
      return JSON.stringify(
        {
          domain: result.domain,
          folder: result.folder,
          region: result.region,
          bucket: result.bucket,
          dryRun: result.dryRun,
          count: files.length,
          failedCount: result.failedCount || 0,
          files: files.map((f) => ({
            name: f.name,
            path: f.path,
            url: useEncoded ? f.url : f.rawUrl,
            size: f.size,
            contentType: f.contentType
          }))
        },
        null,
        2
      )
    }
    return ''
  }

  function renderResultPanel(result) {
    if (!result) return
    els.resultPanel.classList.remove('hidden')

    const secs = ((result.durationMs || 0) / 1000).toFixed(2)
    els.resultTitle.textContent = result.dryRun
      ? '3. 模拟验证结果（未真实写入 OSS）'
      : '3. 上传结果与返回 URL'
    els.resultSubtitle.textContent = `域名：${result.domain || '未配置'} · 目录：${result.folder || '/'} · 地域：${result.region || '-'} · 成功 ${result.succeededCount} 个${result.failedCount ? ` · 失败 ${result.failedCount} 个` : ''} · 耗时 ${secs}s`

    const tab = state.activeResultTab
    if (tab === 'table') {
      els.resultTextView.classList.add('hidden')
      els.resultTableView.classList.remove('hidden')
      const useEncoded = els.optEncodeUrl.checked
      els.resultTableBody.innerHTML = (result.files || [])
        .map((f) => {
          const finalUrl = useEncoded ? f.url : f.rawUrl
          return `
            <tr>
              <td><div class="file-name-cell">${escapeHtml(f.name)}</div><div class="file-mime">${formatBytes(f.size)}</div></td>
              <td><div class="path-line">${escapeHtml(f.path)}</div></td>
              <td><div class="url-line"><a class="url-link" data-open-url="${escapeHtml(finalUrl)}" href="#">${escapeHtml(finalUrl)}</a></div></td>
              <td class="col-action">
                <button type="button" class="btn btn-xs copy-single-url" data-url="${escapeHtml(finalUrl)}">复制 URL</button>
              </td>
            </tr>`
        })
        .join('')

      els.resultTableBody.querySelectorAll('.copy-single-url').forEach((btn) => {
        btn.addEventListener('click', () => copyText(btn.dataset.url, '已复制单条 URL'))
      })
      els.resultTableBody.querySelectorAll('.url-link').forEach((a) => {
        a.addEventListener('click', (e) => {
          e.preventDefault()
          openExternalUrl(a.dataset.openUrl)
        })
      })
    } else {
      els.resultTableView.classList.add('hidden')
      els.resultTextView.classList.remove('hidden')
      els.resultOutputArea.value = buildFormattedOutput(result, tab)
    }
  }

  // ---------------- History ----------------
  function renderHistory() {
    els.historyCountBadge.textContent = String(state.history.length)
    if (state.history.length === 0) {
      els.historyList.innerHTML =
        '<div style="color:var(--tb-text-3);text-align:center;padding:36px 0;">暂无上传历史记录</div>'
      return
    }

    els.historyList.innerHTML = state.history
      .map((h) => {
        const area = isDomesticRegion(h.region) ? '国内' : '海外'
        return `
        <div class="history-item">
          <div class="history-item-head">
            <strong>${escapeHtml(h.zipName)}</strong>
            <span class="status-tag status-done">${h.count} 个文件</span>
          </div>
          <div class="history-item-meta">
            <div>时间：${escapeHtml(h.time)}</div>
            <div>目标：${escapeHtml(h.bucket)} (${area} · ${escapeHtml(h.region)}) / ${escapeHtml(h.folder || '根目录')}</div>
            <div>域名：${escapeHtml(h.domain)}</div>
          </div>
          <div class="history-item-actions">
            <button type="button" class="btn btn-primary btn-xs history-copy" data-id="${escapeHtml(h.id)}">复制全部 URL</button>
            <button type="button" class="btn btn-xs history-view" data-id="${escapeHtml(h.id)}">载入到结果区</button>
          </div>
        </div>`
      })
      .join('')

    els.historyList.querySelectorAll('.history-copy').forEach((btn) => {
      btn.addEventListener('click', () => {
        const item = state.history.find((h) => h.id === btn.dataset.id)
        if (!item) return
        const urls = item.files.map((f) => (els.optEncodeUrl.checked ? f.url : f.rawUrl)).join('\n')
        copyText(urls, `已复制 ${item.count} 条历史 URL`)
      })
    })

    els.historyList.querySelectorAll('.history-view').forEach((btn) => {
      btn.addEventListener('click', () => {
        const item = state.history.find((h) => h.id === btn.dataset.id)
        if (!item) return
        state.lastBatchResult = {
          ...item,
          succeededCount: item.count,
          failedCount: 0,
          durationMs: 0,
          dryRun: false
        }
        renderResultPanel(state.lastBatchResult)
        closeHistoryDrawer()
        els.resultPanel.scrollIntoView({ behavior: 'smooth', block: 'start' })
      })
    })
  }

  function openHistoryDrawer() {
    els.historyBackdrop.classList.remove('hidden')
    els.historyDrawer.classList.remove('hidden')
  }

  function closeHistoryDrawer() {
    els.historyBackdrop.classList.add('hidden')
    els.historyDrawer.classList.add('hidden')
  }

  // ---------------- Event Bindings ----------------
  function bindEvents() {
    // Profiles
    els.profileSelect.addEventListener('change', () => switchProfile(els.profileSelect.value))
    els.newProfileBtn.addEventListener('click', createNewProfile)
    els.topNewProfileBtn.addEventListener('click', createNewProfile)
    els.duplicateProfileBtn.addEventListener('click', duplicateCurrentProfile)
    els.deleteProfileBtn.addEventListener('click', removeCurrentProfile)
    els.profileName.addEventListener('input', refreshHeaderAndDomainUI)
    if (els.profileTabsBar) {
      els.profileTabsBar.addEventListener(
        'wheel',
        (e) => {
          if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
            els.profileTabsBar.scrollLeft += e.deltaY
            e.preventDefault()
          }
        },
        { passive: false }
      )
    }

    // Config form
    els.configForm.addEventListener('submit', saveConfig)
    els.testConnectionBtn.addEventListener('click', testConnection)
    els.fetchBucketsBtn.addEventListener('click', fetchBuckets)

    els.toggleSecretVisibility.addEventListener('click', () => {
      const isHidden = els.accessKeySecret.type === 'password'
      els.accessKeySecret.type = isHidden ? 'text' : 'password'
      els.toggleSecretVisibility.textContent = isHidden ? '隐藏' : '显示'
    })

    els.regionSelect.addEventListener('change', () => {
      const isCustom = els.regionSelect.value === '__custom__'
      els.customRegionInput.classList.toggle('hidden', !isCustom)
      if (isCustom) els.customRegionInput.focus()
      refreshHeaderAndDomainUI()
      renderFileTable()
    })

    ;[
      els.loginName,
      els.accessKeyId,
      els.accessKeySecret,
      els.bucket,
      els.customDomain,
      els.customRegionInput
    ].forEach((el) => {
      el.addEventListener('input', () => {
        refreshHeaderAndDomainUI()
        renderFileTable()
      })
    })

    ;[els.accelerate, els.concurrency, els.cacheControl, els.forbidOverwrite].forEach((el) => {
      el.addEventListener('change', refreshHeaderAndDomainUI)
    })

    // RAM paste box
    els.toggleRamPasteBtn.addEventListener('click', () => {
      els.ramPasteBox.classList.toggle('hidden')
      if (!els.ramPasteBox.classList.contains('hidden')) els.ramPasteInput.focus()
    })
    els.closeRamPasteBtn.addEventListener('click', () => els.ramPasteBox.classList.add('hidden'))
    els.parseRamBtn.addEventListener('click', parseRamCredentials)

    // Folder & prefix helpers (auto-sync defaultPrefix to active profile so MCP/Manbo uses the exact typed folder)
    let prefixSyncTimer = null
    const scheduleSyncDefaultPrefix = () => {
      if (prefixSyncTimer) clearTimeout(prefixSyncTimer)
      const targetProfileId = state.activeProfileId
      const nextPrefix = normalizeFolder(els.targetFolder.value)
      prefixSyncTimer = setTimeout(async () => {
        prefixSyncTimer = null
        if (state.uploading) return
        try {
          const updated = await callBackend({
            action: 'save_default_prefix',
            profileId: targetProfileId,
            defaultPrefix: nextPrefix
          })
          if (updated && updated.config && state.activeProfileId === updated.activeProfileId) {
            state.config = updated.config
            if (Array.isArray(updated.profiles)) state.profiles = updated.profiles
          }
        } catch {
          // Ignore silent sync errors
        }
      }, 450)
    }

    els.targetFolder.addEventListener('input', () => {
      refreshHeaderAndDomainUI()
      renderFileTable()
      scheduleSyncDefaultPrefix()
    })

    els.btnPrefixToday.addEventListener('click', () => {
      const now = new Date()
      const y = now.getFullYear()
      const m = String(now.getMonth() + 1).padStart(2, '0')
      const d = String(now.getDate()).padStart(2, '0')
      const current = normalizeFolder(els.targetFolder.value)
      const segment = `${y}/${m}/${d}`
      els.targetFolder.value = current ? `${current}/${segment}` : segment
      refreshHeaderAndDomainUI()
      renderFileTable()
      scheduleSyncDefaultPrefix()
    })

    els.btnPrefixTimestamp.addEventListener('click', () => {
      const now = new Date()
      const pad = (v) => String(v).padStart(2, '0')
      const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
      const current = normalizeFolder(els.targetFolder.value)
      els.targetFolder.value = current ? `${current}/${stamp}` : stamp
      refreshHeaderAndDomainUI()
      renderFileTable()
      scheduleSyncDefaultPrefix()
    })

    els.btnPrefixZipName.addEventListener('click', () => {
      if (!state.sourceSession) return
      const base = state.sourceSession.zipName.replace(/\.zip$/i, '').trim()
      const current = normalizeFolder(els.targetFolder.value)
      els.targetFolder.value = current ? `${current}/${base}` : base
      refreshHeaderAndDomainUI()
      renderFileTable()
      scheduleSyncDefaultPrefix()
    })

    els.btnPrefixClear.addEventListener('click', () => {
      els.targetFolder.value = ''
      refreshHeaderAndDomainUI()
      renderFileTable()
      scheduleSyncDefaultPrefix()
    })

    ;[els.optIgnoreJunk, els.optStripRoot, els.optFlatten, els.optEncodeUrl].forEach((cb) => {
      cb.addEventListener('change', () => {
        if (cb === els.optIgnoreJunk && state.sourceSession) {
          for (const f of state.sourceSession.files) {
            if (f.isJunk) {
              if (els.optIgnoreJunk.checked) state.selectedIds.delete(f.id)
              else state.selectedIds.add(f.id)
            }
          }
        }
        saveUiPrefs()
        renderFileTable()
        if (state.lastBatchResult) renderResultPanel(state.lastBatchResult)
      })
    })

    // Native File Pickers
    els.pickZipBtn.addEventListener('click', (e) => {
      e.stopPropagation()
      pickZipFile()
    })
    els.pickFolderBtn.addEventListener('click', (e) => {
      e.stopPropagation()
      pickFolder()
    })
    els.pickFilesBtn.addEventListener('click', (e) => {
      e.stopPropagation()
      pickMultipleFiles()
    })
    els.dropzone.addEventListener('click', (e) => {
      if (e.target.closest('button')) return
      pickZipFile()
    })
    els.dropzone.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault()
        pickZipFile()
      }
    })
    els.changeZipBtn.addEventListener('click', pickZipFile)
    els.clearZipBtn.addEventListener('click', clearSourceSession)

    // File selection & search
    els.fileSearchInput.addEventListener('input', renderFileTable)
    els.masterCheckbox.addEventListener('change', () => {
      for (const f of getVisibleFiles()) {
        if (els.masterCheckbox.checked) state.selectedIds.add(f.id)
        else state.selectedIds.delete(f.id)
      }
      renderFileTable()
    })
    els.selectAllBtn.addEventListener('click', () => {
      for (const f of getVisibleFiles()) state.selectedIds.add(f.id)
      renderFileTable()
    })
    els.deselectAllBtn.addEventListener('click', () => {
      for (const f of getVisibleFiles()) state.selectedIds.delete(f.id)
      renderFileTable()
    })

    // Upload buttons
    els.startUploadBtn.addEventListener('click', () => runBatchUpload({ dryRun: false }))
    els.dryRunBtn.addEventListener('click', () => runBatchUpload({ dryRun: true }))
    els.cancelUploadBtn.addEventListener('click', async () => {
      if (tb && typeof tb.cancelRun === 'function') {
        await tb.cancelRun()
      }
    })
    els.retryFailedBtn.addEventListener('click', () => {
      const failedIds = []
      for (const [id, st] of state.fileStatuses.entries()) {
        if (st.status === 'error') failedIds.push(id)
      }
      if (failedIds.length > 0) {
        runBatchUpload({ dryRun: false, onlyFileIds: failedIds })
      }
    })

    // Result tabs & copy/export
    document.querySelectorAll('.tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.tab-btn').forEach((b) => b.classList.remove('active'))
        btn.classList.add('active')
        state.activeResultTab = btn.dataset.tab
        if (state.lastBatchResult) renderResultPanel(state.lastBatchResult)
      })
    })

    els.copyCurrentOutputBtn.addEventListener('click', () => {
      if (!state.lastBatchResult) return
      const text =
        state.activeResultTab === 'table'
          ? buildFormattedOutput(state.lastBatchResult, 'urls')
          : els.resultOutputArea.value
      copyText(text, '已复制全部返回结果')
    })

    els.downloadJsonBtn.addEventListener('click', async () => {
      if (!state.lastBatchResult) return
      const jsonStr = buildFormattedOutput(state.lastBatchResult, 'json-full')
      try {
        if (tb && typeof tb.saveFile === 'function') {
          const saved = await tb.saveFile({
            text: jsonStr,
            defaultName: `oss-urls-${Date.now()}.json`,
            filters: [{ name: 'JSON 文件', extensions: ['json'] }]
          })
          if (saved && saved.ok) showToast('已导出 JSON 文件')
          return
        }
      } catch (err) {
        showToast(`导出失败：${err.message}`)
      }
    })

    // History drawer
    els.toggleHistoryBtn.addEventListener('click', openHistoryDrawer)
    els.closeHistoryBtn.addEventListener('click', closeHistoryDrawer)
    els.historyBackdrop.addEventListener('click', closeHistoryDrawer)
    els.clearHistoryBtn.addEventListener('click', async () => {
      try {
        const data = await callBackend({ action: 'clear_history' })
        state.history = data.history || []
        renderHistory()
        showToast('历史记录已清空')
      } catch (err) {
        showToast(`清空失败：${err.message}`)
      }
    })

    // ToolBox Bridge hooks
    if (tb) {
      if (typeof tb.onStream === 'function') {
        tb.onStream((ev) => {
          if (ev && ev.stream === 'stdout' && ev.data) {
            processStreamChunk(ev.data)
          }
        })
      }
      if (typeof tb.onFilesDrop === 'function') {
        tb.onFilesDrop((paths) => {
          if (Array.isArray(paths) && paths.length > 0) {
            inspectPaths(paths)
          }
        })
      }
      if (typeof tb.onAction === 'function') {
        tb.onAction((actionId) => {
          if (actionId === 'pick-zip') {
            pickZipFile()
          }
        })
      }
      if (typeof tb.onMcpDataChanged === 'function') {
        tb.onMcpDataChanged(() => {
          loadServerConfig()
        })
      }
    }
  }

  // ---------------- Boot ----------------
  bindEvents()
  loadServerConfig()
})()

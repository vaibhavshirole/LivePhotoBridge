// LivePhotoBridge Web — Client-side Muxing & Sharing Engine

// Robust WebRTC configuration for P2P mobile transfer
const PEER_CONFIG = {
  debug: 2,
  config: {
    iceServers: [
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: 'stun:stun1.l.google.com:19302' },
      { urls: 'stun:stun2.l.google.com:19302' },
      { urls: 'stun:stun3.l.google.com:19302' },
      { urls: 'stun:stun4.l.google.com:19302' },
      { urls: 'stun:stun.cloudflare.com:3478' }
    ],
    iceCandidatePoolSize: 10
  }
};

let serverInfo = null;

function getActiveLanIp() {
  if (serverInfo && serverInfo.ip && serverInfo.ip !== 'localhost' && serverInfo.ip !== '127.0.0.1') {
    return serverInfo.ip;
  }
  const inputEl = document.getElementById('lanIpInput');
  if (inputEl && inputEl.value.trim()) {
    return inputEl.value.trim();
  }
  try {
    const saved = localStorage.getItem('bridge_lan_ip');
    if (saved && saved !== '127.0.0.1' && saved !== 'localhost') {
      return saved;
    }
  } catch (_) {}
  return null;
}

document.addEventListener('DOMContentLoaded', async () => {
  const urlParams = new URLSearchParams(window.location.search);
  const targetHostIp = urlParams.get('ip');

  // Check if local bridge server is reachable (current origin, target IP, or local daemon)
  const candidateOrigins = [];
  if (window.location.origin && window.location.origin.startsWith('http')) {
    candidateOrigins.push('');
  }
  if (targetHostIp && targetHostIp !== '127.0.0.1' && targetHostIp !== 'localhost') {
    candidateOrigins.push(`http://${targetHostIp}:3000`);
  }
  candidateOrigins.push('http://127.0.0.1:3000');

  for (const origin of candidateOrigins) {
    try {
      const res = await fetch(`${origin}/api/network-ip`, { mode: 'cors' });
      if (res.ok) {
        serverInfo = await res.json();
        console.log(`Bridge Server detected on ${origin || 'current origin'}:`, serverInfo);
        break;
      }
    } catch (_) {}
  }

  if (!serverInfo) {
    console.log('Running in static standalone browser mode (no local bridge server).');
  }

  if (serverInfo && serverInfo.ip && serverInfo.ip !== 'localhost' && serverInfo.ip !== '127.0.0.1') {
    try { localStorage.setItem('bridge_lan_ip', serverInfo.ip); } catch (_) {}
  }

  // Pre-fill LAN IP input if available
  const initialLanIp = getActiveLanIp();
  const lanIpInputEl = document.getElementById('lanIpInput');
  const lanIpNoteEl = document.getElementById('lanIpSourceNote');
  if (lanIpInputEl && initialLanIp) {
    lanIpInputEl.value = initialLanIp;
    if (lanIpNoteEl) {
      lanIpNoteEl.textContent = serverInfo ? '(Auto-detected from local daemon)' : '(Saved)';
    }
  }

  // Mobile Receiver Mode Check (When scanned via QR Code)
  const receivePeerId = urlParams.get('receive') || (window.location.hash.startsWith('#receive=') ? window.location.hash.replace('#receive=', '') : null);

  if (receivePeerId) {
    initReceiverMode(receivePeerId);
    return;
  }

  // Elements
  const dropzone = document.getElementById('dropzone');
  const fileInput = document.getElementById('fileInput');
  const folderInput = document.getElementById('folderInput');
  const starredInput = document.getElementById('starredInput');
  const selectFilesBtn = document.getElementById('selectFilesBtn');
  const selectFolderBtn = document.getElementById('selectFolderBtn');
  const selectStarredBtn = document.getElementById('selectStarredBtn');

  const starredBar = document.getElementById('starredBar');
  const starredBarText = document.getElementById('starredBarText');
  const changeStarredBtn = document.getElementById('changeStarredBtn');
  const clearStarredBtn = document.getElementById('clearStarredBtn');
  
  const statsBar = document.getElementById('statsBar');
  const livePhotoCountEl = document.getElementById('livePhotoCount');
  const otherMediaCountEl = document.getElementById('otherMediaCount');
  const starredStatPill = document.getElementById('starredStatPill');
  const starredCountEl = document.getElementById('starredCount');
  const totalCountEl = document.getElementById('totalCount');
  const clearBtn = document.getElementById('clearBtn');
  
  const optionsBar = document.getElementById('optionsBar');
  const convertHeicToggle = document.getElementById('convertHeicToggle');
  
  const pairsContainer = document.getElementById('pairsContainer');
  const pairsList = document.getElementById('pairsList');
  const actionBar = document.getElementById('actionBar');
  const convertBtn = document.getElementById('convertBtn');
  
  const progressCard = document.getElementById('progressCard');
  const progressBar = document.getElementById('progressBar');
  const progressPercent = document.getElementById('progressPercent');
  const progressDetails = document.getElementById('progressDetails');
  
  const resultsCard = document.getElementById('resultsCard');
  const successMessage = document.getElementById('successMessage');
  const downloadZipBtn = document.getElementById('downloadZipBtn');
  const showQrBtn = document.getElementById('showQrBtn');
  
  const qrSection = document.getElementById('qrSection');
  const qrCodeBox = document.getElementById('qrCodeBox');
  const qrUrlEl = document.getElementById('qrUrl');
  const copyLinkBtn = document.getElementById('copyLinkBtn');
  const qrTransferStatus = document.getElementById('qrTransferStatus');
  
  const previewCard = document.getElementById('previewCard');
  const previewImg = document.getElementById('previewImg');
  const previewVid = document.getElementById('previewVid');
  const motionToggle = document.getElementById('motionToggle');
  const previewTitle = document.getElementById('previewTitle');

  // State
  let rawFiles = [];             // all incoming media files
  let matchedPairs = [];         // array of { dir, stem, photo: File, video: File, format: 'heic'|'jpeg', isStarred, relativePhotoPath }
  let passThroughFiles = [];     // array of { file: File, relativePath: string, format, label, isStarred }
  let starredStems = new Set();  // normalized uppercase stems from starred list (.json / .txt / .csv)
  let starredListSource = '';    // filename of loaded starred list
  let processedBlobs = [];       // array of { filename, blob, photoBlob, videoBlob }
  let finalZipBlob = null;
  let activeSenderPeer = null;
  window.__setFinalZipBlob = (b) => { finalZipBlob = b; };

  // Toggle HEIC to JPG conversion mode
  if (convertHeicToggle) {
    convertHeicToggle.addEventListener('change', () => {
      renderPairsList();
    });
  }

  // Event Handlers for File Selection
  selectFilesBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    fileInput.click();
  });

  if (selectStarredBtn && starredInput) {
    selectStarredBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      starredInput.click();
    });
  }

  if (changeStarredBtn && starredInput) {
    changeStarredBtn.addEventListener('click', () => {
      starredInput.click();
    });
  }

  if (clearStarredBtn) {
    clearStarredBtn.addEventListener('click', () => {
      starredStems = new Set();
      starredListSource = '';
      recomputeMatches();
    });
  }

  if (starredInput) {
    starredInput.addEventListener('change', async (e) => {
      if (e.target.files && e.target.files.length > 0) {
        const file = e.target.files[0];
        starredInput.value = '';
        await loadStarredListFromFile(file, true);
      }
    });
  }

  selectFolderBtn.addEventListener('click', async (e) => {
    e.stopPropagation();
    // Modern File System Access API (Chrome, Edge, Opera)
    if (window.showDirectoryPicker) {
      try {
        const dirHandle = await window.showDirectoryPicker();
        const files = [];
        await readDirectoryHandle(dirHandle, files, dirHandle.name);
        if (files.length > 0) {
          await handleIncomingFiles(files);
          return;
        }
      } catch (err) {
        if (err.name === 'AbortError') return; // User cancelled dialog
        console.warn('showDirectoryPicker fallback to input:', err);
      }
    }
    // Safari / Firefox fallback
    folderInput.click();
  });

  async function readDirectoryHandle(dirHandle, fileList, currentPath) {
    for await (const entry of dirHandle.values()) {
      if (entry.name.startsWith('.') || entry.name.startsWith('._') || entry.name === '__MACOSX') {
        continue;
      }
      if (entry.kind === 'file') {
        const file = await entry.getFile();
        file.customRelativePath = currentPath ? `${currentPath}/${file.name}` : file.name;
        fileList.push(file);
      } else if (entry.kind === 'directory') {
        const nextPath = currentPath ? `${currentPath}/${entry.name}` : entry.name;
        await readDirectoryHandle(entry, fileList, nextPath);
      }
    }
  }

  dropzone.addEventListener('click', () => fileInput.click());

  dropzone.addEventListener('dragover', (e) => {
    e.preventDefault();
    dropzone.classList.add('dragover');
  });

  dropzone.addEventListener('dragleave', () => {
    dropzone.classList.remove('dragover');
  });

  dropzone.addEventListener('drop', async (e) => {
    e.preventDefault();
    dropzone.classList.remove('dragover');

    const items = e.dataTransfer.items;
    const files = [];

    if (items && items.length > 0) {
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        if (item.webkitGetAsEntry) {
          const entry = item.webkitGetAsEntry();
          if (entry) await traverseFileTree(entry, files, "");
        } else {
          const f = item.getAsFile();
          if (f) {
            f.customRelativePath = f.name;
            files.push(f);
          }
        }
      }
    } else if (e.dataTransfer.files) {
      for (const f of e.dataTransfer.files) {
        f.customRelativePath = f.name;
        files.push(f);
      }
    }

    await handleIncomingFiles(files);
  });

  fileInput.addEventListener('change', async (e) => {
    if (e.target.files && e.target.files.length > 0) {
      const files = Array.from(e.target.files);
      for (const f of files) f.customRelativePath = f.name;
      fileInput.value = '';
      await handleIncomingFiles(files);
    }
  });

  folderInput.addEventListener('change', async (e) => {
    if (e.target.files && e.target.files.length > 0) {
      const files = Array.from(e.target.files);
      for (const f of files) {
        f.customRelativePath = f.webkitRelativePath || f.name;
      }
      folderInput.value = '';
      await handleIncomingFiles(files);
    }
  });

  clearBtn.addEventListener('click', () => {
    rawFiles = [];
    matchedPairs = [];
    passThroughFiles = [];
    starredStems = new Set();
    starredListSource = '';
    processedBlobs = [];
    finalZipBlob = null;
    updateUI();
  });

  // Recursively read all files in directories (handles batches of > 100 entries)
  async function traverseFileTree(item, fileList, currentPath) {
    // Skip hidden files, AppleDouble metadata, and system folders
    if (item.name.startsWith('.') || item.name.startsWith('._') || item.name === '__MACOSX') {
      return;
    }

    if (item.isFile) {
      const file = await new Promise(r => item.file(r));
      file.customRelativePath = currentPath ? `${currentPath}/${file.name}` : file.name;
      fileList.push(file);
    } else if (item.isDirectory) {
      const dirReader = item.createReader();
      let entries = [];
      let batch;
      // Loop until all entries in folder are read
      do {
        batch = await new Promise(r => dirReader.readEntries(r));
        if (batch && batch.length > 0) entries.push(...batch);
      } while (batch && batch.length > 0);

      const nextPath = currentPath ? `${currentPath}/${item.name}` : item.name;
      for (const entry of entries) {
        await traverseFileTree(entry, fileList, nextPath);
      }
    }
  }

  function getPathParts(relativePath) {
    const norm = relativePath.replace(/\\/g, '/');
    const lastSlash = norm.lastIndexOf('/');
    const dir = lastSlash === -1 ? '' : norm.substring(0, lastSlash);
    const filename = lastSlash === -1 ? norm : norm.substring(lastSlash + 1);
    
    const lastDot = filename.lastIndexOf('.');
    const stem = lastDot === -1 ? filename : filename.substring(0, lastDot);
    const ext = lastDot === -1 ? '' : filename.substring(lastDot + 1).toLowerCase();
    
    return { dir, filename, stem, ext };
  }

  function isIgnoredSystemFile(parts) {
    const filename = parts.filename;
    // Hidden files, AppleDouble resource forks, thumbs.db, etc.
    if (filename.startsWith('.') || filename.startsWith('._')) return true;

    const lower = filename.toLowerCase();
    if (lower === 'thumbs.db' || lower === 'desktop.ini' || lower === '.ds_store') return true;

    // Check directory path for hidden directories like .Trash, .git, __MACOSX
    if (parts.dir) {
      const segments = parts.dir.split('/');
      if (segments.some(seg => seg.startsWith('.') || seg === '__MACOSX')) return true;
    }

    return false;
  }

  function isSupportedMedia(ext) {
    const MEDIA_EXTS = new Set([
      // Photos & Images
      'jpg', 'jpeg', 'heic', 'heif', 'png', 'webp', 'gif', 'bmp', 'tiff', 'tif', 'avif',
      'raw', 'dng', 'cr2', 'nef', 'arw', 'rw2', 'orf', 'pef',
      // Videos
      'mov', 'mp4', 'm4v', 'webm', 'mkv', 'avi', '3gp', 'ts'
    ]);
    return MEDIA_EXTS.has(ext);
  }

  function isLivePhotoEligible(ext) {
    return ['heic', 'heif', 'jpg', 'jpeg'].includes(ext);
  }

  function isLiveVideoEligible(ext) {
    return ['mov', 'mp4'].includes(ext);
  }

  function isExistingMotionPhoto(name) {
    const upper = name.toUpperCase();
    return upper.includes('.MP.') || upper.includes('_MP.');
  }

  function normalizeStarredStem(rawEntry) {
    if (typeof rawEntry !== 'string') return '';
    let s = rawEntry.trim().replace(/^["']+|["']+$/g, '').trim();
    if (!s) return '';

    // Strip directory prefix
    const normSlash = s.replace(/\\/g, '/');
    const lastSlash = normSlash.lastIndexOf('/');
    if (lastSlash !== -1) {
      s = normSlash.substring(lastSlash + 1);
    }

    // Strip known media extension if present
    const lastDot = s.lastIndexOf('.');
    if (lastDot > 0) {
      const extCandidate = s.substring(lastDot + 1).toLowerCase();
      if (isSupportedMedia(extCandidate)) {
        s = s.substring(0, lastDot);
      }
    }

    // Strip trailing .MP or _MP
    if (s.length > 3) {
      const tail3 = s.slice(-3).toUpperCase();
      if (tail3 === '.MP' || tail3 === '_MP') {
        s = s.slice(0, -3);
      }
    }

    // Strip trailing _starred suffix(es)
    while (s.length > 8 && s.slice(-8).toUpperCase() === '_STARRED') {
      s = s.slice(0, -8);
    }

    // Strip iOS Photos duplicate suffix like " Copy" or " Copy 2"
    s = s.replace(/\s+copy(?:\s+\d+)?$/i, '');

    return s.trim().toUpperCase();
  }

  function parseStarredListContent(text, strictJsonCheck = false) {
    if (!text) return { matchedFormat: false, stems: [] };
    const clean = text.replace(/^\uFEFF/, '').trim();
    if (!clean) return { matchedFormat: false, stems: [] };

    const stems = [];
    if (clean.startsWith('{') || clean.startsWith('[')) {
      try {
        const parsed = JSON.parse(clean);
        const collectArr = (arr) => {
          for (const item of arr) {
            if (typeof item === 'string') {
              const norm = normalizeStarredStem(item);
              if (norm) stems.push(norm);
            }
          }
        };

        if (Array.isArray(parsed)) {
          const allStrings = parsed.every(x => typeof x === 'string');
          if (!strictJsonCheck || allStrings) {
            collectArr(parsed);
            return { matchedFormat: true, stems };
          }
        } else if (parsed && typeof parsed === 'object') {
          let foundStarredKey = false;
          for (const key of ['starred', 'favorites', 'photos', 'images', 'files', 'items']) {
            if (Array.isArray(parsed[key])) {
              foundStarredKey = true;
              collectArr(parsed[key]);
            }
          }
          if (foundStarredKey) {
            return { matchedFormat: true, stems };
          }
        }
      } catch (_) {
        if (strictJsonCheck) return { matchedFormat: false, stems: [] };
      }
      if (strictJsonCheck) return { matchedFormat: false, stems: [] };
    }

    // Fallback: newline or comma-separated plain text (.txt / .csv)
    for (const rawLine of clean.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#') || line.startsWith('//')) continue;
      for (const token of line.split(',')) {
        const norm = normalizeStarredStem(token);
        if (norm) stems.push(norm);
      }
    }
    return { matchedFormat: stems.length > 0, stems };
  }

  function applyStarredStem(stem) {
    if (stem.toLowerCase().includes('_starred')) return stem;
    return `${stem}_starred`;
  }

  function applyStarredFilename(filename) {
    const lastDot = filename.lastIndexOf('.');
    const stem = lastDot === -1 ? filename : filename.substring(0, lastDot);
    const ext = lastDot === -1 ? '' : filename.substring(lastDot);
    if (!stem) return filename;

    if (stem.length > 3) {
      const tail3 = stem.slice(-3).toUpperCase();
      if (tail3 === '.MP' || tail3 === '_MP') {
        return `${applyStarredStem(stem.slice(0, -3))}${stem.slice(-3)}${ext}`;
      }
    }
    return `${applyStarredStem(stem)}${ext}`;
  }

  function applyStarredToRelativePath(relPath) {
    const norm = relPath.replace(/\\/g, '/');
    const lastSlash = norm.lastIndexOf('/');
    if (lastSlash === -1) return applyStarredFilename(norm);
    const dir = norm.substring(0, lastSlash);
    const filename = norm.substring(lastSlash + 1);
    return `${dir}/${applyStarredFilename(filename)}`;
  }

  async function loadStarredListFromFile(file, replaceExisting = true, strictAutoDetect = false) {
    try {
      const text = await file.text();
      const { matchedFormat, stems } = parseStarredListContent(text, strictAutoDetect);
      if (strictAutoDetect && !matchedFormat) {
        return false;
      }
      if (replaceExisting) {
        starredStems = new Set(stems);
        starredListSource = file.name;
      } else {
        for (const s of stems) starredStems.add(s);
        starredListSource = starredListSource ? `${starredListSource}, ${file.name}` : file.name;
      }
      recomputeMatches();
      return true;
    } catch (err) {
      console.warn('Failed to parse starred list file:', file.name, err);
      return false;
    }
  }

  function isFilenameStarred(filenameOrStem) {
    if (filenameOrStem.toLowerCase().includes('_starred')) return true;
    if (starredStems.size === 0) return false;
    const norm = normalizeStarredStem(filenameOrStem);
    return norm !== '' && starredStems.has(norm);
  }

  async function handleIncomingFiles(newFiles) {
    const candidateListFiles = [];
    const mediaCandidateFiles = [];

    for (const file of newFiles) {
      const relPath = file.customRelativePath || file.webkitRelativePath || file.name;
      const parts = getPathParts(relPath);
      if (isIgnoredSystemFile(parts)) continue;

      if (parts.ext === 'json' || parts.ext === 'txt' || parts.ext === 'csv') {
        candidateListFiles.push({ file, parts });
      } else if (isSupportedMedia(parts.ext)) {
        mediaCandidateFiles.push(file);
      }
    }

    // Auto-load starred list files dropped alongside or inside the folder
    const onlyListFilesDropped = mediaCandidateFiles.length === 0 && candidateListFiles.length > 0;
    for (const { file, parts } of candidateListFiles) {
      const lowerStem = parts.stem.toLowerCase();
      const nameLooksLikeStarred = lowerStem.includes('star') || lowerStem.includes('fav');
      if (onlyListFilesDropped) {
        await loadStarredListFromFile(file, candidateListFiles.length === 1, false);
      } else if (parts.ext === 'json') {
        await loadStarredListFromFile(file, false, !nameLooksLikeStarred);
      } else if (nameLooksLikeStarred) {
        await loadStarredListFromFile(file, false, false);
      }
    }

    if (mediaCandidateFiles.length > 0) {
      rawFiles.push(...mediaCandidateFiles);
    }

    recomputeMatches();
  }

  function recomputeMatches() {
    // Group files by Directory + Base Stem
    const dirGroups = new Map(); // "dir/stem" (uppercase) -> { photos: [], videos: [], others: [] }

    for (const file of rawFiles) {
      const relPath = file.customRelativePath || file.webkitRelativePath || file.name;
      const parts = getPathParts(relPath);

      // Skip hidden files, system junk (.DS_Store, Thumbs.db), and non-media files
      if (isIgnoredSystemFile(parts) || !isSupportedMedia(parts.ext)) {
        continue;
      }

      const isExistingMP = isExistingMotionPhoto(parts.filename);
      const key = (parts.dir ? `${parts.dir}/` : '') + parts.stem.toUpperCase();

      if (!dirGroups.has(key)) {
        dirGroups.set(key, { photos: [], videos: [], others: [] });
      }

      const group = dirGroups.get(key);

      if (!isExistingMP && isLivePhotoEligible(parts.ext)) {
        group.photos.push({ file, relPath, parts });
      } else if (!isExistingMP && isLiveVideoEligible(parts.ext)) {
        group.videos.push({ file, relPath, parts });
      } else {
        group.others.push({ file, relPath, parts });
      }
    }

    matchedPairs = [];
    passThroughFiles = [];

    // Form pairs and collect unmatched / pass-through files
    for (const [, group] of dirGroups.entries()) {
      if (group.photos.length > 0 && group.videos.length > 0) {
        // Matched Live Photo Pair!
        const photoItem = group.photos[0];
        const videoItem = group.videos[0];
        const format = (photoItem.parts.ext === 'heic' || photoItem.parts.ext === 'heif') ? 'heic' : 'jpeg';
        const isStarred = isFilenameStarred(photoItem.parts.filename) || isFilenameStarred(videoItem.parts.filename);

        matchedPairs.push({
          dir: photoItem.parts.dir,
          stem: photoItem.parts.stem,
          photo: photoItem.file,
          video: videoItem.file,
          format,
          isStarred,
          relativePhotoPath: photoItem.relPath
        });

        // If there were extra photos or videos with identical stem in same dir, pass them through
        for (let i = 1; i < group.photos.length; i++) {
          const item = group.photos[i];
          const fmt = (item.parts.ext === 'heic' || item.parts.ext === 'heif') ? 'heic' : (item.parts.ext === 'jpg' || item.parts.ext === 'jpeg') ? 'jpeg' : 'other';
          passThroughFiles.push({ file: item.file, relativePath: item.relPath, format: fmt, label: 'Photo', isStarred: isFilenameStarred(item.parts.filename) });
        }
        for (let i = 1; i < group.videos.length; i++) {
          const item = group.videos[i];
          passThroughFiles.push({ file: item.file, relativePath: item.relPath, format: 'video', label: 'Video', isStarred: isFilenameStarred(item.parts.filename) });
        }
      } else {
        // No match: Pass everything in this group through unmodified
        for (const p of group.photos) {
          const fmt = (p.parts.ext === 'heic' || p.parts.ext === 'heif') ? 'heic' : (p.parts.ext === 'jpg' || p.parts.ext === 'jpeg') ? 'jpeg' : 'other';
          passThroughFiles.push({ file: p.file, relativePath: p.relPath, format: fmt, label: 'Photo (Single)', isStarred: isFilenameStarred(p.parts.filename) });
        }
        for (const v of group.videos) {
          passThroughFiles.push({ file: v.file, relativePath: v.relPath, format: 'video', label: 'Video (Standalone)', isStarred: isFilenameStarred(v.parts.filename) });
        }
      }

      // Add other non-live files (PNGs, GIFs, existing Motion Photos, metadata)
      for (const o of group.others) {
        passThroughFiles.push({ file: o.file, relativePath: o.relPath, format: 'other', label: o.parts.ext.toUpperCase() || 'File', isStarred: isFilenameStarred(o.parts.filename) });
      }
    }

    // Update Counts
    const starredItemsCount = matchedPairs.filter(p => p.isStarred).length + passThroughFiles.filter(f => f.isStarred).length;
    livePhotoCountEl.textContent = matchedPairs.length;
    otherMediaCountEl.textContent = passThroughFiles.length;
    totalCountEl.textContent = matchedPairs.length + passThroughFiles.length;
    if (starredCountEl && starredStatPill) {
      starredCountEl.textContent = starredItemsCount;
      starredStatPill.style.display = starredItemsCount > 0 ? 'inline-flex' : 'none';
    }

    renderPairsList();
    updateUI();
  }

  function renderPairsList() {
    pairsList.innerHTML = '';
    const convertHeic = convertHeicToggle ? convertHeicToggle.checked : false;

    // 1. Render Matched Live Photos
    if (matchedPairs.length > 0) {
      const header = document.createElement('div');
      header.style.cssText = 'font-size: 12px; font-weight: 700; color: #60a5fa; text-transform: uppercase; margin-top: 4px;';
      header.textContent = `Live Photos to Bridge (${matchedPairs.length})`;
      pairsList.appendChild(header);

      matchedPairs.slice(0, 15).forEach((pair) => {
        const row = document.createElement('div');
        row.className = 'pair-row';
        const photoSize = (pair.photo.size / (1024 * 1024)).toFixed(1);
        const videoSize = (pair.video.size / (1024 * 1024)).toFixed(1);
        const starBadge = pair.isStarred ? '<span class="pair-badge star-badge">⭐ Starred</span>' : '';

        let targetBadge;
        const starPrefix = pair.isStarred ? '_starred' : '';
        if (pair.format === 'heic') {
          targetBadge = convertHeic ? `➔ ${starPrefix}.MP.JPG` : `➔ ${starPrefix}.MP.HEIC`;
        } else {
          targetBadge = `➔ ${starPrefix}.MP.JPG`;
        }

        row.innerHTML = `
          <div class="pair-info">
            <span class="pair-badge ${pair.format}">${pair.format}</span>
            ${starBadge}
            <div>
              <div class="pair-name">${pair.relativePhotoPath}</div>
              <div class="pair-details">Live Photo: ${photoSize} MB + Motion: ${videoSize} MB</div>
            </div>
          </div>
          <div class="pair-status">${targetBadge}</div>
        `;
        pairsList.appendChild(row);
      });

      if (matchedPairs.length > 15) {
        const more = document.createElement('div');
        more.style.cssText = 'font-size: 12px; color: var(--text-dim); text-align: center; padding: 4px;';
        more.textContent = `+ ${matchedPairs.length - 15} more Live Photos...`;
        pairsList.appendChild(more);
      }
    }

    // 2. Render Pass-Through Media (PNGs, videos, standalone photos)
    if (passThroughFiles.length > 0) {
      const header = document.createElement('div');
      header.style.cssText = 'font-size: 12px; font-weight: 700; color: var(--text-muted); text-transform: uppercase; margin-top: 10px;';
      header.textContent = `Other Media to Preserve (${passThroughFiles.length} items: PNG, MOV, etc.)`;
      pairsList.appendChild(header);

      passThroughFiles.slice(0, 8).forEach((item) => {
        const row = document.createElement('div');
        row.className = 'pair-row';
        const sizeMb = (item.file.size / (1024 * 1024)).toFixed(1);
        const isStandaloneHeic = item.format === 'heic';
        const starBadge = item.isStarred ? '<span class="pair-badge star-badge">⭐ Starred</span>' : '';
        let statusText = 'Pass-Through';
        let statusColor = 'var(--text-muted)';
        if (isStandaloneHeic && convertHeic) {
          statusText = item.isStarred ? '➔ _starred.JPG' : '➔ .JPG';
          statusColor = 'var(--accent)';
        } else if (item.isStarred) {
          statusText = '➔ _starred';
          statusColor = '#fbbf24';
        }

        row.innerHTML = `
          <div class="pair-info">
            <span class="pair-badge passthrough">${item.label}</span>
            ${starBadge}
            <div>
              <div class="pair-name">${item.relativePath}</div>
              <div class="pair-details">${sizeMb} MB • ${item.isStarred ? 'Renamed with _starred' : 'Included as-is'}</div>
            </div>
          </div>
          <div class="pair-status" style="color: ${statusColor};">${statusText}</div>
        `;
        pairsList.appendChild(row);
      });

      if (passThroughFiles.length > 8) {
        const more = document.createElement('div');
        more.style.cssText = 'font-size: 12px; color: var(--text-dim); text-align: center; padding: 4px;';
        more.textContent = `+ ${passThroughFiles.length - 8} more media files included...`;
        pairsList.appendChild(more);
      }
    }
  }

  function updateUI() {
    const totalItems = matchedPairs.length + passThroughFiles.length;
    const hasFiles = totalItems > 0;
    const hasStarredList = starredStems.size > 0 || Boolean(starredListSource);

    if (starredBar && starredBarText) {
      starredBar.classList.toggle('visible', hasStarredList);
      if (hasStarredList) {
        const matchedStarredCount = matchedPairs.filter(p => p.isStarred).length + passThroughFiles.filter(f => f.isStarred).length;
        const srcLabel = starredListSource ? `<strong>${starredListSource}</strong>: ` : '';
        if (hasFiles) {
          const presentStems = new Set();
          for (const p of matchedPairs) presentStems.add(normalizeStarredStem(p.stem));
          for (const f of passThroughFiles) presentStems.add(normalizeStarredStem(f.relativePath));
          const missingStems = [...starredStems].filter(s => !presentStems.has(s));
          const missingNote = missingStems.length > 0
            ? ` <span style="color: var(--text-muted);">(${missingStems.length} not in loaded files: ${missingStems.slice(0, 5).join(', ')}${missingStems.length > 5 ? ', …' : ''})</span>`
            : '';
          starredBarText.innerHTML = `${srcLabel}${starredStems.size} listed • <strong>${matchedStarredCount}</strong> matched for <code>_starred</code> rename${missingNote}`;
        } else {
          starredBarText.innerHTML = `${srcLabel}${starredStems.size} image names ready — drop your photo folder to match & append <code>_starred</code>`;
        }
      }
    }

    statsBar.classList.toggle('visible', hasFiles);
    if (optionsBar) optionsBar.classList.toggle('visible', hasFiles);
    if (actionBar) actionBar.classList.toggle('visible', hasFiles);
    pairsContainer.classList.toggle('visible', hasFiles);
    convertBtn.disabled = !hasFiles;

    if (matchedPairs.length > 0) {
      convertBtn.innerHTML = `<span>Package for Pixel (${totalItems} items)</span>`;
    } else {
      convertBtn.innerHTML = `<span>Package ${totalItems} items for Pixel</span>`;
    }

    // Reset results on new changes
    resultsCard.classList.remove('visible');
    qrSection.classList.remove('visible');
    previewCard.classList.remove('visible');
  }

  // --- Core Muxing Engine ---
  function extractExistingRdfInner(existingXmpXml) {
    if (!existingXmpXml || typeof existingXmpXml !== 'string') return '';
    const rdfOpen = existingXmpXml.match(/<rdf:RDF\b[^>]*>/i);
    if (!rdfOpen) return '';
    const startIdx = rdfOpen.index + rdfOpen[0].length;
    const endIdx = existingXmpXml.lastIndexOf('</rdf:RDF>');
    if (endIdx === -1 || endIdx <= startIdx) return '';

    let inner = existingXmpXml.slice(startIdx, endIdx);
    // Strip any pre-existing GCamera / Container MotionPhoto tags if re-muxing
    inner = inner
      .replace(/<(?:GCamera|Camera):[^>]*>[\s\S]*?<\/(?:GCamera|Camera):[^>]*>/gi, '')
      .replace(/<(?:GCamera|Camera):[^>]*\/>/gi, '')
      .replace(/\s+(?:GCamera|Camera):[A-Za-z0-9_]+=(?:"[^"]*"|'[^']*')/gi, '')
      .replace(/<(?:GContainer|Container):Directory\b[\s\S]*?<\/(?:GContainer|Container):Directory>/gi, '');

    // Drop any empty <rdf:Description .../> left behind
    inner = inner.replace(/<rdf:Description\b[^>]*>\s*<\/rdf:Description>/gi, '').trim();
    return inner;
  }

  function buildGCameraXmp(videoOffset, ptsUs = 750000, isStarred = false, opts = {}) {
    const imageMime = opts.imageMime || 'image/jpeg';
    const videoMime = opts.videoMime || 'video/quicktime';
    const primaryPadding = opts.primaryPadding !== undefined ? opts.primaryPadding : 0;
    const gainMapLength = opts.gainMapLength || 0;
    const existingRdfInner = extractExistingRdfInner(opts.existingXmpXml || '');

    const hasExistingGainMapItem = /Semantic=(?:"GainMap"|'GainMap')|<[^:>]+:Semantic>\s*GainMap\s*</i.test(existingRdfInner);
    const gainMapLi = (gainMapLength > 0 && !hasExistingGainMapItem) ? `
    <rdf:li rdf:parseType="Resource">
     <Container:Item Item:Mime="image/jpeg" Item:Semantic="GainMap" Item:Length="${gainMapLength}" Item:Padding="0"/>
    </rdf:li>` : '';

    const starTags = isStarred ? `
  <xmp:Rating>5</xmp:Rating>
  <xmp:Label>Favorite</xmp:Label>
  <dc:subject>
   <rdf:Bag>
    <rdf:li>Favorite</rdf:li>
    <rdf:li>Starred</rdf:li>
   </rdf:Bag>
  </dc:subject>` : '';

    const starNs = isStarred
      ? '\n  xmlns:xmp="http://ns.adobe.com/xap/1.0/"\n  xmlns:dc="http://purl.org/dc/elements/1.1/"'
      : '';

    const preservedBlock = existingRdfInner ? `\n ${existingRdfInner}` : '';

    return `<?xpacket begin="\ufeff" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/">
<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
 <rdf:Description rdf:about=""
  xmlns:GCamera="http://ns.google.com/photos/1.0/camera/"
  xmlns:Container="http://ns.google.com/photos/1.0/container/"
  xmlns:Item="http://ns.google.com/photos/1.0/container/item/"${starNs}>
  <GCamera:MicroVideo>1</GCamera:MicroVideo>
  <GCamera:MicroVideoVersion>1</GCamera:MicroVideoVersion>
  <GCamera:MicroVideoOffset>${videoOffset}</GCamera:MicroVideoOffset>
  <GCamera:MicroVideoPresentationTimestampUs>${ptsUs}</GCamera:MicroVideoPresentationTimestampUs>
  <GCamera:MotionPhoto>1</GCamera:MotionPhoto>
  <GCamera:MotionPhotoVersion>1</GCamera:MotionPhotoVersion>
  <GCamera:MotionPhotoPresentationTimestampUs>${ptsUs}</GCamera:MotionPhotoPresentationTimestampUs>
  <Container:Directory>
   <rdf:Seq>
    <rdf:li rdf:parseType="Resource">
     <Container:Item Item:Mime="${imageMime}" Item:Semantic="Primary" Item:Length="0" Item:Padding="${primaryPadding}"/>
    </rdf:li>${gainMapLi}
    <rdf:li rdf:parseType="Resource">
     <Container:Item Item:Mime="${videoMime}" Item:Semantic="MotionPhoto" Item:Length="${videoOffset}" Item:Padding="0"/>
    </rdf:li>
   </rdf:Seq>
  </Container:Directory>${starTags}
 </rdf:Description>${preservedBlock}
</rdf:RDF>
</x:xmpmeta>
<?xpacket end="w"?>`;
  }

  function getVideoMimeType(videoFile) {
    if (videoFile && typeof videoFile.name === 'string' && videoFile.name.toLowerCase().endsWith('.mp4')) {
      return 'video/mp4';
    }
    return 'video/quicktime';
  }

  // --- Extract original EXIF payload from HEIC container ---
  function extractHeicExif(photoBytes) {
    const view = new DataView(photoBytes.buffer, photoBytes.byteOffset, photoBytes.byteLength);
    let pos = 0;
    let meta = null;
    while (pos < photoBytes.length) {
      if (pos + 8 > photoBytes.length) break;
      let sz = view.getUint32(pos);
      const name = String.fromCharCode(photoBytes[pos+4], photoBytes[pos+5], photoBytes[pos+6], photoBytes[pos+7]);
      let hlen = 8;
      if (sz === 1) {
        sz = view.getUint32(pos + 8) * 4294967296 + view.getUint32(pos + 12);
        hlen = 16;
      } else if (sz === 0) sz = photoBytes.length - pos;
      if (name === "meta") meta = { pos, sz, hlen };
      pos += sz;
    }
    if (!meta) return null;

    const boxStart = meta.pos + meta.hlen + 4;
    const boxEnd = meta.pos + meta.sz;
    pos = boxStart;
    const children = {};
    while (pos < boxEnd) {
      if (pos + 8 > boxEnd) break;
      const sz = view.getUint32(pos);
      const name = String.fromCharCode(photoBytes[pos+4], photoBytes[pos+5], photoBytes[pos+6], photoBytes[pos+7]);
      children[name] = { pos, sz };
      pos += sz;
    }
    if (!children["iinf"] || !children["iloc"]) return null;

    const iinf = children["iinf"];
    const iinfVer = photoBytes[iinf.pos + 8];
    let ip = iinf.pos + (iinfVer === 0 ? 14 : 16);
    let exifItemId = null;
    while (ip < iinf.pos + iinf.sz) {
      const isz = view.getUint32(ip);
      if (isz === 0) break;
      const iver = photoBytes[ip + 8];
      const iid = (iver < 2) ? view.getUint16(ip + 12) : view.getUint16(ip + 12);
      const itype = String.fromCharCode(photoBytes[ip+16], photoBytes[ip+17], photoBytes[ip+18], photoBytes[ip+19]);
      if (itype === "Exif") {
        exifItemId = iid;
        break;
      }
      ip += isz;
    }
    if (exifItemId === null) return null;

    const iloc = children["iloc"];
    const ilocVer = photoBytes[iloc.pos + 8];
    const offLen = photoBytes[iloc.pos + 12];
    const offsetSize = (offLen >> 4) & 0xF;
    const lengthSize = offLen & 0xF;
    const baseIdx = photoBytes[iloc.pos + 13];
    const baseSize = (baseIdx >> 4) & 0xF;
    let itemCount = (ilocVer < 2) ? view.getUint16(iloc.pos + 14) : view.getUint32(iloc.pos + 14);
    let p = iloc.pos + (ilocVer < 2 ? 16 : 18);

    for (let i = 0; i < itemCount; i++) {
      const iid = (ilocVer < 2) ? view.getUint16(p) : view.getUint32(p);
      p += (ilocVer < 2 ? 2 : 4);
      if (ilocVer === 1 || ilocVer === 2) p += 2;
      p += 2;
      let baseOffset = 0;
      if (baseSize === 4) { baseOffset = view.getUint32(p); p += 4; }
      else if (baseSize === 8) {
        const hi = view.getUint32(p);
        const lo = view.getUint32(p + 4);
        baseOffset = hi * 4294967296 + lo;
        p += 8;
      } else if (baseSize > 0) p += baseSize;

      const extCount = view.getUint16(p); p += 2;
      for (let j = 0; j < extCount; j++) {
        let extOff = 0;
        if (offsetSize === 4) { extOff = view.getUint32(p); p += 4; }
        else if (offsetSize === 8) {
          const hi = view.getUint32(p);
          const lo = view.getUint32(p + 4);
          extOff = hi * 4294967296 + lo;
          p += 8;
        } else p += offsetSize;

        let extLen = 0;
        if (lengthSize === 4) { extLen = view.getUint32(p); p += 4; }
        else if (lengthSize === 8) {
          const hi = view.getUint32(p);
          const lo = view.getUint32(p + 4);
          extLen = hi * 4294967296 + lo;
          p += 8;
        } else p += lengthSize;

        if (iid === exifItemId && extLen > 4) {
          return photoBytes.subarray(extOff + 4, extOff + extLen);
        }
      }
    }
    return null;
  }

  // --- Convert HEIC to 100% Quality JPEG with full EXIF preservation ---
  async function convertHeicToJpegWithExif(heicBlob, heicBytes) {
    let rawJpgBlob = null;

    // 1. Try native browser decoding first (Safari / iOS) - instant & hardware accelerated
    try {
      const bitmap = await createImageBitmap(heicBlob);
      const canvas = document.createElement('canvas');
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(bitmap, 0, 0);
      bitmap.close();
      rawJpgBlob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 1.0));
      // Immediately release iOS WebKit GPU/IOSurface backing store memory
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      canvas.width = 0;
      canvas.height = 0;
    } catch {
      // 2. Fallback to heic2any for Chrome / Firefox
      if (window.heic2any) {
        let res = await window.heic2any({
          blob: heicBlob,
          toType: 'image/jpeg',
          quality: 1.0
        });
        if (Array.isArray(res)) res = res[0];
        rawJpgBlob = res;
      } else {
        throw new Error('HEIC decoding is not supported in this browser.');
      }
    }

    // 3. Extract original EXIF payload from the HEIC container
    const exifPayload = extractHeicExif(heicBytes);
    if (!exifPayload) {
      return { jpegBlob: rawJpgBlob };
    }

    const app1Len = 2 + exifPayload.length;
    const app1Segment = new Uint8Array(2 + app1Len);
    app1Segment[0] = 0xFF;
    app1Segment[1] = 0xE1;
    app1Segment[2] = (app1Len >> 8) & 0xFF;
    app1Segment[3] = app1Len & 0xFF;
    app1Segment.set(exifPayload, 4);

    // Insert APP1 right after SOI (offset 2) using zero-copy Blob slicing
    const jpegBlob = new Blob([
      rawJpgBlob.slice(0, 2),
      app1Segment,
      rawJpgBlob.slice(2)
    ], { type: 'image/jpeg' });
    return { jpegBlob };
  }

  function inspectPrimaryJpegStructure(jpegBytes) {
    // Walk primary JPEG markers to locate:
    // 1. Existing standard XMP APP1 segment(s) ("http://ns.adobe.com/xap/1.0/\0")
    // 2. Clean insertion offset right after JFIF (APP0) / Exif (APP1), before MPF (APP2)
    // 3. Primary JPEG EOI (0xFFD9) so any trailing GainMap JPEG length is accounted for
    const XMP_NS = "http://ns.adobe.com/xap/1.0/\0";
    const decoder = new TextDecoder();
    let insertPos = 2;
    const xmpRanges = [];
    const existingXmlParts = [];
    let primaryEnd = jpegBytes.length;

    if (jpegBytes.length < 4 || jpegBytes[0] !== 0xFF || jpegBytes[1] !== 0xD8) {
      return { insertPos: 2, xmpRanges: [], existingXmpXml: '', gainMapLength: 0 };
    }

    let pos = 2;
    while (pos < jpegBytes.length - 1) {
      if (jpegBytes[pos] !== 0xFF) {
        pos++;
        continue;
      }
      while (pos < jpegBytes.length - 1 && jpegBytes[pos + 1] === 0xFF) {
        pos++;
      }
      if (pos >= jpegBytes.length - 1) break;

      const marker = jpegBytes[pos + 1];
      if (marker === 0xD9) {
        // Primary JPEG EOI
        primaryEnd = pos + 2;
        break;
      }
      if (marker === 0xD8 || (marker >= 0xD0 && marker <= 0xD7) || marker === 0x01) {
        pos += 2;
        continue;
      }
      if (pos + 4 > jpegBytes.length) break;
      const segLen = (jpegBytes[pos + 2] << 8) | jpegBytes[pos + 3];
      if (segLen < 2 || pos + 2 + segLen > jpegBytes.length) break;

      if (marker === 0xDA) {
        // Start of Scan (SOS): skip SOS header, then scan entropy stream until unescaped marker
        pos += 2 + segLen;
        while (pos < jpegBytes.length - 1) {
          if (jpegBytes[pos] === 0xFF) {
            const next = jpegBytes[pos + 1];
            if (next === 0x00) {
              pos += 2;
              continue;
            }
            if (next >= 0xD0 && next <= 0xD7) {
              pos += 2;
              continue;
            }
            if (next === 0xFF) {
              pos += 1;
              continue;
            }
            break; // Reached next real JPEG marker (e.g. DNL or EOI 0xFFD9)
          }
          pos++;
        }
        continue;
      }

      const segEnd = pos + 2 + segLen;
      if (marker === 0xE0) {
        // JFIF / JFXX APP0
        insertPos = segEnd;
      } else if (marker === 0xE1) {
        // Check for Exif vs standard XMP
        if (segLen >= 8 &&
            jpegBytes[pos + 4] === 0x45 && jpegBytes[pos + 5] === 0x78 &&
            jpegBytes[pos + 6] === 0x69 && jpegBytes[pos + 7] === 0x66 &&
            jpegBytes[pos + 8] === 0x00) {
          insertPos = segEnd;
        } else if (segLen > 2 + XMP_NS.length) {
          let isStandardXmp = true;
          for (let k = 0; k < XMP_NS.length; k++) {
            if (jpegBytes[pos + 4 + k] !== XMP_NS.charCodeAt(k)) {
              isStandardXmp = false;
              break;
            }
          }
          if (isStandardXmp) {
            xmpRanges.push({ start: pos, end: segEnd });
            const xmlSlice = jpegBytes.subarray(pos + 4 + XMP_NS.length, segEnd);
            existingXmlParts.push(decoder.decode(xmlSlice));
          }
        }
      }

      pos = segEnd;
    }

    let gainMapLength = 0;
    if (primaryEnd + 2 < jpegBytes.length &&
        jpegBytes[primaryEnd] === 0xFF &&
        jpegBytes[primaryEnd + 1] === 0xD8) {
      gainMapLength = jpegBytes.length - primaryEnd;
    }

    const existingXmpXml = existingXmlParts.length > 0 ? existingXmlParts[existingXmlParts.length - 1] : '';
    return { insertPos, xmpRanges, existingXmpXml, gainMapLength };
  }

  async function muxJpeg(photoBlobOrBytes, videoBlobOrBytes, ptsUs = 750000, isStarred = false, videoMime = 'video/quicktime') {
    const videoSize = videoBlobOrBytes.size !== undefined ? videoBlobOrBytes.size : videoBlobOrBytes.byteLength;
    const pBlob = photoBlobOrBytes instanceof Blob ? photoBlobOrBytes : new Blob([photoBlobOrBytes]);
    const vBlob = videoBlobOrBytes instanceof Blob ? videoBlobOrBytes : new Blob([videoBlobOrBytes]);
    const photoBytes = photoBlobOrBytes instanceof Uint8Array
      ? photoBlobOrBytes
      : new Uint8Array(await pBlob.arrayBuffer());

    const { insertPos, xmpRanges, existingXmpXml, gainMapLength } = inspectPrimaryJpegStructure(photoBytes);

    const xmpXml = buildGCameraXmp(videoSize, ptsUs, isStarred, {
      imageMime: 'image/jpeg',
      videoMime,
      primaryPadding: 0,
      gainMapLength,
      existingXmpXml
    });

    const encoder = new TextEncoder();
    const headerBytes = encoder.encode("http://ns.adobe.com/xap/1.0/\0");
    let xmlBytes = encoder.encode(xmpXml);

    // Guard 16-bit JPEG APP1 length limit (65535 bytes)
    if (2 + headerBytes.length + xmlBytes.length > 65535) {
      const compactXml = buildGCameraXmp(videoSize, ptsUs, isStarred, {
        imageMime: 'image/jpeg',
        videoMime,
        primaryPadding: 0,
        gainMapLength
      });
      xmlBytes = encoder.encode(compactXml);
    }

    const app1Length = 2 + headerBytes.length + xmlBytes.length;
    const app1Segment = new Uint8Array(2 + app1Length);
    app1Segment[0] = 0xFF;
    app1Segment[1] = 0xE1;
    app1Segment[2] = (app1Length >> 8) & 0xFF;
    app1Segment[3] = app1Length & 0xFF;
    app1Segment.set(headerBytes, 4);
    app1Segment.set(xmlBytes, 4 + headerBytes.length);

    // Build zero-copy disk-backed Blob slices with strictly ONE primary XMP APP1 segment
    const parts = [];
    if (xmpRanges.length > 0) {
      let cursor = 0;
      for (let idx = 0; idx < xmpRanges.length; idx++) {
        const r = xmpRanges[idx];
        if (r.start > cursor) {
          parts.push(pBlob.slice(cursor, r.start));
        }
        if (idx === 0) {
          parts.push(app1Segment);
        }
        cursor = r.end;
      }
      if (cursor < pBlob.size) {
        parts.push(pBlob.slice(cursor));
      }
    } else {
      parts.push(pBlob.slice(0, insertPos), app1Segment, pBlob.slice(insertPos));
    }
    parts.push(vBlob);

    return new Blob(parts, { type: 'image/jpeg' });
  }

  function buildMpvdHeader(videoSize) {
    if (videoSize + 8 <= 0xFFFFFFFF) {
      const hdr = new Uint8Array(8);
      const dv = new DataView(hdr.buffer);
      dv.setUint32(0, videoSize + 8);
      hdr.set([0x6d, 0x70, 0x76, 0x64], 4); // "mpvd"
      return hdr;
    }
    const hdr = new Uint8Array(16);
    const dv = new DataView(hdr.buffer);
    dv.setUint32(0, 1);
    hdr.set([0x6d, 0x70, 0x76, 0x64], 4); // "mpvd"
    const total = videoSize + 16;
    dv.setUint32(8, Math.floor(total / 4294967296));
    dv.setUint32(12, total >>> 0);
    return hdr;
  }

  function muxHeic(photoBytes, videoBlobOrBytes, ptsUs = 750000, isStarred = false, photoBlob = null, videoMime = 'video/quicktime') {
    const videoSize = videoBlobOrBytes.size !== undefined ? videoBlobOrBytes.size : videoBlobOrBytes.byteLength;
    const vBlob = videoBlobOrBytes instanceof Blob ? videoBlobOrBytes : new Blob([videoBlobOrBytes]);
    const mpvdHdr = buildMpvdHeader(videoSize);
    const encoder = new TextEncoder();
    const decoder = new TextDecoder();

    const view = new DataView(photoBytes.buffer, photoBytes.byteOffset, photoBytes.byteLength);

    // 1. Parse top-level boxes
    let pos = 0;
    let meta = null;
    let mdat = null;

    while (pos < photoBytes.length) {
      if (pos + 8 > photoBytes.length) break;
      let sz = view.getUint32(pos);
      const name = String.fromCharCode(photoBytes[pos+4], photoBytes[pos+5], photoBytes[pos+6], photoBytes[pos+7]);
      let hlen = 8;
      if (sz === 1) {
        const hi = view.getUint32(pos + 8);
        const lo = view.getUint32(pos + 12);
        sz = hi * 4294967296 + lo;
        hlen = 16;
      } else if (sz === 0) {
        sz = photoBytes.length - pos;
      }
      if (name === "meta") meta = { pos, sz, hlen };
      else if (name === "mdat") mdat = { pos, sz, hlen };
      pos += sz;
    }

    if (!meta || !mdat) {
      const pPart = photoBlob || photoBytes.slice();
      return new Blob([pPart, mpvdHdr, vBlob], { type: 'image/heic' });
    }

    // 2. Parse meta child boxes
    const boxStart = meta.pos + meta.hlen + 4; // 4 bytes version/flags
    const boxEnd = meta.pos + meta.sz;
    pos = boxStart;
    const children = {};

    while (pos < boxEnd) {
      if (pos + 8 > boxEnd) break;
      const sz = view.getUint32(pos);
      const name = String.fromCharCode(photoBytes[pos+4], photoBytes[pos+5], photoBytes[pos+6], photoBytes[pos+7]);
      children[name] = { pos, sz };
      pos += sz;
    }

    if (!children["pitm"] || !children["iinf"] || !children["iloc"]) {
      const pPart = photoBlob || photoBytes.slice();
      return new Blob([pPart, mpvdHdr, vBlob], { type: 'image/heic' });
    }

    // 3. Read pitm (primary item ID)
    const pitm = children["pitm"];
    const pitmVer = photoBytes[pitm.pos + 8];
    const primaryItemId = (pitmVer === 0) ? view.getUint16(pitm.pos + 12) : view.getUint32(pitm.pos + 12);

    // 3b. Scan iinf + iref to detect any pre-existing application/rdf+xml XMP item referencing primaryItemId
    const iinf = children["iinf"];
    const iinfVer = photoBytes[iinf.pos + 8];
    const rdfMimeItemIds = new Set();
    {
      let ip = iinf.pos + (iinfVer === 0 ? 14 : 16);
      const iinfEnd = iinf.pos + iinf.sz;
      while (ip + 12 <= iinfEnd) {
        const isz = view.getUint32(ip);
        if (isz < 12 || ip + isz > iinfEnd) break;
        const iname = String.fromCharCode(photoBytes[ip+4], photoBytes[ip+5], photoBytes[ip+6], photoBytes[ip+7]);
        if (iname === "infe") {
          const iver = photoBytes[ip + 8];
          if (iver === 2 || iver === 3) {
            const iid = (iver === 2) ? view.getUint16(ip + 12) : view.getUint32(ip + 12);
            const typeOff = (iver === 2) ? 16 : 18;
            if (ip + typeOff + 4 <= ip + isz) {
              const itype = String.fromCharCode(
                photoBytes[ip + typeOff], photoBytes[ip + typeOff + 1],
                photoBytes[ip + typeOff + 2], photoBytes[ip + typeOff + 3]
              );
              if (itype === "mime") {
                const strBytes = photoBytes.subarray(ip + typeOff + 4, ip + isz);
                const mimeStr = decoder.decode(strBytes);
                if (mimeStr.includes("application/rdf+xml")) {
                  rdfMimeItemIds.add(iid);
                }
              }
            }
          }
        }
        ip += isz;
      }
    }

    const hasIref = !!children["iref"];
    let existingXmpItemId = null;
    if (hasIref && rdfMimeItemIds.size > 0) {
      const iref = children["iref"];
      const irefVer = photoBytes[iref.pos + 8];
      let rp = iref.pos + 12;
      const irefEnd = iref.pos + iref.sz;
      while (rp + 8 <= irefEnd) {
        const rsz = view.getUint32(rp);
        if (rsz < 8 || rp + rsz > irefEnd) break;
        const rtype = String.fromCharCode(photoBytes[rp+4], photoBytes[rp+5], photoBytes[rp+6], photoBytes[rp+7]);
        if (rtype === "cdsc") {
          const idSize = (irefVer === 0) ? 2 : 4;
          if (rp + 8 + idSize + 2 <= rp + rsz) {
            const fromId = (irefVer === 0) ? view.getUint16(rp + 8) : view.getUint32(rp + 8);
            const refCount = view.getUint16(rp + 8 + idSize);
            if (rdfMimeItemIds.has(fromId)) {
              for (let r = 0; r < refCount; r++) {
                const toOff = rp + 8 + idSize + 2 + r * idSize;
                if (toOff + idSize > rp + rsz) break;
                const toId = (irefVer === 0) ? view.getUint16(toOff) : view.getUint32(toOff);
                if (toId === primaryItemId) {
                  existingXmpItemId = fromId;
                  break;
                }
              }
            }
          }
        }
        if (existingXmpItemId !== null) break;
        rp += rsz;
      }
    }

    // 4. Parse iloc items and find max item ID
    const iloc = children["iloc"];
    const ilocVer = photoBytes[iloc.pos + 8];
    const offLenByte = photoBytes[iloc.pos + 12];
    const offsetSize = (offLenByte >> 4) & 0xF;
    const lengthSize = offLenByte & 0xF;
    const baseIdxByte = photoBytes[iloc.pos + 13];
    const baseOffsetSize = (baseIdxByte >> 4) & 0xF;
    const indexSize = baseIdxByte & 0xF;

    let itemCount;
    let p;
    if (ilocVer < 2) {
      itemCount = view.getUint16(iloc.pos + 14);
      p = iloc.pos + 16;
    } else {
      itemCount = view.getUint32(iloc.pos + 14);
      p = iloc.pos + 18;
    }

    let maxItemId = 0;
    const ilocItems = [];

    for (let i = 0; i < itemCount; i++) {
      let iid;
      if (ilocVer < 2) {
        iid = view.getUint16(p);
        p += 2;
      } else {
        iid = view.getUint32(p);
        p += 4;
      }
      if (iid > maxItemId) maxItemId = iid;

      let cm = 0;
      if (ilocVer === 1 || ilocVer === 2) {
        cm = view.getUint16(p) & 0xF;
        p += 2;
      }
      const drefIdx = view.getUint16(p);
      p += 2;

      let baseOffset = 0;
      if (baseOffsetSize === 4) {
        baseOffset = view.getUint32(p);
        p += 4;
      } else if (baseOffsetSize === 8) {
        const hi = view.getUint32(p);
        const lo = view.getUint32(p + 4);
        baseOffset = hi * 4294967296 + lo;
        p += 8;
      } else if (baseOffsetSize > 0) {
        p += baseOffsetSize;
      }

      const extentCount = view.getUint16(p);
      p += 2;
      const extents = [];

      for (let j = 0; j < extentCount; j++) {
        let extIndexBytes = null;
        if ((ilocVer === 1 || ilocVer === 2) && indexSize > 0) {
          extIndexBytes = photoBytes.subarray(p, p + indexSize);
          p += indexSize;
        }
        let extOffset = 0;
        if (offsetSize === 4) {
          extOffset = view.getUint32(p);
          p += 4;
        } else if (offsetSize === 8) {
          const hi = view.getUint32(p);
          const lo = view.getUint32(p + 4);
          extOffset = hi * 4294967296 + lo;
          p += 8;
        } else {
          p += offsetSize;
        }

        let extLen = 0;
        if (lengthSize === 4) {
          extLen = view.getUint32(p);
          p += 4;
        } else if (lengthSize === 8) {
          const hi = view.getUint32(p);
          const lo = view.getUint32(p + 4);
          extLen = hi * 4294967296 + lo;
          p += 8;
        } else {
          p += lengthSize;
        }
        extents.push({ extIndexBytes, extOffset, extLen });
      }
      ilocItems.push({ iid, cm, drefIdx, baseOffset, extents });
    }

    // 4b. If an existing primary XMP item was found, read & merge its RDF metadata so only ONE primary XMP item exists!
    let existingXmpXml = '';
    let reuseExistingItem = false;
    if (existingXmpItemId !== null) {
      const existingIloc = ilocItems.find(it => it.iid === existingXmpItemId);
      if (existingIloc && existingIloc.cm === 0 && existingIloc.extents.length > 0) {
        const chunks = [];
        let valid = true;
        for (const ext of existingIloc.extents) {
          const start = existingIloc.baseOffset + ext.extOffset;
          const end = start + ext.extLen;
          if (start >= 0 && end <= photoBytes.length) {
            chunks.push(decoder.decode(photoBytes.subarray(start, end)));
          } else {
            valid = false;
            break;
          }
        }
        if (valid) {
          existingXmpXml = chunks.join('');
          reuseExistingItem = true;
        }
      }
    }

    const xmpXml = buildGCameraXmp(videoSize, ptsUs, isStarred, {
      imageMime: 'image/heic',
      videoMime,
      primaryPadding: mpvdHdr.length,
      existingXmpXml
    });
    const xmpBytes = encoder.encode(xmpXml);

    // 5. Build iinf and iref (unchanged if reusing existing primary XMP item!)
    let newIinf;
    let finalIref;
    const targetXmpItemId = reuseExistingItem ? existingXmpItemId : (maxItemId + 1);

    if (reuseExistingItem) {
      newIinf = photoBytes.subarray(iinf.pos, iinf.pos + iinf.sz);
      const iref = children["iref"];
      finalIref = photoBytes.subarray(iref.pos, iref.pos + iref.sz);
    } else {
      const mimeType = "application/rdf+xml\0";
      const useInfeV3 = targetXmpItemId > 0xFFFF;
      const infeLen = 12 + (useInfeV3 ? 4 : 2) + 2 + 4 + 1 + mimeType.length;
      const infeBox = new Uint8Array(infeLen);
      const infeView = new DataView(infeBox.buffer);
      infeView.setUint32(0, infeLen);
      infeBox.set([0x69, 0x6e, 0x66, 0x65], 4); // "infe"
      infeBox[8] = useInfeV3 ? 3 : 2;
      infeBox[9] = 0; infeBox[10] = 0; infeBox[11] = 1; // flags (hidden item = 1)
      let ipOff = 12;
      if (useInfeV3) {
        infeView.setUint32(ipOff, targetXmpItemId); ipOff += 4;
      } else {
        infeView.setUint16(ipOff, targetXmpItemId); ipOff += 2;
      }
      infeView.setUint16(ipOff, 0); ipOff += 2; // item_protection_index = 0
      infeBox.set([0x6d, 0x69, 0x6d, 0x65], ipOff); ipOff += 4; // "mime"
      infeBox[ipOff++] = 0; // null item_name
      for (let k = 0; k < mimeType.length; k++) {
        infeBox[ipOff + k] = mimeType.charCodeAt(k);
      }

      newIinf = new Uint8Array(iinf.sz + infeBox.length);
      newIinf.set(photoBytes.subarray(iinf.pos, iinf.pos + iinf.sz), 0);
      const newIinfView = new DataView(newIinf.buffer);
      newIinfView.setUint32(0, newIinf.length);
      if (iinfVer === 0) {
        const oc = view.getUint16(iinf.pos + 12);
        newIinfView.setUint16(12, oc + 1);
      } else {
        const oc = view.getUint32(iinf.pos + 12);
        newIinfView.setUint32(12, oc + 1);
      }
      newIinf.set(infeBox, iinf.sz);

      const irefVer = hasIref ? photoBytes[children["iref"].pos + 8] : ((targetXmpItemId > 0xFFFF || primaryItemId > 0xFFFF) ? 1 : 0);
      const cdscLen = (irefVer === 0) ? 14 : 18;
      const cdscBox = new Uint8Array(cdscLen);
      const cdscView = new DataView(cdscBox.buffer);
      cdscView.setUint32(0, cdscLen);
      cdscBox.set([0x63, 0x64, 0x73, 0x63], 4); // "cdsc"
      if (irefVer === 0) {
        cdscView.setUint16(8, targetXmpItemId);
        cdscView.setUint16(10, 1);
        cdscView.setUint16(12, primaryItemId);
      } else {
        cdscView.setUint32(8, targetXmpItemId);
        cdscView.setUint16(12, 1);
        cdscView.setUint32(14, primaryItemId);
      }

      if (hasIref) {
        const iref = children["iref"];
        finalIref = new Uint8Array(iref.sz + cdscBox.length);
        finalIref.set(photoBytes.subarray(iref.pos, iref.pos + iref.sz), 0);
        const irefView = new DataView(finalIref.buffer);
        irefView.setUint32(0, finalIref.length);
        finalIref.set(cdscBox, iref.sz);
      } else {
        finalIref = new Uint8Array(12 + cdscBox.length);
        const irefView = new DataView(finalIref.buffer);
        irefView.setUint32(0, finalIref.length);
        finalIref.set([0x69, 0x72, 0x65, 0x66], 4); // "iref"
        finalIref[8] = irefVer;
        finalIref.set(cdscBox, 12);
      }
    }

    // 7. Compute exact new iloc byte length and metaGrowth before rebuilding offsets
    const ilocHeaderLen = (ilocVer < 2 ? 16 : 18);
    const perItemFixed = (ilocVer < 2 ? 2 : 4) + ((ilocVer === 1 || ilocVer === 2) ? 2 : 0) + 2 + baseOffsetSize + 2;
    const perExtentLen = (((ilocVer === 1 || ilocVer === 2) && indexSize > 0) ? indexSize : 0) + offsetSize + lengthSize;

    let exactNewIlocLen = ilocHeaderLen;
    for (const it of ilocItems) {
      const extCnt = (reuseExistingItem && it.iid === targetXmpItemId) ? 1 : it.extents.length;
      exactNewIlocLen += perItemFixed + extCnt * perExtentLen;
    }
    if (!reuseExistingItem) {
      exactNewIlocLen += perItemFixed + perExtentLen;
    }

    const iinfDelta = newIinf.length - iinf.sz;
    const irefDelta = hasIref ? (finalIref.length - children["iref"].sz) : finalIref.length;
    const ilocDelta = exactNewIlocLen - iloc.sz;
    const metaGrowth = iinfDelta + irefDelta + ilocDelta;

    // Prepare new mdat header
    let newMdatHdr;
    const newMdatPayloadLen = xmpBytes.length + (mdat.sz - mdat.hlen);
    if (mdat.hlen === 8 && (newMdatPayloadLen + 8) < 4294967296) {
      newMdatHdr = new Uint8Array(8);
      const dv = new DataView(newMdatHdr.buffer);
      dv.setUint32(0, newMdatPayloadLen + 8);
      newMdatHdr.set([0x6d, 0x64, 0x61, 0x74], 4);
    } else {
      newMdatHdr = new Uint8Array(16);
      const dv = new DataView(newMdatHdr.buffer);
      dv.setUint32(0, 1);
      newMdatHdr.set([0x6d, 0x64, 0x61, 0x74], 4);
      const totalMdatSize = newMdatPayloadLen + 16;
      const hi = Math.floor(totalMdatSize / 4294967296);
      const lo = totalMdatSize >>> 0;
      dv.setUint32(8, hi);
      dv.setUint32(12, lo);
    }

    const mdatHdrGrowth = newMdatHdr.length - mdat.hlen;
    const totalShift = metaGrowth + mdatHdrGrowth + xmpBytes.length;
    const newXmpOffset = (mdat.pos + metaGrowth) + newMdatHdr.length;

    // 8. Rebuild iloc
    const newIlocBuf = new Uint8Array(exactNewIlocLen);
    const newIlocView = new DataView(newIlocBuf.buffer);
    const finalItemCount = reuseExistingItem ? itemCount : (itemCount + 1);

    newIlocBuf.set(photoBytes.subarray(iloc.pos, iloc.pos + 12), 0);
    newIlocBuf[12] = offLenByte;
    newIlocBuf[13] = baseIdxByte;
    if (ilocVer < 2) {
      newIlocView.setUint16(14, finalItemCount);
    } else {
      newIlocView.setUint32(14, finalItemCount);
    }

    const writeIlocSingleExtentItem = (offsetPtr, itemId, itemOffset, itemLen) => {
      let ptr = offsetPtr;
      if (ilocVer < 2) {
        newIlocView.setUint16(ptr, itemId); ptr += 2;
      } else {
        newIlocView.setUint32(ptr, itemId); ptr += 4;
      }
      if (ilocVer === 1 || ilocVer === 2) {
        newIlocView.setUint16(ptr, 0); ptr += 2; // cm = 0 (file offset)
      }
      newIlocView.setUint16(ptr, 0); ptr += 2; // dref_idx = 0
      if (baseOffsetSize > 0) {
        ptr += baseOffsetSize; // base_offset = 0 (zero-initialized)
      }
      newIlocView.setUint16(ptr, 1); ptr += 2; // extent_count = 1
      if ((ilocVer === 1 || ilocVer === 2) && indexSize > 0) {
        ptr += indexSize; // extent_index = 0
      }
      if (offsetSize === 4) {
        newIlocView.setUint32(ptr, itemOffset); ptr += 4;
      } else if (offsetSize === 8) {
        newIlocView.setUint32(ptr, Math.floor(itemOffset / 4294967296));
        newIlocView.setUint32(ptr + 4, itemOffset >>> 0);
        ptr += 8;
      }
      if (lengthSize === 4) {
        newIlocView.setUint32(ptr, itemLen); ptr += 4;
      } else if (lengthSize === 8) {
        newIlocView.setUint32(ptr, Math.floor(itemLen / 4294967296));
        newIlocView.setUint32(ptr + 4, itemLen >>> 0);
        ptr += 8;
      }
      return ptr;
    };

    let wp = ilocHeaderLen;
    for (const it of ilocItems) {
      if (reuseExistingItem && it.iid === targetXmpItemId) {
        wp = writeIlocSingleExtentItem(wp, targetXmpItemId, newXmpOffset, xmpBytes.length);
        continue;
      }

      if (ilocVer < 2) {
        newIlocView.setUint16(wp, it.iid); wp += 2;
      } else {
        newIlocView.setUint32(wp, it.iid); wp += 4;
      }
      if (ilocVer === 1 || ilocVer === 2) {
        newIlocView.setUint16(wp, it.cm); wp += 2;
      }
      newIlocView.setUint16(wp, it.drefIdx); wp += 2;

      // For cm == 0 with baseOffset > 0 and multiple extents, shift baseOffset once instead of shifting every extent!
      const shiftViaBase = (it.cm === 0 && baseOffsetSize >= 4 && it.baseOffset > 0);
      const newBase = shiftViaBase ? (it.baseOffset + totalShift) : it.baseOffset;
      if (baseOffsetSize === 4) {
        newIlocView.setUint32(wp, newBase); wp += 4;
      } else if (baseOffsetSize === 8) {
        newIlocView.setUint32(wp, Math.floor(newBase / 4294967296));
        newIlocView.setUint32(wp + 4, newBase >>> 0);
        wp += 8;
      } else if (baseOffsetSize > 0) {
        wp += baseOffsetSize;
      }

      newIlocView.setUint16(wp, it.extents.length); wp += 2;
      for (const ext of it.extents) {
        if ((ilocVer === 1 || ilocVer === 2) && indexSize > 0) {
          if (ext.extIndexBytes) newIlocBuf.set(ext.extIndexBytes, wp);
          wp += indexSize;
        }
        // construction_method == 1 means offset is within idat (in meta), not mdat
        const newOff = (it.cm === 1 || shiftViaBase) ? ext.extOffset : (ext.extOffset + totalShift);
        if (offsetSize === 4) {
          newIlocView.setUint32(wp, newOff); wp += 4;
        } else if (offsetSize === 8) {
          newIlocView.setUint32(wp, Math.floor(newOff / 4294967296));
          newIlocView.setUint32(wp + 4, newOff >>> 0);
          wp += 8;
        }
        if (lengthSize === 4) {
          newIlocView.setUint32(wp, ext.extLen); wp += 4;
        } else if (lengthSize === 8) {
          newIlocView.setUint32(wp, Math.floor(ext.extLen / 4294967296));
          newIlocView.setUint32(wp + 4, ext.extLen >>> 0);
          wp += 8;
        }
      }
    }

    if (!reuseExistingItem) {
      wp = writeIlocSingleExtentItem(wp, targetXmpItemId, newXmpOffset, xmpBytes.length);
    }

    newIlocView.setUint32(0, wp);
    const finalIloc = newIlocBuf.subarray(0, wp);

    // 11. Assemble new meta
    const metaChildParts = [];
    for (const name of Object.keys(children)) {
      const ch = children[name];
      if (name === "iinf") metaChildParts.push(newIinf);
      else if (name === "iref") metaChildParts.push(finalIref);
      else if (name === "iloc") metaChildParts.push(finalIloc);
      else metaChildParts.push(photoBytes.subarray(ch.pos, ch.pos + ch.sz));
    }
    if (!hasIref && !reuseExistingItem) {
      metaChildParts.push(finalIref);
    }

    let totalMetaChildrenLen = 0;
    for (const part of metaChildParts) totalMetaChildrenLen += part.length;

    const newMetaHeaderLen = 12; // 4 size + 4 "meta" + 4 ver/flags
    const newMeta = new Uint8Array(newMetaHeaderLen + totalMetaChildrenLen);
    const newMetaView = new DataView(newMeta.buffer);
    newMetaView.setUint32(0, newMeta.length);
    newMeta.set([0x6d, 0x65, 0x74, 0x61], 4); // "meta"
    let mp = newMetaHeaderLen;
    for (const part of metaChildParts) {
      newMeta.set(part, mp);
      mp += part.length;
    }

    // 12. Assemble zero-copy composite Blob with ISOBMFF top-level "mpvd" box wrapping the video stream
    const prefixPart = photoBlob ? photoBlob.slice(0, meta.pos) : photoBytes.slice(0, meta.pos);
    const mdatPayloadPart = photoBlob
      ? photoBlob.slice(mdat.pos + mdat.hlen, mdat.pos + mdat.sz)
      : photoBytes.slice(mdat.pos + mdat.hlen, mdat.pos + mdat.sz);

    return new Blob([
      prefixPart,
      newMeta,
      newMdatHdr,
      xmpBytes,
      mdatPayloadPart,
      mpvdHdr,
      vBlob
    ], { type: 'image/heic' });
  }

  // --- Precomputed CRC-32 Lookup Table for Zero-Copy ZIP ---
  const CRC32_TABLE = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    }
    CRC32_TABLE[i] = c >>> 0;
  }

  async function computeBlobCrc32(blob) {
    const CHUNK_SIZE = 1024 * 1024; // 1 MB window to keep peak RAM tiny on iOS
    const total = blob.size;
    let crc = 0xFFFFFFFF;
    let offset = 0;
    let chunksRead = 0;

    while (offset < total) {
      const end = Math.min(offset + CHUNK_SIZE, total);
      const buf = await blob.slice(offset, end).arrayBuffer();
      const bytes = new Uint8Array(buf);
      for (let i = 0; i < bytes.length; i++) {
        crc = (crc >>> 8) ^ CRC32_TABLE[(crc ^ bytes[i]) & 0xFF];
      }
      offset = end;
      chunksRead++;
      if (chunksRead % 16 === 0) {
        await new Promise(r => setTimeout(r, 0));
      }
    }
    return (crc ^ 0xFFFFFFFF) >>> 0;
  }

  // Builds a valid STORE (uncompressed) ZIP Blob where file payloads remain disk-backed Blob/File references
  async function buildZeroCopyZip(entriesIterable) {
    const zipBlobParts = [];
    const centralDirParts = [];
    const encoder = new TextEncoder();

    let currentOffset = 0n;
    let centralDirSize = 0n;
    let fileCount = 0n;

    for await (const entry of entriesIterable) {
      const fileBlob = entry.input instanceof Blob ? entry.input : new Blob([entry.input]);
      const fileSize = BigInt(fileBlob.size);
      const crc = await computeBlobCrc32(fileBlob);

      const cleanName = String(entry.name).replace(/\\/g, '/').replace(/^\/+/, '');
      const nameBytes = encoder.encode(cleanName);
      const modDate = (entry.lastModified instanceof Date && !isNaN(entry.lastModified))
        ? entry.lastModified
        : new Date();

      const dosTime = (modDate.getSeconds() >> 1) | (modDate.getMinutes() << 5) | (modDate.getHours() << 11);
      const dosDate = modDate.getDate() | ((modDate.getMonth() + 1) << 5) | ((Math.max(1980, modDate.getFullYear()) - 1980) << 9);

      const isFileZip64 = fileSize >= 0xFFFFFFFFn;
      const isOffsetZip64 = currentOffset >= 0xFFFFFFFFn;

      // 1. Local File Header (30 bytes + filename + optional 20-byte ZIP64 extra)
      const localExtraLen = isFileZip64 ? 20 : 0;
      const localHeader = new Uint8Array(30 + nameBytes.length + localExtraLen);
      const lhView = new DataView(localHeader.buffer);

      lhView.setUint32(0, 0x04034b50, true); // Local file header signature
      lhView.setUint16(4, isFileZip64 ? 45 : 20, true); // Version needed
      lhView.setUint16(6, 0x0800, true); // Bit 11: UTF-8 filename
      lhView.setUint16(8, 0, true); // Compression method 0 (STORE)
      lhView.setUint16(10, dosTime, true);
      lhView.setUint16(12, dosDate, true);
      lhView.setUint32(14, crc, true);
      lhView.setUint32(18, isFileZip64 ? 0xFFFFFFFF : Number(fileSize), true);
      lhView.setUint32(22, isFileZip64 ? 0xFFFFFFFF : Number(fileSize), true);
      lhView.setUint16(26, nameBytes.length, true);
      lhView.setUint16(28, localExtraLen, true);
      localHeader.set(nameBytes, 30);

      if (isFileZip64) {
        const ep = 30 + nameBytes.length;
        lhView.setUint16(ep, 0x0001, true); // ZIP64 extra field tag
        lhView.setUint16(ep + 2, 16, true);
        lhView.setBigUint64(ep + 4, fileSize, true);
        lhView.setBigUint64(ep + 12, fileSize, true);
      }

      // Push tiny header + disk-backed Blob/File reference (zero RAM copy of file payload!)
      zipBlobParts.push(localHeader, fileBlob);

      // 2. Central Directory Header
      const cdExtraDataLen = (isFileZip64 ? 16 : 0) + (isOffsetZip64 ? 8 : 0);
      const cdExtraTotalLen = cdExtraDataLen > 0 ? (4 + cdExtraDataLen) : 0;
      const cdHeader = new Uint8Array(46 + nameBytes.length + cdExtraTotalLen);
      const cdView = new DataView(cdHeader.buffer);

      cdView.setUint32(0, 0x02014b50, true); // Central directory signature
      cdView.setUint16(4, (isFileZip64 || isOffsetZip64) ? 45 : 20, true); // Version made by
      cdView.setUint16(6, (isFileZip64 || isOffsetZip64) ? 45 : 20, true); // Version needed
      cdView.setUint16(8, 0x0800, true); // Bit 11: UTF-8
      cdView.setUint16(10, 0, true); // Compression method 0 (STORE)
      cdView.setUint16(12, dosTime, true);
      cdView.setUint16(14, dosDate, true);
      cdView.setUint32(16, crc, true);
      cdView.setUint32(20, isFileZip64 ? 0xFFFFFFFF : Number(fileSize), true);
      cdView.setUint32(24, isFileZip64 ? 0xFFFFFFFF : Number(fileSize), true);
      cdView.setUint16(28, nameBytes.length, true);
      cdView.setUint16(30, cdExtraTotalLen, true);
      cdView.setUint16(32, 0, true); // Comment length
      cdView.setUint16(34, 0, true); // Disk number start
      cdView.setUint16(36, 0, true); // Internal attrs
      cdView.setUint32(38, 0, true); // External attrs
      cdView.setUint32(42, isOffsetZip64 ? 0xFFFFFFFF : Number(currentOffset), true);
      cdHeader.set(nameBytes, 46);

      if (cdExtraTotalLen > 0) {
        let ep = 46 + nameBytes.length;
        cdView.setUint16(ep, 0x0001, true);
        cdView.setUint16(ep + 2, cdExtraDataLen, true);
        ep += 4;
        if (isFileZip64) {
          cdView.setBigUint64(ep, fileSize, true);
          cdView.setBigUint64(ep + 8, fileSize, true);
          ep += 16;
        }
        if (isOffsetZip64) {
          cdView.setBigUint64(ep, currentOffset, true);
        }
      }

      centralDirParts.push(cdHeader);
      currentOffset += BigInt(localHeader.length) + fileSize;
      centralDirSize += BigInt(cdHeader.length);
      fileCount += 1n;
    }

    for (const cdPart of centralDirParts) {
      zipBlobParts.push(cdPart);
    }

    const needZip64Eocd = fileCount >= 0xFFFFn || centralDirSize >= 0xFFFFFFFFn || currentOffset >= 0xFFFFFFFFn;
    if (needZip64Eocd) {
      const zip64Eocd = new Uint8Array(76);
      const z64View = new DataView(zip64Eocd.buffer);
      // ZIP64 End of Central Directory Record (56 bytes)
      z64View.setUint32(0, 0x06064b50, true);
      z64View.setBigUint64(4, 44n, true);
      z64View.setUint16(12, 45, true);
      z64View.setUint16(14, 45, true);
      z64View.setUint32(16, 0, true);
      z64View.setUint32(20, 0, true);
      z64View.setBigUint64(24, fileCount, true);
      z64View.setBigUint64(32, fileCount, true);
      z64View.setBigUint64(40, centralDirSize, true);
      z64View.setBigUint64(48, currentOffset, true);
      // ZIP64 End of Central Directory Locator (20 bytes)
      z64View.setUint32(56, 0x07064b50, true);
      z64View.setUint32(60, 0, true);
      z64View.setBigUint64(64, currentOffset + centralDirSize, true);
      z64View.setUint32(72, 1, true);
      zipBlobParts.push(zip64Eocd);
    }

    const eocd = new Uint8Array(22);
    const eocdView = new DataView(eocd.buffer);
    eocdView.setUint32(0, 0x06054b50, true);
    eocdView.setUint16(4, 0, true);
    eocdView.setUint16(6, 0, true);
    eocdView.setUint16(8, fileCount >= 0xFFFFn ? 0xFFFF : Number(fileCount), true);
    eocdView.setUint16(10, fileCount >= 0xFFFFn ? 0xFFFF : Number(fileCount), true);
    eocdView.setUint32(12, centralDirSize >= 0xFFFFFFFFn ? 0xFFFFFFFF : Number(centralDirSize), true);
    eocdView.setUint32(16, currentOffset >= 0xFFFFFFFFn ? 0xFFFFFFFF : Number(currentOffset), true);
    eocdView.setUint16(20, 0, true);
    zipBlobParts.push(eocd);

    return new Blob(zipBlobParts, { type: 'application/zip' });
  }

  // --- Brainless Batch Processing & ZIP Packaging Trigger ---
  convertBtn.addEventListener('click', async () => {
    const totalPairs = matchedPairs.length;
    const totalPassThrough = passThroughFiles.length;
    const totalWork = totalPairs + totalPassThrough;
    if (totalWork === 0) return;

    convertBtn.disabled = true;
    progressCard.classList.add('visible');
    resultsCard.classList.remove('visible');
    qrSection.classList.remove('visible');
    previewCard.classList.remove('visible');
    processedBlobs = [];
    finalZipBlob = null;

    const convertHeic = convertHeicToggle ? convertHeicToggle.checked : false;
    let firstPreviewItem = null;

    async function* generateZipFiles() {
      const yieldedZipPaths = new Set();
      // 1. Process and Mux all Live Photos one-by-one (zero-copy composite Blobs)
      for (let i = 0; i < totalPairs; i++) {
        const pair = matchedPairs[i];
        const percent = Math.round((i / totalWork) * 95);
        progressBar.style.width = `${percent}%`;
        progressPercent.textContent = `${percent}%`;

        // Yield to event loop so iOS Safari can update UI and run garbage collection
        await new Promise(r => setTimeout(r, 0));

        let muxedBlob;
        let displayPhotoBlob;
        let targetExt;

        const videoMime = getVideoMimeType(pair.video);

        if (pair.format === 'heic' && convertHeic) {
          progressDetails.textContent = `Converting HEIC to 100% JPG & Muxing Live Photo ${i + 1} of ${totalPairs}: ${pair.photo.name}...`;
          const photoBuf = new Uint8Array(await pair.photo.arrayBuffer());
          const { jpegBlob } = await convertHeicToJpegWithExif(pair.photo, photoBuf);
          muxedBlob = await muxJpeg(jpegBlob, pair.video, 750000, pair.isStarred, videoMime);
          displayPhotoBlob = jpegBlob;
          targetExt = 'MP.JPG';
        } else if (pair.format === 'heic') {
          progressDetails.textContent = `Muxing Live Photo ${i + 1} of ${totalPairs}: ${pair.photo.name}...`;
          const photoBuf = new Uint8Array(await pair.photo.arrayBuffer());
          muxedBlob = muxHeic(photoBuf, pair.video, 750000, pair.isStarred, pair.photo, videoMime);
          displayPhotoBlob = pair.photo;
          targetExt = 'MP.HEIC';
        } else {
          progressDetails.textContent = `Muxing Live Photo ${i + 1} of ${totalPairs}: ${pair.photo.name}...`;
          muxedBlob = await muxJpeg(pair.photo, pair.video, 750000, pair.isStarred, videoMime);
          displayPhotoBlob = pair.photo;
          targetExt = 'MP.JPG';
        }

        const outStem = pair.isStarred ? applyStarredStem(pair.stem) : pair.stem;
        const outputFilename = `${outStem}.${targetExt}`;
        const zipPath = pair.dir ? `${pair.dir}/${outputFilename}` : outputFilename;
        yieldedZipPaths.add(zipPath.toUpperCase());

        // Keep preview only for the first photo using disk-backed File references
        if (!firstPreviewItem) {
          firstPreviewItem = {
            filename: outputFilename,
            zipPath,
            blob: muxedBlob,
            photoBlob: displayPhotoBlob,
            videoBlob: pair.video
          };
          processedBlobs = [firstPreviewItem];
        }

        yield {
          name: zipPath,
          input: muxedBlob,
          lastModified: pair.photo.lastModified ? new Date(pair.photo.lastModified) : new Date()
        };
      }

      // 2. Stream all Pass-Through Media (keep disk-backed File references directly)
      for (let i = 0; i < totalPassThrough; i++) {
        const item = passThroughFiles[i];
        const completed = totalPairs + i;
        const percent = Math.round((completed / totalWork) * 95);
        progressBar.style.width = `${percent}%`;
        progressPercent.textContent = `${percent}%`;

        if (i % 5 === 0) await new Promise(r => setTimeout(r, 0));

        if (item.format === 'heic' && convertHeic) {
          progressDetails.textContent = `Converting standalone HEIC ${item.file.name} to 100% JPG...`;
          const fileBuf = new Uint8Array(await item.file.arrayBuffer());
          const { jpegBlob } = await convertHeicToJpegWithExif(item.file, fileBuf);
          let newRelativePath = item.relativePath.replace(/\.heic$/i, '.JPG').replace(/\.heif$/i, '.JPG');
          if (item.isStarred) {
            newRelativePath = applyStarredToRelativePath(newRelativePath);
          }
          if (yieldedZipPaths.has(newRelativePath.toUpperCase())) continue;
          yieldedZipPaths.add(newRelativePath.toUpperCase());
          yield {
            name: newRelativePath,
            input: jpegBlob,
            lastModified: item.file.lastModified ? new Date(item.file.lastModified) : new Date()
          };
        } else {
          progressDetails.textContent = `Bundling media ${i + 1} of ${totalPassThrough}: ${item.file.name}...`;
          const outRelativePath = item.isStarred
            ? applyStarredToRelativePath(item.relativePath)
            : item.relativePath;
          if (yieldedZipPaths.has(outRelativePath.toUpperCase())) continue;
          yieldedZipPaths.add(outRelativePath.toUpperCase());
          yield {
            name: outRelativePath,
            input: item.file,
            lastModified: item.file.lastModified ? new Date(item.file.lastModified) : new Date()
          };
        }
      }
    }

    try {
      finalZipBlob = await buildZeroCopyZip(generateZipFiles());

      progressBar.style.width = '100%';
      progressPercent.textContent = '100%';
      progressDetails.textContent = 'All photos and videos packaged successfully!';

      setTimeout(() => {
        progressCard.classList.remove('visible');
        convertBtn.disabled = false;
        showResults(finalZipBlob, totalPairs, totalPassThrough);
      }, 400);
    } catch (err) {
      console.error('Packaging error:', err);
      progressDetails.textContent = `Error packaging files: ${err.message || err}`;
      convertBtn.disabled = false;
    }
  });

  function showResults(zipBlob, numLivePhotos, numOtherMedia) {
    resultsCard.classList.add('visible');
    const zipSizeMb = (zipBlob.size / (1024 * 1024)).toFixed(1);
    const numStarred = matchedPairs.filter(p => p.isStarred).length + passThroughFiles.filter(f => f.isStarred).length;
    
    let summaryText = `Converted ${numLivePhotos} Live Photos to Google Motion Photos`;
    if (numOtherMedia > 0) {
      summaryText += ` and preserved ${numOtherMedia} other media files`;
    }
    if (numStarred > 0) {
      summaryText += ` • ${numStarred} marked _starred`;
    }
    summaryText += ` (${zipSizeMb} MB total)`;

    successMessage.textContent = summaryText;
    downloadZipBtn.textContent = `Download Package (${zipSizeMb} MB)`;

    // Setup Preview for the first converted Motion Photo
    if (processedBlobs.length > 0) {
      setupPreview(processedBlobs[0]);
    }
  }

  // --- Download ZIP Handler ---
  downloadZipBtn.addEventListener('click', () => {
    if (!finalZipBlob) return;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(finalZipBlob);
    a.download = `Pixel_MotionPhotos_${Date.now()}.zip`;
    a.click();
  });

  function logHostDebug(msg) {
    console.log('[Host P2P]', msg);
    const box = document.getElementById('qrDebugLog');
    if (box) {
      box.style.display = 'block';
      const div = document.createElement('div');
      div.textContent = `[${new Date().toLocaleTimeString()}] ${msg}`;
      box.appendChild(div);
      box.scrollTop = box.scrollHeight;
    }
  }

  // --- QR Code Mobile Sharing (WebRTC Direct Transfer) ---
  showQrBtn.addEventListener('click', async () => {
    if (!finalZipBlob) return;

    qrSection.classList.add('visible');
    qrSection.scrollIntoView({ behavior: 'smooth' });

    const debugBox = document.getElementById('qrDebugLog');
    if (debugBox) {
      debugBox.innerHTML = '';
      debugBox.style.display = 'block';
    }

    qrCodeBox.innerHTML = '<span style="color:#64748b; font-size:12px;">Connecting to transfer network...</span>';
    if (qrTransferStatus) {
      qrTransferStatus.textContent = 'Connecting to transfer network...';
    }
    logHostDebug('Initializing WebRTC Peer...');

    try {
      if (typeof Peer === 'undefined') {
        throw new Error('PeerJS library not loaded');
      }

      if (activeSenderPeer && !activeSenderPeer.destroyed) {
        activeSenderPeer.destroy();
      }

      const senderPeer = new Peer(PEER_CONFIG);
      activeSenderPeer = senderPeer;

      // Unmask mDNS candidate so peer can connect directly over local Wi-Fi or loopback
      if (senderPeer.socket) {
        const origSend = senderPeer.socket.send.bind(senderPeer.socket);
        senderPeer.socket.send = function(data) {
          if (data && data.type === 'CANDIDATE' && data.payload && data.payload.candidate) {
            const cand = data.payload.candidate;
            const candStr = cand.candidate || (typeof cand === 'string' ? cand : '');
            if (candStr.includes('.local')) {
              const lanIp = getActiveLanIp();
              if (lanIp) {
                logHostDebug(`Unmasking mDNS candidate -> ${lanIp}`);

                // Candidate 1: Real LAN IP (for phone on Wi-Fi)
                data.payload.candidate = {
                  candidate: candStr.replace(/[a-zA-Z0-9-]+\.local/g, lanIp),
                  sdpMid: cand.sdpMid,
                  sdpMLineIndex: cand.sdpMLineIndex,
                  usernameFragment: cand.usernameFragment
                };
              }

              // Candidate 2: Always also send loopback (127.0.0.1) for same-computer testing!
              try {
                const dataLoopback = JSON.parse(JSON.stringify(data));
                dataLoopback.payload.candidate = {
                  candidate: candStr.replace(/[a-zA-Z0-9-]+\.local/g, '127.0.0.1'),
                  sdpMid: cand.sdpMid,
                  sdpMLineIndex: cand.sdpMLineIndex,
                  usernameFragment: cand.usernameFragment
                };
                origSend(dataLoopback);
              } catch (_) {}

              // Candidate 3: Also send original candidate
              try {
                const dataOrig = JSON.parse(JSON.stringify(data));
                dataOrig.payload.candidate = {
                  candidate: candStr,
                  sdpMid: cand.sdpMid,
                  sdpMLineIndex: cand.sdpMLineIndex,
                  usernameFragment: cand.usernameFragment
                };
                origSend(dataOrig);
              } catch (_) {}
            }
          }
          return origSend(data);
        };
      }

      // Heartbeat keep-alive to keep WebSocket to 0.peerjs.com alive while waiting for scan
      const keepAlive = setInterval(() => {
        if (senderPeer && !senderPeer.destroyed) {
          try {
            if (senderPeer.socket && senderPeer.socket._ws && senderPeer.socket._ws.readyState === WebSocket.OPEN) {
              senderPeer.socket._ws.send(JSON.stringify({ type: 'PING' }));
            }
          } catch (_) {}
        } else {
          clearInterval(keepAlive);
        }
      }, 5000);

      senderPeer.on('open', (peerId) => {
        logHostDebug(`Registered with signaling network. Peer ID: ${peerId.slice(0, 8)}...`);

        const updateQrDisplay = () => {
          const lanIp = getActiveLanIp();
          let receiveUrl;
          if (window.location.protocol === 'file:') {
            receiveUrl = `https://vaibhavshirole.github.io/LivePhotoBridge/?receive=${peerId}` + (lanIp ? `&ip=${lanIp}` : '');
          } else if (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1') {
            if (lanIp) {
              receiveUrl = `http://${lanIp}:${(serverInfo && serverInfo.port) || 3000}/?receive=${peerId}&ip=${lanIp}`;
            } else {
              receiveUrl = `http://localhost:3000/?receive=${peerId}`;
            }
          } else {
            const currentUrl = new URL(window.location.href);
            currentUrl.searchParams.set('receive', peerId);
            if (lanIp) {
              currentUrl.searchParams.set('ip', lanIp);
            } else {
              currentUrl.searchParams.delete('ip');
            }
            currentUrl.hash = '';
            receiveUrl = currentUrl.toString();
          }

          renderQrCode(receiveUrl);
          qrUrlEl.textContent = receiveUrl;
        };

        updateQrDisplay();
        if (qrTransferStatus) {
          qrTransferStatus.textContent = '';
        }

        const lanIpInputEl = document.getElementById('lanIpInput');
        if (lanIpInputEl) {
          lanIpInputEl.value = getActiveLanIp() || '';
          lanIpInputEl.oninput = () => {
            const val = lanIpInputEl.value.trim();
            if (val) {
              try { localStorage.setItem('bridge_lan_ip', val); } catch (_) {}
            }
            updateQrDisplay();
          };
        }
      });

      senderPeer.on('connection', (conn) => {
        logHostDebug(`Incoming phone connection from: ${conn.peer.slice(0, 8)}...`);
        if (qrTransferStatus) {
          qrTransferStatus.textContent = 'Phone connected. Negotiating channel...';
        }

        if (conn.peerConnection) {
          const origAddIceCandidate = conn.peerConnection.addIceCandidate.bind(conn.peerConnection);
          conn.peerConnection.addIceCandidate = function(candidate) {
            if (candidate && candidate.candidate) {
              const candStr = candidate.candidate;
              const candType = candidate.type || (candStr.match(/typ (\w+)/) || [,'host'])[1];
              const candProto = candidate.protocol || (candStr.match(/\s(udp|tcp)\s/i) || [,'udp'])[1].toLowerCase();
              logHostDebug(`Remote candidate: ${candType} (${candProto})`);

              if (candStr.includes('.local')) {
                // For same-computer testing across browser windows, unmask to 127.0.0.1
                try {
                  const loopbackCand = new RTCIceCandidate({
                    candidate: candStr.replace(/[a-zA-Z0-9-]+\.local/g, '127.0.0.1'),
                    sdpMid: candidate.sdpMid,
                    sdpMLineIndex: candidate.sdpMLineIndex,
                    usernameFragment: candidate.usernameFragment
                  });
                  origAddIceCandidate(loopbackCand).catch(() => {});
                  logHostDebug('Unmasked remote candidate -> 127.0.0.1');
                } catch (_) {}
              }
            }
            return origAddIceCandidate(candidate);
          };

          conn.peerConnection.addEventListener('iceconnectionstatechange', () => {
            const state = conn.peerConnection.iceConnectionState;
            logHostDebug(`ICE State: ${state}`);
            if (state === 'connected' || state === 'completed') {
              logHostDebug('Direct P2P connection established!');
            }
          });
          conn.peerConnection.addEventListener('connectionstatechange', () => {
            logHostDebug(`Connection State: ${conn.peerConnection.connectionState}`);
          });
          conn.peerConnection.addEventListener('icecandidate', (e) => {
            if (e.candidate) {
              logHostDebug(`Candidate: ${e.candidate.type || 'host'} (${e.candidate.protocol})`);
            }
          });
        }

        let transferStarted = false;
        const startTransfer = async () => {
          if (transferStarted) return;
          transferStarted = true;
          logHostDebug('Starting blob stream to phone...');
          if (qrTransferStatus) {
            qrTransferStatus.textContent = 'Sending Motion Photos package...';
          }
          try {
            await sendBlobOverPeerConnection(conn, finalZipBlob, `Pixel_MotionPhotos_${Date.now()}.zip`, (sent, total) => {
              const pct = Math.round((sent / total) * 100);
              if (qrTransferStatus) {
                qrTransferStatus.textContent = `Sending: ${pct}% (${(sent / (1024 * 1024)).toFixed(1)} / ${(total / (1024 * 1024)).toFixed(1)} MB)`;
              }
            });
            logHostDebug('All data chunks sent successfully!');
            if (qrTransferStatus) {
              qrTransferStatus.innerHTML = '<span style="color: #34d399; font-weight: 600;">Package successfully sent!</span>';
            }
          } catch (err) {
            console.error('Transfer error:', err);
            logHostDebug(`Transfer error: ${err.message}`);
            if (qrTransferStatus) {
              qrTransferStatus.innerHTML = '<span style="color: #ef4444;">Transfer interrupted. Please keep both screens open and try again.</span>';
            }
          }
        };

        conn.on('data', (data) => {
          if (data && data.type === 'ready') {
            logHostDebug('Received READY signal from phone.');
            startTransfer();
          }
        });

        conn.on('open', () => {
          logHostDebug('DataChannel OPEN.');
          if (qrTransferStatus) {
            qrTransferStatus.textContent = 'Phone linked. Sending package...';
          }
          setTimeout(() => {
            if (!transferStarted) {
              startTransfer();
            }
          }, 1500);
        });

        conn.on('error', (err) => {
          console.error('Peer connection error:', err);
          logHostDebug(`Conn error: ${err.type || err.message}`);
          if (qrTransferStatus) {
            qrTransferStatus.innerHTML = '<span style="color: #ef4444;">Connection error. Please try scanning again.</span>';
          }
        });
      });

      senderPeer.on('disconnected', () => {
        logHostDebug('Sender peer disconnected from broker, reconnecting...');
        try { senderPeer.reconnect(); } catch (_) {}
      });

      senderPeer.on('error', (err) => {
        console.error('Sender peer error:', err);
        logHostDebug(`Peer error: ${err.type || err.message}`);
        if (qrTransferStatus) {
          qrTransferStatus.innerHTML = `<span style="color: #ef4444;">Transfer network error (${err.type || err.message}). Please use "Download Pixel Package" above.</span>`;
        }
      });
    } catch (err) {
      console.error('Could not start P2P transfer:', err);
      logHostDebug(`Fatal: ${err.message}`);
      if (qrTransferStatus) {
        qrTransferStatus.innerHTML = '<span style="color: #ef4444;">Could not start transfer. Use "Download Pixel Package" above.</span>';
      }
    }
  });

  async function sendBlobOverPeerConnection(conn, blob, filename, onProgress) {
    const CHUNK_SIZE = 64 * 1024; // 64 KB chunk size (optimal for WebRTC)
    const totalBytes = blob.size;
    const totalChunks = Math.ceil(totalBytes / CHUNK_SIZE);

    // Send metadata header
    conn.send({
      type: 'meta',
      filename: filename,
      size: totalBytes,
      totalChunks: totalChunks,
      mimeType: blob.type || 'application/zip'
    });

    let offset = 0;
    const dataChannel = conn.dataChannel;

    if (dataChannel) {
      dataChannel.bufferedAmountLowThreshold = 256 * 1024;
    }

    while (offset < totalBytes) {
      // Flow control / backpressure to prevent WebRTC DataChannel buffer overflows
      if (dataChannel && dataChannel.bufferedAmount > 1024 * 1024) {
        await new Promise((resolve) => {
          let resolved = false;
          const onLow = () => {
            if (!resolved) {
              resolved = true;
              if (dataChannel) dataChannel.removeEventListener('bufferedamountlow', onLow);
              resolve();
            }
          };
          dataChannel.addEventListener('bufferedamountlow', onLow);
          setTimeout(onLow, 50);
        });
      }

      const nextEnd = Math.min(offset + CHUNK_SIZE, totalBytes);
      const chunkBlob = blob.slice(offset, nextEnd);
      const chunk = await chunkBlob.arrayBuffer();

      conn.send(chunk);
      offset = nextEnd;

      if (onProgress) {
        onProgress(offset, totalBytes);
      }
    }

    // Wait until dataChannel is completely flushed
    while (dataChannel && dataChannel.bufferedAmount > 0) {
      await new Promise(r => setTimeout(r, 40));
    }

    // Send completion message
    conn.send({ type: 'done' });
  }

  function renderQrCode(url) {
    qrCodeBox.innerHTML = '';
    new QRCode(qrCodeBox, {
      text: url,
      width: 200,
      height: 200,
      colorDark: '#0a0d14',
      colorLight: '#ffffff',
      correctLevel: QRCode.CorrectLevel.M
    });
  }

  copyLinkBtn.addEventListener('click', () => {
    const text = qrUrlEl.textContent;
    if (text) {
      navigator.clipboard.writeText(text);
      copyLinkBtn.textContent = 'Copied!';
      setTimeout(() => copyLinkBtn.textContent = 'Copy Link', 2000);
    }
  });

  // --- Interactive Motion Player Preview ---
  let isMotionPlaying = false;
  function setupPreview(item) {
    previewCard.classList.add('visible');
    previewTitle.textContent = `Motion Photo Preview: ${item.filename}`;

    const photoUrl = URL.createObjectURL(item.photoBlob);
    const videoUrl = URL.createObjectURL(item.videoBlob);

    previewImg.src = photoUrl;
    previewVid.src = videoUrl;

    previewImg.style.display = 'block';
    previewVid.style.display = 'none';
    isMotionPlaying = false;
    motionToggle.querySelector('span').textContent = '▶ MOTION';

    motionToggle.onclick = () => {
      isMotionPlaying = !isMotionPlaying;
      if (isMotionPlaying) {
        previewImg.style.display = 'none';
        previewVid.style.display = 'block';
        previewVid.play();
        motionToggle.querySelector('span').textContent = '⏹ STILL';
      } else {
        previewVid.pause();
        previewVid.currentTime = 0;
        previewVid.style.display = 'none';
        previewImg.style.display = 'block';
        motionToggle.querySelector('span').textContent = '▶ MOTION';
      }
    };
  }

  // --- Mobile Receiver Mode (P2P Client on Pixel) ---
  function initReceiverMode(hostPeerId) {
    const stepsCard = document.getElementById('stepsCard');
    const mainCard = document.getElementById('mainCard');
    const receiverCard = document.getElementById('receiverCard');
    const receiverTitle = document.getElementById('receiverTitle');
    const receiverStatus = document.getElementById('receiverStatus');
    const receiverProgressBar = document.getElementById('receiverProgressBar');
    const receiverProgressText = document.getElementById('receiverProgressText');
    const receiverSuccessActions = document.getElementById('receiverSuccessActions');
    const receiverDownloadBtn = document.getElementById('receiverDownloadBtn');
    const receiverErrorActions = document.getElementById('receiverErrorActions');

    if (stepsCard) stepsCard.style.display = 'none';
    if (mainCard) mainCard.style.display = 'none';
    if (receiverCard) receiverCard.style.display = 'block';

    function logReceiverDebug(msg) {
      console.log('[Receiver P2P]', msg);
      const box = document.getElementById('receiverDebugLog');
      if (box) {
        box.style.display = 'block';
        const div = document.createElement('div');
        div.textContent = `[${new Date().toLocaleTimeString()}] ${msg}`;
        box.appendChild(div);
        box.scrollTop = box.scrollHeight;
      }
    }

    if (typeof Peer === 'undefined') {
      if (receiverTitle) receiverTitle.textContent = 'Transfer Library Missing';
      if (receiverStatus) receiverStatus.textContent = 'WebRTC transfer library could not be loaded. Please refresh the page.';
      if (receiverErrorActions) receiverErrorActions.style.display = 'block';
      logReceiverDebug('PeerJS library is missing.');
      return;
    }

    if (receiverTitle) receiverTitle.textContent = 'Connecting to computer...';
    if (receiverStatus) receiverStatus.textContent = 'Connecting to transfer network...';
    logReceiverDebug('Initializing receiver peer client...');

    let receiverPeer;
    try {
      receiverPeer = new Peer(PEER_CONFIG);
    } catch (e) {
      console.error('Peer creation failed:', e);
      if (receiverTitle) receiverTitle.textContent = 'Connection Error';
      if (receiverStatus) receiverStatus.textContent = 'Could not initialize P2P client: ' + e.message;
      if (receiverErrorActions) receiverErrorActions.style.display = 'block';
      logReceiverDebug(`Peer creation error: ${e.message}`);
      return;
    }

    let connectionTimeout = setTimeout(() => {
      if (receiverTitle) receiverTitle.textContent = 'Connection Timed Out';
      if (receiverStatus) receiverStatus.textContent = 'Could not establish connection to the computer. Please make sure the computer tab is still open and active, then tap Retry.';
      if (receiverErrorActions) receiverErrorActions.style.display = 'block';
      logReceiverDebug('Connection timed out (45s). Ensure computer tab is open.');
    }, 45000);

    receiverPeer.on('open', (myPeerId) => {
      logReceiverDebug(`Receiver peer active: ${myPeerId.slice(0, 8)}...`);
      logReceiverDebug(`Calling computer peer: ${hostPeerId.slice(0, 8)}...`);
      if (receiverStatus) receiverStatus.textContent = 'Connecting to computer...';

      // Send loopback candidate and real phone LAN IP if discovered from bridge server
      if (receiverPeer.socket) {
        const origReceiverSend = receiverPeer.socket.send.bind(receiverPeer.socket);
        receiverPeer.socket.send = function(data) {
          if (data && data.type === 'CANDIDATE' && data.payload && data.payload.candidate) {
            const cand = data.payload.candidate;
            const candStr = cand.candidate || (typeof cand === 'string' ? cand : '');
            if (candStr.includes('.local')) {
              // If phone detected its own client IP from bridge daemon, unmask to real phone LAN IP
              const myClientIp = serverInfo && serverInfo.clientIp;
              if (myClientIp && myClientIp !== '127.0.0.1' && myClientIp !== 'localhost') {
                try {
                  const dataClient = JSON.parse(JSON.stringify(data));
                  dataClient.payload.candidate = {
                    candidate: candStr.replace(/[a-zA-Z0-9-]+\.local/g, myClientIp),
                    sdpMid: cand.sdpMid,
                    sdpMLineIndex: cand.sdpMLineIndex,
                    usernameFragment: cand.usernameFragment
                  };
                  origReceiverSend(dataClient);
                  logReceiverDebug(`Unmasking receiver candidate -> ${myClientIp}`);
                } catch (_) {}
              }

              // Always also send loopback candidate for same-computer testing
              try {
                const dataLoopback = JSON.parse(JSON.stringify(data));
                dataLoopback.payload.candidate = {
                  candidate: candStr.replace(/[a-zA-Z0-9-]+\.local/g, '127.0.0.1'),
                  sdpMid: cand.sdpMid,
                  sdpMLineIndex: cand.sdpMLineIndex,
                  usernameFragment: cand.usernameFragment
                };
                origReceiverSend(dataLoopback);
              } catch (_) {}
            }
          }
          return origReceiverSend(data);
        };
      }

      const conn = receiverPeer.connect(hostPeerId, {
        reliable: true
      });

      let receivedMeta = null;
      let receivedChunks = [];
      let receivedBytes = 0;

      const handleConnected = () => {
        clearTimeout(connectionTimeout);
        logReceiverDebug('DataChannel OPEN! Connected to host.');
        if (receiverTitle) receiverTitle.textContent = 'Connected! Transferring...';
        if (receiverStatus) receiverStatus.textContent = 'Connected to computer! Waiting for Motion Photos package...';
        try {
          conn.send({ type: 'ready' });
          logReceiverDebug('Sent READY signal to computer.');
        } catch (_) {}
      };

      if (conn.open) {
        handleConnected();
      } else {
        conn.on('open', handleConnected);
      }

      if (conn.peerConnection) {
        const origAddIceCandidate = conn.peerConnection.addIceCandidate.bind(conn.peerConnection);
        conn.peerConnection.addIceCandidate = function(candidate) {
          if (candidate && candidate.candidate) {
            const candStr = candidate.candidate;
            const candType = candidate.type || (candStr.match(/typ (\w+)/) || [,'host'])[1];
            const candProto = candidate.protocol || (candStr.match(/\s(udp|tcp)\s/i) || [,'udp'])[1].toLowerCase();
            logReceiverDebug(`Remote candidate: ${candType} (${candProto})`);

            if (candStr.includes('.local')) {
              const urlParams = new URLSearchParams(window.location.search);
              const targetIp = (serverInfo && serverInfo.ip) || urlParams.get('ip');

              // Always unmask to loopback 127.0.0.1 for same-computer testing
              try {
                const loopbackCand = new RTCIceCandidate({
                  candidate: candStr.replace(/[a-zA-Z0-9-]+\.local/g, '127.0.0.1'),
                  sdpMid: candidate.sdpMid,
                  sdpMLineIndex: candidate.sdpMLineIndex,
                  usernameFragment: candidate.usernameFragment
                });
                origAddIceCandidate(loopbackCand).catch(() => {});
                logReceiverDebug('Unmasking incoming candidate -> 127.0.0.1');
              } catch (_) {}

              // Also unmask to target LAN IP if provided
              if (targetIp && targetIp !== '127.0.0.1' && targetIp !== 'localhost') {
                try {
                  const lanCand = new RTCIceCandidate({
                    candidate: candStr.replace(/[a-zA-Z0-9-]+\.local/g, targetIp),
                    sdpMid: candidate.sdpMid,
                    sdpMLineIndex: candidate.sdpMLineIndex,
                    usernameFragment: candidate.usernameFragment
                  });
                  origAddIceCandidate(lanCand).catch(() => {});
                  logReceiverDebug(`Unmasking incoming candidate -> ${targetIp}`);
                } catch (_) {}
              }
            }
          }
          return origAddIceCandidate(candidate);
        };

        conn.peerConnection.addEventListener('iceconnectionstatechange', () => {
          const iceState = conn.peerConnection.iceConnectionState;
          logReceiverDebug(`ICE State: ${iceState}`);
          if (iceState === 'connected' || iceState === 'completed') {
            clearTimeout(connectionTimeout);
            logReceiverDebug('P2P Direct Channel Connected!');
          } else if (iceState === 'failed') {
            logReceiverDebug('ICE failed. Attempting restart...');
            try { conn.peerConnection.restartIce(); } catch (_) {}
          }
        });
        conn.peerConnection.addEventListener('connectionstatechange', () => {
          logReceiverDebug(`Connection State: ${conn.peerConnection.connectionState}`);
        });
        conn.peerConnection.addEventListener('icecandidate', (e) => {
          if (e.candidate) {
            logReceiverDebug(`Candidate: ${e.candidate.type || 'host'} (${e.candidate.protocol})`);
          }
        });
      }

      conn.on('data', (data) => {
        if (data && typeof data === 'object' && !(data instanceof ArrayBuffer) && !(data instanceof Uint8Array)) {
          if (data.type === 'meta') {
            receivedMeta = data;
            receivedChunks = [];
            receivedBytes = 0;
            logReceiverDebug(`Receiving metadata: ${data.filename} (${(data.size / (1024 * 1024)).toFixed(1)} MB)...`);
            if (receiverTitle) receiverTitle.textContent = 'Receiving Motion Photos...';
            if (receiverStatus) receiverStatus.textContent = `Receiving ${data.filename} (${(data.size / (1024 * 1024)).toFixed(1)} MB)...`;
          } else if (data.type === 'done') {
            const finalBlob = new Blob(receivedChunks, { type: (receivedMeta && receivedMeta.mimeType) || 'application/zip' });
            receivedChunks = [];
            const filename = (receivedMeta && receivedMeta.filename) || 'Pixel_MotionPhotos.zip';
            const blobSizeMb = (finalBlob.size / (1024 * 1024)).toFixed(1);

            logReceiverDebug(`Transfer Complete! Received ${filename} (${blobSizeMb} MB).`);
            if (receiverTitle) receiverTitle.textContent = 'Transfer Complete';
            if (receiverStatus) receiverStatus.textContent = `Successfully received ${filename} (${blobSizeMb} MB).`;
            if (receiverProgressBar) receiverProgressBar.style.width = '100%';
            if (receiverProgressText) receiverProgressText.textContent = '100%';
            if (receiverSuccessActions) receiverSuccessActions.style.display = 'block';

            const downloadUrl = URL.createObjectURL(finalBlob);

            if (receiverDownloadBtn) {
              receiverDownloadBtn.onclick = () => {
                const a = document.createElement('a');
                a.href = downloadUrl;
                a.download = filename;
                document.body.appendChild(a);
                a.click();
                document.body.removeChild(a);
              };
            }

            // Auto-trigger download
            try {
              const a = document.createElement('a');
              a.href = downloadUrl;
              a.download = filename;
              document.body.appendChild(a);
              a.click();
              document.body.removeChild(a);
            } catch (err) {
              console.warn('Auto download blocked by browser:', err);
            }
          }
        } else {
          // Binary chunk (ArrayBuffer)
          const byteLen = data.byteLength || (data.buffer && data.buffer.byteLength) || data.length || 0;
          receivedChunks.push(data);
          // Periodically compact ArrayBuffers into a Blob so the browser can spill to disk and free JS heap
          if (receivedChunks.length >= 256) {
            receivedChunks = [new Blob(receivedChunks)];
          }
          receivedBytes += byteLen;

          if (receivedMeta && receivedMeta.size > 0) {
            const pct = Math.round((receivedBytes / receivedMeta.size) * 100);
            if (receiverProgressBar) receiverProgressBar.style.width = `${pct}%`;
            if (receiverProgressText) receiverProgressText.textContent = `${pct}% (${(receivedBytes / (1024 * 1024)).toFixed(1)} / ${(receivedMeta.size / (1024 * 1024)).toFixed(1)} MB)`;
          }
        }
      });

      conn.on('error', (err) => {
        console.error('Peer connection error:', err);
        clearTimeout(connectionTimeout);
        if (receiverTitle) receiverTitle.textContent = 'Transfer Interrupted';
        if (receiverStatus) receiverStatus.textContent = 'The connection to the computer was lost. Please keep both browser tabs open and scan again.';
        if (receiverErrorActions) receiverErrorActions.style.display = 'block';
      });

      conn.on('close', () => {
        if (!receivedMeta || receivedBytes < (receivedMeta ? receivedMeta.size : 1)) {
          clearTimeout(connectionTimeout);
          if (receiverTitle) receiverTitle.textContent = 'Connection Closed';
          if (receiverStatus) receiverStatus.textContent = 'The connection closed before the package transfer finished.';
          if (receiverErrorActions) receiverErrorActions.style.display = 'block';
        }
      });
    });

    receiverPeer.on('disconnected', () => {
      console.warn('Receiver peer disconnected, attempting reconnect...');
      receiverPeer.reconnect();
    });

    receiverPeer.on('error', (err) => {
      console.error('Receiver peer error:', err);
      clearTimeout(connectionTimeout);
      if (receiverTitle) receiverTitle.textContent = 'Connection Error';
      if (receiverStatus) receiverStatus.textContent = 'Could not connect to transfer network (' + (err.type || err.message) + '). Please tap Retry.';
      if (receiverErrorActions) receiverErrorActions.style.display = 'block';
    });
  }
});

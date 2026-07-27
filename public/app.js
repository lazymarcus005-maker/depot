'use strict';

const $ = (s) => document.querySelector(s);
const SOFT_CAP = 1024 * 1024 * 1024;
const CHUNK = 5 * 1024 * 1024;
const MP_THRESHOLD = 8 * 1024 * 1024;

const state = {
  key: localStorage.getItem('depot.key') || '',
  buckets: [],
  bucket: null,
  prefix: '',
  objects: [],
  query: '',
  view: localStorage.getItem('depot.view') || 'grid',
  selected: null,
  loading: false,
  uploads: { done: 0, total: 0 },
  selectMode: false,
  selection: new Set(),
  keyPromptOpen: false
};

const enc = (k) => k.split('/').map(encodeURIComponent).join('/');

function authHeaders(extra = {}) {
  return state.key ? { Authorization: `Bearer ${state.key}`, ...extra } : { ...extra };
}

async function api(path, opts = {}) {
  opts.headers = authHeaders(opts.headers || {});
  const res = await fetch(path, opts);
  if (res.status === 401) {
    promptKey();
    throw new Error('unauthorized');
  }
  if (!res.ok) {
    let msg = `${res.status} ${res.statusText}`;
    try { msg = (await res.json()).error || msg; } catch (_) {}
    throw new Error(msg);
  }
  return res.json();
}

function fmtBytes(n) {
  if (n === 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
  const v = n / Math.pow(1024, i);
  return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}

function fmtDate(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  const p = (x) => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

const KINDS = [
  { kind: 'img', exts: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'avif', 'bmp', 'ico'] },
  { kind: 'media', exts: ['mp4', 'mov', 'webm', 'mkv', 'mp3', 'wav', 'ogg', 'flac', 'm4a'] },
  { kind: 'code', exts: ['js', 'ts', 'jsx', 'tsx', 'json', 'html', 'css', 'py', 'sh', 'yml', 'yaml', 'toml', 'xml', 'sql', 'go', 'rs', 'c', 'cpp', 'java', 'md'] },
  { kind: 'doc', exts: ['pdf', 'txt', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'csv', 'rtf'] },
  { kind: 'archive', exts: ['zip', 'tar', 'gz', 'bz2', '7z', 'rar', 'xz'] }
];

const extOf = (key) => {
  const base = key.split('/').pop();
  const i = base.lastIndexOf('.');
  return i > 0 ? base.slice(i + 1).toLowerCase() : '';
};

const kindOf = (key) => {
  const e = extOf(key);
  const hit = KINDS.find((k) => k.exts.includes(e));
  return hit ? hit.kind : 'misc';
};

const FILE_SVGS = {
  img: `<svg viewBox="0 0 44 52" width="40" height="47"><rect x="2" y="2" width="34" height="44" fill="#fff" stroke="#0F1A22" stroke-width="2.5"/><path d="M36 2l6 6h-6z" fill="#1E8F77" stroke="#0F1A22" stroke-width="2" stroke-linejoin="round"/><circle cx="13" cy="17" r="4" fill="#FFC940" stroke="#0F1A22" stroke-width="2"/><path d="M5 42l10-12 7 8 5-5 10 9" fill="none" stroke="#1E8F77" stroke-width="2.5" stroke-linejoin="round"/></svg>`,
  media: `<svg viewBox="0 0 44 52" width="40" height="47"><rect x="2" y="2" width="34" height="44" fill="#fff" stroke="#0F1A22" stroke-width="2.5"/><path d="M36 2l6 6h-6z" fill="#FF5C1F" stroke="#0F1A22" stroke-width="2" stroke-linejoin="round"/><path d="M15 16v18l14-9z" fill="#FF5C1F" stroke="#0F1A22" stroke-width="2.5" stroke-linejoin="round"/></svg>`,
  code: `<svg viewBox="0 0 44 52" width="40" height="47"><rect x="2" y="2" width="34" height="44" fill="#fff" stroke="#0F1A22" stroke-width="2.5"/><path d="M36 2l6 6h-6z" fill="#FFC940" stroke="#0F1A22" stroke-width="2" stroke-linejoin="round"/><path d="M13 19l-6 7 6 7M25 19l6 7-6 7M21 15l-4 18" stroke="#0F1A22" stroke-width="2.5" fill="none" stroke-linecap="square"/></svg>`,
  doc: `<svg viewBox="0 0 44 52" width="40" height="47"><rect x="2" y="2" width="34" height="44" fill="#fff" stroke="#0F1A22" stroke-width="2.5"/><path d="M36 2l6 6h-6z" fill="#2B5FE3" stroke="#0F1A22" stroke-width="2" stroke-linejoin="round"/><path d="M9 16h20M9 23h20M9 30h20M9 37h13" stroke="#2B5FE3" stroke-width="2.5" stroke-linecap="square"/></svg>`,
  archive: `<svg viewBox="0 0 44 52" width="40" height="47"><rect x="2" y="2" width="34" height="44" fill="#fff" stroke="#0F1A22" stroke-width="2.5"/><path d="M36 2l6 6h-6z" fill="#0F1A22" stroke="#0F1A22" stroke-width="2" stroke-linejoin="round"/><path d="M16 6h6v5h-6zM16 14h6v5h-6zM16 22h6v5h-6z" fill="#FFC940" stroke="#0F1A22" stroke-width="2"/><rect x="15" y="31" width="8" height="9" fill="none" stroke="#0F1A22" stroke-width="2.5"/></svg>`,
  misc: `<svg viewBox="0 0 44 52" width="40" height="47"><rect x="2" y="2" width="34" height="44" fill="#fff" stroke="#0F1A22" stroke-width="2.5"/><path d="M36 2l6 6h-6z" fill="#B9C4B4" stroke="#0F1A22" stroke-width="2" stroke-linejoin="round"/><path d="M12 20h14M12 27h14M12 34h8" stroke="#B9C4B4" stroke-width="2.5" stroke-linecap="square"/></svg>`,
  folder: `<svg viewBox="0 0 52 44" width="47" height="40"><path d="M3 6h15l5 6h26v27H3z" fill="#FFC940" stroke="#0F1A22" stroke-width="2.5" stroke-linejoin="round"/><path d="M3 15h46" stroke="#0F1A22" stroke-width="2.5"/><rect x="19" y="22" width="14" height="5" fill="#0F1A22"/></svg>`
};

function toast(msg, type = 'ok') {
  const el = document.createElement('div');
  el.className = `toast ${type === 'ok' ? '' : type}`;
  el.textContent = msg;
  $('#toasts').appendChild(el);
  setTimeout(() => {
    el.classList.add('out');
    setTimeout(() => el.remove(), 300);
  }, 3400);
}

function objectUrl(bucket, key) {
  return `${location.origin}/${enc(bucket)}/${enc(key)}`;
}

function policyOf(bucket) {
  const b = state.buckets.find((x) => x.name === bucket);
  return b ? b.policy : 'private';
}

const blobCache = new Map();

async function resolveUrl(o) {
  const direct = objectUrl(state.bucket, o.key);
  if (policyOf(state.bucket) === 'public-read') return direct;
  if (blobCache.has(o.key)) return blobCache.get(o.key);
  const res = await fetch(direct, { headers: authHeaders() });
  if (!res.ok) throw new Error(`fetch ${res.status}`);
  const url = URL.createObjectURL(await res.blob());
  blobCache.set(o.key, url);
  return url;
}

/* ================= AUTH ================= */

function renderKeyChip() {
  const label = $('#keyLabel');
  const chip = $('#keyChip');
  if (state.key) {
    label.textContent = `key ${state.key.slice(0, 7)}…${state.key.slice(-4)}`;
    chip.classList.add('has');
  } else {
    label.textContent = 'no access key — click to set';
    chip.classList.remove('has');
  }
}

function promptKey() {
  if (state.keyPromptOpen) return;
  state.keyPromptOpen = true;
  openModal({
    title: 'Access key required',
    text: 'The console is locked. Paste the access key printed in the server log at startup (also stored in <b>data/.auth.json</b>).',
    confirm: 'Unlock console',
    input: true,
    placeholder: 'dp_…',
    hint: 'stored locally in this browser only',
    onClose: () => { state.keyPromptOpen = false; },
    onConfirm: async (value) => {
      state.key = value;
      localStorage.setItem('depot.key', value);
      renderKeyChip();
      toast('key saved — unlocking');
      await loadBuckets();
    }
  });
  setTimeout(() => {
    const inp = $('#modalInput');
    if (inp && state.key) inp.value = state.key;
  }, 60);
}

/* ================= BUCKETS ================= */

async function loadBuckets() {
  try {
    const { buckets } = await api('/api/buckets');
    state.buckets = buckets;
    setApiState(true);
    renderBuckets();
    renderVolume();
    if (!state.bucket && buckets.length > 0) selectBucket(buckets[0].name);
    else if (!state.bucket) renderNoBucket();
  } catch (err) {
    if (err.message === 'unauthorized') {
      setApiState(false);
      renderLocked();
      return;
    }
    setApiState(false);
    toast(`Cannot reach storage API — ${err.message}`, 'err');
  }
}

function setApiState(ok) {
  const dot = $('#apiDot');
  dot.className = `dot ${ok ? 'dot-ok' : 'dot-err'}`;
  $('#apiState').textContent = ok ? 'api online · :4000' : 'api unreachable';
}

function renderVolume() {
  const total = state.buckets.reduce((s, b) => s + b.size, 0);
  const pct = Math.min(100, (total / SOFT_CAP) * 100);
  $('#volumeFill').style.width = `${Math.max(pct, total > 0 ? 1.5 : 0)}%`;
  $('#volumePct').textContent = `${pct < 0.1 && total > 0 ? '<0.1' : pct.toFixed(1)}%`;
  $('#volumeSub').textContent = `${fmtBytes(total)} of ${fmtBytes(SOFT_CAP)} · ${state.buckets.length} bucket${state.buckets.length === 1 ? '' : 's'}`;
}

function renderBuckets() {
  const list = $('#bucketList');
  const max = Math.max(1, ...state.buckets.map((b) => b.size));
  $('#bucketCount').textContent = state.buckets.length;

  list.innerHTML = '';
  state.buckets.forEach((b, i) => {
    const el = document.createElement('div');
    el.className = `bucket-item${state.bucket === b.name ? ' active' : ''}`;
    el.style.animationDelay = `${i * 40}ms`;
    el.innerHTML = `
      <button class="bucket-del" title="Delete bucket" aria-label="Delete ${escapeHtml(b.name)}">
        <svg viewBox="0 0 12 12" width="10" height="10"><path d="M2 2l8 8M10 2l-8 8" stroke="currentColor" stroke-width="2" stroke-linecap="square"/></svg>
      </button>
      <span class="bucket-name"><i class="bucket-glyph"></i>${escapeHtml(b.name)}${b.policy === 'public-read' ? '<em class="bucket-pol">PUB</em>' : ''}</span>
      <span class="bucket-meta"><span>${b.objects} obj</span><span>${fmtBytes(b.size)}</span></span>
      <span class="bucket-bar"><i style="width:${(b.size / max) * 100}%"></i></span>`;
    el.addEventListener('click', (e) => {
      if (e.target.closest('.bucket-del')) confirmDeleteBucket(b);
      else selectBucket(b.name);
    });
    list.appendChild(el);
  });
}

function selectBucket(name) {
  state.bucket = name;
  state.prefix = '';
  state.query = '';
  state.selected = null;
  exitSelectMode();
  $('#searchInput').value = '';
  $('#searchInput').disabled = false;
  closeDrawer();
  renderBuckets();
  loadObjects();
}

function confirmDeleteBucket(b) {
  openModal({
    danger: true,
    title: 'Delete bucket?',
    text: `<b>${escapeHtml(b.name)}</b> and its <b>${b.objects}</b> object${b.objects === 1 ? '' : 's'} (${fmtBytes(b.size)}) will be permanently removed from the volume.`,
    confirm: 'Delete bucket',
    onConfirm: async () => {
      try {
        await api(`/${encodeURIComponent(b.name)}`, { method: 'DELETE' });
        toast(`bucket "${b.name}" deleted`);
        if (state.bucket === b.name) state.bucket = null;
        await loadBuckets();
        if (!state.bucket) renderNoBucket();
      } catch (err) {
        if (err.message !== 'unauthorized') toast(`delete failed — ${err.message}`, 'err');
      }
    }
  });
}

/* ================= OBJECTS ================= */

async function loadObjects() {
  if (!state.bucket) return;
  state.loading = true;
  renderSkeleton();
  renderMasthead();
  renderCrumbs();
  try {
    const data = await api(`/${encodeURIComponent(state.bucket)}`);
    state.objects = data.objects || [];
    state.loading = false;
    renderObjects();
    renderMasthead();
    renderFoot();
  } catch (err) {
    state.loading = false;
    if (err.message !== 'unauthorized') {
      toast(`listing failed — ${err.message}`, 'err');
      renderEmpty('Listing failed', 'The bucket could not be read from disk.');
    }
  }
}

function renderMasthead() {
  const t = $('#mastTitle');
  const chip = $('#policyChip');
  if (!state.bucket) {
    t.textContent = 'Select a bucket';
    $('#mastStats').innerHTML = '';
    chip.hidden = true;
    return;
  }
  t.innerHTML = `${escapeHtml(state.bucket)}<span class="slash">/</span>`;
  const inPrefix = state.objects.filter((o) => o.key.startsWith(state.prefix));
  const size = inPrefix.reduce((s, o) => s + (o.size || 0), 0);
  $('#mastStats').innerHTML =
    `<span><b>${inPrefix.length}</b> object${inPrefix.length === 1 ? '' : 's'}</span><span class="sep">//</span>` +
    `<span><b>${fmtBytes(size)}</b> in view</span>` +
    (state.prefix ? `<span class="sep">//</span><span>prefix <b>${escapeHtml(state.prefix)}</b></span>` : '');

  const policy = policyOf(state.bucket);
  chip.hidden = false;
  chip.textContent = policy === 'public-read' ? '◉ PUBLIC-READ' : '◌ PRIVATE';
  chip.className = `policy-chip ${policy === 'public-read' ? 'pub' : 'priv'}`;
  chip.title = 'Click to toggle bucket access policy';
}

async function togglePolicy() {
  if (!state.bucket) return;
  const b = state.buckets.find((x) => x.name === state.bucket);
  if (!b) return;
  const next = b.policy === 'public-read' ? 'private' : 'public-read';
  try {
    await api(`/api/buckets/${encodeURIComponent(state.bucket)}/policy`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ policy: next })
    });
    b.policy = next;
    blobCache.clear();
    renderMasthead();
    renderBuckets();
    toast(`${state.bucket} → ${next}`);
  } catch (err) {
    if (err.message !== 'unauthorized') toast(`policy change failed — ${err.message}`, 'err');
  }
}

function renderCrumbs() {
  const box = $('#crumbs');
  box.innerHTML = `<span class="crumb crumb-root">depot</span>`;
  if (!state.bucket) return;

  const parts = state.prefix.split('/').filter(Boolean);
  const b = document.createElement('span');
  b.className = `crumb${parts.length === 0 ? ' crumb-here' : ''}`;
  b.textContent = state.bucket;
  if (parts.length > 0) b.addEventListener('click', () => navigate(''));
  box.appendChild(sep());
  box.appendChild(b);

  parts.forEach((p, i) => {
    box.appendChild(sep());
    const c = document.createElement('span');
    const isLast = i === parts.length - 1;
    c.className = `crumb${isLast ? ' crumb-here' : ''}`;
    c.textContent = p;
    if (!isLast) c.addEventListener('click', () => navigate(parts.slice(0, i + 1).join('/') + '/'));
    box.appendChild(c);
  });

  function sep() {
    const s = document.createElement('span');
    s.className = 'crumb-sep';
    s.textContent = '▸';
    return s;
  }
}

function navigate(prefix) {
  state.prefix = prefix;
  state.selected = null;
  state.selection.clear();
  renderSelectBar();
  closeDrawer();
  loadObjects();
}

function currentItems() {
  const q = state.query.trim().toLowerCase();
  const scoped = state.objects.filter((o) => o.key.startsWith(state.prefix));

  if (q) {
    return { searching: true, files: scoped.filter((o) => o.key.toLowerCase().includes(q)) };
  }

  const folders = new Map();
  const files = [];
  for (const o of scoped) {
    const rest = o.key.slice(state.prefix.length);
    const slash = rest.indexOf('/');
    if (slash === -1) {
      files.push(o);
    } else {
      const name = rest.slice(0, slash);
      const f = folders.get(name) || { name, prefix: state.prefix + name + '/', count: 0, size: 0 };
      f.count += 1;
      f.size += o.size || 0;
      folders.set(name, f);
    }
  }
  files.sort((a, b) => a.key.localeCompare(b.key));
  return { searching: false, folders: [...folders.values()].sort((a, b) => a.name.localeCompare(b.name)), files };
}

function renderSkeleton() {
  $('#content').innerHTML = `<div class="skel-grid">${'<div class="skel"></div>'.repeat(8)}</div>`;
}

function renderObjects() {
  const items = currentItems();
  const box = $('#content');
  const grid = state.view === 'grid';

  if (items.searching) {
    if (items.files.length === 0) return renderEmpty('No matches', `Nothing in "${escapeHtml(state.bucket)}" matches "${escapeHtml(state.query)}".`);
    box.innerHTML = grid ? '<div class="grid"></div>' : listShell();
    const host = grid ? box.firstChild : box.querySelector('.list');
    if (!grid) fillListHead(host);
    items.files.forEach((o, i) => host.appendChild(grid ? fileCard(o, i, true) : fileRow(o, i, true)));
    renderFoot();
    return;
  }

  const { folders, files } = items;
  if (folders.length === 0 && files.length === 0) {
    if (state.prefix) return renderEmpty('Empty folder', 'Nothing stored under this prefix yet. Drop files anywhere to upload.');
    return renderEmpty('Bucket is empty', 'Drop files anywhere on this window, or hit Upload, to load your first cargo.');
  }

  box.innerHTML = grid ? '<div class="grid"></div>' : listShell();
  const host = grid ? box.firstChild : box.querySelector('.list');
  if (!grid) fillListHead(host);

  let i = 0;
  for (const f of folders) host.appendChild(grid ? folderCard(f, i++) : folderRow(f, i++));
  for (const o of files) host.appendChild(grid ? fileCard(o, i++) : fileRow(o, i++));
  renderFoot();
}

function listShell() {
  return `<div class="list"></div>`;
}

function fillListHead(host) {
  const head = document.createElement('div');
  head.className = 'list-head';
  head.innerHTML = `<span>Name</span><span>Size</span><span class="h-date">Modified</span><span></span>`;
  host.appendChild(head);
}

const CHECK_SVG = `<svg viewBox="0 0 14 14" width="11" height="11"><path d="M2.5 7.5l3 3 6-7" stroke="currentColor" stroke-width="2.4" fill="none" stroke-linecap="square"/></svg>`;

function selId(type, key) {
  return `${type}:${key}`;
}

function toggleSelect(type, key) {
  const id = selId(type, key);
  if (state.selection.has(id)) state.selection.delete(id);
  else state.selection.add(id);
  renderSelectBar();
  document.querySelectorAll(`[data-sel="${cssEscape(id)}"]`).forEach((el) => {
    el.classList.toggle('selected', state.selection.has(id));
  });
}

function folderCard(f, i) {
  const id = selId('folder', f.prefix);
  const el = document.createElement('div');
  el.className = `card${state.selectMode && state.selection.has(id) ? ' selected' : ''}`;
  el.dataset.sel = id;
  el.style.setProperty('--d', `${Math.min(i, 14) * 35}ms`);
  el.innerHTML = `
    <span class="card-check">${CHECK_SVG}</span>
    <button class="card-ren" title="Rename folder">
      <svg viewBox="0 0 14 14" width="11" height="11"><path d="M2 12l1-4 7-7 3 3-7 7-4 1z" stroke="currentColor" stroke-width="1.6" fill="none" stroke-linejoin="round"/></svg>
    </button>
    <span class="card-tab tab-folder">DIR</span>
    <div class="card-icon">${FILE_SVGS.folder}</div>
    <div class="card-name">${escapeHtml(f.name)}/</div>
    <div class="card-meta"><span>${f.count} object${f.count === 1 ? '' : 's'}</span><span>${fmtBytes(f.size)}</span></div>`;
  el.addEventListener('click', (e) => {
    if (e.target.closest('.card-ren')) {
      e.stopPropagation();
      return promptRenamePrefix(f);
    }
    if (state.selectMode) return toggleSelect('folder', f.prefix);
    navigate(f.prefix);
  });
  return el;
}

function fileCard(o, i, fullKey) {
  const kind = kindOf(o.key);
  const id = selId('file', o.key);
  const el = document.createElement('div');
  el.className = `card${state.selectMode && state.selection.has(id) ? ' selected' : ''}`;
  el.dataset.sel = id;
  el.style.setProperty('--d', `${Math.min(i, 14) * 35}ms`);
  el.innerHTML = `
    <span class="card-check">${CHECK_SVG}</span>
    <span class="card-tab tab-${kind}">${(extOf(o.key) || 'bin').slice(0, 4).toUpperCase()}</span>
    <div class="card-icon">${FILE_SVGS[kind]}</div>
    <div class="card-name">${escapeHtml(fullKey ? o.key : o.key.slice(state.prefix.length))}</div>
    <div class="card-meta"><span>${fmtBytes(o.size)}</span><span>${fmtDate(o.lastModified).slice(0, 10)}</span></div>`;
  el.addEventListener('click', () => {
    if (state.selectMode) return toggleSelect('file', o.key);
    openDrawer(o);
  });
  if (kind === 'img') thumbify(el, o);
  return el;
}

function thumbify(el, o) {
  resolveUrl(o)
    .then((url) => {
      if (!el.isConnected) return;
      const box = el.querySelector('.card-icon');
      const img = new Image();
      img.className = 'card-thumb';
      img.alt = '';
      img.src = url;
      img.onerror = () => img.remove();
      box.appendChild(img);
    })
    .catch(() => {});
}

function folderRow(f, i) {
  const el = document.createElement('div');
  el.className = 'list-row';
  el.style.setProperty('--d', `${Math.min(i, 18) * 25}ms`);
  el.innerHTML = `
    <span class="list-name"><span class="list-chip tab-folder">DIR</span><span class="name">${escapeHtml(f.name)}/</span></span>
    <span class="list-size">${fmtBytes(f.size)}</span>
    <span class="list-date">${f.count} object${f.count === 1 ? '' : 's'}</span>
    <span class="list-actions">
      <button class="iconbtn" title="Rename" data-act="ren">
        <svg viewBox="0 0 14 14" width="12" height="12"><path d="M2 12l1-4 7-7 3 3-7 7-4 1z" stroke="currentColor" stroke-width="1.6" fill="none" stroke-linejoin="round"/></svg>
      </button>
    </span>`;
  el.addEventListener('click', (e) => {
    if (e.target.closest('[data-act="ren"]')) return promptRenamePrefix(f);
    navigate(f.prefix);
  });
  return el;
}

function fileRow(o, i, fullKey) {
  const kind = kindOf(o.key);
  const el = document.createElement('div');
  el.className = 'list-row';
  el.style.setProperty('--d', `${Math.min(i, 18) * 25}ms`);
  el.innerHTML = `
    <span class="list-name"><span class="list-chip tab-${kind}">${(extOf(o.key) || 'bin').slice(0, 4).toUpperCase()}</span><span class="name">${escapeHtml(fullKey ? o.key : o.key.slice(state.prefix.length))}</span></span>
    <span class="list-size">${fmtBytes(o.size)}</span>
    <span class="list-date">${fmtDate(o.lastModified)}</span>
    <span class="list-actions">
      <button class="iconbtn" title="Download" data-act="dl">
        <svg viewBox="0 0 14 14" width="12" height="12"><path d="M7 2v8M3.5 6.5L7 10l3.5-3.5" stroke="currentColor" stroke-width="1.8" fill="none" stroke-linecap="square"/><path d="M2 12h10" stroke="currentColor" stroke-width="1.8" stroke-linecap="square"/></svg>
      </button>
      <button class="iconbtn danger" title="Delete" data-act="del">
        <svg viewBox="0 0 14 14" width="12" height="12"><path d="M3 4h8M6 4V2.5h2V4M4 4l.7 8h4.6L10 4" stroke="currentColor" stroke-width="1.6" fill="none" stroke-linecap="square"/></svg>
      </button>
    </span>`;
  el.addEventListener('click', (e) => {
    const act = e.target.closest('[data-act]');
    if (!act) return openDrawer(o);
    e.stopPropagation();
    if (act.dataset.act === 'dl') downloadObject(o);
    else deleteObject(o);
  });
  return el;
}

function renderNoBucket() {
  state.bucket = null;
  $('#searchInput').disabled = true;
  $('#policyChip').hidden = true;
  renderMasthead();
  renderCrumbs();
  $('#content').innerHTML = '';
  renderEmpty('No buckets yet', 'Create your first bucket to start storing objects.', true);
  $('#stageFoot').textContent = '';
}

function renderLocked() {
  $('#searchInput').disabled = true;
  $('#policyChip').hidden = true;
  $('#mastTitle').textContent = 'Console locked';
  $('#mastStats').innerHTML = '';
  $('#crumbs').innerHTML = `<span class="crumb crumb-root">depot</span>`;
  renderEmpty('Access key required', 'This storage node is private. Set the access key to continue.');
  $('#stageFoot').textContent = '';
  $('#bucketList').innerHTML = '';
  $('#bucketCount').textContent = '0';
  promptKey();
}

function renderEmpty(title, text, showCta) {
  $('#content').innerHTML = `
    <div class="empty">
      <div class="empty-box">
        <svg viewBox="0 0 92 74" width="92" height="74">
          <rect x="10" y="26" width="72" height="42" fill="#fff" stroke="#0F1A22" stroke-width="3"/>
          <path d="M10 26l10-14h52l10 14" fill="#FFC940" stroke="#0F1A22" stroke-width="3" stroke-linejoin="round"/>
          <path d="M10 26h72" stroke="#0F1A22" stroke-width="3"/>
          <rect x="38" y="38" width="16" height="8" fill="#0F1A22"/>
          <path d="M30 8l6 6M62 8l-6 6M46 4v8" stroke="#FF5C1F" stroke-width="3" stroke-linecap="square"/>
        </svg>
      </div>
      <h3>${title}</h3>
      <p>${text}</p>
      ${showCta ? '<span class="mono-hint">▸ NEW BUCKET — left rail</span>' : ''}
    </div>`;
}

function renderFoot() {
  const f = $('#stageFoot');
  if (!state.bucket) { f.textContent = ''; return; }
  f.innerHTML =
    `<span>endpoint&nbsp; /${escapeHtml(state.bucket)}${state.prefix ? '/' + escapeHtml(state.prefix) : ''}</span>` +
    `<span>drag &amp; drop anywhere to upload</span>`;
}

/* ================= DRAWER ================= */

function openDrawer(o) {
  state.selected = o;
  const body = $('#drawerBody');
  const kind = kindOf(o.key);
  const name = o.key.split('/').pop();

  body.innerHTML = `
    <div class="drawer-title">${escapeHtml(name)}</div>
    <div class="drawer-path">${escapeHtml(state.bucket)}/${escapeHtml(o.key)}</div>
    <div class="preview"><div class="preview-none">loading preview…</div></div>
    <div class="meta-table">
      <div class="meta-row"><div class="meta-k">Size</div><div class="meta-v"><span>${fmtBytes(o.size)} · ${o.size.toLocaleString()} bytes</span></div></div>
      <div class="meta-row"><div class="meta-k">Type</div><div class="meta-v"><span data-ctype>…</span></div></div>
      <div class="meta-row"><div class="meta-k">Modified</div><div class="meta-v"><span>${fmtDate(o.lastModified)}</span></div></div>
      <div class="meta-row"><div class="meta-k">ETag</div><div class="meta-v"><span>${escapeHtml(o.etag || '—')}</span><button class="copy-chip" data-copy="${escapeHtml(o.etag || '')}">COPY</button></div></div>
      <div class="meta-row"><div class="meta-k">URL</div><div class="meta-v"><span>${escapeHtml(objectUrl(state.bucket, o.key))}</span><button class="copy-chip" data-copy="${escapeHtml(objectUrl(state.bucket, o.key))}">COPY</button></div></div>
    </div>
    <div class="sign-block">
      <span class="sign-label">PRESIGNED LINK</span>
      <select id="signTtl">
        <option value="900">15 min</option>
        <option value="3600" selected>1 hour</option>
        <option value="86400">24 hours</option>
      </select>
      <button class="copy-chip" id="btnSign">SIGN</button>
      <div class="sign-url mono" id="signUrl"></div>
    </div>
    <div class="drawer-actions three">
      <button class="btn-ghost" data-act="ren">Rename</button>
      <button class="btn-solid" data-act="dl">Download</button>
      <button class="btn-danger" data-act="del">Delete</button>
    </div>`;

  const preview = body.querySelector('.preview');
  const isPublic = policyOf(state.bucket) === 'public-read';

  if (kind === 'img') {
    resolveUrl(o).then((url) => {
      preview.innerHTML = `<img src="${url}" alt="${escapeHtml(name)}">`;
      preview.querySelector('img').onerror = () => { preview.innerHTML = `<div class="preview-none">PREVIEW FAILED</div>`; };
    }).catch(() => { preview.innerHTML = `<div class="preview-none">PREVIEW FAILED</div>`; });
  } else if (['mp4', 'webm', 'mov'].includes(extOf(o.key))) {
    resolveUrl(o).then((url) => { preview.innerHTML = `<video controls src="${url}"></video>`; }).catch(() => {});
  } else if (['mp3', 'wav', 'ogg', 'flac', 'm4a'].includes(extOf(o.key))) {
    resolveUrl(o).then((url) => { preview.innerHTML = `<audio controls src="${url}"></audio>`; }).catch(() => {});
  } else if ((kind === 'code' || extOf(o.key) === 'txt' || extOf(o.key) === 'csv') && o.size < 200 * 1024) {
    fetch(objectUrl(state.bucket, o.key), { headers: authHeaders() })
      .then((r) => r.text())
      .then((t) => { preview.innerHTML = `<pre></pre>`; preview.querySelector('pre').textContent = t.slice(0, 12000); })
      .catch(() => { preview.innerHTML = `<div class="preview-none">preview unavailable</div>`; });
  } else {
    preview.innerHTML = `<div class="preview-none">NO INLINE PREVIEW<br>download to inspect</div>`;
  }

  if (isPublic) {
    fetch(objectUrl(state.bucket, o.key), { method: 'HEAD' })
      .then((r) => { const ct = r.headers.get('Content-Type'); if (ct) body.querySelector('[data-ctype]').textContent = ct; })
      .catch(() => {});
  } else {
    body.querySelector('[data-ctype]').textContent = kindLabel(kind);
  }

  body.querySelector('[data-act="dl"]').addEventListener('click', () => downloadObject(o));
  body.querySelector('[data-act="ren"]').addEventListener('click', () => promptRenameObject(o));

  const delBtn = body.querySelector('[data-act="del"]');
  delBtn.addEventListener('click', () => {
    if (!delBtn.classList.contains('armed')) {
      delBtn.classList.add('armed');
      delBtn.textContent = 'Sure?';
      setTimeout(() => { delBtn.classList.remove('armed'); delBtn.textContent = 'Delete'; }, 2600);
    } else {
      deleteObject(o, true);
    }
  });

  body.querySelectorAll('[data-copy]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(btn.dataset.copy);
        btn.textContent = 'DONE';
        btn.classList.add('done');
        setTimeout(() => { btn.textContent = 'COPY'; btn.classList.remove('done'); }, 1500);
      } catch (_) {
        toast('clipboard blocked by browser', 'warn');
      }
    });
  });

  body.querySelector('#btnSign').addEventListener('click', async () => {
    const out = body.querySelector('#signUrl');
    try {
      const ttl = Number(body.querySelector('#signTtl').value);
      const r = await api('/api/sign', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ bucket: state.bucket, key: o.key, ttl })
      });
      const full = location.origin + r.url;
      out.innerHTML = `<span>${escapeHtml(full)}</span><button class="copy-chip" id="copySigned">COPY</button>`;
      out.querySelector('#copySigned').addEventListener('click', async (e) => {
        await navigator.clipboard.writeText(full);
        e.target.textContent = 'DONE';
        e.target.classList.add('done');
      });
      toast(`signed link valid until ${fmtDate(new Date(r.expires * 1000).toISOString())}`);
    } catch (err) {
      if (err.message !== 'unauthorized') toast(`signing failed — ${err.message}`, 'err');
    }
  });

  $('#drawer').classList.add('open');
  $('#drawer').setAttribute('aria-hidden', 'false');
}

function kindLabel(kind) {
  return { img: 'image', media: 'audio/video', code: 'source/text', doc: 'document', archive: 'archive', misc: 'binary' }[kind] || 'binary';
}

function closeDrawer() {
  $('#drawer').classList.remove('open');
  $('#drawer').setAttribute('aria-hidden', 'true');
  state.selected = null;
}

async function downloadObject(o) {
  try {
    const url = await resolveUrl(o);
    const a = document.createElement('a');
    a.href = url;
    a.download = o.key.split('/').pop();
    document.body.appendChild(a);
    a.click();
    a.remove();
    toast(`downloading ${o.key.split('/').pop()}`);
  } catch (err) {
    toast(`download failed — ${err.message}`, 'err');
  }
}

async function deleteObject(o, fromDrawer) {
  try {
    await api(`/${encodeURIComponent(state.bucket)}/${enc(o.key)}`, { method: 'DELETE' });
    toast(`deleted ${o.key}`);
    if (fromDrawer) closeDrawer();
    await loadObjects();
    loadBuckets();
  } catch (err) {
    if (err.message !== 'unauthorized') toast(`delete failed — ${err.message}`, 'err');
  }
}

/* ================= RENAME ================= */

function promptRenameObject(o) {
  const leaf = o.key.split('/').pop();
  openModal({
    title: 'Rename object',
    text: `Move <b>${escapeHtml(o.key)}</b> to a new key within <b>${escapeHtml(state.bucket)}</b>.`,
    confirm: 'Rename',
    input: true,
    placeholder: leaf,
    hint: 'folders via "/" are allowed · target must not exist',
    onConfirm: async (value) => {
      const to = value.includes('/') ? value : o.key.slice(0, o.key.length - leaf.length) + value;
      try {
        await api('/api/rename', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ bucket: state.bucket, from: o.key, to, type: 'object' })
        });
        toast(`renamed → ${to}`);
        closeDrawer();
        loadObjects();
      } catch (err) {
        if (err.message !== 'unauthorized') toast(`rename failed — ${err.message}`, 'err');
      }
    }
  });
  setTimeout(() => { const inp = $('#modalInput'); if (inp) inp.value = leaf; }, 60);
}

function promptRenamePrefix(f) {
  openModal({
    title: 'Rename folder',
    text: `Rename prefix <b>${escapeHtml(f.prefix)}</b> — all <b>${f.count}</b> objects underneath will move.`,
    confirm: 'Rename folder',
    input: true,
    placeholder: f.name,
    hint: 'every contained object is rewritten',
    onConfirm: async (value) => {
      const parent = f.prefix.slice(0, f.prefix.length - f.name.length - 1);
      const to = parent + value + '/';
      try {
        const r = await api('/api/rename', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ bucket: state.bucket, from: f.prefix, to, type: 'prefix' })
        });
        toast(`renamed ${r.renamed} object${r.renamed === 1 ? '' : 's'} → ${to}`);
        loadObjects();
      } catch (err) {
        if (err.message !== 'unauthorized') toast(`rename failed — ${err.message}`, 'err');
      }
    }
  });
  setTimeout(() => { const inp = $('#modalInput'); if (inp) inp.value = f.name; }, 60);
}

/* ================= BULK SELECT ================= */

function enterSelectMode() {
  state.selectMode = true;
  document.body.classList.add('selecting');
  $('#btnSelect').classList.add('active');
  $('#btnSelect').setAttribute('aria-pressed', 'true');
  renderObjects();
  renderSelectBar();
}

function exitSelectMode() {
  state.selectMode = false;
  state.selection.clear();
  document.body.classList.remove('selecting');
  const b = $('#btnSelect');
  if (b) {
    b.classList.remove('active');
    b.setAttribute('aria-pressed', 'false');
  }
  if (state.bucket && !state.loading) renderObjects();
  renderSelectBar();
}

function renderSelectBar() {
  const bar = $('#selectBar');
  const n = state.selection.size;
  bar.classList.toggle('show', state.selectMode && n > 0);
  $('#selectCount').textContent = `${n} selected`;
}

function selectedKeys() {
  const keys = new Set();
  for (const id of state.selection) {
    const [type, value] = [id.slice(0, id.indexOf(':')), id.slice(id.indexOf(':') + 1)];
    if (type === 'file') keys.add(value);
    else state.objects.filter((o) => o.key.startsWith(value)).forEach((o) => keys.add(o.key));
  }
  return [...keys];
}

$('#btnBulkDelete').addEventListener('click', () => {
  const keys = selectedKeys();
  if (!keys.length) return;
  openModal({
    danger: true,
    title: `Delete ${keys.length} object${keys.length === 1 ? '' : 's'}?`,
    text: `This removes <b>${fmtBytes(keys.reduce((s, k) => s + (state.objects.find((o) => o.key === k)?.size || 0), 0))}</b> from <b>${escapeHtml(state.bucket)}</b>. This cannot be undone.`,
    confirm: `Delete ${keys.length}`,
    onConfirm: async () => {
      try {
        const r = await api('/api/bulk-delete', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ bucket: state.bucket, keys })
        });
        toast(`deleted ${r.deleted} objects`);
        exitSelectMode();
        loadObjects();
        loadBuckets();
      } catch (err) {
        if (err.message !== 'unauthorized') toast(`bulk delete failed — ${err.message}`, 'err');
      }
    }
  });
});

$('#btnSelectCancel').addEventListener('click', exitSelectMode);

/* ================= UPLOADS ================= */

function addTrayItem(name) {
  $('#uploadTray').hidden = false;
  const item = document.createElement('div');
  item.className = 'tray-item';
  item.innerHTML = `
    <div class="trow"><span class="tname">${escapeHtml(name)}</span><span class="tpct">0%</span></div>
    <div class="tray-bar"><i></i></div>`;
  $('#trayItems').appendChild(item);
  return item;
}

function setTrayPct(item, pct, label) {
  item.querySelector('.tray-bar i').style.width = `${pct}%`;
  item.querySelector('.tpct').textContent = label || `${pct}%`;
}

function finishTrayItem(item, ok) {
  state.uploads.done += 1;
  updateTrayCount();
  item.classList.add(ok ? 'done' : 'error');
  item.querySelector('.tpct').textContent = ok ? 'OK' : 'FAIL';
  if (ok) item.querySelector('.tray-bar i').style.width = '100%';
  loadObjects();
  loadBuckets();
  setTimeout(() => {
    item.remove();
    if ($('#trayItems').children.length === 0) {
      $('#uploadTray').hidden = true;
      state.uploads = { done: 0, total: 0 };
    }
  }, 2400);
}

function startUploads(files) {
  if (!state.bucket) {
    toast('create or select a bucket first', 'warn');
    return;
  }
  if (!files.length) return;
  state.uploads.total += files.length;
  updateTrayCount();
  [...files].forEach((file) => uploadOne(file));
}

async function uploadOne(file) {
  const key = state.prefix + file.name;
  const item = addTrayItem(file.name);
  try {
    if (file.size > MP_THRESHOLD) {
      await multipartUpload(file, key, (pct, note) => setTrayPct(item, pct, note));
    } else {
      await simpleUpload(file, key, (pct) => setTrayPct(item, pct));
    }
    finishTrayItem(item, true);
  } catch (err) {
    finishTrayItem(item, false);
    toast(`${file.name} — ${err.message}`, 'err');
  }
}

function simpleUpload(file, key, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', `/${encodeURIComponent(state.bucket)}/${enc(key)}`);
    xhr.setRequestHeader('Content-Type', file.type || 'application/octet-stream');
    if (state.key) xhr.setRequestHeader('Authorization', `Bearer ${state.key}`);
    xhr.upload.addEventListener('progress', (e) => {
      if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 100));
    });
    xhr.addEventListener('load', () => {
      if (xhr.status >= 200 && xhr.status < 300) resolve();
      else reject(new Error(`server replied ${xhr.status}`));
    });
    xhr.addEventListener('error', () => reject(new Error('network error')));
    xhr.send(file);
  });
}

function loadPending() {
  try { return JSON.parse(localStorage.getItem('depot.pending') || '[]'); } catch { return []; }
}

function savePending(list) {
  localStorage.setItem('depot.pending', JSON.stringify(list));
}

function putPart(uploadId, n, blob) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', `/api/multipart/${uploadId}/part?partNumber=${n}`);
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    if (state.key) xhr.setRequestHeader('Authorization', `Bearer ${state.key}`);
    xhr.addEventListener('load', () => {
      if (xhr.status >= 200 && xhr.status < 300) resolve();
      else reject(new Error(`part ${n} → HTTP ${xhr.status}`));
    });
    xhr.addEventListener('error', () => reject(new Error(`part ${n} network error`)));
    xhr.send(blob);
  });
}

async function withRetry(times, fn) {
  let lastErr;
  for (let i = 0; i < times; i++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      await new Promise((r) => setTimeout(r, 400 * Math.pow(2, i)));
    }
  }
  throw lastErr;
}

async function multipartUpload(file, key, onProgress) {
  const bucket = state.bucket;
  let entry = loadPending().find((e) => e.bucket === bucket && e.key === key && e.size === file.size);
  let uploadId;
  let resumed = false;

  if (entry) {
    try {
      await api(`/api/multipart/${entry.uploadId}/parts`);
      uploadId = entry.uploadId;
      resumed = true;
    } catch {
      entry = null;
    }
  }
  if (!entry) {
    const r = await api('/api/multipart/init', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ bucket, key, size: file.size, contentType: file.type || 'application/octet-stream' })
    });
    uploadId = r.uploadId;
    entry = { uploadId, bucket, key, size: file.size, name: file.name };
    savePending([...loadPending(), entry]);
  }

  const listing = await api(`/api/multipart/${uploadId}/parts`);
  const done = new Map(listing.parts.map((p) => [p.partNumber, p.size]));
  const totalParts = Math.ceil(file.size / CHUNK) || 1;
  let uploaded = listing.received || 0;
  if (resumed && done.size > 0) {
    toast(`resuming ${file.name} from part ${done.size + 1}`, 'warn');
    onProgress(Math.min(100, Math.round((uploaded / file.size) * 100)), 'RSME');
  }

  for (let i = 0; i < totalParts; i++) {
    const n = i + 1;
    const start = i * CHUNK;
    const expected = Math.min(CHUNK, file.size - start);
    if (done.get(n) === expected) continue;
    const chunk = file.slice(start, start + expected);
    await withRetry(3, () => putPart(uploadId, n, chunk));
    uploaded += expected;
    onProgress(Math.min(100, Math.round((uploaded / file.size) * 100)), `${n}/${totalParts}`);
  }

  await api(`/api/multipart/${uploadId}/complete`, { method: 'POST' });
  savePending(loadPending().filter((e) => e.uploadId !== uploadId));
}

/* drag & drop */

let dragDepth = 0;

window.addEventListener('dragenter', (e) => {
  if (![...e.dataTransfer.types].includes('Files')) return;
  dragDepth += 1;
  if (state.bucket) {
    $('#dropVeilSub').textContent = `uploads land in /${state.bucket}/${state.prefix}`;
    $('#dropVeil').hidden = false;
  }
});

window.addEventListener('dragleave', () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) $('#dropVeil').hidden = true;
});

window.addEventListener('dragover', (e) => e.preventDefault());

window.addEventListener('drop', (e) => {
  e.preventDefault();
  dragDepth = 0;
  $('#dropVeil').hidden = true;
  if (e.dataTransfer.files.length) startUploads(e.dataTransfer.files);
});

/* ================= MODAL ================= */

let modalConfirmFn = null;
let modalCloseFn = null;

function openModal({ title, text, confirm, danger, input, placeholder, hint, onConfirm, onClose }) {
  $('#modalStripe').className = `modal-stripe${danger ? ' danger' : ''}`;
  $('#modalTitle').textContent = title;
  $('#modalText').innerHTML = text;
  const field = $('#modalField');
  field.hidden = !input;
  const confirmBtn = $('#modalConfirm');
  confirmBtn.textContent = confirm;
  confirmBtn.className = `btn-solid${danger ? ' danger' : ''}`;
  modalConfirmFn = onConfirm;
  modalCloseFn = onClose || null;

  if (input) {
    const inp = $('#modalInput');
    inp.value = '';
    inp.placeholder = placeholder || '';
    $('#modalHint').textContent = hint || '';
    setTimeout(() => inp.focus(), 50);
  }

  $('#modalVeil').hidden = false;
}

function closeModal() {
  $('#modalVeil').hidden = true;
  modalConfirmFn = null;
  if (modalCloseFn) {
    const fn = modalCloseFn;
    modalCloseFn = null;
    fn();
  }
}

$('#modalCancel').addEventListener('click', closeModal);
$('#modalVeil').addEventListener('click', (e) => {
  if (e.target === $('#modalVeil')) closeModal();
});

$('#modalConfirm').addEventListener('click', async () => {
  const fn = modalConfirmFn;
  const input = $('#modalInput');
  if (!input.closest('[hidden]') && input.value.trim() === '') {
    input.classList.add('bad');
    setTimeout(() => input.classList.remove('bad'), 300);
    return;
  }
  const value = input.value.trim();
  closeModal();
  if (fn) await fn(value);
});

$('#modalInput').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') $('#modalConfirm').click();
});

$('#btnNewBucket').addEventListener('click', () => {
  openModal({
    title: 'New bucket',
    text: 'Buckets are flat containers for objects. New buckets default to <b>private</b>.',
    confirm: 'Create bucket',
    input: true,
    placeholder: 'e.g. project-assets',
    hint: 'lowercase letters, numbers, dots & dashes · 3–63 chars',
    onConfirm: async (name) => {
      try {
        await api(`/api/buckets/${encodeURIComponent(name)}`, { method: 'PUT' });
        toast(`bucket "${name}" created`);
        await loadBuckets();
        selectBucket(name);
      } catch (err) {
        if (err.message !== 'unauthorized') toast(`create failed — ${err.message}`, 'err');
      }
    }
  });
});

/* ================= TOOLBAR ================= */

$('#btnUpload').addEventListener('click', () => $('#fileInput').click());
$('#fileInput').addEventListener('change', (e) => {
  startUploads(e.target.files);
  e.target.value = '';
});

$('#searchInput').addEventListener('input', (e) => {
  state.query = e.target.value;
  if (!state.loading) renderObjects();
});

function setView(v) {
  state.view = v;
  localStorage.setItem('depot.view', v);
  $('#btnGrid').classList.toggle('active', v === 'grid');
  $('#btnList').classList.toggle('active', v === 'list');
  $('#btnGrid').setAttribute('aria-pressed', v === 'grid');
  $('#btnList').setAttribute('aria-pressed', v === 'list');
  if (state.bucket && !state.loading) renderObjects();
}

$('#btnGrid').addEventListener('click', () => setView('grid'));
$('#btnList').addEventListener('click', () => setView('list'));
$('#btnSelect').addEventListener('click', () => (state.selectMode ? exitSelectMode() : enterSelectMode()));
$('#policyChip').addEventListener('click', togglePolicy);
$('#keyChip').addEventListener('click', promptKey);

/* theme */

function setTheme(t) {
  document.documentElement.dataset.theme = t;
  localStorage.setItem('depot.theme', t);
  $('#btnTheme').setAttribute('aria-label', t === 'dark' ? 'Switch to light mode' : 'Switch to dark mode');
}

$('#btnTheme').addEventListener('click', () => {
  setTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');
});

$('#drawerClose').addEventListener('click', closeDrawer);

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (!$('#modalVeil').hidden) return closeModal();
    if (state.selectMode) return exitSelectMode();
    closeDrawer();
  }
  if (e.key === '/' && document.activeElement !== $('#searchInput') && document.activeElement !== $('#modalInput')) {
    e.preventDefault();
    $('#searchInput').focus();
  }
});

/* ================= UTILS ================= */

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[c]);
}

function cssEscape(s) {
  return String(s).replace(/["\\]/g, '\\$&');
}

/* ================= BOOT ================= */

setTheme(localStorage.getItem('depot.theme') || 'light');
setView(state.view);
renderKeyChip();
loadBuckets();
setInterval(() => {
  if (!$('#modalVeil').hidden) return;
  loadBuckets();
}, 30000);

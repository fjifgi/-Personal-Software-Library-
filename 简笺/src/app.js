'use strict';

/* 简笺 v1.2 — 常规 Markdown 编辑：左侧源码输入，右侧实时预览；笔记库(.md 文件夹) */
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
const FALLBACK_TITLE = '无标题';
const uid = () => 'n_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const norm = (s) => String(s == null ? '' : s).trim().toLowerCase();
const escapeHtml = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const escapeRegExp = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const displayTitle = (n) => (n && String(n.title || '').trim()) || FALLBACK_TITLE;
const isEmptyDraft = (n) => !!(n && n.isDraft && !String(n.title || '').trim() && !String(n.content || '').trim());
const getActiveNote = () => state.notes.find((n) => n.id === state.activeId) || null;

/* ---------------- Markdown ---------------- */
marked.use({
  gfm: true, breaks: true,
  extensions: [{
    name: 'wikilink', level: 'inline',
    start(src) { const i = src.indexOf('[['); return i < 0 ? undefined : i; },
    tokenizer(src) {
      const m = /^\[\[([^\[\]\n]+?)\]\]/.exec(src);
      if (!m) return undefined;
      const inner = m[1]; let target = inner, alias = ''; const pipe = inner.indexOf('|');
      if (pipe >= 0) { target = inner.slice(0, pipe); alias = inner.slice(pipe + 1); }
      target = target.trim(); alias = alias.trim();
      if (!target) return undefined;
      return { type: 'wikilink', raw: m[0], target, alias: alias || target };
    },
    renderer(token) { return '<a href="#" class="wikilink" data-wikilink="' + escapeHtml(token.target) + '">' + escapeHtml(token.alias) + '</a>'; }
  }]
});

function renderMarkdown(raw) {
  if (!raw || !String(raw).trim()) return '';
  let html = '';
  try { html = marked.parse(String(raw), { gfm: true, breaks: true }); } catch (e) { return '<p>' + escapeHtml(raw) + '</p>'; }
  if (window.DOMPurify) html = DOMPurify.sanitize(html, { ADD_ATTR: ['target'] });
  return html;
}
function stripCodePreserveLength(md) {
  return String(md || '').replace(/```[\s\S]*?(?:```|$)/g, (m) => m.replace(/[^\n]/g, ' ')).replace(/~~~[\s\S]*?(?:~~~|$)/g, (m) => m.replace(/[^\n]/g, ' ')).replace(/`[^`\n]*`/g, (m) => ' '.repeat(m.length));
}
function extractWikiLinks(content) {
  const src = String(content || ''), scan = stripCodePreserveLength(src), out = [];
  const re = /\[\[([^\[\]\n]+?)\]\]/g; let m;
  while ((m = re.exec(scan))) {
    const inner = src.slice(m.index + 2, m.index + m[0].length - 2);
    const target = inner.split('|')[0].trim();
    if (target) out.push({ target, index: m.index, raw: src.slice(m.index, m.index + m[0].length) });
  }
  return out;
}
function findNoteByTitle(target) { const t = norm(target); return t ? (state.notes.find((n) => !isEmptyDraft(n) && norm(displayTitle(n)) === t) || null) : null; }

/* ---------------- Bridge ---------------- */
const Bridge = (() => {
  let seq = 1; const pending = new Map(); let available = false;
  function setup() {
    if (window.chrome && window.chrome.webview) {
      available = true;
      window.chrome.webview.addEventListener('message', (ev) => {
        const d = ev.data; if (!d) return;
        if (d.__reply !== undefined) { const p = pending.get(d.__reply); if (p) { pending.delete(d.__reply); p.resolve(d.result); } }
        else if (d.__event === 'flush') flushFromHost();
        else if (d.__event === 'winState') updateMaxButton(!!d.maximized);
      });
    }
    return available;
  }
  function call(cmd, payload) {
    return new Promise((resolve) => {
      if (!available) { resolve({ ok: false, error: 'no-bridge' }); return; }
      const id = seq++; pending.set(id, { resolve });
      window.chrome.webview.postMessage(Object.assign({ id, cmd }, payload || {}));
    });
  }
  function post(msg) { if (available) window.chrome.webview.postMessage(msg); }
  function openExternal(url) { post({ cmd: 'openExternal', url }); }
  return { setup, call, post, openExternal, isAvailable: () => available };
})();

/* ---------------- State ---------------- */
const state = { ready: false, vault: null, vaultName: '', notes: [], activeId: null, titleCommitted: '', viewMode: 'split', sidebarOpen: false, sidebarPinned: false, outlineOpen: false, outlinePinned: false, graphOpen: false };
const els = {};
let saveTimer = null, savePromise = null, savedTagTimer = null;
let listRefreshTimer = null, backlinkTimer = null, previewRaf = 0;
let sidebarCloseTimer = null, edgeOpenTimer = null, lastMouseX = 9999;
let outlineCloseTimer = null, outlineEdgeTimer = null, lastRightX = 0, outlineRefreshTimer = null, outlineSpyRaf = 0, outlineActive = -1, outlineSpyLock = 0;
let pendingDelete = null, toastTimer = null, toastActionHandler = null, choosingVault = false;

/* ---------------- Feedback ---------------- */
function showSavedTag(text, duration) {
  if (!els.savedTag) return;
  els.savedTag.textContent = text; els.savedTag.classList.add('show');
  clearTimeout(savedTagTimer); savedTagTimer = setTimeout(() => els.savedTag.classList.remove('show'), duration || 1100);
}
function showToast(text, actionLabel, onAction, duration) {
  clearTimeout(toastTimer); els.toastText.textContent = text;
  if (actionLabel) { els.toastAction.style.display = ''; els.toastAction.textContent = actionLabel; toastActionHandler = onAction; }
  else { els.toastAction.style.display = 'none'; toastActionHandler = null; }
  els.toast.classList.add('show');
  toastTimer = setTimeout(() => { els.toast.classList.remove('show'); toastActionHandler = null; }, duration || 5200);
}
function hideToast() { clearTimeout(toastTimer); els.toast.classList.remove('show'); toastActionHandler = null; }

/* ---------------- Relationship graph store ---------------- */
const ALL_GRAPH_ID = 'all';
const ALL_GRAPH_NAME = '全部笔记';
function cleanGraphName(raw) {
  let t = String(raw == null ? '' : raw).replace(/[\u0000-\u001f<>:"/\\|?*]/g, ' ').replace(/\s+/g, ' ').trim();
  const arr = Array.from(t); if (arr.length > 30) t = arr.slice(0, 30).join('').trim();
  return t;
}
function newGraphId() { return 'g_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }
const Graphs = {
  loadedFor: null,
  activeId: ALL_GRAPH_ID,
  items: [],
  defaultGraph() { return { id: ALL_GRAPH_ID, name: ALL_GRAPH_NAME, scope: 'all', notes: [], reserved: true }; },
  all() { return [this.defaultGraph()].concat(this.items); },
  byId(id) { if (id === ALL_GRAPH_ID) return this.defaultGraph(); return this.items.find((g) => g.id === id) || null; },
  current() { return this.byId(this.activeId) || this.defaultGraph(); },
  realNotes() { return state.notes.filter((n) => !isEmptyDraft(n)); },
  resolveNotes(graph) {
    const notes = this.realNotes();
    if (!graph || graph.scope !== 'pick') return notes;
    const wanted = new Set((graph.notes || []).map((t) => norm(t)));
    return notes.filter((n) => wanted.has(norm(displayTitle(n))));
  },
  existingPicked(graph) {
    const titleMap = new Map(this.realNotes().map((n) => [norm(displayTitle(n)), displayTitle(n)]));
    const out = [], seen = new Set();
    for (const t of ((graph && graph.notes) || [])) {
      const k = norm(t);
      if (titleMap.has(k) && !seen.has(k)) { seen.add(k); out.push(titleMap.get(k)); }
    }
    return out;
  },
  nameTaken(name, exceptId) {
    const n = norm(name);
    return this.all().some((g) => g.id !== exceptId && norm(g.name) === n);
  },
  uniqueName(base, exceptId) {
    const root = cleanGraphName(base) || '未命名关系图';
    if (!this.nameTaken(root, exceptId)) return root;
    let i = 2; while (this.nameTaken(root + ' ' + i, exceptId)) i++;
    return root + ' ' + i;
  },
  normalize(raw) {
    let obj = raw;
    if (typeof obj === 'string') { try { obj = JSON.parse(obj); } catch (e) { obj = null; } }
    if (!obj || typeof obj !== 'object') obj = {};
    const incoming = Array.isArray(obj.graphs) ? obj.graphs : [];
    const items = [], usedIds = new Set([ALL_GRAPH_ID]), usedNames = new Set([norm(ALL_GRAPH_NAME)]);
    for (const g of incoming) {
      if (!g || typeof g !== 'object') continue;
      let id = String(g.id || '').trim();
      if (!id || usedIds.has(id)) { do { id = newGraphId(); } while (usedIds.has(id)); }
      let name = cleanGraphName(g.name) || '未命名关系图';
      if (usedNames.has(norm(name))) { let i = 2; while (usedNames.has(norm(name + ' ' + i))) i++; name = name + ' ' + i; }
      const scope = g.scope === 'pick' ? 'pick' : 'all';
      const noteMap = new Map();
      if (Array.isArray(g.notes)) for (const t of g.notes) { const s = String(t == null ? '' : t).trim(); if (s && !noteMap.has(norm(s))) noteMap.set(norm(s), s); }
      usedIds.add(id); usedNames.add(norm(name));
      items.push({ id, name, scope, notes: Array.from(noteMap.values()) });
    }
    const active = String(obj.active || ALL_GRAPH_ID);
    this.items = items;
    this.activeId = active === ALL_GRAPH_ID || items.some((g) => g.id === active) ? active : ALL_GRAPH_ID;
  },
  load(raw, vault) {
    this.loadedFor = vault || null;
    if (raw === undefined || raw === null) {
      let saved = null;
      if (!Bridge.isAvailable() && vault) { try { saved = localStorage.getItem('jianjian.graphs:' + vault); } catch (e) { } }
      raw = saved || null;
    }
    this.normalize(raw);
  },
  serialize() {
    return { version: 1, active: this.activeId, graphs: this.items.map((g) => ({ id: g.id, name: g.name, scope: g.scope, notes: g.notes.slice() })) };
  },
  persist() {
    const payload = this.serialize();
    if (this.loadedFor) { try { localStorage.setItem('jianjian.graphs:' + this.loadedFor, JSON.stringify(payload)); } catch (e) { } }
    if (Bridge.isAvailable()) {
      try { const p = Bridge.call('saveGraphs', { data: payload }); if (p && p.catch) p.catch(() => { }); } catch (e) { }
    }
  },
  setActive(id) {
    if (id !== ALL_GRAPH_ID && !this.items.some((g) => g.id === id)) return;
    if (this.activeId === id) return;
    this.activeId = id; this.persist();
  },
  add(data) {
    const g = { id: newGraphId(), name: this.uniqueName(data.name), scope: data.scope === 'pick' ? 'pick' : 'all', notes: [] };
    if (g.scope === 'pick') g.notes = this.existingPicked({ notes: data.notes || [] });
    this.items.push(g); this.persist(); return g;
  },
  update(id, data) {
    const g = this.items.find((x) => x.id === id); if (!g) return null;
    g.name = this.uniqueName(data.name, id);
    g.scope = data.scope === 'pick' ? 'pick' : 'all';
    g.notes = g.scope === 'pick' ? this.existingPicked({ notes: data.notes || [] }) : [];
    this.persist(); return g;
  },
  remove(id) {
    const idx = this.items.findIndex((g) => g.id === id); if (idx < 0) return false;
    this.items.splice(idx, 1);
    if (this.activeId === id) this.activeId = ALL_GRAPH_ID;
    this.persist(); return true;
  }
};

/* ---------------- Vault / file model ---------------- */
function sanitizeTitle(raw) {
  let t = String(raw || '').replace(/[\u0000-\u001f<>:"/\\|?*]/g, ' ').replace(/\s+/g, ' ').trim().replace(/[. ]+$/g, '');
  const arr = Array.from(t); if (arr.length > 80) t = arr.slice(0, 80).join('').replace(/[. ]+$/g, '');
  if (!t) return '';
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(t.split('.')[0])) t += '_';
  return t;
}
function deriveTitleFromContent(content) {
  const first = String(content || '').split('\n').map((l) => l.trim()).find(Boolean) || '';
  let t = first.replace(/^#{1,6}\s+/, '').replace(/^>\s?/, '').replace(/^[-*+]\s+(\[[ xX]\]\s+)?/, '').replace(/^\d+[.)]\s+/, '')
    .replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (m, a, b) => (b || a)).replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/[*_~`]/g, '').replace(/\s+/g, ' ').trim();
  const arr = Array.from(t); if (arr.length > 24) t = arr.slice(0, 24).join('') + '…';
  return sanitizeTitle(t) || '无标题';
}
function uniqueTitle(base, ignore) {
  const clean = sanitizeTitle(base) || '无标题';
  const taken = (t) => state.notes.some((n) => n !== ignore && !isEmptyDraft(n) && norm(n.title) === norm(t));
  if (!taken(clean)) return clean;
  let i = 2; while (taken(clean + ' ' + i)) i++;
  return clean + ' ' + i;
}
function normalizeLoadedNote(n) {
  const title = String(n.title || '').trim() || '无标题';
  const file = String(n.file || (title + '.md'));
  const content = String(n.content || '').replace(/\r\n?/g, '\n');
  return { id: uid(), title, file, content, updatedAt: Number(n.updatedAt) || Date.now(), isDraft: false, _savedContent: content, _savedTitle: title, _savedFile: file };
}
function newDraft() { return { id: uid(), title: '', file: '', content: '', updatedAt: Date.now(), isDraft: true, _savedContent: '', _savedTitle: '', _savedFile: '' }; }
function isDirty(note) { return !isEmptyDraft(note) && (note.isDraft || note.title !== note._savedTitle || note.file !== note._savedFile || note.content !== note._savedContent); }
function touchDraft(note) { if (note && note.isDraft && (String(note.title || '').trim() || String(note.content || '').trim())) note.isDraft = false; }
function ensureNoteIdentity(note) {
  if (!note || isEmptyDraft(note)) return false;
  let changed = false;
  if (!note.title.trim()) {
    note.title = uniqueTitle(sanitizeTitle(deriveTitleFromContent(note.content) || '无标题'), note);
    note.file = note.title + '.md'; changed = true;
  } else if (!note.file) { note.file = note.title + '.md'; changed = true; }
  if (changed && note.id === state.activeId && !els.titleInput.value.trim()) {
    state.titleCommitted = note.title; els.titleInput.value = note.title; updateTopTitle(); renderNoteList();
  }
  return changed;
}
function schedulePersist() { clearTimeout(saveTimer); saveTimer = setTimeout(() => { saveTimer = null; persistNow(true); }, 320); }
async function persistNow(showStatus) {
  clearTimeout(saveTimer); saveTimer = null;
  if (!state.ready || !state.vault) return true;
  if (savePromise) { try { await savePromise; } catch (e) { } return persistNow(showStatus); }
  let ident = false;
  for (const n of state.notes) { if (!isEmptyDraft(n) && (!n.title.trim() || !n.file)) { if (ensureNoteIdentity(n)) ident = true; } }
  if (ident) { updateTopTitle(); renderNoteList(); renderBacklinks(); }
  const dirty = state.notes.filter((n) => !isEmptyDraft(n) && isDirty(n));
  if (!dirty.length) { if (showStatus) showSavedTag('已保存', 900); return true; }
  if (showStatus) showSavedTag('保存中…', 900);
  savePromise = (async () => {
    let ok = true;
    for (const note of dirty) {
      if (!state.notes.includes(note)) continue;
      if (!note.title.trim() || !note.file) ensureNoteIdentity(note);
      const sentFile = note.file, sentTitle = note.title, sentContent = note.content, sentOld = note._savedFile || null;
      let res;
      try { res = await Bridge.call('writeNote', { data: { note: { file: sentFile, oldFile: sentOld, content: sentContent } } }); }
      catch (e) { res = { ok: false, error: e.message }; }
      if (res && res.ok) { note._savedFile = sentFile; note._savedTitle = sentTitle; note._savedContent = sentContent; note.isDraft = false; note._lastError = null; }
      else { ok = false; note._lastError = (res && res.error) || '保存失败'; }
    }
    return ok;
  })();
  let ok = false; try { ok = await savePromise; } catch (e) { ok = false; } finally { savePromise = null; }
  const stillDirty = state.notes.some((n) => !isEmptyDraft(n) && isDirty(n));
  if (ok) { if (showStatus && !stillDirty) showSavedTag('已保存', 1000); } else showSavedTag('保存失败', 2800);
  if (stillDirty && showStatus) schedulePersist();
  return ok;
}
function flushFromHost() {
  try {
    if (state.vault) {
      if (document.activeElement === els.titleInput) commitTitleRename();
      for (const note of state.notes) {
        if (isEmptyDraft(note)) continue;
        if (!note.title.trim() || !note.file) ensureNoteIdentity(note);
        if (isDirty(note)) Bridge.post({ cmd: 'writeNote', data: { note: { file: note.file, oldFile: note._savedFile || null, content: note.content } } });
      }
    }
  } catch (e) { }
  Bridge.post({ cmd: 'flushDone' });
}

/* ---------------- Helpers ---------------- */
function editorMinHeight() { if (state.viewMode === 'raw') return 500; if (state.viewMode === 'read') return 560; return document.body.classList.contains('stack-editor') ? 280 : 440; }
function autoResize() {
  const ta = els.sourceEditor; if (!ta) return;
  ta.style.height = 'auto'; ta.style.height = Math.max(editorMinHeight(), ta.scrollHeight + 2) + 'px';
}
function updateEditorLayout() {
  if (!els.main) return;
  const stack = state.viewMode === 'split' && els.main.clientWidth < 760;
  document.body.classList.toggle('stack-editor', stack);
  requestAnimationFrame(autoResize);
}
function scrollMainTop() { els.main.scrollTop = 0; }
function updateTopTitle() { const note = getActiveNote(); els.topTitle.textContent = !state.vault ? '简笺' : (note ? displayTitle(note) : '简笺'); }
function updateViewButtons() {
  const raw = state.viewMode === 'raw', read = state.viewMode === 'read';
  els.sourceBtn.classList.toggle('active', raw); els.sourceBtn.setAttribute('aria-pressed', raw ? 'true' : 'false');
  els.sourceBtn.title = raw ? '当前：纯源码（点击回到分栏）' : '切换纯源码（只看源码）';
  if (els.readBtn) {
    els.readBtn.classList.toggle('active', read); els.readBtn.setAttribute('aria-pressed', read ? 'true' : 'false');
    els.readBtn.title = read ? '当前：阅读模式（点击回到分栏）' : '阅读模式（纯预览）';
  }
}
function applyViewMode(mode, opts) {
  opts = opts || {};
  if (mode !== 'raw' && mode !== 'read' && mode !== 'split') mode = 'split';
  closeFmtPopovers();
  if (mode === 'read' && document.activeElement === els.titleInput) els.titleInput.blur();
  state.viewMode = mode;
  document.body.classList.toggle('raw-mode', mode === 'raw');
  document.body.classList.toggle('read-mode', mode === 'read');
  if (els.titleInput) els.titleInput.readOnly = (mode === 'read');
  updateViewButtons(); updateEditorLayout();
  if (mode !== 'raw') renderPreview();
  if (state.outlineOpen) scheduleOutlineRefresh(60);
  requestAnimationFrame(() => {
    autoResize();
    if (mode === 'raw' && opts.focus) els.sourceEditor.focus({ preventScroll: true });
    if (state.outlineOpen) updateOutlineActiveByScroll();
  });
}
function toggleViewMode(mode) {
  if (!state.vault || !state.ready) return;
  if (state.viewMode === mode) applyViewMode('split', { focus: mode === 'raw' });
  else applyViewMode(mode, { focus: mode === 'raw' });
}
function updateVaultUi() {
  if (els.sbFoot) { els.sbFoot.textContent = state.vault ? ('笔记库 · ' + (state.vaultName || '已选择') + ' · 自动保存') : '尚未选择笔记库'; els.sbFoot.title = state.vault || ''; }
  if (els.vaultBtn) els.vaultBtn.title = state.vault ? ('更换笔记库 · 当前：' + state.vault) : '更换笔记库';
}
function plainExcerpt(md) {
  let s = stripCodePreserveLength(md || '').trim(); if (!s) return '';
  return String(md || '')
    .replace(/```[\s\S]*?(?:```|$)/g, ' ').replace(/~~~[\s\S]*?(?:~~~|$)/g, ' ').replace(/`([^`\n]*)`/g, '$1')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (m, a, b) => (b || a)).replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^#{1,6}\s+/gm, '').replace(/^>\s?/gm, '').replace(/^\s*[-*+]\s+(\[[ xX]\]\s+)?/gm, '').replace(/^\s*\d+[.)]\s+/gm, '')
    .replace(/[*_~]{1,3}/g, '').replace(/\s+/g, ' ').trim();
}

/* ---------------- Vault gate / switch ---------------- */
function showVaultGate(unavailable) {
  state.vault = null; state.notes = []; state.activeId = null;
  closeGraph({ silent: true }); closeGraphManager(true); resetGraphSession(); Graphs.load(null, null); closeFmtPopovers();
  closeSidebar(true); closeOutline(true); hideToast();
  state.viewMode = 'split'; document.body.classList.remove('raw-mode', 'read-mode'); if (els.titleInput) els.titleInput.readOnly = false; updateViewButtons();
  updateVaultUi(); updateTopTitle();
  document.body.classList.add('gate-open'); document.body.classList.remove('stack-editor');
  if (els.vaultGate) els.vaultGate.classList.add('show');
  if (els.vgWarn) {
    if (unavailable) { els.vgWarn.textContent = '找不到原来的笔记库：' + unavailable; els.vgWarn.classList.add('show'); }
    else { els.vgWarn.textContent = ''; els.vgWarn.classList.remove('show'); }
  }
  els.titleInput.value = ''; els.sourceEditor.value = ''; els.previewBody.replaceChildren();
  els.backlinks.replaceChildren(); els.backlinks.classList.remove('has'); els.noteList.replaceChildren();
  setTimeout(() => { try { els.chooseVaultBtn && els.chooseVaultBtn.focus(); } catch (e) { } }, 80);
}
async function chooseFromGate() {
  if (choosingVault) return;
  choosingVault = true; els.chooseVaultBtn.disabled = true; els.chooseVaultBtn.textContent = '正在选择…';
  let res = null; try { res = await Bridge.call('chooseVault'); } catch (e) { res = { ok: false, error: e.message }; }
  choosingVault = false; els.chooseVaultBtn.disabled = false; els.chooseVaultBtn.textContent = '选择文件夹';
  if (!res || res.canceled) return;
  if (res.ok && res.vault) { applyVaultPayload(res, { focus: true }); return; }
  els.vgWarn.textContent = '无法使用这个文件夹：' + ((res && res.error) || '未知错误'); els.vgWarn.classList.add('show');
}
async function changeVault() {
  if (choosingVault || !state.vault) return;
  if (document.activeElement === els.titleInput) els.titleInput.blur();
  choosingVault = true; els.vaultBtn.classList.add('busy'); els.vaultBtn.disabled = true;
  let res = null;
  try {
    const saved = await persistNow(false);
    if (!saved && state.notes.some((n) => !isEmptyDraft(n) && isDirty(n))) { showToast('当前笔记保存失败，已取消切换', null, null, 3000); return; }
    res = await Bridge.call('chooseVault');
  } catch (e) { res = { ok: false, error: e.message }; }
  finally { choosingVault = false; els.vaultBtn.classList.remove('busy'); els.vaultBtn.disabled = false; }
  if (!res || res.canceled) return;
  if (res.ok && res.vault) { applyVaultPayload(res, { focus: false }); showToast('已切换到笔记库「' + (state.vaultName || '') + '」', null, null, 2200); }
  else showToast('切换笔记库失败：' + ((res && res.error) || '未知错误'), null, null, 3200);
}
function applyVaultPayload(res, opts) {
  opts = opts || {};
  if (!res || !res.vault) { showVaultGate(res && res.unavailable); return; }
  state.vault = res.vault; state.vaultName = res.vaultName || String(res.vault).split(/[\\/]/).filter(Boolean).pop() || res.vault;
  state.notes = (res.notes || []).filter((n) => n && typeof n === 'object').map(normalizeLoadedNote).filter((n) => n.title.trim() || n.content.trim());
  state.notes.sort((a, b) => b.updatedAt - a.updatedAt);
  state.ready = true; document.body.classList.remove('gate-open'); if (els.vaultGate) els.vaultGate.classList.remove('show');
  resetGraphSession(); Graphs.load(res.graphs, res.vault);
  updateVaultUi(); openFreshDraft({ focus: opts.focus !== false });
}
function openFreshDraft(opts) {
  opts = opts || {}; pendingDelete = null; hideToast(); if (state.graphOpen) closeGraph({ silent: true }); closeSidebar(true); closeOutline(true);
  const draft = newDraft(); state.notes.unshift(draft); state.activeId = draft.id; state.titleCommitted = ''; els.titleInput.value = '';
  applyViewMode('split', { focus: false });
  els.sourceEditor.value = ''; autoResize(); renderPreview(); renderNoteList(); renderBacklinks(); renderOutline(); updateTopTitle(); updateGraphButton(); scrollMainTop(); updateEditorLayout();
  if (opts.focus !== false) setTimeout(() => { if (getActiveNote() === draft) focusEditor(); }, 90);
}

/* ---------------- Sidebar ---------------- */
function renderNoteList() {
  if (!els.noteList) return;
  const scroller = els.noteList.scrollTop;
  const notes = state.notes.slice().sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  els.noteCount.textContent = notes.length + ' 篇'; els.noteList.replaceChildren();
  if (!notes.length) { const empty = document.createElement('div'); empty.className = 'note-list-empty'; empty.textContent = '还没有笔记。'; els.noteList.appendChild(empty); return; }
  for (const n of notes) {
    const item = document.createElement('div'); item.className = 'note-item' + (n.id === state.activeId ? ' active' : ''); item.dataset.id = n.id; item.setAttribute('role', 'button'); item.tabIndex = 0;
    const title = document.createElement('div'); title.className = 'note-title'; title.textContent = displayTitle(n);
    const excerpt = document.createElement('div'); excerpt.className = 'note-excerpt'; excerpt.textContent = plainExcerpt(n.content) || '空白笔记';
    const del = document.createElement('button'); del.type = 'button'; del.className = 'note-del'; del.title = '删除笔记'; del.setAttribute('aria-label', '删除笔记');
    del.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M9.5 7V4.5h5V7M6.6 7l.8 12h9.2l.8-12M10 11v4.5M14 11v4.5"/></svg>';
    item.append(title, excerpt, del); els.noteList.appendChild(item);
  }
  els.noteList.scrollTop = scroller;
}
function scheduleListRefresh() { clearTimeout(listRefreshTimer); listRefreshTimer = setTimeout(() => { listRefreshTimer = null; renderNoteList(); }, 90); }
function openSidebar() {
  if (!state.vault || state.sidebarOpen) return;
  state.sidebarOpen = true; clearTimeout(sidebarCloseTimer); sidebarCloseTimer = null;
  els.sidebar.classList.add('open'); document.body.classList.add('sidebar-open'); renderNoteList();
}
function closeSidebar(force) {
  if (state.sidebarPinned && !force) return; if (!state.sidebarOpen) return;
  state.sidebarOpen = false; clearTimeout(sidebarCloseTimer); sidebarCloseTimer = null;
  els.sidebar.classList.remove('open'); document.body.classList.remove('sidebar-open'); document.body.classList.remove('edge-hover');
  if (force && state.sidebarPinned) { state.sidebarPinned = false; document.body.classList.remove('pinned'); els.pinBtn.classList.remove('active'); els.pinBtn.setAttribute('aria-pressed', 'false'); updateEditorLayout(); }
}
function togglePin() {
  state.sidebarPinned = !state.sidebarPinned; document.body.classList.toggle('pinned', state.sidebarPinned);
  els.pinBtn.classList.toggle('active', state.sidebarPinned); els.pinBtn.setAttribute('aria-pressed', state.sidebarPinned ? 'true' : 'false');
  els.pinBtn.title = state.sidebarPinned ? '取消固定' : '固定侧栏';
  if (state.sidebarPinned) { openSidebar(); clearTimeout(sidebarCloseTimer); sidebarCloseTimer = null; }
  else if (state.sidebarOpen && lastMouseX > 305) sidebarCloseTimer = setTimeout(() => { sidebarCloseTimer = null; closeSidebar(); }, 300);
  setTimeout(() => { updateEditorLayout(); if (state.graphOpen) resizeGraphCanvas(); }, 380);
}
function bindSidebarHover() {
  document.addEventListener('mousemove', (e) => {
    if (!state.ready || !state.vault) return; lastMouseX = e.clientX;
    if (!state.sidebarOpen) {
      if (e.clientX <= 16) {
        document.body.classList.add('edge-hover');
        if (!edgeOpenTimer) edgeOpenTimer = setTimeout(() => { edgeOpenTimer = null; if (!state.sidebarOpen && state.vault && lastMouseX <= 22) openSidebar(); }, 120);
      } else { document.body.classList.remove('edge-hover'); if (edgeOpenTimer) { clearTimeout(edgeOpenTimer); edgeOpenTimer = null; } }
    } else if (!state.sidebarPinned) {
      if (e.clientX <= 305) { clearTimeout(sidebarCloseTimer); sidebarCloseTimer = null; document.body.classList.add('sidebar-open'); }
      else if (!sidebarCloseTimer) sidebarCloseTimer = setTimeout(() => { sidebarCloseTimer = null; if (!state.sidebarPinned) closeSidebar(); }, 420);
    }
  });
  document.documentElement.addEventListener('mouseleave', () => {
    lastMouseX = 9999; document.body.classList.remove('edge-hover'); if (edgeOpenTimer) { clearTimeout(edgeOpenTimer); edgeOpenTimer = null; }
    if (state.sidebarOpen && !state.sidebarPinned) { clearTimeout(sidebarCloseTimer); sidebarCloseTimer = setTimeout(() => { sidebarCloseTimer = null; closeSidebar(); }, 160); }
  });
}

/* ---------------- Notes & title ---------------- */
function commitTitleRename() {
  const note = getActiveNote(); if (!note || !state.vault) return;
  const oldT = String(state.titleCommitted || '').trim();
  let newT = sanitizeTitle(note.title);
  if (!newT) newT = String(note.content || '').trim() ? (sanitizeTitle(deriveTitleFromContent(note.content) || '无标题') || '无标题') : (note.isDraft && !oldT ? '' : (sanitizeTitle(oldT) || '无标题'));
  if (newT) newT = uniqueTitle(newT, note);
  if (newT === oldT) { if (note.title !== newT) { note.title = newT; els.titleInput.value = newT; updateTopTitle(); renderNoteList(); } return; }
  let refs = 0, graphsChanged = false;
  if (oldT && newT && oldT !== newT) {
    const re = new RegExp('\\[\\[\\s*' + escapeRegExp(oldT) + '\\s*(\\|[^\\[\\]\\n]*)?\\]\\]', 'gi');
    for (const n of state.notes) { const before = n.content || ''; const after = before.replace(re, (m, alias) => { refs++; return '[[' + newT + (alias || '') + ']]'; }); if (after !== before) n.content = after; }
    for (const g of Graphs.items) {
      if (g.scope !== 'pick' || !g.notes.some((t) => norm(t) === norm(oldT))) continue;
      const next = [];
      for (const t of g.notes) { const v = norm(t) === norm(oldT) ? newT : t; if (!next.some((x) => norm(x) === norm(v))) next.push(v); }
      g.notes = next; graphsChanged = true;
    }
    if (graphsChanged) Graphs.persist();
  }
  state.titleCommitted = newT; note.title = newT; if (newT) note.file = newT + '.md'; els.titleInput.value = newT; note.updatedAt = Date.now(); touchDraft(note);
  if (refs > 0) { els.sourceEditor.value = note.content || ''; autoResize(); renderPreview(); }
  updateTopTitle(); renderNoteList(); renderBacklinks(); scheduleOutlineRefresh(); schedulePersist(); persistNow(false);
  if (state.graphOpen && graphsChanged) rebuildGraph({ reset: false });
  if (refs > 0) showSavedTag('已同步 ' + refs + ' 处引用', 1500);
}
function loadNoteIntoActive(opts) {
  opts = opts || {}; const note = getActiveNote(); if (!note) return;
  outlineActive = -1;
  els.sourceEditor.value = note.content || ''; autoResize(); renderPreview(); renderBacklinks(); renderOutline(); updateTopTitle(); updateViewButtons();
  if (opts.focus !== false && state.viewMode !== 'read') requestAnimationFrame(() => { els.sourceEditor.focus({ preventScroll: true }); const p = els.sourceEditor.value.length; try { els.sourceEditor.setSelectionRange(p, p); } catch (e) { } });
}
function openNote(id, opts) {
  opts = opts || {}; if (!state.vault || !state.notes.some((n) => n.id === id)) return;
  const prev = getActiveNote(); if (prev && prev.id !== id && isEmptyDraft(prev)) state.notes = state.notes.filter((n) => n.id !== prev.id);
  const note = state.notes.find((n) => n.id === id); if (!note) return;
  state.activeId = id; state.titleCommitted = String(note.title || '').trim(); els.titleInput.value = note.title || '';
  loadNoteIntoActive({ focus: opts.focus !== false }); renderNoteList(); renderBacklinks(); updateTopTitle(); scrollMainTop();
  if (state.graphOpen) closeGraph({ silent: true }); hideToast();
}
function createNewNote() {
  if (!state.vault) return; const cur = getActiveNote();
  if (cur && isEmptyDraft(cur)) { if (state.graphOpen) closeGraph({ silent: true }); scrollMainTop(); hideToast(); if (state.viewMode === 'read') applyViewMode('split', { focus: false }); focusEditor(); return; }
  if (state.viewMode === 'read') applyViewMode('split', { focus: false });
  const draft = newDraft(); state.notes.unshift(draft); state.activeId = draft.id; state.titleCommitted = ''; els.titleInput.value = '';
  loadNoteIntoActive({ focus: true }); renderNoteList(); renderBacklinks(); updateTopTitle(); scrollMainTop();
  if (state.graphOpen) closeGraph({ silent: true }); hideToast();
}
function focusEditor() {
  if (!state.vault) return;
  els.sourceEditor.focus({ preventScroll: true }); const p = els.sourceEditor.value.length; try { els.sourceEditor.setSelectionRange(p, p); } catch (e) { }
}
function deleteNote(id) {
  if (!state.vault) return; const idx = state.notes.findIndex((n) => n.id === id); if (idx < 0) return;
  const removed = state.notes[idx]; state.notes.splice(idx, 1);
  const files = Array.from(new Set([removed._savedFile, removed.isDraft ? '' : removed.file].filter(Boolean)));
  for (const f of files) Bridge.call('deleteNote', { data: { file: f } });
  if (pendingDelete) clearTimeout(pendingDelete.timer); pendingDelete = { note: removed };
  if (state.activeId === id) {
    const prev = getActiveNote(); if (prev && isEmptyDraft(prev)) state.notes = state.notes.filter((n) => n.id !== prev.id);
    const next = state.notes.filter((n) => !isEmptyDraft(n)).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))[0];
    if (next) { state.activeId = next.id; state.titleCommitted = String(next.title || '').trim(); els.titleInput.value = next.title || ''; loadNoteIntoActive({ focus: false }); }
    else { if (state.viewMode === 'read') applyViewMode('split', { focus: false }); const draft = newDraft(); state.notes.unshift(draft); state.activeId = draft.id; state.titleCommitted = ''; els.titleInput.value = ''; loadNoteIntoActive({ focus: true }); }
    scrollMainTop();
  }
  renderNoteList(); renderBacklinks(); updateTopTitle(); if (state.graphOpen) rebuildGraph({ reset: false });
  showToast('已删除「' + displayTitle(removed) + '」', '撤销', undoDelete, 5400);
}
function undoDelete() {
  if (!pendingDelete || !state.vault) return;
  const note = pendingDelete.note; pendingDelete = null; hideToast();
  const cur = getActiveNote(); if (cur && isEmptyDraft(cur)) state.notes = state.notes.filter((n) => n.id !== cur.id);
  if (!state.notes.some((n) => n.id === note.id)) {
    if (note.title && state.notes.some((n) => norm(n.title) === norm(note.title))) note.title = uniqueTitle(note.title, note);
    if (note.title) note.file = note.title + '.md';
    note._savedFile = ''; note._savedTitle = ''; note._savedContent = ''; note.isDraft = true; state.notes.push(note);
  }
  state.activeId = note.id; state.titleCommitted = String(note.title || '').trim(); els.titleInput.value = note.title || '';
  loadNoteIntoActive({ focus: false }); renderNoteList(); renderBacklinks(); updateTopTitle(); scrollMainTop();
  if (state.graphOpen) rebuildGraph({ reset: false }); persistNow(false);
}

/* ---------------- Markdown source + live preview ---------------- */
function prepareRendered(el) {
  el.querySelectorAll('input[type=checkbox]').forEach((cb, idx) => {
    cb.disabled = false; cb.removeAttribute('disabled'); cb.dataset.taskIndex = String(idx); cb.setAttribute('aria-label', '切换待办');
    const li = cb.closest('li'); if (li) li.classList.add('task-list-item');
  });
  el.querySelectorAll('a.wikilink').forEach((a) => {
    const target = a.dataset.wikilink || '', resolved = findNoteByTitle(target);
    a.classList.toggle('unresolved', !resolved); a.title = resolved ? '打开「' + displayTitle(resolved) + '」' : '创建「' + target + '」';
  });
  el.querySelectorAll('a[href]').forEach((a) => { if (!a.classList.contains('wikilink')) { a.target = '_blank'; a.rel = 'noopener noreferrer'; } });
}
function renderPreview() {
  if (previewRaf) { cancelAnimationFrame(previewRaf); previewRaf = 0; }
  if (!els.previewBody) return;
  const note = getActiveNote(); const content = note ? String(note.content || '') : '';
  if (!content.trim()) { els.previewBody.innerHTML = '<p class="preview-placeholder">预览会显示在这里</p>'; return; }
  els.previewBody.innerHTML = renderMarkdown(content);
  prepareRendered(els.previewBody);
  els.previewBody.querySelectorAll('h1,h2,h3,h4,h5,h6').forEach((h, i) => { h.dataset.outlineIndex = String(i); });
}
function schedulePreview() { if (previewRaf) return; previewRaf = requestAnimationFrame(() => { previewRaf = 0; renderPreview(); }); }
function onSourceInput() {
  const note = getActiveNote(); if (!note) return;
  autoResize(); note.content = els.sourceEditor.value; note.updatedAt = Date.now(); touchDraft(note);
  updateTopTitle(); schedulePreview(); schedulePersist(); scheduleListRefresh(); scheduleBacklinkRefresh(); scheduleOutlineRefresh();
}
function toggleTask(cbIndex) {
  const note = getActiveNote(); if (!note) return;
  let count = -1; const re = /^(\s*(?:[-*+]|\d+[.)])\s+\[)([ xX])(\])/;
  note.content = String(note.content || '').split('\n').map((line) => {
    const m = re.exec(line); if (!m) return line; count++; if (count !== cbIndex) return line;
    return m[1] + (m[2] === ' ' ? 'x' : ' ') + m[3] + line.slice(m[0].length);
  }).join('\n');
  note.updatedAt = Date.now(); touchDraft(note); els.sourceEditor.value = note.content; autoResize(); renderPreview();
  updateTopTitle(); schedulePersist(); scheduleListRefresh(); scheduleBacklinkRefresh(); scheduleOutlineRefresh();
}
function openWikiLink(target) {
  const t = String(target || '').trim(); if (!t || !state.vault) return;
  const existing = findNoteByTitle(t); if (existing) { openNote(existing.id, { focus: state.viewMode !== 'read' }); return; }
  if (state.viewMode === 'read') applyViewMode('split', { focus: false });
  let note = null; const cur = getActiveNote();
  if (cur && isEmptyDraft(cur)) { note = cur; note.title = uniqueTitle(sanitizeTitle(t) || '无标题', cur); note.file = note.title + '.md'; note.isDraft = true; note.updatedAt = Date.now(); }
  else { const title = uniqueTitle(sanitizeTitle(t) || '无标题', null); note = { id: uid(), title, file: title + '.md', content: '', updatedAt: Date.now(), isDraft: true, _savedContent: '', _savedTitle: '', _savedFile: '' }; state.notes.unshift(note); }
  state.activeId = note.id; state.titleCommitted = note.title; els.titleInput.value = note.title;
  loadNoteIntoActive({ focus: true }); renderNoteList(); renderBacklinks(); updateTopTitle(); scrollMainTop();
  if (state.graphOpen) closeGraph({ silent: true }); schedulePersist();
}
function bindEditorEvents() {
  els.sourceEditor.addEventListener('input', onSourceInput);
  els.sourceEditor.addEventListener('keydown', (e) => {
    if (e.key === 'Tab' && !e.isComposing) { e.preventDefault(); els.sourceEditor.setRangeText('  ', els.sourceEditor.selectionStart, els.sourceEditor.selectionEnd, 'end'); els.sourceEditor.dispatchEvent(new Event('input', { bubbles: true })); }
  });
  els.previewBody.addEventListener('click', (e) => {
    if (!state.vault) return;
    const wiki = e.target.closest('a.wikilink');
    if (wiki) { e.preventDefault(); openWikiLink(wiki.dataset.wikilink || ''); return; }
    const ext = e.target.closest('a[href]');
    if (ext) { e.preventDefault(); Bridge.openExternal(ext.href); return; }
    const cb = e.target.closest('input[type=checkbox]');
    if (cb) { e.preventDefault(); toggleTask(parseInt(cb.dataset.taskIndex || '0', 10)); return; }
  });
}

/* ---------------- Format toolbar（加粗 / 斜体 / 表格 / 标题） ---------------- */
const TP = { cols: 3, rows: 3 };
let headingCloseTimer = null;
function canEditSource() { return !!(state.ready && state.vault && !state.graphOpen && state.viewMode !== 'read' && els.sourceEditor); }
function closeHeadingMenu() {
  clearTimeout(headingCloseTimer); headingCloseTimer = null;
  if (els.headingMenu) { els.headingMenu.classList.remove('open'); els.headingMenu.setAttribute('aria-hidden', 'true'); }
  if (els.headingBtn) els.headingBtn.setAttribute('aria-expanded', 'false');
}
function closeTablePop() {
  if (els.tablePop) { els.tablePop.classList.remove('open'); els.tablePop.setAttribute('aria-hidden', 'true'); }
  if (els.tableBtn) els.tableBtn.setAttribute('aria-expanded', 'false');
}
function closeFmtPopovers() { closeHeadingMenu(); closeTablePop(); }
function openHeadingMenu() {
  if (!canEditSource()) return;
  closeTablePop();
  clearTimeout(headingCloseTimer); headingCloseTimer = null;
  els.headingMenu.classList.add('open'); els.headingMenu.setAttribute('aria-hidden', 'false'); els.headingBtn.setAttribute('aria-expanded', 'true');
}
function scheduleHeadingClose() {
  clearTimeout(headingCloseTimer);
  headingCloseTimer = setTimeout(() => { headingCloseTimer = null; closeHeadingMenu(); }, 190);
}
function renderTablePicker() {
  if (els.tpColsVal) els.tpColsVal.textContent = String(TP.cols);
  if (els.tpRowsVal) els.tpRowsVal.textContent = String(TP.rows);
  if (!els.tpGrid) return;
  els.tpGrid.style.gridTemplateColumns = 'repeat(' + TP.cols + ', minmax(0, 1fr))';
  els.tpGrid.replaceChildren();
  for (let i = 0; i < TP.cols * TP.rows; i++) {
    const cell = document.createElement('span');
    if (i < TP.cols) cell.className = 'head';
    els.tpGrid.appendChild(cell);
  }
}
function openTablePop() {
  if (!canEditSource()) return;
  closeHeadingMenu(); renderTablePicker();
  els.tablePop.classList.add('open'); els.tablePop.setAttribute('aria-hidden', 'false'); els.tableBtn.setAttribute('aria-expanded', 'true');
}
function setTablePickerSize(cols, rows) {
  TP.cols = Math.max(1, Math.min(12, cols)); TP.rows = Math.max(1, Math.min(15, rows));
  renderTablePicker();
}
function applyEditorValue(nv, ns, ne) {
  const ta = els.sourceEditor; if (!ta) return;
  const top = ta.scrollTop;
  ta.value = nv; ta.scrollTop = top;
  ta.focus({ preventScroll: true });
  try { ta.setSelectionRange(Math.max(0, ns), Math.max(0, ne)); } catch (e) { }
  ta.dispatchEvent(new Event('input', { bubbles: true }));
}
function starRunBefore(v, pos) { let i = pos; while (i > 0 && v[i - 1] === '*') i--; return pos - i; }
function starRunAfter(v, pos) { let i = pos; while (i < v.length && v[i] === '*') i++; return i - pos; }
function applyInlineMarker(marker) {
  if (!canEditSource()) return;
  const ta = els.sourceEditor, v = ta.value, s = ta.selectionStart, e = ta.selectionEnd, inner = v.slice(s, e);
  const bold = marker === '**'; let nv = null, ns = s, ne = e;
  if (e > s) {
    if (bold) {
      if (inner.length >= 6 && inner.startsWith('***') && inner.endsWith('***')) {
        const mid = inner.slice(3, -3); nv = v.slice(0, s) + '*' + mid + '*' + v.slice(e); ns = s; ne = s + mid.length + 2;
      } else if (inner.length >= 4 && inner.startsWith('**') && inner.endsWith('**')) {
        const mid = inner.slice(2, -2); nv = v.slice(0, s) + mid + v.slice(e); ns = s; ne = s + mid.length;
      } else {
        const rb = starRunBefore(v, s), ra = starRunAfter(v, e);
        if (rb >= 2 && ra >= 2) {
          nv = v.slice(0, s - 2) + inner + v.slice(e + 2); ns = s - 2; ne = e - 2;
        }
      }
    } else {
      if (inner.length >= 6 && inner.startsWith('***') && inner.endsWith('***')) {
        const mid = inner.slice(3, -3); nv = v.slice(0, s) + '**' + mid + '**' + v.slice(e); ns = s; ne = s + mid.length + 4;
      } else if (inner.length >= 2 && inner.startsWith('*') && inner.endsWith('*') && !(inner.startsWith('**') && inner.endsWith('**'))) {
        const mid = inner.slice(1, -1); nv = v.slice(0, s) + mid + v.slice(e); ns = s; ne = s + mid.length;
      } else {
        const rb = starRunBefore(v, s), ra = starRunAfter(v, e);
        if (rb % 2 === 1 && ra % 2 === 1) {
          nv = v.slice(0, s - 1) + inner + v.slice(e + 1); ns = s - 1; ne = e - 1;
        }
      }
    }
  }
  if (nv === null) {
    if (e === s) { nv = v.slice(0, s) + marker + marker + v.slice(e); ns = ne = s + marker.length; }
    else { nv = v.slice(0, s) + marker + inner + marker + v.slice(e); ns = s + marker.length; ne = ns + inner.length; }
  }
  applyEditorValue(nv, ns, ne);
}
function applyHeading(level) {
  if (!canEditSource()) return;
  level = Math.max(1, Math.min(5, parseInt(level, 10) || 1));
  const ta = els.sourceEditor, v = ta.value, s = ta.selectionStart, e = ta.selectionEnd;
  const blockStart = v.lastIndexOf('\n', s - 1) + 1;
  const effectiveEnd = (e > s && v[e - 1] === '\n') ? e - 1 : e;
  let blockEnd = v.indexOf('\n', effectiveEnd); if (blockEnd < 0) blockEnd = v.length;
  const block = v.slice(blockStart, blockEnd), lines = block.split('\n'), prefix = '#'.repeat(level) + ' ';
  const newLines = lines.map((line) => {
    if (!line.trim()) return lines.length === 1 ? prefix : line;
    return prefix + line.replace(/^[ \t]*(?:#{1,6}[ \t]+)?/, '');
  });
  const newBlock = newLines.join('\n');
  const nv = v.slice(0, blockStart) + newBlock + v.slice(blockEnd);
  if (e > s) applyEditorValue(nv, blockStart, blockStart + newBlock.length);
  else { const p = blockStart + newLines[0].length; applyEditorValue(nv, p, p); }
  closeHeadingMenu();
}
function insertMarkdownTable() {
  if (!canEditSource()) return;
  const cols = TP.cols, rows = TP.rows;
  const headers = Array.from({ length: cols }, (_, i) => '列 ' + (i + 1));
  const lines = [
    '| ' + headers.join(' | ') + ' |',
    '| ' + Array.from({ length: cols }, () => '---').join(' | ') + ' |'
  ];
  for (let r = 1; r < rows; r++) lines.push('| ' + Array.from({ length: cols }, () => '').join(' | ') + ' |');
  const table = lines.join('\n');
  const ta = els.sourceEditor, v = ta.value, pos = ta.selectionEnd;
  const before = v.slice(0, pos), after = v.slice(pos);
  const pre = before.length ? (before.endsWith('\n\n') ? '' : (before.endsWith('\n') ? '\n' : '\n\n')) : '';
  const post = after.length ? (after.startsWith('\n\n') ? '' : (after.startsWith('\n') ? '\n' : '\n\n')) : '';
  const nv = before + pre + table + post + after;
  const tableStart = before.length + pre.length;
  const cellAt = table.indexOf('列 1');
  const cs = tableStart + (cellAt >= 0 ? cellAt : 0), ce = cs + (cellAt >= 0 ? '列 1'.length : 0);
  applyEditorValue(nv, cs, ce);
  closeTablePop();
}
function bindFormatEvents() {
  if (!els.fmtGroup) return;
  els.fmtGroup.addEventListener('mousedown', (e) => { if (e.target.closest('button')) e.preventDefault(); });
  els.boldBtn.addEventListener('click', () => applyInlineMarker('**'));
  els.italicBtn.addEventListener('click', () => applyInlineMarker('*'));
  els.tableBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (els.tablePop.classList.contains('open')) closeTablePop(); else openTablePop();
  });
  els.tpColsMinus.addEventListener('click', () => setTablePickerSize(TP.cols - 1, TP.rows));
  els.tpColsPlus.addEventListener('click', () => setTablePickerSize(TP.cols + 1, TP.rows));
  els.tpRowsMinus.addEventListener('click', () => setTablePickerSize(TP.cols, TP.rows - 1));
  els.tpRowsPlus.addEventListener('click', () => setTablePickerSize(TP.cols, TP.rows + 1));
  els.tpInsert.addEventListener('click', insertMarkdownTable);
  if (els.headingWrap) {
    els.headingWrap.addEventListener('mouseenter', openHeadingMenu);
    els.headingWrap.addEventListener('mouseleave', scheduleHeadingClose);
  }
  els.headingBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (els.headingMenu.classList.contains('open')) closeHeadingMenu(); else openHeadingMenu();
  });
  els.headingMenu.addEventListener('click', (e) => {
    const item = e.target.closest('[data-level]'); if (!item) return;
    applyHeading(parseInt(item.dataset.level || '1', 10));
  });
  document.addEventListener('pointerdown', (e) => {
    if (els.tablePop && els.tablePop.classList.contains('open') && !e.target.closest('#tableWrap')) closeTablePop();
    if (els.headingMenu && els.headingMenu.classList.contains('open') && !e.target.closest('#headingWrap')) closeHeadingMenu();
  });
  if (els.sourceEditor) els.sourceEditor.addEventListener('blur', () => { setTimeout(() => { if (!els.fmtGroup || !els.fmtGroup.matches(':hover')) closeFmtPopovers(); }, 80); });
  renderTablePicker();
}

/* ---------------- Backlinks ---------------- */
function makeSnippet(content, idx, len) {
  const src = String(content || ''), from = Math.max(0, idx - 70), to = Math.min(src.length, idx + len + 95);
  let before = src.slice(from, idx).replace(/\n/g, ' '), after = src.slice(idx + len, to).replace(/\n/g, ' ');
  const clean = (s) => s.replace(/(^|\s)#{1,6}\s+/g, '$1').replace(/(^|\s)>\s?/g, '$1').replace(/(^|\s)[-*+]\s+(\[[ xX]\]\s+)?/g, '$1').replace(/(^|\s)\d+[.)]\s+/g, '$1').replace(/\*\*|__|~~|`/g, '');
  before = clean(before); after = clean(after);
  const prefix = from > 0 ? '…' : '', suffix = to < src.length ? '…' : '';
  if (before.length > 44) before = '…' + before.slice(-44); else before = prefix + before.replace(/^\s+/, '');
  if (after.length > 66) after = after.slice(0, 66) + '…'; else after = after.replace(/\s+$/, '') + suffix;
  return { before, raw: src.slice(idx, idx + len), after };
}
function getBacklinks(note) {
  if (!note || isEmptyDraft(note)) return [];
  const t = norm(displayTitle(note)); if (!t) return []; const out = [];
  for (const n of state.notes) {
    if (n.id === note.id || isEmptyDraft(n)) continue;
    const hit = extractWikiLinks(n.content).find((l) => norm(l.target) === t);
    if (hit) out.push({ note: n, snippet: makeSnippet(n.content, hit.index, hit.raw.length) });
  }
  out.sort((a, b) => (b.note.updatedAt || 0) - (a.note.updatedAt || 0)); return out;
}
function renderBacklinks() {
  const note = getActiveNote(); if (!note || !els.backlinks) return;
  const links = getBacklinks(note); els.backlinks.replaceChildren(); els.backlinks.classList.toggle('has', links.length > 0); if (!links.length) return;
  const head = document.createElement('div'); head.className = 'backlinks-head';
  head.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M10 14a4 4 0 005.7 0l3-3A4 4 0 0013 5.3l-1.2 1.2"/><path d="M14 10a4 4 0 00-5.7 0l-3 3A4 4 0 0011 18.7l1.2-1.2"/></svg>';
  const label = document.createElement('span'); label.textContent = '链接到这篇笔记'; const cnt = document.createElement('span'); cnt.className = 'count'; cnt.textContent = String(links.length); head.append(label, cnt);
  const list = document.createElement('div'); list.className = 'backlink-list';
  for (const b of links) {
    const card = document.createElement('button'); card.type = 'button'; card.className = 'backlink-card'; card.dataset.noteId = b.note.id;
    const title = document.createElement('div'); title.className = 'backlink-title';
    title.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M5 4.5h10a4 4 0 014 4V19.5H7.5A2.5 2.5 0 015 17V4.5z"/><path d="M5 17.5A2.5 2.5 0 017.5 15H19"/></svg>';
    const tspan = document.createElement('span'); tspan.textContent = displayTitle(b.note); title.appendChild(tspan);
    const snip = document.createElement('div'); snip.className = 'backlink-snippet'; snip.append(document.createTextNode(b.snippet.before));
    const mark = document.createElement('mark'); mark.textContent = b.snippet.raw; snip.append(mark, document.createTextNode(b.snippet.after));
    card.append(title, snip); list.appendChild(card);
  }
  els.backlinks.append(head, list);
}
function scheduleBacklinkRefresh() { clearTimeout(backlinkTimer); backlinkTimer = setTimeout(() => { backlinkTimer = null; renderBacklinks(); }, 200); }

/* ---------------- Outline（右侧大纲边栏） ---------------- */
function extractHeadings(md) {
  const lines = String(md || '').split('\n'), out = []; let fence = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const f = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
    if (f) {
      const ch = f[1][0];
      if (fence === null) { fence = ch; continue; }
      if (fence === ch && /^\s{0,3}(`{3,}|~{3,})\s*$/.test(line)) { fence = null; continue; }
    }
    if (fence !== null) continue;
    const m = /^\s{0,3}(#{1,6})[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/.exec(line);
    if (!m) continue;
    const text = m[2]
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (x, a, b) => b || a)
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/<[^>]+>/g, '')
      .replace(/[*_~`]/g, '')
      .replace(/\s+/g, ' ').trim();
    if (text) out.push({ level: m[1].length, text, line: i });
  }
  return out;
}
function openOutline() {
  if (!state.vault || state.outlineOpen || state.graphOpen) return;
  state.outlineOpen = true; clearTimeout(outlineCloseTimer); outlineCloseTimer = null;
  document.body.classList.remove('edge-hover-right');
  els.outlineSidebar.classList.add('open'); document.body.classList.add('outline-open'); renderOutline();
}
function closeOutline(force) {
  if (state.outlinePinned && !force) return;
  clearTimeout(outlineCloseTimer); outlineCloseTimer = null;
  if (state.outlineOpen) {
    state.outlineOpen = false; els.outlineSidebar.classList.remove('open');
    document.body.classList.remove('outline-open', 'edge-hover-right');
  }
  if (force && state.outlinePinned) {
    state.outlinePinned = false; document.body.classList.remove('outline-pinned');
    if (els.outlinePinBtn) { els.outlinePinBtn.classList.remove('active'); els.outlinePinBtn.setAttribute('aria-pressed', 'false'); els.outlinePinBtn.title = '固定大纲'; }
    updateEditorLayout();
  }
}
function toggleOutlinePin() {
  if (!state.vault) return;
  state.outlinePinned = !state.outlinePinned; document.body.classList.toggle('outline-pinned', state.outlinePinned);
  els.outlinePinBtn.classList.toggle('active', state.outlinePinned); els.outlinePinBtn.setAttribute('aria-pressed', state.outlinePinned ? 'true' : 'false');
  els.outlinePinBtn.title = state.outlinePinned ? '取消固定大纲' : '固定大纲';
  if (state.outlinePinned) { openOutline(); clearTimeout(outlineCloseTimer); outlineCloseTimer = null; }
  else if (state.outlineOpen && (window.innerWidth - lastRightX > 305)) outlineCloseTimer = setTimeout(() => { outlineCloseTimer = null; closeOutline(); }, 300);
  setTimeout(() => { updateEditorLayout(); if (state.graphOpen) resizeGraphCanvas(); }, 380);
}
function renderOutline() {
  if (!els.outlineList) return;
  const note = getActiveNote();
  if (!note || !state.vault) {
    els.outlineNoteTitle.textContent = '无标题'; els.outlineCount.textContent = '0 个';
    els.outlineList.innerHTML = '<div class="outline-empty"><b>未打开笔记</b>选择或新建一篇笔记后，这里会列出标题大纲</div>'; return;
  }
  const headings = extractHeadings(note.content);
  els.outlineNoteTitle.textContent = displayTitle(note);
  els.outlineCount.textContent = headings.length + ' 个';
  if (outlineActive >= headings.length) outlineActive = -1;
  if (!headings.length) {
    outlineActive = -1;
    els.outlineList.innerHTML = '<div class="outline-empty"><b>这篇笔记还没有标题</b>在 Markdown 中用 # 标题 标记章节，右侧会自动生成大纲</div>'; return;
  }
  const minLevel = Math.min.apply(null, headings.map((h) => h.level));
  els.outlineList.replaceChildren();
  headings.forEach((h, idx) => {
    const btn = document.createElement('button'); btn.type = 'button'; btn.dataset.outlineIndex = String(idx);
    btn.className = 'outline-item lv' + Math.min(h.level, 6) + (idx === outlineActive ? ' active' : '');
    btn.style.paddingLeft = (10 + Math.min(Math.max(0, h.level - minLevel), 4) * 13) + 'px';
    const txt = document.createElement('span'); txt.className = 'ol-text'; txt.textContent = h.text;
    const tag = document.createElement('span'); tag.className = 'ol-tag'; tag.textContent = 'H' + h.level;
    btn.append(txt, tag); btn.title = h.text; els.outlineList.appendChild(btn);
  });
  requestAnimationFrame(() => { if (state.outlineOpen) updateOutlineActiveByScroll(); });
}
function scheduleOutlineRefresh(delay) {
  if (!els.outlineSidebar) return;
  const note = getActiveNote();
  if (els.outlineNoteTitle && note && state.vault) els.outlineNoteTitle.textContent = displayTitle(note);
  if (!state.outlineOpen) return;
  clearTimeout(outlineRefreshTimer);
  outlineRefreshTimer = setTimeout(() => { outlineRefreshTimer = null; renderOutline(); }, typeof delay === 'number' ? delay : 160);
}
function setOutlineActive(idx) {
  if (outlineActive === idx) return; outlineActive = idx;
  if (!els.outlineList) return;
  els.outlineList.querySelectorAll('.outline-item').forEach((b, i) => b.classList.toggle('active', i === idx));
}
function updateOutlineActiveByScroll() {
  if (!state.outlineOpen || state.viewMode === 'raw' || !els.previewBody) return;
  if (Date.now() < outlineSpyLock) return;
  const items = els.previewBody.querySelectorAll('[data-outline-index]'); if (!items.length) return;
  let idx = -1;
  const atBottom = els.main.scrollTop + els.main.clientHeight >= els.main.scrollHeight - 4;
  if (els.main.scrollTop < 8) idx = 0;
  else if (atBottom) idx = items.length - 1;
  else { const mainTop = els.main.getBoundingClientRect().top; for (let i = 0; i < items.length; i++) { if (items[i].getBoundingClientRect().top - mainTop <= 132) idx = i; else break; } }
  setOutlineActive(idx);
}
function jumpToHeading(index) {
  const note = getActiveNote(); if (!note) return;
  const headings = extractHeadings(note.content); const h = headings[index]; if (!h) return;
  outlineSpyLock = Date.now() + 700;
  setOutlineActive(index);
  if (state.viewMode === 'raw') {
    const lines = String(note.content || '').split('\n'); let pos = 0;
    for (let k = 0; k < h.line && k < lines.length; k++) pos += lines[k].length + 1;
    els.sourceEditor.focus({ preventScroll: true }); try { els.sourceEditor.setSelectionRange(pos, pos); } catch (e) { }
    const lh = parseFloat(getComputedStyle(els.sourceEditor).lineHeight) || 26;
    const taTop = els.sourceEditor.getBoundingClientRect().top - els.main.getBoundingClientRect().top + els.main.scrollTop;
    els.main.scrollTo({ top: Math.max(0, taTop + h.line * lh - 108), behavior: 'smooth' });
  } else {
    const el = els.previewBody.querySelector('[data-outline-index="' + index + '"]');
    if (el) {
      const top = el.getBoundingClientRect().top - els.main.getBoundingClientRect().top + els.main.scrollTop - 92;
      els.main.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
      el.classList.remove('heading-flash'); void el.offsetWidth; el.classList.add('heading-flash');
    }
  }
}
function bindOutlineEvents() {
  els.outlinePinBtn.addEventListener('click', toggleOutlinePin);
  els.outlineList.addEventListener('click', (e) => {
    const btn = e.target.closest('.outline-item'); if (!btn) return;
    jumpToHeading(parseInt(btn.dataset.outlineIndex || '0', 10));
  });
  document.addEventListener('mousemove', (e) => {
    if (!state.ready || !state.vault || state.graphOpen) {
      document.body.classList.remove('edge-hover-right');
      if (outlineEdgeTimer) { clearTimeout(outlineEdgeTimer); outlineEdgeTimer = null; }
      return;
    }
    const winW = window.innerWidth, x = e.clientX, y = e.clientY; lastRightX = x;
    if (!state.outlineOpen) {
      const near = (winW - x) <= 18 && y > 54;
      if (near) {
        document.body.classList.add('edge-hover-right');
        if (!outlineEdgeTimer) outlineEdgeTimer = setTimeout(() => {
          outlineEdgeTimer = null;
          if (!state.outlineOpen && state.vault && !state.graphOpen && (window.innerWidth - lastRightX) <= 26) openOutline();
        }, 120);
      } else {
        document.body.classList.remove('edge-hover-right');
        if (outlineEdgeTimer) { clearTimeout(outlineEdgeTimer); outlineEdgeTimer = null; }
      }
    } else if (!state.outlinePinned) {
      if (x >= winW - 305) { clearTimeout(outlineCloseTimer); outlineCloseTimer = null; }
      else if (!outlineCloseTimer) outlineCloseTimer = setTimeout(() => { outlineCloseTimer = null; if (!state.outlinePinned) closeOutline(); }, 420);
    }
  });
  document.documentElement.addEventListener('mouseleave', () => {
    document.body.classList.remove('edge-hover-right');
    if (outlineEdgeTimer) { clearTimeout(outlineEdgeTimer); outlineEdgeTimer = null; }
    if (state.outlineOpen && !state.outlinePinned) { clearTimeout(outlineCloseTimer); outlineCloseTimer = setTimeout(() => { outlineCloseTimer = null; closeOutline(); }, 160); }
  });
  els.main.addEventListener('scroll', () => {
    if (!state.outlineOpen || state.viewMode === 'raw' || outlineSpyRaf) return;
    outlineSpyRaf = requestAnimationFrame(() => { outlineSpyRaf = 0; updateOutlineActiveByScroll(); });
  }, { passive: true });
}

/* ---------------- Graph ---------------- */
const G = { built: false, nodes: [], edges: [], width: 0, height: 0, dpr: 1, view: { panX: 0, panY: 0, k: 1 }, hover: -1, dragNode: -1, panning: false, panStart: null, downPos: null, moved: false, raf: 0, alpha: 0 };
function resetGraphSession() {
  if (G.raf) { cancelAnimationFrame(G.raf); G.raf = 0; }
  G.built = false; G.nodes = []; G.edges = []; G.width = 0; G.height = 0; G.view = { panX: 0, panY: 0, k: 1 };
  G.hover = -1; G.dragNode = -1; G.panning = false; G.panStart = null; G.alpha = 0; G.moved = false;
  if (els.canvas) els.canvas.classList.remove('dragging');
  hideGraphTip();
}
function buildGraphData() {
  const notes = Graphs.resolveNotes(Graphs.current());
  const nodes = notes.map((n) => ({ id: n.id, title: displayTitle(n), note: n, degree: 0 }));
  const byTitle = new Map(); nodes.forEach((n, i) => { const k = norm(n.note.title.trim() || FALLBACK_TITLE); if (!byTitle.has(k)) byTitle.set(k, []); byTitle.get(k).push(i); });
  const edgeMap = new Map();
  nodes.forEach((n, si) => {
    for (const l of extractWikiLinks(n.note.content)) {
      const cands = byTitle.get(norm(l.target)); if (!cands) continue;
      for (const ti of cands) {
        if (ti === si) continue; const a = Math.min(si, ti), b = Math.max(si, ti), key = a + '-' + b;
        if (!edgeMap.has(key)) edgeMap.set(key, { source: a, target: b, mutual: false });
        if (si > ti) edgeMap.get(key).mutual = true;
      }
    }
  });
  const edges = Array.from(edgeMap.values()); edges.forEach((e) => { if (nodes[e.source]) nodes[e.source].degree++; if (nodes[e.target]) nodes[e.target].degree++; });
  return { nodes, edges };
}
function nodeBaseRadius(nd, idx) { const active = !!(nd.note && state.activeId === nd.note.id); return 7.0 + Math.min(3.6, (nd.degree || 0) * 0.85) + (active ? 1.5 : 0) + (idx === G.hover ? 1.0 : 0); }
function stepForce(nodes, edges, alpha) {
  const n = nodes.length; if (!n) return; const repBase = 14000;
  for (let i = 0; i < n; i++) {
    const a = nodes[i];
    for (let j = i + 1; j < n; j++) {
      const b = nodes[j]; let dx = b.x - a.x, dy = b.y - a.y, d2 = dx * dx + dy * dy;
      if (d2 < 0.01) { dx = (((i * 13 + j * 7) % 11) - 5) * 0.3 + 0.4; dy = (((i * 7 + j * 11) % 11) - 5) * 0.3 + 0.25; d2 = dx * dx + dy * dy; }
      const d = Math.sqrt(d2); let f = repBase / Math.max(d2, 700) * alpha; if (d < 104) f += (104 - d) * 0.23 * alpha;
      const fx = dx / d * f, fy = dy / d * f; a.x -= fx; a.y -= fy; b.x += fx; b.y += fy;
    }
  }
  for (const e of edges) {
    const a = nodes[e.source], b = nodes[e.target]; if (!a || !b) continue;
    const dx = b.x - a.x, dy = b.y - a.y, d = Math.sqrt(dx * dx + dy * dy) || 0.001, f = (d - 196) * 0.0125 * alpha;
    a.x += dx / d * f; a.y += dy / d * f; b.x -= dx / d * f; b.y -= dy / d * f;
  }
  for (let i = 0; i < n; i++) {
    const nd = nodes[i]; if (nd.pinnedX != null) { nd.x = nd.pinnedX; nd.y = nd.pinnedY; continue; }
    nd.x -= nd.x * 0.0075 * alpha; nd.y -= nd.y * 0.0075 * alpha; const r = Math.hypot(nd.x, nd.y); if (r > 1150) { nd.x *= 1150 / r; nd.y *= 1150 / r; }
  }
}
function runLayout(nodes, edges, iterations) { if (nodes.length === 1) { nodes[0].x = 0; nodes[0].y = 0; return; } for (let i = 0; i < iterations; i++) { const t = i / Math.max(1, iterations - 1), alpha = 0.95 * Math.pow(1 - t, 1.3) + 0.035; stepForce(nodes, edges, alpha); } }
function centerNodes(nodes) { if (!nodes.length) return; let cx = 0, cy = 0; nodes.forEach((n) => { cx += n.x; cy += n.y; }); cx /= nodes.length; cy /= nodes.length; nodes.forEach((n) => { n.x -= cx; n.y -= cy; if (n.pinnedX != null) { n.pinnedX -= cx; n.pinnedY -= cy; } }); }
function rebuildGraph(opts) {
  opts = opts || {}; const reset = !!opts.reset; const old = reset ? new Map() : new Map(G.nodes.map((n) => [n.id, n])); const data = buildGraphData();
  G.nodes = data.nodes.map((n, i) => { const prev = old.get(n.id); if (prev) return Object.assign({}, n, { x: prev.x, y: prev.y, pinnedX: prev.pinnedX, pinnedY: prev.pinnedY }); const angle = i * 2.399963 + 0.55, rad = 44 * Math.sqrt(i + 0.35); return Object.assign({}, n, { x: Math.cos(angle) * rad, y: Math.sin(angle) * rad, pinnedX: null, pinnedY: null }); });
  G.edges = data.edges; G.hover = -1; G.dragNode = -1; G.panning = false;
  if (reset || !G.built) { G.view = { panX: 0, panY: 0, k: 1 }; runLayout(G.nodes, G.edges, 380); centerNodes(G.nodes); fitGraph(); }
  G.built = true; updateGraphHeader(); drawGraph();
}
function updateGraphHeader() {
  const cur = Graphs.current();
  if (els.graphCurrentName) els.graphCurrentName.textContent = cur.name;
  if (els.graphMeta) els.graphMeta.textContent = G.nodes.length + ' 篇笔记 · ' + G.edges.length + ' 条链接';
  const empty = G.nodes.length === 0;
  if (els.graphEmpty) els.graphEmpty.classList.toggle('show', empty);
  if (empty) {
    const customPick = cur.id !== ALL_GRAPH_ID && cur.scope === 'pick';
    if (els.graphEmptyTitle) els.graphEmptyTitle.textContent = customPick ? '这张关系图还没有笔记' : '还没有可以连线的内容';
    if (els.graphEmptyHint) els.graphEmptyHint.textContent = customPick ? '点右上角「管理关系图」，选择要显示的笔记' : '写下第一篇笔记，再用 [[标题]] 把两篇笔记连起来';
  }
}
function fitGraph() {
  if (!G.nodes.length || !G.width || !G.height) return;
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  G.nodes.forEach((n) => { if (n.x < minX) minX = n.x; if (n.x > maxX) maxX = n.x; if (n.y < minY) minY = n.y; if (n.y > maxY) maxY = n.y; });
  const bw = Math.max(80, maxX - minX), bh = Math.max(80, maxY - minY), availW = Math.max(160, G.width - 360), availH = Math.max(140, G.height - 330);
  G.view.k = Math.max(0.32, Math.min(1.15, Math.min(availW / bw, availH / bh, 1.15)));
  G.view.panX = -((minX + maxX) / 2) * G.view.k; G.view.panY = 32 - ((minY + maxY) / 2) * G.view.k;
}
function resizeGraphCanvas() {
  if (!state.graphOpen) return;
  const rect = els.graphView.getBoundingClientRect(); G.width = Math.max(1, Math.round(rect.width)); G.height = Math.max(1, Math.round(rect.height));
  G.dpr = window.devicePixelRatio || 1; els.canvas.width = Math.round(G.width * G.dpr); els.canvas.height = Math.round(G.height * G.dpr); drawGraph();
}
function worldToScreen(x, y) { return { x: G.width / 2 + G.view.panX + x * G.view.k, y: G.height / 2 + G.view.panY + y * G.view.k }; }
function screenToWorld(px, py) { return { x: (px - G.width / 2 - G.view.panX) / G.view.k, y: (py - G.height / 2 - G.view.panY) / G.view.k }; }
function hitNode(px, py) {
  const w = screenToWorld(px, py); let best = -1, bestD = Infinity;
  for (let i = G.nodes.length - 1; i >= 0; i--) { const nd = G.nodes[i], r = Math.max(nodeBaseRadius(nd, i), 8 / G.view.k) + 8 / G.view.k, d = Math.hypot(nd.x - w.x, nd.y - w.y); if (d <= r && d < bestD) { best = i; bestD = d; } }
  return best;
}
function wakeGraph(alpha) {
  G.alpha = Math.max(G.alpha, alpha || 0.1); if (G.raf) return;
  const tick = () => { G.raf = 0; if (!state.graphOpen) return; if (G.alpha > 0.012) { stepForce(G.nodes, G.edges, G.alpha); G.alpha *= 0.955; drawGraph(); G.raf = requestAnimationFrame(tick); } else { G.alpha = 0; drawGraph(); } };
  G.raf = requestAnimationFrame(tick);
}
function shortLabel(text) { const arr = Array.from(String(text || FALLBACK_TITLE)); return arr.length > 15 ? arr.slice(0, 14).join('') + '…' : arr.join(''); }
function drawGraph() {
  if (!state.graphOpen || !G.width || !G.height) return;
  const ctx = els.canvas.getContext('2d'), w = G.width, h = G.height, dpr = G.dpr;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = 'rgba(29,29,31,.055)'; for (let y = 15; y < h; y += 30) for (let x = 15; x < w; x += 30) ctx.fillRect(x, y, 1.3, 1.3);
  if (!G.nodes.length) return;
  const k = G.view.k, focus = G.dragNode >= 0 ? G.dragNode : G.hover, hoverMode = G.hover >= 0;
  const activeIdx = G.nodes.findIndex((n) => n.note && n.note.id === state.activeId), neighbor = new Set();
  if (focus >= 0) { neighbor.add(focus); G.edges.forEach((e) => { if (e.source === focus) neighbor.add(e.target); if (e.target === focus) neighbor.add(e.source); }); }
  ctx.save(); ctx.translate(w / 2 + G.view.panX, h / 2 + G.view.panY); ctx.scale(k, k); ctx.lineCap = 'round';
  for (const e of G.edges) {
    const a = G.nodes[e.source], b = G.nodes[e.target]; if (!a || !b) continue;
    const connected = focus >= 0 && (e.source === focus || e.target === focus); let stroke, lw;
    if (focus >= 0) { if (connected) { stroke = 'rgba(29,29,31,.46)'; lw = 1.5 + (e.mutual ? 0.35 : 0); } else { stroke = 'rgba(29,29,31,.055)'; lw = 1; } }
    else if (activeIdx >= 0 && (e.source === activeIdx || e.target === activeIdx)) { stroke = e.mutual ? 'rgba(29,29,31,.3)' : 'rgba(29,29,31,.2)'; lw = 1.25 + (e.mutual ? 0.35 : 0); }
    else { stroke = e.mutual ? 'rgba(29,29,31,.18)' : 'rgba(29,29,31,.115)'; lw = e.mutual ? 1.3 : 1.05; }
    ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.strokeStyle = stroke; ctx.lineWidth = lw / k; ctx.stroke();
  }
  for (let i = 0; i < G.nodes.length; i++) {
    const nd = G.nodes[i], active = i === activeIdx, hovered = i === G.hover || i === G.dragNode, dim = hoverMode && focus >= 0 && !neighbor.has(i), r = Math.max(nodeBaseRadius(nd, i), 9.5 / k);
    ctx.save(); ctx.globalAlpha = dim ? 0.42 : 1;
    if (active) { ctx.beginPath(); ctx.arc(nd.x, nd.y, r + 5.5 / k, 0, Math.PI * 2); ctx.fillStyle = 'rgba(29,29,31,.085)'; ctx.fill(); }
    ctx.beginPath(); ctx.arc(nd.x, nd.y, r, 0, Math.PI * 2);
    if (active) { ctx.fillStyle = '#1c1c1e'; ctx.shadowColor = 'rgba(0,0,0,.22)'; ctx.shadowBlur = 12; ctx.shadowOffsetY = 3; ctx.fill(); ctx.shadowColor = 'transparent'; }
    else { ctx.fillStyle = '#ffffff'; ctx.shadowColor = 'rgba(0,0,0,.10)'; ctx.shadowBlur = 6; ctx.shadowOffsetY = 1.5; ctx.fill(); ctx.shadowColor = 'transparent'; ctx.strokeStyle = (hovered || (focus >= 0 && neighbor.has(i))) ? '#6b6b70' : '#c8c8cd'; ctx.lineWidth = (hovered ? 1.6 : 1.35) / k; ctx.stroke(); }
    ctx.restore();
    ctx.save(); ctx.globalAlpha = dim ? 0.36 : 1; const fs = Math.max(13.2, 12.2 / k);
    ctx.font = (active || hovered ? '600 ' : '500 ') + fs + 'px "Microsoft YaHei UI","Segoe UI","PingFang SC",sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    const ly = nd.y + r + Math.max(16, 11 / k), label = shortLabel(nd.title); ctx.lineWidth = 3.6 / k; ctx.lineJoin = 'round'; ctx.strokeStyle = 'rgba(251,251,250,.94)'; ctx.strokeText(label, nd.x, ly);
    ctx.fillStyle = active ? '#151516' : (hovered ? '#1b1b1d' : '#515156'); ctx.fillText(label, nd.x, ly); ctx.restore();
  }
  ctx.restore();
}
function showGraphTip(idx, clientX, clientY) {
  const nd = G.nodes[idx]; if (!nd) { hideGraphTip(); return; }
  els.graphTip.innerHTML = ''; const b = document.createElement('b'); b.textContent = nd.title; const span = document.createElement('span');
  const conn = nd.degree || 0; span.textContent = (nd.note && nd.note.id === state.activeId ? '当前笔记 · ' : '') + (conn ? conn + ' 条连接' : '暂无连接'); els.graphTip.append(b, span); els.graphTip.style.display = 'block';
  const rect = els.graphView.getBoundingClientRect(), tw = els.graphTip.offsetWidth, th = els.graphTip.offsetHeight;
  let left = clientX - rect.left + 16, top = clientY - rect.top + 16;
  if (left + tw > G.width - 12) left = clientX - rect.left - tw - 14; if (top + th > G.height - 12) top = clientY - rect.top - th - 14;
  els.graphTip.style.left = Math.max(8, left) + 'px'; els.graphTip.style.top = Math.max(8, top) + 'px';
}
function hideGraphTip() { if (els.graphTip) els.graphTip.style.display = 'none'; }
function canvasPoint(e) { const r = els.canvas.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; }
function bindGraphEvents() {
  const cv = els.canvas;
  cv.addEventListener('pointerdown', (e) => {
    if (!state.graphOpen || e.button !== 0) return;
    const p = canvasPoint(e); G.downPos = p; G.moved = false; const hit = hitNode(p.x, p.y);
    if (hit >= 0) { G.dragNode = hit; G.hover = hit; hideGraphTip(); try { cv.setPointerCapture(e.pointerId); } catch (err) { } drawGraph(); }
    else { G.panning = true; G.panStart = { x: p.x, y: p.y, panX: G.view.panX, panY: G.view.panY }; try { cv.setPointerCapture(e.pointerId); } catch (err) { } cv.classList.add('dragging'); }
  });
  cv.addEventListener('pointermove', (e) => {
    if (!state.graphOpen) return; const p = canvasPoint(e);
    if (G.dragNode >= 0) { if (G.downPos && Math.hypot(p.x - G.downPos.x, p.y - G.downPos.y) > 3) G.moved = true; const w = screenToWorld(p.x, p.y), nd = G.nodes[G.dragNode]; if (nd) { nd.pinnedX = w.x; nd.pinnedY = w.y; nd.x = w.x; nd.y = w.y; } wakeGraph(0.16); return; }
    if (G.panning && G.panStart) { const dx = p.x - G.panStart.x, dy = p.y - G.panStart.y; if (Math.hypot(dx, dy) > 2) G.moved = true; G.view.panX = G.panStart.panX + dx; G.view.panY = G.panStart.panY + dy; drawGraph(); return; }
    const hit = hitNode(p.x, p.y); if (hit !== G.hover) { G.hover = hit; drawGraph(); }
    cv.style.cursor = hit >= 0 ? 'pointer' : 'grab'; if (hit >= 0) showGraphTip(hit, e.clientX, e.clientY); else hideGraphTip();
  });
  const endPointer = (e) => {
    if (G.dragNode >= 0) { const idx = G.dragNode, moved = G.moved; G.dragNode = -1; try { cv.releasePointerCapture(e.pointerId); } catch (err) { } wakeGraph(0.045); if (!moved) { const nd = G.nodes[idx]; hideGraphTip(); if (nd) openNote(nd.id, { focus: false }); } return; }
    if (G.panning) { G.panning = false; G.panStart = null; cv.classList.remove('dragging'); try { cv.releasePointerCapture(e.pointerId); } catch (err) { } }
  };
  cv.addEventListener('pointerup', endPointer); cv.addEventListener('pointercancel', endPointer);
  cv.addEventListener('pointerleave', () => { if (G.dragNode < 0 && !G.panning) { if (G.hover !== -1) { G.hover = -1; drawGraph(); } hideGraphTip(); } });
  cv.addEventListener('wheel', (e) => {
    if (!state.graphOpen) return; e.preventDefault(); const p = canvasPoint(e), before = screenToWorld(p.x, p.y), nextK = Math.max(0.35, Math.min(2.4, G.view.k * Math.exp(-e.deltaY * 0.0012)));
    G.view.k = nextK; G.view.panX = p.x - G.width / 2 - before.x * nextK; G.view.panY = p.y - G.height / 2 - before.y * nextK; drawGraph();
  }, { passive: false });
  cv.addEventListener('dblclick', (e) => { if (!state.graphOpen) return; const p = canvasPoint(e); if (hitNode(p.x, p.y) < 0) { fitGraph(); drawGraph(); } });
  els.graphCenterBtn.addEventListener('click', () => { fitGraph(); drawGraph(); });
  els.graphResetBtn.addEventListener('click', () => { rebuildGraph({ reset: true }); });
  if (els.graphManageBtn) els.graphManageBtn.addEventListener('click', openGraphManager);
  if (window.ResizeObserver) new ResizeObserver(() => { if (state.graphOpen) resizeGraphCanvas(); }).observe(els.graphView);
}
function updateGraphButton() {
  els.graphBtn.classList.toggle('active', state.graphOpen);
  const ig = $('.ico-graph', els.graphBtn), ib = $('.ico-back', els.graphBtn); if (ig) ig.style.display = state.graphOpen ? 'none' : ''; if (ib) ib.style.display = state.graphOpen ? '' : 'none';
  const label = $('.btn-label', els.graphBtn); if (label) label.textContent = state.graphOpen ? '返回笔记' : '关系图';
  els.graphBtn.title = state.graphOpen ? '返回笔记编辑' : '查看笔记关系图';
}
function openGraph() {
  if (!state.ready || !state.vault) return;
  closeFmtPopovers();
  document.body.classList.remove('edge-hover-right');
  if (!state.outlinePinned) closeOutline(true);
  hideToast(); state.graphOpen = true; document.body.classList.add('graph-open'); updateGraphButton(); hideGraphTip();
  requestAnimationFrame(() => { resizeGraphCanvas(); rebuildGraph({ reset: !G.built || !G.nodes.length }); });
}
function closeGraph(opts) {
  opts = opts || {}; if (!state.graphOpen) return;
  closeGraphManager(true);
  state.graphOpen = false; document.body.classList.remove('graph-open'); if (G.raf) { cancelAnimationFrame(G.raf); G.raf = 0; } G.alpha = 0; G.dragNode = -1; G.panning = false; els.canvas.classList.remove('dragging'); hideGraphTip(); updateGraphButton();
  if (!opts.silent) els.sourceEditor.focus({ preventScroll: true });
}

/* ---------------- Graph manager（管理关系图） ---------------- */
const GM = { open: false, mode: 'edit', selectedId: ALL_GRAPH_ID, draft: null, confirmDelete: false, confirmTimer: null, search: '', err: '' };
function graphIconSvg() {
  return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><circle cx="7" cy="7.2" r="2.1"/><circle cx="17" cy="8.2" r="2.1"/><circle cx="12" cy="17" r="2.1"/><path d="M9 7.6l2.2 7.4M15 9.4l-2.2 5.7"/></svg>';
}
function draftFromGraph(g) {
  if (!g || g.id === ALL_GRAPH_ID) return { id: ALL_GRAPH_ID, name: ALL_GRAPH_NAME, scope: 'all', notes: [], reserved: true };
  return { id: g.id, name: g.name, scope: g.scope === 'pick' ? 'pick' : 'all', notes: (g.notes || []).slice() };
}
function gmDraftPickedCount(draft) {
  if (!draft) return 0;
  const real = new Set(Graphs.realNotes().map((n) => norm(displayTitle(n))));
  return Array.from(new Set((draft.notes || []).map((t) => norm(t)))).filter((t) => real.has(t)).length;
}
function gmNoteSelected(title) { return !!GM.draft && (GM.draft.notes || []).some((t) => norm(t) === norm(title)); }
function gmToggleNote(title, checked) {
  if (!GM.draft) return;
  const k = norm(title), rest = (GM.draft.notes || []).filter((t) => norm(t) !== k);
  if (checked) rest.push(title);
  GM.draft.notes = rest;
}
function resetGmConfirm() {
  clearTimeout(GM.confirmTimer); GM.confirmTimer = null;
  GM.confirmDelete = false;
}
function gmError(text) {
  GM.err = text || '';
  if (els.gmErr) { els.gmErr.textContent = GM.err; els.gmErr.classList.toggle('show', !!GM.err); }
  if (els.gmNameInput) els.gmNameInput.classList.toggle('invalid', !!GM.err);
}
function renderGmList() {
  const all = Graphs.all(), curActive = Graphs.activeId;
  if (els.gmCount) els.gmCount.textContent = all.length + ' 张';
  els.gmList.replaceChildren();
  for (const g of all) {
    const resolvedCount = Graphs.resolveNotes(g).length;
    const item = document.createElement('button'); item.type = 'button';
    item.className = 'gm-item' + (GM.selectedId === g.id ? ' selected' : '');
    item.dataset.graphId = g.id;
    item.title = g.name + '（双击打开）';
    const dot = document.createElement('span'); dot.className = 'gm-item-dot'; dot.innerHTML = graphIconSvg();
    const main = document.createElement('span'); main.className = 'gm-item-main';
    const name = document.createElement('span'); name.className = 'gm-item-name'; name.textContent = g.name;
    const sub = document.createElement('span'); sub.className = 'gm-item-sub';
    const scopeLabel = g.id === ALL_GRAPH_ID || g.scope !== 'pick' ? '全部笔记' : '所选笔记';
    sub.textContent = resolvedCount + ' 篇笔记 · ' + scopeLabel;
    main.append(name, sub); item.append(dot, main);
    if (g.id === curActive) { const cur = document.createElement('span'); cur.className = 'gm-item-cur'; cur.textContent = '当前'; item.appendChild(cur); }
    els.gmList.appendChild(item);
  }
}
function renderGmNotes() {
  if (!els.gmNotes || !GM.draft) return;
  const notes = Graphs.realNotes();
  const q = norm(GM.search);
  const filtered = notes.filter((n) => !q || norm(displayTitle(n)).includes(q));
  const picked = gmDraftPickedCount(GM.draft);
  if (els.gmPickedCount) els.gmPickedCount.textContent = '已选 ' + picked + ' / ' + notes.length;
  els.gmNotes.replaceChildren();
  if (!notes.length) {
    const empty = document.createElement('div'); empty.className = 'gm-notes-empty';
    empty.innerHTML = '<b>笔记库里还没有笔记</b><br>先写一篇笔记，再来挑选要放进关系图的内容';
    els.gmNotes.appendChild(empty); return;
  }
  if (!filtered.length) {
    const empty = document.createElement('div'); empty.className = 'gm-notes-empty';
    empty.innerHTML = '<b>没有匹配的笔记</b><br>换个关键词试试';
    els.gmNotes.appendChild(empty); return;
  }
  for (const n of filtered) {
    const title = displayTitle(n);
    const label = document.createElement('label'); label.className = 'gm-note';
    const cb = document.createElement('input'); cb.type = 'checkbox'; cb.checked = gmNoteSelected(title); cb.dataset.noteTitle = title;
    const span = document.createElement('span'); span.textContent = title;
    label.append(cb, span); els.gmNotes.appendChild(label);
  }
}
function renderGraphManager() {
  if (!GM.draft) return;
  const isDefault = GM.draft.id === ALL_GRAPH_ID, isNew = GM.mode === 'new';
  renderGmList();
  els.gmEditTitle.textContent = isNew ? '新建关系图' : (isDefault ? ALL_GRAPH_NAME : (cleanGraphName(GM.draft.name) || '未命名关系图'));
  const activeHere = !isNew && GM.draft.id === Graphs.activeId;
  const badgeBits = [];
  if (isDefault) badgeBits.push('默认'); else if (isNew) badgeBits.push('新增');
  if (activeHere) badgeBits.push('当前打开');
  els.gmEditBadge.textContent = badgeBits.join(' · ');
  els.gmEditBadge.classList.toggle('hide', !badgeBits.length);
  els.gmNameInput.value = isDefault ? ALL_GRAPH_NAME : (GM.draft.name || '');
  els.gmNameInput.disabled = isDefault || isNew === false && isDefault;
  els.gmNameInput.readOnly = isNew ? false : isDefault;
  els.gmNameInput.placeholder = isNew ? '给新关系图起个名字' : '给关系图起个名字';
  els.gmNameInput.classList.remove('invalid');
  if (GM.err) gmError(GM.err);
  const segBtns = $$('button', els.gmScopeSeg);
  segBtns.forEach((b) => { b.classList.toggle('active', b.dataset.scope === (isDefault ? 'all' : GM.draft.scope)); b.disabled = isDefault; });
  const showPick = !isDefault && GM.draft.scope === 'pick';
  els.gmPick.style.display = showPick ? 'flex' : 'none';
  if (showPick) {
    if (els.gmNoteSearch.value !== GM.search) els.gmNoteSearch.value = GM.search;
    renderGmNotes();
  }
  els.gmDeleteBtn.classList.toggle('hide', isDefault || isNew);
  els.gmDeleteBtn.classList.toggle('confirm', !!GM.confirmDelete);
  els.gmDeleteBtn.textContent = GM.confirmDelete ? '再点一次确认删除' : '删除关系图';
  els.gmSaveBtn.classList.toggle('hide', isDefault);
  els.gmSaveBtn.textContent = isNew ? '创建' : '保存';
  els.gmOpenBtn.textContent = isNew ? '创建并打开' : (activeHere ? '返回此图' : '打开此图');
  els.gmNoteSearch.placeholder = '搜索笔记…';
}
function gmLoadSelection() {
  resetGmConfirm(); gmError('');
  if (GM.mode === 'new') {
    GM.draft = { id: '', name: Graphs.uniqueName('新关系图'), scope: 'all', notes: [], reserved: false };
    GM.selectedId = '__new__'; GM.search = '';
  } else {
    const g = Graphs.byId(GM.selectedId) || Graphs.defaultGraph();
    GM.draft = draftFromGraph(g); GM.selectedId = g.id; GM.search = '';
  }
  renderGraphManager();
}
function openGraphManager() {
  if (!state.graphOpen) return;
  closeFmtPopovers(); hideGraphTip();
  GM.open = true; GM.mode = 'edit'; GM.selectedId = Graphs.activeId; GM.search = ''; GM.err = '';
  resetGmConfirm(); GM.draft = draftFromGraph(Graphs.current());
  document.body.classList.add('graph-manager-open');
  els.graphManager.classList.add('open'); els.graphManager.setAttribute('aria-hidden', 'false');
  renderGraphManager();
  setTimeout(() => { try { els.gmCloseBtn.focus(); } catch (e) { } }, 50);
}
function persistGmDraft(showFeedback) {
  if (!GM.draft) return null;
  if (GM.mode === 'edit' && GM.draft.id === ALL_GRAPH_ID) return Graphs.defaultGraph();
  const name = cleanGraphName(GM.draft.name);
  if (!name) { gmError('请输入关系图名称'); if (showFeedback) { try { els.gmNameInput.focus(); } catch (e) { } } return null; }
  gmError('');
  const data = { name, scope: GM.draft.scope === 'pick' ? 'pick' : 'all', notes: (GM.draft.notes || []).slice() };
  let saved = null, created = false;
  if (GM.mode === 'new') {
    saved = Graphs.add(data); created = true;
    GM.mode = 'edit'; GM.selectedId = saved.id; GM.draft = draftFromGraph(saved);
    if (showFeedback) showToast('已创建关系图「' + saved.name + '」', null, null, 2000);
  } else {
    saved = Graphs.update(GM.draft.id, data);
    if (!saved) return null;
    GM.draft = draftFromGraph(saved);
    if (showFeedback) showToast('已保存关系图「' + saved.name + '」', null, null, 1800);
  }
  if (state.graphOpen && saved && saved.id === Graphs.activeId) { rebuildGraph({ reset: false }); }
  renderGraphManager();
  return { graph: saved, created };
}
function gmOpenSelected() {
  if (!GM.draft) return;
  const hadActive = Graphs.activeId;
  let res = null;
  if (GM.mode === 'new' || GM.draft.id !== ALL_GRAPH_ID) res = persistGmDraft(false);
  else res = { graph: Graphs.defaultGraph(), created: false };
  if (!res || !res.graph) return;
  const g = res.graph;
  Graphs.setActive(g.id);
  closeGraphManager(true);
  G.built = false; G.nodes = []; G.edges = []; G.hover = -1; G.dragNode = -1; G.panning = false;
  requestAnimationFrame(() => { resizeGraphCanvas(); rebuildGraph({ reset: true }); });
  if (hadActive !== g.id) showToast('已切换到关系图「' + g.name + '」', null, null, 1800);
}
function gmDeleteSelected() {
  if (!GM.draft || GM.draft.id === ALL_GRAPH_ID || GM.mode === 'new') return;
  const id = GM.draft.id, name = GM.draft.name;
  const wasActive = Graphs.activeId === id;
  if (!Graphs.remove(id)) return;
  resetGmConfirm();
  GM.mode = 'edit'; GM.selectedId = ALL_GRAPH_ID; GM.draft = draftFromGraph(Graphs.defaultGraph());
  renderGraphManager();
  if (wasActive && state.graphOpen) {
    G.built = false; G.nodes = []; G.edges = [];
    requestAnimationFrame(() => { resizeGraphCanvas(); rebuildGraph({ reset: true }); });
  }
  showToast('已删除关系图「' + name + '」', null, null, 2200);
}
function closeGraphManager(force) {
  if (!GM.open) return;
  if (!force && GM.mode === 'edit' && GM.draft && GM.draft.id !== ALL_GRAPH_ID) {
    const name = cleanGraphName(GM.draft.name);
    if (name) {
      const data = { name, scope: GM.draft.scope === 'pick' ? 'pick' : 'all', notes: (GM.draft.notes || []).slice() };
      const saved = Graphs.update(GM.draft.id, data);
      if (saved && state.graphOpen && saved.id === Graphs.activeId) rebuildGraph({ reset: false });
    }
  }
  resetGmConfirm();
  GM.open = false; document.body.classList.remove('graph-manager-open');
  if (els.graphManager) { els.graphManager.classList.remove('open'); els.graphManager.setAttribute('aria-hidden', 'true'); }
}
function bindGraphManagerEvents() {
  if (!els.graphManager) return;
  els.gmBackdrop.addEventListener('click', () => closeGraphManager(false));
  els.gmCloseBtn.addEventListener('click', () => closeGraphManager(false));
  els.gmList.addEventListener('click', (e) => {
    const item = e.target.closest('.gm-item'); if (!item) return;
    const id = item.dataset.graphId; if (!id) return;
    if (GM.mode === 'edit' && GM.draft && GM.draft.id !== ALL_GRAPH_ID && GM.selectedId !== id) {
      const name = cleanGraphName(GM.draft.name);
      if (name) { const saved = Graphs.update(GM.draft.id, { name, scope: GM.draft.scope, notes: GM.draft.notes }); if (saved && saved.id === Graphs.activeId && state.graphOpen) rebuildGraph({ reset: false }); }
    }
    GM.mode = 'edit'; GM.selectedId = id; gmLoadSelection();
  });
  els.gmList.addEventListener('dblclick', (e) => {
    const item = e.target.closest('.gm-item'); if (!item) return;
    const id = item.dataset.graphId; if (!id) return;
    GM.mode = 'edit'; GM.selectedId = id; GM.draft = draftFromGraph(Graphs.byId(id) || Graphs.defaultGraph()); GM.err = '';
    gmOpenSelected();
  });
  els.gmNewBtn.addEventListener('click', () => { GM.mode = 'new'; GM.err = ''; gmLoadSelection(); setTimeout(() => { try { els.gmNameInput.focus({ preventScroll: true }); els.gmNameInput.select(); } catch (e) { } }, 30); });
  els.gmNameInput.addEventListener('input', () => { if (!GM.draft || GM.draft.id === ALL_GRAPH_ID) return; GM.draft.name = els.gmNameInput.value; if (GM.err) gmError(''); });
  els.gmNameInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); if (GM.mode === 'new') gmOpenSelected(); else persistGmDraft(true); } });
  els.gmScopeSeg.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-scope]'); if (!btn || btn.disabled || !GM.draft || GM.draft.id === ALL_GRAPH_ID) return;
    GM.draft.scope = btn.dataset.scope === 'pick' ? 'pick' : 'all';
    if (GM.draft.scope === 'pick' && !(GM.draft.notes || []).length) GM.draft.notes = Graphs.realNotes().map((n) => displayTitle(n));
    renderGraphManager();
  });
  els.gmNoteSearch.addEventListener('input', () => { GM.search = els.gmNoteSearch.value; renderGmNotes(); });
  els.gmSelectAll.addEventListener('click', () => {
    if (!GM.draft) return;
    const q = norm(GM.search), titles = Graphs.realNotes().filter((n) => !q || norm(displayTitle(n)).includes(q)).map((n) => displayTitle(n));
    for (const t of titles) gmToggleNote(t, true);
    renderGmNotes();
  });
  els.gmSelectNone.addEventListener('click', () => { if (!GM.draft) return; GM.draft.notes = []; renderGmNotes(); });
  els.gmNotes.addEventListener('change', (e) => {
    const cb = e.target.closest('input[type=checkbox]'); if (!cb || !GM.draft) return;
    gmToggleNote(cb.dataset.noteTitle || '', cb.checked);
    if (els.gmPickedCount) els.gmPickedCount.textContent = '已选 ' + gmDraftPickedCount(GM.draft) + ' / ' + Graphs.realNotes().length;
  });
  els.gmSaveBtn.addEventListener('click', () => { persistGmDraft(true); });
  els.gmOpenBtn.addEventListener('click', gmOpenSelected);
  els.gmDeleteBtn.addEventListener('click', () => {
    if (!GM.draft || GM.draft.id === ALL_GRAPH_ID || GM.mode === 'new') return;
    if (!GM.confirmDelete) {
      GM.confirmDelete = true; els.gmDeleteBtn.classList.add('confirm'); els.gmDeleteBtn.textContent = '再点一次确认删除';
      clearTimeout(GM.confirmTimer); GM.confirmTimer = setTimeout(() => { resetGmConfirm(); if (els.gmDeleteBtn) { els.gmDeleteBtn.classList.remove('confirm'); els.gmDeleteBtn.textContent = '删除关系图'; } }, 2600);
    } else gmDeleteSelected();
  });
  els.graphManager.addEventListener('pointerdown', (e) => { if (e.target === els.gmBackdrop) return; e.stopPropagation(); });
}

/* ---------------- Window & events ---------------- */
function updateMaxButton(maximized) {
  if (!els.winMax) return; const icoMax = $('.ico-max', els.winMax), icoRestore = $('.ico-restore', els.winMax);
  if (icoMax) icoMax.style.display = maximized ? 'none' : ''; if (icoRestore) icoRestore.style.display = maximized ? '' : 'none';
  els.winMax.title = maximized ? '还原' : '最大化'; els.winMax.setAttribute('aria-label', maximized ? '还原' : '最大化');
}
function bindGlobalEvents() {
  els.newNoteBtn.addEventListener('click', createNewNote); els.pinBtn.addEventListener('click', togglePin);
  els.vaultBtn.addEventListener('click', changeVault); els.chooseVaultBtn.addEventListener('click', chooseFromGate);
  els.noteList.addEventListener('click', (e) => {
    const del = e.target.closest('.note-del');
    if (del) { e.stopPropagation(); const item = del.closest('.note-item'); if (item) deleteNote(item.dataset.id); return; }
    const item = e.target.closest('.note-item'); if (item) openNote(item.dataset.id, { focus: true });
  });
  els.noteList.addEventListener('keydown', (e) => { if (e.key !== 'Enter' && e.key !== ' ') return; const item = e.target.closest('.note-item'); if (item && e.target === item) { e.preventDefault(); openNote(item.dataset.id, { focus: true }); } });
  els.backlinks.addEventListener('click', (e) => { const card = e.target.closest('.backlink-card'); if (card) openNote(card.dataset.noteId, { focus: false }); });
  els.titleInput.addEventListener('input', () => {
    const note = getActiveNote(); if (!note) return; note.title = els.titleInput.value; note.updatedAt = Date.now(); touchDraft(note);
    updateTopTitle(); scheduleListRefresh(); scheduleBacklinkRefresh(); scheduleOutlineRefresh(); schedulePersist();
  });
  els.titleInput.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === 'Escape') { e.preventDefault(); els.titleInput.blur(); } });
  els.titleInput.addEventListener('blur', () => { commitTitleRename(); });
  els.sourceBtn.addEventListener('click', () => toggleViewMode('raw'));
  if (els.readBtn) els.readBtn.addEventListener('click', () => toggleViewMode('read'));
  els.graphBtn.addEventListener('click', () => { if (state.graphOpen) closeGraph(); else openGraph(); });
  els.toastAction.addEventListener('click', () => { if (toastActionHandler) toastActionHandler(); });
  document.addEventListener('keydown', (e) => {
    if (!state.ready) return; const mod = e.ctrlKey || e.metaKey;
    if (state.vault && mod && !e.shiftKey && !e.altKey && (e.key === 'n' || e.key === 'N')) { e.preventDefault(); e.stopPropagation(); createNewNote(); return; }
    if (state.vault && mod && !e.shiftKey && !e.altKey && (e.key === 's' || e.key === 'S')) { e.preventDefault(); e.stopPropagation(); if (document.activeElement === els.titleInput) els.titleInput.blur(); persistNow(true); return; }
    if (e.key === 'Escape' && !e.isComposing) {
      if (GM.open) { e.preventDefault(); closeGraphManager(false); return; }
      if ((els.headingMenu && els.headingMenu.classList.contains('open')) || (els.tablePop && els.tablePop.classList.contains('open'))) { e.preventDefault(); closeFmtPopovers(); return; }
      if (state.graphOpen) { e.preventDefault(); closeGraph(); return; }
      if (state.outlineOpen && !state.outlinePinned) { e.preventDefault(); closeOutline(); return; }
      if (state.sidebarOpen && !state.sidebarPinned) { e.preventDefault(); closeSidebar(); return; }
      if (state.viewMode === 'read') { e.preventDefault(); applyViewMode('split', { focus: true }); return; }
    }
  }, true);
  const winClick = (btn, action) => { if (btn) btn.addEventListener('click', (e) => { e.stopPropagation(); Bridge.call('win', { action }); }); };
  winClick(els.winMin, 'min'); winClick(els.winMax, 'max'); winClick(els.winClose, 'close');
  if (els.dragZone) {
    els.dragZone.addEventListener('pointerdown', (e) => { if (e.button !== 0 || e.target.closest('button')) return; e.preventDefault(); Bridge.post({ cmd: 'win', action: 'drag' }); });
    els.dragZone.addEventListener('dblclick', (e) => { if (!e.target.closest('button')) Bridge.call('win', { action: 'max' }); });
  }
  window.addEventListener('resize', () => { updateEditorLayout(); if (state.graphOpen) resizeGraphCanvas(); });
  window.addEventListener('blur', () => { if (state.sidebarOpen && !state.sidebarPinned) { clearTimeout(sidebarCloseTimer); sidebarCloseTimer = setTimeout(() => { sidebarCloseTimer = null; if (!document.hasFocus()) closeSidebar(); }, 120); } });
}

/* ---------------- Boot ---------------- */
async function init() {
  const ids = ['topTitle', 'graphBtn', 'sourceBtn', 'readBtn', 'vaultBtn', 'winMin', 'winMax', 'winClose', 'dragZone', 'sidebar', 'pinBtn', 'newNoteBtn', 'noteCount', 'noteList', 'outlineSidebar', 'outlinePinBtn', 'outlineList', 'outlineCount', 'outlineFoot', 'outlineNoteTitle', 'main', 'paper', 'titleInput', 'sourceEditor', 'previewBody', 'backlinks', 'graphView', 'graphMeta', 'graphCurrentName', 'graphEmpty', 'graphEmptyTitle', 'graphEmptyHint', 'graphTip', 'graphManageBtn', 'graphCenterBtn', 'graphResetBtn', 'graphCanvas', 'graphManager', 'gmBackdrop', 'gmCloseBtn', 'gmList', 'gmCount', 'gmNewBtn', 'gmEditor', 'gmEditTitle', 'gmEditBadge', 'gmNameInput', 'gmErr', 'gmScopeSeg', 'gmPick', 'gmNoteSearch', 'gmSelectAll', 'gmSelectNone', 'gmPickedCount', 'gmNotes', 'gmDeleteBtn', 'gmSaveBtn', 'gmOpenBtn', 'fmtGroup', 'boldBtn', 'italicBtn', 'tableWrap', 'tableBtn', 'tablePop', 'tpColsMinus', 'tpColsPlus', 'tpColsVal', 'tpRowsMinus', 'tpRowsPlus', 'tpRowsVal', 'tpGrid', 'tpInsert', 'headingWrap', 'headingBtn', 'headingMenu', 'toast', 'toastText', 'toastAction', 'savedTag', 'vaultGate', 'chooseVaultBtn', 'vgWarn', 'sbFoot'];
  ids.forEach((id) => { els[id] = document.getElementById(id); });
  els.canvas = els.graphCanvas;
  Bridge.setup(); bindGlobalEvents(); bindSidebarHover(); bindOutlineEvents(); bindEditorEvents(); bindGraphEvents(); bindGraphManagerEvents(); bindFormatEvents();
  let res = null; try { res = await Bridge.call('load'); } catch (e) { res = null; }
  updateMaxButton(!!(res && res.maximized));
  applyVaultPayload(res, { focus: true });
  state.ready = true; document.body.classList.add('ready');
  if (window.ResizeObserver) new ResizeObserver(() => { updateEditorLayout(); }).observe(els.main);
  updateEditorLayout();
}
init();
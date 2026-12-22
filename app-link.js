// theo's day — app-link.js
// Two-way sync between devices. The full data lives in its own secret gist.
// Each sync compares three versions: this device, the gist, and what the two
// last agreed on (theosSyncBase). So no save function has to track changes.

const DATA_FILE = 'theos-day-data.json';
const LINK_EVERY_MS = 45000;

// never shared: the token, per-device settings, open/closed states
function isShared(k){
  return k.startsWith('theos') && !/^theos(Gist|Sync|DataGist|Notif|AimsOpen|Hobby|SketchesBackup|CookProgress|Wallpaper)/.test(k);
}

function readShared(){
  const out = {};
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (!isShared(k)) continue;
    const raw = localStorage.getItem(k);
    try { out[k] = /^[\[{]/.test(raw) ? JSON.parse(raw) : raw; }
    catch { out[k] = raw; }
  }
  return out;
}

function writeShared(data){
  Object.keys(readShared()).forEach(k => { if (!(k in data)) localStorage.removeItem(k); });
  Object.keys(data).forEach(k =>
    localStorage.setItem(k, typeof data[k] === 'string' ? data[k] : JSON.stringify(data[k])));
}

// ── MERGE ──
const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);

function same(a, b){
  if (a === b) return true;
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((x, i) => same(x, b[i]));
  if (isObj(a) && isObj(b)) {
    const ka = Object.keys(a);
    return ka.length === Object.keys(b).length && ka.every(k => k in b && same(a[k], b[k]));
  }
  return false;
}

// name each item in a list so the same one can be found on both sides
function identify(list){
  const seen = {}, out = new Map();
  for (const x of list) {
    let id;
    if (!isObj(x)) id = 'v:' + JSON.stringify(x);
    else id = x.id ?? x.text ?? x.title ?? x.name;
    if (id === undefined) return null;   // e.g. gym sets: no identity
    seen[id] = (seen[id] || 0) + 1;
    out.set(id + '#' + seen[id], x);
  }
  return out;
}

function merge3(base, mine, theirs){
  if (same(mine, theirs)) return mine;
  if (same(mine, base)) return theirs;
  if (same(theirs, base)) return mine;
  // one side deleted it, the other changed it: keep the change
  if (mine === undefined) return theirs;
  if (theirs === undefined) return mine;

  if (isObj(mine) && isObj(theirs)) {
    const b = isObj(base) ? base : {}, out = {};
    new Set([...Object.keys(mine), ...Object.keys(theirs)]).forEach(k => {
      const v = merge3(b[k], mine[k], theirs[k]);
      if (v !== undefined) out[k] = v;
    });
    return out;
  }
  if (Array.isArray(mine) && Array.isArray(theirs)) {
    const m = identify(mine), t = identify(theirs), b = identify(Array.isArray(base) ? base : []) || new Map();
    if (!m || !t) return mine;
    const out = [];
    new Set([...m.keys(), ...t.keys()]).forEach(id => {
      const v = merge3(b.get(id), m.get(id), t.get(id));
      if (v !== undefined) out.push(v);
    });
    return out;
  }
  return mine;   // both changed the same single value: this device wins
}

// ── GITHUB ──
async function gh(path, opts){
  const resp = await fetch('https://api.github.com' + path, Object.assign({
    cache: 'no-store',
    headers: {
      'Authorization': 'Bearer ' + getSyncCfg().token,
      'Accept': 'application/vnd.github+json'
    }
  }, opts));
  if (resp.status === 401) throw new Error('GitHub rejected the token');
  if (!resp.ok) throw new Error('GitHub returned ' + resp.status);
  return resp.json();
}

async function readRemote(id){
  const gist = await gh('/gists/' + id);
  const f = gist.files[DATA_FILE];
  if (!f) throw new Error('the sync file is missing');
  const text = f.truncated ? await (await fetch(f.raw_url, { cache: 'no-store' })).text() : f.content;
  return JSON.parse(text);
}

function dataFile(data, seen){
  const writeId = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  const doc = { v: 1, writeId, seen: (seen || []).concat(writeId).slice(-200), data };
  return { writeId, files: { [DATA_FILE]: { content: JSON.stringify(doc) } } };
}

// ── SYNC ──
function dataGistId(){ return localStorage.getItem('theosDataGistId') || ''; }
function isLinked(){ return !!(dataGistId() && getSyncCfg().token); }
function loadBase(){
  try { return JSON.parse(localStorage.getItem('theosSyncBase') || 'null'); } catch { return null; }
}
function saveBase(writeId, data){
  localStorage.setItem('theosSyncBase', JSON.stringify({ writeId, data }));
}

// don't redraw the screen out from under something half typed
function midTyping(){
  const a = document.activeElement;
  if (a && (a.isContentEditable || /^(TEXTAREA|SELECT)$/.test(a.tagName) ||
      (a.tagName === 'INPUT' && !/^(checkbox|radio|button|file)$/.test(a.type)))) return true;
  return [...document.querySelectorAll('.panel.active textarea, .panel.active input[type="text"], .rv-sheet textarea')]
    .some(el => el.value !== el.defaultValue && el.value.trim() !== '');
}

function refreshScreens(){
  renderToday();
  renderTodayAims();
  const open = document.querySelector('.panel.active');
  const name = open ? open.id.replace('panel-', '') : 'today';
  if (name === 'month') renderCalendar();
  if (name === 'hobbies') renderHobbies();
  if (name === 'gym') renderGym();
  if (name === 'resolutions') renderGoals('year');
}

function setLinkStatus(msg, cls){
  const el = document.getElementById('linkStatus');
  if (!el) return;
  el.textContent = msg;
  el.className = 'sync-status' + (cls ? ' ' + cls : '');
}

let linkBusy = false, linkAgain = false;

async function syncDevices(){
  if (!isLinked()) return;
  if (linkBusy) { linkAgain = true; return; }
  linkBusy = true;
  try {
    const id = dataGistId();
    const remote = await readRemote(id);
    const base = loadBase();
    if (!base || midTyping()) return;   // try again on the next round

    // if the other device wrote over our last save, merge without deleting anything
    const agreed = (remote.seen || []).includes(base.writeId) ? base.data : {};
    const mine = readShared();
    const merged = merge3(agreed, mine, remote.data);
    const incoming = !same(merged, mine);
    if (incoming) { writeShared(merged); refreshScreens(); }

    let writeId = remote.writeId;
    if (!same(merged, remote.data)) {
      const out = dataFile(merged, remote.seen);
      await gh('/gists/' + id, { method: 'PATCH', body: JSON.stringify({ files: out.files }) });
      writeId = out.writeId;
    }
    saveBase(writeId, merged);
    setLinkStatus('Linked — synced ' + new Date().toLocaleTimeString(), 'ok');
    // keep the widget and notifications up to date
    pushSnapshot().catch(() => {});
  } catch (err) {
    setLinkStatus('Not synced — ' + err.message, 'err');
  } finally {
    linkBusy = false;
    if (linkAgain) { linkAgain = false; queueSync(); }
  }
}

// ── LINKING A DEVICE ──
function hasOwnData(){
  const d = readShared();
  return Object.values(d.theosDayData || {}).some(x => (x.tasks || []).length || (x.habits || []).length) ||
    Object.keys(d.theosGymLog || {}).length > 0 || (d.theosBooks || []).length > 0;
}

async function linkDevice(){
  const token = document.getElementById('gistToken').value.trim() || getSyncCfg().token;
  if (!token) return setLinkStatus('Paste a GitHub token into the box below first', 'err');
  localStorage.setItem('theosGistToken', token);
  setLinkStatus('Looking for your data…');
  try {
    const gists = await gh('/gists?per_page=100');
    const data = gists.find(g => g.files[DATA_FILE]);
    const widget = gists.find(g => g.files[GIST_FILE]);
    if (widget && !localStorage.getItem('theosGistId')) {
      localStorage.setItem('theosGistId', widget.id);
      localStorage.setItem('theosGistOwner', widget.owner ? widget.owner.login : '');
    }

    if (data) {
      const remote = await readRemote(data.id);
      if (hasOwnData() && !confirm("Replace what's on this device with your synced data? A backup of this device downloads first.")) {
        return setLinkStatus('Cancelled');
      }
      if (hasOwnData()) exportBackup();
      writeShared(remote.data);
      localStorage.setItem('theosDataGistId', data.id);
      saveBase(remote.writeId, remote.data);
      setLinkStatus('Linked — reloading…', 'ok');
      setTimeout(() => location.reload(), 900);
      return;
    }

    // first device: only one that actually holds your data may start the file
    if (!hasOwnData()) return setLinkStatus('Link your phone first — this device has no data yet', 'err');
    const mine = readShared();
    const out = dataFile(mine);
    const made = await gh('/gists', {
      method: 'POST',
      body: JSON.stringify({ description: "theo's day — synced data", public: false, files: out.files })
    });
    localStorage.setItem('theosDataGistId', made.id);
    saveBase(out.writeId, mine);
    renderLinkState();
    setLinkStatus('Linked. Now link your computer.', 'ok');
  } catch (err) {
    setLinkStatus('Could not link — ' + err.message, 'err');
  }
}

function unlinkDevice(){
  if (!confirm('Stop syncing this device? Your data stays on it.')) return;
  localStorage.removeItem('theosDataGistId');
  localStorage.removeItem('theosSyncBase');
  renderLinkState();
}

function renderLinkState(){
  const on = isLinked();
  const btn = document.getElementById('linkBtn');
  const off = document.getElementById('unlinkBtn');
  const nudge = document.getElementById('linkNudge');
  if (btn) btn.style.display = on ? 'none' : '';
  if (off) off.style.display = on ? '' : 'none';
  if (nudge) nudge.classList.toggle('show', !on && !hasOwnData());
  setLinkStatus(on ? 'Linked' : 'Not linked', on ? 'ok' : '');
}

function startDeviceSync(){
  renderLinkState();
  const wake = () => {
    // a tab left open overnight would otherwise keep writing to yesterday
    if (getTodayKey() !== todayKey && !midTyping()) return location.reload();
    syncDevices();
  };
  document.addEventListener('visibilitychange', wake);
  window.addEventListener('focus', wake);
  window.addEventListener('online', wake);
  setInterval(() => { if (!document.hidden) wake(); }, LINK_EVERY_MS);
  syncDevices();
}

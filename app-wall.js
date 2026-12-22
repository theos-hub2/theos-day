// theo's day — app-wall.js
// Background photos. They live in this device's IndexedDB: too big for
// localStorage or the sync gist, and a phone and a computer want different
// shapes anyway. theosWallpaper holds the chosen photo's id, or nothing for the
// built-in dusk scene. It is excluded from sync (see isShared in app-link.js).

const WALL_KEY = 'theosWallpaper';
const WALL_MAX = 2400;   // longest side, in pixels
let wallUrls = [];       // thumbnails currently on screen

function wallDb(mode, run){
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('theosWall', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('photos', { keyPath: 'id' });
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result, tx = db.transaction('photos', mode);
      const req = run(tx.objectStore('photos'));
      tx.oncomplete = () => { db.close(); resolve(req.result); };
      tx.onerror = tx.onabort = () => { db.close(); reject(tx.error); };
    };
  });
}

function wallToBlob(canvas){
  return new Promise((res, rej) => canvas.toBlob(b => b ? res(b) : rej(new Error('could not save')), 'image/jpeg', 0.84));
}

// Shrinks the photo (which also drops its location data) and measures how
// bright it is, so pale photos get dimmed enough for the text to stay readable.
async function prepareWall(file){
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const draw = max => {
      const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(img.naturalWidth * k));
      c.height = Math.max(1, Math.round(img.naturalHeight * k));
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      return c;
    };
    const small = draw(360);
    const px = small.getContext('2d').getImageData(0, 0, small.width, small.height).data;
    let sum = 0;
    for (let i = 0; i < px.length; i += 4) sum += 0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2];
    const light = sum / (px.length / 4) / 255;
    return {
      id: 'w' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7),
      photo: await wallToBlob(draw(WALL_MAX)),
      thumb: await wallToBlob(small),
      dim: Math.min(0.62, 0.16 + light * 0.55)
    };
  } finally { URL.revokeObjectURL(url); }
}

let wallShown = null;
async function applyWall(){
  const wall = document.querySelector('.wall');
  const id = localStorage.getItem(WALL_KEY);
  let p = null;
  if (id) p = await wallDb('readonly', s => s.get(id)).catch(() => null);
  if (localStorage.getItem(WALL_KEY) !== id) return;   // changed while loading
  const old = wallShown;
  wallShown = p ? URL.createObjectURL(p.photo) : null;
  wall.style.backgroundImage = p ? `url("${wallShown}")` : '';
  wall.style.backgroundPosition = p ? '50% 50%' : '';
  wall.style.setProperty('--dim', p ? p.dim : '');
  if (old) URL.revokeObjectURL(old);
}

function setWallStatus(msg, cls){
  const el = document.getElementById('wallStatus');
  if (!el) return;
  el.textContent = msg;
  el.className = 'sync-status' + (cls ? ' ' + cls : '');
}

async function renderWalls(){
  const box = document.getElementById('wallGrid');
  if (!box) return;
  const list = await wallDb('readonly', s => s.getAll()).catch(() => []);
  const cur = list.some(p => p.id === localStorage.getItem(WALL_KEY)) ? localStorage.getItem(WALL_KEY) : '';
  wallUrls.forEach(u => URL.revokeObjectURL(u));
  wallUrls = list.map(p => URL.createObjectURL(p.thumb));
  const tile = (id, url, label) => `<div class="wall-cell">
      <button class="wall-tile${cur === id ? ' on' : ''}" style="background-image:url('${url}')" onclick="pickWall('${id}')" aria-label="${label}" aria-pressed="${cur === id}"></button>
      ${id && cur === id ? `<button class="wall-del" onclick="removeWall('${id}')" aria-label="Remove this photo">✕</button>` : ''}
    </div>`;
  box.innerHTML = tile('', './wallpaper.jpg', 'Dusk') +
    list.map((p, i) => tile(p.id, wallUrls[i], 'Photo ' + (i + 1))).join('') +
    `<button class="wall-tile wall-add" onclick="document.getElementById('wallFile').click()" aria-label="Add photos">+</button>`;
}

function pickWall(id){
  if (id) localStorage.setItem(WALL_KEY, id); else localStorage.removeItem(WALL_KEY);
  setWallStatus('');
  applyWall();
  return renderWalls();
}

async function addWalls(event){
  const files = [...event.target.files];
  event.target.value = '';
  if (!files.length) return;
  let last = null, failed = 0;
  for (let i = 0; i < files.length; i++) {
    setWallStatus(files.length > 1 ? `Adding ${i + 1} of ${files.length}…` : 'Adding…');
    try {
      const p = await prepareWall(files[i]);
      await wallDb('readwrite', s => s.put(p));
      last = p.id;
    } catch { failed++; }
  }
  if (last) {
    await pickWall(last);
    // ask the browser not to clear this under storage pressure
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  }
  if (failed) setWallStatus(`Couldn't add ${failed === 1 ? 'one photo' : failed + ' photos'}. Try a JPEG or PNG.`, 'err');
}

async function removeWall(id){
  if (!confirm('Remove this photo from your backgrounds?')) return;
  await wallDb('readwrite', s => s.delete(id));
  await pickWall('');
}

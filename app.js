import { initializeApp } from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-app.js';
import {
  initializeFirestore, persistentLocalCache, persistentMultipleTabManager, memoryLocalCache,
  doc, collection, onSnapshot, setDoc, updateDoc, deleteDoc, getDoc, writeBatch,
} from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js';
import { firebaseConfig } from './firebase-config.js';

/* ============ 小道具 ============ */
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const app = $('#app');

const COLORS = ['#ff8fa3', '#7cc0f0', '#7fd3b2', '#ffc15e', '#b9a0f0', '#ff9f7a', '#6fcfd0', '#f59ad2'];
const OLD_COLORS = ['#d6331f', '#1f5fa8', '#2f8a4c', '#c98a0b', '#8a3fa0', '#e0662a', '#167a7a', '#b0306a'];
const PRESETS = ['ごはん部門', '景色部門', 'いきもの部門', 'かわいい部門', 'へんなもの部門', 'ふたり部門', '看板部門', '空部門', '甘いもの部門', 'ちいさいもの部門'];
const DEFAULT_TITLE = '今俺たちを幸せにしてくれるもの選手権';

function todayStr() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
// 日本語の見出しを文節っぽい所でだけ折り返す（「を」「に」「の」などのあと）
function phrases(s) {
  return String(s).split(/(?<=[をにのはがとでへや、。！？!?・])/).filter(Boolean)
    .map(p => `<span class="ph">${esc(p)}</span>`).join('');
}
function fmtDate(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || '');
  if (!m) return '';
  const d = new Date(+m[1], +m[2] - 1, +m[3]);
  return `${+m[1]}年${+m[2]}月${+m[3]}日（${'日月火水木金土'[d.getDay()]}）`;
}
// 大会の ID：リンクを知っている人だけが入れるように、推測できない長さにする
function roomKey() {
  const a = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  return [...crypto.getRandomValues(new Uint8Array(22))].map(x => a[x % a.length]).join('');
}
const lsGet = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch (e) { return d; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* なくても動く */ } };

/* ============ Firebase ============ */
const fb = initializeApp(firebaseConfig);
let db;
try {
  db = initializeFirestore(fb, {
    ignoreUndefinedProperties: true,
    localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }),
  });
} catch (e) {
  db = initializeFirestore(fb, { ignoreUndefinedProperties: true, localCache: memoryLocalCache() });
}

let roomId = null;
let meta = null;
let divDocs = new Map();
let entryDocs = new Map();
let loaded = {};
let pending = { div: false, ent: false };
let unsub = [];
let S = null;
const thumbs = new Map();
const fulls = new Map();

const rdoc = (...p) => doc(db, 'rooms', roomId, ...p);
const rcol = name => collection(db, 'rooms', roomId, name);
const fail = e => { console.error(e); toast('保存できませんでした（' + (e.code || e.message) + '）', 4000); };
// オフラインでも手元にはすぐ反映されるので、送信の完了は待たない
const send = p => { p.catch(fail); };

function listen() {
  unsub.forEach(f => f());
  meta = null; divDocs = new Map(); entryDocs = new Map();
  loaded = {}; pending = { div: false, ent: false };
  lastSig = '';
  unsub = [
    onSnapshot(doc(db, 'rooms', roomId), s => {
      if (!s.exists() && s.metadata.fromCache) return;
      meta = s.exists() ? s.data() : null;
      loaded.meta = true;
      if (meta) rememberRoom();
      schedule();
    }, onErr),
    onSnapshot(rcol('divisions'), { includeMetadataChanges: true }, s => {
      divDocs = new Map(s.docs.map(d => [d.id, d.data()]));
      pending.div = s.metadata.hasPendingWrites;
      loaded.div = true;
      schedule();
    }, onErr),
    onSnapshot(rcol('entries'), { includeMetadataChanges: true }, s => {
      entryDocs = new Map(s.docs.map(d => [d.id, d.data()]));
      for (const v of entryDocs.values()) if (v.photo && v.t) thumbs.set(v.photo, v.t);
      pending.ent = s.metadata.hasPendingWrites;
      loaded.ent = true;
      schedule();
    }, onErr),
  ];
}
function onErr(e) {
  console.error(e);
  app.innerHTML = `<main class="wrap center"><div class="empty"><div class="empty-art">🌀</div><p><b>つながりませんでした</b></p><p>${esc(e.code || e.message)}</p><button class="btn primary" onclick="location.reload()">もう一度</button></div></main>`;
}

let queued = false;
function schedule() {
  if (queued) return;
  queued = true;
  requestAnimationFrame(() => {
    queued = false;
    if (!loaded.meta || !loaded.div || !loaded.ent) return;
    if (!meta) return renderMissing();
    build();
    render();
  });
}

function build() {
  const ents = [...entryDocs]
    .map(([id, v]) => ({ id, div: v.div, photo: v.photo, caption: v.caption || '', at: v.at || 0 }))
    .sort((a, b) => a.at - b.at);
  const divs = [...divDocs].filter(([id]) => id !== 'grand')
    .map(([id, v]) => ({ id, name: v.name, color: COLORS.includes(v.color) ? v.color : COLORS[OLD_COLORS.indexOf(v.color)] || COLORS[0], order: v.order || 0, bracket: v.bracket || null, entries: ents.filter(e => e.div === id) }))
    .sort((a, b) => a.order - b.order);
  const g = divDocs.get('grand');
  S = {
    title: meta.title || DEFAULT_TITLE,
    edition: meta.edition || 1,
    date: meta.date || todayStr(),
    divisions: divs,
    grand: g ? { id: 'grand', name: '総合優勝決定戦', color: '#ffc15e', entries: g.entries || [], bracket: g.bracket || null } : null,
  };
}

function rememberRoom() {
  const list = lsGet('rooms', []).filter(r => r.id !== roomId);
  list.unshift({ id: roomId, title: meta.title || DEFAULT_TITLE, edition: meta.edition || 1, date: meta.date || '' });
  lsSet('rooms', list.slice(0, 20));
  lsSet('room', roomId);
}

function openRoom(id, push = true) {
  roomId = id;
  const u = new URL(location.href);
  u.searchParams.set('r', id);
  if (push) u.hash = '#/';
  history[push ? 'pushState' : 'replaceState'](null, '', u);
  view.tab = null;
  app.innerHTML = '<main class="wrap center"><div class="loading">読み込み中…</div></main>';
  listen();
}

function createRoom(edition = 1) {
  const id = roomKey();
  send(setDoc(doc(db, 'rooms', id), { title: DEFAULT_TITLE, edition, date: todayStr(), createdAt: Date.now() }));
  openRoom(id);
  return id;
}

/* ============ 写真 ============ */
const thumb = id => thumbs.get(id) || '';
async function fullUrl(id) {
  if (!fulls.has(id)) {
    try {
      const s = await getDoc(rdoc('photos', id));
      if (s.exists()) fulls.set(id, s.data().d);
    } catch (e) { console.error(e); }
  }
  return fulls.get(id) || thumb(id);
}
function photoInUse(pid) {
  return [...entryDocs.values()].some(v => v.photo === pid);
}

async function decode(blob) {
  const url = URL.createObjectURL(blob);
  const img = new Image();
  img.src = url;
  try { await img.decode(); } catch (e) { URL.revokeObjectURL(url); throw e; }
  return { img, url };
}
function shrink(img, max, q) {
  const w = img.naturalWidth, h = img.naturalHeight;
  const s = Math.min(1, max / Math.max(w, h));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w * s));
  c.height = Math.max(1, Math.round(h * s));
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', q);
}
async function processImage(blob) {
  const { img, url } = await decode(blob);
  try {
    // Firestore の 1 件は 1MB まで。収まるまで小さくする
    let max = 1280, q = 0.8, full;
    do {
      full = shrink(img, max, q);
      max = Math.round(max * 0.82);
      q = Math.max(0.5, q - 0.08);
    } while (full.length > 880000 && max > 300);
    return { full, small: shrink(img, 360, 0.72) };
  } finally {
    URL.revokeObjectURL(url);
  }
}

let pendingDiv = null;
function pick(divId, mode) {
  pendingDiv = divId;
  const inp = $(mode === 'album' ? '#album' : '#cam');
  inp.value = '';
  inp.click();
}
$('#cam').addEventListener('change', e => handleFiles([...e.target.files]));
$('#album').addEventListener('change', e => handleFiles([...e.target.files]));

function writePhoto(divId, blobData, caption = '', at = Date.now(), ids = {}) {
  const pid = ids.photo || uid(), eid = ids.entry || uid();
  const b = writeBatch(db);
  b.set(rdoc('photos', pid), { d: blobData.full, at });
  const entry = { div: divId, photo: pid, caption, at, t: blobData.small };
  b.set(rdoc('entries', eid), entry);
  send(b.commit());
  entryDocs.set(eid, entry);
  thumbs.set(pid, blobData.small);
  fulls.set(pid, blobData.full);
  return eid;
}

async function handleFiles(files) {
  const divId = pendingDiv;
  if (!files.length || !getDiv(divId)) return;
  const t = toast(files.length > 1 ? `${files.length}枚を取り込み中…` : '取り込み中…', 0);
  const added = [];
  for (const f of files) {
    try {
      added.push(writePhoto(divId, await processImage(f)));
    } catch (err) {
      console.error('取り込み失敗', err && (err.message || err.name || err));
    }
  }
  lsSet('lastDiv', divId);
  build();
  render();
  t.close();
  if (added.length) captionSheet(divId, added);
  else toast('写真を読み込めませんでした');
}

/* ============ トーナメントの計算 ============ */
function shuffle(a) {
  a = a.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
function seedOrder(n) {
  let o = [1];
  while (o.length < n) {
    const m = o.length * 2 + 1;
    o = o.flatMap(x => [x, m - x]);
  }
  return o;
}
function makeBracket(entries) {
  const ids = shuffle(entries.map(e => e.id));
  let size = 2;
  while (size < ids.length) size *= 2;
  // シードの並びに入れて、不戦勝（空き）が上位シードに散らばるようにする
  return { slots: seedOrder(size).map(s => ids[s - 1] || null), w: {}, notes: {}, at: Date.now() };
}
const roundsOf = b => Math.log2(b.slots.length);
function sides(b, r, i) {
  if (r === 0) return [b.slots[2 * i], b.slots[2 * i + 1]];
  return [winner(b, r - 1, 2 * i), winner(b, r - 1, 2 * i + 1)];
}
function winner(b, r, i) {
  const [x, y] = sides(b, r, i);
  if (r === 0) {
    if (x && !y) return x;
    if (y && !x) return y;
  }
  if (!x || !y) return null;
  const w = b.w[r + '-' + i];
  return w === x || w === y ? w : null;
}
const isBye = (b, r, i) => r === 0 && (!b.slots[2 * i] || !b.slots[2 * i + 1]);
const champion = b => (b ? winner(b, roundsOf(b) - 1, 0) : null);

function tidy(b) {
  // 前の試合を変えたら、もう成り立たない先の結果を消す
  const R = roundsOf(b);
  for (let r = 0; r < R; r++) {
    for (let i = 0; i < b.slots.length >> (r + 1); i++) {
      const k = r + '-' + i;
      if (b.w[k] && winner(b, r, i) !== b.w[k]) { delete b.w[k]; delete b.notes[k]; }
    }
  }
}
function progress(b) {
  let done = 0, total = 0;
  const R = roundsOf(b);
  for (let r = 0; r < R; r++) {
    for (let i = 0; i < b.slots.length >> (r + 1); i++) {
      if (isBye(b, r, i)) continue;
      total++;
      if (winner(b, r, i)) done++;
    }
  }
  return { done, total };
}
function nextMatch(b) {
  const R = roundsOf(b);
  for (let r = 0; r < R; r++) {
    for (let i = 0; i < b.slots.length >> (r + 1); i++) {
      const [x, y] = sides(b, r, i);
      if (x && y && !winner(b, r, i)) return [r, i];
    }
  }
  return null;
}
function roundName(r, R) {
  const k = R - 1 - r;
  return k === 0 ? '決勝' : k === 1 ? '準決勝' : k === 2 ? '準々決勝' : `${r + 1}回戦`;
}

/* ============ 部門 ============ */
function getDiv(id) {
  if (!S) return null;
  if (id === 'grand') {
    if (!S.grand) S.grand = { id: 'grand', name: '総合優勝決定戦', color: '#ffc15e', entries: [], bracket: null };
    return S.grand;
  }
  return S.divisions.find(d => d.id === id);
}
const entryOf = (d, id) => d.entries.find(e => e.id === id);
function grandCandidates() {
  const out = [];
  for (const d of S.divisions) {
    const c = champion(d.bracket);
    const e = c && entryOf(d, c);
    if (e) out.push({ id: 'g-' + d.id, photo: e.photo, caption: e.caption, from: d.name });
  }
  return out;
}
function grandStale() {
  const g = S.grand;
  if (!g || !g.bracket) return false;
  const key = a => a.map(e => e.id + ':' + e.photo).sort().join('|');
  return key(g.entries) !== key(grandCandidates());
}
function divStatus(d) {
  if (!d.bracket) return { label: d.entries.length ? 'エントリー受付中' : 'まだ写真なし', cls: 'open' };
  const c = champion(d.bracket);
  if (c) return { label: '優勝決定！', cls: 'done', champ: entryOf(d, c) };
  const p = progress(d.bracket);
  return { label: `試合中 ${p.done}/${p.total}`, cls: 'live' };
}
function notInBracket(d) {
  if (!d.bracket) return [];
  return d.entries.filter(e => !d.bracket.slots.includes(e.id));
}
function saveBracket(d, bracket) {
  d.bracket = bracket;
  if (d.id === 'grand') {
    send(setDoc(rdoc('divisions', 'grand'), { name: d.name, color: d.color, order: 1e9, entries: d.entries, bracket }));
  } else {
    send(updateDoc(rdoc('divisions', d.id), { bracket }));
  }
}

/* ============ 描画 ============ */
const view = { tab: null };
let lastKey = '', lastSig = '';
function route() {
  const m = /^#\/d\/([^/?]+)/.exec(location.hash);
  return m ? { name: 'div', id: decodeURIComponent(m[1]) } : { name: 'home' };
}

function render(force) {
  if (!S) return;
  const r = route();
  let d = null;
  if (r.name === 'div') {
    d = getDiv(r.id);
    if (!d) { location.hash = '#/'; return; }
    if (!view.tab) view.tab = d.bracket ? 'bracket' : 'entries';
  }
  const key = location.hash + '|' + view.tab;
  const sig = JSON.stringify(S) + (pending.div || pending.ent) + thumbs.size;
  if (!force && key === lastKey && sig === lastSig) return;
  const same = key === lastKey;
  const sc = $('.bracket-scroll');
  const keepX = same && sc ? sc.scrollLeft : null;
  lastKey = key;
  lastSig = sig;
  if (!same) {
    // 画面が変わった最初の一回だけ動きをつける（同期のたびに揺れないように）
    app.classList.add('anim');
    clearTimeout(render.t);
    render.t = setTimeout(() => app.classList.remove('anim'), 900);
  }
  if (d) renderDiv(d, keepX); else renderHome();
}

function syncPill() {
  return pending.div || pending.ent
    ? '<span class="sync wait"><i></i>送信待ち</span>'
    : '<button class="sync" data-act="share">☁︎ ふたりで共有中</button>';
}

function renderHome() {
  const champs = grandCandidates();
  const g = S.grand;
  let grand = '';
  if (champs.length >= 2) {
    const c = g && g.bracket && champion(g.bracket);
    const ce = c && entryOf(g, c);
    grand = `
      <a class="grand-card" href="#/d/grand">
        <div class="gc-kicker">GRAND FINAL</div>
        <div class="gc-name">総合優勝決定戦</div>
        <div class="gc-thumbs">${(ce ? [ce] : champs).map(e => `<img src="${thumb(e.photo)}" alt="">`).join('')}</div>
        <div class="gc-sub">${ce ? `👑 ${esc(ce.from)}代表が総合優勝！` : `${champs.length}部門の優勝者で頂点を決める`}</div>
      </a>`;
  } else if (S.divisions.length >= 2) {
    grand = `<p class="hint">2つ以上の部門で優勝が決まると、<b>総合優勝決定戦</b>がひらきます。</p>`;
  }

  app.innerHTML = `
    <header class="poster">
      <div class="deco" aria-hidden="true"><span>♡</span><span>✦</span><span>♡</span><span>✦</span></div>
      <button class="edition" data-act="settings" aria-label="大会の設定">第<b>${esc(S.edition)}</b>回</button>
      <h1 class="title" data-act="settings">${phrases(S.title)}</h1>
      <div class="meta"><span>${esc(fmtDate(S.date))}</span><span class="live"><i></i>開催中</span></div>
      <div class="sync-row">${syncPill()}</div>
    </header>
    <main class="wrap home">
      ${S.divisions.length ? '' : howto()}
      <div class="sec-head"><h2>部門</h2><span>${S.divisions.length}部門・${S.divisions.reduce((n, d) => n + d.entries.length, 0)}枚</span></div>
      <div class="divs">
        ${S.divisions.map(divCard).join('')}
        <button class="add-div" data-act="add-div"><span>＋</span>部門をつくる</button>
      </div>
      ${grand}
      <div class="foot">
        <button class="link" data-act="share">💌 相手を招待する</button>
        <button class="link" data-act="settings">⚙ 大会の設定</button>
      </div>
    </main>
    ${S.divisions.length ? `<div class="fab-bar"><button class="fab" data-act="shoot">📷<span>撮ってエントリー</span></button></div>` : ''}`;
}

function howto() {
  return `
    <section class="howto">
      <h2>あそびかた</h2>
      <ol>
        <li><b>相手を招待する</b><span>リンクかQRを送ると、ふたりのスマホで同じ大会になる</span><button class="btn sm primary" data-act="share">💌 招待する</button></li>
        <li><b>部門をつくる</b><span>「ごはん部門」「景色部門」…ふたりで好きに決めよう</span></li>
        <li><b>歩きながら撮る</b><span>「これ幸せ！」と思ったら撮って、部門にエントリー</span></li>
        <li><b>あとでトーナメント</b><span>抽選して1対1で対決。勝ち負けはふたりで話して決める</span></li>
      </ol>
    </section>`;
}

function divCard(d) {
  const st = divStatus(d);
  const ph = st.champ ? [st.champ] : d.entries.slice(-3).reverse();
  return `
    <a class="div-card" href="#/d/${encodeURIComponent(d.id)}" style="--c:${d.color}">
      <div class="stack ${st.champ ? 'champ' : ''}">
        ${ph.length ? ph.map((e, i) => `<img src="${thumb(e.photo)}" style="--i:${i}" alt="">`).join('') : '<div class="ph-empty">📷</div>'}
        ${st.champ ? '<span class="crown">👑</span>' : ''}
      </div>
      <div class="dc-body">
        <div class="dc-name">${esc(d.name)}</div>
        <div class="dc-sub">${d.entries.length}枚エントリー${st.champ && st.champ.caption ? `・優勝「${esc(st.champ.caption)}」` : ''}</div>
        <span class="badge ${st.cls}">${st.label}</span>
      </div>
      <span class="chev">›</span>
    </a>`;
}

function renderDiv(d, keepX) {
  const isG = d.id === 'grand';
  const tab = view.tab;
  const count = isG ? (d.bracket ? d.entries : grandCandidates()).length : d.entries.length;
  app.innerHTML = `
    <header class="div-head ${isG ? 'is-grand' : ''}" style="--c:${d.color}">
      <div class="dh-top">
        <a class="back" href="#/">‹ 一覧</a>
        ${isG ? '' : '<button class="icon-btn" data-act="div-menu" aria-label="部門の設定">⋯</button>'}
      </div>
      <h1>${esc(d.name)}</h1>
      <nav class="tabs">
        <button class="${tab === 'entries' ? 'on' : ''}" data-act="tab" data-tab="entries">${isG ? '出場者' : 'エントリー'}<b>${count}</b></button>
        <button class="${tab === 'bracket' ? 'on' : ''}" data-act="tab" data-tab="bracket">トーナメント${d.bracket && !champion(d.bracket) ? '<i class="dot"></i>' : ''}</button>
      </nav>
    </header>
    <main class="wrap">${tab === 'entries' ? entriesView(d) : bracketView(d)}</main>
    ${!isG && tab === 'entries' ? `
      <div class="fab-bar two">
        <button class="fab" data-act="shoot-cam">📷<span>撮る</span></button>
        <button class="fab sub" data-act="shoot-album">🖼<span>アルバムから</span></button>
      </div>` : ''}`;
  const sc = $('.bracket-scroll');
  if (!sc) return;
  sc.style.scrollBehavior = 'auto';
  if (keepX != null) {
    sc.scrollLeft = keepX;
  } else {
    const nm = d.bracket && nextMatch(d.bracket);
    const el = nm && $(`[data-r="${nm[0]}"][data-i="${nm[1]}"]`, sc);
    if (el) sc.scrollLeft = Math.max(0, el.closest('.round').offsetLeft - 16);
  }
  sc.style.scrollBehavior = '';
}

function entriesView(d) {
  if (d.id === 'grand') {
    const list = d.bracket ? d.entries : grandCandidates();
    return `
      <p class="lead">各部門の優勝者が出場します。</p>
      <div class="grid">${list.map((e, i) => polaroid(e, i, `<span class="from">${esc(e.from)}代表</span>`, false)).join('')}</div>
      ${grandStale() ? staleGrandNote() : ''}`;
  }
  if (!d.entries.length) {
    return `
      <div class="empty">
        <div class="empty-art">📸</div>
        <p><b>まだエントリーがありません</b></p>
        <p>歩きながら「これ、幸せ…！」と思ったら撮ろう。<br>アルバムからまとめて選んでもOK。</p>
      </div>`;
  }
  const nb = notInBracket(d);
  return `
    ${nb.length ? `<div class="note">トーナメントを組んだあとに追加した写真が <b>${nb.length}枚</b> あります。<button class="link" data-act="redraw">組み直して入れる</button></div>` : ''}
    <div class="grid">${d.entries.map((e, i) => polaroid(e, i, '', true)).join('')}</div>
    ${d.bracket ? '' : `<div class="cta"><button class="btn primary big" data-act="tab" data-tab="bracket" ${d.entries.length < 2 ? 'disabled' : ''}>トーナメントへ →</button></div>`}`;
}

function polaroid(e, i, extra, tappable) {
  return `
    <${tappable ? 'button' : 'div'} class="polaroid" style="--r:${((i * 37) % 7) - 3}deg" ${tappable ? `data-act="entry" data-id="${e.id}"` : ''}>
      <img src="${thumb(e.photo)}" alt="" loading="lazy">
      <span class="cap ${e.caption ? '' : 'none'}">${esc(e.caption || 'ひとことなし')}</span>
      ${extra}
    </${tappable ? 'button' : 'div'}>`;
}

function staleGrandNote() {
  return `<div class="note">部門の優勝者が変わりました。<button class="link" data-act="redraw">出場者を入れ替えて組み直す</button></div>`;
}

function bracketView(d) {
  const isG = d.id === 'grand';
  if (!d.bracket) {
    const n = (isG ? grandCandidates() : d.entries).length;
    return `
      <div class="draw">
        <div class="draw-art"><span>抽</span><span>選</span></div>
        <h2>組み合わせ抽選</h2>
        <p>${n}${isG ? '部門の優勝者' : '枚のエントリー'}から、ランダムにトーナメント表をつくります。${n > 2 && (n & (n - 1)) ? '<br>数が合わないぶんはシード（不戦勝）になります。' : ''}</p>
        ${n < 2 ? '<p class="warn">写真が2枚以上いります</p>' : ''}
        <button class="btn primary big" data-act="draw" ${n < 2 ? 'disabled' : ''}>抽選する！</button>
      </div>`;
  }
  const b = d.bracket;
  const R = roundsOf(b);
  const ch = champion(b);
  const che = ch && entryOf(d, ch);
  const p = progress(b);
  const nb = isG ? [] : notInBracket(d);

  let cols = '';
  for (let r = 0; r < R; r++) {
    let ms = '';
    for (let i = 0; i < b.slots.length >> (r + 1); i++) ms += matchCell(d, r, i, R);
    cols += `<div class="round"><div class="round-name">${roundName(r, R)}</div><div class="round-body">${ms}</div></div>`;
  }
  cols += `
    <div class="round champ-col"><div class="round-name gold">優勝</div><div class="round-body"><div class="m-wrap has-in">
      <button class="champ-slot ${che ? 'won' : ''}" ${che ? 'data-act="champion"' : 'disabled'}>
        ${che ? `<img src="${thumb(che.photo)}" alt=""><span class="crown">👑</span>` : '<span class="q">？</span>'}
      </button>
    </div></div></div>`;

  return `
    ${che ? `
      <button class="champ-banner" data-act="champion">
        <img src="${thumb(che.photo)}" alt="">
        <div><small>${esc(d.name)} 優勝</small><b>${esc(che.caption || 'ひとことなし')}</b>${che.from ? `<em>${esc(che.from)}代表</em>` : ''}</div>
        <span>👑</span>
      </button>` : ''}
    ${nb.length ? `<div class="note">トーナメントに入っていない写真が <b>${nb.length}枚</b> あります。<button class="link" data-act="redraw">組み直して入れる</button></div>` : ''}
    ${isG && grandStale() ? staleGrandNote() : ''}
    <div class="prog"><div class="prog-bar"><i style="width:${p.total ? (p.done / p.total) * 100 : 0}%"></i></div><span>${p.done} / ${p.total} 試合</span></div>
    ${ch ? '' : `<button class="btn primary big wide" data-act="next">${p.done ? '続きの試合へ' : '第1試合をはじめる'} →</button>`}
    <div class="bracket-scroll"><div class="bracket">${cols}</div></div>
    <p class="tip">試合をタップすると、結果を見直したり変えたりできます。</p>
    <div class="foot"><button class="link danger" data-act="redraw">抽選からやり直す</button></div>`;
}

function matchCell(d, r, i, R) {
  const b = d.bracket;
  const [x, y] = sides(b, r, i);
  const w = winner(b, r, i);
  const bye = isBye(b, r, i);
  const ready = x && y && !w;
  const row = id => {
    if (!id) return `<div class="m-row empty">${bye ? 'シード' : '・・・'}</div>`;
    const e = entryOf(d, id);
    const st = bye ? '' : w ? (w === id ? 'win' : 'lose') : '';
    return `<div class="m-row ${st}"><img src="${e ? thumb(e.photo) : ''}" alt=""><span>${esc(e ? e.caption || '' : '削除済み')}</span></div>`;
  };
  return `
    <div class="m-wrap ${i % 2 ? 'odd' : 'even'} ${r === R - 1 ? 'final' : ''} ${r > 0 ? 'has-in' : ''}">
      <button class="match ${ready ? 'ready' : ''} ${bye ? 'bye' : ''}" data-act="match" data-r="${r}" data-i="${i}" ${x && y ? '' : 'disabled'}>
        ${row(x)}${row(y)}
      </button>
    </div>`;
}

function renderWelcome() {
  const rooms = lsGet('rooms', []);
  app.innerHTML = `
    <header class="poster">
      <div class="deco" aria-hidden="true"><span>♡</span><span>✦</span><span>♡</span><span>✦</span></div>
      <h1 class="title">${phrases(DEFAULT_TITLE)}</h1>
      <div class="meta"><span>ふたりで撮って、ふたりで決める</span></div>
    </header>
    <main class="wrap">
      <section class="howto welcome">
        <h2>ふたりの大会をひらこう</h2>
        <p>大会をひらいたら、招待リンクかQRを相手に送ってね。同じ大会に入れば、どっちが撮った写真もふたりのスマホに出ます。</p>
        <button class="btn primary big wide" data-act="create">大会をひらく</button>
        <p class="small">相手から招待リンクをもらった人は、そのリンクを開くだけでOK。</p>
      </section>
      ${rooms.length ? `<div class="sec-head"><h2>これまでの大会</h2></div><div class="menu">${rooms.map(r => `<button data-act="open-room" data-id="${esc(r.id)}">第${esc(r.edition)}回 ${esc(r.title)}<small>${esc(fmtDate(r.date))}</small></button>`).join('')}</div>` : ''}
    </main>`;
}

function renderMissing() {
  app.innerHTML = `
    <main class="wrap center">
      <div class="empty">
        <div class="empty-art">🔍</div>
        <p><b>この大会が見つかりません</b></p>
        <p>リンクが途中で切れていないか確かめてね。</p>
        <button class="btn primary" data-act="home-root">はじめの画面へ</button>
      </div>
    </main>`;
}

/* ============ 対戦画面 ============ */
function openMatch(divId, r, i) {
  const cur = () => getDiv(divId);
  const d0 = cur();
  if (!d0 || !d0.bracket) return;
  const [x, y] = sides(d0.bracket, r, i);
  if (!x || !y) return;
  const R = roundsOf(d0.bracket);
  const key = r + '-' + i;
  const ex = entryOf(d0, x), ey = entryOf(d0, y);
  const fighter = (e, id) => `
    <button class="fighter" data-pick="${id}">
      <div class="f-photo"><img src="${e ? thumb(e.photo) : ''}" data-photo="${e ? e.photo : ''}" alt=""></div>
      <div class="f-cap">${esc(e ? e.caption || 'ひとことなし' : '削除済み')}${e && e.from ? `<small>${esc(e.from)}代表</small>` : ''}</div>
      <div class="hanko">勝ち</div>
    </button>`;
  $$('.toast').forEach(t => t.remove());
  const el = document.createElement('div');
  el.className = 'match-view';
  el.innerHTML = `
    <div class="mv-top">
      <button class="mv-x" data-mv="close" aria-label="とじる">✕</button>
      <div class="mv-round">${roundName(r, R)}<small>${esc(d0.name)}${R - 1 - r > 0 ? `・第${i + 1}試合` : ''}</small></div>
      <span class="mv-x ghost"></span>
    </div>
    <div class="mv-arena">${fighter(ex, x)}<div class="vs"><span>VS</span></div>${fighter(ey, y)}</div>
    <div class="mv-foot">
      <p class="mv-hint">ふたりで話して、勝った方をタップ</p>
      <textarea class="mv-note" rows="1" placeholder="決め手は？（メモ・なくてもOK）">${esc(d0.bracket.notes[key] || '')}</textarea>
      <div class="row">
        <button class="btn ghost" data-mv="undo">取り消す</button>
        <button class="btn primary" data-mv="next">次の試合へ →</button>
      </div>
    </div>`;
  $('#layer').appendChild(el);
  requestAnimationFrame(() => el.classList.add('in'));
  $$('img[data-photo]', el).forEach(async img => {
    if (img.dataset.photo) img.src = await fullUrl(img.dataset.photo);
  });

  const note = $('.mv-note', el);
  const edit = fn => {
    const d = cur();
    if (!d || !d.bracket) return;
    const b = structuredClone(d.bracket);
    fn(b);
    tidy(b);
    const v = note.value.trim();
    if (v && winner(b, r, i)) b.notes[key] = v; else if (!v) delete b.notes[key];
    if (JSON.stringify(b) !== JSON.stringify(d.bracket)) saveBracket(d, b);
  };
  const sync = () => {
    const d = cur();
    const b = d && d.bracket;
    if (!b) return;
    const w = winner(b, r, i);
    el.classList.toggle('decided', !!w);
    $$('.fighter', el).forEach(f => {
      f.classList.toggle('win', w === f.dataset.pick);
      f.classList.toggle('lose', !!w && w !== f.dataset.pick);
    });
    $('[data-mv="undo"]', el).disabled = !w;
    $('[data-mv="next"]', el).textContent = !w ? 'あとで決める' : r === R - 1 ? '優勝を見る 👑' : nextMatch(b) ? '次の試合へ →' : 'トーナメント表へ';
  };
  const close = after => {
    edit(() => {});
    el.classList.remove('in');
    setTimeout(() => { el.remove(); render(true); after && after(); }, 220);
  };
  sync();

  el.addEventListener('click', ev => {
    const f = ev.target.closest('[data-pick]');
    if (f) {
      const d = cur();
      const already = d && d.bracket && d.bracket.w[key] === f.dataset.pick;
      edit(b => { b.w[key] = f.dataset.pick; });
      sync();
      if (!already && navigator.vibrate) navigator.vibrate(30);
      return;
    }
    const a = ev.target.closest('[data-mv]');
    if (!a) return;
    if (a.dataset.mv === 'close') close();
    if (a.dataset.mv === 'undo') { edit(b => { delete b.w[key]; delete b.notes[key]; }); note.value = ''; sync(); }
    if (a.dataset.mv === 'next') {
      const d = cur();
      const w = d && d.bracket && winner(d.bracket, r, i);
      if (w && r === R - 1) return close(() => showChampion(divId));
      const nm = w && nextMatch(d.bracket);
      close(nm ? () => openMatch(divId, nm[0], nm[1]) : null);
    }
  });
}

/* ============ 優勝 ============ */
function showChampion(divId) {
  const d = getDiv(divId);
  const c = d && champion(d.bracket);
  const e = c && entryOf(d, c);
  if (!e) return;
  const isG = d.id === 'grand';
  const el = document.createElement('div');
  el.className = 'champion';
  const colors = ['#ff8fa3', '#ffd36e', '#7fd3b2', '#7cc0f0', '#b9a0f0', '#ffffff'];
  const bits = Array.from({ length: 70 }, () =>
    `<i style="left:${Math.random() * 100}%;background:${colors[Math.floor(Math.random() * colors.length)]};animation-delay:${(Math.random() * 1.6).toFixed(2)}s;animation-duration:${(2.6 + Math.random() * 2.4).toFixed(2)}s;--x:${Math.round(Math.random() * 160 - 80)}px;--s:${(0.6 + Math.random() * 0.8).toFixed(2)}"></i>`).join('');
  el.innerHTML = `
    <div class="ch-rays"></div>
    <div class="confetti">${bits}</div>
    <div class="ch-inner">
      <div class="ch-title">第${esc(S.edition)}回 ${phrases(S.title)}</div>
      <div class="ch-div">${esc(d.name)}</div>
      <div class="ch-big">${isG ? '総合優勝' : '優勝'}</div>
      <div class="ch-frame"><img src="${thumb(e.photo)}" alt=""><span class="crown">👑</span></div>
      <div class="ch-cap">${esc(e.caption || 'ひとことなし')}${e.from ? `<small>${esc(e.from)}代表</small>` : ''}</div>
      <div class="ch-date">${esc(fmtDate(S.date))}</div>
      <button class="btn primary big" data-x>おめでとう！</button>
      <p class="ch-tip">スクショして記念に残そう</p>
    </div>`;
  $('#layer').appendChild(el);
  requestAnimationFrame(() => el.classList.add('in'));
  fullUrl(e.photo).then(u => { $('.ch-frame img', el).src = u; });
  if (navigator.vibrate) navigator.vibrate([40, 60, 40]);
  $('[data-x]', el).addEventListener('click', () => {
    el.classList.remove('in');
    setTimeout(() => el.remove(), 300);
  });
}

/* ============ シート・確認・通知 ============ */
function openSheet(html, { onClose, cls = '' } = {}) {
  const el = document.createElement('div');
  el.className = 'scrim';
  el.innerHTML = `<div class="sheet ${cls}" role="dialog" aria-modal="true"><div class="grab"></div>${html}</div>`;
  $('#layer').appendChild(el);
  requestAnimationFrame(() => el.classList.add('in'));
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    el.classList.remove('in');
    setTimeout(() => el.remove(), 260);
    onClose && onClose();
  };
  el.addEventListener('click', e => {
    if (e.target === el || e.target.closest('[data-close]')) close();
  });
  return { el, close };
}

function ask({ title, body = '', ok = 'OK', cancel = 'やめる', danger = false }) {
  return new Promise(res => {
    let v = false;
    const s = openSheet(`
      <h3>${esc(title)}</h3>
      ${body ? `<p class="sheet-p">${esc(body)}</p>` : ''}
      <div class="row"><button class="btn ghost" data-close>${esc(cancel)}</button><button class="btn ${danger ? 'danger' : 'primary'}" data-ok>${esc(ok)}</button></div>`,
      { onClose: () => res(v) });
    $('[data-ok]', s.el).onclick = () => { v = true; s.close(); };
  });
}

function promptText({ title, value = '', placeholder = '', ok = '決定', chips = [] }) {
  return new Promise(res => {
    let v = null;
    const s = openSheet(`
      <h3>${esc(title)}</h3>
      <form class="pf"><input class="inp" maxlength="40" value="${esc(value)}" placeholder="${esc(placeholder)}" enterkeyhint="done"></form>
      ${chips.length ? `<div class="chips">${chips.map(c => `<button class="chip" data-chip="${esc(c)}">${esc(c)}</button>`).join('')}</div>` : ''}
      <div class="row"><button class="btn ghost" data-close>やめる</button><button class="btn primary" data-ok>${esc(ok)}</button></div>`,
      { onClose: () => res(v) });
    const inp = $('.inp', s.el);
    const done = () => { const t = inp.value.trim(); if (!t) { inp.focus(); return; } v = t; s.close(); };
    $('[data-ok]', s.el).onclick = done;
    $('.pf', s.el).onsubmit = e => { e.preventDefault(); done(); };
    $$('[data-chip]', s.el).forEach(c => (c.onclick = () => { inp.value = c.dataset.chip; done(); }));
    setTimeout(() => inp.focus(), 280);
  });
}

function toast(msg, ms = 2200) {
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = msg;
  document.body.appendChild(el);
  requestAnimationFrame(() => el.classList.add('in'));
  const close = () => { el.classList.remove('in'); setTimeout(() => el.remove(), 300); };
  if (ms) setTimeout(close, ms);
  return { close };
}

/* ============ 部門の操作 ============ */
async function addDivision() {
  const have = new Set(S.divisions.map(d => d.name));
  const name = await promptText({
    title: '新しい部門', placeholder: '例：ごはん部門', ok: 'つくる',
    chips: PRESETS.filter(p => !have.has(p)).slice(0, 8),
  });
  if (!name) return;
  const id = uid();
  const order = S.divisions.reduce((m, d) => Math.max(m, d.order), 0) + 1;
  const data = { name, color: COLORS[S.divisions.length % COLORS.length], order, bracket: null };
  send(setDoc(rdoc('divisions', id), data));
  // 同期の知らせより先に画面を移るので、手元にも先に入れておく
  divDocs.set(id, data);
  build();
  view.tab = 'entries';
  location.hash = '#/d/' + encodeURIComponent(id);
}

function chooseDivisionThenShoot() {
  const last = lsGet('lastDiv', null);
  const list = S.divisions.slice().sort((a, b) => (b.id === last) - (a.id === last));
  const s = openSheet(`
    <h3>どの部門にエントリー？</h3>
    <div class="pick-list">
      ${list.map(d => `
        <div class="pick-row" style="--c:${d.color}">
          <span class="pr-name">${esc(d.name)}<small>${d.entries.length}枚</small></span>
          <button class="btn primary sm" data-shoot="${d.id}" data-mode="cam">📷 撮る</button>
          <button class="btn sm" data-shoot="${d.id}" data-mode="album">🖼</button>
        </div>`).join('')}
    </div>
    <button class="btn ghost wide" data-newdiv>＋ 新しい部門をつくる</button>`);
  s.el.addEventListener('click', e => {
    const b = e.target.closest('[data-shoot]');
    if (b) { s.close(); pick(b.dataset.shoot, b.dataset.mode); }
    if (e.target.closest('[data-newdiv]')) { s.close(); addDivision(); }
  });
}

function captionSheet(divId, eids) {
  const d = getDiv(divId);
  const s = openSheet(`
    <h3>${esc(d ? d.name : '')}にエントリー！</h3>
    <p class="sheet-p">ひとことつけると、あとの対決が盛り上がる（なくてもOK）</p>
    <div class="cap-list">
      ${eids.map(id => {
        const v = entryDocs.get(id);
        return `<label class="cap-row"><img src="${v ? thumb(v.photo) : ''}" alt=""><input class="inp" data-cap="${id}" maxlength="40" placeholder="例：たい焼きのしっぽ" enterkeyhint="done"></label>`;
      }).join('')}
    </div>
    <button class="btn primary wide" data-close>OK</button>`, {
    onClose: () => {
      $$('[data-cap]', s.el).forEach(i => {
        const v = i.value.trim();
        if (v && entryDocs.has(i.dataset.cap)) send(updateDoc(rdoc('entries', i.dataset.cap), { caption: v }));
      });
    },
  });
  $$('[data-cap]', s.el).forEach((inp, k, all) => {
    inp.addEventListener('keydown', ev => {
      if (ev.key !== 'Enter' || ev.isComposing) return;
      ev.preventDefault();
      if (all[k + 1]) all[k + 1].focus(); else s.close();
    });
  });
}

async function leaveBracket(d, e, verb) {
  if (!d.bracket || !d.bracket.slots.includes(e.id)) return true;
  const ok = await ask({
    title: 'トーナメントに出場中の写真です', body: `${verb}と、この部門のトーナメントは抽選からやり直しになります。`,
    ok: verb, danger: true,
  });
  if (ok) saveBracket(d, null);
  return ok;
}

function entrySheet(divId, eid) {
  const d = getDiv(divId);
  const e = d && entryOf(d, eid);
  if (!e) return;
  const others = S.divisions.filter(x => x.id !== d.id);
  const s = openSheet(`
    <div class="es-photo"><img src="${thumb(e.photo)}" alt=""></div>
    <label class="lbl">ひとこと</label>
    <input class="inp" data-cap maxlength="40" value="${esc(e.caption)}" placeholder="例：たい焼きのしっぽ" enterkeyhint="done">
    ${others.length ? `
      <label class="lbl">ほかの部門へうつす</label>
      <div class="chips">${others.map(o => `<button class="chip" data-move="${o.id}" style="--c:${o.color}">${esc(o.name)}</button>`).join('')}</div>` : ''}
    <div class="row">
      <button class="btn danger" data-del>削除</button>
      <button class="btn primary" data-close>OK</button>
    </div>`, {
    onClose: () => {
      const v = $('[data-cap]', s.el).value.trim();
      if (v !== e.caption && entryDocs.has(e.id)) send(updateDoc(rdoc('entries', e.id), { caption: v }));
    },
  });
  fullUrl(e.photo).then(u => { $('.es-photo img', s.el).src = u; });
  $('[data-cap]', s.el).addEventListener('keydown', ev => {
    if (ev.key === 'Enter' && !ev.isComposing) { ev.preventDefault(); s.close(); }
  });
  s.el.addEventListener('click', async ev => {
    const mv = ev.target.closest('[data-move]');
    if (mv) {
      s.close();
      const to = getDiv(mv.dataset.move);
      if (!(await leaveBracket(d, e, 'うつす'))) return;
      send(updateDoc(rdoc('entries', e.id), { div: to.id }));
      toast(`${to.name}へうつしました`);
    }
    if (ev.target.closest('[data-del]')) {
      s.close();
      const inB = d.bracket && d.bracket.slots.includes(e.id);
      if (!inB && !(await ask({ title: 'この写真を削除する？', body: 'ふたりのスマホから消えます。', ok: '削除', danger: true }))) return;
      if (!(await leaveBracket(d, e, '削除する'))) return;
      send(deleteDoc(rdoc('entries', e.id)));
      entryDocs.delete(e.id);
      if (!photoInUse(e.photo)) send(deleteDoc(rdoc('photos', e.photo)));
    }
  });
}

function divMenu(d) {
  const s = openSheet(`
    <h3>${esc(d.name)}</h3>
    <div class="menu">
      <button data-m="rename">✏️ 名前を変える</button>
      ${d.bracket ? '<button data-m="reset">🎯 抽選からやり直す</button>' : ''}
      <button data-m="delete" class="danger">🗑 部門ごと削除</button>
    </div>
    <button class="btn ghost wide" data-close>とじる</button>`);
  s.el.addEventListener('click', async e => {
    const m = e.target.closest('[data-m]');
    if (!m) return;
    s.close();
    if (m.dataset.m === 'rename') {
      const n = await promptText({ title: '部門の名前', value: d.name });
      if (n) send(updateDoc(rdoc('divisions', d.id), { name: n }));
    }
    if (m.dataset.m === 'reset') redraw(d);
    if (m.dataset.m === 'delete') {
      const ok = await ask({ title: `「${d.name}」を削除する？`, body: `写真${d.entries.length}枚とトーナメントの結果も、ふたりのスマホから消えます。`, ok: '削除', danger: true });
      if (!ok) return;
      const b = writeBatch(db);
      b.delete(rdoc('divisions', d.id));
      for (const en of d.entries) {
        b.delete(rdoc('entries', en.id));
        entryDocs.delete(en.id);
      }
      for (const en of d.entries) if (!photoInUse(en.photo)) b.delete(rdoc('photos', en.photo));
      send(b.commit());
      location.hash = '#/';
    }
  });
}

function draw(d) {
  if (d.id === 'grand') d.entries = grandCandidates();
  if (d.entries.length < 2) return;
  saveBracket(d, makeBracket(d.entries));
  view.tab = 'bracket';
  render(true);
  app.classList.add('drawn');
  setTimeout(() => app.classList.remove('drawn'), 1200);
  toast('組み合わせが決まりました！');
}

async function redraw(d) {
  const p = d.bracket ? progress(d.bracket) : { done: 0 };
  if (p.done) {
    const ok = await ask({ title: '抽選からやり直す？', body: `ここまでの${p.done}試合の結果は消えます。写真は消えません。`, ok: 'やり直す', danger: true });
    if (!ok) return;
  }
  draw(getDiv(d.id));
}

/* ============ 招待 ============ */
const inviteUrl = () => `${location.origin}${location.pathname}?r=${roomId}`;

function loadQr() {
  if (window.qrcode) return Promise.resolve();
  return new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = 'https://cdn.jsdelivr.net/npm/qrcode-generator@1.4.4/qrcode.min.js';
    s.onload = res;
    s.onerror = rej;
    document.head.appendChild(s);
  });
}

function shareSheet() {
  const url = inviteUrl();
  const s = openSheet(`
    <h3>相手を招待する</h3>
    <p class="sheet-p">このリンクを開いた人は、同じ大会に入れます。撮った写真も勝敗も、ふたりのスマホに出ます。</p>
    <div class="qr"><div class="qr-box">QRを準備中…</div><small>となりにいるなら、相手のカメラでこれを読んでね</small></div>
    <div class="url-box">${esc(url)}</div>
    ${navigator.share ? '<button class="btn primary wide" data-sh>💌 リンクを送る（LINEなど）</button>' : ''}
    <button class="btn ${navigator.share ? '' : 'primary'} wide" data-copy>リンクをコピー</button>
    <p class="sheet-p small">リンクを知っている人なら誰でも見られるので、ふたり以外には送らないでね。</p>`);
  loadQr().then(() => {
    const q = window.qrcode(0, 'M');
    q.addData(url);
    q.make();
    $('.qr-box', s.el).innerHTML = q.createSvgTag({ cellSize: 5, margin: 2, scalable: true });
  }).catch(() => { $('.qr', s.el).remove(); });
  s.el.addEventListener('click', async e => {
    if (e.target.closest('[data-sh]')) {
      try { await navigator.share({ title: S ? S.title : DEFAULT_TITLE, text: 'いっしょに選手権やろう！', url }); } catch (err) { /* やめた */ }
    }
    if (e.target.closest('[data-copy]')) {
      try { await navigator.clipboard.writeText(url); toast('コピーしました'); } catch (err) { toast('コピーできませんでした'); }
    }
  });
}

/* ============ 設定・取り込み ============ */
function settingsSheet() {
  const rooms = lsGet('rooms', []).filter(r => r.id !== roomId);
  const s = openSheet(`
    <h3>大会の設定</h3>
    <label class="lbl">大会名</label>
    <input class="inp" data-f="title" maxlength="40" value="${esc(S.title)}">
    <div class="two-col">
      <div><label class="lbl">第◯回</label><input class="inp" data-f="edition" type="number" min="1" inputmode="numeric" value="${esc(S.edition)}"></div>
      <div><label class="lbl">開催日</label><input class="inp" data-f="date" type="date" value="${esc(S.date)}"></div>
    </div>
    <h3 class="mt">ほかの大会</h3>
    <div class="menu">
      <button data-b="new">🎉 新しい大会をひらく（第${esc(S.edition + 1)}回）</button>
      ${rooms.map(r => `<button data-room="${esc(r.id)}">第${esc(r.edition)}回 ${esc(r.title)}<small>${esc(fmtDate(r.date))}</small></button>`).join('')}
      <button data-b="import">📥 前のバックアップを読み込む</button>
    </div>
    <button class="btn primary wide" data-close>OK</button>`, {
    onClose: () => {
      const v = f => $(`[data-f="${f}"]`, s.el).value.trim();
      const next = { title: v('title') || DEFAULT_TITLE, edition: Math.max(1, parseInt(v('edition'), 10) || 1), date: v('date') || todayStr() };
      if (next.title !== S.title || next.edition !== S.edition || next.date !== S.date) send(updateDoc(doc(db, 'rooms', roomId), next));
    },
  });
  s.el.addEventListener('click', async e => {
    const b = e.target.closest('[data-b]');
    const r = e.target.closest('[data-room]');
    if (r) { s.close(); openRoom(r.dataset.room); }
    if (!b) return;
    if (b.dataset.b === 'new') {
      s.close();
      const ok = await ask({ title: `第${S.edition + 1}回をひらく？`, body: '今の大会はそのまま残って、設定からいつでも戻れます。新しい大会のリンクは、また相手に送ってね。', ok: 'ひらく' });
      if (ok) createRoom(S.edition + 1);
    }
    if (b.dataset.b === 'import') { const i = $('#importer'); i.value = ''; i.click(); }
  });
}

// 前の版（端末だけに保存）のデータやバックアップを、今の大会に入れる
async function importData(st, getBlob) {
  const t = toast('取り込み中…', 0);
  let added = 0;
  let order = S.divisions.reduce((m, d) => Math.max(m, d.order), 0);
  const known = new Set([...entryDocs.values()].map(v => v.photo));
  for (const dd of st.divisions || []) {
    let target = S.divisions.find(x => x.id === dd.id) || S.divisions.find(x => x.name === dd.name);
    const fresh = !target;
    if (fresh) {
      target = { id: dd.id || uid() };
      const k = OLD_COLORS.indexOf(dd.color);
      send(setDoc(rdoc('divisions', target.id), { name: dd.name, color: k >= 0 ? COLORS[k] : COLORS.includes(dd.color) ? dd.color : COLORS[order % COLORS.length], order: ++order, bracket: null }));
    }
    const ok = new Set();
    for (const en of dd.entries || []) {
      if (entryDocs.has(en.id) || known.has(en.photo)) continue;
      try {
        const blob = await getBlob(en.photo);
        if (!blob) continue;
        writePhoto(target.id, await processImage(blob), en.caption || '', en.at || Date.now(), { photo: en.photo, entry: en.id });
        known.add(en.photo);
        ok.add(en.id);
        added++;
      } catch (err) { console.error(err); }
    }
    if (fresh && dd.bracket && dd.bracket.slots.every(x => !x || ok.has(x))) {
      send(updateDoc(rdoc('divisions', target.id), { bracket: dd.bracket }));
    }
  }
  t.close();
  toast(added ? `${added}枚を取り込みました` : '新しい写真はありませんでした', 3000);
}

$('#importer').addEventListener('change', async e => {
  const f = e.target.files[0];
  if (!f || !S) return;
  try {
    const data = JSON.parse(await f.text());
    if (data.app !== 'shiawase-senshuken' || !data.state) throw new Error('format');
    $$('.scrim').forEach(x => x.remove());
    await importData(data.state, async id => {
      const p = data.photos && data.photos[id];
      return p ? (await fetch(p.f)).blob() : null;
    });
  } catch (err) {
    console.error(err);
    toast('このファイルは読み込めませんでした', 3000);
  }
});

// 同期の前の版で、この端末だけに保存していたデータ
async function legacyData() {
  try {
    if (!indexedDB.databases) return null;
    const list = await indexedDB.databases();
    if (!list.some(x => x.name === 'shiawase-senshuken')) return null;
    const ldb = await new Promise((res, rej) => {
      const r = indexedDB.open('shiawase-senshuken');
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
    const get = (store, k) => new Promise((res, rej) => {
      const q = ldb.transaction(store, 'readonly').objectStore(store).get(k);
      q.onsuccess = () => res(q.result);
      q.onerror = () => rej(q.error);
    });
    const st = await get('kv', 'state');
    const n = st ? st.divisions.reduce((a, d) => a + d.entries.length, 0) : 0;
    if (!n) return null;
    return {
      st, n,
      getBlob: async id => {
        const v = await get('photos', id);
        return v ? (v.buf ? new Blob([v.buf], { type: v.type }) : v) : null;
      },
    };
  } catch (e) {
    console.error(e);
    return null;
  }
}

async function offerLegacy() {
  const asked = 'legacyAsked-' + roomId;
  if (lsGet('legacyDone', false) || lsGet(asked, false)) return;
  const L = await legacyData();
  if (!L) return;
  for (let k = 0; !S && k < 40; k++) await new Promise(r => setTimeout(r, 250));
  if (!S) return;
  lsSet(asked, true);
  const ok = await ask({ title: `この端末に写真が${L.n}枚残っています`, body: '共有できるようになる前に撮った写真です。この大会に入れますか？', ok: '入れる', cancel: 'あとで' });
  if (!ok) return;
  await importData(L.st, L.getBlob);
  lsSet('legacyDone', true);
}

/* ============ 操作の受け口 ============ */
app.addEventListener('click', async e => {
  const t = e.target.closest('[data-act]');
  if (!t) return;
  const act = t.dataset.act;
  if (act === 'create') { createRoom(); setTimeout(offerLegacy, 1200); return; }
  if (act === 'open-room') { openRoom(t.dataset.id); return; }
  if (act === 'home-root') { lsSet('room', null); history.pushState(null, '', location.pathname); boot(); return; }
  if (!S) return;
  const r = route();
  const d = r.name === 'div' ? getDiv(r.id) : null;
  switch (act) {
    case 'settings': settingsSheet(); break;
    case 'share': shareSheet(); break;
    case 'add-div': addDivision(); break;
    case 'shoot': S.divisions.length ? chooseDivisionThenShoot() : addDivision(); break;
    case 'shoot-cam': pick(d.id, 'cam'); break;
    case 'shoot-album': pick(d.id, 'album'); break;
    case 'tab': view.tab = t.dataset.tab; render(); window.scrollTo(0, 0); break;
    case 'div-menu': divMenu(d); break;
    case 'draw': draw(d); break;
    case 'redraw': redraw(d); break;
    case 'match': openMatch(d.id, +t.dataset.r, +t.dataset.i); break;
    case 'next': { const nm = nextMatch(d.bracket); if (nm) openMatch(d.id, nm[0], nm[1]); break; }
    case 'entry': entrySheet(d.id, t.dataset.id); break;
    case 'champion': showChampion(d.id); break;
  }
});

window.addEventListener('hashchange', () => {
  view.tab = null;
  $$('#layer > *').forEach(x => x.remove());
  render(true);
  window.scrollTo(0, 0);
});
window.addEventListener('popstate', () => boot());

function boot() {
  const q = new URLSearchParams(location.search).get('r');
  const id = q || lsGet('room', null);
  if (!id) {
    unsub.forEach(f => f());
    unsub = [];
    S = null;
    roomId = null;
    renderWelcome();
    return;
  }
  if (id === roomId && S) { render(true); return; }
  openRoom(id, false);
  setTimeout(offerLegacy, 1500);
}
boot();

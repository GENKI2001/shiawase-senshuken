'use strict';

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

/* ============ 保存（IndexedDB：端末の中だけ） ============ */
const idb = (() => {
  let p;
  const open = () => p || (p = new Promise((res, rej) => {
    const r = indexedDB.open('shiawase-senshuken', 1);
    r.onupgradeneeded = () => {
      const d = r.result;
      d.createObjectStore('kv');
      d.createObjectStore('photos');
      d.createObjectStore('thumbs');
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  }));
  const run = async (store, mode, fn) => {
    const db = await open();
    return new Promise((res, rej) => {
      const t = db.transaction(store, mode);
      const req = fn(t.objectStore(store));
      t.oncomplete = () => res(req && req.result);
      t.onerror = () => rej(t.error);
      t.onabort = () => rej(t.error);
    });
  };
  return {
    get: (s, k) => run(s, 'readonly', o => o.get(k)),
    put: (s, k, v) => run(s, 'readwrite', o => o.put(v, k)),
    del: (s, k) => run(s, 'readwrite', o => o.delete(k)),
  };
})();
// Safari のプライベートモードは Blob をしまえないので、画像は ArrayBuffer で持つ
const putImg = async (store, id, blob) => idb.put(store, id, { buf: await blob.arrayBuffer(), type: blob.type || 'image/jpeg' });
const getImg = async (store, id) => {
  const v = await idb.get(store, id);
  return v ? new Blob([v.buf], { type: v.type }) : null;
};

let S = null;
const urls = new Map();
const save = () => idb.put('kv', 'state', S);

function defaultState() {
  return { title: DEFAULT_TITLE, edition: 1, date: todayStr(), divisions: [], grand: null, lastDiv: null };
}

async function loadThumb(id) {
  if (urls.has(id + 't')) return;
  const b = await getImg('thumbs', id);
  if (b) urls.set(id + 't', URL.createObjectURL(b));
}
const thumb = id => urls.get(id + 't') || '';
async function fullUrl(id) {
  if (!urls.has(id + 'f')) {
    const b = await getImg('photos', id);
    if (b) urls.set(id + 'f', URL.createObjectURL(b));
  }
  return urls.get(id + 'f') || thumb(id);
}

function allEntries() {
  return [...S.divisions.flatMap(d => d.entries), ...(S.grand ? S.grand.entries : [])];
}
async function dropPhotoIfUnused(photoId) {
  if (allEntries().some(e => e.photo === photoId)) return;
  await idb.del('photos', photoId);
  await idb.del('thumbs', photoId);
  for (const k of ['t', 'f']) {
    if (urls.has(photoId + k)) { URL.revokeObjectURL(urls.get(photoId + k)); urls.delete(photoId + k); }
  }
}

function persist() {
  try { navigator.storage && navigator.storage.persist && navigator.storage.persist(); } catch (e) { /* なくても動く */ }
}

/* ============ 写真の取り込み ============ */
async function decode(file) {
  const url = URL.createObjectURL(file);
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
  return new Promise((res, rej) => c.toBlob(b => (b ? res(b) : rej(new Error('toBlob'))), 'image/jpeg', q));
}
async function processImage(file) {
  const { img, url } = await decode(file);
  try {
    return { full: await shrink(img, 1600, 0.86), small: await shrink(img, 480, 0.8) };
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

async function handleFiles(files) {
  const d = S.divisions.find(x => x.id === pendingDiv);
  if (!files.length || !d) return;
  const t = toast(files.length > 1 ? `${files.length}枚を取り込み中…` : '取り込み中…', 0);
  const added = [];
  for (const f of files) {
    try {
      const { full, small } = await processImage(f);
      const pid = uid();
      await putImg('photos', pid, full);
      await putImg('thumbs', pid, small);
      urls.set(pid + 't', URL.createObjectURL(small));
      const e = { id: uid(), photo: pid, caption: '', at: Date.now() };
      d.entries.push(e);
      added.push(e);
    } catch (err) {
      console.error('取り込み失敗', err && (err.message || err.name || err));
    }
  }
  S.lastDiv = d.id;
  await save();
  t.close();
  persist();
  render();
  if (added.length) captionSheet(d, added);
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

/* ============ 画面：トップ ============ */
function render() {
  const r = route();
  if (r.name === 'div') {
    const d = getDiv(r.id);
    if (!d) { location.hash = '#/'; return; }
    renderDiv(d);
  } else {
    renderHome();
  }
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
        <div class="gc-rays"></div>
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
    </header>
    <main class="wrap home">
      ${S.divisions.length ? '' : howto()}
      <div class="sec-head"><h2>部門</h2><span>${S.divisions.length}部門・${S.divisions.reduce((n, d) => n + d.entries.length, 0)}枚</span></div>
      <div class="divs">
        ${S.divisions.map(divCard).join('')}
        <button class="add-div" data-act="add-div"><span>＋</span>部門をつくる</button>
      </div>
      ${grand}
      <div class="foot"><button class="link" data-act="settings">⚙ 大会の設定・バックアップ</button></div>
    </main>
    ${S.divisions.length ? `<div class="fab-bar"><button class="fab" data-act="shoot">📷<span>撮ってエントリー</span></button></div>` : ''}`;
}

function howto() {
  return `
    <section class="howto">
      <h2>あそびかた</h2>
      <ol>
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

/* ============ 画面：部門 ============ */
const view = { tab: null };
function route() {
  const m = /^#\/d\/([^/?]+)/.exec(location.hash);
  return m ? { name: 'div', id: decodeURIComponent(m[1]) } : { name: 'home' };
}

function renderDiv(d) {
  const isG = d.id === 'grand';
  if (!view.tab) view.tab = d.bracket ? 'bracket' : 'entries';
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
  if (tab === 'bracket') {
    const sc = $('.bracket-scroll');
    const nm = d.bracket && nextMatch(d.bracket);
    if (sc && nm) {
      const el = $(`[data-r="${nm[0]}"][data-i="${nm[1]}"]`, sc);
      if (el) sc.scrollLeft = Math.max(0, el.closest('.round').offsetLeft - 16);
    }
  }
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

/* ============ 対戦画面 ============ */
function openMatch(d, r, i) {
  const b = d.bracket;
  const [x, y] = sides(b, r, i);
  if (!x || !y) return;
  const R = roundsOf(b);
  const key = r + '-' + i;
  const ex = entryOf(d, x), ey = entryOf(d, y);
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
      <div class="mv-round">${roundName(r, R)}<small>${esc(d.name)}${R - 1 - r > 0 ? `・第${i + 1}試合` : ''}</small></div>
      <span class="mv-x ghost"></span>
    </div>
    <div class="mv-arena">${fighter(ex, x)}<div class="vs"><span>VS</span></div>${fighter(ey, y)}</div>
    <div class="mv-foot">
      <p class="mv-hint">ふたりで話して、勝った方をタップ</p>
      <textarea class="mv-note" rows="1" placeholder="決め手は？（メモ・なくてもOK）">${esc(b.notes[key] || '')}</textarea>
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
  const sync = () => {
    const w = winner(b, r, i);
    el.classList.toggle('decided', !!w);
    $$('.fighter', el).forEach(f => {
      f.classList.toggle('win', w === f.dataset.pick);
      f.classList.toggle('lose', !!w && w !== f.dataset.pick);
    });
    $('[data-mv="undo"]', el).disabled = !w;
    const last = r === R - 1;
    $('[data-mv="next"]', el).textContent = !w ? 'あとで決める' : last ? '優勝を見る 👑' : nextMatch(b) ? '次の試合へ →' : 'トーナメント表へ';
  };
  const keepNote = () => {
    const v = note.value.trim();
    if (v) b.notes[key] = v; else delete b.notes[key];
  };
  const close = after => {
    keepNote();
    save();
    el.classList.remove('in');
    setTimeout(() => { el.remove(); render(); after && after(); }, 220);
  };
  sync();

  el.addEventListener('click', ev => {
    const f = ev.target.closest('[data-pick]');
    if (f) {
      const already = b.w[key] === f.dataset.pick;
      b.w[key] = f.dataset.pick;
      tidy(b);
      keepNote();
      save();
      sync();
      if (!already && navigator.vibrate) navigator.vibrate(30);
      return;
    }
    const a = ev.target.closest('[data-mv]');
    if (!a) return;
    if (a.dataset.mv === 'close') close();
    if (a.dataset.mv === 'undo') { delete b.w[key]; tidy(b); save(); sync(); }
    if (a.dataset.mv === 'next') {
      const w = winner(b, r, i);
      if (w && r === R - 1) return close(() => showChampion(d));
      const nm = w && nextMatch(b);
      close(nm ? () => openMatch(d, nm[0], nm[1]) : null);
    }
  });
}

/* ============ 優勝 ============ */
function showChampion(d) {
  const c = champion(d.bracket);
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
      <div class="ch-frame"><img src="${thumb(e.photo)}" data-photo="${e.photo}" alt=""><span class="crown">👑</span></div>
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
  const d = { id: uid(), name, color: COLORS[S.divisions.length % COLORS.length], entries: [], bracket: null };
  S.divisions.push(d);
  await save();
  view.tab = 'entries';
  location.hash = '#/d/' + encodeURIComponent(d.id);
}

function chooseDivisionThenShoot() {
  const list = S.divisions.slice().sort((a, b) => (b.id === S.lastDiv) - (a.id === S.lastDiv));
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

function captionSheet(d, added) {
  const s = openSheet(`
    <h3>${esc(d.name)}にエントリー！</h3>
    <p class="sheet-p">ひとことつけると、あとの対決が盛り上がる（なくてもOK）</p>
    <div class="cap-list">
      ${added.map(e => `
        <label class="cap-row"><img src="${thumb(e.photo)}" alt=""><input class="inp" data-cap="${e.id}" maxlength="40" placeholder="例：たい焼きのしっぽ" enterkeyhint="done"></label>`).join('')}
    </div>
    <button class="btn primary wide" data-close>OK</button>`, {
    onClose: () => {
      $$('[data-cap]', s.el).forEach(i => {
        const e = entryOf(d, i.dataset.cap);
        if (e) e.caption = i.value.trim();
      });
      save();
      render();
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
    title: `トーナメントに出場中の写真です`, body: `${verb}と、この部門のトーナメントは抽選からやり直しになります。`,
    ok: `${verb}`, danger: true,
  });
  if (ok) d.bracket = null;
  return ok;
}

async function entrySheet(d, e) {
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
    cls: 'tall',
    onClose: () => {
      e.caption = $('[data-cap]', s.el).value.trim();
      save();
      render();
    },
  });
  fullUrl(e.photo).then(u => { $('.es-photo img', s.el).src = u; });
  $('[data-cap]', s.el).addEventListener('keydown', ev => {
    if (ev.key === 'Enter' && !ev.isComposing) { ev.preventDefault(); s.close(); }
  });
  s.el.addEventListener('click', async ev => {
    const mv = ev.target.closest('[data-move]');
    if (mv) {
      e.caption = $('[data-cap]', s.el).value.trim();
      s.close();
      const to = getDiv(mv.dataset.move);
      if (!(await leaveBracket(d, e, 'うつす'))) return;
      d.entries = d.entries.filter(x => x !== e);
      to.entries.push(e);
      await save();
      render();
      toast(`${to.name}へうつしました`);
    }
    if (ev.target.closest('[data-del]')) {
      s.close();
      const inB = d.bracket && d.bracket.slots.includes(e.id);
      if (!inB && !(await ask({ title: 'この写真を削除する？', body: 'この端末から消えます。', ok: '削除', danger: true }))) return;
      if (!(await leaveBracket(d, e, '削除する'))) return;
      d.entries = d.entries.filter(x => x !== e);
      await save();
      await dropPhotoIfUnused(e.photo);
      render();
    }
  });
}

async function divMenu(d) {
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
      if (n) { d.name = n; await save(); render(); }
    }
    if (m.dataset.m === 'reset') redraw(d);
    if (m.dataset.m === 'delete') {
      const ok = await ask({ title: `「${d.name}」を削除する？`, body: `写真${d.entries.length}枚とトーナメントの結果も消えます。`, ok: '削除', danger: true });
      if (!ok) return;
      S.divisions = S.divisions.filter(x => x !== d);
      await save();
      for (const e of d.entries) await dropPhotoIfUnused(e.photo);
      location.hash = '#/';
    }
  });
}

async function draw(d) {
  if (d.id === 'grand') d.entries = grandCandidates();
  if (d.entries.length < 2) return;
  d.bracket = makeBracket(d.entries);
  await save();
  view.tab = 'bracket';
  render();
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
  await draw(d);
}

/* ============ 設定・バックアップ ============ */
function settingsSheet() {
  const s = openSheet(`
    <h3>大会の設定</h3>
    <label class="lbl">大会名</label>
    <input class="inp" data-f="title" maxlength="40" value="${esc(S.title)}">
    <div class="two-col">
      <div><label class="lbl">第◯回</label><input class="inp" data-f="edition" type="number" min="1" inputmode="numeric" value="${esc(S.edition)}"></div>
      <div><label class="lbl">開催日</label><input class="inp" data-f="date" type="date" value="${esc(S.date)}"></div>
    </div>
    <h3 class="mt">バックアップ・ふたりの写真をあわせる</h3>
    <p class="sheet-p">写真はこの端末の中だけに保存されます。バックアップを相手に送って「読み込む」と、同じ名前の部門どうしで写真が合体します。</p>
    <div class="menu">
      <button data-b="export">📦 バックアップをつくる・送る</button>
      <button data-b="import">📥 バックアップを読み込む</button>
    </div>
    <button class="btn primary wide" data-close>OK</button>`, {
    onClose: () => {
      const v = f => $(`[data-f="${f}"]`, s.el).value.trim();
      S.title = v('title') || DEFAULT_TITLE;
      S.edition = Math.max(1, parseInt(v('edition'), 10) || 1);
      S.date = v('date') || todayStr();
      save();
      render();
    },
  });
  s.el.addEventListener('click', e => {
    const b = e.target.closest('[data-b]');
    if (!b) return;
    if (b.dataset.b === 'export') exportBackup();
    if (b.dataset.b === 'import') { const i = $('#importer'); i.value = ''; i.click(); }
  });
}

const toDataURL = blob => new Promise((res, rej) => {
  const r = new FileReader();
  r.onload = () => res(r.result);
  r.onerror = () => rej(r.error);
  r.readAsDataURL(blob);
});

async function exportBackup() {
  const t = toast('まとめています…', 0);
  const photos = {};
  for (const id of new Set(allEntries().map(e => e.photo))) {
    const f = await getImg('photos', id), th = await getImg('thumbs', id);
    if (f) photos[id] = { f: await toDataURL(f), t: th ? await toDataURL(th) : null };
  }
  const name = `しあわせ選手権-${S.date}.json`;
  const blob = new Blob([JSON.stringify({ app: 'shiawase-senshuken', v: 1, state: S, photos })], { type: 'application/json' });
  t.close();
  const file = new File([blob], name, { type: 'application/json' });
  const canShare = navigator.canShare && navigator.canShare({ files: [file] });
  // 共有はタップの直後でないと断られるので、もう一度押してもらう
  const s = openSheet(`
    <h3>バックアップができました</h3>
    <p class="sheet-p">${Object.keys(photos).length}枚・${(blob.size / 1048576).toFixed(1)}MB。AirDrop や LINE で相手に送るか、「ファイル」に保存してね。</p>
    ${canShare ? '<button class="btn primary wide" data-share>送る・保存する</button>' : ''}
    <button class="btn ${canShare ? 'ghost' : 'primary'} wide" data-dl>ダウンロード</button>
    <button class="btn ghost wide" data-close>とじる</button>`);
  s.el.addEventListener('click', async e => {
    if (e.target.closest('[data-share]')) {
      try { await navigator.share({ files: [file], title: name }); s.close(); } catch (err) { if (err.name !== 'AbortError') toast('送れませんでした。ダウンロードを試してね'); }
    }
    if (e.target.closest('[data-dl]')) {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    }
  });
}

$('#importer').addEventListener('change', async e => {
  const f = e.target.files[0];
  if (!f) return;
  const t = toast('読み込み中…', 0);
  try {
    const data = JSON.parse(await f.text());
    if (data.app !== 'shiawase-senshuken' || !data.state) throw new Error('format');
    for (const [id, p] of Object.entries(data.photos || {})) {
      if (!(await idb.get('thumbs', id))) {
        const fb = await (await fetch(p.f)).blob();
        await putImg('photos', id, fb);
        await putImg('thumbs', id, p.t ? await (await fetch(p.t)).blob() : fb);
      }
      await loadThumb(id);
    }
    const wasEmpty = !S.divisions.length;
    let added = 0;
    for (const dd of data.state.divisions || []) {
      const mine = S.divisions.find(x => x.id === dd.id) || S.divisions.find(x => x.name === dd.name);
      if (!mine) {
        S.divisions.push(dd);
        added += dd.entries.length;
        continue;
      }
      for (const en of dd.entries) {
        if (!allEntries().some(x => x.id === en.id || x.photo === en.photo)) { mine.entries.push(en); added++; }
      }
    }
    if (wasEmpty) {
      S.title = data.state.title || S.title;
      S.edition = data.state.edition || S.edition;
      S.date = data.state.date || S.date;
      if (data.state.grand) S.grand = data.state.grand;
    }
    await save();
    persist();
    t.close();
    $$('.scrim').forEach(x => x.remove());
    render();
    toast(added ? `${added}枚を取り込みました` : '新しい写真はありませんでした', 3000);
  } catch (err) {
    console.error(err);
    t.close();
    toast('このファイルは読み込めませんでした', 3000);
  }
});

/* ============ 操作の受け口 ============ */
app.addEventListener('click', async e => {
  const t = e.target.closest('[data-act]');
  if (!t) return;
  const r = route();
  const d = r.name === 'div' ? getDiv(r.id) : null;
  switch (t.dataset.act) {
    case 'settings': settingsSheet(); break;
    case 'add-div': addDivision(); break;
    case 'shoot': S.divisions.length ? chooseDivisionThenShoot() : addDivision(); break;
    case 'shoot-cam': pick(d.id, 'cam'); break;
    case 'shoot-album': pick(d.id, 'album'); break;
    case 'tab': view.tab = t.dataset.tab; render(); window.scrollTo(0, 0); break;
    case 'div-menu': divMenu(d); break;
    case 'draw': draw(d); break;
    case 'redraw': redraw(d); break;
    case 'match': openMatch(d, +t.dataset.r, +t.dataset.i); break;
    case 'next': { const nm = nextMatch(d.bracket); if (nm) openMatch(d, nm[0], nm[1]); break; }
    case 'entry': { const en = entryOf(d, t.dataset.id); if (en) entrySheet(d, en); break; }
    case 'champion': showChampion(d); break;
  }
});

window.addEventListener('hashchange', () => {
  view.tab = null;
  $$('#layer > *').forEach(x => x.remove());
  render();
  window.scrollTo(0, 0);
});

(async function boot() {
  try {
    S = (await idb.get('kv', 'state')) || defaultState();
  } catch (e) {
    console.error(e);
    S = defaultState();
    toast('この環境では保存できないかも（プライベートモード？）', 4000);
  }
  for (const d of S.divisions) {
    const k = OLD_COLORS.indexOf(d.color);
    if (k >= 0) d.color = COLORS[k];
  }
  await Promise.all([...new Set(allEntries().map(e => e.photo))].map(loadThumb));
  render();
})();

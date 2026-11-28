/* ============================================================
   Denny Studio QA — 영상 플레이어 중심 원클릭 검수 콘솔
   · data/epNN.json (qa_builder.py) 의 cues 로 음성 타이밍 자막 동기화
   · 의심 구간 30초 집중 모드 / 풀영상 모드
   · 판정·메모는 localStorage(기기 안) 에만 저장
   ============================================================ */
'use strict';

const CONFIG = {
  PIN_SALT: 'denny-qa|',
  PIN_HASH: '1e903f1000b0c821525372c8bc9eaafa0f32cdfe7d37108d33f9427dbf88507e',
  REMEMBER_DAYS: 30,
  CLIP_PRE: 12,          // 의심 지점 12초 전부터
  CLIP_LEN: 30,          // 딱 30초
  VERSION: '3.0',
  // 수정 지시서 → 구글 드라이브 저장 웹 앱(Apps Script doPost, hjh7085@gmail.com 배포)
  HOOK: 'https://script.google.com/macros/s/AKfycbyMKoEGXLTxOtS1yhcveRzjlPsqx6Nc3JIyGmJrZ3T-z01K7O50niThxgC9kG4EQozglg/exec',
};
const K = {
  pin: 'dsqa.pin', auth: 'dsqa.auth', ep: 'dsqa.ep', hook: 'dsqa.hook',
  judge: 'dsqa.v3.judge.', extra: 'dsqa.v3.extra.', scan: 'dsqa.v3.scan.',
};

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/* ── 상태 ────────────────────────────────────────────── */
const S = {
  D: null, cues: [], gaps: [], items: [], extras: [],
  cur: -1, mode: 'clip', clip: [0, 30],
  judge: {}, filter: 'sus', query: '',
  autoNext: true, loop: false, rate: 1,
  scanned: false, scanBusy: false, pending: null,
};
const V = $('#video');

/* ── PIN ─────────────────────────────────────────────── */
async function sha256(str) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(str));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
const pinHash = (pin) => sha256(CONFIG.PIN_SALT + pin);
const expectedHash = async () => localStorage.getItem(K.pin) || CONFIG.PIN_HASH;
const authValid = () => Number(localStorage.getItem(K.auth) || 0) > Date.now();
const remember = () => localStorage.setItem(K.auth, String(Date.now() + CONFIG.REMEMBER_DAYS * 864e5));

async function tryUnlock(pin) {
  const [want, got] = [await expectedHash(), await pinHash(String(pin).trim())];
  if (got === want) { remember(); openApp(); return true; }
  return false;
}
function openApp() {
  $('#gate').style.display = 'none';
  $('#app').hidden = false;
  if (!S.D) boot();
}
function lockNow() {
  localStorage.removeItem(K.auth);
  pause();
  $('#app').hidden = true;
  $('#gate').style.display = 'grid';
  $('#pinInput').value = '';
  $('#pinInput').focus();
}

/* ── 유틸 ────────────────────────────────────────────── */
const pad = (n) => String(n).padStart(2, '0');
function mmss(sec) { sec = Math.max(0, Math.round(sec)); return `${pad(Math.floor(sec / 60))}:${pad(sec % 60)}`; }
function mmssd(sec) { sec = Math.max(0, sec); return `${pad(Math.floor(sec / 60))}:${(sec % 60).toFixed(1).padStart(4, '0')}`; }
function tcOf(sec) { sec = Math.max(0, Math.round(sec)); return `${pad(Math.floor(sec / 60))}:${pad(sec % 60)}`; }
function norm(w) { return String(w || '').replace(/[^0-9a-zA-Z가-힣]/g, '').toLowerCase(); }
function words(t) { return String(t || '').split(/\s+/).filter(Boolean); }
function toast(msg, ms = 2400) {
  const el = $('#toast');
  el.textContent = msg; el.classList.add('on');
  clearTimeout(toast._t); toast._t = setTimeout(() => el.classList.remove('on'), ms);
}

function diffWords(capText, sttText) {
  const a = words(capText), b = words(sttText);
  const na = a.map(norm), nb = b.map(norm);
  const n = na.length, m = nb.length;
  if (!n) return { a, ca: [], matched: 0, total: 0 };
  const dp = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      dp[i][j] = na[i] && na[i] === nb[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const ca = new Array(n).fill(false);
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (na[i] && na[i] === nb[j]) { ca[i] = true; i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) i++;
    else j++;
  }
  return { a, ca, matched: ca.filter(Boolean).length, total: n };
}

/* ── 데이터 로드 ─────────────────────────────────────── */
async function boot() {
  try {
    const idx = await (await fetch('data/index.json', { cache: 'no-store' })).json();
    const eps = (idx.episodes || []).sort((a, b) => Number(a.ep) - Number(b.ep));
    if (!eps.length) { toast('회차 데이터가 없습니다'); return; }
    const sel = $('#epSelect');
    sel.innerHTML = eps.map((e) => `<option value="${esc(e.file)}">${esc(e.ep)}화 · ${esc(e.title)}</option>`).join('');
    const saved = localStorage.getItem(K.ep);
    const pick = eps.some((e) => e.file === saved) ? saved : eps[eps.length - 1].file;
    sel.value = pick;
    sel.onchange = () => loadEpisode(sel.value);
    await loadEpisode(pick);
  } catch (err) {
    console.error(err);
    toast('데이터를 읽지 못했습니다: ' + err.message);
  }
}

let loadSeq = 0;
async function loadEpisode(file) {
  const seq = ++loadSeq;
  const d = await (await fetch('data/' + file, { cache: 'no-store' })).json();
  if (seq !== loadSeq) return;      // 늦게 도착한 이전 회차 응답은 버린다
  pause();
  S.D = d;
  localStorage.setItem(K.ep, file);
  S.cues = d.cues || [];
  S.gaps = (d.gaps || []).slice().sort((a, b) => a.s - b.s);
  S.items = (d.items || []).slice().sort((a, b) => a.t - b.t);
  S.extras = JSON.parse(localStorage.getItem(K.extra + d.ep) || '[]');
  S.judge = JSON.parse(localStorage.getItem(K.judge + d.ep) || '{}');
  S.cur = -1; S.mode = 'clip'; S.scanned = localStorage.getItem(K.scan + d.ep) === '1';
  S.filter = 'sus';
  S.query = ''; $('#q').value = '';

  // 영상
  const src = d.video_url || '';
  if (src) {
    V.src = src;
    V.load();
    $('#vidMsg').hidden = true;
    $('#vidMsg').classList.remove('err');
  } else {
    V.removeAttribute('src');
    V.load();
    $('#vidMsg').hidden = false;
    $('#vidMsg').textContent = '검수용 영상(preview.mp4)이 없습니다. JSON·이미지로만 검수할 수 있습니다.';
    $('#vidMsg').classList.add('err');
  }

  // 상단
  const drv = $('#btnDrive');
  if (d.drive_url) { drv.href = d.drive_url; drv.hidden = false; } else drv.hidden = true;
  $('#scanSub').textContent = `자막 ${S.cues.length}블록 · 발화 대조 ${S.scanned ? '완료' : '대기'}`;
  setMode('clip', true);
  renderRules();
  renderTabs();
  renderList();
  renderSheet();
  renderStats();
  updateCaption(true);
  if (S.scanned) { revealScan(true); selectFirst(false); }
  else { showEmptyList(); }
}

const allItems = () => S.items.concat(S.extras).sort((a, b) => a.t - b.t);
const verdictOf = (id) => (S.judge[id] || {}).v || null;
function saveJudge() { localStorage.setItem(K.judge + S.D.ep, JSON.stringify(S.judge)); }
function saveExtras() { localStorage.setItem(K.extra + S.D.ep, JSON.stringify(S.extras)); }

/* ── 모드 · 구간 선택 ────────────────────────────────── */
function setMode(m, silent) {
  S.mode = m;
  const clipMode = m === 'clip';
  $('#modeBadge').textContent = clipMode ? '30초 집중' : '풀영상';
  $$('.modes button').forEach((b) => b.classList.toggle('on', b.dataset.mode === m));
  $('#btnExtend').textContent = clipMode ? '풀영상 이어보기' : '30초 집중으로';
  if (!clipMode) {
    S.clip = [0, S.D ? S.D.duration : 0];
    $('#itemBadge').hidden = true;
  }
  updateCaption(true);
  if (!silent) renderList();
}

function visibleItems() {
  const q = S.query.trim().toLowerCase();
  return allItems().filter((it) => {
    const v = verdictOf(it.id);
    if (S.filter === 'sus' && it.kind === 'chapter') return false;
    if (S.filter === 'chapter' && it.kind !== 'chapter') return false;
    if (S.filter === 'fix' && v !== 'fix') return false;
    if (!q) return true;
    const hay = [it.tc, it.caption, it.stt, (it.types || []).join(' '), (S.judge[it.id] || {}).note || '', it.kind].join(' ').toLowerCase();
    if (hay.includes(q)) return true;
    const dig = q.replace(/[^0-9]/g, '');
    if (dig.length >= 3 && String(Math.round(it.t)).includes(dig)) return true;
    return false;
  });
}

function selectItem(i, autoplay = true) {
  const list = visibleItems();
  const it = list[i];
  if (!it) return;
  S.cur = allItems().findIndex((x) => x.id === it.id);
  if (S.mode !== 'clip') setMode('clip', true);
  const start = Math.max(0, it.t - CONFIG.CLIP_PRE);
  S.clip = [start, Math.min(S.D.duration, start + CONFIG.CLIP_LEN)];
  seekTo(start);
  $('#itemBadge').hidden = false;
  $('#itemBadge').textContent = `${i + 1} / ${list.length}`;
  renderList(false);
  updateCaption(true);
  if (autoplay) play();
  scrollRowIntoView(it.id);
}

function selectFirst(autoplay = true) {
  const list = visibleItems();
  if (!list.length) return;
  const firstUnjudged = list.findIndex((it) => !verdictOf(it.id));
  selectItem(firstUnjudged < 0 ? 0 : firstUnjudged, autoplay);
}

function scrollRowIntoView(id) {
  const el = $(`.row[data-id="${CSS.escape(id)}"]`);
  if (el && el.scrollIntoView) el.scrollIntoView({ block: 'nearest' });
}

/* ── 재생 제어 ───────────────────────────────────────── */
function play() { V.play().catch(() => { $('#bigPlay').hidden = false; }); }
function pause() { try { V.pause(); } catch { } }
function togglePlay() { V.paused ? play() : pause(); }
function clipLen() { return Math.max(0.1, S.clip[1] - S.clip[0]); }
function seekTo(t) {
  const target = Math.max(0, Math.min(t, (S.D ? S.D.duration : t) - 0.05));
  S.pending = target;            // 메타데이터가 늦게 와도 이 지점으로 다시 맞춘다
  try { V.currentTime = target; } catch { }
}
function seekBy(d) {
  const base = S.mode === 'clip' ? S.clip : [0, S.D.duration];
  const t = Math.min(base[1] - 0.05, Math.max(base[0], V.currentTime + d));
  seekTo(t);
}

/* ── 실시간 자막 ─────────────────────────────────────── */
function cueAt(t) {
  let lo = 0, hi = S.cues.length - 1, best = -1;
  while (lo <= hi) { const m = (lo + hi) >> 1; if (S.cues[m].s <= t) { best = m; lo = m + 1; } else hi = m - 1; }
  // 자막 사이 0.3초 미만 틈은 앞 자막을 그대로 유지(경계에서 깜빡이며 '자막 없음'이 뜨지 않게)
  for (let i = best; i >= 0 && i >= best - 6; i--) if (t <= S.cues[i].e + 0.34) return i;
  return -1;
}
function gapAt(t) {
  let lo = 0, hi = S.gaps.length - 1, best = -1;
  while (lo <= hi) { const m = (lo + hi) >> 1; if (S.gaps[m].s <= t) { best = m; lo = m + 1; } else hi = m - 1; }
  if (best >= 0 && t <= S.gaps[best].e) return S.gaps[best];
  return null;
}

let lastRender = { cue: -2, item: -2, text: '' };
function updateCaption(force) {
  if (!S.D) return;
  const t = V.currentTime || 0;
  const ci = cueAt(t);
  const it = S.cur >= 0 ? allItems()[S.cur] : null;

  // ── 자막 본문 ──
  if (force || ci !== lastRender.cue || (it && it.id !== lastRender.item)) {
    const body = $('#lcBody'), meta = $('#lcSpk'), timeEl = $('#lcTime'), sub = $('#lcSub'), cap = $('#livecap');
    cap.classList.remove('sus', 'ok');
    if (ci < 0) {
      const g = gapAt(t);
      body.className = 'lc-body';
      if (g && g.kind === 'chapter') {
        body.classList.add('chapter');
        body.textContent = `🎬 소제목 카드 — ${g.label || ''}`.trim();
        meta.textContent = '소제목'; meta.className = 'lc-spk';
        timeEl.textContent = `${mmssd(g.s)} – ${mmssd(g.e)}`;
        sub.innerHTML = '이 구간은 음성이 없는 카드 구간입니다. 자막이 밀리면 바로 여기서 드러납니다.';
      } else if (g) {
        body.classList.add('mute');
        body.textContent = `(무음 · ${(g.e - g.s).toFixed(1)}초)`;
        meta.textContent = '무음'; meta.className = 'lc-spk';
        timeEl.textContent = `${mmssd(g.s)} – ${mmssd(g.e)}`;
        sub.textContent = '음성이 없는 구간입니다.';
      } else {
        body.classList.add('mute');
        body.textContent = '(자막 없음)';
        meta.textContent = '—'; meta.className = 'lc-spk';
        timeEl.textContent = mmssd(t);
        sub.textContent = '';
      }
    } else {
      const c = S.cues[ci];
      body.className = 'lc-body';
      if (c.flag === 'sus') cap.classList.add('sus'); else if (c.flag === null) cap.classList.add('ok');
      body.innerHTML = c.lines.map((l) => `<span class="ln">${esc(l)}</span>`).join('');
      meta.textContent = c.spk === 'F' ? '👩 여성' : '👨 남성';
      meta.className = 'lc-spk ' + (c.spk === 'F' ? 'f' : 'm');
      meta.style.color = c.color || '';
      timeEl.textContent = `${mmssd(c.s)} – ${mmssd(c.e)}`;
      // STT 대조
      if (c.stt) {
        const d = diffWords(c.text, c.stt);
        const pct = d.total ? Math.round((d.matched / d.total) * 100) : 0;
        const bad = c.flag === 'sus';
        const txt = d.a.map((w, i) => (d.ca[i] ? esc(w) : `<b class="miss">${esc(w)}</b>`)).join(' ');
        sub.innerHTML = `🎙 <b>발화</b> ${bad ? `<span style="color:var(--amber)">일치 ${pct}%</span>` : `${pct}%`} · ${txt}`;
      } else {
        sub.innerHTML = '🎙 전사 없음 — 소리로 직접 확인하세요';
      }
    }
    $('#lcRate').textContent = `${S.rate}x`;
    lastRender = { cue: ci, item: it ? it.id : null };
  }

  // ── 의심 지점 배지 ──
  if (it && S.mode === 'clip') {
    const near = t >= it.t - 1.0 && t <= Math.max(it.end || it.t + 2, it.t + 2) + 0.6;
    const passed = t > it.t;
    const flag = $('#lcFlag');
    if (near) {
      flag.hidden = false;
      flag.textContent = passed ? '⚠️ 의심 지점 지남' : '⚠️ 의심 지점';
    } else flag.hidden = true;
  } else $('#lcFlag').hidden = true;

  // ── 진행바 ──
  const base = S.mode === 'clip' ? S.clip : [0, S.D.duration];
  const rel = Math.max(0, t - base[0]);
  const len = Math.max(0.1, base[1] - base[0]);
  const p = Math.min(100, (rel / len) * 100);
  $('#barFill').style.width = p + '%';
  $('#barHead').style.left = p + '%';
  $('#tNow').textContent = mmss(rel);
  $('#tEnd').textContent = '/ ' + mmss(len);
  $('#tFull').textContent = '본편 ' + mmss(t);
}

/* ── 영상 이벤트 ─────────────────────────────────────── */
function bindVideo() {
  V.addEventListener('loadedmetadata', () => {
    $('#vidMsg').hidden = true;
    if (S.pending != null && Math.abs(V.currentTime - S.pending) > 0.3) { try { V.currentTime = S.pending; } catch { } }
    updateCaption(true);
  });
  V.addEventListener('canplay', () => {
    if (S.pending != null && Math.abs(V.currentTime - S.pending) > 1) { try { V.currentTime = S.pending; } catch { } }
  });
  V.addEventListener('error', () => {
    $('#vidMsg').hidden = false;
    $('#vidMsg').className = 'vidmsg err';
    $('#vidMsg').textContent = '영상을 불러오지 못했습니다. 파일(pages 100MB 제한)과 네트워크를确认하세요.'.replace('确认', '확인');
  });
  V.addEventListener('play', () => {
    $('#btnPlay').textContent = '❚❚';
    $('#bigPlay').hidden = true;
    loopRAF(true);
  });
  V.addEventListener('pause', () => { $('#btnPlay').textContent = '▶'; loopRAF(false); updateCaption(true); });
  V.addEventListener('timeupdate', () => {
    if (S.pending != null && Math.abs(V.currentTime - S.pending) < 0.6) S.pending = null;
    updateCaption(false);
    if (S.mode === 'clip' && !V.paused && V.currentTime >= S.clip[1] - 0.06) {
      if (S.loop) { V.currentTime = S.clip[0]; }
      else { V.pause(); V.currentTime = S.clip[1] - 0.05; updateCaption(true); }
    }
  });
  V.addEventListener('seeking', () => updateCaption(false));
  V.addEventListener('click', (e) => { if (e.target.id !== 'video') return; togglePlay(); });
  V.addEventListener('ratechange', () => updateCaption(true));
}
let rafOn = false;
function loopRAF(on) {
  if (on && !rafOn) {
    rafOn = true;
    const step = () => { if (!rafOn) return; updateCaption(false); requestAnimationFrame(step); };
    requestAnimationFrame(step);
  } else if (!on) rafOn = false;
}

/* ── 스캔 ───────────────────────────────────────────── */
const SCAN_STEPS = [
  [8, '영상 타임라인 읽는 중…'],
  [24, '자막 블록을 발화와 대조하는 중…'],
  [46, '싱크·오탈자 후보 표시 중…'],
  [68, '소제목 카드 구간 확인 중…'],
  [86, '의심 구간 정리 중…'],
  [100, '완료'],
];
function runScan() {
  if (!S.D || S.scanBusy) return;
  S.scanBusy = true;
  $('#scanProg').hidden = false;
  $('#scanStats').hidden = true;
  $('#scanTitle').textContent = '스캔 중…';
  $('#list').innerHTML = '';
  let i = 0;
  const tick = () => {
    if (!S.scanBusy) return;
    if (i >= SCAN_STEPS.length) { finishScan(); return; }
    const [p, msg] = SCAN_STEPS[i++];
    $('#spfill').style.width = p + '%';
    $('#scanStep').textContent = msg;
    setTimeout(tick, p === 100 ? 200 : 240);
  };
  tick();
}
function finishScan() {
  S.scanBusy = false;
  localStorage.setItem(K.scan + S.D.ep, '1');
  S.scanned = true;
  $('#scanProg').hidden = true;
  revealScan();
  renderTabs();
  renderList();
  renderStats();
  selectFirst();
  toast(`의심 구간 ${allItems().filter((i) => i.kind !== 'chapter').length}곳 · 소제목 ${allItems().filter((i) => i.kind === 'chapter').length}곳을 추렸습니다`);
}
function revealScan(fast) {
  S.scanned = true;
  $('#scanTitle').textContent = '의심 구간 스캔 완료';
  $('#scanSub').textContent = `자막 ${S.cues.length}블록 · 발화 대조 ${S.D ? (S.D.stats && Math.round(S.D.stats.match * 100)) + '%' : ''}`;
  $('#scanStats').hidden = false;
  $('#btnScan').textContent = '🔍 다시 스캔';
  $('#btnScan2').textContent = '🔁 다시';
  $('#listEmpty') && $('#listEmpty').remove();
}
function showEmptyList() {
  $('#list').innerHTML = '<div class="list-empty" id="listEmpty"><p>🔍 <b>의심 구간 자동 스캔</b>을 누르면<br>영상에서 바로 확인할 곳만 추려냅니다.</p></div>';
  $('#scanStats').hidden = true;
}

/* ── 판정 ───────────────────────────────────────────── */
function currentItem() {
  if (S.cur >= 0) return allItems()[S.cur] || null;
  return null;
}
function itemAtNow() {
  const t = V.currentTime;
  const it = allItems().find((x) => x.kind !== 'chapter' && t >= x.t - 1.2 && t <= (x.end || x.t) + 1.2);
  if (it) return it;
  const ci = cueAt(t);
  if (ci < 0) return null;
  const c = S.cues[ci];
  const id = `mark-${Math.round(c.s * 10)}`;
  let m = S.extras.find((x) => x.id === id);
  if (!m) {
    m = {
      id, t: c.s, end: c.e, tc: tcOf(c.s), kind: 'manual', severity: 'mid',
      speaker: c.spk, speakerName: c.spk === 'F' ? '여성' : '남성', color: c.color,
      types: ['직접 지적'], caption: c.text, captionLines: c.lines, stt: c.stt || '', chapter: null,
    };
    S.extras.push(m); saveExtras();
    S.items.length && renderTabs();
  }
  return m;
}

function mark(v) {
  if (!S.D) return;
  const it = S.mode === 'clip' ? (currentItem() || itemAtNow()) : (itemAtNow() || currentItem());
  if (!it) { toast('지금 위치에 자막이 없습니다'); return; }
  const cur = S.judge[it.id] || {};
  if (cur.v === v && v !== 'mark') delete S.judge[it.id];
  else S.judge[it.id] = { v: v === 'mark' ? 'fix' : v, types: cur.types || [], note: cur.note || '', tc: it.tc, t: it.t, savedAt: Date.now() };
  saveJudge();
  renderTabs(); renderStats(); renderList(); renderSheet();
  if ((v === 'fix' || v === 'mark') && window.matchMedia('(min-width:761px)').matches) openNote(it.id);
  const label = v === 'ok' ? '이상 없음' : v === 'fix' ? '수정 필요' : '수정 구간으로 찍음';
  toast(`${it.tc} · ${label}`);
  if (S.autoNext && S.mode === 'clip' && (v === 'ok' || v === 'fix')) nextUnjudged();
}

function nextUnjudged() {
  const list = visibleItems();
  if (!list.length) return;
  let start = list.findIndex((x) => x.id === (currentItem() || {}).id);
  for (let k = 1; k <= list.length; k++) {
    const j = (Math.max(0, start) + k) % list.length;
    if (!verdictOf(list[j].id)) { selectItem(j, true); return; }
  }
  toast('이 탭의 구간을 모두 판정했습니다 🎉');
}
function nextItem(d) {
  const list = visibleItems();
  if (!list.length) return;
  let i = list.findIndex((x) => x.id === (currentItem() || {}).id);
  i = i < 0 ? 0 : (i + d + list.length) % list.length;
  selectItem(i, true);
}

function openNote(id) {
  const el = $(`.row[data-id="${CSS.escape(id)}"] .note`);
  if (el) { el.focus(); el.scrollIntoView({ block: 'nearest' }); }
}

/* ── 리스트 ─────────────────────────────────────────── */
function renderTabs() {
  const all = allItems();
  $('#cSus').textContent = all.filter((i) => i.kind !== 'chapter').length;
  $('#cCh').textContent = all.filter((i) => i.kind === 'chapter').length;
  $('#cFix').textContent = all.filter((i) => verdictOf(i.id) === 'fix').length;
  $('#cAll').textContent = all.length;
  $$('.tab').forEach((t) => t.classList.toggle('on', t.dataset.filter === S.filter));
}
function renderStats() {
  const all = allItems();
  $('#stSus').textContent = all.filter((i) => i.kind !== 'chapter').length;
  $('#stCh').textContent = all.filter((i) => i.kind === 'chapter').length;
  $('#stFix').textContent = all.filter((i) => verdictOf(i.id) === 'fix').length;
  $('#stDone').textContent = `${all.filter((i) => verdictOf(i.id)).length}/${all.length}`;
}
function rowHTML(it, n) {
  const v = verdictOf(it.id);
  const j = S.judge[it.id] || {};
  const kindLabel = it.kind === 'chapter' ? '소제목' : it.kind === 'manual' ? '직접' : (it.types && it.types[0]) || '불일치';
  const sev = it.severity || 'mid';
  const cur = currentItem();
  const on = cur && cur.id === it.id ? ' on' : '';
  const done = v === 'ok' ? ' done-ok' : v === 'fix' ? ' done-fix' : '';
  return `
  <div class="row${on}${done}" data-id="${esc(it.id)}" role="button" tabindex="0">
    <span class="n">${n}</span>
    <div class="mid">
      <div class="top">
        <span class="tc">${esc(it.tc)}</span>
        <span class="kind ${esc(it.kind === 'chapter' ? 'chapter' : it.kind === 'manual' ? 'manual' : 'mismatch')}">${esc(kindLabel)}</span>
        <span class="sev ${esc(sev)}">${sev === 'high' ? '높음' : sev === 'mid' ? '중간' : '낮음'}</span>
      </div>
      <div class="txt">${esc((it.caption || (it.chapter && it.chapter.label) || '').slice(0, 90))}</div>
      ${v ? `<span class="vd ${v}">${v === 'ok' ? '✓ 이상 없음' : '✏️ 수정 필요'}</span>` : ''}
      ${v === 'fix' ? `<textarea class="note" data-note="${esc(it.id)}" placeholder="수정 메모 (예: '의문이 하나 생깁니다' 로 교체)">${esc(j.note || '')}</textarea>` : ''}
    </div>
  </div>`;
}
function renderList() {
  if (!S.D || !S.scanned) return;
  const list = visibleItems();
  const box = $('#list');
  // 메모를 쓰는 중이면 다시 그린 뒤에도 같은 칸에 포커스를 돌려준다
  const act = document.activeElement;
  const focusId = act && act.dataset && act.dataset.note ? act.dataset.note : null;
  const caret = focusId ? act.selectionStart : null;
  if (!list.length) {
    box.innerHTML = `<div class="list-empty" id="listEmpty"><p>이 조건에 맞는 구간이 없습니다.<br>탭을 바꾸거나 다시 스캔해 보세요.</p></div>`;
    return;
  }
  box.innerHTML = list.map((it, i) => rowHTML(it, i + 1)).join('');
  $$('.row', box).forEach((row) => {
    row.addEventListener('click', (e) => {
      if (e.target.matches('textarea')) return;
      const i = list.findIndex((x) => x.id === row.dataset.id);
      if (i >= 0) selectItem(i, true);
    });
    row.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); row.click(); }
    });
  });
  $$('textarea[data-note]', box).forEach((ta) => {
    let tmr;
    ta.addEventListener('click', (e) => e.stopPropagation());
    ta.addEventListener('input', () => {
      clearTimeout(tmr);
      tmr = setTimeout(() => {
        const id = ta.dataset.note;
        const j = S.judge[id] || { v: 'fix', types: [] };
        j.note = ta.value; S.judge[id] = j;
        saveJudge(); renderSheet();
      }, 180);
    });
  });
  if (focusId) {
    const back = $(`textarea[data-note="${CSS.escape(focusId)}"]`);
    if (back) { back.focus(); if (caret != null) { try { back.setSelectionRange(caret, caret); } catch { } } }
  }
  const badge = $('#itemBadge');
  if (S.cur >= 0 && S.mode === 'clip') {
    const idx = list.findIndex((x) => x.id === (allItems()[S.cur] || {}).id);
    if (idx >= 0) { badge.hidden = false; badge.textContent = `${idx + 1} / ${list.length}`; }
  }
}

/* ── 지시서 ─────────────────────────────────────────── */
function ts(d = new Date()) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
function fixList() { return allItems().filter((i) => verdictOf(i.id) === 'fix'); }
function fixText() {
  const items = fixList();
  const all = allItems();
  const judged = all.filter((i) => verdictOf(i.id)).length;
  const head = [
    `[${S.D.ep}화] ${S.D.title} — 수정 지시서`,
    `판정 ${judged}/${all.length} · 수정 ${items.length}건 · ${ts()}`,
    S.D.drive_url ? `최종본(드라이브): ${S.D.drive_url}` : '',
    '',
  ].filter((x) => x !== '').join('\n');
  if (!items.length) return head + '\n수정 요청된 구간이 없습니다.';
  const body = items.map((it, n) => {
    const j = S.judge[it.id] || {};
    const types = (j.types || []).length ? j.types.join('·') : it.kind === 'chapter' ? '소제목' : '자막·싱크';
    const lines = [`${n + 1}. ${it.tc} [${types}]`];
    if (it.kind === 'chapter' && it.chapter) lines.push(`   소제목: ${it.chapter.label} · ${(it.chapter.card_len || 0).toFixed(1)}초`);
    else if (it.caption) lines.push(`   자막: ${it.caption}`);
    if (it.stt) lines.push(`   발화: ${it.stt}`);
    if (j.note) lines.push(`   → 수정: ${j.note}`);
    return lines.join('\n');
  });
  return head + '\n' + body.join('\n\n');
}
function renderSheet() {
  const t = fixText();
  $('#fixPreview').textContent = t;
  $('#fixCount').textContent = fixList().length;
  $('#btnDriveSend').disabled = false;
}

async function copyText(txt, msg) {
  try { await navigator.clipboard.writeText(txt); }
  catch {
    const ta = document.createElement('textarea');
    ta.value = txt; document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); } catch { toast('복사에 실패했습니다'); ta.remove(); return; }
    ta.remove();
  }
  toast(msg);
}
const copyFix = () => copyText(fixText(), '수정 지시서를 복사했습니다 · 붙여넣기 하세요');

function drivePayload() {
  return {
    tool: 'Denny Studio QA',
    version: CONFIG.VERSION,
    exportedAt: new Date().toISOString(),
    episode: { ep: S.D.ep, title: S.D.title, series: S.D.series, duration: S.D.duration, drive_url: S.D.drive_url || null },
    summary: {
      items: allItems().length,
      judged: allItems().filter((i) => verdictOf(i.id)).length,
      fix: fixList().length,
      ok: allItems().filter((i) => verdictOf(i.id) === 'ok').length,
      match: S.D.stats ? S.D.stats.match : null,
    },
    fixes: fixList().map((it) => ({
      tc: it.tc, t: it.t, kind: it.kind, caption: it.caption, stt: it.stt,
      note: (S.judge[it.id] || {}).note || '', types: (S.judge[it.id] || {}).types || [],
    })),
    text: fixText(),
  };
}
function downloadJSON() {
  const payload = drivePayload();
  const name = `ep${S.D.ep}_qa_${new Date().toISOString().slice(0, 19).replace(/[:T-]/g, '')}`;
  for (const [ext, body, type] of [['.json', JSON.stringify(payload, null, 2), 'application/json'], ['.txt', fixText(), 'text/plain']]) {
    const blob = new Blob([body], { type });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = name + ext; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }
  toast('수정 지시서 .json · .txt 를 저장했습니다');
}

async function sendDrive() {
  const url = hookUrl();
  if (!url) {
    toast('드라이브 웹훅이 없습니다 · ⚙ 에서 넣거나 파일로 저장하세요', 3200);
    openSettings();
    return;
  }
  if (!fixList().length) { toast('수정 필요로 찍은 구간이 없습니다'); return; }
  const btn = $('#btnDriveSend');
  const old = btn.textContent;
  btn.disabled = true; btn.textContent = '⏳ 보내는 중…';
  const body = JSON.stringify(drivePayload());
  try {
    // Apps Script 는 CORS 헤더를 주지 않으므로 text/plain + no-cors 로 보낸다(요청은 그대로 도착).
    await fetch(url, { method: 'POST', mode: 'no-cors', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body });
    toast('드라이브로 전송했습니다 · 폴더 Denny_QA_수정지시서 확인', 3600);
  } catch (err) {
    toast('전송 실패: ' + err.message + ' · JSON 저장으로 대체하세요', 4000);
  } finally {
    btn.disabled = false; btn.textContent = old;
  }
}

/* ── 기준 배지 ─────────────────────────────────────── */
function renderRules() {
  const rules = (S.D.rules || []).map((r) => {
    if (r.id === 'final_pass') {
      const all = allItems();
      const judged = all.filter((i) => verdictOf(i.id)).length;
      const pct = all.length ? Math.round((judged / all.length) * 100) : 0;
      return { ...r, status: pct === 100 ? 'pass' : 'manual', metric: `${judged}/${all.length} (${pct}%)` };
    }
    return r;
  });
  const ic = { pass: '✓', warn: '!', fail: '✕', manual: '◎' };
  const c = { pass: 0, warn: 0, fail: 0, manual: 0 };
  rules.forEach((r) => c[r.status]++);
  $('#rulesSum').textContent = `통과 ${c.pass} · 주의 ${c.warn} · 미달 ${c.fail}`;
  $('#rules').innerHTML = rules.map((r, i) => `
    <button class="rule ${esc(r.status)}" data-rule="${i}">
      <span class="ic">${ic[r.status]}</span><span>${esc(r.label)}</span><small>${esc(r.metric || '')}</small>
    </button>`).join('');
  $$('#rules .rule').forEach((b) => b.addEventListener('click', () => {
    const r = rules[Number(b.dataset.rule)];
    const d = $('#ruleDetail');
    d.hidden = false;
    d.innerHTML = `<b style="color:#dbe7f3">${esc(r.label)}</b> — ${esc(r.detail || '')}`;
  }));
}

/* ── 설정 · 모달 ─────────────────────────────────────── */
const GS_CODE = `/** Denny Studio QA → Google Drive 저장 (Apps Script 웹 앱) */
// 1) https://script.google.com → 새 프로젝트 → 이 코드를 붙여넣기
// 2) FOLDER_NAME 폴더는 자동 생성됩니다(원하면 FOLDER_ID 지정)
// 3) 배포 → 새 배포 → 유형: 웹 앱 / 실행: 나 / 액세스: 모든 사용자
// 4) 배포 URL(.../exec)을 QA 설정의 '웹훅 URL'에 붙여넣기

const FOLDER_NAME = 'Denny_QA_수정지시서';
const FOLDER_ID   = '';   // 비우면 이름으로 찾거나 새로 만듭니다

function doPost(e) {
  try {
    const body = (e && e.postData && e.postData.contents) || '{}';
    const d = JSON.parse(body);
    const ep = String(d.episode ? d.episode.ep : (d.ep || ''));
    const stamp = Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyyMMdd_HHmmss');
    const base = 'ep' + ep + '_qa_' + stamp;
    const folder = getFolder_(ep);
    folder.createFile(base + '.json', body, 'application/json');
    folder.createFile(base + '.txt', d.text || '', 'text/plain');
    return ContentService
      .createTextOutput(JSON.stringify({ ok: true, folder: folder.getName(), name: base }))
      .setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    return ContentService
      .createTextOutput(JSON.stringify({ ok: false, error: String(err) }))
      .setMimeType(ContentService.MimeType.JSON);
  }
}

function getFolder_(ep) {
  if (FOLDER_ID) return DriveApp.getFolderById(FOLDER_ID);
  const name = FOLDER_NAME;
  const it = DriveApp.getFoldersByName(name);
  return it.hasNext() ? it.next() : DriveApp.createFolder(name);
}

function doGet() {
  return ContentService.createTextOutput(JSON.stringify({ ok: true, app: 'Denny Studio QA' }))
    .setMimeType(ContentService.MimeType.JSON);
}`;

const hookUrl = () => (localStorage.getItem(K.hook) || CONFIG.HOOK || '').trim();

function openSettings() {
  $('#hookUrl').value = hookUrl();
  $('#gsCode').textContent = GS_CODE;
  $('#modal').hidden = false;
  $('#mSettings').hidden = false;
}
function closeModal() { $('#modal').hidden = true; }

/* ── 이벤트 바인딩 ──────────────────────────────────── */
function bindUI() {
  $('#gateForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!(await tryUnlock($('#pinInput').value))) {
      $('#gateMsg').textContent = 'PIN 이 맞지 않습니다.';
      $('#pinInput').classList.add('shake');
      setTimeout(() => $('#pinInput').classList.remove('shake'), 400);
    }
  });
  $('#btnLock').addEventListener('click', lockNow);
  $('#btnSettings').addEventListener('click', openSettings);
  $$('[data-close]').forEach((b) => b.addEventListener('click', closeModal));

  // 스캔
  $('#btnScan').addEventListener('click', runScan);
  $('#btnScan2').addEventListener('click', runScan);
  $('#mScan').addEventListener('click', runScan);

  // 모드
  $$('.modes button').forEach((b) => b.addEventListener('click', () => {
    const m = b.dataset.mode;
    if (m === S.mode) return;
    if (m === 'clip') {
      // 현재 위치에서 30초 창을 새로 잡는다
      setMode('clip', true);
      const st = Math.max(0, V.currentTime - 6);
      S.clip = [st, Math.min(S.D.duration, st + CONFIG.CLIP_LEN)];
      updateCaption(true);
    } else {
      setMode('full');
    }
  }));
  $('#btnExtend').addEventListener('click', () => {
    if (S.mode === 'clip') { setMode('full'); play(); }
    else { setMode('clip', true); const it = currentItem(); if (it) selectItem(visibleItems().findIndex((x) => x.id === it.id), true); }
  });

  // 재생
  $('#btnPlay').addEventListener('click', togglePlay);
  $('#bigPlay').addEventListener('click', play);
  $$('[data-seek]').forEach((b) => b.addEventListener('click', () => seekBy(Number(b.dataset.seek))));
  $('#btnLoop').addEventListener('click', () => {
    S.loop = !S.loop;
    $('#btnLoop').classList.toggle('on', S.loop);
    $('#btnLoop').setAttribute('aria-pressed', String(S.loop));
    toast(S.loop ? '30초 구간 반복' : '반복 해제');
  });
  $$('.rates button').forEach((b) => b.addEventListener('click', () => {
    S.rate = Number(b.dataset.rate);
    V.playbackRate = S.rate;
    $$('.rates button').forEach((x) => x.classList.toggle('on', x === b));
    updateCaption(true);
  }));
  const barSeek = (e) => {
    const r = $('#barTrack').getBoundingClientRect();
    const p = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
    const base = S.mode === 'clip' ? S.clip : [0, S.D.duration];
    seekTo(base[0] + p * (base[1] - base[0]));
    updateCaption(true);
  };
  let dragging = false;
  $('#barTrack').addEventListener('pointerdown', (e) => { dragging = true; barSeek(e); });
  window.addEventListener('pointermove', (e) => { if (dragging) barSeek(e); });
  window.addEventListener('pointerup', () => { dragging = false; });

  // 판정
  $$('.vb').forEach((b) => b.addEventListener('click', () => mark(b.dataset.v)));
  $('#autoNext').addEventListener('change', (e) => { S.autoNext = e.target.checked; });

  // 탭 / 검색
  $$('.tab').forEach((t) => t.addEventListener('click', () => {
    S.filter = t.dataset.filter;
    renderTabs(); renderList();
    const list = visibleItems();
    if (list.length) selectItem(0, false);
  }));
  $('#q').addEventListener('input', (e) => { S.query = e.target.value; renderList(); });

  // 지시서
  $('#btnCopy').addEventListener('click', copyFix);
  $('#mCopy').addEventListener('click', copyFix);
  $('#btnDriveSend').addEventListener('click', sendDrive);
  $('#mDrive').addEventListener('click', sendDrive);
  $('#btnJson').addEventListener('click', downloadJSON);

  // 기준 접기
  $('#rulesToggle').addEventListener('click', () => {
    const open = $('#rules').hidden;
    $('#rules').hidden = !open;
    $('#rulesToggle').setAttribute('aria-expanded', String(open));
    if (!open) $('#ruleDetail').hidden = true;
  });

  // 설정
  $('#hookSave').addEventListener('click', () => {
    const v = $('#hookUrl').value.trim();
    if (v && !/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec/.test(v)) { toast('Apps Script 배포 URL(.../exec)을 넣어주세요'); return; }
    localStorage.setItem(K.hook, v);
    toast(v ? '웹훅을 저장했습니다' : '기본 웹훅(연결된 Denny QA Drive)을 씁니다');
  });
  $('#hookTest').addEventListener('click', async () => {
    const v = $('#hookUrl').value.trim();
    if (!v) { toast('URL 을 먼저 넣어주세요'); return; }
    try {
      const r = await fetch(v, { method: 'GET', cache: 'no-store' });
      const j = await r.json();
      toast(j.ok ? '연결 OK · ' + (j.app || 'Apps Script') : '응답 이상: ' + JSON.stringify(j));
    } catch (e) { toast('연결 확인 실패(CORS 일 수 있습니다) · 전송은 시도해 보세요', 3200); }
  });
  $('#gsCopy').addEventListener('click', () => copyText(GS_CODE, 'Apps Script 코드를 복사했습니다'));
  $('#savePin').addEventListener('click', async () => {
    const v = $('#newPin').value.trim();
    if (!/^\d{4,12}$/.test(v)) { toast('숫자 4~12자리로 입력하세요'); return; }
    localStorage.setItem(K.pin, await pinHash(v));
    remember(); $('#newPin').value = ''; toast('PIN 을 저장했습니다');
  });
  $('#resetPin').addEventListener('click', () => { localStorage.removeItem(K.pin); toast('기본 PIN 으로 되돌렸습니다'); });
  $('#clearJudge').addEventListener('click', () => {
    if (!confirm('이 회차의 판정·메모를 모두 지웁니다. 계속할까요?')) return;
    S.judge = {}; S.extras = []; saveJudge(); saveExtras();
    renderTabs(); renderStats(); renderList(); renderSheet(); renderRules();
    closeModal(); toast('판정을 지웠습니다');
  });

  // 단축키
  document.addEventListener('keydown', (e) => {
    if ($('#app').hidden || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.target.matches('input, textarea, select')) return;
    const k = e.key.toLowerCase();
    if (e.key === 'Escape') { closeModal(); return; }
    if (e.key === ' ' || k === 'k') { e.preventDefault(); togglePlay(); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); seekBy(-3); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); seekBy(3); }
    else if (e.key === '1') { e.preventDefault(); mark('ok'); }
    else if (e.key === '2') { e.preventDefault(); mark('fix'); }
    else if (k === 'm') { e.preventDefault(); mark('mark'); }
    else if (k === 'j') { e.preventDefault(); nextItem(e.shiftKey ? -1 : 1); }
    else if (k === 'f') { e.preventDefault(); $('#btnExtend').click(); }
    else if (k === 's') { e.preventDefault(); runScan(); }
  });
}

/* ── 시작 ───────────────────────────────────────────── */
(async function start() {
  bindVideo();
  bindUI();
  if (authValid()) { openApp(); return; }
  const k = new URLSearchParams(location.search).get('k');
  if (k && (await tryUnlock(k))) return;
  $('#gate').style.display = 'grid';
  setTimeout(() => $('#pinInput').focus(), 60);
})();

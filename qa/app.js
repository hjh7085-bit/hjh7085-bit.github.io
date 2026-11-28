/* ============================================================
   Denny Studio QA — 검수 콘솔
   데이터: data/index.json → data/epXX.json (qa_builder.py 생성)
   판정·수동 구간은 localStorage 에 저장(기기별).
   ============================================================ */
'use strict';

/* ── 설정 ──────────────────────────────────────────────
   PIN 을 바꾸려면: 화면 오른쪽 위 ⚙ → 새 PIN 입력 → 저장.
   코드 기본값을 바꾸려면 아래 PIN_HASH 를 새 값으로 교체한다.
   새 해시 만들기: 콘솔에서  await pinHash('새PIN')  결과를 붙여넣기.
   (해시 = SHA-256( PIN_SALT + PIN ), 평문 PIN 은 코드에 남기지 않는다)
--------------------------------------------------------- */
const CONFIG = {
  PIN_SALT: 'denny-qa|',
  PIN_HASH: '1e903f1000b0c821525372c8bc9eaafa0f32cdfe7d37108d33f9427dbf88507e',
  REMEMBER_DAYS: 30,
};
const K = {
  pin: 'dsqa.pin', auth: 'dsqa.auth', ep: 'dsqa.ep', state: 'dsqa.state.', manual: 'dsqa.manual.',
};

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/* ── 상태 ────────────────────────────────────────────── */
let DATA = null;             // 현재 회차 데이터
let EP_FILE = null;          // 현재 회차 파일명
let JUDGE = {};              // id → {v:'ok'|'fix', types:[], note:''}
let MANUAL = [];             // 직접 추가 구간
let filter = 'all';
let query = '';
let selId = null;
let playing = null;          // 현재 재생 중인 audio 엘리먼트
let importedMode = false;

/* ── PIN ─────────────────────────────────────────────── */
async function sha256(str) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(str));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
async function pinHash(pin) { return sha256(CONFIG.PIN_SALT + pin); }
async function expectedHash() { return localStorage.getItem(K.pin) || CONFIG.PIN_HASH; }

function authValid() {
  const t = Number(localStorage.getItem(K.auth) || 0);
  return t > Date.now();
}
function remember() {
  localStorage.setItem(K.auth, String(Date.now() + CONFIG.REMEMBER_DAYS * 864e5));
}
function lockNow() {
  localStorage.removeItem(K.auth);
  $('#app').hidden = true;
  $('#gate').style.display = 'grid';
  $('#pinInput').value = '';
  $('#pinInput').focus();
}

async function tryUnlock(pin) {
  const want = await expectedHash();
  const got = await pinHash(String(pin).trim());
  if (got === want) { remember(); openApp(); return true; }
  return false;
}

function openApp() {
  $('#gate').style.display = 'none';
  $('#app').hidden = false;
  if (!DATA) boot();
}

/* ── 데이터 ──────────────────────────────────────────── */
async function boot() {
  try {
    const res = await fetch('data/index.json', { cache: 'no-store' });
    const idx = await res.json();
    const eps = (idx.episodes || []).sort((a, b) => Number(a.ep) - Number(b.ep));
    const sel = $('#epSelect');
    sel.innerHTML = eps.map((e) => `<option value="${esc(e.file)}">${esc(e.ep)}화 · ${esc(e.title)} (${esc(e.generated || '')})</option>`).join('');
    if (!eps.length) { toast('회차 데이터가 없습니다'); return; }
    const saved = localStorage.getItem(K.ep);
    const pickFile = eps.some((e) => e.file === saved) ? saved : eps[eps.length - 1].file;
    sel.value = pickFile;
    sel.addEventListener('change', () => loadEpisode(sel.value));
    await loadEpisode(pickFile);
  } catch (err) {
    console.error(err);
    toast('데이터를 읽지 못했습니다: ' + err.message);
  }
}

async function loadEpisode(file) {
  const res = await fetch('data/' + file, { cache: 'no-store' });
  DATA = await res.json();
  EP_FILE = file;
  importedMode = false;
  localStorage.setItem(K.ep, file);
  const key = `${K.state}${DATA.ep}`;
  JUDGE = JSON.parse(localStorage.getItem(key) || '{}');
  MANUAL = JSON.parse(localStorage.getItem(`${K.manual}${DATA.ep}`) || '[]');
  filter = 'all'; query = ''; $('#q').value = '';
  $$('.tab').forEach((t) => t.classList.toggle('on', t.dataset.filter === 'all'));
  selId = null;
  renderAll();
}

function saveJudge() { localStorage.setItem(`${K.state}${DATA.ep}`, JSON.stringify(JUDGE)); }
function saveManual() { localStorage.setItem(`${K.manual}${DATA.ep}`, JSON.stringify(MANUAL)); }

/* ── 유틸 ────────────────────────────────────────────── */
const pad = (n) => String(n).padStart(2, '0');
function mmss(sec) { sec = Math.max(0, Math.round(sec)); return `${pad(Math.floor(sec / 60))}:${pad(sec % 60)}`; }
function mss(sec) { sec = Math.max(0, Math.round(sec)); return `${Math.floor(sec / 60)}:${pad(sec % 60)}`; }
function hhmmss(sec) { sec = Math.max(0, Math.round(sec)); return `${pad(Math.floor(sec / 3600))}:${pad(Math.floor(sec % 3600 / 60))}:${pad(sec % 60)}`; }
function humanLen(sec) {
  const m = Math.floor(sec / 60), s = Math.round(sec % 60);
  return `${m}분 ${pad(s)}초`;
}
function norm(w) { return w.replace(/[^0-9a-zA-Z가-힣]/g, '').toLowerCase(); }
function words(t) { return String(t || '').split(/\s+/).filter(Boolean); }

function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.add('on');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.classList.remove('on'), 2200);
}

/* ── 단어 diff (LCS) ─────────────────────────────────── */
function diffWords(capText, sttText) {
  const a = words(capText), b = words(sttText);
  const na = a.map(norm), nb = b.map(norm);
  const n = na.length, m = nb.length;
  const dp = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = na[i] && na[i] === nb[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const ca = new Array(n).fill(false), cb = new Array(m).fill(false);
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (na[i] && na[i] === nb[j]) { ca[i] = cb[j] = true; i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) i++;
    else j++;
  }
  return { a, b, ca, cb, matched: ca.filter(Boolean).length, total: n };
}

function renderDiff(capText, sttText) {
  const d = diffWords(capText, sttText);
  const cap = d.a.map((w, i) => (d.ca[i] ? esc(w) : `<span class="diff">${esc(w)}</span>`)).join(' ');
  const stt = d.b.map((w, i) => (d.cb[i] ? esc(w) : `<span class="diff">${esc(w)}</span>`)).join(' ');
  const pct = d.total ? Math.round((d.matched / d.total) * 100) : 0;
  return { cap, stt, pct, matched: d.matched, total: d.total };
}

/* ── 목록 ────────────────────────────────────────────── */
function allItems() {
  const base = (DATA.items || []).slice();
  const manual = (MANUAL || []).map((m) => ({ ...m, manual: true }));
  return base.concat(manual).sort((x, y) => x.t - y.t);
}
function verdictOf(id) { return (JUDGE[id] || {}).v || null; }

function counts() {
  const items = allItems();
  return {
    all: items.length,
    sus: items.filter((i) => i.kind !== 'chapter').length,
    ch: items.filter((i) => i.kind === 'chapter').length,
    fix: items.filter((i) => verdictOf(i.id) === 'fix').length,
    done: items.filter((i) => verdictOf(i.id) === 'ok').length,
    judged: items.filter((i) => verdictOf(i.id)).length,
  };
}

function passesFilter(it) {
  const v = verdictOf(it.id);
  if (filter === 'suspect') return it.kind !== 'chapter';
  if (filter === 'chapter') return it.kind === 'chapter';
  if (filter === 'fix') return v === 'fix';
  if (filter === 'done') return v === 'ok';
  return true;
}
function matchesQuery(it) {
  if (!query) return true;
  const q = query.trim().toLowerCase();
  const hay = [
    it.tc, it.caption, it.stt, (it.types || []).join(' '), (JUDGE[it.id] || {}).note || '',
    it.chapter ? it.chapter.label : '', it.manual ? (it.note || '') : '',
  ].join(' ').toLowerCase();
  if (hay.includes(q)) return true;
  const digits = q.replace(/[^0-9]/g, '');
  if (digits.length >= 3) {
    // 735 → 07:35 / 0735 / 7분35초
    const want = digits.padStart(4, '0');
    const [mm, ss] = [want.slice(0, want.length - 2), want.slice(-2)];
    if (`${mm}:${ss}` === it.tc) return true;
    if (String(Math.round(it.t)).includes(digits)) return true;
  }
  return false;
}

/* ── 카드 렌더 ───────────────────────────────────────── */
function shotTag(it) {
  if (!it.shot) return '';
  const k = { clip: '실사 클립', img: '정지 이미지', card: '도표·카드' }[it.shot.kind] || it.shot.kind || '';
  return `${k} ${it.shot.name ? '· ' + it.shot.name : ''}`.trim();
}

const FIX_TYPES = ['자막 오타', '음성 컷/대체', '화자 색 변경', '소제목 위치', '화면/도표'];

function judgeHTML(it) {
  const j = JUDGE[it.id] || {};
  return `
    <div class="judge" data-judge="${esc(it.id)}">
      <div class="jrow">${FIX_TYPES.map((t) => `<button class="chip ${(j.types || []).includes(t) ? 'on' : ''}" data-type="${esc(t)}">${esc(t)}</button>`).join('')}</div>
      <textarea data-note placeholder="수정 문구·메모 (예: '의문이 하나 생깁니다' 로 교체)">${esc(j.note || '')}</textarea>
      <div class="jfoot"><span class="jhint">입력하면 자동 저장 · 지시서에 그대로 들어갑니다</span></div>
    </div>`;
}

function bindJudge(card, id) {
  $$('.chip', card).forEach((chip) => chip.addEventListener('click', () => {
    const j = JUDGE[id] || (JUDGE[id] = { v: 'fix', types: [], note: '' });
    j.v = 'fix';
    j.types = j.types || [];
    const t = chip.dataset.type;
    j.types.includes(t) ? j.types.splice(j.types.indexOf(t), 1) : j.types.push(t);
    chip.classList.toggle('on');
    saveJudge(); renderRail(); renderKPI(); renderRules();
  }));
  const ta = $('textarea[data-note]', card);
  if (ta) {
    let tmr;
    ta.addEventListener('input', () => {
      clearTimeout(tmr);
      tmr = setTimeout(() => {
        const j = JUDGE[id] || (JUDGE[id] = { v: 'fix', types: [], note: '' });
        j.note = ta.value;
        saveJudge(); renderRail();
      }, 200);
    });
  }
}

function cardHTML(it) {
  const v = verdictOf(it.id);
  const j = JUDGE[it.id] || {};
  const isCh = it.kind === 'chapter';
  const tags = (it.types || []).map((t, i) => {
    const cls = isCh ? 'amber' : i === 0 ? 'red' : 'violet';
    return `<span class="tag ${cls}">${esc(t)}</span>`;
  }).join('');
  const spk = it.speaker === 'F'
    ? `<span class="spk f"><i style="background:${esc(it.color || '#fff')}"></i>👩 여성 ${esc(it.color || '')}</span>`
    : `<span class="spk m"><i style="background:${esc(it.color || '#7CE8FF')}"></i>👨 남성 ${esc(it.color || '')}</span>`;

  const shotInner = it.image
    ? `<img src="${esc(it.image)}" alt="${esc(it.tc)} 스틸컷" loading="lazy" data-zoom="${esc(it.image)}" data-cap="${esc(it.tc + ' · ' + (it.caption || '').slice(0, 80))}">
       <span class="shot-tag">${esc(shotTag(it))}</span>`
    : `<div class="shot-empty">${it.manual ? '직접 추가 구간<br>스틸컷 없음' : '스틸컷 없음'}</div>
       <span class="shot-tag">${esc(shotTag(it))}</span>`;

  let compare = '';
  if (isCh) {
    const parts = String(it.caption || '').split(' / ');
    const before = parts[0] || '—';
    const after = parts[1] || '—';
    const ch = it.chapter || {};
    const lenOk = (ch.card_len || 0) >= 4;
    const silOk = (ch.silence_before || 0) >= 0.4;
    compare = `
      <div class="chk">
        <div><span>카드 길이</span><b class="${lenOk ? 'good' : 'bad'}">${(ch.card_len || 0).toFixed(1)}초</b></div>
        <div><span>직전 무음</span><b class="${silOk ? 'good' : 'bad'}">${(ch.silence_before || 0).toFixed(2)}초</b></div>
        <div><span>카드</span><b>${esc(ch.label || '')}</b></div>
      </div>
      <div class="cmp">
        <div class="pane cap"><div class="pane-k"><b>직전 문장</b><span>카드 앞</span></div><p>${esc(before)}</p></div>
        <div class="pane cap"><div class="pane-k"><b>직후 문장</b><span>카드 뒤</span></div><p>${esc(after)}</p></div>
      </div>`;
  } else {
    const d = renderDiff(it.caption || '', it.stt || '');
    let far = false;
    if (it.sttSpan) {
      const ov = Math.max(0, Math.min(it.end, it.sttSpan[1]) - Math.max(it.t, it.sttSpan[0]));
      far = ov / Math.max(0.1, it.end - it.t) < 0.5;
    }
    compare = `
      <div class="cmp">
        <div class="pane stt">
          <div class="pane-k"><b>🎙 실제 발화 (STT)</b><span class="matchline">${it.stt ? `일치 ${d.matched}/${d.total} · ${d.pct}%` : '전사 없음'}</span></div>
          <p>${it.stt ? d.stt : '<span class="empty-txt">이 구간의 자동 전사가 없습니다. 오디오로 직접 확인하세요.</span>'}</p>
        </div>
        <div class="pane cap">
          <div class="pane-k"><b>📝 현재 자막</b><span class="matchline">${(it.captionLines || []).length}줄</span></div>
          <p>${d.cap || '<span class="empty-txt">자막 없음</span>'}</p>
        </div>
      </div>
      ${far ? '<p class="farhint">※ 자동 전사가 이 구간을 놓쳐 가까운 구간과 대조했습니다. 오디오로 직접 확인하세요.</p>' : ''}`;
  }

  const audio = it.audio
    ? `<div class="audio" data-audio="${esc(it.audio)}" data-start="${it.audioStart || 0}">
         <button class="aplay" data-act="play" aria-label="재생">▶</button>
         <div class="arail">
           <div class="atrack"><i></i></div>
           <div class="atime"><span class="cur">0:00</span><span class="dur">${mss(it.audioLen || 0)}</span></div>
         </div>
         <button class="abtn" data-act="back" title="3초 되감기">⟲3</button>
         <div class="aspeed">
           <button data-rate="1" class="on">1.0x</button>
           <button data-rate="1.25">1.25x</button>
           <button data-rate="1.5">1.5x</button>
         </div>
       </div>`
    : `<div class="audio-na">${it.manual ? '직접 추가 구간 — 오디오 없음' : '오디오 스니펫 없음'}</div>`;

  const judgeBox = v === 'fix' ? judgeHTML(it) : '';

  return `
  <article class="card ${v || ''}" id="card-${esc(it.id)}" data-id="${esc(it.id)}">
    <div class="card-head">
      <span class="tc">${esc(it.tc)}</span>
      ${spk}
      <div class="tags">${tags}${it.manual ? '<span class="tag violet">직접 추가</span>' : ''}</div>
      <div class="head-right">
        <div class="verdicts">
          <button class="vbtn ok ${v === 'ok' ? 'on' : ''}" data-v="ok">✅ 이상 없음</button>
          <button class="vbtn fix ${v === 'fix' ? 'on' : ''}" data-v="fix">✏️ 수정 필요</button>
        </div>
      </div>
    </div>
    <div class="card-body">
      <div class="shot ${it.image ? '' : 'noimg'}">${shotInner}</div>
      <div class="right-col">
        ${audio}
        ${compare}
        ${judgeBox}
        ${it.manual && it.note ? `<p class="rail-sub" style="margin:0">메모: ${esc(it.note)}</p>` : ''}
      </div>
    </div>
  </article>`;
}

/* ── 렌더 ────────────────────────────────────────────── */
function renderAll() {
  if (!DATA) return;
  renderKPI();
  renderRules();
  renderList();
  renderRail();
}

function renderKPI() {
  const c = counts();
  $('#kpiTitle').textContent = `${DATA.ep}화 · ${DATA.title}`;
  $('#kpiMeta').textContent = `${DATA.series || ''} · 자막 ${DATA.stats?.captions || 0} · 카드 ${DATA.stats?.chapters || 0}`;
  $('#kpiLen').textContent = mmss(DATA.duration);
  $('#kpiSpec').textContent = `${DATA.source?.spec || ''} · ${DATA.source?.bitrate || ''}`;
  const m = DATA.stats?.match;
  $('#kpiMatch').textContent = m != null ? `${(m * 100).toFixed(1)}%` : '—';
  $('#kpiMatch').style.color = m == null ? '' : m >= 0.9 ? 'var(--green)' : m >= 0.8 ? 'var(--gold)' : 'var(--red)';
  $('#kpiItems').textContent = `${c.all}개`;
  $('#kpiItemsSub').textContent = `불일치 ${c.sus} · 소제목 ${c.ch}`;
  const pct = c.all ? Math.round((c.judged / c.all) * 100) : 0;
  $('#kpiProg').textContent = `${pct}%`;
  $('#progBar').style.width = `${pct}%`;
  $('#kpiProgSub').textContent = `${c.judged} / ${c.all} 판정 · 수정 ${c.fix}`;
}

function renderRules() {
  const rules = (DATA.rules || []).map((r) => {
    if (r.id === 'final_pass') {
      const c = counts();
      const pct = c.all ? Math.round((c.judged / c.all) * 100) : 0;
      return { ...r, status: pct === 100 ? 'pass' : 'manual', metric: `${c.judged}/${c.all} (${pct}%)` };
    }
    return r;
  });
  const ic = { pass: '✓', warn: '!', fail: '✕', manual: '◎' };
  $('#rules').innerHTML = rules.map((r, i) => `
    <button class="rule ${esc(r.status)}" data-rule="${i}">
      <span class="ic">${ic[r.status] || '·'}</span>
      <span class="rule-t"><b>${esc(r.label)}</b><span>${esc(r.metric || '')}</span></span>
    </button>`).join('');
  $$('#rules .rule').forEach((b) => b.addEventListener('click', () => {
    $$('#rules .rule').forEach((x) => x.classList.remove('sel'));
    b.classList.add('sel');
    const r = rules[Number(b.dataset.rule)];
    $('#ruleDetail').innerHTML = `<b style="color:#dbe7f3">${esc(r.label)}</b> — ${esc(r.detail || '')}`;
  }));
  const pass = rules.filter((r) => r.status === 'pass').length;
  const warn = rules.filter((r) => r.status === 'warn').length;
  const fail = rules.filter((r) => r.status === 'fail').length;
  $('#rulesSum').textContent = `통과 ${pass} · 주의 ${warn} · 미달 ${fail} / ${rules.length}`;
}

function renderList() {
  const items = allItems().filter((i) => passesFilter(i) && matchesQuery(i));
  const c = counts();
  $('#cAll').textContent = c.all;
  $('#cSus').textContent = c.sus;
  $('#cCh').textContent = c.ch;
  $('#cFix').textContent = c.fix;
  $('#cDone').textContent = c.done;
  $('#list').innerHTML = items.map(cardHTML).join('');
  $('#empty').hidden = items.length > 0;
  bindList();
}

function bindList() {
  $$('#list .card').forEach((card) => {
    const id = card.dataset.id;
    const it = allItems().find((x) => x.id === id);
    if (!it) return;
    card.addEventListener('click', (e) => {
      if (e.target.closest('button, textarea, input, a, .shot, .audio')) return;
      selectItem(id);
    });
    // 판정
    $$('.vbtn', card).forEach((b) => b.addEventListener('click', (ev) => {
      ev.stopPropagation();
      setVerdict(id, b.dataset.v);
    }));
    // 이미지 확대
    const img = $('img[data-zoom]', card);
    const shot = $('.shot', card);
    if (shot && it.image) shot.addEventListener('click', () => openImage(it.image, `${it.tc} · ${it.title || ''}${it.caption ? ' · ' + it.caption.slice(0, 60) : ''}`));
    void img;
    bindJudge(card, id);
    // 오디오
    const box = $('.audio', card);
    if (box) setupAudio(box);
  });
}

/* ── 오디오 ──────────────────────────────────────────── */
function setupAudio(box) {
  const src = box.dataset.audio;
  const a = new Audio(src);
  a.preload = 'metadata';
  box._audio = a;
  const bar = $('.atrack i', box);
  const cur = $('.cur', box);
  const durEl = $('.dur', box);
  const play = $('.aplay', box);

  a.addEventListener('loadedmetadata', () => { durEl.textContent = mss(a.duration); });
  a.addEventListener('timeupdate', () => {
    const p = a.duration ? (a.currentTime / a.duration) * 100 : 0;
    bar.style.width = p + '%';
    cur.textContent = mss(a.currentTime);
  });
  a.addEventListener('ended', () => { play.textContent = '▶'; bar.style.width = '0%'; cur.textContent = '0:00'; });
  a.addEventListener('play', () => {
    play.textContent = '❚❚';
    if (playing && playing !== a) playing.pause();
    playing = a;
    selectItem(box.closest('.card').dataset.id, true);
  });
  a.addEventListener('pause', () => { play.textContent = '▶'; });

  play.addEventListener('click', (e) => {
    e.stopPropagation();
    if (a.paused) a.play().catch(() => toast('오디오를 재생할 수 없습니다')); else a.pause();
  });
  $('.atrack', box).addEventListener('click', (e) => {
    e.stopPropagation();
    const r = e.currentTarget.getBoundingClientRect();
    a.currentTime = ((e.clientX - r.left) / r.width) * (a.duration || 0);
  });
  const back = $('[data-act="back"]', box);
  if (back) back.addEventListener('click', (e) => { e.stopPropagation(); a.currentTime = Math.max(0, a.currentTime - 3); });
  $$('.aspeed button', box).forEach((b) => b.addEventListener('click', (e) => {
    e.stopPropagation();
    a.playbackRate = Number(b.dataset.rate);
    $$('.aspeed button', box).forEach((x) => x.classList.toggle('on', x === b));
  }));
}

function togglePlaySel() {
  if (!selId) return;
  const card = $(`#card-${CSS.escape(selId)}`);
  const box = card && $('.audio', card);
  if (!box || !box._audio) return;
  const a = box._audio;
  if (a.paused) a.play().catch(() => {}); else a.pause();
}

/* ── 선택 / 판정 ─────────────────────────────────────── */
function selectItem(id, keepScroll) {
  selId = id;
  $$('.card').forEach((c) => c.classList.toggle('sel', c.dataset.id === id));
  if (!keepScroll) {
    const el = $(`#card-${CSS.escape(id)}`);
    if (el) el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    if (el) el.classList.add('sel');
  }
}

function setVerdict(id, v) {
  const cur = JUDGE[id] || {};
  if (cur.v === v) delete JUDGE[id];           // 같은 버튼을 다시 누르면 해제
  else JUDGE[id] = { v, types: cur.types || [], note: cur.note || '' };
  saveJudge();
  // 필터가 판정에 따라 바뀌는 탭이면 목록을 다시 그린다
  if (filter === 'fix' || filter === 'done') { renderList(); renderRail(); renderKPI(); renderRules(); return; }
  const card = $(`#card-${CSS.escape(id)}`);
  const it = allItems().find((x) => x.id === id);
  if (!card || !it) { renderList(); return; }
  const nv = JUDGE[id] ? JUDGE[id].v : null;
  card.classList.remove('ok', 'fix');
  if (nv) card.classList.add(nv);
  $$('.vbtn', card).forEach((b) => b.classList.toggle('on', b.dataset.v === nv));
  const right = $('.right-col', card);
  const old = $('.judge', card);
  if (nv === 'fix') {
    if (!old) { right.insertAdjacentHTML('beforeend', judgeHTML(it)); bindJudge(card, id); }
  } else if (old) old.remove();
  renderKPI(); renderRules(); renderRail();
}

function moveSel(dir) {
  const items = allItems().filter((i) => passesFilter(i) && matchesQuery(i));
  if (!items.length) return;
  let i = items.findIndex((x) => x.id === selId);
  i = i < 0 ? (dir > 0 ? 0 : items.length - 1) : Math.min(items.length - 1, Math.max(0, i + dir));
  selectItem(items[i].id);
}

/* ── 지시서 ──────────────────────────────────────────── */
function ts(d = new Date()) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
function fixText() {
  const items = allItems().filter((i) => verdictOf(i.id) === 'fix');
  const c = counts();
  const head = [
    `[${DATA.ep}화] ${DATA.title} — 수정 지시서`,
    `판정 ${c.judged}/${c.all} · 수정 ${items.length}건 · ${ts()}`,
    '',
  ];
  if (!items.length) return head.join('\n') + '수정 요청된 구간이 없습니다.';
  const body = items.map((it, n) => {
    const j = JUDGE[it.id] || {};
    const types = (j.types || []).length ? j.types.join('·') : ((it.types || [])[0] || '수정');
    const lines = [`${n + 1}. ${it.tc} [${types}]`];
    if (it.kind === 'chapter' && it.chapter) {
      lines.push(`   카드 ${it.chapter.label} · ${(it.chapter.card_len || 0).toFixed(1)}초 · 직전 무음 ${(it.chapter.silence_before || 0).toFixed(2)}초`);
    } else if (it.caption) {
      lines.push(`   자막: ${it.caption}`);
    }
    if (it.stt) lines.push(`   발화: ${it.stt}`);
    if (j.note) lines.push(`   → 수정: ${j.note}`);
    return lines.join('\n');
  });
  return head.join('\n') + body.join('\n\n');
}

function renderRail() {
  $('#fixPreview').textContent = fixText();
}

async function copyFix() {
  const txt = fixText();
  try {
    await navigator.clipboard.writeText(txt);
    toast('수정 지시서를 복사했습니다 · 데니에게 붙여넣기');
  } catch {
    const ta = document.createElement('textarea');
    ta.value = txt; document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); toast('수정 지시서를 복사했습니다'); }
    catch { toast('복사에 실패했습니다'); }
    ta.remove();
  }
}

function downloadJSON() {
  const out = {
    tool: 'Denny Studio QA',
    exportedAt: new Date().toISOString(),
    episode: { ep: DATA.ep, title: DATA.title, series: DATA.series, duration: DATA.duration, source: DATA.source },
    summary: counts(),
    rules: DATA.rules,
    items: allItems().map((it) => ({
      id: it.id, tc: it.tc, t: it.t, kind: it.kind, speaker: it.speaker,
      types: it.types, caption: it.caption, stt: it.stt,
      verdict: verdictOf(it.id), fixTypes: (JUDGE[it.id] || {}).types || [], note: (JUDGE[it.id] || {}).note || '',
      manual: !!it.manual,
    })),
  };
  const blob = new Blob([JSON.stringify(out, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `qa_ep${DATA.ep}_${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  toast('검수 결과 JSON을 저장했습니다');
}

/* ── 모달 ────────────────────────────────────────────── */
function openModal(sel) {
  $('#modal').hidden = false;
  ['#mImage', '#mAdd', '#mSettings'].forEach((s) => { $(s).hidden = s !== sel; });
}
function closeModal() { $('#modal').hidden = true; }

function openImage(src, cap) {
  $('#bigImg').src = src;
  $('#imgCap').textContent = cap || '';
  openModal('#mImage');
}

function addManual() {
  const tcRaw = $('#addTc').value.trim();
  const m = tcRaw.match(/^(\d{1,2}):(\d{2})$/);
  if (!m) { toast('타임코드를 MM:SS 로 입력하세요'); return; }
  const t = Number(m[1]) * 60 + Number(m[2]);
  if (DATA && t > DATA.duration + 1) { toast('영상 길이보다 큽니다'); return; }
  const spk = $('#addSpk').value;
  const item = {
    id: `manual-${Date.now()}`,
    t, end: t + 6, tc: `${pad(m[1])}:${m[2]}`,
    kind: 'manual', severity: 'mid', speaker: spk,
    speakerName: spk === 'F' ? '여성' : '남성',
    color: spk === 'F' ? '#FFFFFF' : '#7CE8FF',
    types: [document.querySelector('#addType').value],
    caption: '', captionLines: [], stt: '', note: $('#addNote').value.trim(),
    image: null, audio: null, chapter: null, shot: null,
  };
  MANUAL.push(item);
  saveManual();
  $('#addNote').value = ''; $('#addTc').value = '';
  closeModal();
  renderAll();
  selectItem(item.id);
  toast('구간을 추가했습니다');
}

/* ── 이벤트 ──────────────────────────────────────────── */
function bindUI() {
  $('#gateForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const ok = await tryUnlock($('#pinInput').value);
    if (!ok) {
      $('#gateMsg').textContent = 'PIN 이 맞지 않습니다.';
      $('#pinInput').classList.add('shake');
      setTimeout(() => $('#pinInput').classList.remove('shake'), 400);
    }
  });

  $('#btnLock').addEventListener('click', lockNow);

  const rw = $('.rules-wrap');
  if (window.matchMedia('(max-width:760px)').matches) rw.classList.add('collapsed');
  $('#rulesToggle').addEventListener('click', () => {
    const on = rw.classList.toggle('collapsed');
    $('#rulesToggle').textContent = on ? '11개 기준 전체 보기 ▾' : '접기 ▴';
  });
  const syncToggle = () => { $('#rulesToggle').textContent = rw.classList.contains('collapsed') ? '11개 기준 전체 보기 ▾' : '접기 ▴'; };
  syncToggle();

  $$('.tab').forEach((t) => t.addEventListener('click', () => {
    filter = t.dataset.filter;
    $$('.tab').forEach((x) => x.classList.toggle('on', x === t));
    renderList();
  }));

  $('#q').addEventListener('input', (e) => { query = e.target.value; renderList(); });

  $('#btnCopy').addEventListener('click', copyFix);
  $('#mBtnCopy').addEventListener('click', copyFix);
  $('#btnJson').addEventListener('click', downloadJSON);
  $('#mBtnJson').addEventListener('click', downloadJSON);

  $('#btnAdd')?.addEventListener('click', () => openModal('#mAdd'));
  $('#mBtnAdd').addEventListener('click', () => openModal('#mAdd'));
  $('#addSave').addEventListener('click', addManual);

  $('#btnSettings').addEventListener('click', () => openModal('#mSettings'));
  $('#savePin').addEventListener('click', async () => {
    const v = $('#newPin').value.trim();
    if (!/^\d{4,12}$/.test(v)) { toast('숫자 4~12자리로 입력하세요'); return; }
    localStorage.setItem(K.pin, await pinHash(v));
    remember();
    $('#newPin').value = '';
    closeModal();
    toast('PIN 을 저장했습니다');
  });
  $('#resetPin').addEventListener('click', () => { localStorage.removeItem(K.pin); toast('기본 PIN 으로 되돌렸습니다'); });
  $('#clearJudge').addEventListener('click', () => {
    if (!confirm('이 회차의 모든 판정·메모를 지웁니다. 계속할까요?')) return;
    JUDGE = {}; saveJudge(); renderAll(); closeModal(); toast('판정을 지웠습니다');
  });

  $('#btnImport').addEventListener('click', () => $('#fileInput').click());
  $('#fileInput').addEventListener('change', async (e) => {
    const f = e.target.files?.[0]; if (!f) return;
    try {
      const d = JSON.parse(await f.text());
      if (!d.items || !Array.isArray(d.items)) throw new Error('items 배열이 없습니다');
      DATA = d; EP_FILE = f.name; importedMode = true;
      JUDGE = JSON.parse(localStorage.getItem(`${K.state}${DATA.ep}`) || '{}');
      MANUAL = JSON.parse(localStorage.getItem(`${K.manual}${DATA.ep}`) || '[]');
      const sel = $('#epSelect');
      if (![...sel.options].some((o) => o.value === '__file__')) sel.insertAdjacentHTML('afterbegin', '<option value="__file__">불러온 파일</option>');
      sel.value = '__file__';
      renderAll(); toast(`${DATA.ep}화 데이터를 불러왔습니다`);
    } catch (err) { toast('JSON 을 읽지 못했습니다: ' + err.message); }
  });

  $$('[data-close]').forEach((b) => b.addEventListener('click', closeModal));
  document.addEventListener('keydown', (e) => {
    if (e.target.matches('input, textarea, select')) return;
    if (!isUnlocked()) return;
    if (e.key === 'Escape') { closeModal(); return; }
    const k = e.key.toLowerCase();
    if (k === 'j') { e.preventDefault(); moveSel(1); }
    else if (k === 'k') { e.preventDefault(); moveSel(-1); }
    else if (e.key === ' ') { e.preventDefault(); togglePlaySel(); }
    else if (e.key === '1' && selId) { setVerdict(selId, 'ok'); }
    else if (e.key === '2' && selId) { setVerdict(selId, 'fix'); }
    else if (k === 'n') { e.preventDefault(); openModal('#mAdd'); }
  });
}

function isUnlocked() { return !$('#app').hidden; }

/* ── 시작 ────────────────────────────────────────────── */
(async function start() {
  bindUI();
  // URL 로 한 번에 들어오기: ?k=PIN
  const k = new URLSearchParams(location.search).get('k');
  if (k) {
    if (await tryUnlock(k)) return;
  }
  if (authValid()) { openApp(); return; }
  $('#gate').style.display = 'grid';
  setTimeout(() => $('#pinInput').focus(), 60);
})();

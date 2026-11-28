/* =========================================================
   DENNY AI OFFICE — app
   사옥 캔버스 연동 · 업무 스레드(채팅방) · 리포트 · ZIP 내보내기
   ========================================================= */
(function () {
  'use strict';

  const D = window.OFFICE_DATA;
  const { FLOORS, AGENTS, STATUS, cut, demoFor } = D;
  const FLOOR_BY_ID = {};
  FLOORS.forEach(f => { FLOOR_BY_ID[f.id] = f; });
  const B = () => window.OFFICE_BUILDING;

  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));
  const pad = (n) => String(n).padStart(2, '0');
  const WD = ['일', '월', '화', '수', '목', '금', '토'];
  const PIN = '7085';
  const LS_THREADS = 'denny.office.threads.v3';
  const LS_SET = 'denny.office.settings.v3';
  const LS_UNLOCK = 'denny.office.unlocked';

  const esc = (s) => String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  const short = (s, n) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n) + '…' : s; };
  const uid = () => 'x' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const clockStr = () => { const d = new Date(); return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`; };
  const sameDay = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

  /* ── AI 연결 기본값 ─────────────────────────────────── */
  const GEMINI_API = 'https://generativelanguage.googleapis.com/v1beta';
  const DEFAULT_SETTINGS = {
    mode: 'demo',
    geminiKey: '', geminiModel: 'gemini-flash-latest',
    oaiKey: '', oaiBase: 'https://api.openai.com/v1', oaiModel: 'gpt-4o-mini'
  };
  const GEMINI_MODEL_PREF = ['gemini-flash-latest', 'gemini-3.8-flash', 'gemini-3.5-flash-lite', 'gemini-flash-lite-latest', 'gemini-3.7-flash'];
  const GEMINI_RETIRED = ['gemini-2.5-flash', 'gemini-2.5-pro', 'gemini-2.0-flash', 'gemini-2.0-flash-lite', 'gemini-1.5-flash', 'gemini-1.5-pro', 'gemini-pro'];
  const GEMINI_BUSY_STATUS = [429, 503];
  const GEMINI_BUSY_FALLBACK = ['gemini-3.5-flash-lite', 'gemini-flash-lite-latest', 'gemini-3.8-flash', 'gemini-flash-latest'];
  const GEMINI_BUSY_MAX = 3;
  const GEMINI_BUSY_MSG = '구글 무료 서버가 일시 혼잡합니다. 잠시 후 다시 시도하거나 Lite 모델을 선택해 주세요.';

  /* ── 상태 ───────────────────────────────────────────── */
  const S = {
    selected: 'park_seo_yeon',
    floor: 'f5',
    view: 'home',
    pane: 'thread',
    threads: [],
    threadId: null,
    detailThreadId: null,
    agents: {},
    settings: Object.assign({}, DEFAULT_SETTINGS),
    geminiModels: [],
    geminiLoadedFor: '',
    orderSel: new Set(),
    orderTouched: false,
    lastGemini: null,
    focusFloor: null
  };
  Object.keys(AGENTS).forEach(id => {
    S.agents[id] = { status: 'idle', progress: 0, stageIndex: 0, task: '', logs: [], startedAt: 0, timer: null, error: null };
  });
  const A = (id) => AGENTS[id];
  const ST = (id) => S.agents[id];

  /* ── 저장 ───────────────────────────────────────────── */
  function load() {
    try {
      const t = JSON.parse(localStorage.getItem(LS_THREADS) || '[]');
      if (Array.isArray(t)) S.threads = t.filter(x => x && x.id && Array.isArray(x.messages));
    } catch (e) { S.threads = []; }
    try {
      const s = JSON.parse(localStorage.getItem(LS_SET) || 'null');
      if (s && typeof s === 'object') S.settings = Object.assign(S.settings, s);
    } catch (e) { /* noop */ }
    if (!S.settings.geminiModel || GEMINI_RETIRED.indexOf(S.settings.geminiModel) >= 0) {
      S.settings.geminiModel = DEFAULT_SETTINGS.geminiModel;
      saveSettings();
    }
  }
  function saveThreads() {
    try { localStorage.setItem(LS_THREADS, JSON.stringify(S.threads.slice(0, 120))); } catch (e) { /* quota */ }
  }
  function saveSettings() {
    try { localStorage.setItem(LS_SET, JSON.stringify(S.settings)); } catch (e) { /* noop */ }
  }

  /* =========================================================
     ZIP (STORE 방식 · 외부 라이브러리 없음)
     ========================================================= */
  const CRC_TABLE = (function () {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      t[n] = c >>> 0;
    }
    return t;
  })();
  function crc32(u8) {
    let c = 0xFFFFFFFF;
    for (let i = 0; i < u8.length; i++) c = CRC_TABLE[(c ^ u8[i]) & 0xFF] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  }
  function makeZipBlob(files) {
    const enc = new TextEncoder();
    const d = new Date();
    const dosTime = ((d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1)) & 0xFFFF;
    const dosDate = (((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()) & 0xFFFF;
    const chunks = [], central = [];
    let offset = 0;
    files.forEach(f => {
      const nameBytes = enc.encode(f.name);
      const data = typeof f.data === 'string' ? enc.encode(f.data) : f.data;
      const crc = crc32(data);
      const local = new Uint8Array(30 + nameBytes.length);
      const dv = new DataView(local.buffer);
      dv.setUint32(0, 0x04034b50, true);
      dv.setUint16(4, 20, true);
      dv.setUint16(6, 0x0800, true);
      dv.setUint16(8, 0, true);
      dv.setUint16(10, dosTime, true);
      dv.setUint16(12, dosDate, true);
      dv.setUint32(14, crc, true);
      dv.setUint32(18, data.length, true);
      dv.setUint32(22, data.length, true);
      dv.setUint16(26, nameBytes.length, true);
      dv.setUint16(28, 0, true);
      local.set(nameBytes, 30);
      chunks.push(local); chunks.push(data);

      const cd = new Uint8Array(46 + nameBytes.length);
      const d2 = new DataView(cd.buffer);
      d2.setUint32(0, 0x02014b50, true);
      d2.setUint16(4, 20, true);
      d2.setUint16(6, 20, true);
      d2.setUint16(8, 0x0800, true);
      d2.setUint16(10, 0, true);
      d2.setUint16(12, dosTime, true);
      d2.setUint16(14, dosDate, true);
      d2.setUint32(16, crc, true);
      d2.setUint32(20, data.length, true);
      d2.setUint32(24, data.length, true);
      d2.setUint16(28, nameBytes.length, true);
      d2.setUint16(30, 0, true);
      d2.setUint16(32, 0, true);
      d2.setUint16(34, 0, true);
      d2.setUint16(36, 0, true);
      d2.setUint32(38, 0, true);
      d2.setUint32(42, offset, true);
      cd.set(nameBytes, 46);
      central.push(cd);
      offset += local.length + data.length;
    });
    const centralSize = central.reduce((a, c) => a + c.length, 0);
    const end = new Uint8Array(22);
    const de = new DataView(end.buffer);
    de.setUint32(0, 0x06054b50, true);
    de.setUint16(4, 0, true);
    de.setUint16(6, 0, true);
    de.setUint16(8, files.length, true);
    de.setUint16(10, files.length, true);
    de.setUint32(12, centralSize, true);
    de.setUint32(16, offset, true);
    de.setUint16(20, 0, true);
    return new Blob(chunks.concat(central, [end]), { type: 'application/zip' });
  }

  function safeName(s, n) {
    return String(s || '').replace(/[\\/:*?"<>|\n\r]/g, ' ').replace(/\s+/g, '_').trim().slice(0, n || 26) || 'report';
  }
  function stamp() {
    const d = new Date();
    return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}`;
  }
  function threadTranscript(th) {
    const ag = A(th.agentId);
    const fl = FLOOR_BY_ID[ag.floor];
    const lines = [];
    lines.push('DENNY AI OFFICE — 업무 스레드 기록');
    lines.push('='.repeat(52));
    lines.push(`부서      : ${fl.name} (${fl.brand})`);
    lines.push(`담당      : ${ag.name} ${ag.role}`);
    lines.push(`시작      : ${fmtFull(th.created)}`);
    lines.push(`마지막    : ${fmtFull(th.updated)}`);
    lines.push('');
    th.messages.forEach((m, i) => {
      if (m.role === 'user') {
        lines.push(`[${i + 1}] 나 · ${fmtFull(m.ts)}`);
        lines.push('');
        lines.push(m.text);
        lines.push('');
      } else {
        lines.push(`[${i + 1}] ${ag.name} ${ag.role} · ${fmtFull(m.ts)} · ${m.mode === 'demo' ? '데모' : 'AI'}`);
        lines.push('-'.repeat(52));
        lines.push(m.body || '');
        lines.push('');
      }
    });
    lines.push('='.repeat(52));
    lines.push('본 기록은 DENNY AI OFFICE에서 내려받았습니다.');
    return lines.join('\n');
  }
  function threadMetaJson(th) {
    const ag = A(th.agentId);
    const fl = FLOOR_BY_ID[ag.floor];
    const last = [...th.messages].reverse().find(m => m.role === 'agent');
    return JSON.stringify({
      서비스: 'DENNY AI OFFICE',
      부서: fl.name,
      계열사: fl.brand,
      층: `${fl.level}F`,
      담당_에이전트: { 이름: ag.name, 직책: ag.role, 소속: ag.team },
      스레드_제목: th.title,
      최종_리포트_제목: last ? last.title : null,
      모드: last ? (last.mode === 'demo' ? 'demo' : 'live') : 'demo',
      모델: S.settings.mode === 'gemini' ? S.settings.geminiModel : (S.settings.mode === 'openai' ? S.settings.oaiModel : '데모 시뮬레이션'),
      메시지_수: th.messages.length,
      리포트_수: th.messages.filter(m => m.role === 'agent').length,
      생성_시각: new Date().toISOString(),
      시작_시각: new Date(th.created).toISOString(),
      마지막_시각: new Date(th.updated).toISOString()
    }, null, 2);
  }

  function downloadBlob(blob, name) {
    const a = document.createElement('a');
    const url = URL.createObjectURL(blob);
    a.href = url; a.download = name;
    document.body.appendChild(a); a.click();
    setTimeout(() => { URL.revokeObjectURL(url); a.remove(); }, 1500);
  }

  function downloadThreadZip(th, upToMsgIndex) {
    const ag = A(th.agentId);
    const msgs = upToMsgIndex == null ? th.messages : th.messages.slice(0, upToMsgIndex + 1);
    const last = [...msgs].reverse().find(m => m.role === 'agent');
    if (!last) { toast('내보낼 리포트가 아직 없습니다', 'err'); return; }
    const sub = { ...th, messages: msgs };
    const files = [
      { name: '01_최종_리포트.md', data: last.body },
      { name: '02_전체_대화_스레드.txt', data: threadTranscript(sub) },
      { name: '03_요약_메타.json', data: threadMetaJson(sub) }
    ];
    const blob = makeZipBlob(files);
    const name = `DENNY_리포트_${safeName(last.title || th.title, 24)}_${stamp()}.zip`;
    downloadBlob(blob, name);
    toast(`.zip 저장 · ${ag.name} 리포트 3개 파일`, 'ok');
  }

  /* ── Gemini 모델 관리 ───────────────────────────────── */
  function modelRank(m) {
    const i = GEMINI_MODEL_PREF.indexOf(m);
    if (i >= 0) return i;
    return /flash/i.test(m) ? 10 : 20;
  }
  function modelFreshness(m) {
    let v = 0;
    if (/-latest$/.test(m)) v += 1000;
    const hit = m.match(/gemini-(\d+)(?:\.(\d+))?/);
    if (hit) v += Number(hit[1]) * 100 + Number(hit[2] || 0);
    if (/lite/.test(m)) v -= 20;
    return v;
  }
  function sortGeminiModels(list) {
    const out = [];
    (list || []).forEach(m => { if (m && out.indexOf(m) < 0) out.push(m); });
    return out.sort((a, b) => modelRank(a) - modelRank(b) || modelFreshness(b) - modelFreshness(a) || a.localeCompare(b));
  }
  async function fetchGeminiModels(key) {
    if (!key) throw new Error('Gemini API 키를 먼저 입력하세요');
    const res = await fetch(`${GEMINI_API}/models?key=${encodeURIComponent(key)}&pageSize=1000`, { method: 'GET' });
    const txt = await res.text();
    let j = null; try { j = JSON.parse(txt); } catch (e) { /* noop */ }
    if (!res.ok) {
      const why = (j && j.error && j.error.message) || txt;
      throw new Error(`모델 목록을 불러오지 못했습니다 (${res.status}) · ${short(why, 120)}`);
    }
    const models = ((j && j.models) || [])
      .filter(m => m && typeof m.name === 'string'
        && /^models\/gemini/i.test(m.name)
        && Array.isArray(m.supportedGenerationMethods)
        && m.supportedGenerationMethods.indexOf('generateContent') >= 0)
      .map(m => m.name.replace(/^models\//, ''));
    return sortGeminiModels(models);
  }
  function setGeminiHint(msg, kind) {
    const el = $('#geminiModelHint');
    if (!el) return;
    el.textContent = msg || '';
    el.className = 'hint' + (kind ? ' ' + kind : '');
  }
  const GEMINI_HINT_IDLE = '키를 붙여넣으면 이 키로 지금 쓸 수 있는 모델 목록을 자동으로 불러옵니다.';

  function applyGeminiModelOptions(models, opts) {
    const sel = $('#geminiModel');
    if (!sel) return null;
    if (models && models.length) S.geminiModels = models.slice();
    const list = (models && models.length)
      ? models.slice()
      : (S.geminiModels.length ? S.geminiModels.slice() : GEMINI_MODEL_PREF.slice());
    const keep = (opts && opts.select) || S.settings.geminiModel || DEFAULT_SETTINGS.geminiModel;
    if (list.indexOf(keep) < 0) list.unshift(keep);
    sel.innerHTML = list.map(m =>
      `<option value="${esc(m)}">${esc(m)}${m === DEFAULT_SETTINGS.geminiModel ? ' · 권장' : ''}</option>`).join('');
    sel.value = list.indexOf(keep) >= 0 ? keep : list[0];
    return sel.value;
  }
  function useGeminiModel(model, msg) {
    if (!model) return;
    S.settings.geminiModel = model;
    saveSettings();
    const sel = $('#geminiModel');
    if (sel) {
      const has = Array.from(sel.options).some(o => o.value === model);
      if (!has) {
        const o = document.createElement('option');
        o.value = model; o.textContent = model;
        sel.appendChild(o);
      }
      sel.value = model;
    }
    updateModeStrip();
    if (msg) toast(msg, 'ok');
  }
  async function loadGeminiModels() {
    const btn = $('#geminiLoadModels');
    const key = (($('#geminiKey') || {}).value || '').trim() || S.settings.geminiKey;
    if (!key) { setGeminiHint('Gemini API 키를 먼저 입력하세요', 'err'); return []; }
    if (keyLooksOpenAI(key)) {
      setGeminiHint('이 칸에는 OpenAI 키(sk-…)가 들어 있습니다. Gemini 키는 AIza로 시작합니다.', 'err');
      return [];
    }
    if (btn) btn.disabled = true;
    setGeminiHint('사용 가능한 모델을 불러오는 중…', '');
    try {
      const list = await fetchGeminiModels(key);
      S.geminiLoadedFor = key;
      if (!list.length) { setGeminiHint('이 키로 쓸 수 있는 Gemini 모델을 찾지 못했습니다', 'err'); return []; }
      const keep = list.indexOf(S.settings.geminiModel) >= 0 ? S.settings.geminiModel : list[0];
      applyGeminiModelOptions(list, { select: keep });
      if (keep !== S.settings.geminiModel) useGeminiModel(keep);
      setGeminiHint(`${list.length}개 모델을 불러왔습니다 · 사용 모델 ${keep}`, 'ok');
      return list;
    } catch (e) {
      const msg = String((e && e.message) || e);
      const bad = /API key not valid|API_KEY_INVALID|400|403/.test(msg);
      setGeminiHint(bad ? `${msg} · 키를 다시 확인하세요 (AIza로 시작하는 Google AI Studio 키)` : msg, 'err');
      return [];
    } finally {
      if (btn) btn.disabled = false;
    }
  }
  function keyLooksOpenAI(k) { return /^sk-[A-Za-z0-9_-]{6,}/.test(String(k || '').trim()); }
  function keyLooksGemini(k) { return /^AIza[0-9A-Za-z_-]{10,}/.test(String(k || '').trim()); }
  function geminiKeyIssue(s) {
    const k = String(s.geminiKey || '').trim();
    if (!k) {
      return String(s.oaiKey || '').trim()
        ? 'Gemini 키 칸이 비어 있습니다. 아래 OpenAI 칸의 키로 연결하려면 모드를 "OpenAI 호환 API"로 바꿔 주세요.'
        : 'Gemini API 키를 먼저 입력하세요';
    }
    if (keyLooksOpenAI(k)) {
      return 'Gemini 칸에 OpenAI 키(sk-…)가 들어 있습니다. Gemini 모드는 AIza로 시작하는 키가 필요합니다.';
    }
    return '';
  }
  function openaiKeyIssue(s) {
    const k = String(s.oaiKey || '').trim();
    if (!k) {
      return String(s.geminiKey || '').trim()
        ? 'OpenAI 칸이 비어 있습니다. 위 Gemini 키로 연결하려면 모드를 "Google Gemini"로 바꿔 주세요.'
        : 'API 키를 먼저 입력하세요';
    }
    if (keyLooksGemini(k)) {
      return 'OpenAI 칸에 Gemini 키(AIza…)가 들어 있습니다. 모드를 "Google Gemini"로 바꾸고 위 칸에 넣어 주세요.';
    }
    return '';
  }
  function looksModelMissing(status, txt) {
    if (status === 404) return true;
    return /is not found|not found for API version|is not supported|does not exist|no longer available|unsupported model/i.test(String(txt || ''));
  }
  function looksModelBusy(status, txt) {
    const st = Number(status);
    if (GEMINI_BUSY_STATUS.indexOf(st) >= 0) return true;
    return /high demand|overloaded|temporarily unavailable|server is busy|try again later/i.test(String(txt || ''));
  }
  function busyCandidates(current, tried, pool) {
    const seen = {};
    [current].concat(tried || []).forEach(m => { if (m) seen[m] = 1; });
    const lite = [], other = [];
    const add = (m) => {
      if (!m || seen[m]) return;
      seen[m] = 1;
      (/lite/i.test(m) ? lite : other).push(m);
    };
    (pool || []).forEach(add);
    GEMINI_BUSY_FALLBACK.forEach(add);
    return lite.concat(other);
  }
  async function geminiCall(model, key, payload) {
    const url = `${GEMINI_API}/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(key)}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const txt = await res.text();
    return { res, txt };
  }
  async function callGeminiWithFallback(id, key, payload) {
    const tried = [];
    const note = (msg, cls) => { if (id) addLog(id, msg, cls); };
    let model = S.settings.geminiModel || DEFAULT_SETTINGS.geminiModel;
    let r = await geminiCall(model, key, payload);
    tried.push(model);

    if (!r.res.ok && looksModelMissing(r.res.status, r.txt)) {
      note(`모델 ${model} 사용 불가(${r.res.status}) · 사용 가능 모델 조회 중`, 'err');
      const next = await healGeminiModel(key, tried.slice());
      if (next) {
        const prev = model;
        model = next; tried.push(model);
        note(`모델 자동 전환 · ${prev} → ${next}`, 'sys');
        r = await geminiCall(model, key, payload);
      }
    }

    let bypassFrom = '';
    if (!r.res.ok && looksModelBusy(r.res.status, r.txt)) {
      bypassFrom = model;
      let pool = S.geminiModels.slice();
      if (!pool.length) { try { pool = await fetchGeminiModels(key); } catch (e) { pool = []; } }
      const cands = busyCandidates(model, tried, pool).slice(0, GEMINI_BUSY_MAX);
      note(cands.length
        ? `모델 ${model} 혼잡(${r.res.status}) · 대체 모델 ${cands.length}개로 우회 시도`
        : `모델 ${model} 혼잡(${r.res.status}) · 시도할 대체 모델이 없습니다`, cands.length ? 'warn' : 'err');
      for (let i = 0; i < cands.length; i++) {
        const cand = cands[i];
        if (i) await sleep(350);
        tried.push(cand);
        r = await geminiCall(cand, key, payload);
        if (r.res.ok) {
          const prev = model; model = cand;
          note(`혼잡 우회 · ${prev} → ${cand}로 연결됨`, 'warn');
          break;
        }
        if (looksModelBusy(r.res.status, r.txt) || looksModelMissing(r.res.status, r.txt)) {
          note(`${cand} 역시 응답 불가(${r.res.status})`, 'sys');
          continue;
        }
        break;
      }
    }
    const allBusy = !r.res.ok && looksModelBusy(r.res.status, r.txt);
    const info = {
      model, tried: tried.slice(), allBusy,
      bypassed: (bypassFrom && bypassFrom !== model) ? { from: bypassFrom, to: model } : null
    };
    S.lastGemini = info;
    if (allBusy) note(`혼잡 우회 실패 · ${tried.join(' → ')} 모두 응답 불가`, 'err');
    return Object.assign({ res: r.res, txt: r.txt }, info);
  }
  async function healGeminiModel(key, tried) {
    if (!key) return null;
    let list;
    try { list = await fetchGeminiModels(key); } catch (e) { return null; }
    if (!list.length) return null;
    const pick = list.filter(m => (tried || []).indexOf(m) < 0)[0] || null;
    if (!pick) return null;
    applyGeminiModelOptions(list, { select: pick });
    useGeminiModel(pick);
    return pick;
  }

  /* ── 토스트 ─────────────────────────────────────────── */
  function toast(msg, kind) {
    const wrap = $('#toastWrap');
    if (!wrap) return;
    const el = document.createElement('div');
    el.className = 'toast' + (kind ? ' ' + kind : '');
    el.textContent = msg;
    wrap.appendChild(el);
    setTimeout(() => { el.style.opacity = '0'; el.style.transform = 'translateY(6px)'; el.style.transition = '.3s'; }, 2600);
    setTimeout(() => el.remove(), 3100);
  }

  /* ── 마크다운 ───────────────────────────────────────── */
  function mdToHtml(md) {
    const inline = (s) => esc(s)
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
    const lines = String(md || '').replace(/\r/g, '').split('\n');
    let out = '', i = 0, listOpen = null, inCode = false;
    let code = [];
    const closeList = () => { if (listOpen) { out += `</${listOpen}>`; listOpen = null; } };
    while (i < lines.length) {
      const ln = lines[i];
      if (/^\s*```/.test(ln)) {
        if (inCode) { out += `<pre><code>${esc(code.join('\n'))}</code></pre>`; code = []; inCode = false; }
        else { closeList(); inCode = true; }
        i++; continue;
      }
      if (inCode) { code.push(ln); i++; continue; }
      if (!ln.trim()) { closeList(); i++; continue; }
      if (/^\s*(---|\*\*\*|___)\s*$/.test(ln)) { closeList(); out += '<hr>'; i++; continue; }
      let m;
      if ((m = ln.match(/^(#{1,4})\s+(.*)$/))) {
        closeList(); const lv = Math.min(3, m[1].length);
        out += `<h${lv}>${inline(m[2])}</h${lv}>`; i++; continue;
      }
      if (/^\s*>/.test(ln)) {
        closeList(); const q = [];
        while (i < lines.length && /^\s*>/.test(lines[i])) { q.push(lines[i].replace(/^\s*>\s?/, '')); i++; }
        out += `<blockquote>${inline(q.join(' '))}</blockquote>`; continue;
      }
      if (/^\s*\|/.test(ln)) {
        const rows = [];
        while (i < lines.length && /^\s*\|/.test(lines[i])) { rows.push(lines[i]); i++; }
        const cells = (r) => r.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => c.trim());
        let head = null; const body = [];
        rows.forEach((r, idx) => {
          if (/^[\s|:\-]+$/.test(r)) return;
          if (idx === 0) head = cells(r); else body.push(cells(r));
        });
        out += '<table>';
        if (head) out += '<thead><tr>' + head.map(c => `<th>${inline(c)}</th>`).join('') + '</tr></thead>';
        out += '<tbody>' + body.map(r => '<tr>' + r.map(c => `<td>${inline(c)}</td>`).join('') + '</tr>').join('') + '</tbody></table>';
        continue;
      }
      if ((m = ln.match(/^\s*[-*+]\s+(.*)$/))) {
        if (listOpen !== 'ul') { closeList(); out += '<ul>'; listOpen = 'ul'; }
        out += `<li>${inline(m[1])}</li>`; i++; continue;
      }
      if ((m = ln.match(/^\s*\d+[.)]\s+(.*)$/))) {
        if (listOpen !== 'ol') { closeList(); out += '<ol>'; listOpen = 'ol'; }
        out += `<li>${inline(m[1])}</li>`; i++; continue;
      }
      const para = [ln]; i++;
      while (i < lines.length && lines[i].trim()
        && !/^(#{1,4}\s|\s*[-*+]\s|\s*\d+[.)]\s|```|\s*\||\s*>|---)/.test(lines[i])) { para.push(lines[i]); i++; }
      out += `<p>${inline(para.join(' '))}</p>`;
    }
    if (inCode && code.length) out += `<pre><code>${esc(code.join('\n'))}</code></pre>`;
    closeList();
    return out;
  }

  /* ── 공용 ───────────────────────────────────────────── */
  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); return true; }
    catch (e) {
      try {
        const ta = document.createElement('textarea');
        ta.value = text; ta.style.cssText = 'position:fixed;opacity:0;top:0;left:0';
        document.body.appendChild(ta); ta.select();
        const ok = document.execCommand('copy'); ta.remove(); return ok;
      } catch (e2) { return false; }
    }
  }
  function downloadMd(name, text) {
    downloadBlob(new Blob([text], { type: 'text/markdown;charset=utf-8' }), name);
  }
  function stampName(prefix, ext) {
    const d = new Date();
    return `${prefix}_${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}.${ext}`;
  }

  /* =========================================================
     스레드 저장/조회
     ========================================================= */
  const threadById = (id) => S.threads.find(t => t.id === id);
  function currentThread() {
    const t = threadById(S.threadId);
    return (t && t.agentId === S.selected) ? t : null;
  }
  function threadsOf(agentId) { return S.threads.filter(t => t.agentId === agentId); }

  function createThread(agentId, instruction) {
    const ag = A(agentId);
    const th = {
      id: uid(), agentId, title: short(instruction, 60),
      created: Date.now(), updated: Date.now(), messages: []
    };
    S.threads.unshift(th);
    S.threadId = th.id;
    return th;
  }

  function pushUserMessage(th, text) {
    th.messages.push({ id: uid(), role: 'user', text: String(text), ts: Date.now() });
    th.updated = Date.now();
    if (!th.title) th.title = short(text, 60);
    saveThreads();
  }

  function pushAgentMessage(th, title, body, mode, steps) {
    th.messages.push({
      id: uid(), role: 'agent', title, body, mode: mode || 'demo',
      steps: steps || [], ts: Date.now()
    });
    th.updated = Date.now();
    saveThreads();
  }

  const reportsOf = (th) => th.messages.filter(m => m.role === 'agent');

  /* =========================================================
     AI 호출 (히스토리 컨텍스트 포함)
     ========================================================= */
  function buildHistory(thread) {
    const h = [];
    thread.messages.forEach(m => {
      if (m.role === 'user') h.push({ role: 'user', text: `업무 지시: ${m.text}` });
      else h.push({ role: 'agent', text: `리포트 "${m.title}":\n${m.body}` });
    });
    return h;
  }

  const CONTEXT_RULE = '아래에는 이 대화의 이전 업무 지시와 그때 작성한 리포트가 순서대로 들어 있습니다. 이전 내용을 그대로 반복하지 말고, 반드시 그 맥락을 이어받아 이번 요청에만 해당하는 새 내용을 쓰세요.';

  async function callAI(agentId, history, instruction, opts) {
    const ag = A(agentId), s = S.settings;
    const maxTokens = (opts && opts.maxTokens) || 2600;
    const isFollow = history.length > 0;
    const sys = ag.sys + ' 당신은 같은 대화의 이전 리포트를 기억하고 이어서 답합니다.';
    const user = (opts && opts.test)
      ? '연결 테스트입니다. 정확히 "연결 확인" 네 글자만 출력하세요.'
      : `${isFollow ? CONTEXT_RULE + '\n\n' : ''}이번 요청: ${instruction}\n\n요구사항:\n- 한국어 마크다운으로 작성하고 첫 줄은 "# 제목"으로 시작\n- 인사말·자기소개·메타 설명 금지\n- 표 1개 이상, 목록 2개 이상 포함\n- 900~1400자\n- 마지막 섹션은 "## 다음 액션"으로 하고 항목 2개`;

    if (s.mode === 'gemini') {
      const issue = geminiKeyIssue(s);
      if (issue) throw new Error(issue);
      const contents = [];
      history.forEach(m => {
        contents.push({ role: m.role === 'user' ? 'user' : 'model', parts: [{ text: m.text }] });
      });
      contents.push({ role: 'user', parts: [{ text: user }] });
      const payload = {
        system_instruction: { parts: [{ text: sys }] },
        contents,
        generationConfig: { temperature: 0.85, maxOutputTokens: maxTokens }
      };
      const r = await callGeminiWithFallback(agentId, s.geminiKey, payload);
      const res = r.res, txt = r.txt;
      if (!res.ok) {
        if (r.allBusy) throw new Error(GEMINI_BUSY_MSG);
        throw new Error(`Gemini ${res.status} · ${short(txt, 160)}`);
      }
      if (r.bypassed) toast(`혼잡 우회 · ${r.bypassed.from} → ${r.bypassed.to}로 연결됨`, 'warn');
      let j; try { j = JSON.parse(txt); } catch (e) { throw new Error('Gemini 응답을 해석할 수 없습니다'); }
      const out = ((j.candidates && j.candidates[0] && j.candidates[0].content && j.candidates[0].content.parts) || [])
        .map(p => p.text || '').join('').trim();
      if (!out) throw new Error('Gemini 응답이 비었습니다' + (j.promptFeedback && j.promptFeedback.blockReason ? ` (${j.promptFeedback.blockReason})` : ''));
      return out;
    }

    if (s.mode === 'openai') {
      if (!s.oaiKey) throw new Error('API 키가 없습니다. 설정에서 입력하세요.');
      const base = String(s.oaiBase || 'https://api.openai.com/v1').replace(/\/+$/, '');
      const messages = [{ role: 'system', content: sys }];
      history.forEach(m => messages.push({
        role: m.role === 'user' ? 'user' : 'assistant',
        content: m.text
      }));
      messages.push({ role: 'user', content: user });
      const res = await fetch(base + '/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + s.oaiKey },
        body: JSON.stringify({
          model: s.oaiModel || 'gpt-4o-mini',
          messages, temperature: 0.85, max_tokens: maxTokens
        })
      });
      const txt = await res.text();
      if (!res.ok) throw new Error(`API ${res.status} · ${short(txt, 160)}`);
      let j; try { j = JSON.parse(txt); } catch (e) { throw new Error('응답을 해석할 수 없습니다'); }
      const out = (j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content || '').trim();
      if (!out) throw new Error('응답이 비었습니다');
      return out;
    }
    throw new Error('데모 모드에서는 API를 호출하지 않습니다');
  }

  /* ── 데모 리포트(첫 턴) ─────────────────────────────── */
  function demoReport(agentId, instruction) {
    const body = demoFor(agentId, instruction);
    return body + '\n\n---\n*데모 모드 결과물입니다. 설정에서 API를 연결하면 같은 지시에 실제 AI가 응답합니다.*';
  }

  /* ── 데모 후속 리포트(맥락 이어받기) ────────────────── */
  function demoFollowUp(thread, instruction, agentId) {
    const ag = A(agentId);
    const prev = [...thread.messages].reverse().find(m => m.role === 'agent');
    const prevTitle = prev ? prev.title : '이전 리포트';
    const body0 = prev ? prev.body : '';
    const sum = (body0.match(/##\s*3줄 요약\n([\s\S]*?)(?:\n\n|$)/) || [])[1]
      || (body0.match(/##[^\n]*\n([\s\S]*?)(?:\n\n|$)/) || [])[1] || '';
    const points = sum.split('\n')
      .map(l => l.replace(/^\s*\d+[.)]\s*/, '').replace(/^\s*[-*]\s*/, '').trim())
      .filter(l => l && l.length > 4).slice(0, 3);
    const kw = String(instruction);
    const wantSummary = /요약|짧|간단|핵심만/.test(kw);
    const wantAction = /액션|할 일|실행|다음|계획/.test(kw);
    const wantTable = /표|정리|비교/.test(kw);

    const ctx = points.length
      ? points.map(p => `- ${p}`).join('\n')
      : `- 이전 리포트 "${prevTitle}"의 결론을 기준으로 이어서 정리했습니다.`;

    let core = '';
    if (wantSummary) {
      core = `## 다시 정리한 핵심 3줄
1. ${points[0] || '이전 리포트의 결론은 그대로 유효합니다.'}
2. ${points[1] || '이번 요청에서 새로 확인한 것은 실행 순서입니다.'}
3. ${points[2] || '결정은 미루지 말고 이번 주 안에 처리하는 편이 좋습니다.'}

## 꼭 기억할 것
| 구분 | 내용 | 이유 |
|---|---|---|
| 기준 | 이전 리포트의 결론 | 같은 결론을 반복하지 않기 위해 |
| 변경 | 이번 요청 반영분 | 새 조건 때문에 우선순위가 조정됨 |
| 주의 | 수치·일정은 추정 포함 | 확정 전 재확인 필요 |`;
    } else if (wantAction) {
      core = `## 바로 할 일
| 순서 | 할 일 | 담당 | 걸리는 시간 |
|---|---|---|---|
| 1 | 이전 리포트의 결론을 한 줄로 확정 | ${ag.name} | 10분 |
| 2 | 조건 바뀐 부분만 다시 계산 | ${ag.name} | 30분 |
| 3 | 결과를 리포트에 반영해 공유 | ${ag.name} | 15분 |

## 이번 주 체크
- [ ] 결론 문장 1개로 고정
- [ ] 숫자 근거 2개 확보
- [ ] 다음 사람에게 넘길 요약 3줄 작성`;
    } else if (wantTable) {
      core = `## 요청하신 정리표
| 항목 | 이전 리포트 | 이번 업데이트 | 판단 |
|---|---|---|---|
| 방향 | ${short(points[0] || '기존 결론 유지', 22)} | 같은 방향 유지 | 유지 |
| 우선순위 | 상위 2개 중심 | 1개로 압축 | 축소 |
| 리스크 | 중간 | 낮아짐 | 개선 |
| 다음 확인 | 미정 | 이번 주 | 확정 |`;
    } else {
      core = `## 이어서 본 추가 분석
1. **왜 이어지는가** — ${points[0] || '이전 리포트의 결론이 아직 유효합니다.'}
2. **무엇이 달라졌나** — 이번 요청으로 확인 범위가 넓어졌습니다. 기존 결론에 새 조건을 덧붙여 판단해야 합니다.
3. **그래서 무엇을 하나** — 아래 표의 순서대로 처리하는 것이 가장 빠릅니다.

| 단계 | 할 일 | 확인 기준 |
|---|---|---|
| 1 | 기존 결론 재확인 | 숫자 2개 일치 |
| 2 | 새 조건 반영 | 조건별 영향 1줄 |
| 3 | 최종 정리 | 표 1장으로 요약 |`;
    }

    return `# ${cut(instruction, 40)} — ${ag.role} 후속 보고

> 이전 리포트 "${short(prevTitle, 30)}"의 맥락을 이어받아 작성했습니다.

## 이어받은 맥락
${ctx}

${core}

## 다음 액션
- 이번 답변에서 바뀐 항목만 표시해 이전 리포트에 덧붙이기
- 확정 전 필요한 수치 1개를 다시 확인하기

---
*데모 모드 후속 응답입니다. 이전 리포트와 대화 이력을 함께 참고해 작성했습니다.*`;
  }

  /* =========================================================
     업무 실행 (스레드 턴)
     ========================================================= */
  function stageList(id) {
    const ag = A(id);
    const st = (ag && ag.stages && ag.stages.length) ? ag.stages.slice() : D.GENERIC_STAGES.slice();
    return st.concat('결과 정리 · 저장');
  }

  async function runTurn(thread, instruction, opts) {
    const id = thread.agentId, ag = A(id), st = ST(id);
    if (!instruction || !String(instruction).trim()) return;
    if (st.status === 'working') {
      if (!(opts && opts.silent)) toast(`${ag.name} ${ag.role}이(가) 이미 작업 중입니다`, 'err');
      return;
    }
    const history = buildHistory(thread);
    pushUserMessage(thread, instruction);

    if (S.threadId === thread.id) { renderChat(); renderThreadTools(); updateChips(); }
    if (S.detailThreadId === thread.id) renderDetailChat();

    st.status = 'working'; st.progress = 2; st.stageIndex = 0;
    st.task = String(instruction).trim(); st.logs = []; st.startedAt = Date.now(); st.error = null;
    addLog(id, history.length ? `후속 지시 접수 · 이전 대화 ${history.length}건 참조` : `지시 접수 · ${short(st.task, 40)}`, 'sys');
    if (B()) B().dispatch(id);
    updateAgentBadges();
    if (id === S.selected) renderWork();

    const stages = stageList(id);
    st.timer = setInterval(() => {
      if (st.status !== 'working') return;
      const el = (Date.now() - st.startedAt) / 1000;
      st.progress = Math.max(st.progress, Math.min(93, 93 * (1 - Math.exp(-el / 2.2))));
      const target = Math.floor(st.progress / 100 * stages.length);
      while (st.stageIndex < target && st.stageIndex < stages.length) {
        addLog(id, stages[st.stageIndex]);
        st.stageIndex++;
      }
      if (st.stageIndex > 0) {
        const sname = stages[Math.min(stages.length - 1, st.stageIndex - 1)];
        if (B()) B().progress(id, st.progress, sname.replace(/^[^:]*:\s*/, '').slice(0, 12));
      }
      if (id === S.selected) { renderWork(); renderSteps(); }
      updateHeader();
    }, 760);

    const mode = S.settings.mode;
    try {
      let body, reportTitle = cut(st.task, 46);
      if (mode === 'demo') {
        await sleep(history.length ? 2400 : 3200 + Math.random() * 1400);
        body = history.length ? demoFollowUp(thread, st.task, id) : demoReport(id, st.task);
      } else {
        const t0 = Date.now();
        body = await callAI(id, history, st.task, { silent: !!(opts && opts.silent) });
        const rest = 1600 - (Date.now() - t0);
        if (rest > 0) await sleep(rest);
      }
      if (st.timer) { clearInterval(st.timer); st.timer = null; }
      st.status = 'done'; st.progress = 100; st.stageIndex = stages.length; st.error = null;
      addLog(id, '작업 완료 · 리포트 저장', 'ok');
      pushAgentMessage(thread, reportTitle, body, mode === 'demo' ? 'demo' : 'live', stages);
      if (B()) B().done(id, true);
      updateAgentBadges();
      renderChat(); renderThreadTools(); updateChips();
      if (S.detailThreadId === thread.id) renderDetailChat();
      renderThreadList();
      renderStats();
      if (id === S.selected) renderWork();
      if (!(opts && opts.silent)) toast(`${ag.name} · ${reportTitle} 완료`, 'ok');
    } catch (err) {
      if (st.timer) { clearInterval(st.timer); st.timer = null; }
      st.status = 'idle'; st.progress = 0; st.error = String(err && err.message || err);
      addLog(id, '오류 · ' + st.error, 'err');
      if (B()) B().done(id, false);
      updateAgentBadges();
      if (id === S.selected) renderWork();
      toast('작업 실패: ' + st.error, 'err');
    }
  }

  /* =========================================================
     렌더: 좌측 레일
     ========================================================= */
  function renderFloorList() {
    $('#deptList').innerHTML = FLOORS.map(f => {
      const working = f.agents.filter(id => ST(id).status === 'working').length;
      const on = S.floor === f.id;
      return `<li>
        <button class="dept-item${on ? ' is-active' : ''}" data-floor="${f.id}">
          <span class="dept-ico" style="background:linear-gradient(140deg,${f.color}33,${f.color}0d);border:1px solid ${f.color}55;color:${f.color}">
            <b class="fl-num">${f.level}</b></span>
          <span class="dept-txt"><b>${f.name.split(' · ')[0]}</b><span>${f.brand} · ${f.agents.length}명</span></span>
          <i class="dept-dot" style="background:${working ? '#7fe0ff' : f.color}"></i>
        </button></li>`;
    }).join('');
    $$('#deptList .dept-item').forEach(b => b.addEventListener('click', () => pickFloor(b.dataset.floor)));
  }

  function renderPulse() {
    $('#pulseList').innerHTML = FLOORS.map(f => {
      const states = f.agents.map(id => B() && B().agentState(id) || 'idle');
      const working = f.agents.filter(id => ST(id).status === 'working' || (B() && B().agentState(id) === 'working')).length;
      const meeting = states.concat(f.agents.map(() => '')).filter(s => s === 'meeting').length;
      const resting = states.concat(f.agents.map(() => '')).filter(s => s === 'resting').length;
      const load = Math.min(100, working * 45 + meeting * 20 + resting * 8 + (f.agents.length ? 12 : 0));
      const label = working ? `업무 ${working}` : meeting ? `회의 ${meeting}` : resting ? `휴식 ${resting}` : '대기';
      return `<div class="pulse-row">
        <b>${f.level}F ${f.short}</b>
        <span class="pulse-track"><i style="width:${load}%;background:linear-gradient(90deg,${f.color},${f.color}55)"></i></span>
        <em>${label}</em></div>`;
    }).join('');
  }

  function renderStats() {
    const today = S.threads.filter(t => sameDay(new Date(t.updated), new Date())).length;
    const reports = S.threads.reduce((a, t) => a + reportsOf(t).length, 0);
    const working = Object.values(S.agents).filter(s => s.status === 'working').length;
    const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
    set('todayReports', today);
    set('activeAgents', working);
    set('queuedOrders', reports);
    set('tabReportCount', S.threads.length);
    set('repTotal', S.threads.length);
    set('repToday', today);
    set('repReports', reports);
    set('coToday', today);
    set('hudAgents', 15);
  }

  /* =========================================================
     렌더: 사옥 상단/층 카드
     ========================================================= */
  function renderFloorChips() {
    $('#floorChips').innerHTML = FLOORS.map(f =>
      `<button class="fchip${S.focusFloor === f.id ? ' is-active' : ''}" data-fchip="${f.id}" style="--c:${f.color}">
        <b>${f.level}F</b><span>${f.short}</span></button>`).join('');
    $$('#floorChips .fchip').forEach(b => b.addEventListener('click', () => {
      const id = b.dataset.fchip;
      S.focusFloor = id;
      B().focusFloor(id);
      pickFloor(id, true);
      renderFloorChips();
    }));
  }

  function renderFloorCards() {
    $('#floorCards').innerHTML = FLOORS.map(f => {
      const roster = f.agents.map(id => {
        const ag = A(id), st = ST(id);
        const bs = (B() && B().agentState(id)) || 'idle';
        const state = st.status === 'working' ? 'working' : bs;
        return `<button class="fc-agent${S.selected === id ? ' is-active' : ''}" data-agent="${id}" title="${esc(ag.name)} ${esc(ag.role)}">
          <i style="background:${ag.color}"></i>${esc(ag.name)}
          <em class="dot ${state}"></em></button>`;
      }).join('');
      const working = f.agents.filter(id => ST(id).status === 'working').length;
      return `<button class="floor-card${S.floor === f.id ? ' is-active' : ''}" data-floor="${f.id}" style="--c:${f.color}">
        <span class="fc-top"><b>${f.level}F</b><span>${esc(f.name.split(' · ')[0])}</span>
          <em class="fc-brand">${esc(f.brand)}</em></span>
        <span class="fc-agents">${roster}</span>
        <span class="fc-foot"><i class="live-dot small" style="opacity:${working ? 1 : .25}"></i>${working ? `업무 ${working}명` : '대기 중'} · ${f.agents.length}명</span>
      </button>`;
    }).join('');
    $$('#floorCards .floor-card').forEach(c => c.addEventListener('click', (e) => {
      if (e.target.closest('[data-agent]')) return;
      pickFloor(c.dataset.floor);
    }));
    $$('#floorCards .fc-agent').forEach(b => b.addEventListener('click', (e) => {
      e.stopPropagation();
      selectAgent(b.dataset.agent, true);
    }));
  }

  function renderLegend() {
    const states = Object.keys(AGENTS).map(id => (B() && B().agentState(id)) || 'idle');
    const count = (k) => states.filter(s => s === k).length;
    $('#stageLegend').innerHTML = `
      <span class="lg"><i class="s-working"></i>업무 ${count('working') + count('done')}</span>
      <span class="lg"><i class="s-meeting"></i>회의 ${count('meeting')}</span>
      <span class="lg"><i class="s-walking"></i>이동 ${count('walking')}</span>
      <span class="lg"><i class="s-resting"></i>휴식 ${count('resting')}</span>
      <span class="lg hint">층이나 캐릭터를 눌러 지시하세요 · 드래그로 이동</span>`;
  }

  /* =========================================================
     렌더: 에이전트 헤더/로스터/포트레이트
     ========================================================= */
  function drawPortrait(cv, ag) {
    if (!cv) return;
    const c = cv.getContext('2d');
    const w = cv.width, h = cv.height;
    c.clearRect(0, 0, w, h);
    c.save();
    c.scale(w / 52, h / 52);
    // 배경
    const g = c.createLinearGradient(0, 0, 0, 52);
    g.addColorStop(0, hexA(ag.color, .35)); g.addColorStop(1, 'rgba(6,14,32,.9)');
    c.beginPath(); c.arc(26, 26, 26, 0, Math.PI * 2); c.fillStyle = g; c.fill();
    c.save();
    c.beginPath(); c.arc(26, 26, 26, 0, Math.PI * 2); c.clip();
    // 어깨
    c.beginPath(); c.ellipse(26, 54, 15, 16, 0, 0, Math.PI * 2);
    c.fillStyle = ag.look.cloth; c.fill();
    // 얼굴
    c.beginPath(); c.arc(26, 24, 11, 0, Math.PI * 2); c.fillStyle = ag.look.skin; c.fill();
    // 머리
    c.fillStyle = ag.look.hair;
    if (ag.look.style === 'robot') {
      c.beginPath(); c.roundRect(15, 12, 22, 20, 6); c.fill();
      c.fillStyle = '#0b1c30';
      c.beginPath(); c.roundRect(18, 17, 16, 9, 4); c.fill();
      c.fillStyle = '#5eead4';
      c.beginPath(); c.arc(22.5, 21.5, 1.7, 0, Math.PI * 2); c.fill();
      c.beginPath(); c.arc(29.5, 21.5, 1.7, 0, Math.PI * 2); c.fill();
    } else {
      c.beginPath(); c.arc(26, 22, 12, Math.PI * 0.98, Math.PI * 2.02); c.fill();
      if (['bob', 'long', 'wavy', 'bun', 'ponytail'].indexOf(ag.look.style) >= 0) {
        c.beginPath(); c.ellipse(14, 27, 3.4, 9, 0, 0, Math.PI * 2); c.fill();
        c.beginPath(); c.ellipse(38, 27, 3.4, 9, 0, 0, Math.PI * 2); c.fill();
      }
      c.fillStyle = '#26303f';
      c.beginPath(); c.arc(22.4, 25, 1.1, 0, Math.PI * 2); c.fill();
      c.beginPath(); c.arc(29.6, 25, 1.1, 0, Math.PI * 2); c.fill();
      c.strokeStyle = 'rgba(40,50,70,.6)'; c.lineWidth = 1;
      c.beginPath(); c.moveTo(24, 29.4); c.quadraticCurveTo(26, 30.6, 28, 29.4); c.stroke();
    }
    c.restore();
    c.beginPath(); c.arc(26, 26, 25, 0, Math.PI * 2);
    c.strokeStyle = hexA(ag.color, .75); c.lineWidth = 1.6; c.stroke();
    c.restore();
  }
  function hexA(hex, a) {
    const h = String(hex || '#38bdf8').replace('#', '');
    const n = parseInt(h.length === 3 ? h.split('').map(c => c + c).join('') : h, 16);
    return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
  }

  function renderPanel() {
    const ag = A(S.selected), st = ST(S.selected);
    const fl = FLOOR_BY_ID[ag.floor];
    drawPortrait($('#agPortrait'), ag);
    $('#agName').textContent = `${ag.name} ${ag.role}`;
    $('#agRole').textContent = `${ag.team} · ${fl.level}F ${fl.brand}`;
    $('#agQuote').textContent = ag.quote;
    $('#infoDept').textContent = `${fl.name} (${fl.brand})`;
    $('#infoSpec').textContent = ag.specialty;
    $('#infoCareer').textContent = ag.career;
    $('#infoFloor').textContent = `${fl.level}F · ${fl.short}`;

    // 같은 층 로스터
    $('#floorRoster').innerHTML = fl.agents.map(id => {
      const a2 = A(id);
      const bs = (B() && B().agentState(id)) || 'idle';
      const state = ST(id).status === 'working' ? 'working' : bs;
      return `<button class="fr-item${id === S.selected ? ' is-active' : ''}" data-agent="${id}" style="--c:${a2.color}">
        <span class="fr-dot ${state}"></span>${esc(a2.name)}<em>${esc(a2.role)}</em></button>`;
    }).join('');
    $$('#floorRoster .fr-item').forEach(b => b.addEventListener('click', () => selectAgent(b.dataset.agent)));

    updateChips();
    renderWork();
    renderThreadTools();
    renderChat();
    renderSteps();
    renderConsole();
  }

  function updateChips() {
    const ag = A(S.selected);
    const th = currentThread();
    const list = (th && th.messages.length) ?
      ['더 짧게 요약해줘', '표로 다시 정리', '다음 액션 3개', '리스크만 짚어줘'] : ag.chips;
    $('#chips').innerHTML = list.map(c => `<button class="chip" type="button" data-chip="${esc(c)}">${esc(c)}</button>`).join('');
    $$('#chips .chip').forEach(b => b.addEventListener('click', () => {
      $('#cmdInput').value = b.dataset.chip;
      sendCommand();
    }));
    const ph = (th && th.messages.length)
      ? '이 리포트에 대해 이어서 질문하거나 추가 지시하세요'
      : `${ag.name} ${ag.role}에게 업무를 지시하세요`;
    $('#cmdInput').placeholder = ph;
    $('#composerMode').textContent = S.settings.mode === 'demo' ? '데모 모드' : (S.settings.mode === 'gemini' ? 'Gemini 연결' : 'OpenAI 호환 연결');
  }

  function renderWork() {
    const st = ST(S.selected);
    const pct = Math.round(st.progress);
    const el = document.getElementById('workPct');
    if (!el) return;
    $('#workPct').textContent = pct + '%';
    $('#workBar').style.width = Math.max(0, Math.min(100, st.progress)) + '%';
    $('#workTask').textContent = st.task ? st.task : '대기 중 — 지시를 기다리고 있습니다';
    const stages = stageList(S.selected);
    $('#workStage').textContent = st.status === 'idle'
      ? (st.error ? '마지막 작업 오류' : '대기')
      : (st.status === 'done' ? '완료' : short(stages[Math.min(stages.length - 1, Math.max(0, st.stageIndex - 1))] || '진행 중', 22));
    const ms = st.status === 'working' ? Math.max(0, Date.now() - st.startedAt) : 0;
    $('#workEta').textContent = st.status === 'working'
      ? `경과 ${Math.floor(ms / 1000)}초 · ${pct >= 99 ? '마무리 중' : '진행 중'}`
      : st.status === 'done' ? '리포트 저장됨' : '—';
    $('#livePct').textContent = pct + '%';
    $('#liveBar').style.width = Math.max(0, Math.min(100, st.progress)) + '%';
    $('#liveStage').textContent = st.status === 'idle' ? '대기 중' : st.status === 'done' ? '완료' : '작업 중';
    const badge = $('#agStatus');
    if (badge) {
      const bs = (B() && B().agentState(S.selected)) || 'idle';
      const state = st.status === 'working' ? 'working' : bs;
      const label = st.status === 'working' ? STATUS.working : (STATUS[state] || '대기 중');
      badge.className = 'status-badge ' + state;
      badge.innerHTML = '<i></i>' + label;
    }
  }

  function renderSteps() {
    const st = ST(S.selected);
    const stages = stageList(S.selected);
    $('#liveSteps').innerHTML = stages.map((s, i) => {
      const done = st.status === 'done' || i < st.stageIndex;
      const on = st.status === 'working' && i === Math.max(0, Math.min(stages.length - 1, st.stageIndex));
      return `<div class="step ${done ? 'done' : ''} ${on ? 'on' : ''}">
        <i>${done ? '✓' : i + 1}</i><span>${esc(s)}</span></div>`;
    }).join('');
  }

  function addLog(id, text, cls) {
    const st = ST(id);
    if (!st) return;
    const l = { t: clockStr(), text, cls: cls || '' };
    st.logs.push(l);
    if (st.logs.length > 120) st.logs.shift();
    if (id === S.selected) appendConsoleLine(l);
  }

  const consoleEl = () => $('#liveConsole');
  function renderConsole() {
    const el = consoleEl(); if (!el) return;
    const st = ST(S.selected);
    el.innerHTML = '';
    if (!st.logs.length) {
      el.dataset.empty = '1';
      el.innerHTML = '<div class="ln"><span class="t">--:--:--</span><span class="txt">대기 중 — 지시를 보내면 여기서 작업이 실시간으로 흐릅니다</span></div>';
      return;
    }
    delete el.dataset.empty;
    st.logs.slice(-60).forEach(l => {
      const wrap = document.createElement('div');
      wrap.className = 'ln ' + (l.cls || '');
      wrap.innerHTML = `<span class="t">${esc(l.t)}</span><span class="txt">${esc(l.text)}</span>`;
      el.appendChild(wrap);
    });
    el.scrollTop = el.scrollHeight;
  }
  function appendConsoleLine(l) {
    const el = consoleEl(); if (!el) return;
    if (el.dataset.empty) { el.innerHTML = ''; delete el.dataset.empty; }
    const wrap = document.createElement('div');
    wrap.className = 'ln ' + (l.cls || '');
    wrap.innerHTML = `<span class="t">${esc(l.t)}</span><span class="txt">${esc(l.text)}</span>`;
    el.appendChild(wrap);
    el.scrollTop = el.scrollHeight;
  }

  /* =========================================================
     렌더: 채팅(스레드)
     ========================================================= */
  function fmtAgo(ts) {
    const d = new Date(ts), now = new Date(), diff = (now - d) / 1000;
    if (diff < 60) return '방금 전';
    if (diff < 3600) return Math.floor(diff / 60) + '분 전';
    if (sameDay(d, now)) return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
    if (now - d < 86400000 * 6) return `${Math.floor((now - d) / 86400000)}일 전`;
    return `${d.getMonth() + 1}/${d.getDate()}`;
  }
  function fmtFull(ts) {
    const d = new Date(ts);
    return `${d.getFullYear()}.${pad(d.getMonth() + 1)}.${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function messageHtml(th, m, idx) {
    const ag = A(th.agentId);
    if (m.role === 'user') {
      return `<div class="msg user">
        <div class="bubble">${esc(m.text)}</div>
        <time>${fmtAgo(m.ts)}</time>
      </div>`;
    }
    return `<div class="msg agent">
      <div class="report-card" data-msg="${m.id}" data-idx="${idx}">
        <div class="rc-head">
          <span class="rc-ico"><svg class="ico"><use href="#i-file"/></svg></span>
          <div class="rc-id"><b>${esc(m.title)}</b>
            <span>${esc(ag.name)} ${esc(ag.role)} · ${fmtAgo(m.ts)}
            <em class="rl-mode ${m.mode}">${m.mode === 'demo' ? '데모' : '실제 AI'}</em></span></div>
          <div class="rc-acts">
            <button class="btn ghost xs" data-act="copy" title="복사"><svg class="ico"><use href="#i-copy"/></svg>복사</button>
            <button class="btn ghost xs" data-act="md" title="마크다운 저장"><svg class="ico"><use href="#i-download"/></svg>.md</button>
            <button class="btn ghost xs zip" data-act="zip" title="ZIP으로 내보내기">📦 .zip</button>
          </div>
        </div>
        <div class="rc-body md">${mdToHtml(m.body)}</div>
        <div class="rc-foot">
          <button class="link-btn" data-act="thread">스레드 전체 보기<svg class="ico"><use href="#i-chev"/></svg></button>
          <span class="rc-len">${(m.body || '').length.toLocaleString()}자 · 리포트 ${idx + 1}</span>
        </div>
      </div>
    </div>`;
  }

  function bindChat(el, th) {
    $$('.report-card', el).forEach(card => {
      const idx = Number(card.dataset.idx);
      const m = th.messages[idx];
      if (!m) return;
      const ag = A(th.agentId);
      const copyB = card.querySelector('[data-act="copy"]');
      if (copyB) copyB.addEventListener('click', async () => {
        const ok = await copyText(m.body);
        toast(ok ? '리포트를 복사했습니다' : '복사에 실패했습니다', ok ? 'ok' : 'err');
      });
      const mdB = card.querySelector('[data-act="md"]');
      if (mdB) mdB.addEventListener('click', () => {
        downloadMd(stampName(`DENNY_${ag.name}`, 'md'), m.body);
        toast('.md 파일로 저장했습니다', 'ok');
      });
      const zipB = card.querySelector('[data-act="zip"]');
      if (zipB) zipB.addEventListener('click', () => downloadThreadZip(th, idx));
      const thB = card.querySelector('[data-act="thread"]');
      if (thB) thB.addEventListener('click', () => openThread(th.id));
    });
    const box = el.closest('.chat, .thread-scroll');
    if (box) box.scrollTop = box.scrollHeight;
  }

  function renderChat() {
    const el = $('#chat'); if (!el) return;
    const th = currentThread();
    if (!th || !th.messages.length) {
      el.innerHTML = `<div class="chat-empty">
        <svg class="ico"><use href="#i-spark"/></svg>
        <b>${esc(A(S.selected).name)} ${esc(A(S.selected).role)}</b>
        <p>아래에 업무를 지시하면 새 스레드가 열립니다.<br>지시 → 리포트 → 이어서 질문까지 한 대화로 이어집니다.</p>
      </div>`;
      return;
    }
    el.innerHTML = th.messages.map((m, i) => messageHtml(th, m, i)).join('');
    bindChat(el, th);
  }

  function renderThreadTools() {
    const sel = $('#threadPick');
    const th = currentThread();
    const list = threadsOf(S.selected);
    if (sel) {
      sel.innerHTML = list.length
        ? list.map(t => `<option value="${t.id}"${th && t.id === th.id ? ' selected' : ''}>${esc(short(t.title, 26))} · ${fmtAgo(t.updated)}</option>`).join('')
        : '<option value="">아직 스레드가 없습니다</option>';
      sel.disabled = !list.length;
    }
    const t = $('#threadTitle');
    if (t) t.textContent = th ? short(th.title, 42) : '새 업무 지시';
    const meta = $('#threadMeta');
    if (meta) {
      meta.textContent = th
        ? `${reportsOf(th).length}개 리포트 · ${fmtFull(th.updated)}`
        : `${A(S.selected).name}에게 첫 지시를 내려보세요`;
    }
    const zipTop = $('#threadZip');
    if (zipTop) zipTop.disabled = !th || !reportsOf(th).length;
  }

  /* ── 리포트 탭: 스레드 목록/상세 ─────────────────────── */
  function renderThreadList() {
    const box = $('#threadItems'); if (!box) return;
    const filter = ($('#threadFilter') || {}).value || '';
    const q = (($('#threadSearch') || {}).value || '').trim().toLowerCase();
    let items = S.threads.slice().sort((a, b) => b.updated - a.updated);
    if (filter) items = items.filter(t => t.agentId === filter);
    if (q) items = items.filter(t => (t.title + ' ' + t.messages.map(m => m.text || m.title).join(' ')).toLowerCase().includes(q));
    box.innerHTML = items.length ? items.map(t => {
      const ag = A(t.agentId);
      const reps = reportsOf(t);
      return `<li class="tl-item${t.id === S.detailThreadId ? ' is-active' : ''}" data-thread="${t.id}">
        <span class="tl-dot" style="background:${ag.color}"></span>
        <div class="tl-main"><b>${esc(short(t.title, 40))}</b>
          <span>${esc(ag.name)} ${esc(ag.role)} · 리포트 ${reps.length} · ${fmtAgo(t.updated)}</span></div>
        <em class="tl-count">${t.messages.length}건</em>
      </li>`;
    }).join('') : `<li class="rl-empty">아직 업무 스레드가 없습니다.<br>사옥에서 층이나 캐릭터를 골라<br>첫 업무를 지시해 보세요.</li>`;
    $$('#threadItems .tl-item').forEach(el => el.addEventListener('click', () => openThread(el.dataset.thread, true)));
  }

  function renderDetailChat() {
    const th = threadById(S.detailThreadId);
    const box = $('#detailChat');
    if (!box) return;
    if (!th) {
      box.innerHTML = `<div class="chat-empty"><svg class="ico"><use href="#i-file"/></svg>
        <b>업무 스레드를 선택하세요</b><p>왼쪽 목록에서 스레드를 고르면 대화 전체와 리포트 카드가 열립니다.</p></div>`;
      $('#detailTitle').textContent = '업무 스레드';
      $('#detailMeta').textContent = '—';
      const zb = $('#detailZip'); if (zb) zb.disabled = true;
      return;
    }
    const ag = A(th.agentId);
    const fl = FLOOR_BY_ID[ag.floor];
    $('#detailTitle').textContent = th.title;
    $('#detailMeta').textContent = `${fl.level}F ${fl.name} · ${ag.name} ${ag.role} · 리포트 ${reportsOf(th).length} · ${fmtFull(th.updated)}`;
    box.innerHTML = th.messages.map((m, i) => messageHtml(th, m, i)).join('');
    bindChat(box, th);
    const zb = $('#detailZip'); if (zb) zb.disabled = !reportsOf(th).length;
    const inp = $('#detailInput');
    if (inp) inp.placeholder = '이 리포트에 대해 이어서 질문하거나 추가 지시하세요';
  }

  function openThread(id, inReports) {
    const th = threadById(id);
    if (!th) return;
    S.detailThreadId = id;
    S.threadId = id;
    S.selected = th.agentId;
    S.floor = A(th.agentId).floor;
    if (inReports) setView('reports');
    else setView('home');
    B().setSelected(th.agentId);
    renderPanel();
    renderDetailChat();
    renderThreadList();
    if (inReports) {
      const box = $('#detailChat'); if (box) box.scrollTop = box.scrollHeight;
    }
  }

  /* =========================================================
     지시 보내기
     ========================================================= */
  function sendCommand() {
    const ta = $('#cmdInput');
    const text = ta.value.trim();
    if (!text) { toast('업무 내용을 입력하세요', 'err'); ta.focus(); return; }
    if (ST(S.selected).status === 'working') { toast('이미 작업 중입니다. 완료 후 보내세요', 'err'); return; }
    ta.value = '';
    let th = currentThread();
    if (!th || th.agentId !== S.selected) {
      th = createThread(S.selected, text);
    }
    runTurn(th, text);
    setPane('thread');
    renderThreadTools();
  }

  function sendDetail() {
    const ta = $('#detailInput');
    const th = threadById(S.detailThreadId);
    if (!th) { toast('스레드를 먼저 선택하세요', 'err'); return; }
    const text = ta.value.trim();
    if (!text) { toast('내용을 입력하세요', 'err'); return; }
    if (ST(th.agentId).status === 'working') { toast('해당 에이전트가 작업 중입니다', 'err'); return; }
    ta.value = '';
    runTurn(th, text);
  }

  /* ── 대표실 일괄 지시 ───────────────────────────────── */
  function routeOrder(text) {
    const low = String(text).toLowerCase();
    const matched = [];
    Object.values(AGENTS).forEach(a => {
      if ((a.kw || []).some(k => low.includes(k.toLowerCase()))) matched.push(a.id);
    });
    if (!matched.length) matched.push(S.selected);
    S.orderSel = new Set(matched);
    S.orderTouched = false;
    renderRouting();
  }
  function renderRouting() {
    const ids = Object.keys(AGENTS);
    const chosen = ids.filter(id => S.orderSel.has(id));
    const el = $('#orderRouting');
    if (!S.orderSel.size) {
      el.innerHTML = '<span>자동 배정: 지시를 입력하면 담당 에이전트가 표시됩니다</span>';
      return;
    }
    el.innerHTML = `<span>자동 배정 ${chosen.length}명:</span>` + ids.map(id => {
      const ag = A(id), on = S.orderSel.has(id);
      return `<button type="button" class="rc ${on ? '' : 'off'}" data-rc="${id}"><i style="background:${ag.color}"></i>${ag.name}</button>`;
    }).join('');
    $$('#orderRouting .rc').forEach(b => b.addEventListener('click', () => {
      const id = b.dataset.rc;
      S.orderSel.has(id) ? S.orderSel.delete(id) : S.orderSel.add(id);
      S.orderTouched = true;
      renderRouting();
    }));
  }

  async function runBatch(instruction) {
    const ids = Object.keys(AGENTS).filter(id => S.orderSel.has(id) && ST(id).status !== 'working');
    if (!ids.length) { toast('동시 실행할 에이전트를 선택하세요', 'err'); return; }
    toast(`${ids.length}명 동시 가동 — 스레드가 각각 열립니다`, 'ok');
    const first = ids[0];
    const threads = ids.map(id => createThread(id, instruction));
    // 마지막에 만든 스레드가 아니라 첫 담당자의 스레드를 패널에 남긴다
    S.selected = first;
    S.floor = A(first).floor;
    S.threadId = threads[0].id;
    if (B()) B().setSelected(first);
    renderPanel();
    renderFloorCards();
    setPane('thread');
    await Promise.all(threads.map(th => runTurn(th, instruction, { silent: true })));
    toast('일괄 지시 완료 · 리포트 탭에서 스레드를 확인하세요', 'ok');
  }

  /* =========================================================
     뷰 전환
     ========================================================= */
  function setView(name) {
    S.view = name;
    $$('.view').forEach(v => { const on = v.id === 'view-' + name; v.classList.toggle('is-active', on); v.hidden = !on; });
    $$('.tab').forEach(t => {
      const on = t.dataset.view === name;
      t.classList.toggle('is-active', on);
      t.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    if (name === 'company') renderCompany();
    if (name === 'reports') { renderReportsView(); }
    if (name === 'settings') fillSettings();
    syncSheet();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function setPane(name) {
    S.pane = name;
    $$('.pane').forEach(p => p.classList.toggle('is-active', p.id === 'pane' + name.charAt(0).toUpperCase() + name.slice(1)));
    $$('.rtab').forEach(t => t.classList.toggle('is-active', t.dataset.pane === name));
    if (name === 'live') renderConsole();
    if (name === 'info') renderInfoHistory();
  }

  function renderInfoHistory() {
    const list = threadsOf(S.selected);
    $('#histFull').innerHTML = list.length
      ? list.map(t => {
        const reps = reportsOf(t);
        return `<li class="hist-item" data-thread="${t.id}">
          <svg class="ico"><use href="#i-file"/></svg>
          <div><b>${esc(short(t.title, 46))}</b><span>${fmtAgo(t.updated)} · 리포트 ${reps.length} · 대화 ${t.messages.length}</span></div>
        </li>`;
      }).join('')
      : '<li class="hist-empty">이 에이전트의 스레드가 아직 없습니다.<br>지휘 패널에서 지시를 보내보세요.</li>';
    $$('#histFull .hist-item').forEach(el => el.addEventListener('click', () => openThread(el.dataset.thread)));
  }

  /* ── 계열사(층) 뷰 ──────────────────────────────────── */
  function renderCompany() {
    $('#companyGrid').innerHTML = FLOORS.map(f => {
      const roster = f.agents.map(id => {
        const ag = A(id);
        return `<span class="cc-agent" style="--c:${ag.color}"><i></i>${esc(ag.name)}<em>${esc(ag.role)}</em></span>`;
      }).join('');
      const reps = S.threads.reduce((a, t) => a + reportsOf(t).filter(() => A(t.agentId).floor === f.id).length, 0);
      const working = f.agents.filter(id => ST(id).status === 'working').length;
      return `<button class="company-card" data-floor="${f.id}" style="--c:${f.color}">
        <div class="cc-top">
          <span class="cc-ico" style="background:linear-gradient(140deg,${f.color}33,${f.color}0d);border:1px solid ${f.color}55">
            <b class="fl-num">${f.level}</b></span>
          <span class="cc-name"><b>${esc(f.name)}</b><span>${esc(f.brand)} · ${f.agents.length}명</span></span>
          <span class="status-badge ${working ? 'working' : 'idle'}" style="margin-left:auto"><i></i>${working ? '업무 중' : '대기'}</span>
        </div>
        <p class="cc-desc">${esc(f.desc)}</p>
        <div class="cc-agents">${roster}</div>
        <div class="cc-stats">
          <div><span>에이전트</span><b>${f.agents.length}명</b></div>
          <div><span>리포트</span><b>${reps}건</b></div>
          <div><span>층</span><b>${f.level}F</b></div>
        </div>
        <div class="cc-foot"><span class="cc-link">사옥에서 보기<svg class="ico"><use href="#i-chev"/></svg></span></div>
      </button>`;
    }).join('');
    $$('#companyGrid .company-card').forEach(b => b.addEventListener('click', () => {
      pickFloor(b.dataset.floor);
      setView('home');
    }));
  }

  /* ── 리포트 뷰 ──────────────────────────────────────── */
  function renderReportsView() {
    const sel = $('#threadFilter');
    if (sel && !sel.dataset.init) {
      sel.innerHTML = '<option value="">전체 부서</option>' +
        FLOORS.map(f => `<option value="${f.id}">${f.level}F ${f.name.split(' · ')[0]}</option>`).join('');
      sel.dataset.init = '1';
      sel.addEventListener('change', renderThreadList);
    }
    if (!S.detailThreadId && S.threads.length) S.detailThreadId = S.threads[0].id;
    renderThreadList();
    renderDetailChat();
    renderStats();
  }

  /* ── 층/에이전트 선택 ───────────────────────────────── */
  function pickFloor(fid, keepZoom) {
    const f = FLOOR_BY_ID[fid];
    if (!f) return;
    S.floor = fid;
    S.focusFloor = fid;
    if (!keepZoom) B().focusFloor(fid);
    renderFloorChips();
    renderFloorList();
    renderFloorCards();
    const firstId = f.agents[0];
    const th = threadsOf(firstId)[0];
    S.threadId = th ? th.id : null;
    selectAgent(firstId, false);
  }

  function selectAgent(id, focus) {
    if (!A(id)) return;
    S.selected = id;
    S.floor = A(id).floor;
    const th = threadsOf(id)[0];
    S.threadId = th ? th.id : null;
    if (B()) { B().setSelected(id); if (focus) { B().focusAgent(id); S.focusFloor = S.floor; renderFloorChips(); } }
    renderPanel();
    renderFloorCards();
    renderFloorList();
    renderThreadList();
    if (focus && mqSheet.matches) openSheet();
  }

  /* ── 헤더 ───────────────────────────────────────────── */
  function updateHeader() {
    const working = Object.values(S.agents).filter(s => s.status === 'working');
    const avg = working.length ? Math.round(working.reduce((a, s) => a + s.progress, 0) / working.length) : 100;
    const hp = document.getElementById('hudProgress');
    if (hp) hp.textContent = avg + '%';
    const arc = $('#gaugeArc');
    if (arc) arc.style.strokeDashoffset = String(113 - 113 * avg / 100);
    const hs = document.getElementById('hudStatus');
    if (hs) hs.textContent = working.length ? `${working.length}명 업무 중` : '사옥 정상 운영 중';
    renderStats();
    if (S.view === 'home') renderLegend();
  }

  function updateAgentBadges() {
    Object.keys(AGENTS).forEach(id => {
      const badge = document.querySelector(`[data-badge="${id}"]`);
      if (!badge) return;
      const st = ST(id).status;
      const bs = (B() && B().agentState(id)) || 'idle';
      const state = st === 'working' ? 'working' : bs;
      badge.className = 'status-badge ' + state;
      badge.innerHTML = '<i></i>' + (st === 'working' ? STATUS.working : (STATUS[state] || '대기'));
    });
    renderStats();
  }

  /* =========================================================
     설정
     ========================================================= */
  function fillSettings() {
    const s = S.settings;
    const radio = $(`input[name="aiMode"][value="${s.mode}"]`);
    if (radio) radio.checked = true;
    $('#geminiKey').value = s.geminiKey || '';
    applyGeminiModelOptions(null, { select: s.geminiModel || DEFAULT_SETTINGS.geminiModel });
    if (s.geminiKey && !S.geminiLoadedFor) setGeminiHint('키가 저장되어 있습니다. [내 키로 사용 가능 모델 불러오기]로 확인할 수 있습니다.', '');
    else if (!s.geminiKey) setGeminiHint(GEMINI_HINT_IDLE, '');
    $('#oaiKey').value = s.oaiKey || '';
    $('#oaiBase').value = s.oaiBase || 'https://api.openai.com/v1';
    $('#oaiModel').value = s.oaiModel || 'gpt-4o-mini';
  }
  function readSettings() {
    const mode = ($('input[name="aiMode"]:checked') || {}).value || 'demo';
    S.settings = {
      mode,
      geminiKey: $('#geminiKey').value.trim(),
      geminiModel: $('#geminiModel').value,
      oaiKey: $('#oaiKey').value.trim(),
      oaiBase: $('#oaiBase').value.trim() || 'https://api.openai.com/v1',
      oaiModel: $('#oaiModel').value.trim() || 'gpt-4o-mini'
    };
  }
  function updateModeStrip() {
    const m = S.settings.mode;
    const strip = $('#modeStrip');
    const narrow = window.matchMedia('(max-width: 760px)').matches;
    if (m === 'demo') {
      strip.classList.remove('live');
      $('#modeLabel').textContent = '데모 모드';
      $('#modeDesc').textContent = narrow ? 'API 연결 시 실제 AI 응답' : 'API 키를 연결하면 실제 AI가 응답합니다 (현재는 내장 시뮬레이션)';
      $('#modeGoSettings').innerHTML = 'API 연결하기<svg class="ico"><use href="#i-chev"/></svg>';
    } else {
      strip.classList.add('live');
      const model = m === 'gemini' ? S.settings.geminiModel : S.settings.oaiModel;
      $('#modeLabel').textContent = m === 'gemini' ? 'Gemini 연결' : 'OpenAI 호환 연결';
      $('#modeDesc').textContent = narrow ? `모델 ${model} · 직접 호출` : `모델 ${model} · 브라우저에서 직접 호출 (키는 외부 서버로 전송되지 않음)`;
      $('#modeGoSettings').innerHTML = '설정 열기<svg class="ico"><use href="#i-chev"/></svg>';
    }
    const cm = document.getElementById('composerMode');
    if (cm) cm.textContent = m === 'demo' ? '데모 모드' : (m === 'gemini' ? 'Gemini 연결' : 'OpenAI 호환 연결');
  }
  function setStatus(msg, kind) {
    const el = $('#setStatus');
    el.textContent = msg;
    el.className = 'set-status' + (kind ? ' ' + kind : '');
  }
  async function testConnection() {
    readSettings();
    if (S.settings.mode === 'demo') { setStatus('데모 모드는 연결 테스트가 필요 없습니다', ''); return; }
    const issue = S.settings.mode === 'gemini' ? geminiKeyIssue(S.settings) : openaiKeyIssue(S.settings);
    if (issue) {
      setStatus(issue, 'err');
      if (S.settings.mode === 'gemini') setGeminiHint(issue, 'err');
      toast('키 형식과 모드를 확인하세요', 'err');
      return;
    }
    const key = S.settings.mode === 'gemini' ? S.settings.geminiKey : S.settings.oaiKey;
    if (!key) { setStatus('API 키를 먼저 입력하세요', 'err'); return; }
    setStatus('연결 확인 중…', '');
    const before = S.settings.geminiModel;
    try {
      const t0 = Date.now();
      const out = await callAI('ido_hyeon', [], '연결 테스트', { test: true, maxTokens: 512 });
      const sec = ((Date.now() - t0) / 1000).toFixed(1);
      const g = S.settings.mode === 'gemini' ? (S.lastGemini || {}) : null;
      const swapped = g && S.settings.geminiModel !== before ? ' · 기본 모델 자동 전환' : '';
      const route = g ? (g.bypassed ? ` · 혼잡 우회 · ${g.bypassed.from} → ${g.bypassed.to}` : ` · ${g.model || S.settings.geminiModel}`) : '';
      setStatus(`연결 성공 · ${sec}s${route} · "${short(out.replace(/\n/g, ' '), 30)}"${swapped}`, 'ok');
      if (S.settings.mode === 'gemini') setGeminiHint(`연결 성공 · 사용 모델 ${(g && g.model) || S.settings.geminiModel}${g && g.bypassed ? ' (혼잡 우회)' : ''}`, 'ok');
      toast('API 연결에 성공했습니다', 'ok');
    } catch (e) {
      setStatus('연결 실패 · ' + short(e.message, 120), 'err');
      if (S.settings.mode === 'gemini') setGeminiHint('연결 실패 · ' + short(e.message, 140), 'err');
      toast('연결 실패: ' + short(e.message, 70), 'err');
    }
  }
  function saveSettingsUI() {
    readSettings();
    if (S.settings.mode !== 'demo') {
      const issue = S.settings.mode === 'gemini' ? geminiKeyIssue(S.settings) : openaiKeyIssue(S.settings);
      if (issue) {
        setStatus(issue, 'err');
        if (S.settings.mode === 'gemini') setGeminiHint(issue, 'err');
        return;
      }
    }
    saveSettings();
    updateModeStrip();
    if (S.settings.mode === 'gemini') {
      setGeminiHint(S.settings.geminiKey ? `저장되었습니다 · 사용 모델 ${S.settings.geminiModel}` : GEMINI_HINT_IDLE, 'ok');
    }
    setStatus('저장되었습니다 · ' + (S.settings.mode === 'demo' ? '데모 모드' : (S.settings.mode === 'gemini' ? S.settings.geminiModel : S.settings.oaiModel)), 'ok');
    toast('설정을 저장했습니다', 'ok');
  }

  /* ── 잠금 ───────────────────────────────────────────── */
  let pinBuf = '';
  function showLock() {
    pinBuf = ''; paintPin();
    $('#lockScreen').hidden = false;
    $('#pinErr').classList.remove('show');
  }
  function hideLock() {
    $('#lockScreen').hidden = true;
    try { sessionStorage.setItem(LS_UNLOCK, '1'); } catch (e) { }
  }
  function paintPin() {
    $$('#pinDots i').forEach((d, i) => d.classList.toggle('on', i < pinBuf.length));
  }
  function pressPin(k) {
    if (k === 'clear') { pinBuf = ''; paintPin(); return; }
    if (k === 'del') { pinBuf = pinBuf.slice(0, -1); paintPin(); return; }
    if (pinBuf.length >= 4) return;
    pinBuf += k; paintPin();
    if (pinBuf.length === 4) {
      setTimeout(() => {
        if (pinBuf === PIN) { hideLock(); toast('DENNY AI OFFICE에 접속했습니다', 'ok'); }
        else {
          $('#pinErr').classList.add('show');
          const card = $('.lock-card'); card.classList.add('shake');
          setTimeout(() => card.classList.remove('shake'), 420);
          pinBuf = ''; paintPin();
        }
      }, 130);
    }
  }

  /* ── 모바일 시트 ────────────────────────────────────── */
  const mqSheet = window.matchMedia('(max-width: 1080px)');
  function syncSheet() {
    const fab = $('#sheetFab');
    if (!fab) return;
    if (mqSheet.matches) { fab.hidden = S.view !== 'home'; }
    else { fab.hidden = true; closeSheet(); }
  }
  let sheetOpenedAt = 0;
  function openSheet() {
    sheetOpenedAt = Date.now();
    $('#cmdPanel').classList.add('open');
    $('#sheetBackdrop').hidden = false;
    document.body.classList.add('sheet-open');
  }
  function closeSheet() {
    $('#cmdPanel').classList.remove('open');
    $('#sheetBackdrop').hidden = true;
    document.body.classList.remove('sheet-open');
  }

  /* ── 이벤트 ─────────────────────────────────────────── */
  function bind() {
    $$('.tab').forEach(t => t.addEventListener('click', () => setView(t.dataset.view)));
    $('#modeGoSettings').addEventListener('click', () => setView('settings'));
    $('#lockBtn').addEventListener('click', showLock);
    $('#lockNow').addEventListener('click', showLock);
    $$('.rtab').forEach(t => t.addEventListener('click', () => setPane(t.dataset.pane)));

    $('#cmdForm').addEventListener('submit', (e) => { e.preventDefault(); sendCommand(); });
    $('#cmdInput').addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendCommand(); }
    });
    $('#detailForm').addEventListener('submit', (e) => { e.preventDefault(); sendDetail(); });
    $('#detailInput').addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendDetail(); }
    });

    $('#threadPick').addEventListener('change', (e) => {
      const id = e.target.value;
      if (!id) return;
      S.threadId = id;
      renderChat(); renderThreadTools();
    });
    $('#newThreadBtn').addEventListener('click', () => {
      S.threadId = null;
      renderChat(); renderThreadTools();
      $('#cmdInput').focus();
    });
    $('#threadZip').addEventListener('click', () => {
      const th = currentThread();
      if (th) downloadThreadZip(th);
    });
    $('#detailZip').addEventListener('click', () => {
      const th = threadById(S.detailThreadId);
      if (th) downloadThreadZip(th);
    });
    $('#detailCopy').addEventListener('click', async () => {
      const th = threadById(S.detailThreadId);
      if (!th) return;
      const ok = await copyText(threadTranscript(th));
      toast(ok ? '스레드 전체를 복사했습니다' : '복사에 실패했습니다', ok ? 'ok' : 'err');
    });

    const oi = $('#orderInput');
    oi.addEventListener('input', (e) => {
      const v = e.target.value.trim();
      if (v.length >= 2) routeOrder(v); else { S.orderSel.clear(); renderRouting(); }
    });
    $('#orderForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const v = $('#orderInput').value.trim();
      if (!v) { toast('일괄 지시 내용을 입력하세요', 'err'); return; }
      if (!S.orderSel.size) routeOrder(v);
      runBatch(v);
    });

    $('#threadSearch').addEventListener('input', renderThreadList);
    $('#saveSettings').addEventListener('click', saveSettingsUI);
    $('#testSettings').addEventListener('click', testConnection);
    const loadBtn = $('#geminiLoadModels');
    if (loadBtn) loadBtn.addEventListener('click', () => { readSettings(); loadGeminiModels(); });
    const gk = $('#geminiKey');
    if (gk) {
      const autoLoad = () => {
        const v = gk.value.trim();
        if (v.length < 20 || v === S.geminiLoadedFor) return;
        if (keyLooksOpenAI(v)) {
          setGeminiHint('이 칸에는 OpenAI 키(sk-…)가 들어 있습니다. Gemini 키는 AIza로 시작합니다.', 'err');
          return;
        }
        S.settings.geminiKey = v;
        saveSettings();
        loadGeminiModels();
      };
      gk.addEventListener('paste', () => setTimeout(autoLoad, 80));
      gk.addEventListener('blur', autoLoad);
    }
    $$('input[name="aiMode"]').forEach(r => r.addEventListener('change', () => {
      readSettings(); saveSettings(); updateModeStrip();
      setStatus('모드를 ' + (S.settings.mode === 'demo' ? '데모' : S.settings.mode === 'gemini' ? 'Gemini' : 'OpenAI 호환') + '로 바꿨습니다', 'ok');
    }));
    $$('.eye').forEach(b => b.addEventListener('click', () => {
      const el = document.getElementById(b.dataset.eye);
      el.type = el.type === 'password' ? 'text' : 'password';
      b.textContent = el.type === 'password' ? '보기' : '숨기기';
    }));
    $('#clearReports').addEventListener('click', () => {
      if (!S.threads.length) { setStatus('초기화할 스레드가 없습니다', ''); return; }
      if (!window.confirm('저장된 업무 스레드와 리포트를 모두 삭제할까요?')) return;
      S.threads = []; S.threadId = null; S.detailThreadId = null; saveThreads();
      renderChat(); renderThreadTools(); renderThreadList(); renderDetailChat(); renderStats();
      setStatus('스레드와 리포트를 초기화했습니다', 'ok');
    });

    $$('#pinPad button').forEach(b => b.addEventListener('click', () => pressPin(b.dataset.k)));
    document.addEventListener('keydown', (e) => {
      if (!$('#lockScreen').hidden) {
        if (/^[0-9]$/.test(e.key)) pressPin(e.key);
        if (e.key === 'Backspace') pressPin('del');
      }
      if (e.key === 'Escape') closeSheet();
    });

    // 사옥 컨트롤
    $('#btnFitAll').addEventListener('click', () => {
      S.focusFloor = null;
      B().fitAll(); B().setSelected(S.selected);
      renderFloorChips();
      $$('#btnFitAll').forEach(b => b.classList.add('is-active'));
    });
    $('#btnMeeting').addEventListener('click', () => {
      B().meetingAll();
      S.focusFloor = null; B().fitAll(); renderFloorChips();
      toast('전원 회의 소집 · 각 층 회의 테이블로 이동합니다', 'ok');
    });
    $('#btnRest').addEventListener('click', () => {
      B().restAll();
      S.focusFloor = 'f1'; B().focusFloor('f1'); renderFloorChips();
      toast('휴식 모드 · 1층 라운지로 내려갑니다', 'ok');
    });
    $('#btnResume').addEventListener('click', () => {
      B().resumeAll();
      S.focusFloor = null; B().fitAll(); renderFloorChips();
      toast('업무 복귀 · 각자 자리로 돌아갑니다', 'ok');
    });

    $('#sheetFab').addEventListener('click', openSheet);
    $('#sheetBackdrop').addEventListener('click', () => {
      // 패널을 연 직후 따라오는 클릭으로 바로 닫히지 않게 한다
      if (Date.now() - sheetOpenedAt < 450) return;
      closeSheet();
    });
    $('#sheetGrip').addEventListener('click', closeSheet);
    mqSheet.addEventListener('change', syncSheet);
    let rz = null;
    window.addEventListener('resize', () => {
      clearTimeout(rz);
      rz = setTimeout(() => { updateModeStrip(); renderLegend(); }, 180);
    });
  }

  /* ── 시계 ───────────────────────────────────────────── */
  function tickClock() {
    const d = new Date();
    const time = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
    const ct = document.getElementById('clockTime');
    if (ct) ct.textContent = time;
    const cd = document.getElementById('clockDate');
    if (cd) cd.textContent = `${d.getFullYear()}. ${pad(d.getMonth() + 1)}. ${pad(d.getDate())} (${WD[d.getDay()]})`;
    const lc = document.getElementById('liveClock');
    if (lc) lc.textContent = time;
    if (ST(S.selected).status === 'working') renderWork();
    if (S.view === 'home') { renderLegend(); renderPulse(); }
  }

  /* ── 초기화 ─────────────────────────────────────────── */
  function init() {
    load();
    B().init({
      canvas: $('#officeCanvas'),
      onPickAgent: (id) => selectAgent(id, true),
      onPickFloor: (fid) => pickFloor(fid, true)
    });
    B().setSelected(S.selected);

    renderFloorList();
    renderPulse();
    renderFloorChips();
    renderFloorCards();
    renderRouting();
    renderPanel();
    renderThreadTools();
    renderChat();
    renderStats();
    updateModeStrip();
    updateHeader();
    bind();
    tickClock();
    setInterval(tickClock, 1000);
    syncSheet();
    fillSettings();
    renderCompany();
    renderThreadList();
    renderDetailChat();

    if (!S.threads.length) {
      // 첫 방문: 스레드가 없어도 패널이 비어 보이지 않게 안내
      renderChat();
    }

    const k = new URLSearchParams(location.search).get('k');
    let unlocked = false;
    try { unlocked = sessionStorage.getItem(LS_UNLOCK) === '1'; } catch (e) { }
    if (k === PIN || unlocked) { $('#lockScreen').hidden = true; }
    else showLock();
  }

  window.OFFICE_APP = {
    state: () => ({
      view: S.view, selected: S.selected, floor: S.floor,
      threadId: S.threadId, threads: S.threads.length,
      reports: S.threads.reduce((a, t) => a + reportsOf(t).length, 0),
      settings: { mode: S.settings.mode, model: S.settings.geminiModel }
    }),
    openThread, pickFloor, selectAgent,
    makeZipBlob, downloadThreadZip
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();

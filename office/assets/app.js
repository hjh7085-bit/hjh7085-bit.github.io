/* =========================================================
   DENNY AI OFFICE — app
   ========================================================= */
(function () {
  'use strict';

  const { DEPARTMENTS, AGENTS, STATUS, DEMO, cut } = window.OFFICE_DATA;
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));
  const pad = (n) => String(n).padStart(2, '0');
  const WD = ['일', '월', '화', '수', '목', '금', '토'];
  const PIN = '7085';
  const LS_REP = 'denny.office.reports.v2';
  const LS_SET = 'denny.office.settings.v2';
  const LS_UNLOCK = 'denny.office.unlocked';

  /* ── AI 연결 기본값 ─────────────────────────────────── */
  const GEMINI_API = 'https://generativelanguage.googleapis.com/v1beta';
  // Gemini는 모델 세대 교체가 잦다. 버전을 고정하면 404가 나므로 '최신 Flash' 별칭을 기본값으로 쓴다.
  const DEFAULT_SETTINGS = {
    mode: 'demo',
    geminiKey: '', geminiModel: 'gemini-flash-latest',
    oaiKey: '', oaiBase: 'https://api.openai.com/v1', oaiModel: 'gpt-4o-mini'
  };
  // 드롭다운 추천 순서 (앞쪽이 우선)
  const GEMINI_MODEL_PREF = ['gemini-flash-latest', 'gemini-3.8-flash', 'gemini-3.5-flash-lite', 'gemini-flash-lite-latest', 'gemini-3.7-flash'];
  // 서비스가 종료되어 404가 나는 구버전 — 저장된 값이면 새 기본값으로 바꾼다
  const GEMINI_RETIRED = ['gemini-2.5-flash', 'gemini-2.5-pro', 'gemini-2.0-flash', 'gemini-2.0-flash-lite', 'gemini-1.5-flash', 'gemini-1.5-pro', 'gemini-pro'];
  // 503(high demand)·429(rate limit) 혼잡 시 우회 후보 — 모델 목록을 못 불러와도 이 순서로 시도한다
  const GEMINI_BUSY_STATUS = [429, 503];
  const GEMINI_BUSY_FALLBACK = ['gemini-3.5-flash-lite', 'gemini-flash-lite-latest', 'gemini-3.8-flash', 'gemini-flash-latest'];
  const GEMINI_BUSY_MAX = 3; // 현재 모델을 뺀 순차 우회 시도 횟수
  const GEMINI_BUSY_MSG = '구글 무료 서버가 일시 혼잡합니다. 잠시 후 다시 시도하거나 Lite 모델을 선택해 주세요.';

  const esc = (s) => String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  const short = (s, n) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n) + '…' : s; };
  const uid = () => 'r' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const clockStr = () => { const d = new Date(); return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`; };
  const sameDay = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

  /* ── 상태 ───────────────────────────────────────────── */
  const S = {
    selected: 'ji_eun',
    view: 'home',
    pane: 'info',
    reports: [],
    reportId: null,
    orderSel: new Set(),
    orderTouched: false,
    agents: {},
    settings: Object.assign({}, DEFAULT_SETTINGS),
    geminiModels: [],
    geminiLoadedFor: ''
  };
  Object.keys(AGENTS).forEach(id => {
    S.agents[id] = { status: 'idle', progress: 0, stageIndex: 0, task: '', logs: [], startedAt: 0, timer: null, error: null, reportId: null };
  });

  const A = (id) => AGENTS[id];
  const ST = (id) => S.agents[id];

  /* ── 저장 ───────────────────────────────────────────── */
  function load() {
    try {
      const r = JSON.parse(localStorage.getItem(LS_REP) || '[]');
      if (Array.isArray(r)) S.reports = r.filter(x => x && x.id && x.body);
    } catch (e) { S.reports = []; }
    try {
      const s = JSON.parse(localStorage.getItem(LS_SET) || 'null');
      if (s && typeof s === 'object') S.settings = Object.assign(S.settings, s);
    } catch (e) { /* noop */ }
    // 예전에 저장된 gemini-2.5-flash 등은 API에서 404가 나므로 새 기본 모델로 옮긴다
    if (!S.settings.geminiModel || GEMINI_RETIRED.indexOf(S.settings.geminiModel) >= 0) {
      S.settings.geminiModel = DEFAULT_SETTINGS.geminiModel;
      saveSettings();
    }
  }
  function saveReports() {
    try { localStorage.setItem(LS_REP, JSON.stringify(S.reports.slice(0, 300))); } catch (e) { /* quota */ }
  }
  function saveSettings() {
    try { localStorage.setItem(LS_SET, JSON.stringify(S.settings)); } catch (e) { /* noop */ }
  }

  /* ── Gemini 모델 자동 감지 ───────────────────────────── */
  // 가용 모델 정렬: 별칭·최신 Flash → 3.8 Flash → 3.5 Flash-Lite → 기타 flash → 나머지 gemini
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

  // 드롭다운을 모델 목록으로 채운다 (models가 없으면 기본 추천 목록)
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

  // 모델을 설정·저장소·화면 어디서든 같은 값으로 맞춘다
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
      if (!list.length) {
        setGeminiHint('이 키로 쓸 수 있는 Gemini 모델을 찾지 못했습니다', 'err');
        return [];
      }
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

  /* ── API 키 형식 감지 ───────────────────────────────── */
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
      return 'Gemini 칸에 OpenAI 키(sk-…)가 들어 있습니다. Gemini 모드는 AIza로 시작하는 Google AI Studio 키가 필요합니다. OpenAI 키라면 아래 OpenAI 칸에 넣고 모드를 "OpenAI 호환 API"로 바꿔 주세요.';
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
      return 'OpenAI 칸에 Gemini 키(AIza…)가 들어 있습니다. 모드를 "Google Gemini"로 바꾸고 위 Gemini 칸에 넣어 주세요.';
    }
    return '';
  }

  // 모델이 없어졌을 때(404 등) 판별
  function looksModelMissing(status, txt) {
    if (status === 404) return true;
    return /is not found|not found for API version|is not supported|does not exist|no longer available|unsupported model/i.test(String(txt || ''));
  }

  // 서버가 붐벼서 잠깐 막힌 경우(503 high demand / 429 rate limit) 판별
  // 403·400처럼 키·요청 문제인 오류를 혼잡으로 오인하지 않도록 상태 코드를 먼저 본다
  function looksModelBusy(status, txt) {
    const st = Number(status);
    if (GEMINI_BUSY_STATUS.indexOf(st) >= 0) return true;
    return /high demand|overloaded|temporarily unavailable|server is busy|try again later/i.test(String(txt || ''));
  }

  // 혼잡 우회 후보: 현재 모델과 이미 시도한 모델은 빼고, Lite 계열을 먼저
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

  // Gemini 호출 + 자동 우회
  //  404 → 모델이 사라짐: 사용 가능한 모델로 교체(설정에도 반영)
  //  503·429 → 일시 혼잡·한도: 기본 모델 설정은 그대로 두고 다른 모델로 임시 우회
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
        break; // 키·요청 자체의 문제면 다른 모델을 더 시도해도 같다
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

  // 404가 나면 사용 가능한 모델을 조회해 1순위 모델로 갈아끼운다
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

  /* ── 공용: 복사/다운로드 ─────────────────────────────── */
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
    const blob = new Blob([text], { type: 'text/markdown;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1200);
  }
  function stampName(prefix, ext) {
    const d = new Date();
    return `${prefix}_${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}.${ext}`;
  }

  /* ═════════ 렌더: 좌측 계열사 ═════════ */
  function renderDepts() {
    $('#deptList').innerHTML = DEPARTMENTS.map(d => {
      const ag = d.agent ? A(d.agent) : null;
      return `<li>
        <button class="dept-item" data-dept="${d.id}">
          <span class="dept-ico" style="background:linear-gradient(140deg,${d.color}33,${d.color}0d);border:1px solid ${d.color}55;color:${d.color}">
            <svg class="ico"><use href="#i-${d.icon}"/></svg></span>
          <span class="dept-txt"><b>${d.name}</b><span>${d.ko}</span></span>
          <i class="dept-dot" style="background:${ag && ST(ag.id).status === 'working' ? '#7fe0ff' : d.color}"></i>
        </button></li>`;
    }).join('');
    $$('#deptList .dept-item').forEach(b => b.addEventListener('click', () => openDept(b.dataset.dept)));

    $('#deptPills').innerHTML = DEPARTMENTS.map(d => {
      const ag = d.agent ? A(d.agent) : null;
      const pct = ag && ST(ag.id).status === 'working' ? Math.round(ST(ag.id).progress) : 0;
      return `<button class="pill" data-pill="${d.id}" title="${esc(d.name)} · ${esc(d.tagline)}">
        <i style="background:${d.color}"></i>${d.short}<b>${pct ? pct + '%' : '정상'}</b></button>`;
    }).join('');
    $$('#deptPills .pill').forEach(b => b.addEventListener('click', () => openDept(b.dataset.pill)));
  }

  function renderPulse() {
    $('#pulseList').innerHTML = DEPARTMENTS.map(d => {
      const ag = d.agent ? A(d.agent) : null;
      const st = ag ? ST(ag.id) : null;
      const pct = st ? Math.round(st.progress) : 0;
      const load = st ? (st.status === 'working' ? Math.max(8, pct) : st.status === 'done' ? 100 : 4) : 100;
      const label = st ? (st.status === 'working' ? pct + '%' : st.status === 'done' ? '완료' : '대기') : '자동';
      return `<div class="pulse-row">
        <b>${d.short}</b>
        <span class="pulse-track"><i style="width:${load}%;background:linear-gradient(90deg,${d.color},${d.color}55)"></i></span>
        <em>${label}</em></div>`;
    }).join('');
  }

  function renderStats() {
    const today = S.reports.filter(r => sameDay(new Date(r.ts), new Date())).length;
    const working = Object.values(S.agents).filter(s => s.status === 'working').length;
    $('#todayReports').textContent = today;
    $('#activeAgents').textContent = working;
    $('#queuedOrders').textContent = S.reports.length;
    $('#tabReportCount').textContent = S.reports.length;
    $('#hudAgents').textContent = 246;
    $('#stageTasks').innerHTML = (142 + today) + '<em>건</em>';
    const st2 = document.getElementById('stageTasks2'); if (st2) st2.textContent = String(142 + today);
    $('#coToday').textContent = today;
    const demo = S.reports.filter(r => r.mode === 'demo').length;
    $('#repTotal').textContent = S.reports.length;
    $('#repToday').textContent = today;
    $('#repMode').textContent = demo + ' / ' + (S.reports.length - demo);
  }

  /* ═════════ 렌더: 에이전트 카드 ═════════ */
  function renderAgentGrid() {
    $('#agentGrid').innerHTML = Object.values(AGENTS).map(ag => {
      const st = ST(ag.id);
      return `<button class="agent-card${ag.id === S.selected ? ' is-active' : ''}" data-agent="${ag.id}" style="--c:${ag.color}">
        <span class="ac-top">
          <span class="agent-avatar sm"><img src="${ag.avatar}" alt="${esc(ag.name)} ${esc(ag.rank)}" loading="lazy"></span>
          <span class="ac-id"><b>${ag.name} <em>${ag.rank}</em></b><span>${ag.team}</span></span>
        </span>
        <span class="ac-mid">
          <span class="ac-dept">${ag.deptName}</span>
          <span class="status-badge ${st.status}" data-badge="${ag.id}"><i></i>${STATUS[st.status]}</span>
        </span>
        <span class="ac-bar"><i data-bar="${ag.id}" style="width:${st.progress}%"></i></span>
        <span class="ac-task" data-task="${ag.id}">${st.task ? esc(short(st.task, 34)) : '대기 중 — 지시를 기다립니다'}</span>
      </button>`;
    }).join('');
    $$('#agentGrid .agent-card').forEach(b => b.addEventListener('click', () => {
      selectAgent(b.dataset.agent);
      if (mqSheet.matches) openSheet();
    }));
  }

  function updateAgentCard(id) {
    const st = ST(id);
    const card = $(`[data-agent="${id}"]`);
    if (!card) return;
    const badge = card.querySelector(`[data-badge="${id}"]`);
    if (badge) { badge.className = 'status-badge ' + st.status; badge.innerHTML = '<i></i>' + STATUS[st.status]; }
    const bar = card.querySelector(`[data-bar="${id}"]`);
    if (bar) bar.style.width = Math.max(0, Math.min(100, st.progress)) + '%';
    const task = card.querySelector(`[data-task="${id}"]`);
    if (task) task.textContent = st.task ? short(st.task, 34) : '대기 중 — 지시를 기다립니다';
  }

  /* ═════════ 렌더: 지휘 패널 ═════════ */
  function renderPanel() {
    const ag = A(S.selected), st = ST(S.selected);
    $('#agAvatar').src = ag.avatar;
    $('#agAvatar').alt = `${ag.name} ${ag.rank}`;
    $('#agName').textContent = `${ag.name} ${ag.rank}`;
    $('#agRole').textContent = `${ag.team} · ${ag.deptName}`;
    $('#agQuote').textContent = ag.quote;
    const badge = $('#agStatus');
    badge.className = 'status-badge ' + st.status;
    badge.innerHTML = '<i></i>' + STATUS[st.status];
    $('#infoDept').textContent = `${ag.team} (${ag.deptName})`;
    $('#infoSpec').textContent = ag.specialty;
    $('#infoCareer').textContent = ag.career;
    $('#chips').innerHTML = ag.chips.map(c => `<button class="chip" type="button" data-chip="${esc(c)}">${esc(c)}</button>`).join('');
    $$('#chips .chip').forEach(b => b.addEventListener('click', () => {
      $('#cmdInput').value = b.dataset.chip;
      sendCommand();
    }));
    $('#cmdInput').placeholder = `${ag.name} ${ag.rank}에게 업무를 지시하세요`;
    $('#liveAgent').textContent = `${ag.name} ${ag.rank}`;
    $('#composerMode').textContent = S.settings.mode === 'demo' ? '데모 모드' : (S.settings.mode === 'gemini' ? 'Gemini 연결' : 'OpenAI 호환 연결');
    updateWork();
    renderMiniLog();
    renderHist();
    renderConsole();
    renderSteps();
    $$('#agentGrid .agent-card').forEach(c => c.classList.toggle('is-active', c.dataset.agent === S.selected));
  }

  function updateWork() {
    const st = ST(S.selected);
    const pct = Math.round(st.progress);
    $('#workPct').textContent = pct + '%';
    $('#workBar').style.width = Math.max(0, Math.min(100, st.progress)) + '%';
    $('#workTask').textContent = st.task ? st.task : '대기 중 — 지시를 기다리고 있습니다';
    const stages = stageList(S.selected);
    $('#workStage').textContent = st.status === 'idle'
      ? (st.error ? '마지막 작업 오류' : '대기')
      : (st.status === 'done' ? '완료' : short(stages[Math.min(stages.length - 1, Math.max(0, st.stageIndex - 1))] || '진행 중', 22));
    const el = st.status === 'working' ? Math.max(0, Date.now() - st.startedAt) : 0;
    $('#workEta').textContent = st.status === 'working'
      ? `경과 ${Math.floor(el / 1000)}초 · ${pct >= 99 ? '마무리 중' : '진행 중'}`
      : st.status === 'done' ? '결과 저장됨' : '—';
    $('#livePct').textContent = pct + '%';
    $('#liveBar').style.width = Math.max(0, Math.min(100, st.progress)) + '%';
    $('#liveStage').textContent = st.status === 'idle' ? '대기 중' : st.status === 'done' ? '완료' : '작업 중';
  }

  function stageList(id) {
    return [...A(id).stages, '결과 정리 · 저장'];
  }

  function renderMiniLog() {
    const st = ST(S.selected);
    const rows = st.logs.slice(-3);
    $('#miniLog').innerHTML = rows.length
      ? rows.map(l => `<div><span class="t">${l.t}</span>${esc(l.text)}</div>`).join('')
      : '<div style="color:#4f6d92">대기 중 — 지시를 보내면 로그가 흐릅니다</div>';
  }

  function renderHist() {
    const list = S.reports.filter(r => r.agentId === S.selected).slice(0, 3);
    const mk = (r) => `<li class="hist-item" data-rep="${r.id}">
        <svg class="ico"><use href="#i-file"/></svg>
        <div><b>${esc(short(r.title, 46))}</b><span>${fmtAgo(r.ts)} · ${r.mode === 'demo' ? '데모' : '실제 AI'}</span></div>
      </li>`;
    $('#histList').innerHTML = list.length ? list.map(mk).join('') : '<li class="hist-empty">아직 생성된 리포트가 없습니다</li>';
    const all = S.reports.filter(r => r.agentId === S.selected);
    $('#histFull').innerHTML = all.length
      ? all.map(mk).join('')
      : '<li class="hist-empty">이 에이전트의 리포트가 아직 없습니다.<br>지휘 패널에서 지시를 보내보세요.</li>';
    $$('.hist-item').forEach(el => el.addEventListener('click', () => openReport(el.dataset.rep)));
  }

  /* 실시간 콘솔 */
  const consoleEl = () => $('#liveConsole');
  function lineNode(l, plain) {
    const wrap = document.createElement('div');
    wrap.className = 'ln ' + (l.cls || '');
    const t = document.createElement('span'); t.className = 't'; t.textContent = l.t;
    const s = document.createElement('span'); s.className = 'txt'; s.textContent = l.text;
    wrap.append(t, s);
    return wrap;
  }
  function renderConsole() {
    const el = consoleEl(); if (!el) return;
    const st = ST(S.selected);
    el.innerHTML = '';
    if (!st.logs.length) {
      el.dataset.empty = '1';
      el.innerHTML = '<div class="ln" style="color:#4f6d92"><span class="t">--:--:--</span><span class="txt">대기 중 — 지시를 보내면 여기서 작업이 실시간으로 흐릅니다</span></div>';
      return;
    }
    delete el.dataset.empty;
    st.logs.slice(-60).forEach(l => el.appendChild(lineNode(l)));
    el.scrollTop = el.scrollHeight;
  }
  function appendConsoleLine(l) {
    const el = consoleEl(); if (!el) return;
    if (el.dataset.empty) { el.innerHTML = ''; delete el.dataset.empty; }
    const wrap = lineNode(l, true);
    const s = wrap.querySelector('.txt');
    const text = s.textContent; s.textContent = '';
    const caret = document.createElement('span'); caret.className = 'caret';
    wrap.appendChild(caret); el.appendChild(wrap);
    el.scrollTop = el.scrollHeight;
    let i = 0;
    const step = () => {
      if (!wrap.isConnected) return;
      if (i >= text.length) { caret.remove(); return; }
      s.textContent += text[i++];
      if (i % 3 === 0) el.scrollTop = el.scrollHeight;
      setTimeout(step, 13);
    };
    step();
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
    const l = { t: clockStr(), text, cls: cls || '' };
    st.logs.push(l);
    if (st.logs.length > 120) st.logs.shift();
    if (id === S.selected) { appendConsoleLine(l); renderMiniLog(); }
  }

  /* ═════════ 헤더 ═════════ */
  function updateHeader() {
    const working = Object.entries(S.agents).filter(([, s]) => s.status === 'working');
    const avg = working.length
      ? Math.round(working.reduce((a, [, s]) => a + s.progress, 0) / working.length)
      : 100;
    $('#hudProgress').textContent = avg + '%';
    const arc = $('#gaugeArc');
    if (arc) arc.style.strokeDashoffset = String(113 - 113 * avg / 100);
    $('#hudStatus').textContent = working.length ? `${working.length}개 에이전트 작업 중` : '시스템 정상 운영 중';
    $$('#pulseList .pulse-row').length && renderPulse();
    renderStats();
    Object.keys(AGENTS).forEach(updateAgentCard);
  }

  /* ═════════ 업무 실행 ═════════ */
  function demoReport(id, instruction) {
    const fn = DEMO[id];
    const body = fn ? fn(instruction) : `# ${cut(instruction, 40)}\n\n## 요약\n- 지시 내용을 기준으로 정리한 초안입니다.\n\n## 다음 액션\n- 세부 항목 확정`;
    return body + '\n\n---\n*데모 모드 결과물입니다. 설정에서 API를 연결하면 같은 지시에 실제 AI가 응답합니다.*';
  }

  async function callAI(id, instruction, opts) {
    const ag = A(id), s = S.settings;
    const maxTokens = (opts && opts.maxTokens) || 2400;
    const sys = ag.sys;
    const user = (opts && opts.test)
      ? '연결 테스트입니다. 정확히 "연결 확인" 네 글자만 출력하세요.'
      : `업무 지시: ${instruction}\n\n요구사항:\n- 한국어 마크다운으로 작성하고 첫 줄은 "# 제목"으로 시작\n- 인사말·자기소개·메타 설명 금지\n- 표 1개 이상, 목록 2개 이상 포함\n- 900~1400자\n- 마지막 섹션은 "## 다음 액션"으로 하고 항목 2개`;

    if (s.mode === 'gemini') {
      const issue = geminiKeyIssue(s);
      if (issue) throw new Error(issue);
      const payload = {
        system_instruction: { parts: [{ text: sys }] },
        contents: [{ role: 'user', parts: [{ text: user }] }],
        generationConfig: { temperature: 0.85, maxOutputTokens: maxTokens }
      };
      // 404(모델 종료)와 503·429(혼잡) 모두 callGeminiWithFallback이 처리한다
      const r = await callGeminiWithFallback(id, s.geminiKey, payload);
      const res = r.res, txt = r.txt;
      if (!res.ok) {
        if (r.allBusy) throw new Error(GEMINI_BUSY_MSG);
        throw new Error(`Gemini ${res.status} · ${short(txt, 160)}`);
      }
      if (r.bypassed && !(opts && opts.silent)) toast(`혼잡 우회 · ${r.bypassed.from} → ${r.bypassed.to}로 연결됨`, 'warn');
      let j; try { j = JSON.parse(txt); } catch (e) { throw new Error('Gemini 응답을 해석할 수 없습니다'); }
      const out = ((j.candidates && j.candidates[0] && j.candidates[0].content && j.candidates[0].content.parts) || [])
        .map(p => p.text || '').join('').trim();
      if (!out) throw new Error('Gemini 응답이 비었습니다' + (j.promptFeedback && j.promptFeedback.blockReason ? ` (${j.promptFeedback.blockReason})` : ''));
      return out;
    }

    if (s.mode === 'openai') {
      if (!s.oaiKey) throw new Error('API 키가 없습니다. 설정에서 입력하세요.');
      const base = String(s.oaiBase || 'https://api.openai.com/v1').replace(/\/+$/, '');
      const res = await fetch(base + '/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + s.oaiKey },
        body: JSON.stringify({
          model: s.oaiModel || 'gpt-4o-mini',
          messages: [{ role: 'system', content: sys }, { role: 'user', content: user }],
          temperature: 0.85,
          max_tokens: maxTokens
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

  async function runTask(id, instruction, opts) {
    const ag = A(id), st = ST(id);
    if (!instruction || !String(instruction).trim()) return;
    if (st.status === 'working') {
      if (!(opts && opts.silent)) toast(`${ag.name} ${ag.rank}이(가) 이미 작업 중입니다`, 'err');
      return;
    }
    if (st.timer) { clearInterval(st.timer); st.timer = null; }
    st.status = 'working'; st.progress = 2; st.stageIndex = 0; st.task = String(instruction).trim();
    st.logs = []; st.startedAt = Date.now(); st.error = null; st.reportId = null;
    addLog(id, `지시 접수 · ${short(st.task, 40)}`, 'sys');
    updateAgentCard(id);
    if (id === S.selected) { renderPanel(); }
    updateHeader();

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
      updateAgentCard(id);
      if (id === S.selected) { updateWork(); renderSteps(); }
      updateHeader();
    }, 760);

    const mode = S.settings.mode;
    try {
      let body;
      if (mode === 'demo') {
        await sleep(3600 + Math.random() * 1500);
        body = demoReport(id, st.task);
      } else {
        const t0 = Date.now();
        body = await callAI(id, st.task, { silent: !!(opts && opts.silent) });
        const rest = 2200 - (Date.now() - t0);
        if (rest > 0) await sleep(rest);
      }
      if (st.timer) { clearInterval(st.timer); st.timer = null; }
      st.status = 'done';
      st.progress = 100;
      st.stageIndex = stages.length;
      st.error = null;
      addLog(id, '작업 완료 · 리포트 저장', 'ok');
      const rep = saveReport(id, st.task, body, mode === 'demo' ? 'demo' : 'live');
      st.reportId = rep.id;
      updateAgentCard(id);
      if (id === S.selected) { renderPanel(); }
      updateHeader();
      if (!(opts && opts.silent)) toast(`${ag.name} ${ag.rank} · ${rep.title} 완료`, 'ok');
    } catch (err) {
      if (st.timer) { clearInterval(st.timer); st.timer = null; }
      st.status = 'idle'; st.progress = 0; st.error = String(err && err.message || err);
      addLog(id, '오류 · ' + st.error, 'err');
      updateAgentCard(id);
      if (id === S.selected) { renderPanel(); }
      updateHeader();
      toast('작업 실패: ' + st.error, 'err');
    }
  }

  function saveReport(agentId, instruction, body, mode) {
    const ag = A(agentId);
    const rep = {
      id: uid(), agentId, agent: `${ag.name} ${ag.rank}`, dept: ag.deptName,
      title: short(instruction, 46), instruction, body, mode, ts: Date.now()
    };
    S.reports.unshift(rep);
    S.reports = S.reports.slice(0, 300);
    saveReports();
    renderReports();
    renderHist();
    renderStats();
    return rep;
  }

  /* ═════════ 지시 전송 ═════════ */
  function sendCommand() {
    const ta = $('#cmdInput');
    const text = ta.value.trim();
    if (!text) { toast('업무 내용을 입력하세요', 'err'); ta.focus(); return; }
    if (ST(S.selected).status === 'working') { toast('이미 작업 중입니다. 완료 후 보내세요', 'err'); return; }
    ta.value = '';
    runTask(S.selected, text);
    if (S.pane !== 'live') setPane('live');
  }

  function routeOrder(text) {
    const low = String(text).toLowerCase();
    const matched = [];
    DEPARTMENTS.forEach(d => {
      if (!d.agent) return;
      if (d.kw.some(k => low.includes(k.toLowerCase()))) matched.push(d.agent);
    });
    if (!matched.length) Object.values(AGENTS).forEach(a => matched.push(a.id));
    S.orderSel = new Set(matched);
    S.orderTouched = false;
    renderRouting();
  }
  function renderRouting() {
    const ids = Object.keys(AGENTS);
    const chosen = ids.filter(id => S.orderSel.has(id));
    const el = $('#orderRouting');
    if (!S.orderSel.size) {
      el.textContent = '자동 배정: 지시를 입력하면 담당 에이전트가 표시됩니다';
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
    toast(`${ids.length}개 에이전트 동시 가동 — ${ids.map(i => A(i).name).join(' · ')}`, 'ok');
    if (!S.orderSel.has(S.selected) && ids.length) selectAgent(ids[0]);
    setPane('live');
    await Promise.all(ids.map(id => runTask(id, instruction, { silent: true })));
    toast('일괄 지시 완료 · 리포트 탭에서 확인하세요', 'ok');
  }

  /* ═════════ 리포트 뷰 ═════════ */
  function renderReports() {
    const sel = $('#reportFilter');
    if (sel && !sel.dataset.init) {
      sel.innerHTML = '<option value="">전체 에이전트</option>' +
        Object.values(AGENTS).map(a => `<option value="${a.id}">${a.name} ${a.rank}</option>`).join('');
      sel.dataset.init = '1';
      sel.addEventListener('change', renderReportList);
    }
    renderReportList();
    renderStats();
    renderReportDetail(S.reportId);
  }

  function renderReportList() {
    const filter = ($('#reportFilter') || {}).value || '';
    const q = (($('#reportSearch') || {}).value || '').trim().toLowerCase();
    let items = S.reports.slice();
    if (filter) items = items.filter(r => r.agentId === filter);
    if (q) items = items.filter(r => (r.title + ' ' + r.body.slice(0, 200)).toLowerCase().includes(q));
    $('#reportItems').innerHTML = items.length ? items.map(r => {
      const ag = A(r.agentId);
      return `<li class="rl-item ${r.id === S.reportId ? 'is-active' : ''}" data-rep="${r.id}">
        <b>${esc(r.title)}</b>
        <div class="rl-meta"><span>${esc(ag ? ag.name : r.agent)}</span><span>·</span><span>${fmtAgo(r.ts)}</span>
        <span class="rl-mode ${r.mode}">${r.mode === 'demo' ? '데모' : '실제'}</span></div>
      </li>`;
    }).join('') : `<li class="rl-empty">아직 리포트가 없습니다.<br>홈에서 에이전트에게 업무를 지시하면<br>여기에 자동 저장됩니다.</li>`;
    $$('#reportItems .rl-item').forEach(el => el.addEventListener('click', () => openReport(el.dataset.rep)));
  }

  function renderReportDetail(id) {
    const r = S.reports.find(x => x.id === id);
    const box = $('#reportDetail');
    if (!r) {
      box.innerHTML = `<div class="rep-empty">
        <svg class="ico"><use href="#i-file"/></svg>
        <p>리포트를 선택하면 내용이 표시됩니다.<br>${S.reports.length ? '왼쪽 목록에서 골라 주세요.' : '먼저 에이전트에게 업무를 지시해 보세요.'}</p>
      </div>`;
      return;
    }
    const ag = A(r.agentId);
    box.innerHTML = `
      <div class="rep-head">
        <div>
          <h2>${esc(r.title)}</h2>
          <div class="rep-meta">
            <span class="who">${esc(r.agent)}</span><span>·</span><span>${esc(r.dept || '')}</span><span>·</span>
            <span>${fmtFull(r.ts)}</span>
            <span class="rl-mode ${r.mode}">${r.mode === 'demo' ? '데모 모드' : '실제 AI'}</span>
          </div>
        </div>
        <div class="rep-actions">
          <button class="btn ghost sm" data-act="copy"><svg class="ico"><use href="#i-copy"/></svg>복사</button>
          <button class="btn ghost sm" data-act="md"><svg class="ico"><use href="#i-download"/></svg>.md</button>
          <button class="btn ghost sm" data-act="del"><svg class="ico"><use href="#i-trash"/></svg>삭제</button>
        </div>
      </div>
      <div class="md">${mdToHtml(r.body)}</div>`;
    box.querySelector('[data-act="copy"]').addEventListener('click', async () => {
      const ok = await copyText(r.body);
      toast(ok ? '리포트를 복사했습니다' : '복사에 실패했습니다', ok ? 'ok' : 'err');
    });
    box.querySelector('[data-act="md"]').addEventListener('click', () => {
      downloadMd(stampName(`DENNY_${r.agent.replace(/\s/g, '')}`, 'md'), r.body);
      toast('.md 파일로 저장했습니다', 'ok');
    });
    box.querySelector('[data-act="del"]').addEventListener('click', () => {
      if (!window.confirm('이 리포트를 삭제할까요?')) return;
      S.reports = S.reports.filter(x => x.id !== r.id);
      S.reportId = null;
      saveReports(); renderReports(); renderHist(); renderStats();
      toast('리포트를 삭제했습니다');
    });
  }

  function openReport(id) {
    S.reportId = id;
    setView('reports');
    renderReports();
    renderReportDetail(id);
    $$('#reportItems .rl-item').forEach(el => el.classList.toggle('is-active', el.dataset.rep === id));
    const det = $('#reportDetail');
    if (det && window.matchMedia('(max-width: 980px)').matches) {
      window.scrollTo({ top: det.offsetTop - 96, behavior: 'smooth' });
    }
    setPane('info');
  }

  /* ═════════ 시각 포맷 ═════════ */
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

  /* ═════════ 계열사 뷰 ═════════ */
  function renderCompany() {
    $('#companyGrid').innerHTML = DEPARTMENTS.map(d => {
      const ag = d.agent ? A(d.agent) : null;
      const st = ag ? ST(ag.id) : null;
      const mine = S.reports.filter(r => r.agentId === d.agent).length;
      const status = st ? STATUS[st.status] : '자동 운영';
      return `<button class="company-card" data-dept="${d.id}" style="--c:${d.color}">
        <div class="cc-top">
          <span class="cc-ico" style="background:linear-gradient(140deg,${d.color}33,${d.color}0d);border:1px solid ${d.color}55">
            <svg class="ico"><use href="#i-${d.icon}"/></svg></span>
          <span class="cc-name"><b>${d.name}</b><span>${d.ko} · ${d.desc}</span></span>
          <span class="status-badge ${st ? st.status : 'idle'}" style="margin-left:auto"><i></i>${status}</span>
        </div>
        <p class="cc-desc">${d.tagline}</p>
        <div class="cc-stats">
          <div><span>에이전트</span><b>${d.members}명</b></div>
          <div><span>오늘 산출물</span><b>${mine}건</b></div>
          <div><span>진행률</span><b>${st ? (st.status === 'working' ? Math.round(st.progress) + '%' : st.status === 'done' ? '100%' : '—') : '100%'}</b></div>
        </div>
        <div class="cc-foot">
          <span class="cc-members">
            ${ag ? `<span class="agent-avatar"><img src="${ag.avatar}" alt=""></span><span style="font-size:10.5px;color:#cfe2fa">${ag.name} ${ag.rank}</span>`
        : '<span style="font-size:10.5px;color:#9fd4ff">상시 자동 운영 · 대표실 일괄 지시로 호출</span>'}
          </span>
          <span class="cc-link">${ag ? '지시하기' : '자세히'}<svg class="ico"><use href="#i-chev"/></svg></span>
        </div>
      </button>`;
    }).join('');
    $$('#companyGrid .company-card').forEach(b => b.addEventListener('click', () => openDept(b.dataset.dept)));
    renderStats();
  }

  function openDept(deptId) {
    const d = DEPARTMENTS.find(x => x.id === deptId);
    if (!d) return;
    if (!d.agent) {
      toast('DENNY Life는 상시 자동 운영 중입니다 · 대표실 일괄 지시로 호출하세요');
      setView('home');
      $('#orderInput').focus();
      return;
    }
    selectAgent(d.agent);
    setView('home');
    if (mqSheet.matches) openSheet();
    else $('#cmdInput').focus();
  }

  function selectAgent(id) {
    if (!AGENTS[id]) return;
    S.selected = id;
    renderPanel();
    $$('#agentGrid .agent-card').forEach(c => c.classList.toggle('is-active', c.dataset.agent === id));
  }

  /* ═════════ 뷰/탭 ═════════ */
  function setView(name) {
    S.view = name;
    $$('.view').forEach(v => { const on = v.id === 'view-' + name; v.classList.toggle('is-active', on); v.hidden = !on; });
    $$('.tab').forEach(t => {
      const on = t.dataset.view === name;
      t.classList.toggle('is-active', on);
      t.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    if (name === 'company') renderCompany();
    if (name === 'reports') renderReports();
    if (name === 'settings') fillSettings();
    syncSheet();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function setPane(name) {
    S.pane = name;
    $$('.pane').forEach(p => p.classList.toggle('is-active', p.id === 'pane' + name.charAt(0).toUpperCase() + name.slice(1)));
    $$('.rtab').forEach(t => t.classList.toggle('is-active', t.dataset.pane === name));
    if (name === 'live') renderConsole();
    if (name === 'hist') renderHist();
  }

  /* ═════════ 설정 ═════════ */
  function fillSettings() {
    const s = S.settings;
    const radio = $(`input[name="aiMode"][value="${s.mode}"]`);
    if (radio) radio.checked = true;
    $('#geminiKey').value = s.geminiKey || '';
    applyGeminiModelOptions(null, { select: s.geminiModel || DEFAULT_SETTINGS.geminiModel });
    if (s.geminiKey && !S.geminiLoadedFor) setGeminiHint('키가 저장되어 있습니다. [내 키로 사용 가능 모델 불러오기]로 지금 쓸 수 있는 모델을 확인할 수 있습니다.', '');
    else if (!s.geminiKey) setGeminiHint(GEMINI_HINT_IDLE, '');
    $('#oaiKey').value = s.oaiKey || '';
    $('#oaiBase').value = s.oaiBase || 'https://api.openai.com/v1';
    $('#oaiModel').value = s.oaiModel || 'gpt-4o-mini';
    highlightModeCards();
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
  function highlightModeCards() {
    $$('.mode-card').forEach(c => c.classList.remove('on'));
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
    $('#composerMode').textContent = m === 'demo' ? '데모 모드' : (m === 'gemini' ? 'Gemini 연결' : 'OpenAI 호환 연결');
  }

  function setStatus(msg, kind) {
    const el = $('#setStatus');
    el.textContent = msg;
    el.className = 'set-status' + (kind ? ' ' + kind : '');
  }

  async function testConnection() {
    readSettings();
    if (S.settings.mode === 'demo') { setStatus('데모 모드는 연결 테스트가 필요 없습니다', ''); return; }
    // 키 형식·모드 짝이 맞지 않으면 호출 전에 먼저 짚어 준다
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
      const out = await callAI('ji_eun', '연결 테스트', { test: true, maxTokens: 512 });
      const sec = ((Date.now() - t0) / 1000).toFixed(1);
      const g = S.settings.mode === 'gemini' ? (S.lastGemini || {}) : null;
      // 혼잡 우회로 붙었으면 어떤 모델로 넘어갔는지 상태줄에 그대로 적는다
      const swapped = g && S.settings.geminiModel !== before ? ' · 기본 모델 자동 전환' : '';
      const route = g
        ? (g.bypassed ? ` · 혼잡 우회 · ${g.bypassed.from} → ${g.bypassed.to}로 연결됨` : ` · ${g.model || S.settings.geminiModel}`)
        : '';
      setStatus(`연결 성공 · ${sec}s${route} · "${short(out.replace(/\n/g, ' '), 30)}"${swapped}`, 'ok');
      if (S.settings.mode === 'gemini') setGeminiHint(`연결 성공 · 사용 모델 ${(g && g.model) || S.settings.geminiModel}${g && g.bypassed ? ' (혼잡 우회)' : ''}`, 'ok');
      toast(g && g.bypassed ? `혼잡 우회 · ${g.bypassed.to}로 연결됐습니다` : 'API 연결에 성공했습니다', 'ok');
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
      setGeminiHint(S.settings.geminiKey
        ? `저장되었습니다 · 사용 모델 ${S.settings.geminiModel}`
        : GEMINI_HINT_IDLE, 'ok');
    }
    setStatus('저장되었습니다 · ' + (S.settings.mode === 'demo' ? '데모 모드' : (S.settings.mode === 'gemini' ? S.settings.geminiModel : S.settings.oaiModel)), 'ok');
    toast('설정을 저장했습니다', 'ok');
  }

  /* ═════════ 잠금 ═════════ */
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

  /* ═════════ 모바일 시트 ═════════ */
  const mqSheet = window.matchMedia('(max-width: 980px)');
  function syncSheet() {
    const fab = $('#sheetFab');
    if (mqSheet.matches) { fab.hidden = S.view !== 'home'; }
    else { fab.hidden = true; closeSheet(); }
  }
  function openSheet() {
    $('#cmdPanel').classList.add('open');
    $('#sheetBackdrop').hidden = false;
    document.body.classList.add('sheet-open');
  }
  function closeSheet() {
    $('#cmdPanel').classList.remove('open');
    $('#sheetBackdrop').hidden = true;
    document.body.classList.remove('sheet-open');
  }

  /* ═════════ 홀로그램 지구본 ═════════ */
  function initGlobe() {
    const cv = $('#globeCanvas');
    if (!cv) return;
    const ctx = cv.getContext('2d');
    if (!ctx) return;
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let W = 330, H = 330, dpr = 1, R = 100, cx = 165, cy = 165;

    function resize() {
      const r = cv.getBoundingClientRect();
      W = Math.max(160, Math.round(r.width || 330));
      H = Math.max(160, Math.round(r.height || 330));
      dpr = Math.min(2, window.devicePixelRatio || 1);
      cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      cx = W / 2; cy = H / 2;
      R = Math.min(W, H) * 0.335;
    }
    resize();
    window.addEventListener('resize', resize);

    const grid = [];
    for (let lat = -80; lat <= 80; lat += 16) {
      for (let lon = 0; lon < 360; lon += 10) grid.push([lat, lon]);
    }
    const cities = [];
    let seed = 20261128;
    const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
    for (let i = 0; i < 46; i++) cities.push([-58 + rnd() * 116, rnd() * 360, rnd() * 6.283]);

    let rot = 0, last = performance.now(), raf = 0;

    function project(lat, lon) {
      const a = lat * Math.PI / 180;
      const b = (lon + rot) * Math.PI / 180;
      const x = Math.cos(a) * Math.sin(b);
      const y = Math.sin(a);
      const z = Math.cos(a) * Math.cos(b);
      return [cx + x * R, cy - y * R, z];
    }
    function ringPts(tilt, phase, scale, n) {
      const pts = [];
      const ct = Math.cos(tilt), st = Math.sin(tilt);
      for (let i = 0; i <= n; i++) {
        const t = (i / n) * Math.PI * 2;
        let x = Math.cos(t) * scale, y = Math.sin(t) * scale * ct, z = Math.sin(t) * st;
        const ca = Math.cos(phase), sa = Math.sin(phase);
        const x2 = x * ca - z * sa, z2 = x * sa + z * ca;
        pts.push([cx + x2 * R, cy + y * R, z2]);
      }
      return pts;
    }

    function draw(now) {
      const t = (now || 0) / 1000;
      ctx.clearRect(0, 0, W, H);

      // 외곽 글로우
      const g = ctx.createRadialGradient(cx, cy, R * 0.2, cx, cy, R * 1.85);
      g.addColorStop(0, 'rgba(56,189,248,0.20)');
      g.addColorStop(0.45, 'rgba(37,99,235,0.10)');
      g.addColorStop(1, 'rgba(2,8,22,0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, W, H);

      // 구체
      const sphere = ctx.createRadialGradient(cx - R * 0.38, cy - R * 0.42, R * 0.08, cx, cy, R * 1.08);
      sphere.addColorStop(0, 'rgba(120,220,255,0.16)');
      sphere.addColorStop(0.42, 'rgba(30,130,225,0.14)');
      sphere.addColorStop(0.78, 'rgba(12,70,150,0.26)');
      sphere.addColorStop(1, 'rgba(4,20,48,0.62)');
      ctx.beginPath(); ctx.arc(cx, cy, R, 0, Math.PI * 2); ctx.fillStyle = sphere; ctx.fill();
      // 하단 받침 발광
      const base = ctx.createRadialGradient(cx, cy + R * 0.96, 1, cx, cy + R * 0.96, R * 0.95);
      base.addColorStop(0, 'rgba(120,235,255,0.30)');
      base.addColorStop(1, 'rgba(56,189,248,0)');
      ctx.save(); ctx.translate(cx, cy + R * 0.96); ctx.scale(1, 0.30);
      ctx.beginPath(); ctx.arc(0, 0, R * 0.95, 0, Math.PI * 2); ctx.fillStyle = base; ctx.fill(); ctx.restore();

      // 경선
      const seg = (pts, width, rgb) => {
        for (let i = 0; i < pts.length - 1; i++) {
          const a = pts[i], b = pts[i + 1];
          const d = (a[2] + b[2]) / 2;
          if (d <= -0.02) continue;
          ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]);
          ctx.strokeStyle = `rgba(${rgb},${(0.08 + Math.max(0, d) * 0.78).toFixed(3)})`;
          ctx.lineWidth = width * (0.7 + Math.max(0, d) * 0.6);
          ctx.stroke();
        }
      };
      for (let lon = 0; lon < 360; lon += 30) {
        const pts = [];
        for (let lat = -88; lat <= 88; lat += 4) pts.push(project(lat, lon));
        seg(pts, 0.9, '150,225,255');
      }
      // 위선
      for (let lat = -60; lat <= 60; lat += 30) {
        const pts = [];
        for (let lon = 0; lon <= 360; lon += 4) pts.push(project(lat, lon));
        seg(pts, lat === 0 ? 1.2 : 0.75, lat === 0 ? '120,240,255' : '140,215,255');
      }
      // 격자 점
      for (let i = 0; i < grid.length; i += 2) {
        const p = project(grid[i][0], grid[i][1]);
        if (p[2] <= 0.02) continue;
        ctx.fillStyle = `rgba(190,245,255,${(0.08 + p[2] * 0.62).toFixed(3)})`;
        ctx.fillRect(p[0], p[1], 1.3, 1.3);
      }

      // 도시 점 (깜빡임)
      for (let i = 0; i < cities.length; i++) {
        const c = cities[i], p = project(c[0], c[1]);
        if (p[2] <= 0.05) continue;
        const pulse = 0.35 + 0.65 * Math.pow(Math.sin(t * 1.6 + c[2]), 2);
        ctx.beginPath(); ctx.arc(p[0], p[1], 1.6, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(140,240,255,${(0.25 + p[2] * 0.6 * pulse).toFixed(3)})`;
        ctx.fill();
      }

      // 궤도 링
      const rings = [
        { tilt: 0.42, phase: rot * Math.PI / 180 * 0.8, scale: 1.16, color: '56,189,248' },
        { tilt: -0.62, phase: -rot * Math.PI / 180 * 0.55 + 1.1, scale: 1.03, color: '125,211,252' }
      ];
      rings.forEach(rg => {
        const pts = ringPts(rg.tilt, rg.phase, rg.scale, 96);
        for (let i = 0; i < pts.length - 1; i++) {
          const a = pts[i], b = pts[i + 1];
          const depth = (a[2] + b[2]) / 2;
          const alpha = 0.14 + Math.max(0, depth) * 0.7;
          ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]);
          ctx.strokeStyle = `rgba(${rg.color},${alpha.toFixed(3)})`;
          ctx.lineWidth = depth > 0 ? 1.15 : 0.7;
          ctx.stroke();
        }
      });

      // 펄스 링
      const cycle = (t % 5) / 5;
      for (let k = 0; k < 2; k++) {
        const ph = (cycle + k * 0.5) % 1;
        const rr = R * (0.98 + ph * 0.55);
        ctx.beginPath(); ctx.ellipse(cx, cy + R * 0.42, rr, rr * 0.28, 0, 0, Math.PI * 2);
        ctx.strokeStyle = `rgba(56,214,245,${(0.24 * (1 - ph)).toFixed(3)})`;
        ctx.lineWidth = 1.2; ctx.stroke();
      }

      // 상단 스캔 하이라이트
      const sy = cy - R + ((t * 26) % (R * 2));
      const grad = ctx.createLinearGradient(cx, sy - 8, cx, sy + 8);
      grad.addColorStop(0, 'rgba(56,214,245,0)');
      grad.addColorStop(0.5, 'rgba(56,214,245,0.30)');
      grad.addColorStop(1, 'rgba(56,214,245,0)');
      ctx.save();
      ctx.beginPath(); ctx.arc(cx, cy, R, 0, Math.PI * 2); ctx.clip();
      ctx.fillStyle = grad; ctx.fillRect(cx - R, sy - 8, R * 2, 16);
      ctx.restore();

      // 테두리
      ctx.beginPath(); ctx.arc(cx, cy, R, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(170,240,255,0.75)'; ctx.lineWidth = 1.3;
      ctx.shadowColor = 'rgba(56,189,248,0.8)'; ctx.shadowBlur = 18; ctx.stroke(); ctx.shadowBlur = 0;
    }

    function frame(now) {
      const dt = Math.min(64, now - last); last = now;
      rot += dt * 0.012;
      draw(now);
      raf = requestAnimationFrame(frame);
    }

    if (reduce) { draw(1200); }
    else {
      draw(0);
      raf = requestAnimationFrame(frame);
      document.addEventListener('visibilitychange', () => {
        if (document.hidden) { cancelAnimationFrame(raf); raf = 0; }
        else if (!raf) { last = performance.now(); raf = requestAnimationFrame(frame); }
      });
    }
  }

  /* ═════════ 이벤트 바인딩 ═════════ */
  function bind() {
    $$('.tab').forEach(t => t.addEventListener('click', () => setView(t.dataset.view)));
    $('#modeGoSettings').addEventListener('click', () => setView('settings'));
    $('#deptAllBtn').addEventListener('click', () => setView('company'));
    $('#lockBtn').addEventListener('click', showLock);
    $('#lockNow').addEventListener('click', showLock);

    $$('.rtab').forEach(t => t.addEventListener('click', () => setPane(t.dataset.pane)));
    $$('[data-pane-jump]').forEach(b => b.addEventListener('click', () => setPane(b.dataset.paneJump)));

    $('#cmdForm').addEventListener('submit', (e) => { e.preventDefault(); sendCommand(); });
    $('#cmdInput').addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendCommand(); }
    });

    $('#orderInput').addEventListener('input', (e) => {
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

    $('#reportSearch').addEventListener('input', renderReportList);

    $('#saveSettings').addEventListener('click', saveSettingsUI);
    $('#testSettings').addEventListener('click', testConnection);
    const loadBtn = $('#geminiLoadModels');
    if (loadBtn) loadBtn.addEventListener('click', () => { readSettings(); loadGeminiModels(); });
    // 키를 붙여넣거나 칸을 벗어나면 한 번 자동으로 모델 목록을 받아 온다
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
      if (!S.reports.length) { setStatus('초기화할 리포트가 없습니다', ''); return; }
      if (!window.confirm('저장된 리포트와 작업 이력을 모두 삭제할까요?')) return;
      S.reports = []; S.reportId = null; saveReports();
      renderReports(); renderHist(); renderStats();
      setStatus('리포트를 초기화했습니다', 'ok');
    });

    $$('#pinPad button').forEach(b => b.addEventListener('click', () => pressPin(b.dataset.k)));
    document.addEventListener('keydown', (e) => {
      if (!$('#lockScreen').hidden) {
        if (/^[0-9]$/.test(e.key)) pressPin(e.key);
        if (e.key === 'Backspace') pressPin('del');
        if (e.key === 'Enter' && pinBuf.length === 4) pressPin('0');
      }
      if (e.key === 'Escape') closeSheet();
    });

    $('#sheetFab').addEventListener('click', openSheet);
    $('#sheetBackdrop').addEventListener('click', closeSheet);
    $('#sheetGrip').addEventListener('click', closeSheet);
    mqSheet.addEventListener('change', syncSheet);
    let rz = null;
    window.addEventListener('resize', () => {
      clearTimeout(rz);
      rz = setTimeout(() => { updateModeStrip(); renderPulse(); }, 180);
    });
  }

  /* ═════════ 시계 ═════════ */
  function tickClock() {
    const d = new Date();
    const time = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
    $('#clockTime').textContent = time;
    $('#clockDate').textContent = `${d.getFullYear()}. ${pad(d.getMonth() + 1)}. ${pad(d.getDate())} (${WD[d.getDay()]})`;
    const lc = $('#liveClock'); if (lc) lc.textContent = time;
    if (ST(S.selected).status === 'working') updateWork();
  }

  /* ═════════ 초기화 ═════════ */
  function init() {
    load();
    renderDepts();
    renderPulse();
    renderAgentGrid();
    renderCompany();
    renderReports();
    renderPanel();
    renderRouting();
    updateModeStrip();
    updateHeader();
    bind();
    tickClock();
    setInterval(tickClock, 1000);
    initGlobe();
    syncSheet();
    fillSettings();

    const k = new URLSearchParams(location.search).get('k');
    let unlocked = false;
    try { unlocked = sessionStorage.getItem(LS_UNLOCK) === '1'; } catch (e) { }
    if (k === PIN || unlocked) { $('#lockScreen').hidden = true; }
    else showLock();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();

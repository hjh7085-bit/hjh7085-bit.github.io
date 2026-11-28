/* =========================================================
   DENNY AI OFFICE — 6층 사옥 단면도 & 자율 행동 시뮬레이터
   Canvas 2D. 6개 층 · 15명 에이전트가 실제로 움직인다.
   ========================================================= */
(function () {
  'use strict';

  const D = window.OFFICE_DATA;
  const FLOORS = D.FLOORS, AGENTS = D.AGENTS;
  const FLOOR_BY_ID = {};
  FLOORS.forEach(f => { FLOOR_BY_ID[f.id] = f; });

  /* ── 건물 좌표계 (논리 단위) ──────────────────────────── */
  const G = {
    W: 1240, H: 1112,
    FH: 168, ROOF: 60, GROUND: 44,
    BX0: 50, BX1: 1190,        // 건물 외벽
    SX0: 52, SX1: 166,         // 엘리베이터 샤프트
    RX0: 176, RX1: 1180,       // 각 층 실내
    FEET: 150,                 // 층 상단 기준 바닥(발) 높이
    SLAB: 16,                  // 슬라브 두께
    SHAFT_X: 112               // 엘리베이터 타는 위치
  };
  const levelY = (lv) => G.ROOF + (6 - lv) * G.FH;
  const floorTop = (fid) => levelY(FLOOR_BY_ID[fid].level);
  const floorFeet = (fid) => floorTop(fid) + G.FEET;

  /* ── 층별 가구 배치 ──────────────────────────────────── */
  const ROOMS = {
    f6: { desks: [392, 556], board: [700, 900], table: 1042, plant: 1152, boardKind: 'strategy' },
    f5: { desks: [392, 520, 648], board: [772, 930], table: 1050, plant: 1152, camera: 726, boardKind: 'story' },
    f4: { desks: [392, 520, 648], board: [780, 940], table: 1054, plant: 1152, boardKind: 'candle' },
    f3: { desks: [400, 545], board: [724, 892], table: 1046, plant: 1152, boardKind: 'nutrition', chair: 950 },
    f2: { desks: [382, 516, 650], racks: [700, 792], board: [822, 968], table: 1060, plant: 1152, boardKind: 'arch' },
    f1: { reception: [296, 470], sofa: [560, 772], cafe: [878, 1140], table: 0 }
  };

  const REST_SEATS = [
    { x: 600, kind: 'sofa' }, { x: 668, kind: 'sofa' }, { x: 744, kind: 'sofa' },
    { x: 900, kind: 'stool' }, { x: 954, kind: 'stool' }, { x: 1008, kind: 'stool' },
    { x: 826, kind: 'stand' }, { x: 1150, kind: 'stand' }
  ];

  const MEET_TALK = ['이번 주 방향은?', '데이터부터 보죠', '일정 조정할까요?', '좋아요, 그렇게 하죠', '이건 제가 정리할게요', '숫자 다시 확인해요'];

  /* ── 상태 ────────────────────────────────────────────── */
  let canvas = null, ctx = null, dpr = 1, cw = 0, ch = 0;
  let raf = 0, lastT = 0, running = false, visible = true;
  let reduceMotion = false;
  const cam = { x: G.W / 2, y: G.H / 2, s: 0.55, tx: G.W / 2, ty: G.H / 2, ts: 0.55 };
  let selectedId = null, hoverId = null, hoverFloor = null;
  let MODE = 'auto';
  const rt = {};
  const callbacks = { pickAgent: null, pickFloor: null };
  let clock = 0;

  /* ── 초기 배치 ───────────────────────────────────────── */
  function seatFor(f, id, idx) {
    if (f.id === 'f1') return id === 'jo_ha_neul' ? 384 : 1006;
    return ROOMS[f.id].desks[idx] || 400;
  }

  FLOORS.forEach(f => {
    f.agents.forEach((id, i) => {
      const ag = AGENTS[id];
      const seat = seatFor(f, id, i);
      rt[id] = {
        id, agent: ag, floor: f.id, seatX: seat, x: seat,
        state: 'working', facing: 1, walkT: Math.random() * 6,
        plan: [], bubble: null, bubbleUntil: 0, nextThink: 0, nextTalk: 0,
        taskActive: false, progress: 0, hidden: false, riding: false,
        phase: Math.random() * 9, seat: i
      };
    });
  });

  const agentsOn = (fid) => FLOORS.find(f => f.id === fid).agents.map(id => rt[id]);

  /* ── 카메라 ──────────────────────────────────────────── */
  let camMode = 'fit', camArg = null;

  function fitScale() { return Math.min(cw / (G.W + 70), ch / (G.H + 54)); }
  function zoomScale() {
    // 넓은 화면: 층 전체 폭이 들어오도록 / 좁은 화면: 층을 크게 확대
    if (cw >= 720) return Math.max(cw / (G.W * 0.96), ch / (G.FH * 3.1));
    return Math.max(cw / (G.W * 0.9), ch / (G.FH * 2.15));
  }

  function clampTo(cx, cy, s) {
    const vw = cw / s, vh = ch / s;
    const padX = 34, padY = 26;
    let x, y;
    if (vw >= G.W + 90) x = G.W / 2;
    else x = Math.min(G.W - vw / 2 + padX, Math.max(vw / 2 - padX, cx));
    if (vh >= G.H + 70) y = G.H / 2;
    else y = Math.min(G.H - vh / 2 + padY, Math.max(vh / 2 - padY, cy));
    return { x, y };
  }

  function applyCam(s, cx, cy, animate) {
    const c = clampTo(cx, cy, s);
    cam.ts = s; cam.tx = c.x; cam.ty = c.y;
    if (!animate) { cam.s = cam.ts; cam.x = cam.tx; cam.y = cam.ty; }
  }

  function fitAll(animate) {
    camMode = 'fit'; camArg = null;
    applyCam(fitScale(), G.W / 2, G.H / 2, animate);
  }

  function focusFloor(fid, animate) {
    const f = FLOOR_BY_ID[fid];
    if (!f) return;
    camMode = 'floor'; camArg = fid;
    applyCam(zoomScale(), G.W / 2, levelY(f.level) + G.FH / 2, animate);
  }

  function focusAgent(id, animate) {
    const a = rt[id];
    if (!a) return;
    camMode = 'agent'; camArg = id;
    applyCam(zoomScale(), a.x, floorTop(a.floor) + G.FH / 2, animate);
  }

  function reapplyCam() {
    if (camMode === 'floor' && camArg) focusFloor(camArg, false);
    else if (camMode === 'agent' && camArg) focusAgent(camArg, false);
    else fitAll(false);
  }

  /* ── 말풍선 ──────────────────────────────────────────── */
  function say(a, text, sec) {
    if (!text) return;
    const now = performance.now() / 1000;
    a.bubble = text;
    a.bubbleUntil = now + (sec || 3.4);
  }

  /* ── 이동/행동 계획 ──────────────────────────────────── */
  function travel(a, floorId, x, onArrive) {
    const plan = [];
    if (floorId !== a.floor) {
      plan.push({ t: 'walk', x: G.SHAFT_X });
      plan.push({ t: 'ride', to: floorId });
      plan.push({ t: 'walk', x: x });
    } else if (Math.abs(a.x - x) > 1) {
      plan.push({ t: 'walk', x: x });
    }
    plan.push({ t: 'do', fn: onArrive });
    a.plan = plan;
  }

  function standAtDesk(a) {
    a.state = 'working';
    a.x = a.seatX;
    a.facing = 1;
  }

  /* ── 자율 행동 ───────────────────────────────────────── */
  function pick(arr) { return arr[Math.floor(Math.random() * arr.length)]; }

  function meetingSeats(f) {
    const c = ROOMS[f.id].table;
    if (!c) return [];
    return [{ x: c - 74, side: -1 }, { x: c + 74, side: 1 }, { x: c, side: 0 }];
  }

  function freeMeetingSeat(a) {
    const f = FLOOR_BY_ID[a.floor];
    const seats = meetingSeats(f);
    const used = agentsOn(f.id).filter(o => o !== a && o.state === 'meeting').map(o => o.meetX);
    return seats.find(s => !used.includes(s.x)) || null;
  }

  function startMeeting(a) {
    const seat = freeMeetingSeat(a);
    if (!seat) return false;
    const f = FLOOR_BY_ID[a.floor];
    a.meetX = seat.x;
    travel(a, a.floor, seat.x, () => {
      a.state = 'meeting';
      a.facing = seat.side === 0 ? 1 : -seat.side;
      a.meetX = seat.x;
      say(a, '회의 시작하죠', 3);
    });
    a.state = 'walking';
    return true;
  }

  function startStroll(a) {
    const room = ROOMS[a.floor];
    if (!room) return;
    const lo = (room.desks && room.desks[0] ? room.desks[0] - 60 : 620);
    const hi = Math.min(G.RX1 - 50, (room.board ? room.board[1] : 900) + 30);
    const tx = lo + Math.random() * Math.max(60, hi - lo);
    travel(a, a.floor, tx, () => {
      a.state = 'working';
      setTimeout(() => { }, 0);
    });
    a.state = 'walking';
    setTimeout(() => { if (a.state === 'walking' && !a.taskActive) travel(a, a.floor, a.seatX, () => { a.state = 'working'; }); }, 2600 + Math.random() * 2200);
  }

  function restSeatFree(a) {
    const used = Object.values(rt).filter(o => o !== a && o.state === 'resting').map(o => o.restX);
    return REST_SEATS.find(s => !used.includes(s.x)) || null;
  }

  function startRest(a) {
    if (a.floor === 'f1') return false;
    const seat = restSeatFree(a);
    if (!seat) return false;
    a.restX = seat.x;
    travel(a, 'f1', seat.x, () => {
      a.state = 'resting';
      a.facing = seat.x > 900 ? -1 : 1;
      say(a, '☕ 잠깐 커피 타임', 4);
    });
    a.state = 'walking';
    return true;
  }

  function think(a, now) {
    if (a.taskActive || MODE !== 'auto' || a.hidden || a.plan.length) return;
    if (now < a.nextThink) return;
    a.nextThink = now + 3200 + Math.random() * 4200;
    const f = FLOOR_BY_ID[a.floor];

    if (f.level === 1) {
      // 1층 상주 인원은 데스크/바 자리를 크게 벗어나지 않는다
      if (a.state === 'resting' || a.state === 'meeting') return;
      if (Math.random() < 0.55 && a.x !== a.seatX) {
        travel(a, a.floor, a.seatX, () => { a.state = 'working'; });
        a.state = 'walking';
      } else if (Math.random() < 0.35) {
        const tx = a.id === 'denny_bot' ? 940 + Math.random() * 80 : 300 + Math.random() * 90;
        travel(a, a.floor, tx, () => { a.state = 'working'; say(a, a.id === 'denny_bot' ? '음료 준비 중' : '안내 준비 중', 3); });
        a.state = 'walking';
      } else {
        a.state = 'working';
        if (a.id === 'denny_bot') say(a, pick(['원두 갈고 있어요', '잔 정리 중', '음료 준비 중']), 3.4);
        else say(a, pick(['안내 준비 중', '방문 일정 확인', '시설 점검 중']), 3.4);
      }
      return;
    }

    const roll = Math.random();
    if (roll < 0.2 && agentsOn(a.floor).filter(o => o.state === 'working').length > 1) {
      if (startMeeting(a)) return;
    }
    if (roll < 0.42) { startStroll(a); return; }
    if (roll < 0.5 && Object.values(rt).filter(o => o.state === 'resting').length < 3) {
      if (startRest(a)) return;
    }
    if (a.x !== a.seatX) {
      travel(a, a.floor, a.seatX, () => { a.state = 'working'; });
      a.state = 'walking';
    } else {
      a.state = 'working';
      say(a, pick(a.agent.bubbles), 3.2);
    }
  }

  /* ── 엘리베이터 ──────────────────────────────────────── */
  const elev = {
    level: 1, y: levelY(1) + 70, target: 1, phase: 'idle', doors: 0,
    calls: [], riders: [], timer: 0
  };
  const carY = (lv) => levelY(lv) + 70;

  function deliver(c) {
    const a = c.a;
    a.floor = c.toFloor;
    a.x = G.SHAFT_X;
    a.hidden = false;
    a.riding = false;
    a.facing = 1;
    // 남은 계획(목적지까지 걷기)이 있으면 계속
    if (!a.plan.length) a.state = 'working';
    else a.state = 'walking';
  }

  function elevTick(dt) {
    if (elev.phase === 'idle') {
      if (elev.calls.length) {
        const next = elev.calls[0];
        if (elev.level !== next.from) { elev.target = next.from; elev.phase = 'move'; }
        else elev.phase = 'open';
      }
      return;
    }
    if (elev.phase === 'move') {
      const ty = carY(elev.target);
      const d = ty - elev.y, sp = 620 * dt;
      const step = Math.sign(d) * Math.min(Math.abs(d), sp);
      const nextY = elev.y + step;
      // 지나가는 층에 대기자가 있으면 정차한다
      for (let lv = 1; lv <= 6; lv++) {
        const fy = carY(lv);
        if (Math.abs(fy - elev.y) < 1) continue;
        if (Math.sign(fy - elev.y) !== Math.sign(step)) continue;
        const passing = d > 0 ? fy <= nextY : fy >= nextY;
        if (passing && elev.calls.some(c => c.from === lv)) {
          elev.y = fy; elev.level = lv; elev.phase = 'open';
          return;
        }
      }
      if (Math.abs(d) <= sp) { elev.y = ty; elev.level = elev.target; elev.phase = 'open'; }
      else elev.y = nextY;
      return;
    }
    if (elev.phase === 'open') {
      elev.doors = Math.min(1, elev.doors + dt * 4.2);
      if (elev.doors >= 1) {
        // 하차
        elev.riders = elev.riders.filter(c => {
          if (c.to === elev.level) { deliver(c); return false; }
          return true;
        });
        // 승차 (같은 층에서 기다리는 인원)
        const board = elev.calls.filter(c => c.from === elev.level && FLOOR_BY_ID[c.a.floor].level === elev.level).slice(0, 8);
        board.forEach(c => {
          elev.calls = elev.calls.filter(x => x !== c);
          c.a.hidden = true;
          c.a.riding = true;
          c.a.state = 'walking';
          if (c.a.plan[0] && c.a.plan[0].t === 'ride') c.a.plan.shift();
          elev.riders.push(c);
        });
        elev.phase = 'hold'; elev.timer = 0.4;
      }
      return;
    }
    if (elev.phase === 'hold') {
      elev.timer -= dt;
      if (elev.timer <= 0) elev.phase = 'close';
      return;
    }
    if (elev.phase === 'close') {
      elev.doors = Math.max(0, elev.doors - dt * 4.4);
      if (elev.doors <= 0) {
        if (elev.riders.length) { elev.target = elev.riders[0].to; elev.phase = 'move'; }
        else if (elev.calls.length) { elev.target = elev.calls[0].from; elev.phase = 'move'; }
        else elev.phase = 'idle';
      }
    }
  }

  /* ── 시뮬레이션 스텝 ─────────────────────────────────── */
  function stepAgent(a, dt, now) {
    const p = a.plan[0];
    if (p) {
      if (p.t === 'walk') {
        const dx = p.x - a.x;
        if (Math.abs(dx) < 1.2) { a.x = p.x; a.plan.shift(); }
        else {
          const sp = 108 * dt;
          a.x += Math.sign(dx) * Math.min(Math.abs(dx), sp);
          a.facing = dx > 0 ? 1 : -1;
          a.walkT += dt * 9;
          if (a.state !== 'walking' && !a.taskActive) a.state = 'walking';
        }
      } else if (p.t === 'ride') {
        if (!p.called) {
          p.called = true;
          a.state = 'walking';
          elev.calls.push({
            a,
            from: FLOOR_BY_ID[a.floor].level,
            to: FLOOR_BY_ID[p.to].level,
            toFloor: p.to
          });
        }
      } else if (p.t === 'do') {
        a.plan.shift();
        if (p.fn) p.fn();
      }
    }

    // 자율 대화
    if (now > a.nextTalk) {
      a.nextTalk = now + 5 + Math.random() * 7;
      if (a.state === 'meeting') say(a, pick(MEET_TALK), 3);
      else if (a.state === 'working' && !a.taskActive && Math.random() < 0.6) say(a, pick(a.agent.bubbles), 3.2);
      else if (a.state === 'resting' && Math.random() < 0.5) say(a, pick(['☕ 잠깐 커피 타임', '창밖 보는 중', '5분만 쉬어요']), 3.4);
    }

    if (!a.taskActive && MODE === 'auto') think(a, now);
  }

  function simTick(dt) {
    const now = performance.now() / 1000;
    Object.values(rt).forEach(a => stepAgent(a, dt, now));
    elevTick(dt);
  }

  /* ── 캔버스 준비 ─────────────────────────────────────── */
  function resize() {
    if (!canvas) return;
    const r = canvas.getBoundingClientRect();
    cw = Math.max(120, Math.round(r.width));
    ch = Math.max(140, Math.round(r.height));
    dpr = Math.min(2.5, window.devicePixelRatio || 1);
    canvas.width = Math.round(cw * dpr);
    canvas.height = Math.round(ch * dpr);
    reapplyCam();
  }

  /* ── 그리기 도우미 ───────────────────────────────────── */
  const FONT = '"Pretendard","Apple SD Gothic Neo","Noto Sans KR","Malgun Gothic",system-ui,sans-serif';
  const h1 = () => 1 / Math.max(0.35, cam.s);

  function rr(x, y, w, h, r) {
    const rad = Math.min(r, Math.abs(w) / 2, Math.abs(h) / 2);
    ctx.beginPath();
    ctx.moveTo(x + rad, y);
    ctx.arcTo(x + w, y, x + w, y + h, rad);
    ctx.arcTo(x + w, y + h, x, y + h, rad);
    ctx.arcTo(x, y + h, x, y, rad);
    ctx.arcTo(x, y, x + w, y, rad);
    ctx.closePath();
  }
  function rrf(x, y, w, h, r, fill) { rr(x, y, w, h, r); ctx.fillStyle = fill; ctx.fill(); }
  function rrs(x, y, w, h, r, stroke, lw) { rr(x, y, w, h, r); ctx.strokeStyle = stroke; ctx.lineWidth = lw || h1(); ctx.stroke(); }

  function hexA(hex, a) {
    const h = hex.replace('#', '');
    const n = parseInt(h.length === 3 ? h.split('').map(c => c + c).join('') : h, 16);
    return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
  }

  /* ── 도시 스카이라인(창밖) ───────────────────────────── */
  const CITY = (function () {
    let s = 20261128;
    const rnd = () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648; };
    const out = [];
    for (let i = 0; i < 46; i++) out.push({ x: i / 46, w: 8 + rnd() * 26, h: 14 + rnd() * 46, lit: 0.2 + rnd() * 0.8 });
    return out;
  })();

  function drawSkyline(x, y, w, h, t) {
    ctx.save();
    ctx.beginPath(); ctx.rect(x, y, w, h); ctx.clip();
    const g = ctx.createLinearGradient(0, y, 0, y + h);
    g.addColorStop(0, '#081530'); g.addColorStop(0.55, '#0a2143'); g.addColorStop(1, '#0d2d4f');
    ctx.fillStyle = g; ctx.fillRect(x, y, w, h);
    // 달빛
    const mg = ctx.createRadialGradient(x + w * 0.78, y + h * 0.24, 2, x + w * 0.78, y + h * 0.24, h * 0.5);
    mg.addColorStop(0, 'rgba(190,235,255,.55)'); mg.addColorStop(1, 'rgba(120,200,255,0)');
    ctx.fillStyle = mg; ctx.globalAlpha = .8; ctx.fillRect(x, y, w, h); ctx.globalAlpha = 1;
    ctx.beginPath(); ctx.arc(x + w * 0.78, y + h * 0.24, 5.2, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(226,246,255,.85)'; ctx.fill();
    // 빌딩
    CITY.forEach(b => {
      const bx = x + b.x * w, bw = b.w, bh = b.h * (h / 60);
      ctx.fillStyle = 'rgba(5,15,34,.95)';
      ctx.fillRect(bx, y + h - bh, bw, bh);
      const cols = Math.max(1, Math.floor(bw / 4));
      const rows = Math.max(1, Math.floor(bh / 5));
      for (let c = 0; c < cols; c++) {
        for (let r = 0; r < rows; r++) {
          const on = ((c * 7 + r * 13 + Math.floor(b.x * 100)) % 11) / 11 < b.lit;
          if (!on) continue;
          const tw = 0.35 + 0.65 * Math.abs(Math.sin(t * 0.7 + c + r * 0.6));
          ctx.fillStyle = `rgba(255,214,150,${(0.14 + tw * 0.24).toFixed(2)})`;
          ctx.fillRect(bx + 1.2 + c * 4, y + h - bh + 2 + r * 5, 1.6, 1.6);
        }
      }
    });
    ctx.restore();
  }

  /* ── 옥상 ────────────────────────────────────────────── */
  function drawRoof(t) {
    const y = G.ROOF, x0 = G.BX0, x1 = G.BX1;
    // 파라펫
    rrf(x0 - 6, y - 22, x1 - x0 + 12, 24, 5, '#0a1329');
    ctx.fillStyle = 'rgba(125,211,252,.22)';
    ctx.fillRect(x0 - 6, y - 23, x1 - x0 + 12, 1.4);
    // 옥상 바닥
    ctx.fillStyle = '#0b1730'; ctx.fillRect(x0, y - 4, x1 - x0, 8);
    // 환기 설비
    [220, 268, 316].forEach((bx, i) => {
      rrf(bx, y - 16, 34, 13, 2, '#101f3c');
      ctx.fillStyle = 'rgba(120,190,255,.16)'; ctx.fillRect(bx + 3, y - 14, 28, 1.2);
      ctx.fillStyle = 'rgba(120,190,255,.10)'; ctx.fillRect(bx + 3, y - 11, 28, 1.2);
    });
    // 안테나
    ctx.strokeStyle = 'rgba(150,205,245,.55)'; ctx.lineWidth = 1.6;
    ctx.beginPath(); ctx.moveTo(1110, y - 22); ctx.lineTo(1110, y - 74); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(1096, y - 58); ctx.lineTo(1124, y - 58); ctx.stroke();
    const blink = (Math.sin(t * 2.4) + 1) / 2;
    ctx.beginPath(); ctx.arc(1110, y - 78, 3.2, 0, Math.PI * 2);
    ctx.fillStyle = `rgba(255,90,90,${(0.35 + blink * 0.65).toFixed(2)})`;
    ctx.shadowColor = '#ff5a5a'; ctx.shadowBlur = 10; ctx.fill(); ctx.shadowBlur = 0;

    // 사인
    const sx = 680, sw = 300, sy = y - 50, sh = 30;
    rrf(sx, sy, sw, sh, 7, 'rgba(8,20,42,.96)');
    rrs(sx, sy, sw, sh, 7, hexA('#7dd3fc', .55), 1);
    // 사인 다리
    ctx.fillStyle = 'rgba(120,175,235,.35)';
    ctx.fillRect(sx + 24, sy + sh, 3, 10);
    ctx.fillRect(sx + sw - 27, sy + sh, 3, 10);
    ctx.font = `800 21px ${FONT}`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.shadowColor = 'rgba(56,189,248,.85)'; ctx.shadowBlur = 16;
    ctx.fillStyle = '#dff6ff';
    ctx.fillText('DENNY AI', sx + sw / 2, sy + sh / 2 + 1);
    ctx.shadowBlur = 0;
    ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
  }

  /* ── 주변 도시/거리 ──────────────────────────────────── */
  const NEAR = [
    { x: -700, w: 150, h: 430 }, { x: -540, w: 110, h: 250 }, { x: -420, w: 160, h: 560 },
    { x: -250, w: 130, h: 330 },
    { x: 1210, w: 140, h: 380 }, { x: 1360, w: 150, h: 540 }, { x: 1520, w: 120, h: 280 },
    { x: 1650, w: 160, h: 450 }
  ];

  function drawSurroundings(t) {
    const gy = G.ROOF + 6 * G.FH;
    // 원경 빌딩
    NEAR.forEach((b, bi) => {
      const top = gy - b.h;
      const g = ctx.createLinearGradient(0, top, 0, gy);
      g.addColorStop(0, 'rgba(16,34,66,.95)');
      g.addColorStop(1, 'rgba(7,16,34,.98)');
      ctx.fillStyle = g;
      ctx.fillRect(b.x, top, b.w, b.h);
      ctx.fillStyle = 'rgba(140,195,245,.22)';
      ctx.fillRect(b.x, top, b.w, 1.4);
      // 창문
      const cols = Math.floor(b.w / 16), rows = Math.floor(b.h / 18);
      for (let c = 0; c < cols; c++) {
        for (let r = 0; r < rows; r++) {
          const on = ((c * 3 + r * 5 + bi) % 7) < 3;
          if (!on) continue;
          const tw = 0.5 + 0.5 * Math.abs(Math.sin(t * 0.5 + c * 0.7 + r));
          ctx.fillStyle = `rgba(150,215,255,${(0.08 + tw * 0.18).toFixed(2)})`;
          ctx.fillRect(b.x + 6 + c * 16, top + 10 + r * 18, 7, 9);
        }
      }
      // 외곽선
      ctx.strokeStyle = 'rgba(120,180,235,.18)'; ctx.lineWidth = 1;
      ctx.strokeRect(b.x + 0.5, top + 0.5, b.w - 1, b.h - 1);
    });

    // 도로
    ctx.fillStyle = 'rgba(10,22,42,.75)';
    ctx.fillRect(-900, gy + 26, G.W + 1800, 18);
    ctx.fillStyle = 'rgba(125,211,252,.10)';
    ctx.fillRect(-900, gy + 26, G.W + 1800, 1);
    ctx.fillStyle = 'rgba(190,225,255,.18)';
    for (let x = -880; x < G.W + 900; x += 44) ctx.fillRect(x, gy + 35, 18, 1.6);
    // 가로등
    [-340, -180, 1330, 1480].forEach((lx, i) => {
      ctx.fillStyle = 'rgba(120,160,210,.35)';
      ctx.fillRect(lx, gy - 26, 2, 26);
      const lg = ctx.createRadialGradient(lx + 1, gy - 30, 1, lx + 1, gy - 30, 26);
      lg.addColorStop(0, 'rgba(255,230,170,.30)');
      lg.addColorStop(1, 'rgba(255,230,170,0)');
      ctx.fillStyle = lg;
      ctx.beginPath(); ctx.arc(lx + 1, gy - 30, 26, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath(); ctx.arc(lx + 1, gy - 29, 1.8, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(255,238,190,.85)'; ctx.fill();
    });
  }

  /* ── 지반/현관 ───────────────────────────────────────── */
  function drawGround(t) {
    const y = G.ROOF + 6 * G.FH;
    // 지면
    const g = ctx.createLinearGradient(0, y, 0, y + 90);
    g.addColorStop(0, '#081226'); g.addColorStop(1, '#03070f');
    ctx.fillStyle = g; ctx.fillRect(-900, y, G.W + 1800, 120);
    ctx.fillStyle = 'rgba(125,211,252,.20)'; ctx.fillRect(G.BX0, y, G.BX1 - G.BX0, 1);
    // 건물 반사
    const rg = ctx.createLinearGradient(0, y, 0, y + 60);
    rg.addColorStop(0, 'rgba(56,189,248,.16)'); rg.addColorStop(1, 'rgba(56,189,248,0)');
    ctx.fillStyle = rg; ctx.fillRect(G.BX0, y, G.BX1 - G.BX0, G.GROUND + 20);

    // 현관 캐노피
    const ex = 700, ew = 230;
    ctx.fillStyle = 'rgba(12,26,50,.95)';
    ctx.fillRect(ex, y - 20, ew, 4);
    ctx.fillStyle = 'rgba(125,211,252,.30)';
    ctx.fillRect(ex, y - 21, ew, 1.2);
    ctx.fillStyle = 'rgba(120,175,235,.32)';
    ctx.fillRect(ex + 8, y - 16, 2, 16);
    ctx.fillRect(ex + ew - 10, y - 16, 2, 16);
    // 유리문
    ctx.fillStyle = 'rgba(120,200,255,.16)';
    ctx.fillRect(ex + 60, y - 16, ew - 120, 16);
    ctx.strokeStyle = 'rgba(150,205,245,.30)'; ctx.lineWidth = 1;
    ctx.strokeRect(ex + 60.5, y - 15.5, ew - 121, 15);
    ctx.beginPath(); ctx.moveTo(ex + ew / 2, y - 16); ctx.lineTo(ex + ew / 2, y); ctx.stroke();
    // 계단
    ctx.fillStyle = 'rgba(140,190,235,.14)';
    ctx.fillRect(ex - 8, y + 4, ew + 16, 2);
    ctx.fillRect(ex - 12, y + 8, ew + 24, 2);
    // 입구 표시
    ctx.font = `700 7px ${FONT}`; ctx.fillStyle = 'rgba(190,230,255,.55)';
    ctx.fillText('DENNY AI OFFICE', ex + 84, y - 6);
    // 보도
    ctx.fillStyle = 'rgba(90,130,180,.10)'; ctx.fillRect(-900, y + 16, G.W + 1800, 2);
  }

  /* ── 층 공통 셸 ──────────────────────────────────────── */
  function drawFloorShell(f, t) {
    const y0 = levelY(f.level), feet = y0 + G.FEET;
    const col = f.color;

    // 슬라브
    ctx.fillStyle = '#0d1a33';
    ctx.fillRect(G.BX0, feet + 2, G.BX1 - G.BX0, G.SLAB);
    ctx.fillStyle = 'rgba(170,220,255,.45)';
    ctx.fillRect(G.BX0, feet, G.BX1 - G.BX0, 1.2);
    ctx.fillStyle = 'rgba(0,0,0,.35)';
    ctx.fillRect(G.BX0, feet + 2, G.BX1 - G.BX0, 2);
    // 층간 스팬드럴(금속 패널)
    const spg = ctx.createLinearGradient(0, feet + 2, 0, feet + G.SLAB);
    spg.addColorStop(0, 'rgba(40,70,115,.55)');
    spg.addColorStop(1, 'rgba(12,24,45,.9)');
    ctx.fillStyle = spg;
    ctx.fillRect(G.BX0, feet + 2, G.BX1 - G.BX0, G.SLAB - 3);
    ctx.fillStyle = hexA(col, .32);
    ctx.fillRect(G.BX0, feet + 3, G.BX1 - G.BX0, 1);

    // 벽
    const wg = ctx.createLinearGradient(0, y0 + 8, 0, feet);
    wg.addColorStop(0, '#12244a');
    wg.addColorStop(0.45, '#0e1d3c');
    wg.addColorStop(1, '#0a1730');
    ctx.fillStyle = wg;
    ctx.fillRect(G.RX0, y0 + 8, G.RX1 - G.RX0, feet - y0 - 8);

    // 천장 라인 + 조명
    ctx.fillStyle = '#081226';
    ctx.fillRect(G.RX0, y0, G.RX1 - G.RX0, 10);
    ctx.fillStyle = 'rgba(150,215,255,.26)';
    ctx.fillRect(G.RX0, y0 + 9, G.RX1 - G.RX0, 1);
    // 부서 색 조명 스트립
    const lg = ctx.createLinearGradient(G.RX0, 0, G.RX1, 0);
    lg.addColorStop(0, hexA(col, .12));
    lg.addColorStop(0.5, hexA(col, .7));
    lg.addColorStop(1, hexA(col, .12));
    ctx.fillStyle = lg;
    ctx.fillRect(G.RX0 + 14, y0 + 13, G.RX1 - G.RX0 - 28, 2.4);
    // 다운라이트
    for (let i = 0; i < 5; i++) {
      const dx = G.RX0 + 190 + i * ((G.RX1 - G.RX0 - 240) / 4);
      const dg = ctx.createRadialGradient(dx, y0 + 20, 1, dx, y0 + 20, 30);
      dg.addColorStop(0, 'rgba(210,235,255,.16)');
      dg.addColorStop(1, 'rgba(210,235,255,0)');
      ctx.fillStyle = dg;
      ctx.beginPath(); ctx.arc(dx, y0 + 20, 30, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = 'rgba(220,240,255,.5)';
      ctx.fillRect(dx - 5, y0 + 12, 10, 1.6);
    }

    // 창밖 도시
    const wx = G.RX0 + 158, ww = G.RX1 - wx - 8, wy = y0 + 22, wh = 78;
    drawSkyline(wx, wy, ww, wh, t);
    // 창틀(머리언/트랜섬)
    ctx.strokeStyle = 'rgba(150,205,250,.3)'; ctx.lineWidth = 1.1;
    for (let i = 1; i < 8; i++) {
      const gx = wx + (ww / 8) * i;
      ctx.beginPath(); ctx.moveTo(gx, wy); ctx.lineTo(gx, wy + wh); ctx.stroke();
    }
    ctx.beginPath(); ctx.moveTo(wx, wy + wh * 0.5); ctx.lineTo(wx + ww, wy + wh * 0.5); ctx.stroke();
    // 유리 반사
    const rf = ctx.createLinearGradient(wx, wy, wx + ww, wy + wh);
    rf.addColorStop(0, 'rgba(190,235,255,.16)');
    rf.addColorStop(0.35, 'rgba(190,235,255,0)');
    rf.addColorStop(0.62, 'rgba(190,235,255,.05)');
    rf.addColorStop(1, 'rgba(190,235,255,.10)');
    ctx.fillStyle = rf; ctx.fillRect(wx, wy, ww, wh);
    rrs(wx, wy, ww, wh, 1, 'rgba(160,215,255,.34)', 1.2);

    // 벽 하단 몰딩
    ctx.fillStyle = 'rgba(130,180,235,.10)';
    ctx.fillRect(G.RX0, feet - 16, G.RX1 - G.RX0, 16);
    // 바닥 반사광
    const fg = ctx.createLinearGradient(0, feet - 8, 0, feet + 2);
    fg.addColorStop(0, hexA(col, .10));
    fg.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = fg;
    ctx.fillRect(G.RX0, feet - 8, G.RX1 - G.RX0, 10);

    // 왼쪽 부서 사인 패널
    const px = G.RX0, pw = 150;
    const pg = ctx.createLinearGradient(px, y0, px + pw, feet);
    pg.addColorStop(0, '#102a52'); pg.addColorStop(1, '#0a1a38');
    ctx.fillStyle = pg;
    ctx.fillRect(px, y0 + 10, pw, feet - y0 - 12);
    ctx.fillStyle = hexA(col, .6);
    ctx.fillRect(px + pw - 2, y0 + 10, 1.6, feet - y0 - 12);
    ctx.fillStyle = 'rgba(0,0,0,.18)';
    ctx.fillRect(px, y0 + 10, pw, 8);
    // 층 번호
    ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
    ctx.font = `800 30px ${FONT}`;
    ctx.fillStyle = hexA(col, .95);
    ctx.shadowColor = hexA(col, .55); ctx.shadowBlur = 12;
    ctx.fillText(`${f.level}F`, px + 16, y0 + 62);
    ctx.shadowBlur = 0;
    ctx.font = `700 11px ${FONT}`;
    ctx.fillStyle = 'rgba(222,240,255,.9)';
    ctx.fillText(f.brand.length > 16 ? f.brand.slice(0, 16) : f.brand, px + 16, y0 + 82);
    ctx.font = `500 9.5px ${FONT}`;
    ctx.fillStyle = 'rgba(160,200,240,.75)';
    ctx.fillText(f.name.length > 14 ? f.name.slice(0, 14) : f.name, px + 16, y0 + 98);
    // 작은 상태 램프
    const act = agentsOn(f.id).filter(a => a.state === 'working').length;
    ctx.beginPath(); ctx.arc(px + 20, y0 + 118, 3, 0, Math.PI * 2);
    ctx.fillStyle = act ? hexA(col, .95) : 'rgba(120,160,200,.5)';
    ctx.fill();
    ctx.font = `500 9px ${FONT}`;
    ctx.fillStyle = 'rgba(170,205,240,.8)';
    ctx.fillText(`가동 ${act}/${f.agents.length}`, px + 28, y0 + 121);
  }

  /* ── 책상 ────────────────────────────────────────────── */
  function drawDesk(x, feet, f, t, idx) {
    const w = 120, h = 30;
    const y = feet - h;
    const y0 = feet - G.FEET;

    // 펜던트 조명
    ctx.strokeStyle = 'rgba(160,210,250,.42)'; ctx.lineWidth = 1.1;
    ctx.beginPath(); ctx.moveTo(x, y0 + 10); ctx.lineTo(x, y0 + 50); ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(x - 11, y0 + 60); ctx.lineTo(x + 11, y0 + 60); ctx.lineTo(x + 5, y0 + 50); ctx.lineTo(x - 5, y0 + 50);
    ctx.closePath(); ctx.fillStyle = '#1e3a63'; ctx.fill();
    ctx.fillStyle = hexA(f.color, .95);
    ctx.fillRect(x - 9, y0 + 60, 18, 1.8);
    const pg = ctx.createRadialGradient(x, y0 + 64, 2, x, y0 + 64, 40);
    pg.addColorStop(0, hexA(f.color, .20));
    pg.addColorStop(1, hexA(f.color, 0));
    ctx.fillStyle = pg;
    ctx.beginPath(); ctx.arc(x, y0 + 64, 40, 0, Math.PI * 2); ctx.fill();

    // 의자 등받이(캐릭터 뒤)
    rrf(x - 20, feet - 58, 40, 24, 7, 'rgba(20,36,64,.95)');
    rrs(x - 20, feet - 58, 40, 24, 7, 'rgba(120,175,235,.26)', 1);
    // 상판
    rrf(x - w / 2, y, w, 6, 2.5, '#26405f');
    ctx.fillStyle = 'rgba(190,225,255,.45)';
    ctx.fillRect(x - w / 2 + 2, y, w - 4, 1.2);
    // 모듈러 패널(다리 가림)
    rrf(x - w / 2 + 4, y + 6, w - 8, h - 8, 2, '#152a49');
    ctx.fillStyle = 'rgba(140,190,240,.10)';
    ctx.fillRect(x - w / 2 + 8, y + 9, w - 16, 1.2);
    // 다리
    ctx.fillStyle = '#0b1830';
    ctx.fillRect(x - w / 2 + 5, feet - 5, 3.4, 5);
    ctx.fillRect(x + w / 2 - 8.4, feet - 5, 3.4, 5);
    // 서랍장
    rrf(x + w / 2 - 30, y + 10, 24, 20, 2, '#12233f');
    ctx.fillStyle = 'rgba(140,190,240,.18)';
    ctx.fillRect(x + w / 2 - 27, y + 14, 18, 1.2);
    ctx.fillRect(x + w / 2 - 27, y + 21, 18, 1.2);

    // 모니터 (좌/우로 비켜 인물이 보이게)
    const side = idx % 2 === 0 ? -1 : 1;
    const mw = 32, mh = 19;
    const mx = x + side * 30 - mw / 2, my = y - mh - 1;
    rrf(mx, my, mw, mh, 2, '#0a1428');
    ctx.fillStyle = 'rgba(22,50,90,.96)';
    ctx.fillRect(mx + 1.4, my + 1.4, mw - 2.8, mh - 2.8);
    if (idx % 3 === 1) {
      ctx.strokeStyle = hexA(f.color, .9); ctx.lineWidth = 1.1;
      ctx.beginPath();
      for (let i = 0; i < 9; i++) {
        const px = mx + 4 + i * 3.2, py = my + mh - 4.5 - (Math.sin(i * 1.25 + idx) * 0.5 + 0.5) * (mh - 9);
        if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
      }
      ctx.stroke();
    } else if (idx % 3 === 0) {
      ctx.fillStyle = hexA(f.color, .6);
      for (let i = 0; i < 5; i++) ctx.fillRect(mx + 4, my + 4 + i * 2.8, (i % 3 === 0 ? 12 : 19), 1.3);
    } else {
      ctx.fillStyle = hexA(f.color, .45);
      ctx.fillRect(mx + 4, my + 4, 14, 1.5);
      for (let i = 0; i < 4; i++) ctx.fillRect(mx + 4, my + 8 + i * 2.4, 21 - i * 3, 1.1);
    }
    ctx.fillStyle = hexA(f.color, .55);
    ctx.fillRect(mx + 1.4, my + 1.4, mw - 2.8, 0.9);
    // 받침·키보드
    ctx.fillStyle = '#0d1c36';
    ctx.fillRect(mx + mw / 2 - 1.5, y - 3.4, 3, 3.6);
    ctx.fillRect(mx + mw / 2 - 7, y - 1.2, 14, 2);
    rrf(x - side * 26 - 14, y - 1.8, 28, 3.2, 1.2, 'rgba(130,180,225,.42)');
    // 소품: 머그·서류
    rrf(x + side * 8 - 3, y - 5, 6, 5, 1.4, 'rgba(220,238,255,.5)');
    if (idx % 2 === 0) rrf(x - side * 40, y - 2.2, 12, 2.2, 1, 'rgba(226,236,248,.55)');
    // 스탠드 불빛
    const gl = ctx.createRadialGradient(x + side * 30, my + 6, 1, x + side * 30, my + 6, 40);
    gl.addColorStop(0, hexA(f.color, .18));
    gl.addColorStop(1, hexA(f.color, 0));
    ctx.fillStyle = gl;
    ctx.beginPath(); ctx.arc(x + side * 30, my + 6, 40, 0, Math.PI * 2); ctx.fill();
  }

  /* ── 각 층 가구 ──────────────────────────────────────── */
  function drawCabinet(x, feet, f, t) {
    // 서랍장 + 화분
    rrf(x - 26, feet - 34, 52, 34, 3, '#1a3050');
    ctx.fillStyle = 'rgba(160,210,250,.22)';
    ctx.fillRect(x - 24, feet - 34, 48, 1.2);
    ctx.fillStyle = 'rgba(120,175,235,.18)';
    ctx.fillRect(x - 22, feet - 26, 44, 1.4);
    ctx.fillRect(x - 22, feet - 16, 44, 1.4);
    ctx.fillStyle = 'rgba(190,225,255,.35)';
    ctx.fillRect(x - 4, feet - 22, 8, 1.6);
    ctx.fillRect(x - 4, feet - 12, 8, 1.6);
    drawPlants(x, feet - 34, t);
  }

  function drawFloorLamp(x, feet, f, t) {
    ctx.fillStyle = '#0e1d38';
    ctx.fillRect(x - 1.4, feet - 66, 2.8, 66);
    ctx.fillRect(x - 8, feet - 3, 16, 3);
    ctx.beginPath();
    ctx.moveTo(x - 10, feet - 78); ctx.lineTo(x + 10, feet - 78); ctx.lineTo(x + 14, feet - 64); ctx.lineTo(x - 14, feet - 64);
    ctx.closePath(); ctx.fillStyle = '#20375c'; ctx.fill();
    ctx.fillStyle = hexA(f.color, .75);
    ctx.fillRect(x - 12, feet - 65, 24, 1.6);
    const g = ctx.createRadialGradient(x, feet - 62, 2, x, feet - 62, 46);
    g.addColorStop(0, hexA(f.color, .18));
    g.addColorStop(1, hexA(f.color, 0));
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.arc(x, feet - 62, 46, 0, Math.PI * 2); ctx.fill();
  }

  function drawPlants(x, feet, t) {
    rrf(x - 9, feet - 18, 18, 18, 3, '#1a2c3f');
    ctx.fillStyle = 'rgba(34,197,94,.05)';
    ctx.beginPath(); ctx.arc(x, feet - 18, 26, 0, Math.PI * 2); ctx.fill();
    const sway = Math.sin(t * 0.9) * 1.6;
    const leaves = [[-8, -30, -16], [0, -36, 0], [8, -30, 16], [-4, -26, -8], [5, -27, 9]];
    leaves.forEach(([dx, dy, sw]) => {
      ctx.beginPath();
      ctx.moveTo(x, feet - 18);
      ctx.quadraticCurveTo(x + dx * 0.5, feet + dy * 0.7, x + dx + sway * 0.4 + sw * 0.2, feet + dy);
      ctx.strokeStyle = 'rgba(52,160,110,.85)'; ctx.lineWidth = 2.2; ctx.lineCap = 'round'; ctx.stroke();
      ctx.beginPath();
      ctx.ellipse(x + dx + sway * 0.4 + sw * 0.2, feet + dy, 4.4, 2.6, sw * 0.12, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(64,180,120,.75)'; ctx.fill();
    });
  }

  function drawWhiteboard(x1, x2, y0, kind, f, t) {
    const y = y0 + 22, h = 70, w = x2 - x1;
    const dark = kind === 'candle' || kind === 'arch';
    // 벽 프레임
    rrs(x1 - 2, y - 2, w + 4, h + 5, 3, 'rgba(120,175,235,.22)', 1);
    if (dark) {
      rrf(x1, y, w, h, 2, '#081426');
      ctx.fillStyle = 'rgba(10,26,52,.9)'; ctx.fillRect(x1 + 2, y + 2, w - 4, h - 4);
    } else {
      rrf(x1, y, w, h, 2, '#e4edf8');
      rrf(x1 + 2, y + 2, w - 4, h - 4, 2, '#eef4fc');
      ctx.strokeStyle = 'rgba(20,40,70,.10)'; ctx.lineWidth = 1;
      ctx.strokeRect(x1 + 0.5, y + 0.5, w - 1, h - 1);
    }
    const ink = dark ? 'rgba(170,225,255,.75)' : 'rgba(30,60,110,.55)';
    if (kind === 'strategy') {
      ctx.font = `600 9px ${FONT}`; ctx.fillStyle = 'rgba(40,70,120,.8)';
      ctx.fillText('3개월 우선순위', x1 + 10, y + 13);
      ctx.strokeStyle = ink; ctx.lineWidth = 1.3;
      ctx.beginPath(); ctx.moveTo(x1 + 12, y + h - 8); ctx.lineTo(x1 + w - 12, y + h - 8); ctx.stroke();
      [14, 30, 46, 60, 74].forEach((bx, i) => {
        const bh = 9 + i * 8;
        ctx.fillStyle = hexA(f.color, .55);
        ctx.fillRect(x1 + 14 + bx, y + h - 8 - bh, 10, bh);
      });
      ctx.strokeStyle = 'rgba(240,140,90,.85)'; ctx.lineWidth = 1.6;
      ctx.beginPath(); ctx.moveTo(x1 + 18, y + h - 26); ctx.lineTo(x1 + w - 26, y + 18); ctx.stroke();
    } else if (kind === 'story') {
      ctx.font = `600 9px ${FONT}`; ctx.fillStyle = 'rgba(40,70,120,.8)';
      ctx.fillText('콘텐츠 보드', x1 + 10, y + 13);
      for (let i = 0; i < 4; i++) {
        const bw = (w - 28) / 4, bx = x1 + 10 + i * (bw + 3), by = y + 20;
        ctx.fillStyle = ['#fde68a', '#bfdbfe', '#fecaca', '#bbf7d0'][i];
        ctx.fillRect(bx, by, bw, 26);
        ctx.strokeStyle = 'rgba(0,0,0,.08)'; ctx.strokeRect(bx, by, bw, 26);
        ctx.fillStyle = 'rgba(40,60,90,.5)';
        for (let l = 0; l < 3; l++) ctx.fillRect(bx + 3, by + 5 + l * 5.4, bw - 8 - l * 3, 1.3);
      }
      ctx.fillStyle = 'rgba(40,70,120,.35)';
      for (let i = 0; i < 5; i++) ctx.fillRect(x1 + 10 + i * 18, y + h - 12, 14, 1.4);
    } else if (kind === 'candle') {
      ctx.font = `600 9px ${FONT}`; ctx.fillStyle = 'rgba(150,215,255,.85)';
      ctx.fillText('일봉 · 거래량', x1 + 10, y + 13);
      // 그리드
      ctx.strokeStyle = 'rgba(120,190,240,.10)'; ctx.lineWidth = 1;
      for (let i = 1; i < 4; i++) {
        ctx.beginPath(); ctx.moveTo(x1 + 8, y + 18 + i * 12); ctx.lineTo(x1 + w - 8, y + 18 + i * 12); ctx.stroke();
      }
      const n = 24;
      for (let i = 0; i < n; i++) {
        const bx = x1 + 10 + i * ((w - 20) / n);
        const hh = 8 + ((i * 37) % 22);
        const up = (i * 7) % 5 !== 0;
        const col = up ? 'rgba(248,113,113,.9)' : 'rgba(96,165,250,.9)';
        ctx.fillStyle = col;
        ctx.fillRect(bx, y + 46 - hh / 2, 3.2, hh);
        ctx.fillRect(bx + 1.1, y + 40 - hh / 2 - 5, 1, hh + 10);
      }
      ctx.fillStyle = 'rgba(56,189,248,.35)';
      ctx.fillRect(x1 + 8, y + h - 6, w - 16, 1.4);
    } else if (kind === 'nutrition') {
      ctx.font = `600 9px ${FONT}`; ctx.fillStyle = 'rgba(40,70,120,.8)';
      ctx.fillText('이번 주 식단 · 단백질', x1 + 10, y + 13);
      ['아침 30g', '점심 35g', '저녁 30g'].forEach((r, i) => {
        ctx.fillStyle = 'rgba(34,150,90,.5)';
        ctx.fillRect(x1 + 12, y + 20 + i * 14, 54 + i * 12, 7);
        ctx.fillStyle = 'rgba(20,50,90,.8)'; ctx.font = `500 8px ${FONT}`;
        ctx.fillText(r, x1 + 16, y + 26 + i * 14);
      });
      ctx.font = `500 8px ${FONT}`; ctx.fillStyle = 'rgba(20,50,90,.55)';
      ctx.fillText('물 1.5L · 산책 2회', x1 + 12, y + h - 10);
    } else {
      ctx.font = `600 9px ${FONT}`; ctx.fillStyle = 'rgba(150,215,255,.8)';
      ctx.fillText('시스템 구조', x1 + 10, y + 13);
      const boxes = [[x1 + 12, y + 20], [x1 + 54, y + 34], [x1 + 96, y + 20], [x1 + 54, y + 52]];
      boxes.forEach(([bx, by]) => {
        rrf(bx, by, 34, 12, 2, 'rgba(18,42,72,.95)');
        rrs(bx, by, 34, 12, 2, 'rgba(80,200,240,.5)', 1);
        ctx.fillStyle = 'rgba(120,220,255,.45)';
        ctx.fillRect(bx + 4, by + 5, 24, 1.3);
      });
      ctx.strokeStyle = 'rgba(80,200,240,.4)'; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(x1 + 46, y + 26); ctx.lineTo(x1 + 54, y + 40); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(x1 + 71, y + 40); ctx.lineTo(x1 + 96, y + 26); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(x1 + 71, y + 58); ctx.lineTo(x1 + 71, y + 66); ctx.stroke();
    }
    // 받침
    ctx.fillStyle = '#0d1c36';
    ctx.fillRect(x1 + 8, y + h + 1, w - 16, 2.6);
  }

  function drawMeetingTable(cx, feet, f, t) {
    const y = feet - 26;
    // 의자 (뒤)
    [cx - 74, cx, cx + 74].forEach((x, i) => {
      rrf(x - 17, feet - 50, 34, 22, 7, 'rgba(18,32,58,.9)');
      rrs(x - 17, feet - 50, 34, 22, 7, 'rgba(120,175,235,.2)', 1);
    });
    // 테이블
    ctx.fillStyle = 'rgba(10,24,48,.9)';
    ctx.beginPath(); ctx.ellipse(cx, y + 6, 70, 15, 0, 0, Math.PI * 2); ctx.fill();
    const tg = ctx.createLinearGradient(cx - 70, y, cx + 70, y);
    tg.addColorStop(0, '#1b3358'); tg.addColorStop(0.5, '#25436e'); tg.addColorStop(1, '#16294a');
    ctx.beginPath(); ctx.ellipse(cx, y, 70, 15, 0, 0, Math.PI * 2); ctx.fillStyle = tg; ctx.fill();
    ctx.strokeStyle = hexA(f.color, .35); ctx.lineWidth = 1.1; ctx.stroke();
    // 서류·컵
    rrf(cx - 20, y - 3, 16, 7, 1, 'rgba(226,236,248,.8)');
    rrf(cx + 8, y - 6, 6, 7, 1.6, 'rgba(200,225,250,.6)');
    // 다리
    ctx.fillStyle = '#0c1a33';
    ctx.fillRect(cx - 4, y + 8, 8, feet - y - 8);
  }

  function drawServerRack(x, feet, f, t) {
    rrf(x, feet - 96, 44, 96, 3, '#0b1730');
    rrs(x, feet - 96, 44, 96, 3, 'rgba(120,175,235,.25)', 1);
    for (let i = 0; i < 9; i++) {
      const y = feet - 92 + i * 9.6;
      ctx.fillStyle = 'rgba(140,190,240,.10)'; ctx.fillRect(x + 3, y, 38, 7.5);
      const on = (Math.sin(t * 3 + i * 1.7) + 1) / 2 > 0.35;
      ctx.beginPath(); ctx.arc(x + 8 + (i % 3) * 5, y + 3.7, 1.1, 0, Math.PI * 2);
      ctx.fillStyle = on ? '#4ade80' : 'rgba(74,222,128,.25)'; ctx.fill();
      ctx.beginPath(); ctx.arc(x + 32, y + 3.7, 1.1, 0, Math.PI * 2);
      ctx.fillStyle = Math.sin(t * 2 + i) > 0 ? '#38bdf8' : 'rgba(56,189,248,.2)'; ctx.fill();
    }
  }

  function drawCamera(x, feet, f, t) {
    // 삼각대
    ctx.strokeStyle = 'rgba(140,180,220,.6)'; ctx.lineWidth = 1.8;
    ctx.beginPath(); ctx.moveTo(x, feet - 34); ctx.lineTo(x - 14, feet); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(x, feet - 34); ctx.lineTo(x + 14, feet); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(x, feet - 34); ctx.lineTo(x, feet); ctx.stroke();
    // 카메라
    rrf(x - 12, feet - 48, 24, 14, 3, '#12233f');
    rrf(x + 11, feet - 44, 8, 6, 1.6, hexA(f.color, .8));
    ctx.beginPath(); ctx.arc(x + 20, feet - 41, 3.4, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(120,200,255,.85)'; ctx.fill();
    // 녹화 램프
    ctx.beginPath(); ctx.arc(x - 8, feet - 45, 1.6, 0, Math.PI * 2);
    ctx.fillStyle = (Math.sin(t * 3) + 1) / 2 > 0.5 ? '#ef4444' : 'rgba(239,68,68,.3)'; ctx.fill();
  }

  function drawSofa(x1, x2, feet, t) {
    // 러그
    ctx.beginPath(); ctx.ellipse((x1 + x2) / 2, feet - 3, (x2 - x1) / 2 + 22, 11, 0, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(56,189,248,.08)'; ctx.fill();
    ctx.beginPath(); ctx.ellipse((x1 + x2) / 2, feet - 3, (x2 - x1) / 2 + 8, 7, 0, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(125,211,252,.16)'; ctx.lineWidth = 1; ctx.stroke();
    // 등받이
    rrf(x1 + 2, feet - 56, x2 - x1 - 4, 26, 7, '#1a3052');
    ctx.fillStyle = 'rgba(150,200,245,.14)';
    ctx.fillRect(x1 + 8, feet - 54, x2 - x1 - 16, 1.4);
    // 시트
    rrf(x1 - 2, feet - 32, x2 - x1 + 4, 16, 6, '#223d66');
    rrs(x1 - 2, feet - 32, x2 - x1 + 4, 16, 6, 'rgba(130,185,240,.28)', 1);
    // 쿠션 2개
    rrf(x1 + 10, feet - 31, (x2 - x1) / 2 - 18, 12, 5, '#2f5385');
    rrf(x1 + (x2 - x1) / 2 + 8, feet - 31, (x2 - x1) / 2 - 18, 12, 5, '#2f5385');
    // 팔걸이
    rrf(x1 - 6, feet - 38, 11, 24, 5, '#1b3559');
    rrf(x2 - 5, feet - 38, 11, 24, 5, '#1b3559');
    // 다리
    ctx.fillStyle = '#0a1526';
    ctx.fillRect(x1 + 4, feet - 10, 4, 10);
    ctx.fillRect(x2 - 8, feet - 10, 4, 10);
    // 커피 테이블
    const cx = (x1 + x2) / 2;
    rrf(cx - 26, feet - 22, 52, 6, 3, '#20365a');
    ctx.fillStyle = '#0c1b33'; ctx.fillRect(cx - 20, feet - 16, 3, 16); ctx.fillRect(cx + 17, feet - 16, 3, 16);
    rrf(cx - 18, feet - 27, 8, 5, 1.4, 'rgba(220,238,255,.5)');
    rrf(cx + 6, feet - 25, 14, 3, 1.2, 'rgba(226,236,248,.45)');
  }

  function drawCafeBar(x1, x2, feet, f, t) {
    // 바 카운터
    rrf(x1, feet - 46, x2 - x1, 10, 3, '#2a3f5f');
    ctx.fillStyle = 'rgba(190,225,255,.28)';
    ctx.fillRect(x1 + 2, feet - 46, x2 - x1 - 4, 1.2);
    rrf(x1 + 6, feet - 36, x2 - x1 - 12, 36, 3, '#101f3c');
    // 하단 스트라이프
    ctx.fillStyle = hexA(f.color, .18);
    ctx.fillRect(x1 + 10, feet - 14, x2 - x1 - 20, 2);
    // 벽면 메뉴판
    rrf(x1 + 18, feet - 96, 96, 26, 3, 'rgba(14,28,52,.95)');
    rrs(x1 + 18, feet - 96, 96, 26, 3, hexA(f.color, .42), 1);
    ctx.font = `700 8px ${FONT}`; ctx.fillStyle = 'rgba(250,228,190,.9)';
    ctx.fillText('DENNY CAFE', x1 + 24, feet - 86);
    ctx.font = `500 7px ${FONT}`; ctx.fillStyle = 'rgba(240,220,180,.7)';
    ctx.fillText('AMERICANO 1,500', x1 + 24, feet - 78);
    ctx.fillText('LATTE 2,000', x1 + 24, feet - 73.5);
    // 선반·컵
    ctx.fillStyle = 'rgba(140,190,240,.16)';
    ctx.fillRect(x1 + 132, feet - 92, x2 - x1 - 240, 3);
    ctx.fillRect(x1 + 132, feet - 78, x2 - x1 - 240, 3);
    for (let i = 0; i < 9; i++) {
      const cx = x1 + 140 + i * ((x2 - x1 - 250) / 9);
      if (cx < x1 + 20) continue;
      rrf(cx, feet - 89, 5, 5, 1.2, 'rgba(220,240,255,.55)');
      rrf(cx, feet - 75, 4.4, 4.4, 1, 'rgba(200,230,255,.4)');
    }
    // 에스프레소 머신
    const mx = x2 - 74;
    rrf(mx, feet - 78, 48, 32, 4, '#c8d6e8');
    rrf(mx + 4, feet - 74, 40, 13, 2, '#7f93ad');
    ctx.beginPath(); ctx.arc(mx + 12, feet - 59, 2.4, 0, Math.PI * 2);
    ctx.fillStyle = '#22c55e'; ctx.fill();
    rrf(mx + 10, feet - 51, 11, 5, 1.4, '#5b6f88');
    rrf(mx + 28, feet - 53, 12, 6, 1.4, '#5b6f88');
    // 증기
    const st = (t * 0.55) % 1;
    [mx + 16, mx + 30].forEach((sx) => {
      ctx.beginPath();
      ctx.moveTo(sx, feet - 80);
      ctx.quadraticCurveTo(sx + 4, feet - 86 - st * 8, sx - 2, feet - 95 - st * 8);
      ctx.strokeStyle = `rgba(220,240,255,${(0.22 * (1 - st)).toFixed(2)})`;
      ctx.lineWidth = 1.6; ctx.stroke();
    });
    // 스툴
    [900, 954, 1008].forEach(sx => {
      rrf(sx - 11, feet - 30, 22, 6, 3, hexA(f.color, .5));
      ctx.fillStyle = '#0e1d38'; ctx.fillRect(sx - 2, feet - 24, 4, 22);
      ctx.fillRect(sx - 8, feet - 3, 16, 2.4);
    });
  }

  function drawReception(x1, x2, feet, f, t) {
    const cx = (x1 + x2) / 2;
    // 뒷벽 로고 패널
    rrf(cx - 54, feet - 104, 108, 26, 4, 'rgba(8,20,42,.9)');
    rrs(cx - 54, feet - 104, 108, 26, 4, hexA(f.color, .35), 1);
    ctx.font = `800 13px ${FONT}`; ctx.fillStyle = hexA(f.color, .8);
    ctx.textAlign = 'center';
    ctx.fillText('DENNY', cx, feet - 86);
    ctx.textAlign = 'left';
    // 카운터 상판
    rrf(x1, feet - 36, x2 - x1, 10, 3, '#2a3f5f');
    ctx.fillStyle = 'rgba(195,228,255,.3)';
    ctx.fillRect(x1 + 2, feet - 36, x2 - x1 - 4, 1.2);
    rrf(x1 + 6, feet - 26, x2 - x1 - 12, 26, 3, '#12233f');
    ctx.fillStyle = hexA(f.color, .22);
    ctx.fillRect(x1 + 12, feet - 16, x2 - x1 - 24, 2);
    // 데스크 모니터·명패·전화
    rrf(x1 + 16, feet - 58, 26, 15, 2, '#0a1428');
    ctx.fillStyle = hexA(f.color, .45);
    ctx.fillRect(x1 + 17.5, feet - 56.5, 23, 12);
    rrf(x1 + 52, feet - 48, 40, 8, 2, 'rgba(240,196,106,.8)');
    rrf(x1 + 100, feet - 46, 16, 5, 1.5, 'rgba(200,220,240,.6)');
    // 안내 표지판
    rrf(x2 - 8, feet - 120, 3, 68, 1.5, 'rgba(120,175,235,.35)');
    rrf(x2 - 34, feet - 128, 30, 16, 3, 'rgba(8,20,42,.92)');
    rrs(x2 - 34, feet - 128, 30, 16, 3, hexA(f.color, .45), 1);
    ctx.font = `600 7.5px ${FONT}`; ctx.fillStyle = 'rgba(220,240,255,.85)';
    ctx.fillText('안내', x2 - 25, feet - 117);
    // 화분
    drawPlants(x2 + 24, feet, t);
  }

  function drawYogaCorner(x, feet, f, t) {
    rrf(x - 40, feet - 5, 80, 5, 2, 'rgba(74,222,128,.28)');
    rrf(x - 26, feet - 9, 24, 4, 2, 'rgba(74,222,128,.45)');
  }

  /* ── 캐릭터 ──────────────────────────────────────────── */
  function drawHair(L, headY, r) {
    const style = L.style;
    ctx.fillStyle = L.hair;
    if (style === 'buzz') {
      ctx.beginPath(); ctx.arc(0, headY - 1.4, r * 0.99, Math.PI * 1.02, Math.PI * 1.98); ctx.fill();
    } else if (style === 'short') {
      ctx.beginPath(); ctx.arc(0, headY - 1.2, r * 1.02, Math.PI * 1.0, Math.PI * 2.0); ctx.fill();
      ctx.beginPath(); ctx.arc(-r * 0.55, headY - 2.2, r * 0.5, 0, Math.PI * 2); ctx.fill();
    } else if (style === 'messy') {
      ctx.beginPath(); ctx.arc(0, headY - 1.6, r * 1.04, Math.PI * 1.0, Math.PI * 2.0); ctx.fill();
      [-0.7, -0.2, 0.3, 0.75].forEach((k, i) => {
        ctx.beginPath(); ctx.arc(k * r, headY - r * 0.86 + (i % 2) * 1.4, r * 0.34, 0, Math.PI * 2); ctx.fill();
      });
    } else if (style === 'bob') {
      ctx.beginPath(); ctx.arc(0, headY - 0.6, r * 1.08, Math.PI * 0.94, Math.PI * 2.06); ctx.fill();
      rrf(-r * 1.06, headY - 1, r * 0.34, r * 1.6, 3, L.hair);
      rrf(r * 0.72, headY - 1, r * 0.34, r * 1.6, 3, L.hair);
    } else if (style === 'long') {
      ctx.beginPath(); ctx.arc(0, headY - 0.8, r * 1.06, Math.PI * 0.94, Math.PI * 2.06); ctx.fill();
      rrf(-r * 1.1, headY - 2, r * 0.4, r * 2.5, 3.4, L.hair);
      rrf(r * 0.72, headY - 2, r * 0.4, r * 2.5, 3.4, L.hair);
    } else if (style === 'wavy') {
      ctx.beginPath(); ctx.arc(0, headY - 0.8, r * 1.08, Math.PI * 0.94, Math.PI * 2.06); ctx.fill();
      rrf(-r * 1.14, headY - 2, r * 0.46, r * 2.2, 5, L.hair);
      rrf(r * 0.7, headY - 2, r * 0.46, r * 2.2, 5, L.hair);
    } else if (style === 'bun') {
      ctx.beginPath(); ctx.arc(0, headY - 0.8, r * 1.04, Math.PI * 0.96, Math.PI * 2.04); ctx.fill();
      ctx.beginPath(); ctx.arc(0, headY - r * 1.28, r * 0.46, 0, Math.PI * 2); ctx.fill();
    } else if (style === 'ponytail') {
      ctx.beginPath(); ctx.arc(0, headY - 0.8, r * 1.04, Math.PI * 0.96, Math.PI * 2.04); ctx.fill();
      rrf(-r * 1.02, headY - 1, r * 0.36, r * 1.2, 3, L.hair);
      rrf(-r * 1.22, headY + r * 0.1, r * 0.4, r * 1.5, 4, L.hair);
    } else if (style === 'curly') {
      ctx.beginPath(); ctx.arc(0, headY - 1.4, r * 1.04, Math.PI, Math.PI * 2); ctx.fill();
      [-0.85, -0.45, 0, 0.45, 0.85].forEach((k, i) => {
        ctx.beginPath(); ctx.arc(k * r, headY - r * 0.92 + (i % 2 ? 1.2 : 0), r * 0.32, 0, Math.PI * 2); ctx.fill();
      });
    }
  }

  function drawStandingBody(a, t, moving) {
    const L = a.agent.look;
    const build = L.build || 1;
    const swing = moving ? Math.sin(a.walkT) : 0;
    const bob = moving ? Math.abs(Math.cos(a.walkT)) * 1.6 : Math.sin(t * 1.6 + a.phase) * 0.6;

    // 다리
    ctx.lineCap = 'round';
    ctx.strokeStyle = '#22304d'; ctx.lineWidth = 6 * build;
    ctx.beginPath(); ctx.moveTo(-4, -30 + bob); ctx.lineTo(-4 + swing * 5, -2); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(4, -30 + bob); ctx.lineTo(4 - swing * 5, -2); ctx.stroke();
    // 신발
    ctx.fillStyle = '#0e1a2e';
    ctx.beginPath(); ctx.ellipse(-4 + swing * 5, -1.4, 4.6, 2.4, 0, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.ellipse(4 - swing * 5, -1.4, 4.6, 2.4, 0, 0, Math.PI * 2); ctx.fill();

    // 몸통
    const torsoH = 26, torsoY = -56 + bob, torsoW = 20 * build;
    rrf(-torsoW / 2, torsoY, torsoW, torsoH, 5, L.cloth);
    // 셔츠 깃 / 넥타이
    ctx.fillStyle = hexA('#e8f2ff', .82);
    ctx.beginPath();
    ctx.moveTo(-3, torsoY + 1); ctx.lineTo(0, torsoY + 7); ctx.lineTo(3, torsoY + 1);
    ctx.closePath(); ctx.fill();
    if (L.tie) {
      ctx.fillStyle = L.accent;
      ctx.beginPath();
      ctx.moveTo(0, torsoY + 6); ctx.lineTo(2, torsoY + 9); ctx.lineTo(0, torsoY + 18); ctx.lineTo(-2, torsoY + 9);
      ctx.closePath(); ctx.fill();
    }
    // 사원증(랜야드)
    ctx.strokeStyle = hexA(L.accent, .8); ctx.lineWidth = 1.2;
    ctx.beginPath(); ctx.moveTo(-4, torsoY + 1); ctx.lineTo(0, torsoY + 12); ctx.stroke();
    rrf(1, torsoY + 11, 7, 5, 1, hexA(L.accent, .92));

    // 팔
    const armSwing = moving ? -swing * 4 : 0;
    ctx.strokeStyle = L.cloth; ctx.lineWidth = 5.4 * build; ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(-torsoW / 2 + 1, torsoY + 4); ctx.lineTo(-torsoW / 2 - 1.4, torsoY + 18 + armSwing); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(torsoW / 2 - 1, torsoY + 4); ctx.lineTo(torsoW / 2 + 1.4, torsoY + 18 - armSwing); ctx.stroke();
    // 손
    ctx.fillStyle = L.skin;
    ctx.beginPath(); ctx.arc(-torsoW / 2 - 1.4, torsoY + 20 + armSwing, 2.4, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.arc(torsoW / 2 + 1.4, torsoY + 20 - armSwing, 2.4, 0, Math.PI * 2); ctx.fill();

    // 목
    ctx.fillStyle = L.skin;
    ctx.fillRect(-2.6, torsoY - 4, 5.2, 5);

    // 머리
    const hy = -68 + bob;
    ctx.beginPath(); ctx.arc(0, hy, 9.2, 0, Math.PI * 2); ctx.fillStyle = L.skin; ctx.fill();
    drawHair(L, hy, 9.2);
    // 얼굴
    ctx.fillStyle = '#26303f';
    ctx.beginPath(); ctx.arc(-3.3, hy + 0.6, 0.95, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.arc(3.3, hy + 0.6, 0.95, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = 'rgba(40,50,70,.65)'; ctx.lineWidth = 0.9;
    ctx.beginPath(); ctx.moveTo(-1.8, hy + 4.6); ctx.quadraticCurveTo(0, hy + 5.8, 1.8, hy + 4.6); ctx.stroke();
    if (L.glasses) {
      ctx.strokeStyle = 'rgba(30,45,70,.75)'; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.arc(-3.3, hy + 0.6, 3.1, 0, Math.PI * 2); ctx.stroke();
      ctx.beginPath(); ctx.arc(3.3, hy + 0.6, 3.1, 0, Math.PI * 2); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(-0.4, hy + 0.6); ctx.lineTo(0.4, hy + 0.6); ctx.stroke();
    }
    if (L.headphones) {
      ctx.strokeStyle = 'rgba(230,240,255,.85)'; ctx.lineWidth = 1.8;
      ctx.beginPath(); ctx.arc(0, hy - 1, 10.6, Math.PI * 1.12, Math.PI * 1.88); ctx.stroke();
      rrf(-12.2, hy - 2.6, 3.4, 7, 1.6, 'rgba(230,240,255,.9)');
      rrf(8.8, hy - 2.6, 3.4, 7, 1.6, 'rgba(230,240,255,.9)');
    }
  }

  function drawSeatedBody(a, t) {
    const L = a.agent.look;
    const build = L.build || 1;
    const typing = a.state === 'working';
    const armPhase = typing ? Math.sin(t * 7 + a.phase) * 1.9 : Math.sin(t * 1.4 + a.phase) * 0.7;
    const bob = Math.sin(t * 1.5 + a.phase) * 0.5;

    // 다리(앉은 자세): 허벅지 → 정강이
    ctx.strokeStyle = '#22304d'; ctx.lineWidth = 6 * build; ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(-3, -30); ctx.lineTo(9, -31); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(9, -31); ctx.lineTo(10, -6); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(-2, -30); ctx.lineTo(6, -31); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(6, -31); ctx.lineTo(7, -7); ctx.stroke();
    // 신발
    ctx.fillStyle = '#0e1a2e';
    ctx.beginPath(); ctx.ellipse(11, -4.4, 4.4, 2.4, 0, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.ellipse(8, -5, 4, 2.2, 0, 0, Math.PI * 2); ctx.fill();

    // 몸통
    const torsoH = 26, torsoY = -58 + bob, torsoW = 20 * build;
    rrf(-torsoW / 2, torsoY, torsoW, torsoH, 5, L.cloth);
    ctx.fillStyle = hexA('#e8f2ff', .8);
    ctx.beginPath();
    ctx.moveTo(-3, torsoY + 1); ctx.lineTo(0, torsoY + 7); ctx.lineTo(3, torsoY + 1);
    ctx.closePath(); ctx.fill();
    if (L.tie) {
      ctx.fillStyle = L.accent;
      ctx.beginPath();
      ctx.moveTo(0, torsoY + 6); ctx.lineTo(2, torsoY + 9); ctx.lineTo(0, torsoY + 17); ctx.lineTo(-2, torsoY + 9);
      ctx.closePath(); ctx.fill();
    }
    ctx.strokeStyle = hexA(L.accent, .8); ctx.lineWidth = 1.2;
    ctx.beginPath(); ctx.moveTo(-4, torsoY + 1); ctx.lineTo(0, torsoY + 12); ctx.stroke();
    rrf(1, torsoY + 11, 7, 5, 1, hexA(L.accent, .92));

    // 팔: 타이핑 모션
    const ay = torsoY + 14 - (typing ? Math.abs(armPhase) * 1.6 : 0);
    ctx.strokeStyle = L.cloth; ctx.lineWidth = 5 * build;
    ctx.beginPath(); ctx.moveTo(-torsoW / 2 + 1, torsoY + 3); ctx.lineTo(-8, ay); ctx.lineTo(-3, ay + 3); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(torsoW / 2 - 1, torsoY + 3); ctx.lineTo(9, ay + 0.6); ctx.lineTo(4, ay + 3.6); ctx.stroke();
    ctx.fillStyle = L.skin;
    ctx.beginPath(); ctx.arc(-2.6, ay + 3.4, 2.2, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.arc(4.6, ay + 3.8, 2.2, 0, Math.PI * 2); ctx.fill();

    // 목/머리
    ctx.fillStyle = L.skin;
    ctx.fillRect(-2.6, torsoY - 4, 5.2, 5);
    const hy = -72 + bob;
    ctx.beginPath(); ctx.arc(0, hy, 9.2, 0, Math.PI * 2); ctx.fillStyle = L.skin; ctx.fill();
    drawHair(L, hy, 9.2);
    ctx.fillStyle = '#26303f';
    ctx.beginPath(); ctx.arc(-3.3, hy + 0.6, 0.95, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.arc(3.3, hy + 0.6, 0.95, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = 'rgba(40,50,70,.65)'; ctx.lineWidth = 0.9;
    ctx.beginPath(); ctx.moveTo(-1.8, hy + 4.6); ctx.quadraticCurveTo(0, hy + 5.6, 1.8, hy + 4.6); ctx.stroke();
    if (L.glasses) {
      ctx.strokeStyle = 'rgba(30,45,70,.75)'; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.arc(-3.3, hy + 0.6, 3.1, 0, Math.PI * 2); ctx.stroke();
      ctx.beginPath(); ctx.arc(3.3, hy + 0.6, 3.1, 0, Math.PI * 2); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(-0.4, hy + 0.6); ctx.lineTo(0.4, hy + 0.6); ctx.stroke();
    }
    if (L.headphones) {
      ctx.strokeStyle = 'rgba(230,240,255,.85)'; ctx.lineWidth = 1.8;
      ctx.beginPath(); ctx.arc(0, hy - 1, 10.6, Math.PI * 1.12, Math.PI * 1.88); ctx.stroke();
      rrf(-12.2, hy - 2.6, 3.4, 7, 1.6, 'rgba(230,240,255,.9)');
      rrf(8.8, hy - 2.6, 3.4, 7, 1.6, 'rgba(230,240,255,.9)');
    }
    // 커피컵
    if (a.state === 'resting') {
      rrf(13, -34, 7, 8, 1.6, 'rgba(240,244,250,.92)');
      ctx.fillStyle = 'rgba(120,80,50,.85)';
      ctx.fillRect(14, -33, 5, 1.4);
      const st = (t * 0.7) % 1;
      ctx.beginPath(); ctx.moveTo(16, -37);
      ctx.quadraticCurveTo(18, -42 - st * 3, 15, -45 - st * 3);
      ctx.strokeStyle = `rgba(220,240,255,${(0.25 * (1 - st)).toFixed(2)})`; ctx.lineWidth = 1.2; ctx.stroke();
    }
  }

  function drawRobot(a, t) {
    const L = a.agent.look;
    const bob = Math.sin(t * 1.8 + a.phase) * 0.9;
    // 바퀴 베이스
    rrf(-11, -10, 22, 8, 4, '#22324a');
    ctx.beginPath(); ctx.arc(-5, -2.4, 3, 0, Math.PI * 2); ctx.fillStyle = '#0d1828'; ctx.fill();
    ctx.beginPath(); ctx.arc(5, -2.4, 3, 0, Math.PI * 2); ctx.fill();
    // 상체
    rrf(-11, -40 + bob, 22, 30, 8, '#e2eefc');
    rrf(-7, -35 + bob, 14, 12, 4, '#c8dcf2');
    // 가슴 램프
    ctx.beginPath(); ctx.arc(0, -26 + bob, 2.4, 0, Math.PI * 2);
    ctx.fillStyle = '#22d3ee'; ctx.shadowColor = '#22d3ee'; ctx.shadowBlur = 8; ctx.fill(); ctx.shadowBlur = 0;
    // 팔
    ctx.strokeStyle = '#c8dcf2'; ctx.lineWidth = 4.4; ctx.lineCap = 'round';
    const arm = Math.sin(t * 2.2) * 2;
    ctx.beginPath(); ctx.moveTo(-11, -34 + bob); ctx.lineTo(-15, -22 + bob + arm); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(11, -34 + bob); ctx.lineTo(15, -24 + bob - arm); ctx.stroke();
    // 목
    ctx.fillStyle = '#9fb6cf'; ctx.fillRect(-2.4, -44 + bob, 4.8, 5);
    // 머리
    rrf(-11, -62 + bob, 22, 20, 6, '#eef6ff');
    // 바이저
    rrf(-8, -58 + bob, 16, 9, 4, '#0b1c30');
    ctx.beginPath(); ctx.arc(-3.4, -53.6 + bob, 1.9, 0, Math.PI * 2);
    ctx.fillStyle = '#5eead4'; ctx.shadowColor = '#5eead4'; ctx.shadowBlur = 8; ctx.fill();
    ctx.beginPath(); ctx.arc(3.4, -53.6 + bob, 1.9, 0, Math.PI * 2); ctx.fill();
    ctx.shadowBlur = 0;
    // 안테나
    ctx.strokeStyle = '#9fb6cf'; ctx.lineWidth = 1.4;
    ctx.beginPath(); ctx.moveTo(0, -62 + bob); ctx.lineTo(0, -70 + bob); ctx.stroke();
    ctx.beginPath(); ctx.arc(0, -71.6 + bob, 2.2, 0, Math.PI * 2);
    ctx.fillStyle = (Math.sin(t * 3) + 1) / 2 > 0.5 ? '#f59e0b' : 'rgba(245,158,11,.35)'; ctx.fill();
    // 앞치마
    rrf(-7, -24 + bob, 14, 12, 2, hexA(L.accent, .35));
  }

  function stateColor(st) {
    return st === 'working' ? '#38d6f5' : st === 'meeting' ? '#f0c46a' : st === 'walking' ? '#60a5fa' : st === 'resting' ? '#4ade80' : '#64748b';
  }

  function drawAgent(a, t)  {
    if (a.hidden) return;
    const isRobot = a.agent.look.style === 'robot';
    const feet = floorFeet(a.floor);
    const seated = a.state === 'working' || a.state === 'done' || a.state === 'resting' ||
      (a.state === 'meeting' && a.x !== a.seatX);
    const moving = a.state === 'walking' && a.plan.length > 0;
    const bob = Math.sin(t * 2 + a.phase) * 0.5;

    ctx.save();
    ctx.translate(a.x, feet);

    // 상태 링
    const sc = stateColor(a.state);
    ctx.beginPath(); ctx.ellipse(0, 0, 16, 5, 0, 0, Math.PI * 2);
    ctx.fillStyle = hexA(sc, 0.10); ctx.fill();
    ctx.beginPath(); ctx.ellipse(0, 0, 12, 3.6, 0, 0, Math.PI * 2);
    ctx.strokeStyle = hexA(sc, a.taskActive ? 0.85 : 0.4); ctx.lineWidth = 1.4; ctx.stroke();

    // 그림자
    ctx.beginPath(); ctx.ellipse(0, -0.5, 12, 3.2, 0, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(0,0,0,.32)'; ctx.fill();

    ctx.save();
    if (a.facing < 0) ctx.scale(-1, 1);
    const cs = 1.12;
    ctx.scale(cs, cs);
    if (isRobot) drawRobot(a, t);
    else if (seated) drawSeatedBody(a, t);
    else drawStandingBody(a, t, moving);
    ctx.restore();

    // 업무 중 모니터 불빛 반사
    if (a.taskActive) {
      ctx.beginPath();
      const gg = ctx.createRadialGradient(0, -40, 2, 0, -40, 34);
      gg.addColorStop(0, hexA(a.agent.color, 0.22));
      gg.addColorStop(1, hexA(a.agent.color, 0));
      ctx.fillStyle = gg;
      ctx.arc(0, -40, 34, 0, Math.PI * 2); ctx.fill();
    }
    ctx.restore();

    // 이름표 (확대 시)
    const showName = cam.s > 0.72 || selectedId === a.id;
    if (showName) {
      const label = a.agent.name;
      ctx.font = `600 10px ${FONT}`;
      const tw = ctx.measureText(label).width;
      const bw = tw + 17;
      const lx = a.x - bw / 2, ly = feet - 102;
      rrf(lx, ly, bw, 13.5, 4.5, 'rgba(6,16,34,.86)');
      rrs(lx, ly, bw, 13.5, 4.5, hexA(a.agent.color, .5), 0.9);
      ctx.beginPath(); ctx.arc(lx + 5.6, ly + 6.7, 1.7, 0, Math.PI * 2);
      ctx.fillStyle = stateColor(a.state); ctx.fill();
      ctx.fillStyle = 'rgba(232,244,255,.96)';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, lx + 10, ly + 7.2);
      ctx.textBaseline = 'alphabetic';
    }

    // 말풍선
    if (a.bubble && performance.now() / 1000 < a.bubbleUntil && cam.s > 0.56) {
      drawBubble(a, feet);
    }
  }

  function drawBubble(a, feet) {
    ctx.font = `600 9.5px ${FONT}`;
    const txt = a.bubble;
    const tw = Math.min(160, ctx.measureText(txt).width);
    const bw = tw + 14, bh = 17;
    let bx = a.x - bw / 2;
    bx = Math.max(G.RX0 + 4, Math.min(G.RX1 - bw - 4, bx));
    const by = feet - (cam.s > 0.72 ? 124 : 112);
    rrf(bx, by, bw, bh, 6, 'rgba(8,20,42,.95)');
    rrs(bx, by, bw, bh, 6, hexA(a.agent.color, .75), 1);
    // 꼬리
    ctx.beginPath();
    ctx.moveTo(Math.max(bx + 6, Math.min(bx + bw - 6, a.x - 3)), by + bh);
    ctx.lineTo(Math.max(bx + 6, Math.min(bx + bw - 6, a.x + 3)), by + bh);
    ctx.lineTo(Math.max(bx + 6, Math.min(bx + bw - 6, a.x)), by + bh + 5);
    ctx.closePath(); ctx.fillStyle = 'rgba(8,20,42,.95)'; ctx.fill();
    ctx.fillStyle = '#e6f4ff';
    ctx.textBaseline = 'middle';
    ctx.fillText(txt, bx + 7, by + bh / 2 + 0.4);
    ctx.textBaseline = 'alphabetic';
  }

  /* ── 층 전체 그리기 ──────────────────────────────────── */
  function drawFloor(f, t) {
    const y0 = levelY(f.level), feet = y0 + G.FEET;
    const room = ROOMS[f.id];
    drawFloorShell(f, t);

    // 뒤쪽 가구
    if (room.board) drawWhiteboard(room.board[0], room.board[1], y0, room.boardKind, f, t);
    if (room.racks) drawServerRack(room.racks[0], feet, f, t);
    if (room.camera) drawCamera(room.camera, feet, f, t);
    if (f.id === 'f1') {
      drawSofa(room.sofa[0], room.sofa[1], feet, t);
      drawPlants(520, feet, t);
      drawPlants(1246, feet, t);
      // 잡지 테이블
      rrf(806, feet - 20, 44, 5, 2, '#20365a');
      ctx.fillStyle = '#0c1b33';
      ctx.fillRect(816, feet - 15, 3, 15); ctx.fillRect(838, feet - 15, 3, 15);
      rrf(814, feet - 23, 14, 3, 1, 'rgba(226,236,248,.5)');
      rrf(832, feet - 22, 10, 2.4, 1, 'rgba(200,222,245,.4)');
    }
    if (f.id === 'f3') drawYogaCorner(1110, feet, f, t);
    if (room.plant) drawPlants(room.plant, feet, t);
    if (room.table) drawMeetingTable(room.table, feet, f, t);
    // 벽쪽 수납장 + 플로어 램프
    if (f.id !== 'f1') {
      const lastDesk = room.desks[room.desks.length - 1];
      const cx = (room.board ? room.board[0] : 900) - 46;
      const blocked = (room.camera && Math.abs(cx - room.camera) < 52) ||
        (room.racks && cx > room.racks[0] - 40 && cx < room.racks[1] + 40);
      if (!blocked && cx > lastDesk + 68) drawCabinet(cx, feet, f, t);
      if (room.table) drawFloorLamp(room.table - 118, feet, f, t);
    }

    // 책상 뒤(앉은) 캐릭터 먼저
    const list = agentsOn(f.id);
    const behind = list.filter(a => !a.hidden && (a.state === 'working' || a.state === 'done'));
    behind.forEach(a => drawAgent(a, t));

    // 앞쪽 가구(책상/리셉션/바)
    if (f.id === 'f1') {
      drawReception(room.reception[0], room.reception[1], feet, f, t);
      drawCafeBar(room.cafe[0], room.cafe[1], feet, f, t);
    } else {
      room.desks.forEach((x, i) => drawDesk(x, feet, f, t, i));
    }

    // 나머지 캐릭터
    list.filter(a => !behind.includes(a)).forEach(a => drawAgent(a, t));

    // 호버 층 강조
    if (hoverFloor === f.id) {
      ctx.fillStyle = hexA(f.color, .05);
      ctx.fillRect(G.RX0, y0 + 8, G.RX1 - G.RX0, feet - y0 - 8);
      rrs(G.RX0 + 1, y0 + 9, G.RX1 - G.RX0 - 2, feet - y0 - 10, 4, hexA(f.color, .5), 1.2);
    }
  }

  /* ── 파사드/샤프트 ───────────────────────────────────── */
  function drawFacade(t) {
    // 외곽 유리 멀리언
    ctx.strokeStyle = 'rgba(120,180,235,.10)'; ctx.lineWidth = 1;
    for (let x = G.BX0; x <= G.BX1; x += 76) {
      ctx.beginPath(); ctx.moveTo(x, G.ROOF); ctx.lineTo(x, G.ROOF + 6 * G.FH); ctx.stroke();
    }
    // 외곽 프레임
    rrs(G.BX0 - 2, G.ROOF - 2, G.BX1 - G.BX0 + 4, 6 * G.FH + 4, 3, 'rgba(140,195,240,.35)', 1.6);
    // 유리 반사광
    const rg = ctx.createLinearGradient(G.BX0, G.ROOF, G.BX1, G.ROOF + 900);
    rg.addColorStop(0, 'rgba(180,230,255,.06)');
    rg.addColorStop(0.45, 'rgba(180,230,255,0)');
    rg.addColorStop(1, 'rgba(120,190,255,.05)');
    ctx.fillStyle = rg;
    ctx.fillRect(G.BX0, G.ROOF, G.BX1 - G.BX0, 6 * G.FH);
  }

  function drawShaft(t) {
    const x0 = G.SX0, x1 = G.SX1;
    // 내부
    ctx.fillStyle = '#050d1d';
    ctx.fillRect(x0, G.ROOF, x1 - x0, 6 * G.FH);
    // 케이블
    ['#94a9c4', '#5b7191'].forEach((c, i) => {
      ctx.strokeStyle = hexA(c, .35); ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(x0 + 26 + i * 62, G.ROOF); ctx.lineTo(x0 + 26 + i * 62, G.ROOF + 6 * G.FH);
      ctx.stroke();
    });
    // 각 층 도어
    for (let lv = 1; lv <= 6; lv++) {
      const y = levelY(lv);
      const dy = y + G.FEET - 96;
      rrf(x0 + 12, dy, x1 - x0 - 24, 96, 2, 'rgba(12,26,50,.9)');
      ctx.strokeStyle = 'rgba(140,195,240,.22)'; ctx.lineWidth = 1;
      ctx.strokeRect(x0 + 12.5, dy + 0.5, x1 - x0 - 25, 95);
      ctx.beginPath(); ctx.moveTo((x0 + x1) / 2, dy); ctx.lineTo((x0 + x1) / 2, dy + 96); ctx.stroke();
      // 층 램프
      ctx.beginPath(); ctx.arc(x0 + 10, dy - 6, 1.8, 0, Math.PI * 2);
      ctx.fillStyle = elev.level === lv ? '#38d6f5' : 'rgba(120,170,220,.25)';
      ctx.fill();
    }

    // 카
    const carW = 84, carH = 118;
    const cx = (x0 + x1) / 2 - carW / 2;
    const cy = elev.y - carH / 2;
    // 카 내부
    rrf(cx, cy, carW, carH, 4, 'rgba(18,42,78,.96)');
    const cg = ctx.createLinearGradient(cx, cy, cx + carW, cy + carH);
    cg.addColorStop(0, 'rgba(140,215,255,.16)');
    cg.addColorStop(1, 'rgba(60,130,220,.06)');
    ctx.fillStyle = cg; ctx.fillRect(cx + 2, cy + 2, carW - 4, carH - 4);
    // 문
    const doorW = (carW - 8) / 2 * (1 - elev.doors);
    ctx.fillStyle = 'rgba(160,200,240,.30)';
    ctx.fillRect(cx + 4, cy + 4, doorW, carH - 8);
    ctx.fillRect(cx + carW - 4 - doorW, cy + 4, doorW, carH - 8);
    // 승객 점
    elev.riders.forEach((c, i) => {
      ctx.beginPath();
      ctx.arc(cx + 22 + (i % 3) * 20, cy + carH - 26 - Math.floor(i / 3) * 20, 5, 0, Math.PI * 2);
      ctx.fillStyle = hexA(c.a.agent.color, .9); ctx.fill();
    });
    // 카 프레임
    rrs(cx, cy, carW, carH, 4, 'rgba(150,210,255,.5)', 1.4);
    // 상단 램프
    ctx.fillStyle = 'rgba(125,211,252,.55)';
    ctx.fillRect(cx + 6, cy + 2, carW - 12, 2);

    // 샤프트 유리 프레임
    rrs(x0, G.ROOF, x1 - x0, 6 * G.FH, 2, 'rgba(140,195,240,.28)', 1.4);
    ctx.strokeStyle = 'rgba(140,195,240,.10)'; ctx.lineWidth = 1;
    for (let i = 1; i < 6; i++) {
      const y = G.ROOF + (6 * G.FH / 6) * i;
      ctx.beginPath(); ctx.moveTo(x0, y); ctx.lineTo(x1, y); ctx.stroke();
    }
  }

  /* ── 배경 ────────────────────────────────────────────── */
  function drawBackdrop(t) {
    const g = ctx.createLinearGradient(0, 0, 0, ch);
    g.addColorStop(0, '#050c1c');
    g.addColorStop(0.55, '#04101f');
    g.addColorStop(1, '#02060f');
    ctx.fillStyle = g; ctx.fillRect(0, 0, cw, ch);

    // 뒤쪽 은은한 도시 불빛
    ctx.save();
    const glow = ctx.createRadialGradient(cw / 2, ch * 0.52, 10, cw / 2, ch * 0.52, Math.max(cw, ch) * 0.7);
    glow.addColorStop(0, 'rgba(37,99,235,.20)');
    glow.addColorStop(0.55, 'rgba(14,165,233,.06)');
    glow.addColorStop(1, 'rgba(2,6,16,0)');
    ctx.fillStyle = glow; ctx.fillRect(0, 0, cw, ch);
    ctx.restore();

    // 바닥 반사
    const rg = ctx.createRadialGradient(cw / 2, ch * 0.92, 4, cw / 2, ch * 0.92, cw * 0.5);
    rg.addColorStop(0, 'rgba(56,189,248,.14)');
    rg.addColorStop(1, 'rgba(56,189,248,0)');
    ctx.fillStyle = rg; ctx.fillRect(0, ch * 0.7, cw, ch * 0.3);
  }

  /* ── 프레임 ──────────────────────────────────────────── */
  function frame(now) {
    if (!running) return;
    const dt = Math.min(0.05, (now - lastT) / 1000 || 0.016);
    lastT = now;
    clock += dt;

    if (visible) {
      simTick(dt);
      // 카메라 이징
      const k = 1 - Math.pow(0.001, dt);
      cam.s += (cam.ts - cam.s) * k;
      cam.x += (cam.tx - cam.x) * k;
      cam.y += (cam.ty - cam.y) * k;
      draw(now / 1000);
    }
    raf = requestAnimationFrame(frame);
  }

  function draw(t) {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    drawBackdrop(t);
    ctx.save();
    ctx.translate(cw / 2, ch / 2);
    ctx.scale(cam.s, cam.s);
    ctx.translate(-cam.x, -cam.y);

    // 건물 바닥 글로우
    const bg = ctx.createRadialGradient(G.W / 2, G.ROOF + 3 * G.FH, 40, G.W / 2, G.ROOF + 3 * G.FH, 700);
    bg.addColorStop(0, 'rgba(37,99,235,.16)');
    bg.addColorStop(1, 'rgba(37,99,235,0)');
    ctx.fillStyle = bg; ctx.fillRect(-100, 0, G.W + 200, G.H);

    drawSurroundings(t);
    drawRoof(t);
    FLOORS.forEach(f => drawFloor(f, t));
    drawFacade(t);
    drawShaft(t);
    drawGround(t);

    ctx.restore();
  }

  /* ── 좌표 변환/히트 테스트 ───────────────────────────── */
  function screenToWorld(px, py) {
    const r = canvas.getBoundingClientRect();
    const x = (px - r.left - r.width / 2) / cam.s + cam.x;
    const y = (py - r.top - r.height / 2) / cam.s + cam.y;
    return { x, y };
  }

  function hitTest(wx, wy) {
    let best = null;
    Object.values(rt).forEach(a => {
      if (a.hidden) return;
      const feet = floorFeet(a.floor);
      const hw = cam.s < 1.2 ? 26 : 20;
      if (wx > a.x - hw && wx < a.x + hw && wy > feet - 96 && wy < feet + 10) {
        if (!best || feet > floorFeet(best.floor)) best = a;
      }
    });
    if (best) return { agent: best.id };
    // 층 판정
    for (const f of FLOORS) {
      const y0 = levelY(f.level);
      if (wy >= y0 && wy <= y0 + G.FH && wx >= G.BX0 && wx <= G.BX1) return { floor: f.id };
    }
    return null;
  }

  function onMove(e) {
    if (!canvas) return;
    const p = e.touches ? e.touches[0] : e;
    const w = screenToWorld(p.clientX, p.clientY);
    const hit = hitTest(w.x, w.y);
    const nextId = hit && hit.agent ? hit.agent : null;
    const nextFl = hit && hit.floor ? hit.floor : null;
    if (nextId !== hoverId || nextFl !== hoverFloor) {
      hoverId = nextId; hoverFloor = nextFl;
      canvas.style.cursor = nextId || nextFl ? 'pointer' : 'grab';
    }
  }

  let dragging = false, dragMoved = false, dragStart = null;

  function onDown(e) {
    if (!canvas) return;
    const p = e.touches ? e.touches[0] : e;
    dragging = true; dragMoved = false;
    dragStart = { x: p.clientX, y: p.clientY, cx: cam.tx, cy: cam.ty };
    canvas.style.cursor = 'grabbing';
  }

  function onUp(e) {
    if (!canvas || !dragging) return;
    dragging = false;
    canvas.style.cursor = 'grab';
    const p = e.changedTouches ? e.changedTouches[0] : e;
    if (dragMoved) return;
    const w = screenToWorld(p.clientX, p.clientY);
    const hit = hitTest(w.x, w.y);
    if (!hit) return;
    if (hit.agent && callbacks.pickAgent) callbacks.pickAgent(hit.agent);
    else if (hit.floor && callbacks.pickFloor) callbacks.pickFloor(hit.floor);
  }

  function onDrag(e) {
    if (!dragging || !dragStart) return;
    const p = e.touches ? e.touches[0] : e;
    const dx = p.clientX - dragStart.x, dy = p.clientY - dragStart.y;
    if (Math.abs(dx) + Math.abs(dy) > 5) dragMoved = true;
    if (!dragMoved) return;
    if (e.cancelable) e.preventDefault();
    const c = clampTo(dragStart.cx - dx / cam.s, dragStart.cy - dy / cam.s, cam.s);
    cam.tx = c.x; cam.ty = c.y;
    cam.x = c.x; cam.y = c.y;
  }

  /* ── 공개 API ────────────────────────────────────────── */
  function dispatch(id) {
    const a = rt[id];
    if (!a) return;
    a.taskActive = true;
    a.progress = 0;
    a.plan = [];
    const start = () => {
      a.state = 'working';
      a.facing = 1;
      say(a, '지시 접수 · 바로 시작', 3);
    };
    if (a.floor !== AGENTS[id].floor) travel(a, AGENTS[id].floor, a.seatX, start);
    else if (Math.abs(a.x - a.seatX) > 2) travel(a, a.floor, a.seatX, start);
    else start();
    if (a.hidden) { /* 엘리베이터 안이면 도착 후 처리 */ }
    a.nextThink = 0;
  }

  function progress(id, pct, label) {
    const a = rt[id]; if (!a) return;
    a.progress = pct;
    if (label && Math.random() < 0.5) say(a, label, 2.6);
  }

  function done(id, ok) {
    const a = rt[id]; if (!a) return;
    a.taskActive = false;
    a.state = ok === false ? 'working' : 'done';
    say(a, ok === false ? '⚠ 확인 필요' : '✅ 보고 완료!', 5);
    setTimeout(() => {
      if (a.state === 'done') a.state = 'working';
      a.nextThink = performance.now() / 1000 + 2;
    }, 5200);
  }

  function meetingAll() {
    MODE = 'meeting';
    FLOORS.forEach(f => {
      const seats = meetingSeats(f);
      agentsOn(f.id).forEach((a, i) => {
        a.taskActive = false;
        if (f.id === 'f1') {
          travel(a, 'f1', a.id === 'denny_bot' ? 1006 : 620, () => { a.state = 'resting'; say(a, '회의 지원 준비', 3); });
          a.state = 'walking';
          return;
        }
        const seat = seats[i % Math.max(1, seats.length)] || seats[0];
        if (!seat) return;
        travel(a, f.id, seat.x, () => {
          a.state = 'meeting';
          a.facing = seat.side === 0 ? 1 : -seat.side;
          say(a, '전원 회의 시작', 3.4);
        });
        a.state = 'walking';
      });
    });
  }

  function restAll() {
    MODE = 'rest';
    const pool = REST_SEATS.slice();
    Object.values(rt).forEach(a => {
      a.taskActive = false;
      if (a.floor === 'f1' && a.id === 'jo_ha_neul') {
        travel(a, 'f1', 600, () => { a.state = 'resting'; say(a, '☕ 잠깐 커피 타임', 4); });
        a.state = 'walking';
        return;
      }
      // 가장 가까운 빈 좌석부터 배정
      const seat = pool.slice().sort((s1, s2) => Math.abs(s1.x - a.x) - Math.abs(s2.x - a.x))[0]
        || REST_SEATS[0];
      const idx = pool.indexOf(seat);
      if (idx >= 0) pool.splice(idx, 1);
      travel(a, 'f1', seat.x, () => {
        a.state = 'resting';
        a.facing = seat.x > 900 ? -1 : 1;
        say(a, '☕ 잠깐 커피 타임', 4);
      });
      a.state = 'walking';
    });
  }

  function resumeAll() {
    MODE = 'auto';
    Object.values(rt).forEach(a => {
      a.taskActive = false;
      travel(a, AGENTS[a.id].floor, a.seatX, () => { a.state = 'working'; say(a, '업무 복귀', 2.6); });
      a.state = 'walking';
      a.nextThink = performance.now() / 1000 + 6 + Math.random() * 6;
    });
  }

  function snapshot() {
    const out = {};
    Object.values(rt).forEach(a => {
      out[a.id] = { x: +a.x.toFixed(2), y: +floorFeet(a.floor).toFixed(2), floor: a.floor, state: a.state, bubble: a.bubble, hidden: a.hidden };
    });
    return out;
  }

  function screenPos(id) {
    const a = rt[id];
    if (!a) return null;
    const r = canvas.getBoundingClientRect();
    const feet = floorFeet(a.floor);
    return {
      x: (a.x - cam.x) * cam.s + r.width / 2 + r.left,
      y: (feet - 40 - cam.y) * cam.s + r.height / 2 + r.top,
      scale: cam.s
    };
  }

  function init(opts) {
    canvas = opts.canvas;
    ctx = canvas.getContext('2d');
    callbacks.pickAgent = opts.onPickAgent || null;
    callbacks.pickFloor = opts.onPickFloor || null;
    reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    resize();
    fitAll(false);
    if ('ResizeObserver' in window) new ResizeObserver(() => resize()).observe(canvas.parentElement || canvas);
    window.addEventListener('resize', resize);

    canvas.addEventListener('mousemove', onMove);
    canvas.addEventListener('mouseleave', () => { hoverId = null; hoverFloor = null; });
    canvas.addEventListener('mousedown', onDown);
    window.addEventListener('mouseup', onUp);
    window.addEventListener('mousemove', onDrag);
    canvas.addEventListener('touchstart', (e) => { onDown(e); }, { passive: true });
    canvas.addEventListener('touchmove', (e) => { onDrag(e); }, { passive: false });
    canvas.addEventListener('touchend', onUp);
    document.addEventListener('visibilitychange', () => {
      visible = !document.hidden;
      lastT = performance.now();
    });

    // 초기 자율 행동 타이머
    Object.values(rt).forEach(a => { a.nextThink = performance.now() / 1000 + 0.8 + Math.random() * 3.6; });

    running = true;
    lastT = performance.now();
    raf = requestAnimationFrame(frame);
  }

  window.OFFICE_BUILDING = {
    init, dispatch, progress, done,
    meetingAll, restAll, resumeAll,
    focusFloor, focusAgent, fitAll,
    setSelected(id) { selectedId = id; },
    getMode: () => MODE,
    snapshot, screenPos,
    agentState(id) { return rt[id] ? rt[id].state : null; },
    setVisible(v) { visible = v; },
    isReady: () => !!ctx
  };
})();

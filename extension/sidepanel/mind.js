// Unsent page: unhandled drafts are a cloud of drifting letters; a sentence only takes shape when the cursor rests on it.
// Once formed you choose: keep (becomes a weighted pebble, Matter.js physics) / burn (turns to embers) / read it to yourself
import { EMO, en } from '../lib/emotions.js';

const QUESTIONS = [
  'When you deleted it, were you protecting them, or yourself?',
  'If they read this, what would you most want them to understand?',
  'Looking at it now, is this still how you feel?',
  'Which word in here did you most want to say?',
  'What would it sound like if it could be said without hurting anyone?',
  'Would you want someone to say this to you?',
];
const rnd = (a, b) => a + Math.random() * (b - a);
const clock = (t) => new Date(t).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
const emoOf = (d) => (EMO[d.emo] ? d.emo : '平静');
const hash = (s) => [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);

export function initMind() {
  const root = document.getElementById('page-mind'), cv = document.getElementById('mindCanvas'), ctx = cv.getContext('2d');
  const card = document.getElementById('card'), tip = document.getElementById('tip');
  let W = 320, H = 600, running = false, firstSync = true;
  const groups = new Map();          // draftId → { d, state: drift | forming | formed | leaving }
  let chars = [], embers = [];
  const mouse = { x: -999, y: -999, px: -999, py: -999, speed: 0, in: false };
  let focusId = null, dwell = 0, activeId = null;

  // ---------- Physics (pebbles) ----------
  const { Engine, Bodies, Body, Composite, Query, Constraint } = Matter;
  const engine = Engine.create({ gravity: { y: 1.1 } });
  const floor = Bodies.rectangle(0, 0, 4000, 60, { isStatic: true, friction: 1 });
  const wallL = Bodies.rectangle(0, 0, 60, 4000, { isStatic: true });
  const wallR = Bodies.rectangle(0, 0, 60, 4000, { isStatic: true });
  Composite.add(engine.world, [floor, wallL, wallR]);
  const pebbles = new Map();         // draftId → body
  const keepAt = new Map();          // draftId → where the pebble appears (where the letters gathered)
  let grab = null;

  function resize() {
    const r = root.getBoundingClientRect();
    if (!r.width) return;
    W = r.width; H = r.height;
    const dpr = devicePixelRatio || 1;
    cv.width = W * dpr; cv.height = H * dpr; cv.style.width = W + 'px'; cv.style.height = H + 'px';
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    placeStatics();
  }
  function placeStatics() {                 // floor and side walls follow the panel size
    Body.setPosition(floor, { x: W / 2, y: H - 34 + 30 });
    Body.setPosition(wallL, { x: -30, y: H / 2 });
    Body.setPosition(wallR, { x: W + 30, y: H / 2 });
  }
  placeStatics();
  new ResizeObserver(resize).observe(root);
  const field = () => ({ x0: 20, x1: W - 20, y0: 90, y1: Math.max(200, H - 190) });

  function shade(hex, k) {
    const n = parseInt(hex.slice(1), 16), f = (v) => Math.round(Math.max(0, Math.min(255, v + k * 255)));
    return `rgb(${f(n >> 16)},${f((n >> 8) & 255)},${f(n & 255)})`;
  }
  function dropPebble(d, x, y) {
    const r = 10 + Math.min(9, d.text.length / 2.2);
    const rx = r * rnd(1.05, 1.4), ry = r * rnd(.7, .92), n = 16, verts = [];
    for (let i = 0; i < n; i++) { const a = (i / n) * Math.PI * 2, j = 1 + rnd(-.04, .04); verts.push({ x: Math.cos(a) * rx * j, y: Math.sin(a) * ry * j }); }
    const body = Bodies.fromVertices(x, y, [verts], { restitution: .18, friction: .9, frictionStatic: 1.2, frictionAir: .012, density: .0025 });
    Body.setAngle(body, rnd(0, Math.PI));
    Body.setAngularVelocity(body, rnd(-.08, .08));
    body.plugin = {
      d, verts: body.vertices.map(v => ({ x: v.x - body.position.x, y: v.y - body.position.y })), ang0: body.angle,
      specks: Array.from({ length: Math.round(r / 2) }, () => ({ x: rnd(-rx * .6, rx * .6), y: rnd(-ry * .55, ry * .55), r: rnd(.5, 1.3), light: Math.random() < .5 })),
    };
    Composite.add(engine.world, body);
    pebbles.set(d.id, body);
  }
  function drawPebble(b) {
    const p = b.plugin, col = EMO[emoOf(p.d)].c, v = p.verts, n = v.length;
    ctx.save(); ctx.translate(b.position.x, b.position.y); ctx.rotate(b.angle - p.ang0);
    ctx.beginPath();
    ctx.moveTo((v[0].x + v[1].x) / 2, (v[0].y + v[1].y) / 2);
    for (let i = 1; i <= n; i++) { const a = v[i % n], c = v[(i + 1) % n]; ctx.quadraticCurveTo(a.x, a.y, (a.x + c.x) / 2, (a.y + c.y) / 2); }
    ctx.closePath();
    ctx.globalAlpha = 1; ctx.fillStyle = shade(col, -.06); ctx.fill();
    ctx.save(); ctx.clip();
    ctx.fillStyle = shade(col, .08); ctx.beginPath(); ctx.ellipse(-3, -3, 30, 9, -.3, 0, 6.28); ctx.fill();
    for (const s of p.specks) { ctx.fillStyle = s.light ? shade(col, .22) : shade(col, -.25); ctx.beginPath(); ctx.arc(s.x, s.y, s.r, 0, 6.28); ctx.fill(); }
    ctx.restore(); ctx.restore();
  }

  // ---------- Sync with drafts ----------
  // each letter remembers its position in the sentence (spaces and punctuation don't drift but count for layout)
  function addChars(d) {
    const f = field();
    [...d.text].forEach((ch, i) => {
      if (/[\s，。？！,.?!]/.test(ch)) return;
      chars.push({
        ch, id: d.id, i, x: rnd(f.x0, f.x1), y: rnd(f.y0, f.y1), vx: 0, vy: 0,
        ax: rnd(f.x0, f.x1), ay: rnd(f.y0, f.y1), ph: rnd(0, 6.28), size: rnd(12, 19), rot: rnd(-.5, .5),
        tx: null, ty: null, a: rnd(.22, .45), dead: false, born: performance.now(),
      });
    });
  }
  function sync(drafts) {
    const open = drafts.filter(d => d.status !== 'kept'), ids = new Set(open.map(d => d.id));
    for (const d of open) if (!groups.has(d.id)) { groups.set(d.id, { d, state: 'drift' }); addChars(d); }
    for (const [id, g] of groups) if (!ids.has(id) && g.state !== 'leaving') { groups.delete(id); chars = chars.filter(c => c.id !== id); if (activeId === id) { activeId = null; card.classList.remove('on'); } }
    const kept = drafts.filter(d => d.status === 'kept'), keptIds = new Set(kept.map(d => d.id));
    kept.forEach((d, i) => {
      if (pebbles.has(d.id)) return;
      const at = keepAt.get(d.id);
      if (at) { dropPebble(d, at.x, at.y); keepAt.delete(d.id); }
      else setTimeout(() => !pebbles.has(d.id) && dropPebble(d, rnd(40, W - 40), rnd(90, 180)), firstSync ? 300 + i * 220 : 0);
    });
    for (const [id, b] of pebbles) if (!keptIds.has(id)) { Composite.remove(engine.world, b); pebbles.delete(id); }
    firstSync = false;
  }

  // ---------- Interaction ----------
  root.addEventListener('mousemove', (ev) => { const r = root.getBoundingClientRect(); mouse.x = ev.clientX - r.left; mouse.y = ev.clientY - r.top; mouse.in = true; });
  root.addEventListener('mouseleave', () => { mouse.in = false; mouse.x = mouse.y = -999; });
  root.addEventListener('mousedown', (ev) => {
    const body = Query.point([...pebbles.values()], { x: mouse.x, y: mouse.y })[0];
    if (!body) return;
    ev.preventDefault();
    grab = Constraint.create({ pointA: { x: mouse.x, y: mouse.y }, bodyB: body, pointB: { x: mouse.x - body.position.x, y: mouse.y - body.position.y }, stiffness: .12, damping: .08, length: 0 });
    Composite.add(engine.world, grab);
  });
  window.addEventListener('mouseup', () => { if (grab) { Composite.remove(engine.world, grab); grab = null; } });

  // Forming: lay out with real glyph widths. English wraps by word and keeps spaces; Chinese gets a small gap between characters
  function formGroup(id) {
    activeId = id; groups.get(id).state = 'forming';
    const text = groups.get(id).d.text, maxW = W - 48, CJK = /[　-鿿＀-￯]/;
    ctx.font = '500 17px "Inter Tight", "Noto Sans SC", sans-serif';
    const wOf = (ch) => ctx.measureText(ch).width + (CJK.test(ch) ? 7 : 0.6);
    const tokens = [...text.matchAll(/[　-鿿＀-￯]|[^\s　-鿿＀-￯]+|\s+/g)];
    const lines = [[]]; let lw = 0;
    for (const t of tokens) {
      const s = t[0], space = /^\s+$/.test(s), w = [...s].reduce((a, ch) => a + wOf(ch), 0);
      if (space && lw === 0) continue;
      if (!space && lw > 0 && lw + w > maxW) { lines.push([]); lw = 0; }
      lines[lines.length - 1].push({ s, at: t.index, w }); lw += w;
    }
    const pos = new Map(), sy = H * .46 - (lines.length - 1) * 15 - 20;
    lines.forEach((line, row) => {
      while (line.length && /^\s+$/.test(line[line.length - 1].s)) line.pop();
      let x = W / 2 - line.reduce((a, t) => a + t.w, 0) / 2;
      for (const t of line) [...t.s].forEach((ch, k) => { const w = wOf(ch); pos.set(t.at + k, [x + w / 2, sy + row * 30]); x += w; });
    });
    chars.filter(c => c.id === id && !c.dead).forEach(c => { const p = pos.get(c.i); if (p) { c.tx = p[0]; c.ty = p[1]; } });
    document.getElementById('mindHint').style.opacity = 0;
  }
  function scatter(id) {
    chars.filter(c => c.id === id).forEach(c => { c.tx = c.ty = null; c.vx += rnd(-4, 4); c.vy += rnd(-4, 4); });
    groups.get(id).state = 'drift'; activeId = null; card.classList.remove('on');
  }
  function showCard(id) {
    const d = groups.get(id).d;
    const bits = [clock(d.time), d.anchor ? `replying to “${d.anchor.slice(0, 18)}${d.anchor.length > 18 ? '…' : ''}”` : d.how, d.face ? `you looked ${en(d.face.label)}` : ''].filter(Boolean);
    document.getElementById('cardMeta').textContent = bits.join(' · ');
    document.getElementById('cardQ').textContent = QUESTIONS[hash(d.id) % QUESTIONS.length];
    card.classList.add('on');
  }

  card.querySelectorAll('button').forEach(b => b.onclick = async (ev) => {
    ev.stopPropagation();
    const id = activeId; if (!id) return;
    const g = groups.get(id), mine = chars.filter(c => c.id === id && !c.dead);
    if (b.dataset.act === 'speak') {
      const u = new SpeechSynthesisUtterance(g.d.text); u.lang = /[\u4e00-\u9fff]/.test(g.d.text) ? 'zh-CN' : 'en-US'; u.rate = .85;
      // Letters light up with the voice: up to the word the browser reports; without reports, estimate at normal pace (~66 ms per character)
      const order = [...mine].sort((a, b) => (a.i ?? 0) - (b.i ?? 0));
      let timers = [], started = false, byWord = false;
      const go = () => {
        if (started) return; started = true;
        const per = /[一-鿿]/.test(g.d.text) ? 210 : 66;
        timers = order.map((c, k) => setTimeout(() => { if (!byWord) c.flash = 1; }, k * per));
      };
      u.onstart = go;
      u.onboundary = (e) => { byWord = true; timers.forEach(clearTimeout); const end = e.charIndex + (e.charLength || 1); order.forEach(c => { if ((c.i ?? 0) < end && !c.lit) { c.flash = 1; c.lit = true; } }); };
      u.onend = () => order.forEach(c => { c.lit = false; });
      speechSynthesis.cancel(); speechSynthesis.speak(u);
      setTimeout(go, 250);            // some environments don't fire onstart
      return;
    }
    card.classList.remove('on'); g.state = 'leaving'; activeId = null;
    if (b.dataset.act === 'burn') {        // Burn: letters become embers drifting up; the draft is deleted locally and only a "let go" count is kept
      mine.forEach((c, i) => setTimeout(() => {
        c.dead = true;
        for (let k = 0; k < 6; k++) embers.push({ x: c.x + rnd(-6, 6), y: c.y + rnd(-6, 6), vx: rnd(-.4, .4), vy: rnd(-1.4, -.4), life: 1, ch: k === 0 ? c.ch : null });
      }, i * 70));
      setTimeout(async () => {
        const { drafts = [], burned = 0 } = await chrome.storage.local.get(['drafts', 'burned']);
        groups.delete(id);
        await chrome.storage.local.set({ drafts: drafts.filter(x => x.id !== id), burned: burned + 1 });
      }, mine.length * 70 + 400);
    } else {                               // Keep: letters gather into a pebble that falls
      mine.forEach(c => { c.tx = W / 2; c.ty = H * .46; });
      setTimeout(async () => {
        mine.forEach(c => c.dead = true);
        keepAt.set(id, { x: W / 2 + rnd(-8, 8), y: H * .46 });
        groups.delete(id);
        const { drafts = [] } = await chrome.storage.local.get('drafts');
        await chrome.storage.local.set({ drafts: drafts.map(x => x.id === id ? { ...x, status: 'kept' } : x) });
      }, 650);
    }
  });

  // Clear: the first click turns into "click again"; it only clears if clicked again within 3 s
  const clearBtn = document.getElementById('clearAll');
  clearBtn.onclick = async () => {
    if (!clearBtn.classList.contains('armed')) {
      clearBtn.classList.add('armed'); clearBtn.textContent = 'click again to clear all';
      setTimeout(() => { clearBtn.classList.remove('armed'); clearBtn.textContent = 'clear'; }, 3000);
      return;
    }
    clearBtn.classList.remove('armed'); clearBtn.textContent = 'clear';
    await chrome.storage.local.set({ drafts: [], burned: 0 });
  };

  // ---------- Every frame ----------
  function tick() {
    if (!running) return;
    if (grab) grab.pointA = { x: mouse.x, y: mouse.y };
    Engine.update(engine, 1000 / 60);
    ctx.clearRect(0, 0, W, H);
    const t = performance.now(), f = field();
    const sp = mouse.px > -900 ? Math.hypot(mouse.x - mouse.px, mouse.y - mouse.py) : 0;
    mouse.speed = mouse.speed * .8 + sp * .2; mouse.px = mouse.x; mouse.py = mouse.y;

    // which sentence the cursor is attending to (the current one wins over nearby crowded letters)
    if (!activeId && mouse.in && !grab) {
      const near = (c, r) => !c.dead && groups.get(c.id)?.state === 'drift' && (c.x - mouse.x) ** 2 + (c.y - mouse.y) ** 2 < r * r;
      let id = focusId && chars.some(c => c.id === focusId && near(c, 48)) ? focusId : null;
      if (!id) { let bd = 34 * 34; for (const c of chars) { if (!near(c, 34)) continue; const d = (c.x - mouse.x) ** 2 + (c.y - mouse.y) ** 2; if (d < bd) { bd = d; id = c.id; } } }
      if (id && mouse.speed < 2.2) { if (focusId !== id) { focusId = id; dwell = 0; } dwell += 1 / 60; }
      else dwell = Math.max(0, dwell - 2 / 60);
      if (dwell > 1.1) { formGroup(focusId); dwell = 0; }
    }
    if (activeId && groups.get(activeId)?.state === 'forming' && mouse.speed > 16) scatter(activeId);   // moving too fast scatters the thoughts again

    for (const c of chars) {
      if (c.dead) continue;
      if (c.tx !== null) { c.vx += (c.tx - c.x) * .07; c.vy += (c.ty - c.y) * .07; c.vx *= .78; c.vy *= .78; }
      else {
        c.ax += Math.sin(t * .0003 + c.ph) * .35; c.ay += Math.cos(t * .00027 + c.ph * 1.3) * .35;
        c.ax = Math.max(f.x0, Math.min(f.x1, c.ax)); c.ay = Math.max(f.y0, Math.min(f.y1, c.ay));
        c.vx += (c.ax - c.x) * .004 + Math.sin(t * .002 + c.ph) * .03; c.vy += (c.ay - c.y) * .004 + Math.cos(t * .0017 + c.ph) * .03;
        if (c.id === focusId && dwell > 0 && !activeId) { c.vx += (mouse.x - c.x) * .0015; c.vy += (mouse.y - c.y) * .0015; }   // letters being attended to drift closer
        if (activeId) {                                  // make room for the formed sentence and the question
          const lo = H * .36, hi = H * .8, mid = (lo + hi) / 2;
          if (c.y > lo && c.y < hi) { c.vy += c.y < mid ? -.6 : .6; c.ay = c.y < mid ? Math.min(c.ay, lo - 20) : Math.max(c.ay, hi + 10); }
        }
        c.vx *= .95; c.vy *= .95;
      }
      c.x += c.vx; c.y += c.vy;
    }
    if (activeId && groups.get(activeId)?.state === 'forming') {
      const mine = chars.filter(c => c.id === activeId && !c.dead);
      if (mine.every(c => Math.hypot(c.x - c.tx, c.y - c.ty) < 1.5)) { groups.get(activeId).state = 'formed'; showCard(activeId); }
    }

    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    for (const c of chars) {
      if (c.dead) continue;
      const g = groups.get(c.id); if (!g) continue;
      const isActive = c.id === activeId, isFocus = c.id === focusId && dwell > 0 && !activeId;
      let alpha = c.a * Math.min(1, (t - c.born) / 800), size = c.size, rot = c.rot, col = '#e9e3d7';
      if (isFocus) alpha = c.a + (1 - c.a) * Math.min(1, dwell / 1.1) * .8;
      if (isActive || g.state === 'leaving') { alpha = 1; size = 17; rot = 0; if (g.state !== 'forming') col = EMO[emoOf(g.d)].c; }
      else if (activeId) alpha *= .45;
      if (c.flash) { col = '#fff'; size += 3 * c.flash; c.flash *= .93; if (c.flash < .05) c.flash = 0; }
      ctx.save(); ctx.translate(c.x, c.y); ctx.rotate(rot);
      ctx.globalAlpha = alpha; ctx.fillStyle = col; ctx.font = `${isActive ? 500 : 300} ${size}px "Inter Tight", "Noto Sans SC", sans-serif`;
      ctx.fillText(c.ch, 0, 0); ctx.restore();
    }
    for (const e of embers) {
      e.x += e.vx + Math.sin(t * .004 + e.y) * .2; e.y += e.vy; e.vy *= .995; e.life -= .008;
      if (e.life <= 0) continue;
      ctx.globalAlpha = e.life;
      if (e.ch) { ctx.fillStyle = e.life > .6 ? '#f2994a' : '#7a4a35'; ctx.font = '300 15px "Inter Tight", "Noto Sans SC", sans-serif'; ctx.fillText(e.ch, e.x, e.y); }
      else { ctx.fillStyle = e.life > .5 ? '#f2b04a' : '#6b4c3e'; ctx.beginPath(); ctx.arc(e.x, e.y, 1.3, 0, 6.28); ctx.fill(); }
    }
    embers = embers.filter(e => e.life > 0);

    const bodies = [...pebbles.values()];
    bodies.forEach(drawPebble);
    const hover = mouse.in && Query.point(bodies, { x: mouse.x, y: mouse.y })[0];
    if (hover) {
      tip.textContent = `${hover.plugin.d.text}　${clock(hover.plugin.d.time)}`;
      tip.style.left = Math.max(8, Math.min(hover.position.x - 40, W - 240)) + 'px'; tip.style.top = (hover.position.y - 56) + 'px'; tip.style.opacity = 1;
    } else tip.style.opacity = 0;

    if (mouse.in) {                                     // cursor: a small dot + a dwell-progress ring
      ctx.globalAlpha = 1; ctx.fillStyle = '#e9e3d7';
      ctx.beginPath(); ctx.arc(mouse.x, mouse.y, 2.5, 0, 6.28); ctx.fill();
      if (dwell > 0 && !activeId) {
        ctx.strokeStyle = 'rgba(233,227,215,.7)'; ctx.lineWidth = 1.2;
        ctx.beginPath(); ctx.arc(mouse.x, mouse.y, 13, -Math.PI / 2, -Math.PI / 2 + Math.min(1, dwell / 1.1) * 6.28); ctx.stroke();
      }
    }
    ctx.globalAlpha = 1;
    requestAnimationFrame(tick);
  }

  // For screenshots / filming: form a draft right away, e.g. PRMind.form(drafts[0].id)
  self.PRMind = {
    form: (id) => { const g = groups.get(id); if (g && g.state === 'drift') formGroup(id); },
    settle: (id) => chars.filter(c => c.id === id && c.tx !== null).forEach(c => { c.x = c.tx; c.y = c.ty; c.vx = c.vy = 0; }),   // place directly
    step: (n = 240) => { for (let i = 0; i < n; i++) Engine.update(engine, 1000 / 60); },                                   // let the pebbles land
    ids: () => [...groups.keys()],
    at: (id) => { const ch = chars.find(x => x.id === id && !x.dead); return ch ? { x: ch.x, y: ch.y } : null; },   // where a draft's first letter is now
    formed: (id) => groups.get(id)?.state === 'formed',
  };

  return {
    sync,
    setActive(on) {
      if (on && !running) { running = true; resize(); document.fonts.ready.then(() => requestAnimationFrame(tick)); }
      if (!on) running = false;
    },
  };
}

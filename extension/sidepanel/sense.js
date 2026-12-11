// Sense page: camera → vladmandic/human facial expression → blended-emotion orb + page colours + 60-second emotion trail
// The camera can be turned off at any time; then nothing is analysed and drafts no longer record your expression.
import { EMO, faceSVG, glowStyle, blendParams, mixColor, applyTheme, en } from '../lib/emotions.js';

const FACE_MAP = { neutral: '平静', happy: '开心', sad: '伤心', angry: '生气', surprise: '惊讶', disgust: '厌恶', fear: '焦虑' };
const $ = (s) => document.querySelector(s);
const ranked = (w) => Object.entries(w).sort((a, b) => b[1] - a[1]);

export function initSense({ toTab, onThemeChange }) {
  const page = $('#page-sense'), video = $('#video'), mesh = $('#meshCanvas'), mx = mesh.getContext('2d');
  const btn = $('#camBtn'), tag = $('#camTag');
  let human = null, stream = null, live = false, loopTimer = 0, ribbonTimer = 0;
  let weights = {}, target = {}, realMesh = null, tone = null, themeEmo = '';
  const history = [], markers = [], seenDrafts = new Set();
  let lastPush = 0, active = false;

  // ---------- Rendering ----------
  function render() {
    const r = ranked(weights);
    const glow = $('#liveGlow'), face = $('#liveFace');
    if (!live || !r.length) {
      glow.style.cssText = glowStyle(EMO.平静.c, 9) + ';opacity:.35';
      face.innerHTML = faceSVG('平静');
      $('#nowWord').textContent = '—';
      $('#nowAlso').textContent = live ? 'no face in view' : 'camera is off';
      $('#gapline').textContent = '';
      setTheme('平静');
      return;
    }
    const [top] = r[0], second = r[1];
    glow.style.cssText = glowStyle(mixColor(weights), EMO[top].speed);
    face.innerHTML = faceSVG(blendParams(weights));
    $('#nowWord').textContent = en(top);
    $('#nowAlso').textContent = second && second[1] > .18 ? `a little ${en(second[0])} too` : '';
    setTheme(top);
    if (tone && tone.text) {
      $('#gapline').innerHTML = tone.emotion === top
        ? 'Your words and your face seem to agree.'
        : `Your words read as ${en(tone.emotion)},<br>but your face looks more <b>${en(top)}</b>.`;
    } else $('#gapline').textContent = '';
  }
  function setTheme(name) {
    if (name === themeEmo) return;
    themeEmo = name; applyTheme(page, name); onThemeChange && onThemeChange();
  }

  function frame() {
    for (const k of new Set([...Object.keys(weights), ...Object.keys(target)])) {
      weights[k] = (weights[k] || 0) + ((target[k] || 0) - (weights[k] || 0)) * .08;
      if (weights[k] < .005) delete weights[k];
    }
    if (active) {
      render();
      mx.clearRect(0, 0, mesh.width, mesh.height);
      if (live && realMesh) {
        mx.fillStyle = getComputedStyle(page).color; mx.globalAlpha = .7;
        for (const [x, y] of realMesh) mx.fillRect(x - 1.2, y - 1.2, 2.4, 2.4);
        mx.globalAlpha = 1;
      }
    }
    if (live || active) requestAnimationFrame(frame);
  }

  // ---------- 60-second trail ----------
  function drawRibbon() {
    const rb = $('#ribbon'), rc = rb.getContext('2d'), bw = rb.width / 240;
    rc.clearRect(0, 0, rb.width, rb.height);
    history.forEach((h, i) => {
      const hh = 10 + h.v * 90;
      rc.fillStyle = h.name ? EMO[h.name].c : 'rgba(128,128,128,.25)';
      rc.fillRect(i * bw, (rb.height - hh) / 2, bw + .6, hh);
    });
    rc.fillStyle = getComputedStyle(page).color;
    markers.forEach(m => { const x = m.i * bw; rc.beginPath(); rc.moveTo(x, 0); rc.lineTo(x - 6, 0); rc.lineTo(x, 10); rc.lineTo(x + 6, 0); rc.fill(); rc.fillRect(x - .75, 0, 1.5, rb.height); });
  }
  function recordRibbon() {
    const r = ranked(weights)[0];
    history.push(r ? { name: r[0], v: r[1] } : { name: null, v: .05 });
    if (history.length > 240) { history.shift(); markers.forEach(m => m.i--); }
    while (markers.length && markers[0].i < 0) markers.shift();
    drawRibbon();
    // pass the current expression to the background; it is stored with drafts
    if (r && Date.now() - lastPush > 1000) { lastPush = Date.now(); chrome.storage.session.set({ face: { label: r[0], score: +r[1].toFixed(2), t: Date.now() } }); }
  }

  // ---------- Camera on / off ----------
  async function getStream(constraints) {
    try { return await navigator.mediaDevices.getUserMedia(constraints); }
    catch (e) {
      // the side panel can't show a permission prompt: open the permission page once, then it works here
      if (e.name === 'NotAllowedError') chrome.tabs.create({ url: chrome.runtime.getURL('sidepanel/permission.html') });
      throw e;
    }
  }
  async function openCamera() {
    btn.disabled = true; tag.textContent = 'loading model…';
    try {
      if (!human) {
        const { Human } = await import('../vendor/human.esm.js');
        human = new Human({
          modelBasePath: chrome.runtime.getURL('models/'), backend: 'webgl',
          face: { enabled: true, detector: { rotation: false, maxDetected: 1 }, mesh: { enabled: true }, iris: { enabled: false },
                  description: { enabled: false }, emotion: { enabled: true }, antispoof: { enabled: false }, liveness: { enabled: false } },
          body: { enabled: false }, hand: { enabled: false }, object: { enabled: false }, gesture: { enabled: false }, segmentation: { enabled: false },
        });
        await human.load();
      }
      tag.textContent = 'opening camera…';
      stream = await getStream({ video: true });
      video.srcObject = stream; await video.play();
      live = true; btn.textContent = 'Turn camera off'; tag.textContent = 'camera · analysed on this device only';
      const loop = async () => {
        if (!live) return;
        const res = await human.detect(video), f = res.face[0];
        if (f) {
          const tgt = {};
          f.emotion.forEach(({ emotion, score }) => { const k = FACE_MAP[emotion]; if (k) tgt[k] = (tgt[k] || 0) + score; });
          target = tgt;
          const s = Math.max(mesh.width / video.videoWidth, mesh.height / video.videoHeight);
          const ox = (mesh.width - video.videoWidth * s) / 2, oy = (mesh.height - video.videoHeight * s) / 2;
          realMesh = f.mesh.map(([x, y]) => [x * s + ox, y * s + oy]);
        } else { target = {}; realMesh = null; }
        loopTimer = setTimeout(loop, 90);
      };
      loop();
      ribbonTimer = setInterval(recordRibbon, 250);
      requestAnimationFrame(frame);
    } catch (e) {
      console.warn(e);
      tag.textContent = e.name === 'NotAllowedError' ? 'No camera permission: allow it in the page that just opened' : 'Could not open the camera';
      closeCamera(true);
    } finally { btn.disabled = false; }
  }
  function closeCamera(keepTag) {
    live = false;
    clearTimeout(loopTimer); clearInterval(ribbonTimer);
    if (stream) stream.getTracks().forEach(t => t.stop());
    stream = null; video.srcObject = null;
    target = {}; weights = {}; realMesh = null;
    mx.clearRect(0, 0, mesh.width, mesh.height);
    chrome.storage.session.set({ face: null });
    btn.textContent = 'Turn camera on';
    if (!keepTag) tag.textContent = 'camera off';
    render();
  }
  btn.onclick = () => (live ? closeCamera() : openCamera());

  // ---------- Voice input (Web Speech API → text → tone) ----------
  const SR = self.SpeechRecognition || self.webkitSpeechRecognition;
  let rec = null, spoken = '';
  $('#micBtn').onclick = async () => {
    if (!SR) { $('#transcript').textContent = 'Speech recognition is not supported in this browser.'; return; }
    if (rec) { rec.stop(); return; }
    try { (await getStream({ audio: true })).getTracks().forEach(t => t.stop()); } catch { return; }
    rec = new SR(); rec.lang = navigator.language || 'en-US'; rec.interimResults = true; rec.continuous = true;
    rec.onresult = (e) => {
      spoken = Array.from(e.results).map(r => r[0].transcript).join('');
      $('#transcript').textContent = spoken; $('#fillBtn').hidden = !spoken;
    };
    rec.onend = () => {
      rec = null; $('#micBtn').textContent = 'Voice input';
      if (spoken) chrome.runtime.sendMessage({ type: 'tone', text: spoken, message: '' });
    };
    rec.start(); $('#micBtn').textContent = 'Stop';
  };
  $('#fillBtn').onclick = () => toTab({ type: 'replace', text: spoken });

  render();
  drawRibbon();

  // For filming / demos: feed recognition results directly without a camera (expression weights + mesh points); the orb, colours, trail and comparison all run the real pipeline
  self.PRSense = {
    demo() {
      if (live) return;
      live = true; btn.textContent = 'Turn camera off'; tag.textContent = 'camera · analysed on this device only';
      ribbonTimer = setInterval(recordRibbon, 250); requestAnimationFrame(frame);
    },
    set(tgt, pts) { target = tgt || {}; if (pts) realMesh = pts; },
    size: () => [mesh.width, mesh.height],
  };

  return {
    setActive(on) { active = on; if (on) requestAnimationFrame(frame); },
    camera: { open: () => { if (!live) openCamera(); }, get live() { return live; } },   // the Call page can turn on the camera too
    onTone(t) { tone = t; $('#typing2').textContent = t && t.text ? t.text : 'Nothing typed yet'; },
    // a draft saved while the camera is on → mark that moment on the trail
    onDrafts(drafts) {
      for (const d of drafts) {
        if (seenDrafts.has(d.id)) continue;
        seenDrafts.add(d.id);
        if (live && Date.now() - (d.real || d.time) < 5000) {
          markers.push({ i: history.length - 1, text: d.text });
          $('#ribNote').textContent = `▲ when you deleted “${d.text.slice(0, 18)}”, you looked ${en(d.face ? d.face.label : ranked(weights)[0]?.[0]) || '—'}`;
        }
      }
    },
  };
}

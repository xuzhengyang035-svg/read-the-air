// 通话页：不打字的时候，什么算「没说出口的话」
// - 你的声音：Web Speech API 实时转文字，找出「说到一半咽回去」「说完又收回」「改口」的话
// - 对方的声音：chrome.tabCapture 听通话网页的声音
//     · 一句一句切开，交给本机后端的 Whisper 转成文字（像语音输入），再推测情绪、给出回复建议
//     · 同时分析音量 / 语速 / 音调，和这通电话里更早的时候比
// - 沉默：对方说完，你很久没有接话
// - 你的表情：沿用感知页的摄像头
// 每个事件都存进 Unsent 草稿；挂断后生成回看（B）；通话网页底部可以显示一条提示（C）。
import { EMO, en, applyTheme, faceSVG, glowStyle } from '../lib/emotions.js';
import { lexTone, lexReading } from '../lib/lexicon.js';

const API = 'http://localhost:8765';

const TAKEBACK = ['当我没说', '不说了', '算了算了', '算了', '没事没事', '没事', '无所谓', '都行', '随便吧', '随便',
  'never mind', 'nevermind', 'forget it', 'forget about it', "it's fine", 'it is fine', 'whatever', "doesn't matter", 'no worries'];
const CORRECT = ['我的意思是', '我是说', '不是不是', 'i mean', 'no wait', 'sorry i mean', 'actually no'];
const OPENERS = ['但是', '可是', '其实', '我觉得', '我就是', '我只是', '我想说', '说实话', 'but ', 'honestly', 'actually', 'i think', 'i just', 'i feel like', 'the thing is'];
const THEM_WORD = { 生气: 'heated', 焦虑: 'tense', 伤心: 'low', 开心: 'lively', 平静: 'steady' };
const NUM = ['', 'once', 'twice', 'three times', 'four times', 'five times'];

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const mmss = (ms) => { const s = Math.max(0, Math.round(ms / 1000)); return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0'); };
const cjk = (s) => (s.match(/[一-鿿]/g) || []).length;
const words = (s) => (s.match(/[a-zA-Z']+/g) || []).length;
const meaningful = (s) => cjk(s) >= 2 || words(s) >= 2;
const median = (a) => { const b = [...a].sort((x, y) => x - y); return b.length ? b[Math.floor(b.length / 2)] : 0; };
const mean = (a) => a.reduce((x, y) => x + y, 0) / (a.length || 1);

// 在 text 里找最早出现的标记词（不分大小写）
function find(text, list, atStart = false) {
  const low = text.toLowerCase();
  let best = null;
  for (const m of list) {
    const i = low.indexOf(m);
    if (i === -1 || (atStart && i > 1)) continue;
    if (!best || i < best.i) best = { i, m };
  }
  return best;
}

// 自相关估计音高（80–400 Hz）
function pitchOf(buf, rate) {
  const minLag = Math.floor(rate / 400), maxLag = Math.floor(rate / 80);
  let best = 0, bestLag = 0, e0 = 0;
  for (let i = 0; i < buf.length; i++) e0 += buf[i] * buf[i];
  if (!e0) return null;
  for (let lag = minLag; lag <= maxLag; lag += 2) {
    let s = 0;
    for (let i = 0; i < buf.length - lag; i++) s += buf[i] * buf[i + lag];
    s /= e0;
    if (s > best) { best = s; bestLag = lag; }
  }
  return best > 0.5 ? rate / bestLag : null;
}

export function initCall({ sense, onThemeChange }) {
  const page = $('#page-call');
  const SR = self.SpeechRecognition || self.webkitSpeechRecognition;
  let lang = /^zh/i.test(navigator.language) ? 'zh-CN' : 'en-US';
  let live = false, start = 0, tabInfo = {}, timers = [];
  let ctx = null, theirAn = null, myAn = null, tabStream = null, micStream = null, rec = null;
  let said = [], interim = '', events = [], samples = [], wave = [];
  let lastAsr = 0, pendingCut = null, silence = null, theyRun = 0, lastTheyEnd = 0, lastTheyOn = 0, lastYouOn = 0;
  let them = null, themNote = '', wordsEmo = null, face = null, hint = '', hintUntil = 0, lastStrip = '', stripOn = true;
  const fbuf = new Float32Array(2048);
  const acc = { frames: 0, voiced: 0, rms: [], pitch: [], env: [] };
  let secs = [], theirFloor = 0.02, myFloor = 0.02;
  let heard = [], pendingStt = 0, reading = null, sttOk = false, sttQueue = Promise.resolve();
  const cut = { on: false, chunks: [], pre: [], quiet: 0, voiced: 0 };

  // ---------- 通话前的设置 ----------
  const setLang = () => { $('#optLang').textContent = lang === 'zh-CN' ? '中文' : 'EN'; };
  setLang();
  $('#optLang').onclick = () => { lang = lang === 'zh-CN' ? 'en-US' : 'zh-CN'; setLang(); };
  $('#callStart').onclick = () => { $('#callStart').classList.remove('go'); void $('#callStart').offsetWidth; $('#callStart').classList.add('go'); startCall(); };
  $('#callStart').addEventListener('mouseenter', () => $('#callIdle').classList.add('warm'));
  $('#callStart').addEventListener('mouseleave', () => $('#callIdle').classList.remove('warm'));
  $('#callMark').onclick = () => {
    if (!live) return;
    const b = $('#callMark'); b.classList.remove('pulse'); void b.offsetWidth; b.classList.add('pulse');
    said.push({ mark: true, t: Date.now(), face: freshFace() });
    addEvent('marked', '', '');
  };
  // 点对方之前说过的某一句：回看那一句的推测和建议
  let selIdx = null, selAt = 0;
  $('#heard').addEventListener('click', (e) => {
    const sp = e.target.closest('[data-i]'); if (!sp) return;
    const i = +sp.dataset.i;
    selIdx = selIdx === i || i === heard.length - 1 ? null : i; selAt = Date.now();
    renderHeard(); renderLive();
  });
  $('#callStop').onclick = endCall;
  $('#callAgain').onclick = () => show('idle');
  $('#faceText').addEventListener('click', (e) => { if (e.target.id === 'camLink') sense.camera.open(); });
  chrome.storage.onChanged.addListener((c, area) => { if (area === 'session' && c.face) face = c.face.newValue; });

  function show(state) {
    $('#callIdle').hidden = state !== 'idle';
    $('#callLive').hidden = state !== 'live';
    $('#callEnd').hidden = state !== 'end';
    page.dataset.state = state;
    if (state !== 'live') setThem(null);
  }
  function setThem(emo) {
    applyTheme(page, emo || '平静');
    onThemeChange && onThemeChange();
  }

  async function mic() {
    try { return await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } }); }
    catch (e) {
      if (e.name === 'NotAllowedError') chrome.tabs.create({ url: chrome.runtime.getURL('sidepanel/permission.html') });
      throw e;
    }
  }
  async function listenTab(tabId) {
    const id = await chrome.tabCapture.getMediaStreamId({ targetTabId: tabId });
    return navigator.mediaDevices.getUserMedia({ audio: { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: id } }, video: false });
  }

  async function startCall() {
    const btn = $('#callStart');
    btn.disabled = true; $('#callErr').textContent = '';
    said = []; interim = ''; events = []; samples = []; wave = []; secs = []; them = null; themNote = ''; wordsEmo = null;
    heard = []; pendingStt = 0; reading = null; cut.on = false; cut.chunks = []; cut.pre = [];
    pendingCut = null; silence = null; theyRun = 0; lastTheyEnd = 0; lastTick = 0; hint = ''; lastStrip = '';
    stripOn = $('#optStrip').checked;
    const notes = [];
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      tabInfo = tab ? { id: tab.id, url: tab.url, title: tab.title, host: (() => { try { return new URL(tab.url).host; } catch { return ''; } })() } : {};
      ctx = new AudioContext();
      micStream = await mic();
      // 分析节点接到一条静音的路径上：Chrome 只处理最终通到扬声器的节点
      const sink = ctx.createGain(); sink.gain.value = 0; sink.connect(ctx.destination);
      myAn = ctx.createAnalyser(); myAn.fftSize = 2048;
      ctx.createMediaStreamSource(micStream).connect(myAn); myAn.connect(sink);
      if ($('#optTab').checked) {
        try {
          tabStream = await listenTab(tabInfo.id);
          const src = ctx.createMediaStreamSource(tabStream);
          src.connect(ctx.destination);                 // 录下网页声音会让网页静音，所以再放出来
          theirAn = ctx.createAnalyser(); theirAn.fftSize = 2048; src.connect(theirAn); theirAn.connect(sink);
          // 把对方的声音一段一段取出来，交给后端转文字
          const proc = ctx.createScriptProcessor(4096, 1, 1), mute = ctx.createGain();
          mute.gain.value = 0; src.connect(proc); proc.connect(mute); mute.connect(ctx.destination);
          proc.onaudioprocess = (e) => onPcm(e.inputBuffer.getChannelData(0));
          try {
            const h = await (await fetch(API + '/health', { signal: AbortSignal.timeout(2000) })).json();
            sttOk = h.stt === 'ready' || h.stt === 'loading';
            if (h.stt === 'loading') notes.push('The speech model is still loading; their words will appear in a moment.');
            if (!sttOk) notes.push('Speech recognition is off in the backend, so only their tone of voice is read.');
          } catch { sttOk = false; notes.push('Start the backend to see what they say. For now only their tone of voice is read.'); }
        } catch (e) {
          console.warn(e);
          notes.push(/invoked|activeTab/i.test(e.message) ? 'Couldn’t listen to this tab: click the Read the Air icon in the toolbar while on the call tab, then press Start again.'
            : /chrome pages|cannot be captured/i.test(e.message) ? 'This page can’t be listened to. Open the call in a normal web page.'
            : 'Couldn’t listen to this tab (' + e.message + '), so their voice won’t be read.');
        }
      }
      if ($('#optCam').checked && !sense.camera.live) sense.camera.open();
      if (SR) startRec(); else notes.push('Speech recognition isn’t available in this browser.');
    } catch (e) {
      console.warn(e);
      $('#callErr').textContent = e.name === 'NotAllowedError' ? 'No microphone permission: allow it in the page that just opened, then press Start again.' : 'Couldn’t start: ' + e.message;
      stopAudio(); btn.disabled = false;
      return;
    }
    btn.disabled = false;
    live = true; start = Date.now();
    $('#callNote').textContent = notes.join(' ');
    show('live');
    timers.push(setInterval(tick, 50), setInterval(perSecond, 1000), setInterval(() => samples.push({ at: Date.now() - start, emo: currentEmo(), me: freshFace()?.label || null }), 2000));
    render();
  }

  function stopAudio() {
    try { rec && rec.abort(); } catch {}
    rec = null;
    [micStream, tabStream].forEach(s => s && s.getTracks().forEach(t => t.stop()));
    micStream = tabStream = null; theirAn = myAn = null;
    if (ctx) ctx.close().catch(() => {});
    ctx = null;
  }

  function endCall() {
    if (!live) return;
    if (silence) endSilence();
    if (pendingCut) confirmCut();
    live = false;
    timers.forEach(clearInterval); timers = [];
    stopAudio();
    chrome.runtime.sendMessage({ type: 'toTab', payload: { type: 'callStrip', hide: true } }).catch(() => {});
    renderEnd(Date.now() - start);
    show('end');
  }

  // ---------- 你的话 ----------
  function startRec() {
    rec = new SR(); rec.lang = lang; rec.continuous = true; rec.interimResults = true;
    rec.onresult = (e) => {
      lastAsr = Date.now();
      let txt = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i];
        if (r.isFinal) onFinal(r[0].transcript); else txt += r[0].transcript;
      }
      interim = txt;
      renderStream();
    };
    rec.onerror = (e) => {
      if (e.error === 'network') $('#callNote').textContent = 'Speech recognition needs an internet connection.';
      if (e.error === 'not-allowed') $('#callNote').textContent = 'Speech recognition was blocked: check microphone permission.';
    };
    rec.onend = () => { if (live && rec) setTimeout(() => { if (live) { try { rec.start(); } catch {} } }, 250); };
    rec.start();
  }

  // 你说完的一句话
  function onFinal(seg) {
    seg = seg.trim(); interim = '';
    if (!seg || heard.some(h => Date.now() - h.t < 20000 && isEcho(seg, h.text))) return;
    const now = Date.now(), prev = [...said].reverse().find(x => x.text || x.del);
    // 刚才那句看起来没说完，你又接着说了：不算咽回去
    if (pendingCut && !find(seg, TAKEBACK, true)) pendingCut = null;
    // 1) 同一句里：前半句，然后「算了 / 没事 / 我是说…」
    for (const [list, how] of [[TAKEBACK, 'taken back'], [CORRECT, 'rephrased']]) {
      const hit = find(seg, list);
      if (hit && hit.i > 0 && meaningful(seg.slice(0, hit.i))) {
        const before = seg.slice(0, hit.i).replace(/[，,。.、\s]+$/, ''), after = seg.slice(hit.i).trim();
        said.push({ del: before, t: now, face: freshFace() }, { text: after, t: now });
        addEvent(how, before, after);
        return afterFinal(after);
      }
    }
    // 2) 这一句以「算了 / never mind」开头：上一句被收回
    if (find(seg, TAKEBACK, true) && prev && prev.text && now - prev.t < 5000 && meaningful(prev.text)) {
      if (pendingCut && pendingCut.item === prev) pendingCut = null;
      prev.del = prev.text; delete prev.text; prev.face = freshFace();
      said.push({ text: seg, t: now });
      addEvent('taken back', prev.del, seg);
      return afterFinal(seg);
    }
    const item = { text: seg, t: now };
    said.push(item);
    // 3) 最后一小段是「但是 / 其实 / honestly I think…」开了个头：如果接下来没再说，就算说到一半咽回去
    const low = seg.toLowerCase();
    let j = -1, restFrom = -1;
    for (const o of OPENERS) { const k = low.lastIndexOf(o); if (k > j) { j = k; restFrom = k + o.length; } }
    // 连在一起的开头词一起算（but honestly I think …）
    for (let moved = true; j > 0 && moved;) {
      moved = false;
      for (const o of OPENERS) {
        const k = low.lastIndexOf(o, j - 1);
        if (k >= 0 && k < j && k + o.trimEnd().length >= j - 1) { j = k; moved = true; break; }
      }
    }
    // 句子已经用 ? ! . 收尾，或者 actually / honestly 夹在句子中间当副词（you actually did）：话是说完了的
    const adverb = j > 0 && /^(actually|honestly)/.test(low.slice(j)) && /[a-z]\s*$/.test(low.slice(0, j));
    if (j >= 0 && !/[?？!！.。]\s*$/.test(seg) && !adverb) {
      const rest = seg.slice(restFrom);          // 最后一个开头词后面，只说了一两个字
      if (cjk(rest) <= 2 && words(rest) <= 2 && (j > 0 || meaningful(seg))) pendingCut = { item, clause: seg.slice(j).trim(), t: now };
    }
    afterFinal(seg);
  }
  // 嘴上听起来平静，脸上却是焦虑 / 伤心 / 生气：这句话背后没说出口的感受，也记下来
  const CALM = ['平静', '开心'];
  function checkMasked() {
    const f = freshFace(), item = [...said].reverse().find(x => x.text);
    if (!f || !item || item.masked || !EMO[f.label] || CALM.includes(f.label) || !CALM.includes(wordsEmo)) return;
    if (Date.now() - item.t > 6000) return;
    item.masked = true; item.face = f;
    addEvent('masked', item.text, '', { words: wordsEmo });
  }
  function confirmCut() {
    const { item, clause } = pendingCut; pendingCut = null;
    if (!item.text || !item.text.endsWith(clause)) return;
    const head = item.text.slice(0, item.text.length - clause.length).trim();
    const k = said.indexOf(item);
    said.splice(k, 1, ...(head ? [{ text: head, t: item.t }] : []), { del: clause, t: item.t, cut: true, face: freshFace() });
    addEvent('cut off', clause, '');
  }
  // 只分析刚说完的这一句（同一句里收回的部分不算进语气）
  async function afterFinal() {
    const last = [...said].reverse().find(x => x.text || x.del);
    if (!last) return;
    const utt = said.filter(x => x.t === last.t), faceNow = freshFace();
    const recent = utt.filter(x => x.text).map(x => x.text).join(' ');
    utt.forEach(x => { x.faceAt = faceNow; });
    if (!recent) { renderStream(); return; }
    let r = null;
    try {
      const res = await fetch('http://localhost:8765/tone', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: recent, message: '' }), signal: AbortSignal.timeout(4000) });
      if (res.ok) r = await res.json();
    } catch {}
    if (!r) r = await lexTone(recent);
    wordsEmo = EMO[r.emotion] ? r.emotion : '平静';
    utt.forEach(x => { x.tone = wordsEmo; });
    checkMasked();
    renderStream();
  }

  // ---------- 事件 → Unsent 草稿 ----------
  const freshFace = () => (face && Date.now() - face.t < 4000 ? face : null);
  async function addEvent(how, text, after, extra = {}) {
    const last = [...heard].reverse().find(h => h.t <= (extra.at != null ? start + extra.at : Date.now()) + 1500);
    const ev = { t: Date.now(), at: Date.now() - start, how, text, after, face: freshFace(), them: currentEmo(), anchor: last ? last.text : '', ...extra };
    events.push(ev);
    if (how !== 'silence' && how !== 'marked' && how !== 'masked') {
      const n = events.filter(e => !['silence', 'marked', 'masked'].includes(e.how) && ev.t - e.t < 180000).length;
      if (n >= 2) setHint(`You’ve stopped yourself ${NUM[Math.min(n, 5)]}. Take a breath, there’s no rush.`);
    }
    const label = how === 'masked' ? `sounded ${en(ev.words || "平静")} · face looked ${ev.face ? en(ev.face.label) : ''}` : how === 'marked' ? `a moment you marked${ev.anchor ? ` · after “${ev.anchor.slice(0, 24)}${ev.anchor.length > 24 ? '…' : ''}”` : ''}` : how === 'silence' ? `silence · ${ev.sec} s after ${ev.anchor ? `“${ev.anchor.slice(0, 24)}${ev.anchor.length > 24 ? '…' : ''}”` : 'they spoke'}`
      : after ? `${how} → “${after.slice(0, 22)}${after.length > 22 ? '…' : ''}”` : how;
    const emo = how === 'masked' && ev.face ? ev.face.label : how === 'silence' || how === 'marked' ? (ev.them || '平静') : (await lexTone(text)).emotion;   // 记下的是脸上的情绪
    const { drafts = [] } = await chrome.storage.local.get('drafts');
    ev.draftId = crypto.randomUUID();
    drafts.push({
      id: ev.draftId, text: how === 'silence' || how === 'marked' ? '……' : text, how: label, time: ev.t,
      url: tabInfo.url || '', host: tabInfo.host || '', title: tabInfo.title || '', anchor: how === 'silence' ? '' : ev.anchor,
      emo, face: ev.face, status: 'open', source: 'call',
    });
    await chrome.storage.local.set({ drafts });
    renderStream();
  }
  function setHint(t, ms = 20000) { hint = t; hintUntil = Date.now() + ms; }

  // ---------- 声音分析（每 50 ms） ----------
  function level(an) {
    an.getFloatTimeDomainData(fbuf);
    let s = 0;
    for (let i = 0; i < fbuf.length; i++) s += fbuf[i] * fbuf[i];
    return Math.sqrt(s / fbuf.length);
  }
  let lastTick = 0;
  function tick() {
    const now = Date.now(), dt = lastTick ? Math.min(1500, now - lastTick) : 50;   // 后台时定时器会变慢：按真实经过的时间算
    lastTick = now;
    if (myAn) {
      const r = level(myAn);
      myFloor = r < myFloor ? r : myFloor + (r - myFloor) * 0.0005;
      if (r > Math.max(0.012, myFloor * 3)) lastYouOn = now;
    }
    if (theirAn) {
      const r = level(theirAn);
      theirFloor = r < theirFloor ? r : theirFloor + (r - theirFloor) * 0.0005;
      const voiced = r > Math.max(0.008, theirFloor * 3);
      acc.frames++; acc.env.push(voiced ? r : 0);
      if (voiced) {
        acc.voiced++; acc.rms.push(r); lastTheyOn = now;
        if (acc.frames % 2 === 0) { const p = pitchOf(fbuf, ctx.sampleRate); if (p) acc.pitch.push(p); }
      }
      if (acc.frames % 2 === 0) { wave.push(r); if (wave.length > 48) wave.shift(); }
    }
    const youOn = now - lastYouOn < 400 || now - lastAsr < 700, theyOn = now - lastTheyOn < 400;
    // 沉默：对方说了一阵，停下来以后，你超过 6 秒没有接话
    if (theyOn) { theyRun += dt; lastTheyEnd = now; }
    if (youOn) theyRun = 0;
    if (silence && (theyOn || youOn)) endSilence();
    else if (!silence && theirAn && !theyOn && !youOn && theyRun >= 1500 && now - lastTheyEnd > 6000) {
      silence = { start: lastTheyEnd, item: { gap: true, t: now } };
      said.push(silence.item);
    }
    if (silence && now - silence.start > 10000 && hint.indexOf('moment') === -1) setHint('It’s okay to take a moment.', 8000);
    // 开了头的半句话：3.5 秒内没再说，就算咽回去了
    if (pendingCut && now - pendingCut.t > 3500 && !youOn) confirmCut();
    renderLive();
  }
  function endSilence() {
    const sec = Math.round((Date.now() - silence.start) / 1000);
    silence.item.sec = sec;
    addEvent('silence', '', '', { sec, at: silence.start - start });
    silence = null; theyRun = 0;
  }

  // 每秒：汇总对方这一秒的声音，和这通电话里更早的时候比
  function perSecond() {
    if (theirAn && acc.frames) {
      const vf = acc.voiced / acc.frames;
      if (vf > 0.3) {
        let peaks = 0, last = -9;
        for (let i = 1; i < acc.env.length - 1; i++) {
          const v = acc.env[i];
          if (v && v > acc.env[i - 1] && v >= acc.env[i + 1] && i - last >= 3) { peaks++; last = i; }
        }
        secs.push({ t: Date.now(), rms: mean(acc.rms), pitch: acc.pitch.length ? median(acc.pitch) : null, rate: peaks / (acc.voiced * 0.05) });
      }
      acc.frames = acc.voiced = 0; acc.rms = []; acc.pitch = []; acc.env = [];
      classify();
    }
    sendStrip();
  }
  function classify() {
    const recent = secs.filter(s => Date.now() - s.t < 8000).slice(-4);
    if (secs.length < 8 || recent.length < 2) return;
    const base = secs.length > 12 ? secs.slice(0, -4) : secs;
    const ratio = (k) => {
      const b = median(base.map(s => s[k]).filter(Boolean)), c = mean(recent.map(s => s[k]).filter(Boolean));
      return b && c ? c / b : 1;
    };
    const loud = ratio('rms'), fast = ratio('rate'), high = ratio('pitch');
    let emo = '平静';
    if (loud > 1.35 && (fast > 1.12 || high > 1.1)) emo = '生气';
    else if (fast > 1.15 || (high > 1.12 && loud >= 0.9)) emo = '焦虑';
    else if (loud < 0.75 && fast < 0.95) emo = '伤心';
    else if (high > 1.08 && loud > 1.1) emo = '开心';
    const parts = [];
    if (fast > 1.12) parts.push('faster'); else if (fast < 0.88) parts.push('slower');
    if (loud > 1.25) parts.push('louder'); else if (loud < 0.8) parts.push('quieter');
    if (high > 1.1) parts.push('higher'); else if (high < 0.9) parts.push('lower');
    themNote = parts.length ? `speaking ${parts.join(' and ')} than earlier in the call` : 'sounding about the same as earlier';
    if (!them || them.emo !== emo) { them = { emo, word: THEM_WORD[emo] }; if (!freshReading()) setThem(emo); }
  }

  // ---------- 对方说了什么 ----------
  // 每块约 85 ms：有声音就开始收，安静 0.8 秒（或超过 12 秒）就算一句
  function onPcm(x) {
    if (!live || !sttOk) return;
    const d = new Float32Array(x);
    let e = 0;
    for (let i = 0; i < d.length; i++) e += d[i] * d[i];
    const voiced = Math.sqrt(e / d.length) > Math.max(0.008, theirFloor * 3), sec = d.length / ctx.sampleRate;
    if (!cut.on) {
      cut.pre.push(d); if (cut.pre.length > 4) cut.pre.shift();
      if (!voiced) return;
      cut.on = true; cut.chunks = cut.pre; cut.pre = []; cut.quiet = 0; cut.voiced = 0;
    } else cut.chunks.push(d);
    if (voiced) { cut.voiced += sec; cut.quiet = 0; } else cut.quiet += sec;
    const len = cut.chunks.length * sec;
    if (cut.quiet > 0.8 || len > 12) {
      const chunks = cut.chunks; cut.on = false; cut.chunks = [];
      if (cut.voiced > 0.4) sendSpeech(chunks, Date.now() - len * 1000);
    }
  }
  function sendSpeech(chunks, t0) {
    const rate = ctx.sampleRate, n = chunks.reduce((a, c) => a + c.length, 0), all = new Float32Array(n);
    let o = 0; for (const c of chunks) { all.set(c, o); o += c.length; }
    const r = rate / 16000, out = new Float32Array(Math.floor(n / r));     // 降到 16 kHz（取平均，顺便去掉高频）
    for (let i = 0; i < out.length; i++) {
      const a = Math.floor(i * r), b = Math.min(n, Math.floor((i + 1) * r));
      let sum = 0; for (let k = a; k < b; k++) sum += all[k];
      out[i] = sum / Math.max(1, b - a);
    }
    pendingStt++; renderHeard();
    sttQueue = sttQueue.then(async () => {
      try {
        const res = await fetch(`${API}/transcribe?lang=${lang.slice(0, 2)}`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: out.buffer, signal: AbortSignal.timeout(40000) });
        const { text } = await res.json();
        if (text && live) onHeard(text, t0);
      } catch (e) { console.warn(e); }
      pendingStt--; renderHeard();
    });
  }
  async function onHeard(text, t) {
    const h = { text, t, at: t - start };
    heard.push(h); selIdx = null;
    // 没戴耳机时，你的麦克风可能也听到了这句：把它从「你说的话」里去掉
    for (let i = said.length - 1; i >= 0; i--) {
      const x = said[i];
      if (x.t && Math.abs(x.t - Date.now()) < 25000 && isEcho(x.text || x.del || '', text)) said.splice(i, 1);
    }
    for (const ev of events.filter(ev => ev.text && Date.now() - ev.t < 25000 && isEcho(ev.text, text))) dropEvent(ev);
    renderHeard(); renderStream();
    const context = [...heard.map(x => ({ t: x.t, s: 'B: ' + x.text })), ...said.filter(x => x.text).map(x => ({ t: x.t, s: 'A: ' + x.text }))]
      .sort((a, b) => a.t - b.t).slice(-10).map(x => x.s).join('\n');
    let r = null;
    try {
      const res = await fetch(API + '/analyze', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ message: text, context: '（语音通话转写）\n' + context }), signal: AbortSignal.timeout(20000) });
      if (res.ok) r = await res.json();
    } catch {}
    if (!r) r = await lexReading(text);
    if (heard[heard.length - 1] !== h) return;          // 已经有更新的一句
    reading = { ...r, emotion: EMO[r.emotion] ? r.emotion : '平静', t: Date.now(), text };
    h.reading = reading;
    setThem(reading.emotion);
    renderHeard();
  }
  async function dropEvent(ev) {
    events.splice(events.indexOf(ev), 1);
    if (!ev.draftId) return;
    const { drafts = [] } = await chrome.storage.local.get('drafts');
    await chrome.storage.local.set({ drafts: drafts.filter(d => d.id !== ev.draftId) });
  }
  const shown = () => (selIdx != null && heard[selIdx] && heard[selIdx].reading) || null;      // 正在回看的那一句
  const freshReading = () => shown() || (reading && Date.now() - reading.t < 180000 ? reading : null);
  const currentEmo = () => (freshReading() ? reading.emotion : them ? them.emo : null);
  function themWord() { const r = freshReading(); return r ? (r.guess || en(r.emotion)) : them ? them.word : ''; }
  // 两句话是不是同一句（比较两字组合的重合度）
  function isEcho(a, b) {
    const norm = (s) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
    const x = norm(a), y = norm(b);
    if (x.length < 3 || y.length < 3) return false;
    let hit = 0, n = 0;
    for (let i = 0; i < x.length - 1; i++) { n++; if (y.includes(x.slice(i, i + 2))) hit++; }
    return hit / n > 0.6;
  }

  function renderHeard() {
    if (selIdx != null && Date.now() - selAt > 20000) selIdx = null;        // 20 秒后回到最新一句
    const from = Math.max(0, heard.length - 3), last = heard.slice(from);
    $('#heard').innerHTML = (last.length ? last.map((h, k) => { const i = from + k, cur = selIdx != null ? i === selIdx : i === heard.length - 1; return `<span data-i="${i}" class="${cur ? (selIdx != null ? 'sel' : '') : 'prev'}">${esc(h.text)}</span>`; }).join(' ') : '')
      + (pendingStt ? ' <span class="now">…</span>' : '')
      || `<span class="now">${sttOk ? 'Waiting for them to speak…' : theirAn ? 'Their words aren’t being transcribed.' : 'Not listening to this tab.'}</span>`;
    const r = freshReading();
    $('#callTags').innerHTML = r ? (r.tags || []).map(t => `<span>${esc(t)}</span>`).join('') : '';
    const sugg = r ? (r.suggestions || []).slice(0, 3) : [];
    $('#couldSay').hidden = !sugg.length;
    $('#couldSayList').innerHTML = sugg.map(x => `<p>${esc(typeof x === 'string' ? x : x.text)}</p>`).join('');
  }

  // ---------- 画面 ----------
  function renderStream() {
    // 只显示刚说完的这一句（连同这一句里收回的部分），以及它后面的沉默 / Mark；之前的话都在回看页里
    const one = (x) => x.gap ? `<span class="gap" title="${x.sec ? x.sec + ' s' : ''}"></span>`
      : x.mark ? '<span class="markTick"></span>'
      : x.masked ? `<span class="masked" data-tip="${mmss(x.t - start)} · you looked ${en(x.face.label)}">${esc(x.text)}</span>` : x.del ? `<del data-tip="${mmss(x.t - start)}${x.face ? ' · you looked ' + en(x.face.label) : ''}">${esc(x.del)}</del>` : esc(x.text);
    const li = said.findLastIndex(x => x.text || x.del);
    const cur = li >= 0 ? said.filter(x => x.t === said[li].t && (x.text || x.del)) : [];
    const tail = said.slice(li + 1).filter(x => x.gap || x.mark);
    $('#stream').innerHTML = interim ? `<span class="now">${esc(interim)}</span>` : ([...cur, ...tail].map(one).join(' ') || '<span class="now">Listening…</span>');
    // 这一句的分析：听起来像什么 + 说的时候脸上是什么
    const tone = cur.find(x => x.tone)?.tone, fl = (cur.find(x => x.face)?.face || cur.find(x => x.faceAt)?.faceAt)?.label;
    const dot = (k) => `<i style="background:${EMO[k].c}"></i>`;
    $('#saidRead').innerHTML = interim || !tone ? '' : `sounds ${dot(tone)}<b>${en(tone)}</b>`
      + (fl && EMO[fl] ? `<span class="sep">·</span>your face ${dot(fl)}<b>${en(fl)}</b>${fl !== tone && !CALM.includes(fl) ? '<span class="diff">they don’t match</span>' : ''}` : '');
    const f = freshFace();
    if (f) {
      const fe = EMO[f.label] ? f.label : '平静';
      $('#faceOrb').innerHTML = `<div class="orb"><div class="glow" style="${glowStyle(EMO[fe].c, EMO[fe].speed)}"></div>${faceSVG(fe)}</div>`;
      $('#faceText').innerHTML = `Your face looks <b>${en(fe)}</b><br><span>${wordsEmo ? (wordsEmo === fe ? 'your words and face agree' : `your words sound ${en(wordsEmo)}`) : ''}</span>`;
    } else {
      $('#faceOrb').innerHTML = '';
      $('#faceText').innerHTML = `<span>${wordsEmo ? `Your words sound ${en(wordsEmo)}` : 'Your face isn’t being read.'}</span>${sense.camera.live ? '' : ' <button class="link" id="camLink">Turn camera on</button>'}`;
    }
  }
  let lastFaceT = 0;
  function renderLive() {
    const now = Date.now();
    $('#callTimer').textContent = mmss(now - start);
    const bars = $('#wave');
    if (theirAn) {
      const max = Math.max(0.05, ...wave);
      bars.innerHTML = wave.map(v => `<s style="height:${Math.max(2, (v / max) * 28)}px"></s>`).join('');
    }
    const r = freshReading();
    $('#themWord').textContent = !theirAn ? '—' : themWord() || 'listening…';
    $('#themNote').textContent = !theirAn ? 'not listening to this tab' : r ? (r.also || '') : them ? themNote : 'needs a few seconds of their voice';
    $('#voiceNote').textContent = r && them ? 'their voice: ' + themNote.replace(/ than earlier in the call$/, '') : '';
    $('#callHint').textContent = now < hintUntil ? hint : '';
    if (face && face.t !== lastFaceT) { lastFaceT = face.t; renderStream(); }
  }
  function render() { renderStream(); renderLive(); renderHeard(); }

  // C：通话网页底部的提示条
  function sendStrip() {
    if (!live || !stripOn) return;
    const now = Date.now(), ev = events[events.length - 1], f = freshFace();
    let line = '';
    if (silence) line = `${Math.round((now - silence.start) / 1000)} s of silence.`;
    else if (ev && now - ev.t < 12000) {
      line = ev.how === 'taken back' ? `You just took back “${ev.text.slice(0, 24)}”.`
        : ev.how === 'rephrased' ? `You rephrased “${ev.text.slice(0, 24)}”.`
        : ev.how === 'cut off' ? 'You stopped yourself mid-sentence.' : ev.how === 'marked' ? 'Marked.'
        : ev.how === 'masked' ? `You sounded ${en(ev.words || '平静')}, but your face looked ${ev.face ? en(ev.face.label) : ''}.` : '';
    } else if (heard.length && now - heard[heard.length - 1].t < 15000) line = `“${heard[heard.length - 1].text.slice(0, 40)}”`;
    else if (f && wordsEmo && f.label !== wordsEmo) line = `Your face looks ${en(f.label)}, your words sound ${en(wordsEmo)}.`;
    const payload = { type: 'callStrip', word: theirAn ? (themWord() || '') : '', color: EMO[currentEmo() || '平静'].c, line };
    const key = JSON.stringify(payload);
    if (key === lastStrip) return;
    lastStrip = key;
    chrome.runtime.sendMessage({ type: 'toTab', payload }).catch(() => {});
  }

  // B：挂断以后
  function renderEnd(dur) {
    const n = events.length;
    events.sort((a, b) => a.at - b.at);
    let lastLabel = -1;
    $('#endMeta').textContent = `CALL ENDED · ${Math.max(1, Math.round(dur / 60000))} MIN`;
    $('#endTitle').textContent = n === 0 ? 'Nothing held back this time' : n === 1 ? '1 thing almost said' : `${n} things almost said`;
    const segs = samples.length ? samples : [{ at: 0, emo: null }];
    // 你的脸：一整通电话里最多的那种不平静的表情
    const mine = segs.map(s => s.me).filter(Boolean), cnt = {};
    mine.forEach(l => { if (!CALM.includes(l)) cnt[l] = (cnt[l] || 0) + 1; });
    const top = Object.keys(cnt).sort((a, b) => cnt[b] - cnt[a])[0], share = top ? cnt[top] / mine.length : 0;
    const calmWords = !events.some(e => e.how !== 'masked' && e.how !== 'silence' && e.how !== 'marked') || events.some(e => e.how === 'masked');
    $('#endSub').textContent = !mine.length ? '' : !top ? 'Your face stayed calm through the call.'
      : `${calmWords ? 'Your words stayed calm. ' : ''}Your face looked ${en(top)} ${share > .5 ? 'for most of the call' : share > .25 ? 'for a good part of the call' : 'at times'}.`;
    const row = (key, cls) => `<div class="bar ${cls}">${segs.map(s => `<span style="flex:1;background:${s[key] ? EMO[s[key]].c : 'rgba(128,128,128,.18)'}"></span>`).join('')}</div>`;
    $('#endTl').innerHTML = row('emo', 'them') + (mine.length ? row('me', 'you') + '<p class="key mono"><b>they</b> sounded · <b>you</b> looked</p>' : '')
      + events.map(e => {
        const x = Math.min(99, (e.at / dur) * 100), label = lastLabel < 0 || x - lastLabel > 14;   // 太挤的时间标签不显示
        if (label) lastLabel = x;
        return `<div class="mk${e.how === 'silence' ? '' : ' r'}" data-k="${events.indexOf(e)}" style="left:${x}%" data-t="${label ? mmss(e.at) : ''}"></div>`;
      }).join('');
    $('#endList').innerHTML = events.map(e => {
      const meta = [mmss(e.at), e.how === 'silence' ? `${e.sec} s silence` : e.how === 'marked' ? 'marked' : e.how === 'masked' ? `you sounded ${en(e.words || '平静')}` : e.how, e.face ? `you looked ${en(e.face.label)}` : '', e.them && e.them !== '平静' ? `they sounded ${(THEM_WORD[e.them] || en(e.them))}` : ''].filter(Boolean).join(' · ');
      const body = e.how === 'masked' ? `“${esc(e.text)}”` : e.how === 'silence' || e.how === 'marked' ? '<span class="sil"></span>' : `<del>${esc(e.text)}</del>${e.after ? ` → “${esc(e.after)}”` : ''}`;
      const ctxLine = e.anchor ? `<p class="ctx">they said “${esc(e.anchor)}”</p>` : '';
      return `<div class="item" data-k="${events.indexOf(e)}"><button class="link letgo">let go</button><span class="m mono">${esc(meta)}</span>${ctxLine}<p>${body}</p></div>`;
    }).join('');
    linkEnd();
    $('#endFoot').hidden = n === 0;
  }

  // 回看：点时间轴上的刻度 ↔ 高亮下面那一条；let go = 从 Unsent 里放下
  function linkEnd() {
    const on = (k, scroll) => {
      document.querySelectorAll('#callEnd [data-k]').forEach(el => el.classList.toggle('on', el.dataset.k === String(k)));
      if (scroll) document.querySelector(`#endList .item[data-k="${k}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    };
    document.querySelectorAll('#endTl .mk').forEach(m => { m.onmouseenter = () => on(m.dataset.k); m.onclick = () => on(m.dataset.k, true); });
    document.querySelectorAll('#endList .item').forEach(it => {
      it.onmouseenter = () => on(it.dataset.k);
      it.querySelector('.letgo').onclick = async () => {
        const ev = events[+it.dataset.k];
        if (it.classList.contains('gone') || !ev) return;
        it.classList.add('gone'); it.querySelector('.letgo').textContent = 'let go ✓';
        const { drafts = [], burned = 0 } = await chrome.storage.local.get(['drafts', 'burned']);
        await chrome.storage.local.set({ drafts: drafts.filter(d => d.id !== ev.draftId), burned: burned + 1 });
      };
    });
    $('#callEnd').onmouseleave = () => on(-1);
  }

  show('idle');
  // 调试 / 拍摄用：在控制台里模拟你说的话，例如 PRCall.say('我其实不想去 算了 都行')
  self.PRCall = { say: (t) => { if (live) { lastAsr = Date.now(); onFinal(t); } }, hear: (t) => { if (live) onHeard(t, Date.now()); }, end: endCall, get live() { return live; }, get events() { return events; }, get heard() { return heard; }, get debug() { return { theyRun, sinceThey: Date.now() - lastTheyOn, sinceYou: Date.now() - lastYouOn, sinceAsr: Date.now() - lastAsr, theirFloor, myFloor, silence: !!silence }; } };
  return {};
}

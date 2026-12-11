import { EMO, orbHTML, applyTheme, en } from '../lib/emotions.js';
import { initMind } from './mind.js';
import { initSense } from './sense.js';
import { initCall } from './call.js';

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const toTab = (payload) => chrome.runtime.sendMessage({ type: 'toTab', payload });

let page = 'read';
const mind = initMind();
const sense = initSense({ toTab, onThemeChange: () => setNavInk() });
initCall({ sense, onThemeChange: () => setNavInk() });

// ---------- Page switching ----------
function setNavInk() {
  const ink = page === 'mind' ? '#e9e3d7' : getComputedStyle($('#page-' + page)).getPropertyValue('--topInk').trim();
  $('#nav').style.setProperty('--navInk', ink || '#22262a');
}
document.querySelectorAll('#nav button').forEach(b => b.onclick = () => {
  page = b.dataset.page;
  document.querySelectorAll('#nav button').forEach(x => x.classList.toggle('on', x === b));
  document.querySelectorAll('.page').forEach(p => p.classList.toggle('on', p.id === 'page-' + page));
  mind.setActive(page === 'mind');
  sense.setActive(page === 'sense');
  setNavInk();
});

// ---------- Read page ----------
function showAnalysis(a) {
  const el = $('#page-read');
  if (!a) return;
  $('#said').textContent = a.message;
  if (a.pending) {
    $('#guessBox').hidden = false; $('#guess').textContent = '…'; $('#also').textContent = 'reading the message';
    $('#tags').innerHTML = '';
    return;
  }
  const emo = EMO[a.emotion] ? a.emotion : '平静';
  applyTheme(el, emo); setNavInk();
  $('#theyOrb').innerHTML = orbHTML(emo);
  $('#guessBox').hidden = false;
  $('#guess').textContent = a.guess || en(emo);
  $('#also').textContent = a.also || '';
  $('#tags').innerHTML = (a.tags || []).map(t => `<span>${esc(t)}</span>`).join('');
  $('#suggestions').innerHTML = '';
  (a.suggestions || []).forEach(s => {
    const b = document.createElement('button');
    b.className = 'sugg'; b.textContent = typeof s === 'string' ? s : s.text;
    b.onclick = () => toTab({ type: 'replace', text: b.textContent });
    $('#suggestions').appendChild(b);
  });
  if (a.engine) { $('#engine').textContent = a.engine; }
}
function showTone(t) {
  $('#typing').textContent = t && t.text ? t.text : 'Start typing in the chat box to see how your words might read.';
  $('#toneWord').textContent = t && t.text ? en(t.emotion) : '';
  $('#toneNote').textContent = t && t.note && !/natural|自然/i.test(t.note) ? t.note : '';
  sense.onTone(t);
}

// the middle line: words just deleted on this page
async function showLine(drafts) {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const here = drafts.filter(d => tab && d.url === tab.url).slice(-6).map(d => `<s>${esc(d.text)}</s>`);
  const items = here.length ? here : ['<span class="empty">what you delete here will drift along this line</span>'];
  $('#lineDrafts').innerHTML = [...items, ...items].join('');   // repeat once so the loop scrolls seamlessly
}

// ---------- Data sync ----------
async function loadDrafts() {
  const { drafts = [], burned = 0 } = await chrome.storage.local.get(['drafts', 'burned']);
  const open = drafts.filter(d => d.status !== 'kept').length;
  $('#openCount').textContent = open || '';
  $('#burned').textContent = `let go ${burned}`;
  showLine(drafts);
  mind.sync(drafts);
  sense.onDrafts(drafts);
}
chrome.storage.session.get(['analysis', 'tone']).then(({ analysis, tone }) => { showAnalysis(analysis); showTone(tone); });
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'session' && changes.analysis) showAnalysis(changes.analysis.newValue);
  if (area === 'session' && changes.tone) showTone(changes.tone.newValue);
  if (area === 'local' && (changes.drafts || changes.burned)) loadDrafts();
});
chrome.tabs.onActivated.addListener(loadDrafts);
// engine shown top right: claude if the backend has Claude, otherwise the built-in local model (local)
fetch('http://localhost:8765/health').then(r => r.json())
  .then(h => { $('#engine').textContent = h.engine === 'claude' ? 'claude' : 'local'; })
  .catch(() => { $('#engine').textContent = 'local'; $('#engine').title = 'Using the emotion model built into the extension (runs on this computer)'; });

applyTheme($('#page-read'), '平静');
$('#theyOrb').innerHTML = orbHTML('平静');
setNavInk();
loadDrafts();

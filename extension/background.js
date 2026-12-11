// Read the Air background: reads emotions (Claude via the backend if available, otherwise the built-in local model, then the lexicon), stores drafts, relays messages
import { loadLexicon, lexReading, lexTone } from './lib/lexicon.js';
import { toEmo } from './lib/emotions.js';

const API = 'http://localhost:8765';

chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.create({ id: 'pr-analyze', title: 'Read the Air: read the emotion in this message', contexts: ['selection'] });
});
chrome.contextMenus.onClicked.addListener((info, tab) => {
  chrome.sidePanel.open({ tabId: tab.id }).catch(() => {});
  handleIncoming({ message: info.selectionText, context: '' }, tab);
});

async function api(path, body) {
  try {
    const res = await fetch(API + path, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body), signal: AbortSignal.timeout(20000),
    });
    if (res.ok) return await res.json();
  } catch (e) { /* backend not running */ }
  return null;
}
const normalize = async (emotion) => toEmo(emotion, (await loadLexicon()).synonyms);

// ---------- Local model (runs in the offscreen page) ----------
let creating = null;
async function ensureOffscreen() {
  if (await chrome.offscreen.hasDocument()) return;
  creating ||= chrome.offscreen.createDocument({ url: 'offscreen.html', reasons: ['WORKERS'], justification: 'Run the local emotion model' })
    .catch(() => {}).finally(() => { creating = null; });
  await creating;
}
async function local(kind, text) {
  try {
    await ensureOffscreen();
    const r = await chrome.runtime.sendMessage({ target: 'offscreen', kind, text });
    if (r && !r.error) return { engine: 'local', ...r };
    if (r && r.error) console.warn('[local model]', r.error);
  } catch (e) { console.warn('[local model]', e); }
  return null;
}
// Try in order: Claude via the backend → local model → lexicon
async function read(kind, path, body, text) {
  const r = await api(path, body);
  if (r && r.engine === 'claude') return r;
  return (await local(kind, text)) || r || { engine: 'offline', ...(kind === 'tone' ? await lexTone(text) : await lexReading(text)) };
}

// ---------- Their message → emotion + attitude + reply suggestions ----------
// Common format: { engine, message, emotion (one of 9), guess, also, tags[], suggestions[] }
async function handleIncoming({ message, context }, tab) {
  await chrome.storage.session.set({ analysis: { pending: true, message } });
  const r = await read('reading', '/analyze', { message, context }, message);
  r.emotion = await normalize(r.emotion);
  await chrome.storage.session.set({ analysis: { ...r, message, tabId: tab && tab.id, time: Date.now() } });
}

// ---------- What I'm typing → how it might read ----------
let toneSeq = 0;
async function handleTone({ text, message }, tab) {
  const seq = ++toneSeq;
  if (!text) return chrome.storage.session.set({ tone: null });
  const r = await read('tone', '/tone', { text, message }, text);
  r.emotion = await normalize(r.emotion);
  if (seq !== toneSeq) return; // newer input already arrived
  await chrome.storage.session.set({ tone: { ...r, text } });
  const warn = !!r.note && !/natural|自然/i.test(r.note);
  if (tab) chrome.tabs.sendMessage(tab.id, { type: 'toneResult', warn }).catch(() => {});
}

// ---------- Drafts ----------
async function saveDraft({ text, how, anchor }, tab) {
  const { drafts = [] } = await chrome.storage.local.get('drafts');
  const now = Date.now();
  // De-dupe: on the same page within 3 minutes, skip it if it is the start of a saved draft (saved again halfway through deleting)
  if (drafts.some(d => d.url === tab.url && now - d.time < 180000 && d.text.startsWith(text))) return;
  const { face } = await chrome.storage.session.get('face');
  drafts.push({
    id: crypto.randomUUID(), text, how, time: now,
    url: tab.url, host: new URL(tab.url).host, title: tab.title, anchor: anchor || '',
    emo: await normalize(((await local('tone', text)) || (await lexTone(text))).emotion),   // how this sentence reads (sets its colour)
    face: face && now - face.t < 4000 ? face : null,        // your facial expression when you deleted it
    status: 'open',                                         // open → kept (becomes a pebble); burned drafts are deleted
  });
  await chrome.storage.local.set({ drafts });
}

// Sent message: if a nearly identical draft (just reworded) was saved a few minutes ago, it was said after all, so remove it
const words = (t) => t.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter(Boolean);
function similar(a, b) {
  if (/[\u4e00-\u9fff]/.test(a + b)) {                       // compare Chinese character by character
    const A = new Set(a.replace(/\s/g, '')), B = new Set(b.replace(/\s/g, ''));
    return [...A].filter(x => B.has(x)).length / Math.max(A.size, 1);
  }
  const A = words(a), B = new Set(words(b));
  return A.filter(x => B.has(x)).length / Math.max(A.length, 1);
}
async function dropSent({ text }, tab) {
  if (!tab || !text) return;
  const { drafts = [] } = await chrome.storage.local.get('drafts');
  const now = Date.now();
  const keep = drafts.filter(d => !(d.status === 'open' && d.url === tab.url && now - d.time < 300000 && similar(d.text, text) >= 0.8));
  if (keep.length !== drafts.length) await chrome.storage.local.set({ drafts: keep });
}

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (msg.target === 'offscreen') return;     // meant for the local model, not for the background
  const tab = sender.tab;
  switch (msg.type) {
    case 'incoming': handleIncoming(msg, tab); break;
    case 'tone': handleTone(msg, tab); break;
    case 'draft': saveDraft(msg, tab); break;
    case 'sent': dropSent(msg, tab); break;
    case 'openPanel': if (tab) chrome.sidePanel.open({ tabId: tab.id }).catch(() => {}); break;
    case 'reflect':
      api('/reflect', { drafts: msg.drafts }).then(reply);
      return true; // async reply
    case 'toTab': // Side panel → current page (insert a suggestion / locate a draft)
      chrome.tabs.query({ active: true, currentWindow: true }).then(([t]) => {
        if (t) chrome.tabs.sendMessage(t.id, msg.payload).catch(async () => {
          // After the extension reloads, open pages have no content script: inject it and send again
          try {
            await chrome.scripting.insertCSS({ target: { tabId: t.id }, files: ['content.css'] });
            await chrome.scripting.executeScript({ target: { tabId: t.id }, files: ['content.js'] });
            await chrome.tabs.sendMessage(t.id, msg.payload);
          } catch (e) { /* pages like chrome:// can't be injected */ }
        });
      });
      break;
  }
});

// Read the Air 后台：判断情绪（后端接了 Claude 就用 Claude，否则用插件自带的本地模型，再不行用词典），保存草稿，转发消息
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
  } catch (e) { /* 后端没开 */ }
  return null;
}
const normalize = async (emotion) => toEmo(emotion, (await loadLexicon()).synonyms);

// ---------- 本地模型（在 offscreen 页面里运行） ----------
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
// 依次尝试：后端的 Claude → 本地模型 → 词典
async function read(kind, path, body, text) {
  const r = await api(path, body);
  if (r && r.engine === 'claude') return r;
  return (await local(kind, text)) || r || { engine: 'offline', ...(kind === 'tone' ? await lexTone(text) : await lexReading(text)) };
}

// ---------- 对方消息 → 情绪 + 对话态度 + 回复建议 ----------
// 统一格式：{ engine, message, emotion(9 种之一), guess, also, tags[], suggestions[] }
async function handleIncoming({ message, context }, tab) {
  await chrome.storage.session.set({ analysis: { pending: true, message } });
  const r = await read('reading', '/analyze', { message, context }, message);
  r.emotion = await normalize(r.emotion);
  await chrome.storage.session.set({ analysis: { ...r, message, tabId: tab && tab.id, time: Date.now() } });
}

// ---------- 我正在写的话 → 读起来像什么 ----------
let toneSeq = 0;
async function handleTone({ text, message }, tab) {
  const seq = ++toneSeq;
  if (!text) return chrome.storage.session.set({ tone: null });
  const r = await read('tone', '/tone', { text, message }, text);
  r.emotion = await normalize(r.emotion);
  if (seq !== toneSeq) return; // 已经有更新的输入
  await chrome.storage.session.set({ tone: { ...r, text } });
  const warn = !!r.note && !/natural|自然/i.test(r.note);
  if (tab) chrome.tabs.sendMessage(tab.id, { type: 'toneResult', warn }).catch(() => {});
}

// ---------- 草稿 ----------
async function saveDraft({ text, how, anchor }, tab) {
  const { drafts = [] } = await chrome.storage.local.get('drafts');
  const now = Date.now();
  // 去重：同一页面 3 分钟内，如果这句是已存草稿的开头部分（删到一半又存一次），就跳过
  if (drafts.some(d => d.url === tab.url && now - d.time < 180000 && d.text.startsWith(text))) return;
  const { face } = await chrome.storage.session.get('face');
  drafts.push({
    id: crypto.randomUUID(), text, how, time: now,
    url: tab.url, host: new URL(tab.url).host, title: tab.title, anchor: anchor || '',
    emo: await normalize(((await local('tone', text)) || (await lexTone(text))).emotion),   // 这句话读起来的情绪（决定颜色）
    face: face && now - face.t < 4000 ? face : null,        // 删除这句话时你的表情
    status: 'open',                                         // open → kept（变成石子）；烧掉的直接删除
  });
  await chrome.storage.local.set({ drafts });
}

// 发出去的话：如果几分钟内存过一条和它几乎一样的草稿（只是改了改措辞），那条草稿其实已经说出口了，删掉
const words = (t) => t.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter(Boolean);
function similar(a, b) {
  if (/[\u4e00-\u9fff]/.test(a + b)) {                       // 中文按字比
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
  if (msg.target === 'offscreen') return;     // 发给本地模型的，不是给后台的
  const tab = sender.tab;
  switch (msg.type) {
    case 'incoming': handleIncoming(msg, tab); break;
    case 'tone': handleTone(msg, tab); break;
    case 'draft': saveDraft(msg, tab); break;
    case 'sent': dropSent(msg, tab); break;
    case 'openPanel': if (tab) chrome.sidePanel.open({ tabId: tab.id }).catch(() => {}); break;
    case 'reflect':
      api('/reflect', { drafts: msg.drafts }).then(reply);
      return true; // 异步回复
    case 'toTab': // 侧边栏 → 当前网页（替换建议 / 定位草稿）
      chrome.tabs.query({ active: true, currentWindow: true }).then(([t]) => {
        if (t) chrome.tabs.sendMessage(t.id, msg.payload).catch(async () => {
          // 插件重新加载后，已经打开的网页里没有内容脚本：补上再发一次
          try {
            await chrome.scripting.insertCSS({ target: { tabId: t.id }, files: ['content.css'] });
            await chrome.scripting.executeScript({ target: { tabId: t.id }, files: ['content.js'] });
            await chrome.tabs.sendMessage(t.id, msg.payload);
          } catch (e) { /* chrome:// 等页面不能注入 */ }
        });
      });
      break;
  }
});

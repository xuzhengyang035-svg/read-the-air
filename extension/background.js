// Read the Air 后台：调用后端（连不上就用词典兜底），保存草稿，转发消息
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

// ---------- 对方消息 → 情绪 + 对话态度 + 回复建议 ----------
// 统一格式：{ engine, message, emotion(9 种之一), guess, also, tags[], suggestions[] }
async function handleIncoming({ message, context }, tab) {
  await chrome.storage.session.set({ analysis: { pending: true, message } });
  let r = await api('/analyze', { message, context });
  if (!r) r = { engine: 'offline', ...(await lexReading(message)) };
  r.emotion = await normalize(r.emotion);
  await chrome.storage.session.set({ analysis: { ...r, message, tabId: tab && tab.id, time: Date.now() } });
}

// ---------- 我正在写的话 → 读起来像什么 ----------
let toneSeq = 0;
async function handleTone({ text, message }, tab) {
  const seq = ++toneSeq;
  if (!text) return chrome.storage.session.set({ tone: null });
  let r = await api('/tone', { text, message });
  if (!r) r = { engine: 'offline', ...(await lexTone(text)) };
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
    emo: (await lexTone(text)).emotion,                     // 这句话读起来的情绪（决定颜色）
    face: face && now - face.t < 4000 ? face : null,        // 删除这句话时你的表情
    status: 'open',                                         // open → kept（变成石子）；烧掉的直接删除
  });
  await chrome.storage.local.set({ drafts });
}

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  const tab = sender.tab;
  switch (msg.type) {
    case 'incoming': handleIncoming(msg, tab); break;
    case 'tone': handleTone(msg, tab); break;
    case 'draft': saveDraft(msg, tab); break;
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

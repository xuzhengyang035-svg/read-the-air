// Read the Air 内容脚本：运行在任何网页上
// - 跟踪聊天输入框，在「删除结束」时保存一次草稿（不会每删几个字就存一次；搜索框、表单、大文档不跟踪）
// - 识别对方的消息：自动找聊天窗口里新出现的、不是你发的那条 / 网页标记了 data-unsent-incoming 的元素 / 你选中的文字
// - 接收侧边栏的「替换为建议」「定位草稿」指令
(() => {
  // 插件重新加载后，旧的内容脚本还留在网页里但已经失效：只有旧的还活着时才跳过
  if (window.__unsentAlive && window.__unsentAlive()) return;
  window.dispatchEvent(new Event('pr-reset'));          // 让失效的旧脚本收起它的按钮
  window.__unsentAlive = () => { try { return !!chrome.runtime.id; } catch { return false; } };
  let dead = false;
  window.addEventListener('pr-reset', () => { dead = true; chip.remove(); badge.remove(); if (strip) strip.remove(); }, { once: true });

  const IDLE_MS = 1500;          // 停止删除多久后算「删完了」
  // 至少删掉这么多才算草稿（改错别字、删一个词不算）：英文 8 个字符、中文 3 个字
  const minRemoved = (t) => /[\u4e00-\u9fff]/.test(t) ? 3 : 8;
  const send = (msg) => { if (dead) return; try { chrome.runtime.sendMessage(msg).catch(() => {}); } catch { dead = true; } };

  // ---------- 可编辑元素 ----------
  const isEditable = (el) => el && (
    el.tagName === 'TEXTAREA' ||
    (el.tagName === 'INPUT' && /^(text|search|)$/i.test(el.type)) ||
    el.isContentEditable);
  // 只跟踪「聊天输入框」：多行输入框 / 可编辑区域，而且不能太大（排除 Google Docs、Notion 这类长文档），也不是搜索框
  function isChatBox(el) {
    if (!el || el.tagName === 'INPUT') return false;
    const role = (el.getAttribute('role') || '') + ' ' + (el.getAttribute('aria-label') || '') + ' ' + (el.getAttribute('placeholder') || '');
    if (/search|搜索|combobox|url|地址/i.test(role)) return false;
    const r = el.getBoundingClientRect();
    return r.height < 320 && r.width > 120;
  }
  const editableRoot = (el) => {
    while (el && el.parentElement && el.parentElement.isContentEditable) el = el.parentElement;
    return el;
  };
  const getText = (el) => ('value' in el && el.tagName !== 'DIV') ? el.value : el.innerText.replace(/\n$/, '');
  function setText(el, text) {
    el.focus();
    if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') {
      const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, text); // 兼容 React 受控组件
      el.dispatchEvent(new Event('input', { bubbles: true }));
    } else {
      document.execCommand('selectAll', false);
      document.execCommand('insertText', false, text);
    }
  }

  // ---------- 草稿跟踪 ----------
  let active = null;
  const st = { peak: '', last: '', deleting: false, composing: false, sending: false, lastKey: '', idle: 0, tone: 0 };
  let lastIncoming = '';

  function resetFor(el) {
    active = el;
    st.peak = st.last = getText(el);
    st.deleting = false;
  }

  // 从侧边栏点进输入框的建议：这些不是你自己写的话，换掉或删掉都不算草稿
  const suggested = [];
  const squash = (t) => (t || '').replace(/\s+/g, ' ').trim().toLowerCase();
  function fromSuggestion(t) {
    t = squash(t);
    // 整句就是一条建议，或者建议占了这句话的大部分（只在后面补了几个字）
    return suggested.some(sg => sg && (t === sg || (t.includes(sg) && sg.length >= t.length * 0.7)));
  }

  function commit(how) {
    const removed = st.peak.length - st.last.length;
    const keep = st.peak.trim();
    if (fromSuggestion(keep)) { st.peak = st.last; st.deleting = false; return; }
    // 存草稿的条件：删掉的部分够长，而且要么整句删光，要么删掉了将近一半
    const cleared = st.last.trim() === '';
    if (keep.length >= 4 && removed >= minRemoved(keep) && (cleared || removed >= st.peak.length * 0.4)) {
      send({ type: 'draft', text: keep, how: how || (removed >= st.peak.length / 2 ? 'deleted' : 'rewritten'), anchor: lastIncoming, context: pageContext(active) });
      badgeFlash('Draft kept');
    }
    st.peak = st.last;
    st.deleting = false;
  }

  function onChange() {
    if (!active || st.composing || st.replacing) return;
    const cur = getText(active);
    const sentLike = cur === '' && st.last.length > 0 && (st.sending || !['Backspace', 'Delete', 'cut'].includes(st.lastKey));
    if (sentLike) {                     // 网站在发送后清空了输入框：不是删除
      mine(st.last); send({ type: 'sent', text: st.last });
      st.peak = st.last = ''; st.deleting = false;
      return;
    }
    if (cur.length > st.last.length) {   // 继续打字
      if (st.deleting) commit();
      st.peak = cur;
    } else if (cur.length < st.last.length) {
      st.deleting = true;
    }
    st.last = cur;
    clearTimeout(st.idle);
    st.idle = setTimeout(() => { if (st.deleting) commit(); }, IDLE_MS);
    clearTimeout(st.tone);
    st.tone = setTimeout(() => send({ type: 'tone', text: cur.trim(), message: lastIncoming }), 900);
    placeBadge();
  }

  document.addEventListener('focusin', (e) => {
    const el = editableRoot(e.target);
    if (!isEditable(el) || !isChatBox(el)) return;
    if (el !== active) { resetFor(el); setTimeout(scanLatest, 300); }
    placeBadge();
  }, true);
  document.addEventListener('input', (e) => { if (active && active.contains(e.target)) onChange(); }, true);
  document.addEventListener('compositionstart', () => { st.composing = true; }, true);
  document.addEventListener('compositionend', () => { st.composing = false; setTimeout(onChange, 0); }, true);
  document.addEventListener('keydown', (e) => {
    if (!active || !active.contains(e.target)) return;
    st.lastKey = e.key;
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { st.sending = true; setTimeout(() => { st.sending = false; }, 400); }
  }, true);
  document.addEventListener('cut', () => { st.lastKey = 'cut'; }, true);

  // 很多网站发送后直接用代码清空输入框（不会触发 input 事件），所以按回车或点击后检查一下
  function checkCleared() {
    if (!active || st.composing || st.last === '') return;
    if (getText(active).trim() === '') {
      mine(st.last); send({ type: 'sent', text: st.last });
      st.peak = st.last = ''; st.deleting = false;
      clearTimeout(st.idle);
    }
  }
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) [60, 400].forEach(t => setTimeout(checkCleared, t));
  });
  document.addEventListener('click', () => [60, 400].forEach(t => setTimeout(checkCleared, t)), true);

  // ---------- 页面上下文（给模型看的，可能有噪声） ----------
  function pageContext(el) {
    let node = el || document.body;
    for (let i = 0; i < 8 && node.parentElement; i++) {
      node = node.parentElement;
      if ((node.innerText || '').length > 600) break;
    }
    return (node.innerText || '').slice(-1500);
  }

  // ---------- 对方的消息 ----------
  function incoming(text, ctxEl) {
    text = text.trim();
    if (!text || text === lastIncoming) return;
    lastIncoming = text;
    send({ type: 'incoming', message: text, context: pageContext(ctxEl || active) });
  }
  // 你自己发过的话（用来区分聊天记录里哪条是你的）
  const sentTexts = [];
  const norm = (t) => (t || '').replace(/\s+/g, ' ').trim().toLowerCase();
  function mine(t) { t = norm(t); if (t) { sentTexts.push(t); if (sentTexts.length > 30) sentTexts.shift(); } }
  const isMine = (t) => { t = norm(t); return sentTexts.some(s => s === t || (t.length > 6 && (s.includes(t) || t.includes(s)))); };

  // 1) 适配协议：网页把对方消息标记为 data-unsent-incoming（demo 页使用）
  // 2) 常见网站：对方消息有固定的标记
  const SITE = [
    [/web\.whatsapp\.com/, '.message-in span.selectable-text'],
    [/web\.telegram\.org/, '.bubble:not(.is-out) .message, .Message:not(.own) .text-content'],
  ];
  const siteSel = (SITE.find(([re]) => re.test(location.host)) || [])[1];
  // 3) 其他聊天网站：聊天输入框上方新出现的一段话，不是你刚发的，而且不靠右（大多数聊天软件里自己的消息靠右）
  const UI_TEXT = /^(\d{1,2}[:：]\d{2}(\s?[ap]m)?|seen|sent|delivered|read|typing…?|edited|已读|未读|已送达|正在输入…?|昨天|今天|yesterday|today|\d+\s?(m|h|min|分钟|小时)( ago|前)?)$/i;
  function candidates(root) {
    const out = [];
    let all = [root, ...root.querySelectorAll('*')];
    if (all.length > 300) all = all.slice(-300);                          // 一次加载很多（打开聊天记录）时只看最后面的部分
    for (const el of all) {
      if (el.closest('.unsent-chip, .unsent-badge, .pr-strip') || (active && (active.contains(el) || el.contains(active)))) continue;
      if (el.isContentEditable || /^(SCRIPT|STYLE|BUTTON|INPUT|TEXTAREA|SVG|IMG|NAV|HEADER)$/i.test(el.tagName)) continue;
      // 只要「最里面那层有字的元素」：它的字都直接属于它，或子元素只是行内样式
      const kids = [...el.children].filter(c => (c.innerText || '').trim());
      if (kids.some(c => getComputedStyle(c).display !== 'inline')) continue;
      const t = (el.innerText || '').trim();
      if (t.length >= 2 && t.length <= 500 && !UI_TEXT.test(t)) out.push(el);
    }
    return out;
  }
  function looksIncoming(el) {
    const box = active.getBoundingClientRect(), r = el.getBoundingClientRect();
    if (!r.width || !r.height) return false;
    if (r.top > box.top + 4) return false;                                // 在输入框上方（聊天记录区）
    if (r.right < box.left - 40 || r.left > box.right + 40) return false;  // 和输入框在同一栏
    const mid = (box.left + box.right) / 2;
    if (r.left > mid && box.right - r.right < 120) return false;          // 靠右的气泡：大多是自己发的
    return !isMine(el.innerText);
  }
  // 刚点进聊天框时：读一下屏幕上已经有的、对方最新的那条（不用等对方再发一条）
  function scanLatest() {
    if (!active || !document.contains(active)) return;
    if (siteSel) {
      const els = [...document.querySelectorAll(siteSel)].filter(el => !isMine(el.innerText));
      const el = els[els.length - 1];
      if (el) incoming(el.innerText, el);
      return;
    }
    const seen = new Set(), list = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n; (n = walker.nextNode());) {
      const el = n.parentElement;
      if (!el || seen.has(el) || n.textContent.trim().length < 2) continue;
      seen.add(el); list.push(el);
    }
    const ok = list.filter(el => {
      if (el.closest('.unsent-chip, .unsent-badge, .pr-strip, script, style, button, nav, header, [contenteditable="true"]')) return false;
      const t = (el.innerText || '').trim();
      return t.length >= 2 && t.length <= 500 && !UI_TEXT.test(t) && looksIncoming(el);
    });
    if (!ok.length) return;
    ok.sort((a, b) => a.getBoundingClientRect().bottom - b.getBoundingClientRect().bottom);
    const last = ok[ok.length - 1];
    incoming(last.innerText, last);
  }

  let pending = [], flushT = 0;
  function flush() {
    const list = pending.filter(el => document.contains(el)); pending = [];
    if (!active || !document.contains(active)) return;
    const hits = list.filter(looksIncoming);
    if (!hits.length) return;
    hits.sort((a, b) => a.getBoundingClientRect().bottom - b.getBoundingClientRect().bottom);
    const last = hits[hits.length - 1];                                    // 最下面那条 = 最新的
    incoming(last.innerText, last);
  }
  new MutationObserver((list) => {
    for (const m of list) {
      for (const n of m.addedNodes) {
        if (!n || n.nodeType !== 1) continue;
        const hit = n.matches('[data-unsent-incoming]') ? n : n.querySelector('[data-unsent-incoming]');
        if (hit) { incoming(hit.innerText, hit); continue; }
        if (siteSel) {
          const els = [...(n.matches(siteSel) ? [n] : []), ...n.querySelectorAll(siteSel)];
          if (els.length) pending.push(els[els.length - 1]);
          continue;
        }
        if (active) pending.push(...candidates(n));
      }
    }
    if (pending.length) { clearTimeout(flushT); flushT = setTimeout(siteSel ? () => { const el = pending.pop(); pending = []; if (el && !isMine(el.innerText)) incoming(el.innerText, el); } : flush, 700); }
  }).observe(document.documentElement, { childList: true, subtree: true });

  // 4) 任何网站：选中对方的话 → 点浮动按钮
  const chip = document.createElement('button');
  chip.className = 'unsent-chip';
  chip.textContent = '◐ Read the emotion';
  chip.addEventListener('mousedown', (e) => e.preventDefault());
  chip.addEventListener('click', () => {
    const sel = window.getSelection();
    incoming(sel.toString(), sel.anchorNode && sel.anchorNode.parentElement);
    chip.remove();
    send({ type: 'openPanel' });
  });
  document.addEventListener('mouseup', (e) => {
    if (e.target === chip) return;
    setTimeout(() => {
      const sel = window.getSelection();
      const t = sel.toString().trim();
      if (t.length < 2 || t.length > 500 || isEditable(editableRoot(document.activeElement))) { chip.remove(); return; }
      const r = sel.getRangeAt(0).getBoundingClientRect();
      chip.style.left = `${r.left + window.scrollX}px`;
      chip.style.top = `${r.bottom + window.scrollY + 6}px`;
      document.body.appendChild(chip);
    }, 0);
  });

  // ---------- 输入框旁的小徽章 ----------
  const badge = document.createElement('div');
  badge.className = 'unsent-badge';
  badge.innerHTML = '<i></i><span></span>';
  badge.title = 'Read the Air: open the side panel';
  badge.addEventListener('mousedown', (e) => e.preventDefault());
  badge.addEventListener('click', () => send({ type: 'openPanel' }));
  function placeBadge() {
    if (!active || !document.contains(active)) return badge.remove();
    const r = active.getBoundingClientRect();
    if (!r.width) return;
    badge.style.left = `${r.right + window.scrollX - 26}px`;
    badge.style.top = `${r.bottom + window.scrollY - 26}px`;
    if (!badge.isConnected) document.body.appendChild(badge);
  }
  function badgeFlash(text) {
    placeBadge();
    badge.querySelector('span').textContent = text;
    badge.classList.add('open');
    clearTimeout(badge._t);
    badge._t = setTimeout(() => badge.classList.remove('open'), 1600);
  }
  window.addEventListener('resize', placeBadge);

  // ---------- 通话提示条（通话页 C） ----------
  let strip = null, stripClosed = false;
  function callStrip(m) {
    if (m.hide) { if (strip) strip.remove(); strip = null; stripClosed = false; return; }
    if (stripClosed) return;
    if (!strip) {
      strip = document.createElement('div');
      strip.className = 'pr-strip';
      strip.innerHTML = '<i></i><p><span class="a"></span><span class="b"></span></p><button title="Hide">×</button>';
      strip.querySelector('button').onclick = () => { strip.remove(); strip = null; stripClosed = true; };
      document.documentElement.appendChild(strip);
    }
    strip.style.setProperty('--c', m.color || '#9fb3bf');
    const a = strip.querySelector('.a'); a.textContent = '';
    if (m.word) { a.append('They seem '); const b = document.createElement('b'); b.textContent = m.word; a.append(b, '.'); }
    else a.textContent = 'Listening…';
    strip.querySelector('.b').textContent = m.line || '';
  }

  // ---------- 来自侧边栏 / 后台的指令 ----------
  chrome.runtime.onMessage.addListener((msg) => {
    if (msg.type === 'callStrip') callStrip(msg);
    if (msg.type === 'toneResult') {
      badge.style.setProperty('--dot', msg.warn ? '#e8590c' : '#2b8a3e');
    }
    if (msg.type === 'replace' && active) {
      const cur = getText(active).trim();
      // 你自己写的话被建议换掉：留成草稿；如果框里本来就是上一条建议，直接换，不存
      if (cur.length >= 4 && !fromSuggestion(cur)) {
        send({ type: 'draft', text: cur, how: 'replaced by a suggestion', anchor: lastIncoming, context: pageContext(active) });
        badgeFlash('Draft kept');
      }
      suggested.push(squash(msg.text)); if (suggested.length > 20) suggested.shift();
      clearTimeout(st.idle);
      st.replacing = true;                    // 换字的过程会触发 input 事件，别当成「删除」
      setText(active, msg.text);
      st.replacing = false;
      st.peak = st.last = getText(active); st.deleting = false;
    }
    if (msg.type === 'locate' && msg.anchor) {
      const key = msg.anchor.slice(0, 20);
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      let node, found = null;
      while ((node = walker.nextNode())) if (node.textContent.includes(key)) found = node.parentElement;
      if (found) {
        found.scrollIntoView({ behavior: 'smooth', block: 'center' });
        found.classList.add('unsent-flash');
        setTimeout(() => found.classList.remove('unsent-flash'), 1800);
      }
    }
  });
})();

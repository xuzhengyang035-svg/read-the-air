// Read the Air 内容脚本：运行在任何网页上
// - 跟踪你正在输入的框，在「删除结束」时保存一次草稿（不会每删几个字就存一次）
// - 识别对方的消息：网页标记了 data-unsent-incoming 的元素 / 你选中的文字
// - 接收侧边栏的「替换为建议」「定位草稿」指令
(() => {
  // 插件重新加载后，旧的内容脚本还留在网页里但已经失效：只有旧的还活着时才跳过
  if (window.__unsentAlive && window.__unsentAlive()) return;
  window.dispatchEvent(new Event('pr-reset'));          // 让失效的旧脚本收起它的按钮
  window.__unsentAlive = () => { try { return !!chrome.runtime.id; } catch { return false; } };
  let dead = false;
  window.addEventListener('pr-reset', () => { dead = true; chip.remove(); badge.remove(); if (strip) strip.remove(); }, { once: true });

  const IDLE_MS = 1500;          // 停止删除多久后算「删完了」
  const MIN_REMOVED = 3;         // 至少删掉这么多字才算草稿（避免改错别字也被存）
  const send = (msg) => { if (dead) return; try { chrome.runtime.sendMessage(msg).catch(() => {}); } catch { dead = true; } };

  // ---------- 可编辑元素 ----------
  const isEditable = (el) => el && (
    el.tagName === 'TEXTAREA' ||
    (el.tagName === 'INPUT' && /^(text|search|)$/i.test(el.type)) ||
    el.isContentEditable);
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

  function commit(how) {
    const removed = st.peak.length - st.last.length;
    const keep = st.peak.trim();
    if (keep.length >= 2 && (st.last.trim() === '' || removed >= Math.max(MIN_REMOVED, st.peak.length * 0.3))) {
      send({ type: 'draft', text: keep, how: how || (removed >= st.peak.length / 2 ? 'deleted' : 'rewritten'), anchor: lastIncoming, context: pageContext(active) });
      badgeFlash('Draft kept');
    }
    st.peak = st.last;
    st.deleting = false;
  }

  function onChange() {
    if (!active || st.composing) return;
    const cur = getText(active);
    const sentLike = cur === '' && st.last.length > 0 && (st.sending || !['Backspace', 'Delete', 'cut'].includes(st.lastKey));
    if (sentLike) {                     // 网站在发送后清空了输入框：不是删除
      send({ type: 'sent', text: st.last });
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
    if (isEditable(el) && el !== active) resetFor(el);
    if (isEditable(el)) placeBadge();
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
      send({ type: 'sent', text: st.last });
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
  // 1) 适配协议：网页把对方消息标记为 data-unsent-incoming（demo 页使用；也可以为微信网页版等写适配器）
  new MutationObserver((list) => {
    for (const m of list) for (const n of m.addedNodes) {
      if (n.nodeType !== 1) continue;
      const hit = n.matches('[data-unsent-incoming]') ? n : n.querySelector('[data-unsent-incoming]');
      if (hit) incoming(hit.innerText, hit);
    }
  }).observe(document.documentElement, { childList: true, subtree: true });

  // 2) 任何网站：选中对方的话 → 点浮动按钮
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
      if (cur) { st.peak = st.last = cur; st.deleting = false; commit('replaced by a suggestion'); }
      setText(active, msg.text);
      st.peak = st.last = msg.text;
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

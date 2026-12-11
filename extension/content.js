// Read the Air content script: runs on every page
// - Tracks the chat box and saves one draft when you finish deleting (not every few characters; search fields, forms and large documents are ignored)
// - Finds the other person's messages: new messages in the chat that aren't yours / elements marked data-unsent-incoming / text you select
// - Handles "insert suggestion" and "locate draft" from the side panel
(() => {
  // After the extension reloads, the old content script stays in the page but is dead: only skip if the old one is still alive
  if (window.__unsentAlive && window.__unsentAlive()) return;
  window.dispatchEvent(new Event('pr-reset'));          // tell the dead old script to remove its buttons
  window.__unsentAlive = () => { try { return !!chrome.runtime.id; } catch { return false; } };
  let dead = false;
  window.addEventListener('pr-reset', () => { dead = true; chip.remove(); badge.remove(); if (strip) strip.remove(); }, { once: true });

  const IDLE_MS = 1500;          // how long after the last deletion counts as "done deleting"
  // Minimum deletion that counts as a draft (fixing a typo or one word doesn't): 8 characters in English, 3 in Chinese
  const minRemoved = (t) => /[\u4e00-\u9fff]/.test(t) ? 3 : 8;
  const send = (msg) => { if (dead) return; try { chrome.runtime.sendMessage(msg).catch(() => {}); } catch { dead = true; } };

  // ---------- Editable elements ----------
  const isEditable = (el) => el && (
    el.tagName === 'TEXTAREA' ||
    (el.tagName === 'INPUT' && /^(text|search|)$/i.test(el.type)) ||
    el.isContentEditable);
  // Only track chat boxes: multi-line inputs / editable areas that aren't too large (excludes long documents like Google Docs, Notion) and aren't search fields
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
      Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, text); // works with React controlled inputs
      el.dispatchEvent(new Event('input', { bubbles: true }));
    } else {
      document.execCommand('selectAll', false);
      document.execCommand('insertText', false, text);
    }
  }

  // ---------- Draft tracking ----------
  let active = null;
  const st = { peak: '', last: '', deleting: false, composing: false, sending: false, lastKey: '', idle: 0, tone: 0 };
  let lastIncoming = '';

  function resetFor(el) {
    active = el;
    st.peak = st.last = getText(el);
    st.deleting = false;
  }

  // Suggestions inserted from the side panel: not your own words, so replacing or deleting them is never a draft
  const suggested = [];
  const squash = (t) => (t || '').replace(/\s+/g, ' ').trim().toLowerCase();
  function fromSuggestion(t) {
    t = squash(t);
    // the whole text is a suggestion, or mostly one (a few words added at the end)
    return suggested.some(sg => sg && (t === sg || (t.includes(sg) && sg.length >= t.length * 0.7)));
  }

  function commit(how) {
    const removed = st.peak.length - st.last.length;
    const keep = st.peak.trim();
    if (fromSuggestion(keep)) { st.peak = st.last; st.deleting = false; return; }
    // Save a draft when enough was removed and either the box was cleared or close to half was deleted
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
    if (sentLike) {                     // the site cleared the box after sending: not a deletion
      mine(st.last); send({ type: 'sent', text: st.last });
      st.peak = st.last = ''; st.deleting = false;
      return;
    }
    if (cur.length > st.last.length) {   // still typing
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

  // Many sites clear the box in code after sending (no input event), so check after Enter or a click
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

  // ---------- Page context (for the model; may be noisy) ----------
  function pageContext(el) {
    let node = el || document.body;
    for (let i = 0; i < 8 && node.parentElement; i++) {
      node = node.parentElement;
      if ((node.innerText || '').length > 600) break;
    }
    return (node.innerText || '').slice(-1500);
  }

  // ---------- The other person's messages ----------
  function incoming(text, ctxEl) {
    text = text.trim();
    if (!text || text === lastIncoming) return;
    lastIncoming = text;
    send({ type: 'incoming', message: text, context: pageContext(ctxEl || active) });
  }
  // Messages you sent (to tell which messages in the chat are yours)
  const sentTexts = [];
  const norm = (t) => (t || '').replace(/\s+/g, ' ').trim().toLowerCase();
  function mine(t) { t = norm(t); if (t) { sentTexts.push(t); if (sentTexts.length > 30) sentTexts.shift(); } }
  const isMine = (t) => { t = norm(t); return sentTexts.some(s => s === t || (t.length > 6 && (s.includes(t) || t.includes(s)))); };

  // 1) Adapter protocol: the page marks the other person's messages with data-unsent-incoming (used by the demo)
  // 2) Known sites: the other person's messages have fixed markup
  const SITE = [
    [/web\.whatsapp\.com/, '.message-in span.selectable-text'],
    [/web\.telegram\.org/, '.bubble:not(.is-out) .message, .Message:not(.own) .text-content'],
  ];
  const siteSel = (SITE.find(([re]) => re.test(location.host)) || [])[1];
  // 3) Other chat sites: new text above the chat box that you didn't just send and isn't right-aligned (most chat apps put your own messages on the right)
  const UI_TEXT = /^(\d{1,2}[:：]\d{2}(\s?[ap]m)?|seen|sent|delivered|read|typing…?|edited|已读|未读|已送达|正在输入…?|昨天|今天|yesterday|today|\d+\s?(m|h|min|分钟|小时)( ago|前)?)$/i;
  function candidates(root) {
    const out = [];
    let all = [root, ...root.querySelectorAll('*')];
    if (all.length > 300) all = all.slice(-300);                          // when a lot loads at once (opening a chat history), only look at the end
    for (const el of all) {
      if (el.closest('.unsent-chip, .unsent-badge, .pr-strip') || (active && (active.contains(el) || el.contains(active)))) continue;
      if (el.isContentEditable || /^(SCRIPT|STYLE|BUTTON|INPUT|TEXTAREA|SVG|IMG|NAV|HEADER)$/i.test(el.tagName)) continue;
      // Only the innermost element with text: its text is its own, or its children are just inline styling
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
    if (r.top > box.top + 4) return false;                                // above the chat box (message history)
    if (r.right < box.left - 40 || r.left > box.right + 40) return false;  // in the same column as the chat box
    const mid = (box.left + box.right) / 2;
    if (r.left > mid && box.right - r.right < 120) return false;          // right-aligned bubble: usually your own
    return !isMine(el.innerText);
  }
  // On entering a chat box: read the other person's latest message already on screen (no need to wait for a new one)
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
    const last = hits[hits.length - 1];                                    // lowest one = newest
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

  // 4) Any site: select their message → click the floating button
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

  // ---------- Small badge next to the chat box ----------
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

  // ---------- Call hint strip (Call page, C) ----------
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

  // ---------- Commands from the side panel / background ----------
  chrome.runtime.onMessage.addListener((msg) => {
    if (msg.type === 'callStrip') callStrip(msg);
    if (msg.type === 'toneResult') {
      badge.style.setProperty('--dot', msg.warn ? '#e8590c' : '#2b8a3e');
    }
    if (msg.type === 'replace' && active) {
      const cur = getText(active).trim();
      // Your own words replaced by a suggestion: keep them as a draft; if the box held the previous suggestion, just swap it
      if (cur.length >= 4 && !fromSuggestion(cur)) {
        send({ type: 'draft', text: cur, how: 'replaced by a suggestion', anchor: lastIncoming, context: pageContext(active) });
        badgeFlash('Draft kept');
      }
      suggested.push(squash(msg.text)); if (suggested.length > 20) suggested.shift();
      clearTimeout(st.idle);
      st.replacing = true;                    // replacing the text fires input events; don't treat them as deleting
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

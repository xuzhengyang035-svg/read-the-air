// 离线兜底：后端连不上时，在插件里用词典推测情绪（含简单否定处理）
let LEX = null;
export async function loadLexicon() {
  if (!LEX) LEX = await (await fetch(chrome.runtime.getURL('lib/lexicon.json'))).json();
  return LEX;
}

export async function lexAnalyze(text) {
  const lex = await loadLexicon();
  const scores = {}, flipped = {};
  for (const [name, { words }] of Object.entries(lex.emotions)) {
    let s = 0;
    for (const w of words) {
      let i = text.indexOf(w);
      while (i !== -1) {
        const before = text.slice(Math.max(0, i - 2), i);
        const negated = lex.negations.some(n => before.endsWith(n));
        if (negated && lex.flip[name]) flipped[lex.flip[name]] = (flipped[lex.flip[name]] || 0) + 1;
        s += negated ? -0.5 : 1;
        i = text.indexOf(w, i + w.length);
      }
    }
    scores[name] = s;
  }
  for (const [k, v] of Object.entries(flipped)) scores[k] += v;
  if (/[？?]/.test(text)) scores['寻求认同'] += 0.4;
  if (/[！!]{1,}/.test(text)) scores['烦躁'] += 0.4;
  const total = Object.values(scores).reduce((a, b) => a + Math.max(0, b), 0);
  const emotions = Object.entries(scores)
    .filter(([, v]) => v > 0)
    .sort((a, b) => b[1] - a[1]).slice(0, 3)
    .map(([name, v]) => ({ name, emoji: lex.emotions[name].emoji, score: +(v / total).toFixed(2) }));
  return emotions.length ? emotions : [{ name: '平静', emoji: '😐', score: 0.5 }];
}

// 把词典结果换成插件统一的格式：
// { emotion: 9 种之一, guess: 推测的词, also: 另一种可能, tags: 对话态度, suggestions: [回复…] }
export async function lexReading(text) {
  const lex = await loadLexicon();
  const found = await lexAnalyze(text);
  const m = (name) => lex.map[name] || lex.map['平静'];
  const top = found[0].name;
  return {
    emotion: m(top).emo,
    guess: m(top).guess,
    also: found[1] ? `or maybe ${m(found[1].name).guess}` : '',
    tags: [...new Set(found.map(f => m(f.name).tag).filter(Boolean))],
    suggestions: (lex.suggestions[top] || lex.suggestions['平静']).map(([, s]) => s),
  };
}

// 你正在写的话：读起来像哪种情绪，要不要提醒
export async function lexTone(text) {
  const lex = await loadLexicon();
  const top = (await lexAnalyze(text))[0].name;
  const note = top === '敷衍' ? 'This might read as a little dismissive.' : top === '烦躁' || top === '防御 / 分歧' ? 'This might come across as sharp.' : '';
  return { emotion: (lex.map[top] || lex.map['平静']).emo, note };
}

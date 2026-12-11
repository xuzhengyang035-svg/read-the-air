// Offline fallback: guess the emotion with the lexicon inside the extension (with simple negation handling)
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

// Convert the lexicon result to the extension's common format:
// { emotion: one of 9, guess: guessed word, also: another possibility, tags: attitudes, suggestions: [replies…] }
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

// What you're typing: which emotion it reads as, and whether to add a note
export async function lexTone(text) {
  const lex = await loadLexicon();
  const top = (await lexAnalyze(text))[0].name;
  const note = top === '敷衍' ? 'This might read as a little dismissive.' : top === '烦躁' || top === '防御 / 分歧' ? 'This might come across as sharp.' : '';
  return { emotion: (lex.map[top] || lex.map['平静']).emo, note };
}

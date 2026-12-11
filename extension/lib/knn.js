// Local emotion model: multilingual-e5-small turns a sentence into a vector, then we see which class of reference sentences it is closest to (average of the 3 closest per class)
// Reference sentences come from CPED, the Multi-Emotion dialogue dataset and hand-written Chinese and English examples
// No chrome.* dependency, so it works in the offscreen page and in Node tests
let refs = null;

export async function loadRefs(base) {
  if (refs) return refs;
  const [meta, bin] = await Promise.all([
    fetch(base + 'refs.json').then(r => r.json()),
    fetch(base + 'refs.bin').then(r => r.arrayBuffer()),
  ]);
  refs = { meta, data: new Int8Array(bin) };
  return refs;
}

// q: normalised sentence vector; returns [{ label, score }], highest score first
export function rank(q, set) {
  const { meta, data } = refs;
  const { labels, label, offset, count } = meta.sets[set];
  const dim = meta.dim, inv = 1 / meta.scale;
  const best = labels.map(() => [-1, -1, -1]);              // the 3 closest per class
  for (let i = 0; i < count; i++) {
    let s = 0;
    const o = offset + i * dim;
    for (let j = 0; j < dim; j++) s += q[j] * data[o + j];
    s *= inv;
    const b = best[label[i]];
    if (s > b[2]) { b[2] = s; b.sort((x, y) => y - x); }
  }
  return labels.map((l, k) => ({ label: l, score: (best[k][0] + best[k][1] + best[k][2]) / 3 }))
    .sort((a, b) => b.score - a.score);
}

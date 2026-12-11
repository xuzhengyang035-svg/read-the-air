// Local emotion model. multilingual-e5-small turns a sentence into a vector (done by the caller); this file scores it.
// - Nearest neighbours: each class is scored by the average similarity of its k closest reference sentences (+ a small per-class bias).
// - Emotions also have a small neural network (384 → hidden → 9) trained on the same sentences; for English the two are
//   averaged, for Chinese the neighbours alone are used (they were more accurate on Chinese).
// Settings (k, bias, network) are stored in refs.json; reference sentences come from CPED, Multi-Emotion, GoEmotions,
// EmpatheticDialogues, DailyDialog, iSarcasmEval and hand-written Chinese and English examples.
// No chrome.* dependency, so it works in the offscreen page, the demo and Node tests.
let refs = null;

export async function loadRefs(base) {
  if (refs) return refs;
  const meta = await fetch(base + 'refs.json').then(r => r.json());
  const files = ['refs.bin', ...Object.values(meta.sets).filter(s => s.mlp).map(s => s.mlp.file)];
  const bufs = await Promise.all(files.map(f => fetch(base + f).then(r => r.arrayBuffer())));
  refs = { meta, data: new Int8Array(bufs[0]), mlp: {} };
  let i = 1;
  for (const [name, s] of Object.entries(meta.sets)) if (s.mlp) refs.mlp[name] = new Float32Array(bufs[i++]);
  return refs;
}

function neighbours(q, set) {
  const { meta, data } = refs;
  const { labels, label, offset, count, k = 3, bias = {} } = meta.sets[set];
  const dim = meta.dim, inv = 1 / meta.scale;
  const best = labels.map(() => new Array(k).fill(-1));     // the k closest per class, highest first
  for (let i = 0; i < count; i++) {
    let s = 0;
    const o = offset + i * dim;
    for (let j = 0; j < dim; j++) s += q[j] * data[o + j];
    s *= inv;
    const b = best[label[i]];
    if (s > b[k - 1]) { let p = k - 1; while (p > 0 && b[p - 1] < s) { b[p] = b[p - 1]; p--; } b[p] = s; }
  }
  return best.map((b, c) => b.reduce((a, x) => a + x, 0) / k + (bias[labels[c]] || 0));
}

function softmax(z) {
  const m = Math.max(...z), e = z.map(x => Math.exp(x - m)), s = e.reduce((a, b) => a + b, 0);
  return e.map(x => x / s);
}

function network(q, set) {
  const { hidden } = refs.meta.sets[set].mlp, w = refs.mlp[set], n = refs.meta.sets[set].labels.length, d = refs.meta.dim;
  const b1 = d * hidden, W2 = b1 + hidden, b2 = W2 + hidden * n;
  const h = new Float32Array(hidden);
  for (let j = 0; j < hidden; j++) h[j] = w[b1 + j];
  for (let i = 0; i < d; i++) { const x = q[i], o = i * hidden; if (x) for (let j = 0; j < hidden; j++) h[j] += x * w[o + j]; }
  const z = new Array(n).fill(0).map((_, c) => w[b2 + c]);
  for (let j = 0; j < hidden; j++) { const v = h[j]; if (v > 0) for (let c = 0; c < n; c++) z[c] += v * w[W2 + j * n + c]; }
  return softmax(z);
}

// q: normalised sentence vector; text: the sentence (to tell Chinese from English)
// returns [{ label, score }], highest score first. Sets with a network return probabilities (0–1); others return similarities.
export function rank(q, set, text = '') {
  const s = refs.meta.sets[set];
  let scores = neighbours(q, set);
  if (s.mlp) {
    const knn = softmax(scores.map(x => x * s.mlp.temp));
    const mix = /[一-鿿]/.test(text) ? s.mlp.mixZh : s.mlp.mix;
    const net = mix > 0 ? network(q, set) : null;
    scores = knn.map((p, c) => mix * (net ? net[c] : 0) + (1 - mix) * p);
  }
  return s.labels.map((label, c) => ({ label, score: scores[c] })).sort((a, b) => b.score - a.score);
}

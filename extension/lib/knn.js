// 本地情绪模型：multilingual-e5-small 把句子变成向量，再看它最像哪一类参考例句（每类取最像的 3 句求平均）
// 参考例句来自 CPED、Multi-Emotion 对话数据集和自己补的中英文例句（见 bench/build_refs.mjs、bench/RESULTS.md）
// 这个文件不依赖 chrome.*，插件的 offscreen 页面和 Node 测试都能用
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

// q：归一化后的句子向量；返回 [{ label, score }]，分数从高到低
export function rank(q, set) {
  const { meta, data } = refs;
  const { labels, label, offset, count } = meta.sets[set];
  const dim = meta.dim, inv = 1 / meta.scale;
  const best = labels.map(() => [-1, -1, -1]);              // 每类最像的 3 句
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

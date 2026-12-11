// 本地情绪模型（offscreen 页面）：后台发来一句话，这里返回情绪、态度和回复建议
// 模型：multilingual-e5-small（中英文都能读）。models/Xenova/multilingual-e5-small 里有就用本地的，
// 没有（比如从 GitHub 下载的仓库不带这个 118MB 的文件）就从 Hugging Face 下载一次，之后浏览器会缓存
import { pipeline, env } from './vendor/transformers.js';
import { loadRefs, rank } from './lib/knn.js';
import { toReading, toTone } from './lib/reading.js';

const MODEL = 'Xenova/multilingual-e5-small';
const url = (p) => chrome.runtime.getURL(p);

env.localModelPath = url('models/');
env.backends.onnx.wasm.wasmPaths = url('vendor/ort/');
env.backends.onnx.wasm.numThreads = 1;      // 扩展页面没有跨源隔离，不能多线程

const ready = (async () => {
  let local = true;
  try { local = (await fetch(url(`models/${MODEL}/onnx/model_quantized.onnx`), { method: 'HEAD' })).ok; } catch { local = false; }
  env.allowLocalModels = local;
  env.allowRemoteModels = !local;
  await loadRefs(url('models/'));
  return pipeline('feature-extraction', MODEL, { dtype: 'q8', device: 'wasm' });
})();

async function embed(text) {
  const fe = await ready;
  const out = await fe(['query: ' + text.slice(0, 400)], { pooling: 'mean', normalize: true });
  return out.data;
}

async function handle({ kind, text }) {
  const q = await embed(text);
  const emo = rank(q, 'emotion'), att = rank(q, 'attitude');
  return kind === 'tone' ? toTone(text, emo, att) : toReading(text, emo, att);
}

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (msg.target !== 'offscreen') return;
  handle(msg).then(reply, (e) => reply({ error: String(e && e.message || e) }));
  return true;
});

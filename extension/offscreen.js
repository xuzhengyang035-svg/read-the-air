// Local emotion model (offscreen page): the background sends a sentence, this returns emotion, attitude and reply suggestions
// Model: multilingual-e5-small (reads Chinese and English). Uses the local copy in models/Xenova/multilingual-e5-small if present;
// otherwise (the GitHub repo doesn't include the 118 MB file) downloads it once from Hugging Face and the browser caches it
import { pipeline, env } from './vendor/transformers.js';
import { loadRefs, rank } from './lib/knn.js';
import { toReading, toTone } from './lib/reading.js';

const MODEL = 'Xenova/multilingual-e5-small';
const url = (p) => chrome.runtime.getURL(p);

env.localModelPath = url('models/');
env.backends.onnx.wasm.wasmPaths = url('vendor/ort/');
env.backends.onnx.wasm.numThreads = 1;      // extension pages aren't cross-origin isolated, so no multithreading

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
  const emo = rank(q, 'emotion', text), att = rank(q, 'attitude', text);
  return kind === 'tone' ? toTone(text, emo, att) : toReading(text, emo, att);
}

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (msg.target !== 'offscreen') return;
  handle(msg).then(reply, (e) => reply({ error: String(e && e.message || e) }));
  return true;
});

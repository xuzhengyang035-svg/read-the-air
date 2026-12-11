// Read the Air backend: emotion reading / reply suggestions / draft reflections
//
// The engine is picked automatically:
//   claude  — used when Anthropic credentials (ANTHROPIC_API_KEY etc.) are available; reads the feeling behind rhetorical questions, "whatever", "I'm fine" using context
//   lexicon — fallback when there are no credentials or a call fails: the Chinese emotion lexicon (shared with the extension, extension/lib/lexicon.json)
//
//   whisper — in call mode, turns the other person's voice into text (runs locally, nothing is uploaded; PR_STT=off disables it)
//
// Run: cd backend && npm install && npm start      (http://localhost:8765)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Anthropic from '@anthropic-ai/sdk';
import { WHISPER, loadWhisper, whisperReady, transcribe, toSimplified } from './stt.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const LEX = JSON.parse(fs.readFileSync(path.join(here, '../extension/lib/lexicon.json'), 'utf8'));
const MODEL = process.env.PR_MODEL || 'claude-opus-5-5';
const PORT = 8765;
const STT = process.env.PR_STT !== 'off';

// ------------------------------------------------------------ Lexicon
function lexAnalyze(text) {
  const scores = {}, flipped = {};
  for (const [name, { words }] of Object.entries(LEX.emotions)) {
    let s = 0;
    for (const w of words) {
      for (let i = text.indexOf(w); i !== -1; i = text.indexOf(w, i + w.length)) {
        const before = text.slice(Math.max(0, i - 2), i);
        const negated = LEX.negations.some(n => before.endsWith(n));
        if (negated && LEX.flip[name]) flipped[LEX.flip[name]] = (flipped[LEX.flip[name]] || 0) + 1;
        s += negated ? -0.5 : 1;
      }
    }
    scores[name] = s;
  }
  for (const [k, v] of Object.entries(flipped)) scores[k] += v;
  if (/[？?]/.test(text)) scores['寻求认同'] += 0.4;
  if (/[！!]/.test(text)) scores['烦躁'] += 0.4;
  const total = Object.values(scores).reduce((a, b) => a + Math.max(0, b), 0);
  const ranked = Object.entries(scores).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]).slice(0, 3);
  if (!ranked.length) return [{ name: '平静', score: 0.5 }];
  return ranked.map(([name, v]) => ({ name, score: +(v / total).toFixed(2) }));
}
const lexMap = (name) => LEX.map[name] || LEX.map['平静'];

// Lexicon result → the extension's common format (same as lexReading in extension/lib/lexicon.js)
function lexReading(text) {
  const found = lexAnalyze(text), top = found[0].name;
  return {
    emotion: lexMap(top).emo,
    guess: lexMap(top).guess,
    also: found[1] ? 'or maybe ' + lexMap(found[1].name).guess : '',
    tags: [...new Set(found.map(f => lexMap(f.name).tag).filter(Boolean))],
    suggestions: (LEX.suggestions[top] || LEX.suggestions['平静']).map(([, t]) => t),
  };
}
function lexTone(text) {
  const top = lexAnalyze(text)[0].name;
  const note = top === '敷衍' ? 'This might read as a little dismissive.' : (top === '烦躁' || top === '防御 / 分歧') ? 'This might come across as sharp.' : '';
  return { emotion: lexMap(top).emo, note };
}

// ------------------------------------------------------------ Claude
const home = process.env.HOME || process.env.USERPROFILE || '';
const hasCredentials = process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN || process.env.ANTHROPIC_PROFILE ||
  fs.existsSync(path.join(home, '.config', 'anthropic')); // Credentials saved by `ant auth login`
let claude = hasCredentials ? new Anthropic() : null;

const EMOTION_ENUM = ['平静', '开心', '伤心', '生气', '焦虑', '惊讶', '厌恶', '疑问', '关心'];
const SCHEMAS = {
  analyze: {
    type: 'object',
    properties: {
      emotion: { type: 'string', enum: EMOTION_ENUM },
      guess: { type: 'string' },
      also: { type: 'string' },
      tags: { type: 'array', items: { type: 'string' } },
      suggestions: { type: 'array', items: { type: 'string' } },
    },
    required: ['emotion', 'guess', 'also', 'tags', 'suggestions'],
    additionalProperties: false,
  },
  tone: {
    type: 'object',
    properties: { emotion: { type: 'string', enum: EMOTION_ENUM }, note: { type: 'string' } },
    required: ['emotion', 'note'],
    additionalProperties: false,
  },
  reflect: {
    type: 'object',
    properties: { text: { type: 'string' } },
    required: ['text'],
    additionalProperties: false,
  },
};

// The UI is in English: guess / also / tags / note / reflect are written in English; reply suggestions use B's language (Chinese chat → Chinese replies)
const SYSTEM = `You are the emotion-reading module of a chat extension called "Read the Air". User A is chatting with a friend, B.
Your job is to help A understand the other person and themselves, not to speak for A. Judge from the full context: rhetorical questions, sarcasm, and calm-sounding words like "whatever" or "it's fine" (随便、没事) often hide a real feeling.
You are only guessing, so leave room for doubt. Use the emotion enum exactly as given (the enum values are Chinese keys: 平静 calm, 开心 happy, 伤心 sad, 生气 angry, 焦虑 anxious, 惊讶 surprised, 厌恶 disgusted, 疑问 puzzled, 关心 caring).
Write every explanation field in plain, warm, lower-key English. Never lecture.`;

const TASKS = {
  analyze: `B just sent a message. Infer:
- emotion: B's main emotion, one of the 9 enum values
- guess: a more specific word or short phrase in English, 1-4 words, lowercase, that reads naturally after "they seem" (e.g. let down, hurt, a bit resistant, tired)
- also: one other possibility, a very short English phrase starting with "or" (e.g. "or maybe just tired", "or feeling you didn't take their side")
- tags: 0-3 of B's attitudes toward the conversation, chosen from: wants to be heard, seeking agreement, avoiding the topic, brushing it off, being sarcastic, disagreeing, wants to end the chat, blaming themselves, needs comfort, apologising, thanking
- suggestions: three replies A could send as-is, written in the SAME LANGUAGE B used (if B wrote Chinese, reply in Chinese). The first acknowledges B's feeling, the second invites B to say more, the third is something A can say while also looking after their own state and time (sincere, not cold). Keep them short and casual, like texting a friend, never customer-service tone.`,
  tone: `A is typing a message that hasn't been sent yet. emotion: how this message would feel to B (one of the 9 enum values).
note: if it might make B uncomfortable (dismissive, sharp, cold), one short English sentence to gently point that out (e.g. "This might read as a little dismissive."). If it's fine, return an empty string.`,
  reflect: `Below are things A deleted, or replaced with a suggestion, and never sent in this conversation, with the time and A's facial expression at that moment (if available).
In 2-4 gentle English sentences, tell A what feelings and needs might be hidden in these unsent words. Don't judge A and don't suggest sending them. Put it in the text field.`,
};

async function askClaude(task, payload) {
  const response = await claude.beta.messages.create({
    model: MODEL,
    max_tokens: 2048,
    system: SYSTEM,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    output_config: { effort: 'low', format: { type: 'json_schema', schema: SCHEMAS[task] } },
    messages: [{ role: 'user', content: `${TASKS[task]}\n\n${JSON.stringify(payload)}` }],
  });
  if (response.stop_reason === 'refusal') throw new Error('refused');
  const block = response.content.find(b => b.type === 'text');
  return JSON.parse(block.text);
}

async function run(task, payload, fallback) {
  if (claude) {
    try {
      return { engine: 'claude', ...(await askClaude(task, payload)) };
    } catch (e) {
      if (e instanceof Anthropic.RateLimitError || e instanceof Anthropic.APIConnectionError || e instanceof Anthropic.InternalServerError) {
        console.warn('Claude is temporarily unavailable, using the lexicon for this request:', e.message);
      } else {
        console.warn('Claude is unavailable, falling back to the lexicon from now on:', e.message); // e.g. no credentials
        claude = null;
      }
    }
  }
  return { engine: 'lexicon', ...fallback() };
}

// ------------------------------------------------------------ Routes
const routes = {
  '/analyze': ({ message = '', context = '' }) => run('analyze',
    { B的消息: message, 页面上的聊天上下文_可能有噪声: context.slice(-1500) },
    () => lexReading(message)),
  '/tone': ({ text = '', message = '' }) => run('tone',
    { A正在输入: text, B上一条消息: message },
    () => lexTone(text)),
  '/reflect': ({ drafts = [] }) => run('reflect',
    { 没有发出去的话: drafts },
    () => {
      const count = {};
      drafts.forEach(d => lexAnalyze(d.text || '').forEach(e => { const k = lexMap(e.name).guess; count[k] = (count[k] || 0) + 1; }));
      const top = Object.entries(count).sort((a, b) => b[1] - a[1]).slice(0, 2).map(x => x[0]).join(' and ') || 'calm';
      return { text: `Most of what went unsaid feels ${top}. While you were looking after them, you may need to be heard too.` };
    }),
};

http.createServer(async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  if (req.method === 'OPTIONS') return res.end();
  if (req.url === '/health') return res.end(JSON.stringify({ ok: true, engine: claude ? 'claude' : 'lexicon', model: MODEL, stt: STT ? (whisperReady() ? 'ready' : 'loading') : 'off' }));
  // Call mode: a chunk of the other person's voice (16 kHz Float32 PCM) → text
  if (req.url.startsWith('/transcribe') && req.method === 'POST') {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const buf = Buffer.concat(chunks);
    if (!STT) { res.statusCode = 503; return res.end(JSON.stringify({ error: 'speech recognition is off' })); }
    try {
      const audio = new Float32Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length - (buf.length % 4)));
      const lang = new URL(req.url, 'http://x').searchParams.get('lang') || '';
      const text = await transcribe(audio, lang);
      return res.end(JSON.stringify({ text: lang === 'zh' ? toSimplified(text) : text }));
    } catch (e) {
      res.statusCode = 500;
      return res.end(JSON.stringify({ error: e.message }));
    }
  }
  const handler = routes[req.url];
  if (!handler || req.method !== 'POST') { res.statusCode = 404; return res.end('{}'); }
  let body = '';
  for await (const chunk of req) body += chunk;
  try {
    res.end(JSON.stringify(await handler(JSON.parse(body || '{}'))));
  } catch (e) {
    res.statusCode = 400;
    res.end(JSON.stringify({ error: e.message }));
  }
}).listen(PORT, '127.0.0.1', () => {
  if (STT) loadWhisper().catch(e => console.warn('Failed to load the speech recognition model:', e.message));
  console.log(`Read the Air backend → http://localhost:${PORT}   engine: ${claude ? 'claude (' + MODEL + ')' : 'lexicon (no Anthropic credentials found)'}   stt: ${STT ? WHISPER : 'off'}`);
});

// What the other person said: local Whisper speech recognition (transformers.js + onnxruntime-node, nothing is uploaded)
// Downloads the model from Hugging Face on first use (PR_WHISPER picks another model; default whisper-small, about 250 MB)
import { pipeline } from '@huggingface/transformers';

export const WHISPER = process.env.PR_WHISPER || 'Xenova/whisper-small';
let asr = null, loading = null;

export function loadWhisper() {
  if (asr) return Promise.resolve(asr);
  if (!loading) {
    console.log(`Loading speech recognition model ${WHISPER} (downloads on first run)...`);
    loading = pipeline('automatic-speech-recognition', WHISPER, { dtype: 'q8' })
      .then(p => { asr = p; console.log('Speech recognition model ready'); return p; })
      .catch(e => { loading = null; throw e; });
  }
  return loading;
}
export const whisperReady = () => !!asr;

// audio: 16 kHz mono Float32Array; lang: 'zh' | 'en' | '' (auto-detect)
export async function transcribe(audio, lang = '') {
  const p = await loadWhisper();
  const out = await p(audio, { language: lang || null, task: 'transcribe', chunk_length_s: 30 });
  let text = (out.text || '').trim();
  // Whisper sometimes invents these sentences when nobody is speaking; drop them
  if (/^(\(|\[|（)?(字幕|謝謝|谢谢观看|請不吝|请不吝|ming pao|thank you for watching|you$)/i.test(text) || text.length < 2) text = '';
  return text;
}

// Traditional → Simplified Chinese (Whisper often outputs Traditional; replacing the most common characters is enough)
const T2S = { 這: '这', 個: '个', 們: '们', 來: '来', 說: '说', 為: '为', 麼: '么', 會: '会', 沒: '没', 樣: '样', 時: '时', 還: '还', 過: '过', 對: '对', 嗎: '吗', 點: '点', 開: '开', 關: '关', 現: '现', 給: '给', 讓: '让', 聽: '听', 覺: '觉', 實: '实', 樂: '乐', 歡: '欢', 間: '间', 從: '从', 後: '后', 裡: '里', 裏: '里', 見: '见', 話: '话', 問: '问', 題: '题', 吧: '吧', 嗯: '嗯', 煩: '烦', 氣: '气', 錯: '错', 難: '难', 應: '应', 該: '该', 謝: '谢', 歲: '岁', 長: '长', 東: '东', 車: '车', 錢: '钱', 買: '买', 賣: '卖', 書: '书', 學: '学', 習: '习', 電: '电', 腦: '脑', 視: '视', 頻: '频', 號: '号', 機: '机', 場: '场', 動: '动', 認: '认', 識: '识', 親: '亲', 愛: '爱', 媽: '妈', 爺: '爷', 處: '处', 經: '经', 業: '业', 種: '种', 發: '发', 頭: '头', 邊: '边', 總: '总', 隨: '随', 便: '便', 幾: '几', 變: '变', 與: '与', 嘛: '嘛', 啊: '啊', 呢: '呢', 願: '愿', 傷: '伤', 憂: '忧', 慮: '虑', 緊: '紧', 張: '张', 輕: '轻', 鬆: '松', 擔: '担', 心: '心', 討: '讨', 厭: '厌', 驚: '惊', 喜: '喜', 歉: '歉', 誰: '谁', 麼: '么', 嗎: '吗', 盡: '尽', 雖: '虽', 然: '然', 夠: '够', 晚: '晚', 飯: '饭', 約: '约', 計: '计', 劃: '划', 週: '周', 末: '末' };
export const toSimplified = (s) => s.replace(/[一-鿿]/g, (c) => T2S[c] || c)
  .replace(/,\s*/g, '，').replace(/\?\s*/g, '？').replace(/!\s*/g, '！');   // Chinese uses full-width punctuation

// Convert the local model's ranking to the extension's common format:
// { emotion: one of 9, guess, also, tags[], suggestions[] }, and { emotion, note } for what you're typing
const GUESS = {
  平静: 'calm', 开心: 'happy', 伤心: 'let down', 生气: 'irritated', 焦虑: 'anxious',
  惊讶: 'surprised', 厌恶: 'put off', 疑问: 'curious', 关心: 'caring',
};
const TAG = {
  抗拒对话: 'not wanting to talk', 敷衍应付: 'brushing it off', 阴阳怪气: 'maybe sarcastic', 反对分歧: 'disagreeing',
  安慰对方: 'comforting you', 道歉缓和: 'apologising', 感谢: 'thanking', 想结束对话: 'wants to end the chat',
  认同对方: 'agreeing', 寻求倾听: 'wants to be heard', 寻求认同: 'seeking agreement',
};

// Reply suggestions: first what they want from the conversation (attitude); if no clear attitude, the emotion
const SUGG_EN = {
  寻求倾听: ['I’m here. What happened?', 'Take your time, I’m listening.', 'I’m a bit busy now, can I call you in ten minutes?'],
  寻求认同: ['I get why that bothered you.', 'What part bothers you the most?', 'I see it a bit differently, but I understand.'],
  想结束对话: ['Okay, get some rest.', 'Talk later!', 'Good night.'],
  感谢: ['Anytime.', 'Glad I could help.', 'Text me whenever.'],
  道歉缓和: ['It’s okay, don’t worry about it.', 'Thanks for saying that.', 'I was a bit upset too.'],
  抗拒对话: ['Okay, we don’t have to talk about it now.', 'I’m here when you want to.', 'Did I say something wrong?'],
  敷衍应付: ['Is everything okay?', 'You don’t seem very into this, all good?', 'No worries, we can talk later.'],
  阴阳怪气: ['Did I upset you?', 'I feel like you’re annoyed with me.', 'Can we talk about it properly?'],
  反对分歧: ['I see what you mean.', 'Do you feel like I’m not on your side?', 'I’m not taking sides, just saying how I feel.'],
  伤心: ['That sounds really hard.', 'What part is bothering you the most?', 'Do you want to talk about it?'],
  生气: ['What happened?', 'That would annoy me too.', 'Do you want to vent?'],
  焦虑: ['One thing at a time, it’s okay.', 'What are you most worried about?', 'Want me to help you think it through?'],
  开心: ['That’s amazing!', 'Tell me more!', 'So happy for you.'],
  惊讶: ['Right?! I didn’t expect that either.', 'Wait, what happened?', 'No way.'],
  厌恶: ['Yeah, that sounds awful.', 'What happened?', 'Ugh, I get it.'],
  疑问: ['Good question, let me check.', 'What do you think?', 'I’m not sure, what do you mean?'],
  关心: ['Thank you, that means a lot.', 'I’m okay, really.', 'You too, take care.'],
  平静: ['Sounds good.', 'And then?', 'Okay, talk later.'],
};
const SUGG_ZH = {
  寻求倾听: ['我在，发生什么了？你慢慢说。', '怎么啦？想说就说吧。', '我现在有点忙，十分钟后找你好吗？'],
  寻求认同: ['我懂你为什么不舒服。', '你最在意的是哪一点？', '我理解你，不过我的感受有点不一样。'],
  想结束对话: ['好，早点休息。', '那晚点聊～', '晚安。'],
  感谢: ['不客气～', '能帮上就好。', '随时找我。'],
  道歉缓和: ['没事，别放在心上。', '谢谢你这么说。', '我刚才也有点急。'],
  抗拒对话: ['好，那我们先不聊这个。', '你想说的时候我都在。', '是我说错什么了吗？'],
  敷衍应付: ['你还好吗？', '你是不是不太想聊这个？', '没关系，改天再聊。'],
  阴阳怪气: ['我是不是惹你不开心了？', '感觉你有点生我的气。', '我们好好说说？'],
  反对分歧: ['我明白你的意思了。', '你是觉得我没站在你这边吗？', '我不是在替谁说话，只是说说我的感受。'],
  伤心: ['听起来真的挺难受的。', '最让你难受的是哪一部分？', '想聊聊吗？'],
  生气: ['发生什么了？', '换我也会生气。', '想吐槽就吐槽吧。'],
  焦虑: ['别急，一件一件来。', '你现在最担心的是哪一点？', '要不要我陪你一起想想？'],
  开心: ['太好了！', '快说说！', '替你开心～'],
  惊讶: ['真的假的！', '等等，怎么回事？', '我也没想到。'],
  厌恶: ['确实挺离谱的。', '发生什么了？', '懂，换我也受不了。'],
  疑问: ['我查一下再告诉你。', '你怎么看？', '我不太确定，你是指什么？'],
  关心: ['谢谢你，我没事。', '真的还好～', '你也是，照顾好自己。'],
  平静: ['好的。', '然后呢？', '嗯嗯，晚点聊。'],
};
const STRONG = ['寻求倾听', '寻求认同', '想结束对话', '感谢', '道歉缓和', '抗拒对话', '阴阳怪气', '反对分歧', '敷衍应付'];
const isZh = (t) => /[一-鿿]/.test(t);

// emo / att: results of rank()
// (per-class score adjustments live in refs.json; see knn.js)
// A question the model is unsure about ("hey how was the presentation?") is read as curious
function prefer(emo, text) {
  if (/[?？]\s*$/.test(text) && emo[0].label !== '疑问' && emo[0].score < 0.3) {
    const q = emo.slice(0, 3).find(e => e.label === '疑问');
    if (q) return [q, ...emo.filter(e => e !== q)];
  }
  return emo;
}
const TAG_MARGIN = 0.02;   // an attitude tag is shown only when the first attitude is this far above the third

// Attitudes that are cold toward the other person: with one of these, the emotion can't be a warm one
const COLD = ['抗拒对话', '敷衍应付', '阴阳怪气'];
const WARM = ['开心', '关心', '惊讶', '疑问'];
function coldClear(att) {
  const a0 = att[0], a2 = att[2] || att[1];
  return COLD.includes(a0.label) && a0.score - a2.score >= 0.015 ? a0.label : '';
}
// "fine. do what you want" should not read as caring: move warm emotions below the cold ones
function consistent(emo, att) {
  if (!coldClear(att) || !WARM.includes(emo[0].label)) return emo;
  return [...emo.filter(e => !WARM.includes(e.label)), ...emo.filter(e => WARM.includes(e.label))];
}

export function toReading(text, emo0, att) {
  const emo = consistent(prefer(emo0, text), att);
  const top = emo[0].label, second = emo[1];
  const a0 = att[0], a1 = att[1];
  // Only show an attitude when it clearly wins (first well above third); otherwise no tag
  const a2 = att[2] || a1;
  const clear = a0.score - a2.score >= TAG_MARGIN;
  const tags = clear ? [a0.label] : [];
  if (clear && a1 && a0.score - a1.score < 0.006 && a1.score - a2.score >= 0.01) tags.push(a1.label);
  // When the attitude is clear (or the message is very short, like "mm" or "ok"), suggest by attitude; otherwise by emotion
  const key = STRONG.includes(a0.label) && (a0.score - a1.score >= 0.025 || (clear && text.trim().length <= 4) || coldClear(att)) ? a0.label : top;
  const sugg = (isZh(text) ? SUGG_ZH : SUGG_EN)[key] || SUGG_EN.平静;
  return {
    emotion: top,
    guess: GUESS[top],
    also: second && second.score >= Math.max(0.2, emo[0].score * 0.5) ? `or maybe ${GUESS[second.label]}` : '',   // emotion scores are probabilities
    tags: tags.map(t => TAG[t]).filter(Boolean),
    suggestions: sugg,
  };
}

export function toTone(text, emo0, att) {
  const emo = consistent(prefer(emo0, text), att);
  const clear = att[0].score - (att[2] || att[1]).score >= TAG_MARGIN;
  const top = emo[0].label, a = clear ? att[0].label : '';
  let note = '';
  if (top === '生气' || top === '厌恶') note = 'This might come across as sharp.';
  else if (a === '阴阳怪气') note = 'This might read as sarcastic.';
  else if (a === '敷衍应付' && text.trim().length <= 30) note = 'This might read as a little dismissive.';
  else if (a === '抗拒对话') note = 'This might sound like you want to stop talking.';
  return { emotion: top, note };
}

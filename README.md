# Read the Air

A Chrome extension for the moments in a chat when you can't tell how the other person feels, and aren't sure how your own words will land.

**Live demo (no install):** https://xuzhengyang035-svg.github.io/read-the-air-demo/

It reads the emotion and attitude behind the other person's message, suggests replies, tells you how your own message might come across, and keeps the words you typed and then deleted, so you can decide whether to keep them, burn them, or have them read back to you.

```
extension/              Chrome extension (Manifest V3)
  content.js              Runs in every page: finds the other person's messages, tracks the chat box, saves drafts
  background.js           Picks the engine (Claude → local model → lexicon), stores drafts, relays messages
  offscreen.html / .js    Hidden page that runs the local emotion model
  lib/knn.js              Local model: nearest labelled reference sentences + a small neural network
  lib/reading.js          Turns scores into emotion + attitude + reply suggestions + tone notes
  lib/emotions.js         Colours and face parameters for the 9 emotions
  lib/lexicon.json        Chinese emotion lexicon (last-resort fallback)
  models/refs.*           Embeddings of ~40,000 labelled Chinese and English reference sentences (16 MB)
  models/mlp_emotion.bin  Weights of the small emotion network (400 KB)
  models/Xenova/…         multilingual-e5-small embedding model (118 MB, not in the repo, downloaded on first use)
  sidepanel/              Side panel with four pages: Read / Call / Unsent / Sense
  vendor/                 transformers.js + onnxruntime (model), human (facial expression), matter.js (pebble physics)
backend/                Optional Node.js server: uses Claude for the readings when Anthropic credentials are set
start-backend.bat       Starts the backend on Windows
```

## Install
1. Open `chrome://extensions` and turn on **Developer mode** (top right).
2. Click **Load unpacked** and choose the `extension` folder.
3. Click the Read the Air icon in the toolbar to open the side panel.

After updating the code, click the reload button ↻ on the extension card **and reload any chat pages that are already open**.

To use it on local `file://` pages, open the extension's **Details** and turn on **Allow access to file URLs**.

### The model
The first time a message is read, the extension downloads the embedding model from Hugging Face (about 130 MB). After that it is cached by the browser and works offline. To bundle it instead, download `config.json`, `tokenizer.json`, `tokenizer_config.json` and `onnx/model_quantized.onnx` from [Xenova/multilingual-e5-small](https://huggingface.co/Xenova/multilingual-e5-small) into `extension/models/Xenova/multilingual-e5-small/`, keeping the same folder structure.

### Optional backend (Claude)
With Node.js installed and `ANTHROPIC_API_KEY` set, run `start-backend.bat` (or `npm start` in `backend/`). The extension then uses Claude, which reads rhetorical questions and sarcasm far better and writes suggestions for the specific message. The side panel shows `claude` in the top right instead of `local`. Optional environment variables: `PR_MODEL` (Claude model), `PR_STT=off` (disable speech recognition for the Call page).

## How it works

**Reading the other person (automatic)**
- When you click into a chat box, the extension reads the other person's latest message already on screen.
- After that, every new message that appears above the chat box is read, unless it is something you just sent or a right-aligned bubble (in most chat apps your own messages sit on the right). Timestamps and "seen"/"delivered" labels are ignored.
- On WhatsApp Web and Telegram Web it uses the sites' own markup, which is more reliable.
- If nothing was picked up, select the message and click **◐ Read the emotion**, or use the right-click menu.

**Choosing an emotion**
1. Backend running with Anthropic credentials → Claude.
2. Otherwise → the built-in local model. Everything runs on your computer; nothing is sent anywhere.
3. If the local model can't load → the Chinese lexicon.

The local model turns the message into a vector with multilingual-e5-small, then:
- **Emotion** (calm, happy, sad, angry, anxious, surprised, disgusted, curious, caring): a small neural network (384 → 256 → 9) trained on ~37,000 labelled sentences, averaged with the nearest-neighbour vote (the 15 closest reference sentences per emotion). Chinese uses the nearest neighbours alone, which were more accurate on Chinese.
- **Attitude** (wants to be heard, seeking agreement, wants to end the chat, brushing it off, not wanting to talk, sarcastic, disagreeing, agreeing, comforting, apologising, thanking): the 5 closest of ~3,600 reference sentences per attitude. A tag is shown only when one attitude clearly stands out.
- A few rules on top: a clearly cold or dismissive attitude can't come with a warm emotion ("fine. do what you want" is not *caring*), and an uncertain message ending in "?" reads as *curious*.
- Reply suggestions are templates for the detected attitude or emotion, in the language of the message.

Accuracy on held-out test sentences (top guess; 9 emotions, so chance is 11%):

| Test set | Before English data | Now |
|---|---|---|
| GoEmotions (Reddit comments) | 43% | 62% |
| EmpatheticDialogues (people telling a friend how they feel) | 38% | 64% |
| DailyDialog (everyday conversations) | 38% | 59% |
| Hand-written English chat messages (90) | 82% | 82% |
| Chinese Multi-Emotion (200) | — | 88% |
| Attitude: English dataset sentences / hand-written chat (66) | 47% / 86% | 70% / 88% |

These datasets are noisy (annotators often disagree), so 60% is close to what much larger fine-tuned models reach on them. Sarcasm is still the weakest point: "oh great, thanks for nothing" can read as thanks. With the Claude backend, readings use the context and are much better at this.

**Your own message**
While you type, the side panel shows how your words might read, with a note when they could come across as sharp, sarcastic or dismissive.

**Drafts**
- Only chat boxes are tracked: multi-line inputs and editable areas. Search fields, single-line forms and large documents (Google Docs etc.) are ignored.
- A draft is saved once you stop deleting for 1.5 seconds, and only if you removed enough (at least 8 characters in English, 3 in Chinese) and either cleared the box or removed close to half of it. Fixing a typo or deleting a word is not saved.
- If you send something almost identical to a draft saved a few minutes earlier (just reworded), that draft is removed: it was said after all.
- Reply suggestions you insert from the side panel are never saved as drafts, even if you switch between several of them. Your own words replaced by a suggestion are kept.

## Credits
| Feature | Project |
|---|---|
| Emotion data (English) | [GoEmotions](https://github.com/google-research/google-research/tree/master/goemotions) (Apache-2.0), [EmpatheticDialogues](https://github.com/facebookresearch/EmpatheticDialogues) (CC BY-NC 4.0), [DailyDialog](http://yanran.li/dailydialog) (CC BY-NC-SA 4.0), [iSarcasmEval](https://github.com/iabufarha/iSarcasmEval) (MIT) |
| Emotion data (Chinese) | [CPED](https://github.com/scutcyr/CPED) (Apache-2.0), [Simplified Chinese Multi-Emotion Dialogue](https://huggingface.co/datasets/zzhdbw/Simplified_Chinese_Multi-Emotion_Dialogue_Dataset) (Apache-2.0) |
| Sentence embeddings | [intfloat/multilingual-e5-small](https://huggingface.co/intfloat/multilingual-e5-small) (MIT), run with [transformers.js](https://github.com/huggingface/transformers.js) (Apache-2.0) |
| Facial expression | [vladmandic/human](https://github.com/vladmandic/human) (MIT) |
| Pebble physics | [Matter.js](https://github.com/liabru/matter-js) (MIT) |

Because two of the English datasets are licensed for non-commercial use, the reference files in `extension/models/` are for non-commercial use only.

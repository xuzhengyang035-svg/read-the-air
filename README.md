# Read the Air

A Chrome extension for the moments in a chat when you can't tell how the other person feels, and aren't sure how your own words will land.

**Live demo (no install):** https://xuzhengyang035-svg.github.io/read-the-air-demo/

It reads the emotion and attitude behind the other person's message, suggests replies, tells you how your own message might come across, and keeps the words you typed and then deleted, so you can decide whether to keep them, burn them, or have them read back to you.

```
extension/              Chrome extension (Manifest V3)
  content.js              Runs in every page: finds the other person's messages, tracks the chat box, saves drafts
  background.js           Picks the engine (Claude → local model → lexicon), stores drafts, relays messages
  offscreen.html / .js    Hidden page that runs the local emotion model
  lib/knn.js              Local model: compares a sentence embedding with labelled reference sentences
  lib/reading.js          Turns scores into emotion + attitude + reply suggestions + tone notes
  lib/emotions.js         Colours and face parameters for the 9 emotions
  lib/lexicon.json        Chinese emotion lexicon (last-resort fallback)
  models/refs.*           Embeddings of ~5,000 labelled Chinese and English reference sentences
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

The local model turns the message into a vector with multilingual-e5-small and compares it with ~5,000 labelled reference sentences. Each emotion (calm, happy, sad, angry, anxious, surprised, disgusted, questioning, caring) and each attitude (wants to be heard, seeking agreement, wants to end the chat, brushing it off, sarcastic, apologising, …) is scored by the average similarity of its three closest examples. Attitude tags are only shown when one clearly stands out. Reply suggestions are templates for the detected emotion or attitude, in the language of the message.

Reference sentences come from [CPED](https://github.com/scutcyr/CPED), the [Simplified Chinese Multi-Emotion Dialogue dataset](https://huggingface.co/datasets/zzhdbw/Simplified_Chinese_Multi-Emotion_Dialogue_Dataset), and hand-written Chinese and English examples. On a held-out Chinese test set the nearest-neighbour approach scored about 82%, against about 17% for the lexicon. English relies mostly on the hand-written examples and is less accurate.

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
| Sentence embeddings | [intfloat/multilingual-e5-small](https://huggingface.co/intfloat/multilingual-e5-small) (MIT), run with [transformers.js](https://github.com/huggingface/transformers.js) (Apache-2.0) |
| Facial expression | [vladmandic/human](https://github.com/vladmandic/human) (MIT) |
| Pebble physics | [Matter.js](https://github.com/liabru/matter-js) (MIT) |

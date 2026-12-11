# Perfect Reply

一个 Chrome 浏览器插件：在任何聊天网页上推测对方的情绪、给出回复建议，并把你删掉的话留下来，让你决定留下它、烧掉它，还是读给自己听。

```
extension/            Chrome 插件（MV3）
  content.js            在每个网页里运行：跟踪输入框、保存草稿、识别对方消息
  background.js         调用后端 / 离线词典，保存草稿
  sidepanel/            侧边栏
    sidepanel.js          推测页 + 页面切换
    mind.js               思绪页（乱飘的字、成形、留下 / 烧掉 / 读出来、石子物理）
    sense.js              感知页（摄像头表情、字和脸的对照、60 秒轨迹、语音输入）
  lib/emotions.js       9 种情绪的配色主题和表情参数（改界面颜色主要改这里）
  lib/lexicon.json      中文情绪词典（离线兜底，后端也用它）
  vendor/               human.esm.js（面部表情）、matter.min.js（石子物理）
  models/               人脸检测 / 网格 / 表情模型（本地，不联网）
backend/              Node.js 后端：有 Anthropic 凭据时用 Claude，否则用词典
bench/                几种情绪判断方法的对比测试（见 bench/RESULTS.md）
design/               界面草图
demo/chat.html        模仿微信的测试聊天页，带三个场景
```

## 安装插件
1. Chrome 打开 `chrome://extensions`，右上角打开「开发者模式」
2. 点「加载已解压的扩展程序」，选择 `extension` 文件夹
3. 在插件详情里打开「允许访问文件网址」（这样双击打开的 `demo/chat.html` 也能用）
4. 点工具栏上的 Perfect Reply 图标打开侧边栏

更新代码后：在 `chrome://extensions` 点插件卡片上的刷新按钮 ↻，再重新打开侧边栏。

## 启动后端（可选）
```
cd backend
npm install
npm start
```
设置了 `ANTHROPIC_API_KEY` 时用 Claude（默认 `claude-opus-5-5`，可用 `PR_MODEL` 改）；没有凭据或后端没开，自动用词典。侧边栏右上角显示当前用的是 `claude` / `lexicon` / `offline`。

## 拍摄用的 demo 网站
`demo/index.html`：左边是聊天窗口，右边是插件侧边栏（推测 / 思绪 / 感知），B 的消息按 `脚本.md` 的三个场景自动发出，一个人就能拍。

摄像头需要用本地服务器打开（直接双击打开时摄像头不能用）。在项目文件夹里运行：
```
py -3.12 serve.py 5174
```
然后用 Chrome 打开 http://localhost:5174/demo/index.html 。快捷键：`1` `2` `3` 切场景，`→` 让 B 发下一条，`A` 开关自动回复，`H` 隐藏控制条，`R` 清空草稿。

## 三个页面
- **推测**：上半是 TA（TA 说的话、情绪光团、「我猜 TA 有点…」、对话态度），中间那条线漂着你在这个网页上刚删掉的话，下半是你（正在写的话读起来像什么、三条回复建议，点一下替换输入框里的话）。整页配色跟着 TA 的情绪变。
- **思绪**：没处理的草稿是一团乱飘的字。把光标停在一个字上，那句话慢慢成形，然后会问你一个问题，你可以：
  - **留下**：变成一颗石子落到底部，可以拖起来扔，鼠标停上去能看到原话
  - **烧掉**：字变成余烬消失，草稿从本机删除，只记一次「已放下」
  - **读给自己听**：用语音读出来
- **感知**：开启 / 关闭摄像头。你的表情被读成一团会变脸的光，页面颜色跟着变；对照「你的字读起来像什么」和「你的脸更像什么」；60 秒情绪轨迹上标出你删掉某句话的时刻。也可以用语音输入。画面只在本机分析，不保存、不上传。

## 代码来源
| 功能 | 项目 |
|---|---|
| 面部表情 | [vladmandic/human](https://github.com/vladmandic/human)（MIT） |
| 石子物理 | [Matter.js](https://github.com/liabru/matter-js)（MIT） |
| 文字情绪 | Claude API（[@anthropic-ai/sdk](https://github.com/anthropics/anthropic-sdk-typescript)）+ 自制中文词典 |
| 语音 | 浏览器 Web Speech API |
| 设计参考 | Yin & Xiao, *The Words That Can't Be Shared: Exploring the Design of Unsent Messages*, CHI 2026；The Unsent Project；Go Rando；Data Selfie；Emojify |

## 通话模式（Call 页）

在网页版语音 / 视频通话（如 Google Meet、网页版 Zoom）的标签页里打开侧边栏 → Call → Start。

- **你的话**：麦克风 + Chrome 语音识别（需要联网）。说到一半停下（「但是我觉得你…」）、说完又收回（「我其实不想去，算了，都行」）、改口（「我是说…」）会被划掉，存进 Unsent。
- **对方说了什么**：录下这个标签页的声音，一句一句交给后端，用本机的 Whisper 模型转成文字（像语音输入，不上传），再推测情绪、给出「You could say」回复建议。需要先开后端：双击项目根目录的 `启动后端.bat`（或在 PowerShell 里依次运行 `cd backend`、`npm install`、`npm start`，Windows PowerShell 不支持 `&&` 连写）。第一次启动会下载约 250 MB 的模型；换小一点的模型：PowerShell 里先运行 `$env:PR_WHISPER="Xenova/whisper-base"` 再 `npm start`；关掉语音识别：`$env:PR_STT="off"`。
- **对方的语气**：同时分析音量、语速、音调，和这通电话里更早的时候比。没开后端时只有这一项。
- 开始前选好通话语言（中文 / English），对方和你的话都按这个语言识别。最好戴耳机，否则麦克风会听到对方的声音（插件会尽量去掉这种重复）。
- **沉默**：对方说完，你超过 6 秒没接话，记一段空白。
- **表情**：勾选摄像头后沿用 Sense 页的表情识别。
- **网页提示条**：通话网页底部的一条提示，点 × 可以隐藏。
- 通话过程中侧边栏要保持打开。挂断（End）后显示回看。
- 拍摄时可以在侧边栏按 F12 打开控制台，用 `PRCall.say('我其实不想去 算了 都行')` 模拟你说的话。

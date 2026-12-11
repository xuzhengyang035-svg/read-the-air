# Read the Air

一个 Chrome 浏览器插件：在聊天网页上推测对方的情绪和态度、给出回复建议，提醒你自己的话读起来像什么，并把你删掉没发的话留下来，让你决定留下它、烧掉它，还是读给自己听。

```
extension/              Chrome 插件（MV3）
  content.js              在每个网页里运行：自动找到对方的新消息、跟踪聊天输入框、保存草稿
  background.js           判断情绪（Claude → 本地模型 → 词典），保存草稿，转发消息
  offscreen.html / .js    看不见的后台页面，运行本地情绪模型
  lib/knn.js              本地模型：句子向量和参考例句比对
  lib/reading.js          把模型结果换成「情绪 + 态度 + 回复建议 + 语气提醒」
  lib/emotions.js         9 种情绪的配色和表情参数
  lib/lexicon.json        中文情绪词典（最后的兜底）
  models/refs.*           参考例句的向量（约 5000 句中英文，带情绪 / 态度标签）
  models/Xenova/…         句子向量模型 multilingual-e5-small（118 MB，不在仓库里，第一次用时自动下载）
  sidepanel/              侧边栏：Read / Call / Unsent / Sense 四页
  vendor/                 transformers.js + onnxruntime（运行模型）、human（面部表情）、matter.js（石子物理）
backend/                可选的 Node.js 后端：设置了 Anthropic 凭据时用 Claude 读情绪，效果最好
```

## 安装
1. Chrome 打开 `chrome://extensions`，右上角打开「开发者模式」
2. 点「加载已解压的扩展程序」，选择 `extension` 文件夹
3. 点工具栏上的 Read the Air 图标打开侧边栏

更新代码后：在 `chrome://extensions` 点插件卡片上的刷新按钮 ↻，**并刷新已经打开的聊天网页**。

第一次读情绪时，如果 `extension/models/Xenova/multilingual-e5-small/` 里没有模型，插件会从 Hugging Face 下载一次（约 130 MB），之后浏览器会缓存，离线也能用。想提前放好：从 [Xenova/multilingual-e5-small](https://huggingface.co/Xenova/multilingual-e5-small) 下载 `config.json`、`tokenizer.json`、`tokenizer_config.json`、`onnx/model_quantized.onnx`，按同样的目录结构放进去。

## 它怎么工作

**读对方的消息（自动）**
- 你点进一个聊天输入框后，插件开始看这个聊天窗口：输入框上方新出现的一段话，如果不是你刚发的、也不是靠右的气泡（大多数聊天软件里自己的消息靠右），就当作对方的新消息，自动读一遍。
- WhatsApp 网页版、Telegram 网页版用网站自己的标记，更准。
- 自动没读到时：选中对方的话，点弹出来的「◐ Read the emotion」，或者右键菜单。

**判断情绪**
1. 后端开着并且有 Anthropic 凭据：用 Claude，能读出反问、阴阳怪气背后的意思。侧边栏右上角显示 `claude`。
2. 否则用插件自带的本地模型（显示 `local`）：把句子变成向量，和约 5000 句带标签的中英文参考例句比，看最像哪种情绪（9 种）和哪种态度（想倾诉、想要认同、想结束聊天、敷衍、阴阳怪气……）。全部在本机运行，不联网。
3. 本地模型也加载不了时，用中文词典兜底。

本地模型的参考例句来自 [CPED](https://github.com/scutcyr/CPED)、[Simplified Chinese Multi-Emotion Dialogue](https://huggingface.co/datasets/zzhdbw/Simplified_Chinese_Multi-Emotion_Dialogue_Dataset)，加上自己写的中英文例句。几种方法的准确率对比：向量近邻（e5-small）约 82%，词典约 17%。

**保存草稿**
- 只跟踪聊天输入框：多行输入框或可编辑区域；搜索框、单行表单、Google Docs 这类大文档不跟踪。
- 删掉的部分够长（英文至少 8 个字符、中文至少 3 个字），并且整句删光、或者删掉了将近一半，停手 1.5 秒后存一次。改错别字、删一个词不会存。
- 发出去的话如果和几分钟内存的某条草稿几乎一样（只是改了改措辞），那条草稿会被删掉：它其实已经说出口了。

## 代码来源
| 功能 | 项目 |
|---|---|
| 句子向量模型 | [intfloat/multilingual-e5-small](https://huggingface.co/intfloat/multilingual-e5-small)（MIT），通过 [transformers.js](https://github.com/huggingface/transformers.js)（Apache-2.0）运行 |
| 面部表情 | [vladmandic/human](https://github.com/vladmandic/human)（MIT） |
| 石子物理 | [Matter.js](https://github.com/liabru/matter-js)（MIT） |

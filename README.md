# Zotero EchoRead

[中文](#readme-zh) · [English](#readme-en) · [下载插件 / Download XPI][releases] · [更新日志 / Changelog](CHANGELOG.md)

<a id="readme-zh"></a>

## 中文

在 Zotero 的 PDF 阅读器里，按 `Alt+R` 从当前句开始朗读。启用听读翻译后，读到哪一句，就同步显示哪一句的译文。遇到长句，选中原文就能看到句子成分、词组释义和整句翻译。选中一段时，浮窗会标出各句在段落中的作用。

![在 Zotero 中选中一句英文，原文下方按主语、谓语和介词短语对齐显示中文释义与整句译文。](docs/demo/selection-sentence.png)

两张演示图均来自 Zotero 11，使用自制 PDF 和预设的示例译文。实际翻译、音质和同步效果取决于你选用的服务。

### 安装与首次配置

需要 **Zotero 10.0.7 至 11.x**，以及有可选文字的 PDF。插件不附带服务账号、API Key 或语音模型。

1. 从 [Releases][releases] 下载 `.xpi`。在 Zotero 打开「工具 → 插件」，点击齿轮，选择「从文件安装插件」。
2. 打开「设置 → Zotero EchoRead」。在「阅读 → 服务发送范围」查看会发送哪些内容，确认后再启用服务。右上角的「设置语言」可跟随 Zotero 或选择简体中文、English，不影响译文语言。
3. **只想查词或翻译**，在「翻译」填入兼容 OpenAI Chat Completions 的服务地址、API Key 和模型。在「阅读」中关闭「仅划选时自动发音」即可静默查词。
4. **想听读**，在「语音」选择下表中的一种协议，填入对应配置，选择音色。只听原文时可在「翻译」页关闭「听读时显示上下文翻译与词义」。
5. 点击页尾「保存」应用所有标签页的更改。插件管理器中的 EchoRead 描述也会随设置语言更新。

从使用占位更新地址的旧版升级，请手动安装一次公开版 XPI。插件 ID 保持不变，后续版本通过[更新清单][updates]检查更新。

| 语音服务 | 配置和跟随方式 |
| --- | --- |
| Fish Audio | 填写密钥和模型，获取音色后按语言选择。服务提供有效时间戳时可逐词或按短语跟随。 |
| OpenAI Realtime | 选择 Realtime 协议、模型和音色，按句跟随。 |
| OpenAI-compatible Speech | 使用兼容 `/audio/speech` 的服务，按句跟随。 |
| IndexTTS | 自行部署 [IndexTTS bridge](services/index-bridge/README.md)，配置令牌、模型和获授权的参考音色，按句跟随。 |

语音与翻译可分别保存多套配置。单击模型框选择模型，双击或按 `F2` 手动输入。切换服务地址后需重新填写对应密钥。

### 阅读操作

| 操作 | 默认按键或手势 |
| --- | --- |
| 开始或暂停 | `Alt+R`。有选区时从对应句开始，否则从当前可见正文开始。 |
| 上一句、下一句、重听 | `[`、`]`、`'` |
| 跳到指定句 | 听读期间按住 `Ctrl`，单击原文 |
| 查词、看语法或段落结构 | 双击单词，或拖选句子、段落 |
| 关闭浮窗或停止听读 | `Esc` 优先关闭浮窗，再按一次停止听读 |

- 「听读翻译」「划词翻译」「仅划选时自动发音」可以分别开关。关闭划词翻译后，单独划选仍可能发音。发音默认跳过中文，留空「不发音的语言」可允许所有语言。
- 翻译目标和排除的文献语言默认都是 `zh`。中文文献默认跳过翻译。需要繁体中文译文时可把目标改成 `zh-Hant`。
- 一次最多划选 6,000 个字符，单独发音最多 4,096 个字符。语法分析只处理完整句子。部分请求失败时，点击「重试」可保留已经得到的结果。
- 没有响应时，先确认 PDF 可选中文字，再检查服务发送范围、语言排除项、模型和密钥。扫描件需要可用的文字层。

![选中一个段落后，原文下方显示背景、观点、问题和目的，底部显示整段翻译。](docs/demo/selection-paragraph.png)

### 数据与隐私

- 朗读会向所选语音服务发送当前句及预取的后续句子。单独划选发音仅发送选中的文字。声音由 AI 合成。
- 翻译与结构分析会按功能发送目标文字、相邻上下文和词表。整段翻译本身只发送选区，分析和后续逐句预取可另发请求。关闭浮窗后，已经开始的预取仍可能继续。外部服务可能按用量收费。
- 密钥保存在本机登录管理器中。登录管理器不可用时，插件会提示密钥仅在当前会话有效。提交问题前请检查截图和复制的诊断信息，移除文献原文、模型返回和个人信息。

### 开发

使用 Node.js 22.12+ 和 Python 3，CI 使用 Node.js 24。`npm run check` 包括类型检查和自动测试。`npm run test:bridge` 用模拟服务测试可选桥接程序。

```sh
npm ci
npm run check
npm run test:bridge
npm run build
```

构建生成 `build/` 下的 XPI、对应源码 ZIP 和 SHA-256 校验文件，并更新根目录的 `updates.json`。新增或移除仓库文件时同步检查 [源码包清单](scripts/source-files.txt)。`npm run test:native` 使用独立的 Zotero 配置、临时文库、合成 PDF 和模拟服务，会测试系统剪贴板复制操作。可用 `ZOTERO_BIN` 指定 Zotero 可执行文件。

<a id="readme-en"></a>

## English

EchoRead reads PDFs aloud in Zotero. Turn on translations to see each sentence’s translation as you hear it. Double-click a word for its meaning in context. Select a sentence to see how the phrases fit together, or select a paragraph to see what each sentence contributes. The screenshots above use a synthetic PDF and sample responses in Zotero 11. The settings pane follows Zotero or lets you choose English or Simplified Chinese. Reader controls and some service messages remain in Chinese.

### Install and configure

1. Use **Zotero 10.0.7 through 11.x** and a PDF with selectable text. Download the `.xpi` from [Releases][releases]. In Zotero, open Tools → Plugins → gear menu → Install Plugin From File.
2. Open Settings → Zotero EchoRead. Select English in **Settings language** (设置语言) if needed. Under **Reading → Data sharing**, check what is sent to the selected services and opt in if you agree.
3. For translation only, configure a Chat Completions-compatible endpoint, API key and model in **Translation**. For silent lookups, turn off **Speak selected text** in **Reading**.
4. For listening, use **Speech** to choose Fish Audio, OpenAI Realtime, an OpenAI-compatible speech endpoint or a separately hosted [IndexTTS bridge](services/index-bridge/README.md). Pick a voice. For speech alone, turn off **Show translations and word meanings while reading** in **Translation**. Fish Audio can follow words or phrases when it provides usable timestamps. The other protocols follow sentences.
5. Click **Save** at the bottom to apply changes across all tabs. The plugin manager description updates as soon as you save the settings language. Your translation target stays the same.

Older builds with a placeholder update address require one manual installation. The add-on ID is unchanged. Future releases use the [update feed][updates].

### Read and translate

Press `Alt+R` to start or pause. Use `[` and `]` to move between sentences, `'` to repeat and `Ctrl` + click to jump. `Esc` closes the popup first and then stops playback. Reading translation, selection translation and automatic selection speech have separate switches.

Translation defaults to Simplified Chinese. Chinese documents are excluded from translation by default. Set the target language to a code such as `en`, `ja` or `zh-Hant`. Selection translation accepts up to 6,000 characters. Standalone pronunciation accepts up to 4,096. For partial failures, retry the failed section without selecting the text again.

### Data and development

You supply the services and credentials. AI speech providers receive sentences, including prefetched ones, or the selected text for standalone pronunciation. Translation and analysis can send text, surrounding context and word lists. Prefetching may continue after you close a popup. Provider charges may apply. Keys use the local login manager, with a session-only fallback. Remove document text, model output and personal information from diagnostics before sharing.

Use Node.js 22.12+ and Python 3. Run the commands in the development section above. The build writes the XPI, matching source archive and checksums under `build/` and refreshes `updates.json`. Review [the source inventory](scripts/source-files.txt) when adding or removing files. Optional native tests launch a separate Zotero profile and exercise clipboard operations with synthetic content.

## 许可与致谢 / License and credits

[AGPL-3.0-only](LICENSE) · [第三方来源与许可 / Third-party notices](THIRD_PARTY.md)

感谢 [Zotero-OpenReader](https://github.com/xujialiu/Zotero-OpenReader) 的语音服务接入示例，以及 [zotero-ai-sidebar](https://github.com/zhi-11/zotero-ai-sidebar) 的上下文翻译与阅读器交互设计。See the notices for the adapted prompt and analysis layout.

[releases]: https://github.com/pasiooooo/zotero-echoRead/releases/latest
[updates]: https://raw.githubusercontent.com/pasiooooo/zotero-echoRead/main/updates.json

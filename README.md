# Zotero EchoRead

[中文](#readme-zh) · [English](#readme-en) · **[下载 2.0.2 / Download XPI][xpi]** · [所有版本 / Releases][releases] · [更新日志 / Changelog](CHANGELOG.md)

**在 Zotero 里听读 PDF，读到哪一句，就看到哪一句的翻译。**

Listen to a PDF in Zotero and see each sentence’s translation as you hear it.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/demo/listening-dark.png">
  <img src="docs/demo/listening-light.png" alt="EchoRead 在 PDF 中逐词高亮，显示 take into account 的短语释义和当前句译文。EchoRead highlights the current word and shows the phrase meaning and sentence translation.">
</picture>

<a id="readme-zh"></a>

## 中文

按 `Alt+R` 开始听读。上图读到 `into` 时，EchoRead 把 `take into account` 合起来解释为「把……考虑在内」，下方保留整句译文。想细看一个词，双击就能查本地词典。遇到长句或整段文字，拖选原文可看句子成分或段落结构。

> 本页截图来自 Zotero 11，使用自制 PDF 和预设译文。逐词跟随需要语音服务提供可用的时间戳。实际音质、翻译和等待时间取决于所选服务。

### 安装与升级

支持 **Zotero 10.0.7 至 11.x**。请使用能选中文字的 PDF，扫描件需要先有文字层。

1. [下载 Zotero-EchoRead-2.0.2.xpi][xpi]。在 Zotero 打开「工具 → 插件」，点击齿轮，选择「从文件安装插件」。
2. 打开「设置 → Zotero EchoRead」。右上角的「界面语言」可跟随 Zotero，或选择简体中文、English。插件管理器中的描述随之更新，译文语言另设。
3. 按下表选择需要的功能。使用外部服务前，在「阅读 → 服务发送范围」查看并确认要发送的内容。**只查本地词典无需服务账号或 API Key。**

| 想做什么 | 如何设置 |
| --- | --- |
| 边听边看翻译 | 在「语音」配置服务和音色。在「翻译」填入兼容 OpenAI Chat Completions 的服务地址、密钥与模型，开启「听读时显示上下文翻译与词义」。 |
| 只听原文 | 配置语音服务，关闭「听读时显示上下文翻译与词义」。 |
| 看语境释义、句法或段落结构 | 配置翻译服务，开启「翻译 → 鼠标划词翻译与结构分析」。静默查词时关闭「阅读 → 仅划选时自动发音」。 |
| 离线查词和听发音 | 在「服务发送范围」取消勾选「允许向所选服务发送内容」，关闭「鼠标划词翻译与结构分析」。在「阅读 → 划选与查词」打开「显示本地词典释义」并选词典。要听发音，开启「仅划选时自动发音」和「单词本机快读」。 |

**从 1.5.2 或 2.0.x 升级**可直接覆盖安装，保留已有配置。自 2.0.2 起，「本机快读」更名为「单词本机快读」，只控制单个词。开启划选发音且已授权时，选中两个词或更多文字会优先使用所选语音服务。连续听读不受影响。旧版若使用占位更新地址，手动安装一次即可切换到[公开更新清单][updates]。

### 听读与快捷键

| 默认操作 | 听读中或已暂停 | 单独划词时 |
| --- | --- | --- |
| `Alt+R` | 开始、暂停或继续 | 从选区所在句开始听读 |
| `[` / `]` | 上一句 / 下一句 | 上一个 / 下一个词或词组，选区和释义一起更新 |
| `'` | 重听当前句 | 重听当前选区 |
| `Ctrl` + 单击 | 跳到点击的句子 | — |
| `Esc` | 先关闭浮窗，再停止听读 | 结束查词 |

没有选区时，`Alt+R` 从当前可见正文开始。**优先流畅播放**默认开启。启用听读翻译后，首句、手动跳转和重听会等译文。自动续读时，音频就绪后最多再等 1.5 秒。迟到的译文只会补到仍在读的那一句。需要每句都等译文时，在「翻译」关闭此选项。

在「翻译 → 词义模式」选择按词或词组显示释义。试着在 `Our models take into account the effects of temperature on rock deformation.` 中选中 `models`，然后按 `]`。

| 词义模式 | 选中的原文 |
| --- | --- |
| 单个词（默认） | `take` |
| 允许按语义组合词组 | `take into account` |

手动选中已识别的完整短语，本次查词也会按词组移动。导航复用本地匹配和已有释义，无需额外请求模型来决定移动几词。

「优先合并的短语」可以留空。插件用 [WordNet 3.0][wordnet] 的 14,859 条英文多词表达、常见词形、学术术语和段内定义的缩写识别短语。翻译模型也可以在同一次请求中补充组合。需要优先识别专业术语时，可填 `dynamic rupture front, calibration drift`。每套翻译配置最多 64 个短语，每个 2–8 词、最长 96 字符。只合并当前句中连续出现的原文，未匹配的自定义短语留在本机。

### 本地词典和发音

**连接词典**　先在「阅读 → 划选与查词」打开「显示本地词典释义」（默认关闭）。支持[欧路词典可导入的 MDict 格式][eudic]，词典和录音需自行提供。

1. 点「选文件夹」，选择直接包含 `.mdx` 的目录。若有多个词典，点「选词典」指定 `.mdx`。仅有 MDX 也可查文字。
2. 插件优先配对同名 `.mdd`。目录里只有一对 MDX 和 MDD 时，文件名可以不同。也可以通过「配套 MDD」单独指定资源文件。
3. 查看文件名、样本词条和录音检测结果。选错目录时会保留原词典。更换磁盘文件后点「重新检测」。样本检测通过不代表每个词都有录音。

**查词**　有词条时，它会显示在语境翻译上方。未收录时自动隐藏，翻译和发音按各自设置继续。只开本地查词时，未命中不弹空窗，仍可用 `[` 和 `]` 继续移动。关闭「显示本地词典释义」会收起相关选项，已选词典的录音仍可用于单词本机快读。

**单个词**　「单词本机快读」默认开启。划选英文单词时，先找词典录音。「尝试其他口音和词形」默认开启。若首选美音而词典只收英音，会播放英音。若选中 `studies` 而只有 `study` 的录音，会播放 `study`，并在浮窗标明实际词头和口音。关闭此选项后只按原词匹配录音文件名。没有可用录音时改用本机语音。关闭「单词本机快读」后，单词也使用所选语音服务。

**词组、句子和段落**　选中 `take into account` 时，即便浮窗把它作为一个短语显示，发音也会使用你配置的语音服务和音色。按 `[`、`]` 切到短语或按 `'` 重播时同样适用。若未授权、未配置服务，或请求、解码在播放前失败，改用本机已安装的对应语言语音。若已开始播放，中断后不会自动从头再读。

<details>
<summary>词典样式、朗文交互与自备录音</summary>

- 请保留词典附带的样式、字体和图片等本地文件。词条在隔离视图中显示，支持本地词条跳转和返回。「词典自适应深色模式」默认跟随 Zotero，关闭后保留词典原配色。
- 朗文 LDOCE5++ 支持展开词族、语料、搭配和同义词，切换中文与放大插图。开启划选发音和单词本机快读后可点击音标播放词典原音。有英美两套录音时，连续点击会从首选口音开始交替播放。
- 插件不执行词典自带脚本，也不加载词条中的远程资源。不同版本的样式和交互可能有差异。目前不支持 L2D、BGL。部分受限词典或缺少词头录音的版本可能无法使用。
- 也可用「选文件夹」连接按小写单词命名的录音，例如 `water.mp3`、`us/water.mp3` 或 `uk/water.ogg`。支持 MP3、OGG、WAV、M4A，单条不超过 1 MiB，能否播放取决于 Zotero 的解码器。

</details>

### 划选翻译与结构分析

拖选完整句子，按原文位置查看句子成分、各部分含义和整句翻译。

![选中一个英文句子，查看主语、谓语和介词短语及其对应释义。](docs/demo/selection-sentence.png)

选中一段，可查看各句在段落中的作用和整段译文。

![段落分析标出背景、观点、问题和目的，并在下方显示整段翻译。](docs/demo/selection-paragraph.png)

### 服务与设置

| 语音服务 | 设置与跟随方式 |
| --- | --- |
| Fish Audio | 配置密钥、模型和音色。返回有效时间戳时支持逐词高亮和短语释义。常速且支持 MP3 分帧解码时可边接收边播放。 |
| OpenAI Realtime | 选择 Realtime 协议、模型和音色，按句跟随。 |
| OpenAI-compatible Speech | 使用兼容 `/audio/speech` 的服务，按句跟随。 |
| IndexTTS | 自行部署 [IndexTTS bridge][bridge]，配置令牌、模型和获授权的参考音色，按句跟随。 |

- 语音和翻译可以分别保存多套配置。单击模型框选择模型，双击或按 `F2` 手动输入。切换服务地址后需要重新填写对应密钥。
- 设置自动保存。当前设置页用 `Ctrl+Z` 撤销，`Ctrl+Shift+Z` 或 `Ctrl+Y` 重做，macOS 使用 `⌘`。正在编辑的文字优先使用输入框撤销。最多保留 30 步，关闭设置页即清空，历史不含密钥。
- 默认译为简体中文，中文文献默认跳过翻译。目标语言可设为 `en`、`ja` 或 `zh-Hant`。划选发音默认跳过中文，清空「不自动发音的语言」可允许所有语言。
- 划选翻译最多 6,000 个字符，单独发音最多 4,096 个字符。部分请求失败时可点「重试」，保留已有结果。没有响应时请检查 PDF 文字层、服务发送范围、语言排除项、模型与密钥。

### 数据与隐私

- 插件在本机保存词典路径和口音偏好，不上传词典正文、样式或录音。完全离线时，请取消服务发送授权并关闭划词翻译。
- 授权后，连续听读向语音服务发送当前句及预取的后续句。划选发音只发送选区。即使开启「单词本机快读」，词组、句子和段落也会发给语音服务。关闭此选项还会发送单个词。服务朗读使用 AI 合成语音。
- 翻译和分析可能发送原文、相邻上下文与词表。整段翻译只发送选区，结构分析和逐句预取可另发请求。关闭浮窗后，已开始的预取仍可能继续。同一文献相同位置的查词和近期重听可复用内存中的结果。外部服务可能按用量收费。
- 密钥存入本机登录管理器，不可用时会提示仅当前会话有效。分享截图或诊断信息前，请移除文献原文、服务返回和个人信息。

<a id="readme-en"></a>

## English

Press `Alt+R` to listen while you read. In the screenshot above, EchoRead highlights `into`, explains `take into account` as one phrase and keeps the whole sentence’s translation in view. Double-click a word for a dictionary entry, select a sentence to explore its grammar or select a paragraph to see how the argument develops.

The screenshots show Zotero 11 with a synthetic PDF and sample translations. Word tracking requires timestamps from the speech provider. Translation quality, latency and voice quality depend on your services.

### Install and upgrade

1. Use **Zotero 10.0.7 through 11.x** and a PDF with selectable text. [Download Zotero-EchoRead-2.0.2.xpi][xpi]. Open Tools → Plugins → gear menu → Install Plugin From File.
2. Open Settings → Zotero EchoRead. **Interface language** controls the settings and the description in the plugin manager. Choose English, Simplified Chinese or Follow Zotero. The translation target is separate. Some reader controls and service messages remain in Chinese.
3. Choose a workflow below. Before using external services, review **Reading → Data sharing** and opt in. **Offline dictionary lookup needs no account or API key.**

| Goal | Setup |
| --- | --- |
| Listen with translations | Choose a provider and voice in **Speech**. In **Translation**, enter a Chat Completions-compatible endpoint, API key and model. Enable **Show translations and word meanings while reading**. |
| Listen without translation | Configure **Speech** and turn off **Show translations and word meanings while reading**. |
| Translate and analyze a selection | Configure **Translation** and enable **Translate and analyze selected text**. For silent lookup, turn off **Reading → Speak selected text**. |
| Look up words offline | Clear **Allow sending content to selected services** under **Data sharing** and turn off **Translate and analyze selected text**. Enable **Reading → Selection and dictionary → Show local dictionary entries** and select a dictionary. For pronunciation, enable **Speak selected text** and **Use a local voice for single words**. |

**Upgrading from 1.5.2 or 2.0.x** keeps your profiles. In 2.0.2, **Use a local voice** becomes **Use a local voice for single words**. With selection speech and data sharing enabled, two or more words use your selected speech service first. Continuous reading is unchanged. Older builds with a placeholder update address need one manual installation to switch to the [public update feed][updates].

### Listening and shortcuts

| Default | Playing or paused | Looking up a selection |
| --- | --- | --- |
| `Alt+R` | Start, pause or resume | Start reading at the selected sentence |
| `[` / `]` | Previous / next sentence | Select and look up the previous / next word or phrase |
| `'` | Repeat the sentence | Replay the selection |
| `Ctrl` + click | Jump to that sentence | — |
| `Esc` | Close a popup first, then stop | End lookup |

Without a selection, playback starts at the visible text. When reading translation is enabled, the first sentence, jumps and replays wait for translation. **Prioritize smooth playback** is on by default. On automatic advance, ready audio waits up to 1.5 seconds. A late translation appears only while its sentence is current. Turn the option off under **Translation** to wait every time.

**Try phrase mode.** In `Our models take into account the effects of temperature on rock deformation.`, select `models` and press `]`. With **Translation → Word meanings → Single words** (the default), you land on `take`. Choose **Allow meaningful phrases** to select `take into account`. Selecting a recognized phrase manually also enables phrase navigation for this lookup. Navigation uses local matches and existing meanings without an extra model request.

Leave **Preferred phrases** empty for automatic matching. EchoRead uses 14,859 English expressions from [WordNet 3.0][wordnet], inflected forms, built-in terms and initialisms defined in the paragraph. The model can identify additional phrases in the same translation request. To prioritize your terms, enter a list such as `dynamic rupture front, calibration drift`. Each profile accepts up to 64 phrases of 2–8 words and up to 96 characters each. Only contiguous matches are grouped. Unmatched custom phrases stay local.

### Local dictionaries and pronunciation

**Connect your files.** Enable **Show local dictionary entries** (off by default) in **Reading → Selection and dictionary**. EchoRead supports the [MDict format accepted by Eudic][eudic]. You supply the dictionary and recordings.

1. Choose **Folder…** for a directory containing an `.mdx` file. Use **MDX…** to choose from multiple dictionaries. An MDX alone can provide text.
2. EchoRead pairs an `.mdd` with the same name or the only MDX/MDD pair in a folder, even if their names differ. You can also select a companion archive with **MDD…**.
3. Check the filenames, sample lookup and recording status. A failed selection keeps your previous dictionary. Use **Recheck** after replacing files. Individual words may still lack entries or recordings.

**Look up a word.** Entries appear above the contextual translation. A missing entry leaves translation and speech intact. In dictionary-only mode there is no empty popup, and `[` and `]` still work. Turning off **Show local dictionary entries** hides the related controls and keeps your recordings available to the local voice.

**Single words.** **Use a local voice for single words** is on by default. English words use dictionary recordings first. **Try other accents and word forms** is on by default. A British clip can play if you requested American and only British is available. If only `study` has a recording for `studies`, the popup identifies the recorded headword and accent. Turn this option off to match filenames to the selected word only. Missing clips use a system voice. Turn off **Use a local voice for single words** to use your speech service for single words too.

**Phrases, sentences and paragraphs.** Selecting `take into account` uses your configured service and voice even when it appears as one phrase in the popup. This also applies to `[`, `]` and replay with `'`. If sharing is off, the service is unconfigured, or synthesis or decoding fails before playback, EchoRead uses an installed voice for that language. An interrupted clip won’t restart from the beginning.

<details>
<summary>Dictionary appearance, Longman features and folders of recordings</summary>

- Keep the dictionary’s styles, fonts and images with the index. An isolated view supports local cross-references and back navigation. **Adapt dictionary to dark mode** follows Zotero by default. Turn it off for the original colors.
- For LDOCE5++, expand word families, corpus examples, collocations and thesaurus sections, show Chinese or enlarge illustrations. Enable **Speak selected text** and **Use a local voice for single words** to play dictionary recordings by clicking the phonetics. Successive clicks alternate available US and UK recordings, starting with your preferred accent.
- EchoRead does not run dictionary scripts or load remote assets from entries. Other editions may look or behave differently. L2D and BGL are unsupported. Restricted files and editions without headword recordings may have limited functionality.
- **Folder…** also accepts lowercase audio filenames such as `water.mp3`, `us/water.mp3` and `uk/water.ogg`. MP3, OGG, WAV and M4A are supported up to 1 MiB per recording, subject to Zotero’s decoders.

</details>

### Services and settings

- **Fish Audio** supports word highlights and phrase meanings with usable timestamps. Normal-speed playback can start as audio arrives when MP3 frame decoding is available. **OpenAI Realtime**, **OpenAI-compatible Speech** (`/audio/speech`) and a self-hosted [IndexTTS bridge][bridge] follow sentences. Use reference voices you have permission to use.
- Keep multiple speech and translation profiles. Click a model field to select a model, or double-click or press `F2` to type one. Changing an endpoint requires re-entering the key.
- Changes save automatically. Press `Ctrl+Z` to undo, `Ctrl+Shift+Z` or `Ctrl+Y` to redo (use `⌘` on macOS). Unfinished text edits use the input’s undo. The pane keeps up to 30 changes until it closes. Keys are excluded.
- Translation defaults to Simplified Chinese and skips Chinese documents. Set **Translate into** to a code such as `en`, `ja` or `zh-Hant`. Selection speech skips Chinese by default. Clear **Skip speech for** to allow all languages.
- Selection translation accepts up to 6,000 characters. Standalone pronunciation accepts up to 4,096. Retry a failed section without losing available results. If nothing happens, check the PDF text layer, data sharing, excluded languages, model and credentials.

### Data and privacy

EchoRead stores dictionary paths and your accent preference locally. It does not upload dictionary entries, styles or recordings. For fully offline lookup, turn off data sharing and selection translation.

Speech services receive the current sentence and prefetched sentences for AI narration. With sharing enabled, selection speech sends only the selected text. This includes multi-word selections even when local voice is on. Turning that option off also sends single words. Translation and analysis may send text, nearby context and vocabulary. Paragraph translation sends the selection itself. Analysis and sentence prefetching can make separate requests. Prefetching may continue after a popup closes. Recent lookups in the same context and nearby replays can reuse in-memory results. Provider charges may apply.

Keys use the local login manager, with a session-only fallback. Remove document text, model output and personal information before sharing screenshots or diagnostics.

<a id="development"></a>

## 开发与验证 / Development

使用 Node.js 22.12+ 和 Python 3，CI 使用 Node.js 24。`npm run check` 执行类型检查和自动测试，`npm run test:bridge` 用模拟服务测试可选桥接程序。

Use Node.js 22.12+ and Python 3. CI uses Node.js 24. Run the type checks, unit tests and optional bridge tests before building.

```sh
npm ci
npm run check
npm run test:bridge
npm run build
```

构建产物包括 `build/` 中的 XPI、源码 ZIP 和 `SHA256SUMS.txt`，并更新根目录的 `updates.json`。增删文件时同步维护[源码包清单][inventory]。`npm run test:native` 使用独立 Zotero 配置、临时文库、合成 PDF 和模拟服务，复制测试会写入系统剪贴板。可用 `ZOTERO_BIN` 指定程序路径。

The build writes the XPI, source ZIP and `SHA256SUMS.txt` under `build/` and updates `updates.json`. Keep the [source inventory][inventory] in sync when adding or removing files. `npm run test:native` uses a separate Zotero profile, temporary library, synthetic PDF and mock services. Its copy tests use the system clipboard. Set `ZOTERO_BIN` to override the executable path.

## 许可与致谢 / License and credits

[AGPL-3.0-only](LICENSE) · [第三方来源与许可 / Third-party notices](THIRD_PARTY.md)

感谢 [Zotero-OpenReader](https://github.com/xujialiu/Zotero-OpenReader) 的语音服务接入示例，以及 [zotero-ai-sidebar](https://github.com/zhi-11/zotero-ai-sidebar) 的上下文翻译与阅读器交互设计。See the notices for the adapted prompt and analysis layout.

[xpi]: https://github.com/pasiooooo/zotero-echoRead/releases/download/v2.0.2/Zotero-EchoRead-2.0.2.xpi
[releases]: https://github.com/pasiooooo/zotero-echoRead/releases
[updates]: https://raw.githubusercontent.com/pasiooooo/zotero-echoRead/main/updates.json
[bridge]: services/index-bridge/README.md
[inventory]: scripts/source-files.txt
[wordnet]: https://wordnet.princeton.edu/
[eudic]: https://dict.eudic.net/areas/gitbook/1/shi-yong-zhi-yin/tian-jia-kuo-chong-ci-ku.html

# Changelog

[Release note guide / 发布说明规范](docs/release-notes.md)

The public update feed starts with 1.5.1. Earlier packages are not distributed in this repository.

1.5.1 起使用公开版更新清单。此前的条目记录早期版本的功能变化，历史附件不随本仓库分发。

[2.0.2]: https://github.com/pasiooooo/zotero-echoRead/releases/tag/v2.0.2
[2.0.1]: https://github.com/pasiooooo/zotero-echoRead/releases/tag/v2.0.1
[2.0.0]: https://github.com/pasiooooo/zotero-echoRead/releases/tag/v2.0.0
[1.5.2]: https://github.com/pasiooooo/zotero-echoRead/releases/tag/v1.5.2
[1.5.1]: https://github.com/pasiooooo/zotero-echoRead/releases/tag/v1.5.1

## [Unreleased]

## [2.0.2] - 2026-12-27

### English

#### Privacy

- **Data sharing** — With sharing and selection speech enabled, selected phrases, sentences and paragraphs go to the speech provider even when local voice is enabled for single words. Dictionary entries and recordings stay on your device. Continuous reading is unchanged.

#### Changed

- **Selection speech** — Two or more words use your configured speech provider and voice first. The same rule applies to phrases reached with `[` or `]` and to replay with `'`.
- **Use a local voice for single words** — This renamed option controls single words only. When enabled, English words use dictionary recordings first and a system voice for missing recordings. Turn it off to use your speech service for single words too. Clicking a phonetic symbol still plays the dictionary recording.

#### Improved

- **Device fallback** — Multi-word selections use an installed voice when sharing is off, the service is unconfigured or playback fails to start. Switching or closing the selection cancels pending speech. Interrupted audio won’t automatically restart from the beginning.

[Download the 2.0.2 XPI][xpi202] · [User guide][guide202en]

### 简体中文

#### 隐私

- **发送范围**　已授权并开启划选发音时，即使开启单词本机快读，选中的词组、句子和段落也会发给语音服务。词典内容和录音留在本机。连续听读不变。

#### 变更

- **划选发音**　选中两个词或更多文字时，词组、句子和段落优先使用所选语音服务和音色。用 `[`、`]` 切到短语或按 `'` 重播也遵循同一规则。
- **单词本机快读**　原「本机快读」开关只控制单个词。开启时，英文单词先用词典录音，没有录音时用本机语音。关闭后，单词也使用所选语音服务。点击词典音标仍播放对应录音。

#### 改进

- **本机语音兜底**　选中多个词时，若未授权、未配置语音服务，或服务在播放前失败，会改用本机已安装的对应语言语音。切换或关闭选区会取消旧请求。已经开始播放的内容中断后不会自动从头重读。

[下载 2.0.2 安装包][xpi202] · [使用说明][guide202]

[xpi202]: https://github.com/pasiooooo/zotero-echoRead/releases/download/v2.0.2/Zotero-EchoRead-2.0.2.xpi
[guide202]: https://github.com/pasiooooo/zotero-echoRead/blob/v2.0.2/README.md#readme-zh
[guide202en]: https://github.com/pasiooooo/zotero-echoRead/blob/v2.0.2/README.md#readme-en

## [2.0.1] - 2026-12-27

### English

#### Improved

- **Selection translation** — The popup opens clear of the selection and Zotero’s toolbar. Translation, analysis and speech status can arrive separately without switching sides.
- **Word and phrase navigation** — Press `[` or `]` to update the open popup in place. It stays put on the same line when space allows and adjusts on a new line or page, or if the toolbar gets in the way.
- **Local dictionaries** — Consecutive lookups reuse the dictionary frame and its styles. Late results cannot replace the current entry, and a missing entry still hides the dictionary.

[Download the 2.0.1 XPI][xpi201] · [User guide][guide201en]

### 简体中文

#### 改进

- **划选翻译**　浮窗首次出现时会避开选中的文字和 Zotero 原生工具栏。译文、句子分析和发音状态陆续返回时，内容沿已选定的边缘展开。
- **连续切词**　按 `[`、`]` 切换单词或短语时，浮窗直接更新内容。同一行有空间时保持原位，换行、跨页或被工具栏挡住时再调整。
- **本地词典**　连续命中词条时复用词典窗口和样式。快速切词后，上一个词迟到的结果不会覆盖当前词条。没有收录的词仍会收起词典。

[下载 2.0.1 安装包][xpi201] · [使用说明][guide201]

[xpi201]: https://github.com/pasiooooo/zotero-echoRead/releases/download/v2.0.1/Zotero-EchoRead-2.0.1.xpi
[guide201]: https://github.com/pasiooooo/zotero-echoRead/blob/v2.0.1/README.md#readme-zh
[guide201en]: https://github.com/pasiooooo/zotero-echoRead/blob/v2.0.1/README.md#readme-en

## [2.0.0] - 2026-12-26

### English

EchoRead 2.0 shows the translation of the sentence you hear and the meaning of the phrase under the highlight. You can also look up words and play dictionary recordings offline.

**[Download the 2.0.0 XPI][xpi2]** · [User guide][guide2en] · Zotero 10.0.7 through 11.x

#### Upgrade Notes

- **Upgrading from 1.5.2** — Install over the existing add-on to keep your profiles. **Use a local voice** starts on. Turn it off in **Reading → Selection and dictionary** to keep using your speech service for selections. Continuous reading keeps its configured voice.

#### Changed

- **Continuous reading** — The first sentence, jumps and replays wait for translation when enabled. With **Prioritize smooth playback** on by default, ready audio waits up to 1.5 seconds on automatic advance. A late translation appears only while its sentence is current. Turn this off to wait every time.
- **Settings** — Changes save automatically. Use `Ctrl+Z` to undo and `Ctrl+Shift+Z` or `Ctrl+Y` to redo up to 30 changes. History closes with the pane and excludes keys. The header now reads **Interface language**.

#### Added

- **Phrase meanings** — Choose **Translation → Word meanings → Allow meaningful phrases**. EchoRead recognizes 14,859 English WordNet expressions, inflections, technical terms and initialisms defined in the paragraph. The model can add phrases in the same request. A custom list is optional and takes priority. Timed words stay individually highlighted.
- **Selection shortcuts** — Press `[` or `]` to move and `'` to replay. Navigation follows **Word meanings** or a recognized phrase you selected by hand. During playback and pauses the keys still operate on sentences.
- **Local dictionaries** — Enable **Show local dictionary entries** to select an Eudic-compatible MDict folder or MDX file, check sample entries and recordings, or attach an MDD. Missing entries leave no empty panel. Turning the option off hides its controls and keeps recordings available.
- **Entry display** — Read entries with local styles, fonts, images and cross-references. LDOCE5++ supports word families, corpus examples, collocations, thesaurus sections, Chinese text, image zoom and clickable phonetics. Entries follow Zotero’s dark mode by default. EchoRead ships without dictionaries and does not run their scripts.
- **Pronunciation** — Play dictionary audio or files named after words. **Try other accents and word forms** starts on. EchoRead tries the selected word in the preferred accent, then other accents and base forms before using the system voice. The popup identifies the source. Warming the audio output helps prevent clipped or silent starts.

#### Improved

- **Responsiveness** — Short selections show translations first. Recent lookups and audio can be reused, the next clip is preloaded and Fish Audio can stream on supported systems. Improved handling of fragmented responses, missing word meanings and transient errors preserves available translations.

### 简体中文

EchoRead 2.0 可以在朗读 PDF 时同步显示整句译文和短语释义，也可以单独用本地词典查词、听发音。

**[下载 2.0.0 安装包][xpi2]** · [使用说明][guide2] · 支持 Zotero 10.0.7 至 11.x

#### 升级说明

- **从 1.5.2 升级**　可直接覆盖安装，沿用原有配置。新增的「本机快读」默认开启。如果希望单独划词也使用原来的语音服务，请在「阅读 → 划选与查词」关闭它。连续听读仍用所选语音服务。

#### 变更

- **连续听读**　开启翻译后，首句、手动跳转和重听会等译文。默认开启「优先流畅播放」，自动续读时音频就绪后最多再等 1.5 秒，迟到的译文只补到仍在读的那一句。关闭后每句都等译文。
- **设置**　修改后自动保存。当前设置页按 `Ctrl+Z` 撤销，`Ctrl+Shift+Z` 或 `Ctrl+Y` 重做。最多保留 30 步，关闭后清空，密钥不进入历史。题头改为「界面语言」。

#### 新增

- **短语释义**　在「翻译 → 词义模式」选择「允许按语义组合词组」。无需自填词表，插件可识别 14,859 条 WordNet 英文多词表达、常见词形、学术术语和段内定义的缩写。模型可在同一次翻译中补充短语。自定义短语优先，逐词高亮保留。
- **划词导航**　选中单词后按 `[`、`]` 前后移动选区，按 `'` 重听。导航跟随词义模式，手动选中的已识别短语也能整组移动。听读和暂停期间仍按句操作。
- **本地词典**　「显示本地词典释义」默认关闭。开启后选择欧路可导入的 MDict 词典目录或 MDX 文件，检查样本词条和录音。可单独指定配套 MDD。未命中时隐藏词典区域，关闭后收起相关设置，已配置的录音仍可用。
- **词条显示**　支持本地样式、字体、图片与词条跳转。朗文 LDOCE5++ 支持展开词族、语料、搭配、同义词，切换中文、放大插图和点击音标。配色默认跟随 Zotero，可关闭自适应深色模式。插件不附带词典，不执行词典脚本。
- **划词发音**　本机快读可用词典录音或按单词命名的音频文件。「尝试其他口音和词形」默认开启，优先查原词的首选口音，再试其他口音与原形，最后用系统语音。浮窗标明实际发音来源。预热音频输出，减少闲置后首音截断或整词无声。

#### 改进

- **响应与稳定性**　优先显示短句译文，复用相同语境的查词结果和近期音频，提前加载下一句。Fish Audio 在支持时可边接收边播放。改进流式响应解析、遗漏词义的对齐和短暂故障重试，保留已经得到的译文。

[xpi2]: https://github.com/pasiooooo/zotero-echoRead/releases/download/v2.0.0/Zotero-EchoRead-2.0.0.xpi
[guide2]: https://github.com/pasiooooo/zotero-echoRead/blob/v2.0.0/README.md#readme-zh
[guide2en]: https://github.com/pasiooooo/zotero-echoRead/blob/v2.0.0/README.md#readme-en

## [1.5.2] - 2026-12-26

### English

#### Fixed

- The plugin description follows the language saved in EchoRead settings. Choose English, Simplified Chinese or Follow Zotero.
- The book and waveform icon and the spacing in the settings header now match Quick Switcher and Suppl.
- Saving a language change refreshes the open plugin manager immediately, including the details view.
- The settings header and plugin summary now describe how translations follow each sentence during playback.

### 简体中文

#### 修复

- 插件管理器中的介绍跟随 EchoRead 保存的界面语言，可选 English、简体中文或跟随 Zotero。
- 调整书本声波图标大小和设置页题头间距，与 Quick Switcher 和 Suppl 对齐。
- 保存语言设置后，已打开的插件列表和详情立即刷新，无需重启。
- 设置页题头与插件简介突出逐句朗读 PDF 时同步显示译文的功能。

## [1.5.1] - 2026-12-26

### English

#### Upgrade Notes

- **Install the XPI manually once** to switch from the placeholder update address to the public GitHub update feed. Your add-on ID stays the same. This release supports Zotero 10.0.7 through 11.x.

#### Changed

- The new settings page groups related options and puts data sharing at the top of Reading. Choose English, Simplified Chinese or Follow Zotero. Press Tab to leave a shortcut field.

#### Improved

- Updated the book and waveform icon, improved settings loading and credential access, and made selection speech more reliable. Long errors leave room for the selected word.
- When the target language is Simplified Chinese, translations and definitions convert common Traditional Chinese forms.

### 简体中文

#### 升级说明

- 旧包使用占位更新地址，**请先手动安装一次新版 XPI**，此后使用 GitHub 公开更新清单。插件 ID 不变。支持 Zotero 10.0.7 至 11.x。

#### 变更

- 新版设置页采用分组列表和分段标签，服务发送范围移至「阅读」页顶部。语言可跟随 Zotero 或切换中英文，按 Tab 可移出快捷键输入框。

#### 改进

- 更新书本声波图标，改进设置加载、凭据读取及阅读器交互。减少划选发音失败，避免长错误提示挤占单词标题。
- 选择简体中文为目标语言时，译文和释义会转换常见繁体字词。

## [1.5.0] - 2026-12-22

### Changed

- 划选句子时，如果模型漏掉或重复了片段编号，插件会在原有重试次数内改用原文片段纠错，逐段核对顺序和覆盖范围。长句会均衡分批，减少句末标点单独成批的情况。即使每批一次成功也会超过 24 次请求上限时，会在发送前提示缩短选区。
- 浮窗中的「重试」只重新请求失败的部分。结构分析失败时可以保留译文继续阅读，即使 PDF 选区已消失，也能用原先选中的文字重试。重试不会再次自动发音。
- 打开长文档时，常见短句按需分词，未发生字形转换的单节点段落共享数字偏移表。按页索引原文位置，减少翻页和 Ctrl 点击时的重复扫描。长选区直接预取能保留的 16 句，避免为随即要丢弃的句子分词和创建请求。

### Fixed

- 修复部分模型要求 JSON 对象、提示却要求返回数组的冲突。现在也能识别带引号的编号、单个片段、嵌套结果、对象格式的片段和附在分析末尾的整句释义。只返回整句翻译时会提示缺少语法分析。
- 修复取消后迟到的结果仍可能生效，以及没有匹配词语时可能沿用整句高亮位置的问题。服务忽略取消信号时，插件也能在取消或超时后结束等待。
- 模型接口拒绝 JSON 对象模式时，重试会同时调整参数和提示词。长段落的上下文围绕目标句截取，避免遗漏段尾的选句。支持原文、角色和释义组成的三元组，仍会拒绝漏词、数字分组变化、改写和歧义答案。
- 修复跨页句子无法从续页定位、特殊字符跨文本节点时偏移可能越界，以及快速开关翻译后立即跳句可能重复请求旧句的问题。
- 译文和结构分析会跳过重复或嵌套的思考内容，避免把草稿当作最终结果。
- 修复相同句子在段落不同位置可能误用旧译文的问题。音频预取会优先保留紧接着要播放的句子，减少较长音频到达后重复请求下一句的情况。

## [1.4.5] - 2026-11-11

### Changed

- 原文来源位置改用共享的紧凑数组，进一步降低大文档内存；句子与选区复用底层存储，原始 UTF-16 偏移、逐词高亮及划词定位保持一致。
- 流式译文只扫描新收到的内容，已完成的词义只解析一次，降低长回复的 CPU 开销；完整译文仍先显示，后续词义逐步补充。
- 清理未用于生产听读的批量译文接口，保留每句独立预取、失败重试和划词共用缓存，减少调度分支。

### Fixed

- 带前导说明、重复出现或未闭合的思考块不会被当作最终译文。
- 不同 JSON 结果对象中的词义不会混入当前句；词义尾部损坏时，只保留同一结果对象中的有效译文及词义。
- 安装包和源码包排除本机目录元数据，避免把 `.DS_Store` 带入发布附件。

## [1.4.4] - 2026-11-10

### Changed

- 音频预取改为随播放位置滚动的小窗口，最多准备当前句及后面五句，根据播放倍速和服务等待时间调整前瞻，跨段落连续补货；点击长段落时不再提前生成整段音频。
- OpenAI Speech、Realtime 和 Index 等不提供词级时间戳的语音协议，听读时只请求整句译文，不再生成无法显示的逐词释义。划词仍能按需查询语境词义，重复划词与整句选区继续复用共享缓存；Fish 保留原有词义功能。
- 文档字符共用文本节点的来源路径，划词定位复用来源边界索引，减少大文档内存和重复定位时间。译文、词义和高亮的布局计算合并到每帧一次，切句、切词和停止时立即清除过期内容。
- 配置和登录管理器读取使用会话缓存，避免每次划词重复读取全部配置和密钥；保存、清理及外部配置或密钥修改会立即使缓存失效，调用者修改配置草稿不会影响其他阅读器。

### Fixed

- 翻译连续失败达到阈值后，已排队的延时重试也会取消，避免继续请求故障服务。
- 长标点串、符号和标点尾部同样遵守 1200 字符上限，不再绕过长文本切分；UTF-16 字符及原文来源位置保持完整。
- 修复 `U.S. Geological`、`J. Smith and R. A. Fisher`、`Sect. 3.2`、`Suppl. Fig. 3`、`App. A.` 等学术缩写的断句，保留 `vitamin C. The...`、`Wang et al. The...` 和时间、数值后的真实句末边界。
- 音频预取秒数预算不计入正在播放的长句，避免低预算下反复生成下一句。

## [1.4.3] - 2026-11-10

### Changed

- 翻译服务出错时不再停止听读：当前句照常朗读，状态处显示“译文失败”，悬停可查看原因；约 3 秒后自动再试一次，成功后译文自动出现。翻译连续失败时不再提前请求后面几句，每句只在朗读到时请求一次，服务恢复后自动恢复预取。语音服务出错时仍停在当前句等待重试。

### Fixed

- 后面的句子在预取阶段失败后，朗读到该句时会重新请求一次，不再因为之前的一次临时故障直接停止。
- 表格、参考文献等没有句末标点的长文本不再整块作为一句发送给语音和翻译服务：超过 160 个词或 1200 个字符时，按分号、逗号或词间空隙分成较短的片段，原文内容和顺序不变。
- 预加载设置中的“音频预算（秒）”只限制提前准备多少音频，不再拒绝正在朗读的句子；预算设为 10 秒时，较长的普通句子也能正常播放。
- 插件启动或升级时，某个已打开的阅读器初始化失败或较慢，不再影响其他阅读器显示 EchoRead 按钮。

## [1.4.2] - 2026-11-10

### Fixed

- 断句不再在 “figs. S9”“Eq. A2”“Tab. II” 等缩写加大写编号处截断；句点位于尚未闭合、且很快闭合的括号内时，也不再当作句子结尾。划词时判断是否为多句也使用同一规则。

## [1.4.1] - 2026-11-10

### Fixed

- 听读翻译不再把同段中当前句之后的内容一并显示：上下文改为分成“前文／当前句／后文”发送，并要求只翻译当前句；回复中途出现后文时不显示，并带着纠正提示重新请求一次。
- 译文已完整、仅词义部分格式有误时直接保留译文，不再重新请求，避免重试结果替换成更长的错误译文。

## [1.4.0] - 2026-11-09

### Added

- “仅划选时自动发音”支持设置不发音的语言，默认中文不发音；语言按选中文字的书写系统判断，无法判断时使用文献语言，清空后所有语言都发音。

### Fixed

- EchoRead 工具栏按钮不再落在窗口拖动区域内，减少在 macOS 上偶尔需要点两次才生效的情况；听读状态文字变化时按钮不再左右移动。
- 鼠标点击按钮后不再出现被裁切的蓝色焦点框；键盘操作时焦点框完整显示在按钮内侧。

## [1.3.5] - 2026-11-09

### Fixed

- 插件启动或升级时已打开的阅读器中，EchoRead 按钮不再排到 Zotero 外观、搜索和侧栏按钮的右侧，而是与新打开的阅读器一样位于这些原生按钮左侧。

## [1.3.4] - 2026-11-09

### Changed

- 顶栏放不下时，只有 EchoRead 按钮组以紧凑的悬浮块挂在顶栏右下方，不再展开整行，也不再把 PDF 与侧栏整体下移。

## [1.3.3] - 2026-11-08

### Changed

- 阅读器顶栏放不下 EchoRead 按钮时，按钮组整体移到顶栏下方的第二行，PDF 与侧栏同步下移，避免与 Zotero 原生按钮重叠；窗口变宽后自动回到原位置。

## [1.3.2] - 2026-11-08

### Changed

- 插件显示名、设置入口与标题、工具栏及划词面板的辅助名称、可见提示和发布标题统一为 Zotero EchoRead；README 与其他对外文档同步更新。
- 发布附件为 `Zotero-EchoRead-1.3.2.xpi`、`Zotero-EchoRead-1.3.2-source.zip` 和 `SHA256SUMS.txt`，保留 GitHub 仓库名、内部插件 ID、配置键和凭据标识，已有安装与配置继续兼容。

## [1.3.1] - 2026-11-06

增加划选翻译、结构分析与独立发音，并修正句子解析和段落阅读布局。本次发布包含此前 1.1.0～1.3.0 本地测试构建的累计改动。

### Added
- 划选单词、句子或段落显示翻译与结构分析；划选和听读复用句译缓存，完整段落翻译后预热原句供后续朗读使用。
- 仅划选时自动朗读所选文字，提供独立开关，默认开启；听读准备、播放、暂停和错误期间停用，重选、关闭或开始听读立即取消划选音频。
- 有可靠时间戳和 PDF 定位时，独立划选朗读跟随音频时钟逐词高亮；Fish 使用带时间戳的低延迟接口，明确不支持时退回普通音频。
- 面板提供紧凑 SVG 发音、重播、复制、重试与关闭按钮；文字、译文和完整错误诊断支持拖选、Cmd/Ctrl+C、Cmd/Ctrl+A 及一键复制。

### Fixed
- 结构分析使用紧凑索引还原原文，长选区分批、真正截断时缩小批次重试，校验完整覆盖并限制总请求次数；完整结果不再仅因 length 终止被误判。
- 句子结构解析兼容单片段的 `[编号,角色,释义]` 写法，同时保留范围索引及完整原文覆盖校验。
- 完整语法结果附带明确的整句汇总时优先保留语法；在两个完整、已验证结果外只有一个多余尾括号时安全忽略。缺失内容、重复、越界、歧义及未闭合外层仍会拒绝。
- 句子提示词示例覆盖完整词表，明确禁止重复整句汇总；诊断补充实际片段数及索引范围。
- 识别常见英文段落逻辑角色，避免全部落入灰色样式；未识别角色也获得独立颜色。
- 段落翻译只发送实际选区，避免翻译周围上下文；分析或发音失败时保留已有译文。
- 保护面板文字拖选与复制，避免 PDF 选区事件干扰，关闭后可再次划选；同文音频在新位置重播时重新映射缓存时间戳。

### Changed
- 段落原句色块下采用单行「角色：释义」，角色前缀加粗并与原句色块使用相同色系。相同前缀保持同色，不同前缀区分颜色；不完整片段保留中性色。
- 保留句子语法的三行布局、段落连续排列、完整复制及独立发音行为。

## [1.3.0] - 2026-11-06

### Added
- 面板提供 SVG 复制按钮；原文、解析、译文、发音状态及完整错误详情可复制，也支持拖选文字和 Cmd/Ctrl+C、Cmd/Ctrl+A。
- 独立划选朗读在语音返回有效时间戳并可定位原文时显示逐词高亮；高亮依据实际音频播放时钟，重选、结束或关闭时清除。

### Changed
- 段落解析使用与句子相同的紧凑三行样式，以完整句子作为单元连续排列；保留半句原文并略过其解析。
- 发音、重播、复制、重试和关闭统一使用 SVG 图标，提供可访问标签和悬停说明。
- Fish 划选朗读改用带时间戳的低延迟请求；明确不支持该接口时退回普通音频，缺少有效时间戳时保留发音。

### Fixed
- 结构分析以紧凑索引返回，插件还原原文；长选区分批，截断时缩小批次，校验完整覆盖并设置本次请求总上限。
- 为已识别的推理模型设置合适预算和文档支持的推理控制，兼容接口拒绝可选参数或报告较小输出上限时做有限回退。
- 完整且覆盖选区的 JSON 不再仅因服务返回 length 而被误判；真正不完整的结构仍会拒绝，并提供可复制的诊断信息。
- 段落翻译请求仅发送实际选区，不再携带周围段落文本。
- 保护面板的原生文字拖选与复制，避免 PDF 的选区事件覆盖面板操作；相同文字在新位置重播时重新映射缓存时间戳。

## [1.2.0] - 2026-11-06

### Added
- 仅划选时自动朗读所选单词、句子或段落；阅读设置中增加独立开关，默认开启，浮窗提供发音／重播及状态提示。
- 发音独立于翻译与分析，不等待其结果、不触发听读预取；短音频在内存中按音色和文本缓存。Fish 使用无时间戳的 TTS 接口及低延迟模式。

### Changed
- 段落分析按完整句子分组，左对齐显示角色、原文和释义，句间使用编号和细分隔线；从句保留可见归属。
- 根据 PDF 原句映射忽略首尾半句，只分析完整选中的句子；翻译和发音仍处理完整选区。无法确认句子边界时保留翻译并提示略过分析。
- 测试构建版本更新为 1.2.0；原生测试从构建配置读取预期版本。

### Fixed
- 听读准备、播放、暂停及错误状态下阻止划选发音；开始听读、切句、关闭浮窗或重新划选时取消已有划选音频，迟到结果不能恢复播放。
- 发音服务配置或请求失败时保留译文及结构分析；关闭划词翻译后仍可单独使用划选发音。

## [1.1.0] - 2026-11-04

### Added
- 鼠标拖选或双击 PDF 文字后自动显示语境翻译；完整句子同时展示语法成分和嵌套从句，段落展示逻辑角色、衔接关系与表达意图。
- 工具栏增加独立的划词翻译开关与选区框 A SVG 图标；与听读翻译分别保存，关闭划词不影响正在听读的句译。
- 划词与听读共用句译缓存及进行中的请求；选区所在原句提前缓存，不触发语音生成，之后朗读时可直接复用。两类消费者独立取消，配置更改清空缓存。
- 划词浮窗支持深浅主题、分栏、跨页源位置映射、Esc 关闭与失败重试；正文不增加常驻侧栏。分析失败时保留译文。

### Changed
- 选择段落时优先用一次请求翻译完整选区，一次显示完整结果，再后台预热句子缓存；结构分析与整段翻译同时进行。
- 句子与段落解析按角色、浅色原文、释义三行紧凑排列，解析在上、完整译文在下；词语浮窗按内容取宽，采用不透明底色。
- 测试构建版本改为 1.1.0，便于在 Zotero 插件管理器中确认本轮改动。

### Fixed
- 解析提示词回到 zotero-ai-sidebar 的简洁 text／role／meaning 数组，移除额外必填元数据及强制对象 JSON 模式；兼容角色别名和 Unicode 字形差异，失败时携带原响应和具体错误纠错一次，并可查看返回内容。
- 避开 PDF iframe 外层的原生颜色／高亮工具条，覆盖分栏、延迟定位及尺寸变化；空间不足时不会把浮窗压成不可读的小条。

## [1.0.0] - 2026-11-03

### Changed
- 项目完成更名，当时的插件显示名和安装包前缀为 `EchoRead`，作为正式 Release 发布，不标记为 prerelease。
- 保留原插件 ID、配置和凭据存储标识，已有旧版安装可原位升级并继续使用本机配置。
- 语音与翻译模型自动获取，保留刷新按钮；单击模型框选择，双击或 F2 手动编辑。选择在指针按下时提交，避免失焦关闭列表导致回填丢失；保存仅在实际修改后激活。
- 目标语言与排除的文献语言留空均使用 zh，默认跳过中文及其变体的翻译；排除规则不停止朗读，也不改变全局翻译开关。
- 词义默认逐个单词显示，可按翻译配置选择由模型组合连续语义词组；模式与目标语言共同隔离缓存。基础词过滤、最短停留计时及旧词浮标均已移除。

### Features
- 支持 Fish Audio、OpenAI Realtime、OpenAI-compatible Speech 和独立 IndexTTS bridge；语音与翻译配置独立，音色按文献语言选择。
- 句译与语境词义共用原文映射和音频时钟；流式请求先提供句译、继续补齐词义，相邻上下文以 2,000 字符为默认预算，完整保留当前句。
- SVG 工具栏支持单击操作、倍速、翻译开关、Ctrl＋左键跳句和 Esc 退出；句译卡片仅显示译文，深浅主题均保留正文阅读空间。
- Fish 对齐保留可验证的局部词时间，兼容分片、缺省字段及邻词重叠，并限制异常输入的同步计算量；不猜造短语内部词时间。

## [0.3.0] - 2026-11-03

### Added
- 新增插件图标，安装包与设置标题共用项目内透明 PNG；文献语言改用独立地球 SVG，保留原生选择菜单。
- 词义按墙钟至少保留 1.2 秒，自然跨词、跨句与播放完成时仍附着原词；当前词义优先，旧词空间冲突时让位。
- 使用 MIT 词库的保守 21 词子集，预筛冠词与基础人称代词；保留否定、逻辑词、科学词及大写缩写，有用短语仍可包含基础词。

### Changed
- 跳句手势改为 Ctrl＋左键，普通双击恢复原生选词；保留暂停意图与原生选区。原文定位不唯一时保持原句，避免借旧选区误跳。
- 工具栏仅由单击激活动作，并隔离父级按钮焦点处理；原生回归使用真实鼠标按下／松开，而非直接调用 click。
- 语音／翻译模型均使用手填输入框配原生下拉；Fish 从公开 TTS 目录获取，Index 从部署能力端点获取，其他兼容接口使用 models。
- 两类配置名称直接可见，并同步配置选择器名称。移除保存说明文字；Save 仅在实际修改后激活，撤销或保存成功后恢复灰色禁用。

### Fixed
- Fish 局部数字／缩写差异不再清空整句词时间；兼容相邻词重叠、相同起点词组、分片词、缺少 chunk_seq 与修订包省略 offset 的回复。
- 对齐恢复增加统一字符工作预算，异常长前缀输入不会在同步计算中冻结阅读器；无法验证的部分保持句级，不生成假时间。
- 词义不会在自然切句或缓冲后暂停时被提前清空；主动跳句、重听、停止与关闭翻译仍即时清理。
- 手填音色会激活 Save；语音与翻译草稿密钥只在明确编辑密钥时绑定当前地址，改变地址不能把旧输入自动重绑到新服务。

### Known Limitations
- 真实 Fish TTS 的音质、声学精度和账户差异仍需用户服务验收；本轮只对公开无密钥模型目录联网读取，未调用付费语音／翻译。
- 旧词义的停留以当前词义与正文可读性为优先；没有安全位置时旧词义暂时隐藏，主动导航不保留旧词。

## [0.2.1] - 2026-11-03

### Changed
- 设置页分为语音、翻译、阅读三个标签页，收起高级配置与预加载参数；模型目录合并进可手填的模型输入框。
- 工具栏使用统一 SVG，保留操作名称、快捷键提示和开关状态；播放速度与文献语言保留文字。
- 随机重听默认开启，自动从已发现的同语言音色中选择，仅保留一个开关；连续朗读保持所选音色。
- 句译悬浮窗只显示译文，采用适配深浅主题的半透明背景与模糊效果；词义浮标只显示释义。
- 翻译在同一次流式请求中先提供完整句译文，再继续补齐词义；音频与句译就绪即可播放。普通 JSON 接口仍兼容，明确不支持流式的服务才回退。
- 段落上下文默认上限从 12,000 降至 2,000 字符，保留完整目标句；逐句准备当前及随后三句，优先调度当前句。

### Fixed
- Fish 将单词拆成多个片段时合并实际时间区间，空尾部数据包不再清空已获得的时间戳；不按字数生成时间。
- 双击 PDF canvas 或原文均可按源矩形跳句，不再依赖是否生成原生选区，保留暂停意图。
- Esc 覆盖工具栏选择框、独立阅读窗口、准备阶段与动态 PDF 分栏；关闭分栏时恢复有效视图并清理旧监听。
- 流式翻译开启时旧的就绪快照不覆盖新词义；停止或关闭翻译后，未完成响应不再被永久当作完整缓存。

### Known Limitations
- 翻译延迟的改善已通过可控流式响应与隔离 Gecko 网络验证，尚未测量用户实际服务的提速幅度。逐句请求频率高于旧批次模式，但没有把译文和词义拆为两次调用。
- Fish 文本与原句确实不同或服务没有返回有效时间戳时仍为句级同步；真实音色、声学精度及付费服务未在本轮调用。

## [0.2.0] - 2026-11-03

### Added
- 新增 OpenAI Realtime、明确区分的 OpenAI-compatible Speech，以及官方 IndexTTS-2／2.5 独立 bridge 适配，保留 Fish Audio。
- 语音和翻译均可新增、复制、删除、保存及切换多套配置；翻译模型支持自动获取，失败时仍可手填。
- 按本地条目语言显示独立音色行，优先使用父文献语言，并支持当前文档临时覆盖；未知语言明确使用配置默认值，不随机跨语言换音色。
- 默认允许同语言候选音色的单句随机重听，不改变连续朗读的基础音色或后续预取。
- 设置页提供可录入、清空和恢复的快捷键；默认 Alt+R 开始／暂停，[ 上一句，' 重听，] 下一句，Esc 退出听读。
- 播放／暂停时支持双击 PDF 原文跳到对应句，保持暂停意图且不改动原生选区。

### Changed
- 工具条翻译按钮改为真正的开关；关闭后取消可取消的翻译请求并隐藏译文／词义，声音不中断，也不要求先配置翻译 API。
- 以段落、剩余播放时间和服务准备耗时调度预取；音频与翻译并发分别可设，加入就绪音频时长／字节预算，当前句和重听优先于排队预取，不再固定预读六句。
- 翻译先准备当前句，再分块准备本段；有效的批次结果可独立缓存，遗漏句修复共用原有重试额度。
- 单词释义移至对应原词附近，优先显示在上方；句译卡片移除全部按钮，错误通过工具条重试或跳过。

### Fixed
- 时间戳间隙清除旧词位，短语时间不伪装成内部逐词时间，缺少可靠时间／定位时不显示假词义浮标。
- 固定会话内的服务、模型、音色、语言与参考音频版本；刷新目录不自动改选，随机重听不污染后续音频缓存。
- 预取失败不会在每次音频 tick 时重复请求；停止、跳句和切配置阻止迟到结果恢复旧会话或错句显示。

### Security
- 旧配置迁移至版本化配置，凭据绑定配置身份、协议和接口地址；地址变更需重新确认密钥，复制不复制密钥，拒绝带凭据的重定向。
- 登录管理器不可读时保留旧配置而不提交不完整迁移；不可写时密钥仅在当前会话中保存，仍不回退明文 prefs。
- Index bridge 仅接收登记的音色 ID，要求令牌，限制请求／队列／输出，运行中的推理取消不冒充已经停止；源码包不打包用户参考音频、私有 registry 或模型权重。

### Known Limitations
- OpenAI／IndexTTS 本轮仅句级听读；没有真实声学对齐，不显示伪造逐词同步。Realtime 对最终文本做严格校验，数字／缩写的不同转写形式可能被拒绝。
- 尚未验证真实 Fish／OpenAI／IndexTTS 音质、账号权限、实际延迟、GPU／Mac 推理速度或真实翻译质量；模型下载、付费调用和真实部署另行授权。
- 仍不宣称完成 Windows、OCR、EPUB、任意复杂版式、句法覆盖或论证作用分析；不修改正式论文库、PDF、永久批注或原生朗读状态。

## [0.1.1] - 2026-11-03

### Fixed
- 修复暗色工具条的文字与控件对比度，增加明确的上一句、重听、下一句按钮。
- 将服务配置从阅读器弹窗迁移到 Zotero 原生设置页（当前入口为「设置 → Zotero EchoRead」），保留已有设置与本机密钥。
- Fish 音色改为自动获取官方及账号自有音色，按名称选择并自动保存 Reference ID；保留默认音色和旧选择，不擅自替换。
- 滚动预取从后两句扩大至后六句，每个服务仍最多两个并发；附近跳句复用正在准备的结果，重听命中缓存，不重新发起收费请求。
- 只预热当前阅读器的本地文档结构，开始定位先筛选可见页，避免从论文首页逐句计算坐标；未开始听读前不调用收费服务。
- 翻译使用短传输 token ID，兼容正文包裹、代码围栏、文本分块及安全的尾逗号修复；无效或截断结果使用一次纠正重试，不原样重发，也不伪造缺失词义。

### Added
- 阅读器快捷键：`[` 上一句、`'` 重听当前句、`]` 下一句；编辑区、输入框及带修饰键的按键不拦截。
- 原生回归检查覆盖设置页、自动音色列表、暗色对比度与快捷键。音色列表及语音／翻译均使用模拟接口，真实服务质量和端到端延迟仍须另行验证。

## [0.1.0] - 2026-11-02

### Added
- 新增独立的 Zotero 10 听读插件，以统一的句子、词位和音频时钟关联朗读、译文与语境词义。
- 接入 Fish Audio 带时间戳的 SSE 接口，逐句收齐音频与对齐信息后播放；不伪造逐词时间。
- 支持自定义 OpenAI 兼容翻译接口，结合可用的本段上下文生成简体中文译文及按 token ID 关联的词／短语义。
- 提供贴句译文卡片、当前句／词标记、暂停续播、前后跳句、倍速、预取与可恢复的自动跟随。
- 支持请求超时、有限重试、取消、旧会话结果隔离和有界内存缓存；服务失败停在当前句，不用旧译文冒充新结果。
- 新增 CHANGELOG 驱动的发布流程：推送版本 tag 后自动检查、构建并发布 XPI、对应源码 ZIP 和 SHA-256 校验文件。

### Security
- API Key 仅存本机 Gecko 登录管理器；不可用时仅保留本次会话，不回退到明文 prefs。
- 原生测试使用新建临时 profile、独立数据目录和自制 PDF，不接触正式 Zotero 文献库。
- 发布包不含沙箱 profile、测试文献库或真实服务密钥；XPI 不包含模拟服务及自动导入测试文献的入口。

### Known Limitations
- 当前为测试版：真实 Fish MP3、账号权限、费用、实际词时间戳精度及真实 AI 翻译质量尚未验收。
- 不宣称完成 Windows 实机、扫描 OCR、EPUB 或任意复杂版式支持。
- 句法原位覆盖和句子论证作用留待后续迭代；不保证与原朗读、句子翻译插件同时启用时兼容。
- 暂不提供 Zotero 插件内自动更新；本次自动化指 GitHub 的构建和 Release 发布。

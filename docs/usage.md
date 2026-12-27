# Zotero EchoRead user guide

[Home](../README.md) · **English** · [简体中文](usage.zh-CN.md)

## Install and upgrade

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

## Listening and shortcuts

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

## Local dictionaries and pronunciation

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

## Selection translation and analysis

Select a full sentence to see how the subject, predicate and phrases fit together. The translation stays below the analysis.

![A sentence divided into grammatical units with Chinese glosses.](demo/selection-sentence.png)

Select a paragraph to see the role each sentence plays in the argument. The screenshots use example translations.

![Paragraph analysis highlights the background, claim, question and purpose.](demo/selection-paragraph.png)

## Services and settings

- **Fish Audio** supports word highlights and phrase meanings with usable timestamps. Normal-speed playback can start as audio arrives when MP3 frame decoding is available. **OpenAI Realtime**, **OpenAI-compatible Speech** (`/audio/speech`) and a self-hosted [IndexTTS bridge][bridge] follow sentences. Use reference voices you have permission to use.
- Keep multiple speech and translation profiles. Click a model field to select a model, or double-click or press `F2` to type one. Changing an endpoint requires re-entering the key.
- Changes save automatically. Press `Ctrl+Z` to undo, `Ctrl+Shift+Z` or `Ctrl+Y` to redo (use `⌘` on macOS). Unfinished text edits use the input’s undo. The pane keeps up to 30 changes until it closes. Keys are excluded.
- Translation defaults to Simplified Chinese and skips Chinese documents. Set **Translate into** to a code such as `en`, `ja` or `zh-Hant`. Selection speech skips Chinese by default. Clear **Skip speech for** to allow all languages.
- Selection translation accepts up to 6,000 characters. Standalone pronunciation accepts up to 4,096. Retry a failed section without losing available results. If nothing happens, check the PDF text layer, data sharing, excluded languages, model and credentials.

## Data and privacy

EchoRead stores dictionary paths and your accent preference locally. It does not upload dictionary entries, styles or recordings. For fully offline lookup, turn off data sharing and selection translation.

Speech services receive the current sentence and prefetched sentences for AI narration. With sharing enabled, selection speech sends only the selected text. This includes multi-word selections even when local voice is on. Turning that option off also sends single words. Translation and analysis may send text, nearby context and vocabulary. Paragraph translation sends the selection itself. Analysis and sentence prefetching can make separate requests. Prefetching may continue after a popup closes. Recent lookups in the same context and nearby replays can reuse in-memory results. Provider charges may apply.

Keys use the local login manager, with a session-only fallback. Remove document text, model output and personal information before sharing screenshots or diagnostics.

<a id="development"></a>

## Development

Use Node.js 22.12+ and Python 3. CI uses Node.js 24. Run the type checks, unit tests and optional bridge tests before building.

```sh
npm ci
npm run check
npm run test:bridge
npm run build
```

The build writes the XPI, source ZIP and `SHA256SUMS.txt` under `build/` and updates `updates.json`. Keep the [source inventory][inventory] in sync when adding or removing files. `npm run test:native` uses a separate Zotero profile, temporary library, synthetic PDF and mock services. Its copy tests use the system clipboard. Set `ZOTERO_BIN` to override the executable path.

## License and credits

[AGPL-3.0-only](../LICENSE) · [Third-party notices](../THIRD_PARTY.md)

Thanks to [Zotero-OpenReader](https://github.com/xujialiu/Zotero-OpenReader) for its speech integration examples and [zotero-ai-sidebar](https://github.com/zhi-11/zotero-ai-sidebar) for its contextual translation and reader interactions. See the notices for the adapted prompt and analysis layout.

[xpi]: https://github.com/pasiooooo/zotero-echoRead/releases/download/v2.0.2/Zotero-EchoRead-2.0.2.xpi
[releases]: https://github.com/pasiooooo/zotero-echoRead/releases
[updates]: https://raw.githubusercontent.com/pasiooooo/zotero-echoRead/main/updates.json
[bridge]: ../services/index-bridge/README.md
[inventory]: ../scripts/source-files.txt
[wordnet]: https://wordnet.princeton.edu/
[eudic]: https://dict.eudic.net/areas/gitbook/1/shi-yong-zhi-yin/tian-jia-kuo-chong-ci-ku.html

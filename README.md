# Zotero EchoRead

<img align="right" src="addon/content/icon.svg" width="76" alt="">

**English** · [简体中文](docs/README.zh-CN.md)

**Listen to a PDF and follow the translation of each sentence as you read.**

`Zotero 10.0.7–11.x` · [`v2.0.2`](https://github.com/pasiooooo/zotero-echoRead/releases/tag/v2.0.2) · [AGPLv3](LICENSE)

**[Download XPI](https://github.com/pasiooooo/zotero-echoRead/releases/download/v2.0.2/Zotero-EchoRead-2.0.2.xpi)** · [Quick start](#quick-start) · [Guide](docs/usage.md) · [Changelog](CHANGELOG.md)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/demo/listening-dark.png">
  <img src="docs/demo/listening-light.png" alt="EchoRead highlights the word into in a PDF and shows a gloss for take into account above the translated sentence.">
</picture>

*As EchoRead reads “into”, it explains the phrase “take into account” and keeps the sentence translation in view. Shown in Zotero 11 with a sample PDF and translations.*

## Installation

1. Download `Zotero-EchoRead-2.0.2.xpi` from **Assets** on the [latest release](https://github.com/pasiooooo/zotero-echoRead/releases/latest). Skip the source archives.
2. In Zotero, open **Tools → Plugins** and drag the `.xpi` file into the window. Confirm the installation.

Open **Settings → Zotero EchoRead**. You can use a local dictionary without an account or API key. Review **Reading → Data sharing** before enabling a remote service.

## Quick start

Open a PDF with selectable text. Pick the workflow you need.

| To… | Set up once | Then… |
| --- | --- | --- |
| Listen | Choose a provider and voice under **Speech**. Allow sharing with the selected service. | Press `Alt+R` to play or pause. Use `[` and `]` to move by sentence and `'` to replay. |
| Follow a translation | Add a Chat Completions endpoint, key and model in **Translation**. Enable translations while reading. | Press `Alt+R`. For word highlights, choose a voice that supplies word timestamps. |
| Explore an argument | Configure translation, allow sharing and enable **Translate and analyze selected text**. | Select a sentence to see its grammar or a paragraph to see each sentence’s role. |
| Look up words offline | Keep sharing and selection translation off. Enable local entries and choose your own MDict `.mdx` file. | Double-click a word. A matching `.mdd` can supply recordings. |

**Try phrase navigation.** In the [user guide](docs/usage.md#listening-and-shortcuts), see how `]` can move from “models” to “take into account” in a single step. Press `Esc` to dismiss a popup or stop reading.

## What leaves your device

Speech providers can receive the current sentence, upcoming sentences and spoken selections. Translation can include context. **Use a local voice for single words** only affects single words. With sharing enabled, phrases use your speech service first. Dictionary entries and recordings stay local. Provider fees may apply.

[Services and privacy](docs/usage.md#data-and-privacy) · [Build and test](docs/usage.md#development) · [Third-party notices](THIRD_PARTY.md)

[Report a problem](https://github.com/pasiooooo/zotero-echoRead/issues) · Mention the speech or translation provider and the step that failed. Remove keys, selected text and model output from diagnostics.

## More Zotero plugins by pasiooooo

[Quick Switcher](https://github.com/pasiooooo/zotero-quickSwitcher) · [Suppl](https://github.com/pasiooooo/zotero-suppl)

# Zotero EchoRead

<img align="right" src="../addon/content/icon.svg" width="76" alt="">

[English](../README.md) · **简体中文**

**在 Zotero 里听读 PDF，读到哪一句，就看到哪一句的翻译。**

`Zotero 10.0.7–11.x` · [`v2.0.2`](https://github.com/pasiooooo/zotero-echoRead/releases/tag/v2.0.2) · [AGPLv3](../LICENSE)

**[下载 XPI](https://github.com/pasiooooo/zotero-echoRead/releases/download/v2.0.2/Zotero-EchoRead-2.0.2.xpi)** · [快速上手](#快速上手) · [使用指南](usage.zh-CN.md) · [更新日志](../CHANGELOG.md)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="demo/listening-dark.png">
  <img src="demo/listening-light.png" alt="朗读到 into 时，EchoRead 在 PDF 中高亮当前词，同时显示 take into account 的短语释义和整句译文。">
</picture>

*朗读到「into」时，释义对应「take into account」，下方保留整句译文。截图来自 Zotero 11，使用示例 PDF 和译文。*

## 安装

1. 从[最新发布页](https://github.com/pasiooooo/zotero-echoRead/releases/latest)的 **Assets** 下载 `Zotero-EchoRead-2.0.2.xpi`，请勿选择源码压缩包。
2. 在 Zotero 中打开「工具 → 插件」，把 `.xpi` 拖入窗口并确认安装。

打开「设置 → Zotero EchoRead」。本地查词无需账号或 API 密钥。使用外部服务前，先查看「阅读 → 数据共享」。

## 快速上手

先打开一份能选中文字的 PDF，按需要选择一种用法。

| 想做什么 | 首次设置 | 阅读时怎么用 |
| --- | --- | --- |
| 听读原文 | 在「语音」选择服务和音色，允许向所选服务发送内容。 | 按 `Alt+R` 播放或暂停，`[` 和 `]` 切换前后句，`'` 重播。 |
| 边听边看译文 | 在「翻译」填写兼容 Chat Completions 的地址、密钥和模型，开启听读翻译。 | 按 `Alt+R`。要逐词高亮，请选能返回单词时间戳的语音服务。 |
| 分析长难句或段落 | 配好翻译，允许数据共享，打开划选翻译与分析。 | 选一句看语法结构，选一段看每句话在论证中的作用。 |
| 离线查词 | 关闭数据共享和划选翻译，打开本地词典释义，选择自己的 MDict `.mdx` 文件。 | 双击单词查看释义，配套的 `.mdd` 还可提供录音。 |

**试试按短语移动。** 按[指南里的示例](usage.zh-CN.md#听读与快捷键)设置后，从「models」按一次 `]` 就能选中整个「take into account」。按 `Esc` 关闭浮窗或停止听读。

## 哪些内容会发给外部服务

语音服务可能收到当前句、预读的后续句子和需要发音的选区。翻译请求可能包含上下文。**单词本机快读**只对单个词生效。允许共享后，多词短语仍优先使用所选语音服务。词典释义和录音留在本机。服务商可能收费。

[数据与隐私](usage.zh-CN.md#数据与隐私) · [开发与验证](usage.zh-CN.md#development) · [第三方许可](../THIRD_PARTY.md)

[反馈问题](https://github.com/pasiooooo/zotero-echoRead/issues) · 请注明语音或翻译服务以及出错步骤。请从诊断信息中移除密钥、选区原文和模型输出。

## pasiooooo 的其他 Zotero 插件

[Quick Switcher](https://github.com/pasiooooo/zotero-quickSwitcher) · [Suppl](https://github.com/pasiooooo/zotero-suppl)

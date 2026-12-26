# Licensing and implementation references

The 0.1.1 Fish catalog behavior was checked against OpenReader's
`src/core/providers/fish.ts`: official-author and authenticated self catalogs,
one-based pagination, and keeping an explicit default-voice option. The catalog
adapter and settings UI here are independently implemented; no provider module
was vendored. Zotero preference registration was checked against its official
`xpcom/preferencePanes.js` and `preferences/preferences.js` sources.

Zotero EchoRead is licensed under AGPL-3.0-only (see LICENSE). It is a new
standalone implementation, not a fork or runtime companion of either reference
plugin. No reference plugin is installed or executed by the build or tests.

The SDT integration and paragraph-part conventions were researched against the
AGPL-3.0-or-later Zotero 10.0.7 source (Corporation for Digital Scholarship and
other Zotero contributors), including structured-document-text parts and PDF
position mapping. The implementation calls the installed Zotero mapper; the
Zotero application and its Reader/PDF.js code are not distributed in this XPI.
https://github.com/zotero/zotero/tree/10.0.7
https://github.com/zotero/reader/tree/3c83fed167e41ba93d93c056d2c085f437efa857

Design and interoperability references (not vendored wholesale):

- Zotero-OpenReader by xujialiu and contributors, AGPL-3.0.
  Inspected revision cc5d4d099db5680d851aa48f6a3ba5cb2f01e9f1.
  Fish Audio SSE snapshots, independent playback, paragraph and character anchors.
  https://github.com/xujialiu/Zotero-OpenReader
- zotero-ai-sidebar by zhi-11 and contributors, AGPL-3.0-or-later.
  Inspected revision eb2f13698507c96646ce3702bb9e3f1522cbf63d.
  Contextual translation and reader-overlay interaction references.
  https://github.com/zhi-11/zotero-ai-sidebar
- Fish Audio official timestamp API documentation.
  https://docs.fish.audio/api-reference/endpoint/openapi-v1/text-to-speech-stream-with-timestamps

The sentence structure prompt in `src/selection-analysis.ts` is adapted from
zhi-11/zotero-ai-sidebar, `src/translate/translator.ts`, lines 286–310 at commit
`eb2f13698507c96646ce3702bb9e3f1522cbf63d`, under GNU AGPL v3:
https://github.com/zhi-11/zotero-ai-sidebar/blob/eb2f13698507c96646ce3702bb9e3f1522cbf63d/src/translate/translator.ts#L286-L310
Modified for Zotero EchoRead on 2026-11-04: target-language support, bounded source
alignment, and paragraph logic/intent analysis. The prompt retains the upstream
minimal text/role/meaning array, with optional clause children. The three-line
role/source/meaning display, source-only role colors and flattened clause
presentation are adapted from `src/translate/overlay.ts`, lines 827–911 at that
same revision, with whole translation below the analysis. Zotero EchoRead's responsive
sizing, native-toolbar collision handling, selection lifecycle and shared cache
are implemented for this plugin. The upstream plugin is not installed or executed.

The project icon was created with OpenAI image generation for EchoRead. The
README screenshots show Zotero 11 with a synthetic PDF and sample responses.
No external fonts, models or application binaries are bundled in the XPI. Build
and test dependencies retain their respective licenses in npm distributions;
they are not bundled into the plugin's runtime JavaScript. Corresponding source
for this build is supplied as the matching Zotero-EchoRead-<version>-source.zip alongside the XPI.

## 0.2.0 Service Interoperability

- Official IndexTTS by IndexTeam / Bilibili and contributors:
  https://github.com/index-tts/index-tts
  Inspected main revision d9e41aac89fd00b3d71497fddb287b7f24613712.
  The independently implemented bridge calls the external Python inference API;
  no upstream inference source, weight, demo audio or dependency is vendored.
  Upstream code, weights, auxiliary models and reference voices have their own
  license/consent requirements; the plugin's AGPL does not relicense them.
- OpenAI official Audio and classic Realtime API documentation:
  https://developers.openai.com/api/docs/guides/text-to-speech
  https://developers.openai.com/api/docs/guides/voice-websockets
  https://developers.openai.com/api/reference/resources/realtime/client-events
  HTTP/WebSocket adapters are independently implemented without bundling an SDK.
  Documented built-in voice IDs are interoperability metadata, not bundled voices.
- Zotero 10.0.7 installed Reader implementation was inspected to verify its
  desktop PDF selection and read-only mapper behavior. The native fixture uses
  mouse events rather than pretending DOM selection is Zotero's PDF selection.

## Historical Basic English Word Filter (Removed)

An earlier, withdrawn implementation used a conservative 21-word
article/pronoun subset of stopwords-iso/stopwords-en, inspected at revision
`ccc8898188850d8fb019d5f69c14a6635c3bd115`:
https://github.com/stopwords-iso/stopwords-en/tree/ccc8898188850d8fb019d5f69c14a6635c3bd115

The filter and its runtime word list have been removed. All words are now
eligible for contextual glosses. The upstream source reference and MIT notice
below remain for the historical implementation and records; they do not
describe an active runtime dependency.

The MIT License (MIT)

Copyright (c) 2016 Gene Diaz

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

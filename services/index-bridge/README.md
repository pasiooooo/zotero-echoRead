# Zotero EchoRead IndexTTS Bridge

This is this plugin's own HTTP protocol, **not an official IndexTTS endpoint**.
It calls the separately installed official Python package. It does not bundle
Python, torch, model weights or reference recordings into Zotero.

## Deployment Prerequisites

Use the upstream project's supported Python environment (currently Python 3.11),
dependencies, device setup and separately obtained weights. Read the upstream
code/weight license and obtain permission to use each reference voice.

The official source revision inspected for this adapter is
`d9e41aac89fd00b3d71497fddb287b7f24613712`:
<https://github.com/index-tts/index-tts/commit/d9e41aac89fd00b3d71497fddb287b7f24613712>.
The adapter distinguishes `indextts.infer_v2.IndexTTS2` from
`indextts.infer_v2_5.IndexTTS2`. Select `2` or `2.5` explicitly; do not point it
at arbitrary newer weights and assume compatibility.

No model has been downloaded or run as part of this repository's tests. Upstream
initialization may fetch auxiliary models if they are not already available;
prepare them deliberately before running the service. A GPU is recommended for
continuous reading. No Mac speed or real synthesis-quality claim is made.

## Voice Registry

Keep deployment configuration and recordings **outside this repository**. Copy
the shape from `voices.example.json` into your own registry, then replace the
paths with authorized recordings. Paths are relative to that registry file.

- IDs are stable ASCII identifiers. The plugin discovers them through `/voices`.
- `languages` is an explicit per-voice allowlist, such as `en` and `zh`.
- Reference content is SHA-256 versioned. Changing a recording requires restarting
  the service and refreshing the plugin's voice catalog; stale cached identity is
  rejected, not silently relabeled.
- Version 2 accepts `en`/`zh`; 2.5 additionally accepts `ja`, `es`, `ar`.

## Run Explicitly

Run from the official IndexTTS environment, with the upstream package importable.
For example, from the upstream checkout (substitute your own existing paths):

```sh
export L4R_INDEX_TOKEN="$(python3 -c 'import secrets; print(secrets.token_urlsafe(32))')"
PYTHONPATH=. uv run /path/to/zotero-echoRead/services/index-bridge/server.py \
  --model 2.5 \
  --model-dir /path/to/existing/checkpoints \
  --config /path/to/existing/checkpoints/config.yaml \
  --voices /path/to/private/voices.json
```

Keep the generated token in your local secret manager. Enter the same token in
Zotero Settings > Zotero EchoRead, choose the Index protocol, set the root to
`http://127.0.0.1:7861`, set Model to `2.5` (or `2`), and fetch voices. The plugin
stores its copy in Gecko's login manager, never plain-text preferences.

One model is loaded at startup, before the listener opens. One inference runs at
a time; the default queue permits four waiting jobs. Do not increase plugin
concurrency to force more GPU work. Queued cancellation is supported; running
model inference may continue after the client cancels. Its result is discarded.

For a GPU host, keep the service bound to loopback and use an authenticated HTTPS
reverse proxy or an explicitly managed tunnel. Do not expose this plain HTTP
listener publicly. No CORS wildcard is provided. The plugin rejects non-loopback
HTTP roots and credential-bearing redirects.

## Protocol v1

Every endpoint requires `Authorization: Bearer <your local token>`.

| Method / Path | Result |
| --- | --- |
| GET `/l4r/v1/capabilities` | `protocolVersion:1`, ready, exact model, languages, `maxConcurrency:1`, `alignment:"none"` |
| GET `/l4r/v1/voices` | IDs, display names, languages, reference content versions; no filesystem paths |
| POST `/l4r/v1/synthesize` | JSON input below; complete PCM16 WAV output |
| DELETE `/l4r/v1/requests/<requestId>` | `queuedCanceled`; explicit warning that running inference may continue |

```json
{
  "requestId": "client-generated-unique-id",
  "text": "The rock deforms.",
  "model": "2.5",
  "voiceId": "english-reference",
  "language": "en"
}
```

The WAV response includes `X-L4R-Identity`, a URI-encoded JSON object containing
`requestId`, `model`, `voiceId`, `language`, and `voiceVersion`, and an
`X-L4R-Audio-SHA256` integrity header. The plugin validates the frozen identity
before accepting audio. There are **no word timestamps** in this protocol;
duration control is not acoustic alignment.

Limits: 64 KiB request body, 10,000 text characters, 32 MiB output, 600-second WAV,
16 MiB registered reference files, at most 32 concurrent HTTP handlers, and a
60-second request deadline. Busy returns 429 with Retry-After; authentication
failure returns 401; invalid model/voice/language returns 400; reference changes
return 409; timeout returns 504. No automatic fallback or arbitrary path/URL/
command input is accepted. Temporary output directories are deleted after use.
Default logs contain neither text, credentials nor audio.

## Tests Without Models

```sh
python3 -B -m unittest discover -s services/index-bridge -p 'test_*.py'
```

Tests use a fake synthesizer and generated silent WAV files. One test opens a
random loopback port for HTTP authentication/protocol checks. They do not import
torch, contact a paid API, access Zotero, download weights or prove speech quality.

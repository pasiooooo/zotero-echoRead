# SPDX-License-Identifier: AGPL-3.0-only
"""Zotero EchoRead's bridge, not an official IndexTTS HTTP API.

Uses the separately installed upstream package. Importing or testing this module
never imports torch, downloads weights, or loads a model.
"""
import argparse
import concurrent.futures
import hashlib
import hmac
import json
import os
import re
import tempfile
import threading
import wave
from dataclasses import dataclass, field
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import quote

MAX_AUDIO = 32 * 1024 * 1024
LANGUAGES = {'2': {'zh', 'en'}, '2.5': {'zh', 'en', 'ja', 'es', 'ar'}}


class BridgeError(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status


@dataclass(frozen=True)
class Voice:
    id: str
    name: str
    languages: tuple[str, ...]
    reference: Path
    version: str

    def public(self):
        return {'id': self.id, 'name': self.name, 'languages': self.languages, 'version': self.version}


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def load_voices(path):
    path = Path(path).resolve()
    records = json.loads(path.read_text(encoding='utf-8'))['voices']
    if not isinstance(records, list) or len(records) > 1000:
        raise ValueError('Voice registry must contain at most 1000 entries')
    voices = {}
    for record in records:
        identifier = record['id']
        if not re.fullmatch(r'[A-Za-z0-9_.-]{1,128}', identifier) or identifier in voices:
            raise ValueError('Invalid or duplicate voice ID')
        reference = (path.parent / record['reference']).resolve()
        if not reference.is_file() or reference.stat().st_size > 16 * 1024 * 1024:
            raise ValueError('Reference file missing or larger than 16 MiB')
        languages = tuple(record['languages'])
        if not languages or any(lang not in LANGUAGES['2.5'] for lang in languages):
            raise ValueError('Explicit supported voice languages required')
        voices[identifier] = Voice(identifier, str(record['name'])[:160], languages, reference, digest(reference))
    return voices


@dataclass
class Job:
    request: dict
    canceled: threading.Event = field(default_factory=threading.Event)
    future: concurrent.futures.Future | None = None


class Coordinator:
    def __init__(self, voices, model, infer, queue_size=4):
        if model not in LANGUAGES or not 0 <= queue_size <= 32:
            raise ValueError('Explicit model 2/2.5 and queue size 0..32 required')
        self.voices, self.model, self.infer = voices, model, infer
        self.slots = threading.BoundedSemaphore(queue_size + 1)
        self.lock = threading.Lock()
        self.jobs = {}
        self.executor = concurrent.futures.ThreadPoolExecutor(max_workers=1, thread_name_prefix='index-inference')

    def submit(self, value):
        required = {'requestId', 'text', 'model', 'voiceId', 'language'}
        if not isinstance(value, dict) or set(value) != required or any(not isinstance(value[k], str) for k in required):
            raise BridgeError(400, 'Only requestId, text, model, voiceId and language are accepted')
        if not re.fullmatch(r'[A-Za-z0-9_-]{1,128}', value['requestId']) or not value['text'].strip() or len(value['text']) > 10000:
            raise BridgeError(400, 'Invalid request ID or text length')
        voice = self.voices.get(value['voiceId'])
        if value['model'] != self.model or not voice or value['language'] not in voice.languages or value['language'] not in LANGUAGES[self.model]:
            raise BridgeError(400, 'Unsupported model, voice or language; no automatic fallback')
        with self.lock:
            if value['requestId'] in self.jobs:
                raise BridgeError(409, 'Request ID already exists')
            if not self.slots.acquire(blocking=False):
                raise BridgeError(429, 'Inference queue is full')
            job = Job(dict(value))
            self.jobs[value['requestId']] = job
            try:
                job.future = self.executor.submit(self._run, job, voice)
                job.future.add_done_callback(lambda _: self.slots.release())
            except BaseException:
                self.jobs.pop(value['requestId'], None)
                self.slots.release()
                raise
        return job

    def _run(self, job, voice):
        if job.canceled.is_set():
            raise BridgeError(409, 'Request canceled before inference')
        if digest(voice.reference) != voice.version:
            raise BridgeError(409, 'Reference changed; reload the registry and refresh voices')
        with tempfile.TemporaryDirectory(prefix='l4r-index-') as folder:
            output = Path(folder) / 'speech.wav'
            self.infer(voice.reference, job.request['text'], job.request['language'], output)
            if job.canceled.is_set():
                raise BridgeError(409, 'Result discarded; running inference was not interrupted')
            if not output.is_file() or output.stat().st_size > MAX_AUDIO:
                raise BridgeError(502, 'Inference output missing or larger than 32 MiB')
            try:
                with wave.open(str(output), 'rb') as audio:
                    if not 0 < audio.getnframes() / audio.getframerate() <= 600 or audio.getsampwidth() != 2:
                        raise ValueError('Invalid WAV duration or sample width')
            except (wave.Error, ValueError, ZeroDivisionError) as error:
                raise BridgeError(502, 'Inference returned invalid PCM16 WAV') from error
            identity = {k: job.request[k] for k in ('requestId', 'model', 'voiceId', 'language')}
            identity['voiceVersion'] = voice.version
            return output.read_bytes(), identity

    def cancel(self, request_id):
        with self.lock:
            job = self.jobs.get(request_id)
            if not job:
                return False
            job.canceled.set()
            return job.future.cancel()

    def forget(self, request_id):
        with self.lock:
            self.jobs.pop(request_id, None)

    def close(self):
        with self.lock:
            for job in self.jobs.values():
                job.canceled.set()
                job.future.cancel()
        self.executor.shutdown(wait=True, cancel_futures=True)


class BridgeServer(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self, address, coordinator, token):
        if len(token) < 16:
            raise ValueError('L4R_INDEX_TOKEN must be at least 16 characters')
        self.coordinator, self.token = coordinator, token
        self.thread_slots = threading.BoundedSemaphore(32)
        super().__init__(address, Handler)

    def process_request(self, request, client_address):
        if not self.thread_slots.acquire(blocking=False):
            request.close()
            return
        try:
            super().process_request(request, client_address)
        except BaseException:
            self.thread_slots.release()
            raise

    def process_request_thread(self, request, client_address):
        try:
            super().process_request_thread(request, client_address)
        finally:
            self.thread_slots.release()


class Handler(BaseHTTPRequestHandler):
    server_version = 'Zotero EchoRead IndexTTS Bridge/1'
    protocol_version = 'HTTP/1.1'

    def setup(self):
        super().setup()
        self.connection.settimeout(10)

    def log_message(self, *_):
        pass  # Never log credentials, text, audio or arbitrary request paths.

    def reply(self, status, payload, content_type='application/json', headers=None):
        data = payload if isinstance(payload, bytes) else json.dumps(payload).encode('utf-8')
        self.send_response(status)
        self.send_header('Content-Type', content_type)
        self.send_header('Content-Length', str(len(data)))
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Connection', 'close')
        self.close_connection = True
        for key, value in (headers or {}).items():
            self.send_header(key, value)
        self.end_headers()
        self.wfile.write(data)

    def authenticated(self):
        if not hmac.compare_digest(self.headers.get('Authorization', ''), 'Bearer ' + self.server.token):
            self.reply(401, {'error': 'Unauthorized'})
            return False
        return True

    def do_GET(self):
        if not self.authenticated():
            return
        engine = self.server.coordinator
        if self.path == '/l4r/v1/capabilities':
            self.reply(200, {'protocolVersion': 1, 'ready': True, 'model': engine.model, 'maxConcurrency': 1,
                'alignment': 'none', 'languages': sorted(LANGUAGES[engine.model])})
        elif self.path == '/l4r/v1/voices':
            self.reply(200, {'protocolVersion': 1, 'voices': [voice.public() for voice in engine.voices.values()]})
        else:
            self.reply(404, {'error': 'Unknown endpoint'})

    def do_DELETE(self):
        if not self.authenticated():
            return
        match = re.fullmatch(r'/l4r/v1/requests/([A-Za-z0-9_-]{1,128})', self.path)
        if not match:
            self.reply(404, {'error': 'Unknown request'})
            return
        queued = self.server.coordinator.cancel(match.group(1))
        self.reply(200, {'queuedCanceled': queued, 'runningInferenceMayContinue': not queued})

    def do_POST(self):
        if not self.authenticated():
            return
        if self.path != '/l4r/v1/synthesize':
            self.reply(404, {'error': 'Unknown endpoint'})
            return
        request_id = None
        try:
            if self.headers.get('Transfer-Encoding') or self.headers.get_content_type() != 'application/json':
                raise BridgeError(400, 'A Content-Length JSON request is required')
            try:
                length = int(self.headers.get('Content-Length', '-1'))
            except ValueError as error:
                raise BridgeError(400, 'Invalid Content-Length') from error
            if not 0 < length <= 64 * 1024:
                raise BridgeError(413, 'Request too large or empty')
            value = json.loads(self.rfile.read(length))
            job = self.server.coordinator.submit(value)
            request_id = value['requestId']
            try:
                audio, identity = job.future.result(timeout=60)
            except concurrent.futures.TimeoutError as error:
                self.server.coordinator.cancel(request_id)
                raise BridgeError(504, 'Inference preparation timed out') from error
            self.reply(200, audio, 'audio/wav', {'X-L4R-Identity': quote(json.dumps(identity), safe=''),
                'X-L4R-Audio-SHA256': hashlib.sha256(audio).hexdigest()})
        except BridgeError as error:
            self.reply(error.status, {'error': str(error)}, headers={'Retry-After': '1'} if error.status == 429 else None)
        except (json.JSONDecodeError, UnicodeDecodeError):
            self.reply(400, {'error': 'Invalid JSON'})
        except concurrent.futures.CancelledError:
            self.reply(409, {'error': 'Queued request canceled'})
        except (BrokenPipeError, ConnectionResetError, TimeoutError):
            if request_id:
                self.server.coordinator.cancel(request_id)
        except Exception:
            self.reply(502, {'error': 'Inference failed; inspect model installation locally'})
        finally:
            if request_id:
                self.server.coordinator.forget(request_id)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--model', required=True, choices=['2', '2.5'])
    parser.add_argument('--model-dir', type=Path, required=True)
    parser.add_argument('--config', type=Path, required=True)
    parser.add_argument('--voices', type=Path, required=True)
    parser.add_argument('--host', default='127.0.0.1', choices=['127.0.0.1', 'localhost'])
    parser.add_argument('--port', default=7861, type=int)
    parser.add_argument('--queue-size', default=4, type=int)
    args = parser.parse_args()
    token = os.environ.get('L4R_INDEX_TOKEN', '')
    if len(token) < 16 or not args.config.is_file() or not args.model_dir.is_dir():
        parser.error('Provide existing weights/config and L4R_INDEX_TOKEN of at least 16 characters; no weights are installed by this bridge')
    voices = load_voices(args.voices)
    # This is the only point that loads upstream dependencies/model weights.
    if args.model == '2.5':
        from indextts.infer_v2_5 import IndexTTS2
        model = IndexTTS2(cfg_path=str(args.config), model_dir=str(args.model_dir), use_bf16=True)
    else:
        from indextts.infer_v2 import IndexTTS2
        model = IndexTTS2(cfg_path=str(args.config), model_dir=str(args.model_dir), use_fp16=False,
            use_cuda_kernel=False, use_deepspeed=False)

    def infer(reference, text, language, output):
        options = {'spk_audio_prompt': str(reference), 'text': text, 'output_path': str(output), 'verbose': False,
            'use_random': False}
        if args.model == '2.5':
            options['lang'] = language.upper()
        model.infer(**options)

    engine = Coordinator(voices, args.model, infer, args.queue_size)
    server = BridgeServer((args.host, args.port), engine, token)
    print(f'Index bridge ready on loopback port {args.port}; one loaded model; no word alignment', flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
        engine.close()


if __name__ == '__main__':
    main()

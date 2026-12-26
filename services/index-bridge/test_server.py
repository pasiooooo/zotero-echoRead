# SPDX-License-Identifier: AGPL-3.0-only
import concurrent.futures
import json
import http.client
import tempfile
import threading
import unittest
import wave
from urllib.parse import unquote
from pathlib import Path
from server import BridgeServer, Coordinator, BridgeError, load_voices


def wav(path):
    with wave.open(str(path), 'wb') as output:
        output.setnchannels(1)
        output.setsampwidth(2)
        output.setframerate(24000)
        output.writeframes(b'\0\0' * 240)


class BridgeTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        wav(self.root / 'reference.wav')
        self.registry = self.root / 'voices.json'
        self.registry.write_text(json.dumps({'voices': [{'id': 'alice', 'name': 'Alice', 'languages': ['en'], 'reference': 'reference.wav'}]}))
        self.voices = load_voices(self.registry)
        self.started = threading.Event()
        self.release = threading.Event()

    def tearDown(self):
        self.release.set()
        self.tmp.cleanup()

    def request(self, identifier='one', **changes):
        return {'requestId': identifier, 'text': 'The rock deforms.', 'model': '2.5', 'voiceId': 'alice', 'language': 'en', **changes}

    def fake(self, reference, text, language, output):
        self.started.set()
        self.release.wait(2)
        wav(output)

    def test_rejects_arbitrary_paths_languages_and_versions(self):
        engine = Coordinator(self.voices, '2.5', self.fake)
        for changes in [{'voiceId': '../../secret'}, {'language': 'zh'}, {'model': '2'}, {'path': '/tmp/file'}, {'text': ''}]:
            with self.assertRaises(BridgeError):
                engine.submit(self.request(**changes))
        engine.close()

    def test_queue_is_bounded_and_queued_work_is_cancelable(self):
        engine = Coordinator(self.voices, '2.5', self.fake, queue_size=1)
        first = engine.submit(self.request())
        self.assertTrue(self.started.wait(1))
        queued = engine.submit(self.request('two'))
        with self.assertRaises(BridgeError) as error:
            engine.submit(self.request('three'))
        self.assertEqual(error.exception.status, 429)
        self.assertTrue(engine.cancel('two'))
        with self.assertRaises(concurrent.futures.CancelledError):
            queued.future.result(1)
        self.release.set()
        audio, identity = first.future.result(2)
        self.assertTrue(audio.startswith(b'RIFF'))
        self.assertEqual(identity['voiceVersion'], self.voices['alice'].version)
        engine.close()

    def test_changed_reference_audio_cannot_impersonate_old_cached_voice(self):
        engine = Coordinator(self.voices, '2.5', self.fake)
        (self.root / 'reference.wav').write_bytes(b'changed')
        job = engine.submit(self.request())
        with self.assertRaises(BridgeError) as error:
            job.future.result(1)
        self.assertEqual(error.exception.status, 409)
        engine.close()

    def test_running_cancellation_does_not_claim_inference_was_stopped(self):
        engine = Coordinator(self.voices, '2.5', self.fake)
        job = engine.submit(self.request())
        self.assertTrue(self.started.wait(1))
        self.assertFalse(engine.cancel('one'))
        self.release.set()
        with self.assertRaises(BridgeError):
            job.future.result(2)
        engine.close()

    def test_duplicates_and_oversized_text_are_rejected(self):
        engine = Coordinator(self.voices, '2.5', self.fake)
        engine.submit(self.request())
        self.assertTrue(self.started.wait(1))
        for request in [self.request(), self.request('two', text='x' * 10001)]:
            with self.assertRaises(BridgeError):
                engine.submit(request)
        self.release.set()
        engine.close()

    def test_authenticated_http_contract_has_no_reference_paths_or_fake_alignment(self):
        self.release.set()
        engine = Coordinator(self.voices, '2.5', self.fake)
        server = BridgeServer(('127.0.0.1', 0), engine, 'isolated-test-token-123456')
        worker = threading.Thread(target=server.serve_forever, daemon=True)
        worker.start()

        def request(method, path, body=None, authorized=True):
            connection = http.client.HTTPConnection('127.0.0.1', server.server_port, timeout=3)
            headers = {'Content-Type': 'application/json'}
            if authorized:
                headers['Authorization'] = 'Bearer isolated-test-token-123456'
            connection.request(method, path, json.dumps(body) if body is not None else None, headers)
            response = connection.getresponse()
            result = response.status, response.read(), dict(response.getheaders())
            connection.close()
            return result

        try:
            self.assertEqual(request('GET', '/l4r/v1/voices', authorized=False)[0], 401)
            _, raw, _ = request('GET', '/l4r/v1/voices')
            self.assertNotIn('reference', raw.decode())
            _, raw, _ = request('GET', '/l4r/v1/capabilities')
            self.assertEqual(json.loads(raw)['alignment'], 'none')
            status, audio, headers = request('POST', '/l4r/v1/synthesize', self.request())
            self.assertEqual(status, 200)
            self.assertTrue(audio.startswith(b'RIFF'))
            self.assertEqual(json.loads(unquote(headers['X-L4R-Identity']))['requestId'], 'one')
            self.assertEqual(request('POST', '/l4r/v1/synthesize', self.request('bad', path='/etc/passwd'))[0], 400)
        finally:
            server.shutdown()
            server.server_close()
            worker.join(3)
            engine.close()


if __name__ == '__main__':
    unittest.main()

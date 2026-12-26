// Test-only, loopback-only Realtime protocol fixture. Never imported by production.
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';

export async function mockRealtimeServer() {
  const sockets = new Set();
  const translationGates = new Set();
  const server = createServer(async (request, response) => {
    if (request.method === 'POST' && request.url === '/v1/l4r-test/release-translation'
      && request.headers.authorization === 'Bearer sandbox-translation-stream') {
      for (const release of translationGates) release();
      response.writeHead(200, { 'Content-Type': 'application/json' }); response.end('{"released":true}'); return;
    }
    if (request.method === 'POST' && request.url === '/v1/chat/completions'
      && request.headers.authorization === 'Bearer sandbox-translation-stream') {
      let bytes = '';
      for await (const part of request) { bytes += part.toString('utf8'); if (bytes.length > 32768) { response.writeHead(413); response.end(); return; } }
      let body, payload;
      try { body = JSON.parse(bytes); payload = JSON.parse(body.messages[1].content); } catch { response.writeHead(400); response.end(); return; }
      if (!body.stream || body.model !== 'isolated-stream' || payload.targetLanguage !== 'en' || payload.paragraph !== undefined || typeof payload.before !== 'string' || typeof payload.after !== 'string' || typeof payload.target !== 'string'
        || payload.before.length + payload.target.length + payload.after.length > 2000 || payload.after.includes(payload.target)
        || !Array.isArray(payload.tokens) || !/^w[0-9]+$/.test(payload.tokens[0]?.id || '')) { response.writeHead(422); response.end(); return; }
      const event = content => `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\r\n\r\n`;
      response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
      response.write(event('{"translation":"[本机流式译文] 完整句译文已到达。","glosses":['));
      let release;
      await new Promise(resolve => { release = resolve; translationGates.add(release); response.once('close', release); });
      translationGates.delete(release); response.removeListener('close', release);
      if (!response.destroyed) {
        response.write(event(JSON.stringify({ tokenIds: [payload.tokens[0].id], meaning: '[模拟词义]' }) + ']}'));
        response.end('data: [DONE]\r\n\r\n');
      }
      return;
    }
    if (request.method !== 'POST' || request.url !== '/v1/realtime/client_secrets'
      || request.headers.authorization !== 'Bearer sandbox-realtime-dummy') {
      response.writeHead(401); response.end(); return;
    }
    let size = 0;
    for await (const bytes of request) { size += bytes.length; if (size > 8192) { response.writeHead(413); response.end(); return; } }
    response.writeHead(200, { 'Content-Type': 'application/json' }); response.end('{"value":"sandbox-ephemeral-fixture"}');
  });
  const frame = value => {
    const bytes = Buffer.from(JSON.stringify(value));
    const header = Buffer.alloc(bytes.length < 126 ? 2 : 4); header[0] = 0x81;
    if (bytes.length < 126) header[1] = bytes.length;
    else { header[1] = 126; header.writeUInt16BE(bytes.length, 2); }
    return Buffer.concat([header, bytes]);
  };
  server.on('upgrade', (request, socket, head) => {
    if (!request.url.startsWith('/v1/realtime?') || !request.headers['sec-websocket-protocol']?.includes('openai-insecure-api-key.sandbox-ephemeral-fixture')) { socket.destroy(); return; }
    sockets.add(socket); socket.on('close', () => sockets.delete(socket)); socket.on('error', () => {});
    const accept = createHash('sha1').update(request.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\nSec-WebSocket-Protocol: realtime\r\n\r\n');
    socket.write(frame({ type: 'session.created' }));
    let buffer = head;
    const consume = data => {
      buffer = Buffer.concat([buffer, data]);
      if (buffer.length > 32768) { socket.destroy(); return; }
      while (buffer.length >= 2) {
        const opcode = buffer[0] & 15, masked = buffer[1] & 128;
        let length = buffer[1] & 127, offset = 2;
        if (length === 127 || !masked) { socket.destroy(); return; }
        if (length === 126) { if (buffer.length < 4) return; length = buffer.readUInt16BE(2); offset = 4; }
        if (buffer.length < offset + 4 + length) return;
        const mask = buffer.subarray(offset, offset + 4); offset += 4;
        const bytes = Buffer.from(buffer.subarray(offset, offset + length)); buffer = buffer.subarray(offset + length);
        for (let i = 0; i < bytes.length; i++) bytes[i] ^= mask[i % 4];
        if (opcode === 8) { socket.end(Buffer.from([0x88, 0])); return; }
        if (opcode !== 1) { socket.destroy(); return; }
        let message; try { message = JSON.parse(bytes.toString()); } catch { socket.destroy(); return; }
        if (message.type === 'session.update') socket.write(frame({ type: 'session.updated' }));
        if (message.type === 'response.create') {
          const text = message.response?.input?.[0]?.content?.[0]?.text;
          if (typeof text !== 'string' || text.length > 4096) { socket.destroy(); return; }
          socket.write(frame({ type: 'response.output_audio.delta', delta: Buffer.alloc(4800).toString('base64') }));
          socket.write(frame({ type: 'response.output_audio_transcript.done', transcript: text }));
          socket.write(frame({ type: 'response.done', response: { status: 'completed' } }));
        }
      }
    };
    socket.on('data', consume); if (head.length) consume(Buffer.alloc(0));
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  return { url: `http://127.0.0.1:${server.address().port}/v1`, close() {
    for (const release of translationGates) release(); translationGates.clear();
    for (const socket of sockets) socket.destroy(); server.closeAllConnections(); server.close();
  } };
}

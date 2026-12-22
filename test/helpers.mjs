// Shared by the tests: a pretend Groq server that answers like the real one.
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const KEY = 'test-key-123456';
export const tempFolder = () => fs.mkdtempSync(path.join(os.tmpdir(), 'fifty-test-'));

export async function fakeGroq(answer, models = ['openai/gpt-oss-120b', 'openai/gpt-oss-20b', 'qwen/qwen3.8-27b', 'whisper-large-v3']) {
  const requests = [];
  const server = http.createServer(async (request, response) => {
    let text = '';
    for await (const part of request) text += part;
    const reply = (code, body, headers = {}) => { response.writeHead(code, { 'content-type': 'application/json', ...headers }); response.end(JSON.stringify(body)); };
    if (request.headers.authorization !== `Bearer ${KEY}`) return reply(401, { error: { message: 'Invalid API Key' } });
    if (request.url.endsWith('/models')) return reply(200, { data: models.map((id) => ({ id, active: true })) });
    const body = JSON.parse(text);
    requests.push(body);
    const result = await answer(body, requests.length);
    if (result.status) return reply(result.status, { error: { message: result.message ?? 'error', code: result.code } }, result.headers);
    const message = typeof result === 'string' ? { role: 'assistant', content: result } : {
      role: 'assistant', content: null,
      tool_calls: result.calls.map(([name, args], index) => ({ id: `call_${requests.length}_${index}`, type: 'function', function: { name, arguments: typeof args === 'string' ? args : JSON.stringify(args) } })),
    };
    return reply(200, { choices: [{ message, finish_reason: 'stop' }], usage: { total_tokens: 10 } });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${server.address().port}`, requests, close: () => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }) };
}

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const mcpEntry = resolve(__dirname, '../dist/index.js');

test('mcp stdio server handles concurrent multi-agent patches and stats', async () => {
  const child = spawn(process.execPath, [mcpEntry], { stdio: ['pipe', 'pipe', 'pipe'] });

  const responses: Array<Record<string, unknown>> = [];
  let buf = '';
  child.stdout.on('data', (chunk: Buffer) => {
    buf += chunk.toString('utf8');
    const lines = buf.split('\n');
    buf = lines.pop() ?? '';
    for (const line of lines) {
      if (line.trim()) {
        responses.push(JSON.parse(line) as Record<string, unknown>);
      }
    }
  });

  const requests = [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} },
    { jsonrpc: '2.0', id: 2, method: 'tools/list' },
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'zorv_open_buffer', arguments: { roomId: 'r1', initialText: 'hello' } } },
    { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'zorv_apply_patch', arguments: { roomId: 'r1', index: 5, deleteLen: 0, insertText: ' agentA' } } },
    { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'zorv_apply_patch', arguments: { roomId: 'r1', index: 0, deleteLen: 0, insertText: 'agentB: ' } } },
    { jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'zorv_read_buffer', arguments: { roomId: 'r1' } } },
    { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'zorv_get_stats', arguments: { roomId: 'r1' } } },
    { jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'zorv_apply_patch', arguments: { roomId: 'r1', index: 0, deleteLen: 4294967296, insertText: '' } } },
    { jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'zorv_close_buffer', arguments: { roomId: 'r1' } } },
  ];

  for (const r of requests) {
    child.stdin.write(`${JSON.stringify(r)}\n`);
  }
  child.stdin.write('null\n');
  child.stdin.end();

  await new Promise<void>((resolveExit) => child.once('exit', () => resolveExit()));

  assert.equal(responses.length, 10);
  const readRes = responses[5].result as { content: Array<{ text: string }> };
  assert.equal(readRes.content[0].text, 'agentB: hello agentA');

  const statsRes = responses[6].result as { content: Array<{ text: string }> };
  const stats = JSON.parse(statsRes.content[0].text) as { activeChars: number };
  assert.equal(stats.activeChars, 'agentB: hello agentA'.length);

  assert.equal((responses[7].result as { isError?: boolean }).isError, true);
  assert.equal((responses[8].result as { content: Array<{ text: string }> }).content[0].text, 'closed:r1');
  assert.equal((responses[9].error as { code: number }).code, -32600);
});

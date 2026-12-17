// CI adapter for the existing isolated checks; no production HOME or account is used.
import assert from 'node:assert/strict';
import { test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { memoryTools } from './memory-tools.mjs';
import { runtimeCall, options } from './runtime.mjs';

test('respire-memory existing isolated checks and detached worker', () => {
  execFileSync(process.execPath, ['scripts/check.mjs'], { cwd: fileURLToPath(new URL('.', import.meta.url)), stdio: 'pipe' });
}, 90000);

test('M18 candidates, expected_revision, exact_revision, 422 recovery, and pending receipt', async () => {
  const id = '11111111-1111-4111-8111-111111111111';
  const parent = '22222222-2222-4222-8222-222222222222';
  const calls = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : null;
    calls.push({ method: req.method, url: req.url, body });
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/v1/health') return res.end(JSON.stringify({ status: 'ready', instance_id: 'i1', account_id: 'a1', generation: 1, store_ready: true, workspace_mode: 'normal', capabilities: [] }));
    if (req.url === '/v1/prompt') return res.end(JSON.stringify({ instructions: 'policy' }));
    if (req.url === '/v1/memories/recall') return res.end(JSON.stringify({ hits: [] }));
    if (req.url === '/v1/memories/candidates') return res.end(JSON.stringify({ merge: [] }));
    if (req.url === `/v1/memories/${parent}`) return res.end(JSON.stringify({ id: parent, title: 'parent', content: 'parent body', importance: 'important', parent_id: null }));
    if (req.url === `/v1/memories/${id}`) {
      if (req.method === 'PATCH') return res.end(JSON.stringify({ id, content: 'updated', title: 't', importance: 'important', parent_id: parent }));
      return res.end(JSON.stringify({ id, content: 'old', title: 't', importance: 'important', parent_id: parent }));
    }
    if (req.url === '/v1/memories' && req.method === 'POST') {
      if (!body.exact_revision) {
        res.statusCode = 422;
        return res.end(JSON.stringify({ code: 'candidate_review_required', detail: 'review candidates' }));
      }
      return res.end(JSON.stringify({ id, content: body.content, title: body.title, importance: 'important', parent_id: parent }));
    }
    res.statusCode = 404;
    res.end('{}');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const port = server.address().port;
    const call = runtimeCall(options({ runtimeUrl: `http://127.0.0.1:${port}` }));
    await call(['candidates', 'fact']);
    await call(['update', id, '--content', 'updated', '--expected-revision', 'rev-1']);
    const patchCall = calls.find(c => c.method === 'PATCH' && c.url === `/v1/memories/${id}`);
    assert.equal(patchCall.body.expected_revision, 'rev-1');

    const tools = memoryTools(async args => {
      if (args[0] === 'prompt') return { status: 'ok', summary: { instructions: 'policy' } };
      if (args[0] === 'recall') return { status: 'ok', details: [] };
      if (args[0] === 'candidates') return { status: 'ok', details: { merge: [] } };
      if (args[0] === 'show') return { status: 'ok', summary: { id: args[1] }, details: { entry: { id: args[1], content: 'body', importance: 'important' } } };
      if (args[0] === 'remember') {
        const err = new Error('candidate_review_required (HTTP 422)');
        err.code = 'candidate_review_required';
        err.status = 422;
        throw err;
      }
      return { status: 'ok', summary: {}, details: {} };
    });
    await tools.run({ command: 'recall', args: ['fact'] });
    await tools.run({ command: 'prompt', args: [] });
    await tools.run({ command: 'candidates', args: ['fact'] });
    await tools.run({ command: 'show', args: [parent] });
    await assert.rejects(tools.run({ command: 'remember', args: ['fact', '--title', 'Fact.', '--parent', parent] }), e => e.code === 'candidate_review_required');
    assert.equal(tools.uncertain, false);
    assert.equal(tools.finish(JSON.stringify({ result: 'pending', ids: [parent] })).result, 'pending');
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

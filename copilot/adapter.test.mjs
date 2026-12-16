import assert from 'node:assert/strict';
import { test } from 'node:test';
import { once } from 'node:events';
import { adapter } from './adapter.ts';

const input = { model: 'auto', messages: [
  { role: 'system', content: 'English language' }, { role: 'assistant', content: 'Hello' },
  { role: 'user', content: '/help' },
] };

async function fixture(t) {
  const auth = { isAuthenticated: true, authType: 'user', login: 'private', statusMessage: 'private' };
  const state = { auth, calls: [], tools: [], mode: { success: true, mode: 'manual' },
    selected: { modelId: 'fixture' }, models: [{ id: 'fixture', provider: { kind: 'copilot', id: 'capi' } }] };
  const session = {
    sessionId: 'test', permissionModeResult: state.mode,
    rpc: {
      gitHubAuth: { getStatus: async () => auth },
      accounts: { set: async params => { state.command = params; return { ok: true }; } },
      model: { getCurrent: async () => state.selected },
      tools: {
        initializeAndValidate: async () => { state.validated = true; },
        getCurrentMetadata: async () => ({ tools: state.tools }),
      },
    },
    sendAndWait: async msg => {
      state.calls.push(msg);
      if (state.onTurn) return state.onTurn();
      return { type: 'assistant.message', data: { content: 'Response', extra: 'private' } };
    },
  };
  const server = adapter(options => {
    state.client = options;
    return {
      start: async () => {}, getAuthStatus: async () => auth,
      createSession: async opts => { state.config = opts; return session; },
      listModels: async () => state.models,
      deleteSession: async id => { state.deleted = id; }, forceStop: async () => { state.stopped = true; },
    };
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  state.request = async (path = '/generate', data = input, headers = {}) => {
    const resp = await fetch(`http://127.0.0.1:${server.address().port}${path}`, path === '/status' ? {} : {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...headers },
      body: typeof data === 'string' ? data : JSON.stringify(data),
    });
    return [resp.status, await resp.json()];
  };
  return state;
}

test('only signed-in user; status omits identity and no session is started', async t => {
  const s = await fixture(t);
  assert.deepEqual(await s.request('/status'), [200, { connected: true, plan: null }]);
  for (const source of ['env', 'gh-cli', 'api-key', 'token', undefined]) {
    s.auth.authType = source;
    assert.deepEqual(await s.request('/status'), [200, { connected: false, plan: null }]);
    assert.equal((await s.request())[0], 401);
  }
  assert.equal(s.config, undefined);
  assert.equal(s.stopped, true);
});

test('one JSON transcript, no tools, provider or credentials; ephemeral session', async t => {
  const s = await fixture(t);
  assert.deepEqual(await s.request(), [200, { text: 'Response' }]);
  assert.equal(s.client.mode, 'empty');
  assert.equal(s.client.useLoggedInUser, true);
  assert.deepEqual(Object.keys(s.client.env).sort(), ['COPILOT_TELEMETRY_DISABLED', 'HOME', 'PATH']);
  assert.equal(s.config.model, undefined);
  assert.equal(s.config.provider, undefined);
  assert.deepEqual(s.config.availableTools, []);
  assert.deepEqual(s.config.excludedTools, ['builtin:*', 'mcp:*', 'custom:*']);
  assert.equal(s.config.enableConfigDiscovery, false);
  assert.equal(s.validated, true);
  assert.deepEqual(s.calls, [{ prompt: 'Conversation (JSON):\n' + JSON.stringify(input.messages) }]);
  assert.equal(s.deleted, 'test');
  assert.equal(s.stopped, true);
  assert.equal((await s.request('/generate', { ...input, model: 'fixture' }))[0], 200);
  assert.deepEqual(s.config.allowedModels, ['fixture']);
});

test('no turn with tools, missing metadata, other permission mode, ambiguous provider or model change', async t => {
  const s = await fixture(t);
  for (const tools of [[{ name: 'example' }], null, undefined]) {
    s.tools = tools;
    assert.equal((await s.request())[0], 503);
  }
  s.tools = [];
  s.mode.mode = 'assisted';
  assert.equal((await s.request())[0], 503);
  s.mode.mode = 'manual';
  assert.equal((await s.request('/generate', { ...input, model: 'other' }))[0], 503);
  s.models[0].provider = undefined;
  assert.equal((await s.request())[0], 503);
  assert.equal(s.calls.length, 0);
  assert.equal(s.deleted, 'test');
});

test('reject every permission and tool attempt; do not relay errors or partial output', async t => {
  const s = await fixture(t);
  let decision, hook;
  s.onTurn = () => {
    decision = s.config.onPermissionRequest({ kind: 'anything' });
    hook = s.config.hooks.onPreToolUse({});
    return { type: 'assistant.message', data: { content: 'private' } };
  };
  assert.deepEqual(await s.request(), [502, { error: 'copilot_unavailable' }]);
  assert.equal(decision.kind, 'reject');
  assert.equal(hook.permissionDecision, 'deny');
  s.onTurn = () => { throw new Error('private'); };
  assert.deepEqual(await s.request(), [502, { error: 'copilot_unavailable' }]);
  assert.equal(s.deleted, 'test');
});

test('only the active local user may be signed out, without sending any prompt', async t => {
  const s = await fixture(t);
  assert.equal((await s.request('/logout', { account: 'other' }))[0], 400);
  assert.equal(s.command, undefined);
  assert.deepEqual(await s.request('/logout', ''), [200, { connected: false, plan: null }]);
  assert.deepEqual(s.command, { command: { kind: 'logout' } });
  assert.equal(s.calls.length, 0);
});

test('reject unknown fields, non-text, over-limit and browser requests before SDK startup', async t => {
  const s = await fixture(t);
  for (const data of ['{', { ...input, tools: [] }, { ...input, model: 'provider/x' },
    { ...input, messages: [{ role: 'user', content: [] }] },
    { ...input, messages: [{ role: 'tool', content: 'example' }] }]) {
    assert.equal((await s.request('/generate', data))[0], 400);
  }
  assert.equal((await s.request('/generate', input, { 'content-type': 'text/plain' }))[0], 415);
  assert.equal((await s.request('/generate', input, { origin: 'https://example.org' }))[0], 403);
  assert.equal((await s.request('/generate', 'a'.repeat(262145)))[0], 413);
  assert.equal(s.client, undefined);
});

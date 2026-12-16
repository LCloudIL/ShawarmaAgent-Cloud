import { createServer, type IncomingMessage } from 'node:http';
import type { CopilotClient, CopilotClientOptions, SessionConfig } from '@github/copilot-sdk';

const MAX_BYTES = 256 * 1024;
const OFF = { connected: false, plan: null };
const WORK = '/work';
type Input = { model: string; messages: { role: 'system' | 'user' | 'assistant'; content: string }[] };
type Factory = (options: CopilotClientOptions) => CopilotClient;

class Failure extends Error {
  status: number;
  constructor(status: number) { super(); this.status = status; }
}

function isInput(value: unknown): value is Input {
  const v = value as Input;
  return !!v && typeof v.model === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/.test(v.model)
    && Object.keys(v).length === 2 && Array.isArray(v.messages)
    && v.messages.length > 0 && v.messages.length <= 128
    && v.messages.every(m => m && Object.keys(m).length === 2
      && ['system', 'user', 'assistant'].includes(m.role)
      && typeof m.content === 'string' && m.content.trim().length > 0)
    && v.messages.some(m => m.role === 'user');
}

async function body(req: IncomingMessage, logout: boolean): Promise<unknown> {
  const mime = req.headers['content-type'] ?? '';
  if ((!logout || mime) && !/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(mime)) throw new Failure(415);
  if (req.headers['content-encoding']) throw new Failure(415);
  if (Number(req.headers['content-length']) > MAX_BYTES) throw new Failure(413);
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > MAX_BYTES) throw new Failure(413);
    chunks.push(chunk);
  }
  if (logout && !size) return {};
  if (!mime) throw new Failure(415);
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
  } catch { throw new Failure(400); }
}

function sessionOptions(model: string | undefined, blocked: () => void): SessionConfig {
  return {
    ...(model && model !== 'auto' ? { model, allowedModels: [model] } : {}),
    workingDirectory: WORK,
    systemMessage: {
      mode: 'replace',
      content: 'You are a text-only assistant. The input is a JSON conversation in chronological order. Answer the last user message in context. Do not call tools or perform external actions.',
    },
    availableTools: [], excludedTools: ['builtin:*', 'mcp:*', 'custom:*'], tools: [],
    toolSearch: { enabled: false }, imageGeneration: { enabled: false },
    permissionMode: 'manual',
    managedSettings: { permissions: {
      disableBypassPermissionsMode: 'disable', disableAssistedPermissionsMode: true,
      allow: [], limitTo: [],
    } },
    onPermissionRequest: () => { blocked(); return { kind: 'reject' }; },
    hooks: { onPreToolUse: () => { blocked(); return { permissionDecision: 'deny' }; } },
    enableConfigDiscovery: false, enableFileHooks: false, enableHostGitOperations: false,
    skipCustomInstructions: true, enableOnDemandInstructionDiscovery: false,
    mcpServers: {}, disabledMcpServers: ['github', 'github-mcp-server'], enableMcpApps: false,
    customAgents: [], includedBuiltinAgents: [], includedBuiltinSkills: [], enableSkills: false,
    enableSessionTelemetry: false, enableSessionStore: false, enableFileChangeTracking: false,
    infiniteSessions: { enabled: false }, memory: { enabled: false },
  };
}

async function run(client: CopilotClient, path: string, input: Input | undefined, signal: AbortSignal) {
  await client.start();
  const auth = await client.getAuthStatus();
  const connected = auth.isAuthenticated === true && auth.authType === 'user';
  if (path === '/status') return { connected, plan: null };
  if (!connected) {
    if (path === '/logout' && auth.isAuthenticated === false) return OFF;
    throw new Failure(401);
  }

  let blocked = false;
  const session = await client.createSession(sessionOptions(input?.model, () => { blocked = true; }));
  try {
    const user = await session.rpc.gitHubAuth.getStatus();
    if (!user.isAuthenticated || user.authType !== 'user') throw new Failure(401);
    if (path === '/logout') {
      // The SDK's no-selector logout targets only the active local account.
      signal.throwIfAborted();
      const result = await session.rpc.accounts.set({ command: { kind: 'logout' } });
      if (!result.ok || result.moreUsers) throw new Failure(502);
      return OFF;
    }
    const mode = session.permissionModeResult;
    if (!input || !mode?.success || mode.mode !== 'manual') throw new Failure(503);
    // No BYOK or provider-qualified IDs. Do not silently substitute a named model.
    const selected = await session.rpc.model.getCurrent();
    const models = await client.listModels();
    const matching = models.filter(m => m.id === selected.modelId || selected.modelId === 'auto');
    if ((input.model !== 'auto' && input.model !== selected.modelId) || !matching.length ||
        matching.some(m => m.provider?.kind !== 'copilot' ||
          (selected.providerId && m.provider.id !== selected.providerId))) throw new Failure(503);

    await session.rpc.tools.initializeAndValidate();
    const { tools } = await session.rpc.tools.getCurrentMetadata();
    if (!Array.isArray(tools) || tools.length || blocked) throw new Failure(503);
    signal.throwIfAborted();
    // A fixed text prefix and JSON encoding keep slash commands and role labels inside data.
    const prompt = 'Conversation (JSON):\n' + JSON.stringify(input.messages);
    const reply = await session.sendAndWait({ prompt }, 90_000);
    if (blocked || reply?.type !== 'assistant.message' || reply.agentId || reply.data.toolRequests?.length
        || typeof reply.data.content !== 'string' || !reply.data.content.trim()) throw new Failure(502);
    return { text: reply.data.content };
  } finally {
    // Unlike disconnect(), deleteSession also removes the SDK's persisted session.
    await client.deleteSession(session.sessionId);
  }
}

export function adapter(createClient: Factory) {
  // Separate short-lived runtimes pick up local sign-in changes without sharing sessions.
  const busy = new Set<string>();
  return createServer({ requestTimeout: 15_000, headersTimeout: 10_000 }, async (req, res) => {
    const path = req.url ?? '';
    const slot = path === '/status' ? 'status' : 'change';
    const send = (status: number, value: unknown) => {
      if (res.destroyed) return;
      res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', Connection: 'close' });
      res.end(JSON.stringify(value));
    };
    let acquired = false;
    try {
      if (req.headers.origin || req.headers['sec-fetch-site']) throw new Failure(403);
      let input: Input | undefined;
      if (req.method === 'POST' && (path === '/generate' || path === '/logout')) {
        const data = await body(req, path === '/logout');
        if (path === '/generate') {
          if (!isInput(data)) throw new Failure(400);
          input = data;
        } else if (!data || typeof data !== 'object' || Array.isArray(data) || Object.keys(data).length) {
          throw new Failure(400);
        }
      } else if (req.method !== 'GET' || path !== '/status') throw new Failure(404);
      if (busy.has(slot)) throw new Failure(429);
      busy.add(slot);
      acquired = true;
      const client = createClient({
        mode: 'empty', useLoggedInUser: true, logLevel: 'none',
        workingDirectory: WORK, baseDirectory: '/state/.copilot',
        env: { HOME: '/state', PATH: '/usr/local/bin:/usr/bin:/bin', COPILOT_TELEMETRY_DISABLED: 'true' },
      });
      const controller = new AbortController();
      const cancel = () => controller.abort();
      const timeout = setTimeout(cancel, input ? 110_000 : 15_000);
      res.once('close', cancel);
      try {
        const aborted = new Promise<never>((_, reject) => {
          controller.signal.addEventListener('abort', () => reject(new Failure(504)), { once: true });
        });
        const result = await Promise.race([run(client, path, input, controller.signal), aborted]);
        send(200, result);
      } finally {
        clearTimeout(timeout);
        res.off('close', cancel);
        await client.forceStop().catch(() => {});
      }
    } catch (err) {
      send(err instanceof Failure ? err.status : 502, { error: 'copilot_unavailable' });
    } finally {
      if (acquired) busy.delete(slot);
    }
  });
}

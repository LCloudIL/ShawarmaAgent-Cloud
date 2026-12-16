import { CopilotClient, RuntimeConnection } from '@github/copilot-sdk';
import { adapter } from './adapter.ts';

process.umask(0o077);
const server = adapter(options => new CopilotClient({ ...options, connection: RuntimeConnection.forStdio() }));
server.listen(8787, '0.0.0.0');

import { startServer } from './server';

const args = new Set(process.argv.slice(2));
const demo = args.has('--demo');
const portFlagIdx = process.argv.indexOf('--port');
const port = portFlagIdx >= 0 ? Number(process.argv[portFlagIdx + 1]) : undefined;

const srv = await startServer({ demo, ...(port !== undefined ? { port } : {}) });
console.log(
  `[magpie-prompt-probe] listening at http://127.0.0.1:${srv.port}${demo ? ' (demo mode)' : ''}`,
);

const shutdown = async () => {
  await srv.close();
  process.exit(0);
};

process.on('SIGINT', () => void shutdown());
process.on('SIGTERM', () => void shutdown());

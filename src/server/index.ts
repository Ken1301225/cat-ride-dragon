import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CodexAdapter } from './adapters/codex-adapter.js';
import { CodexSessionScanner } from './adapters/codex-session-scanner.js';
import { RunManager } from './run-manager.js';
import { RunStore } from './run-store.js';
import { createRiderServer } from './tools.js';

function parseArg(flag: string): string | undefined {
  for (let i = 2; i < process.argv.length; i++) {
    const arg = process.argv[i]!;
    if (arg === flag && process.argv[i + 1]) {
      return process.argv[i + 1];
    }
    if (arg.startsWith(`${flag}=`)) {
      return arg.slice(flag.length + 1);
    }
  }
  return undefined;
}

const currentDir = path.dirname(fileURLToPath(import.meta.url));

const dataDir =
  parseArg('--data-dir') ??
  process.env.CAT_RIDE_DRAGON_DATA_DIR ??
  path.join(os.homedir(), '.gemini', 'config', 'plugins', 'cat-ride-dragon', 'data');

const defaultAppHtmlPath = path.join(currentDir, 'app.html');

function loadAppHtml(): string {
  const htmlPath =
    process.env.CAT_RIDE_DRAGON_APP_HTML ?? parseArg('--app-html') ?? defaultAppHtmlPath;
  if (!fs.existsSync(htmlPath)) {
    return `<!doctype html><html><body style="font-family:system-ui;padding:16px"><h3>Cat Ride Dragon UI not built</h3><p>Missing ${htmlPath}</p></body></html>`;
  }
  return fs.readFileSync(htmlPath, 'utf8');
}

const store = new RunStore(dataDir);
store.loadAll();

const adapter = new CodexAdapter();
const scanner = new CodexSessionScanner();
const runManager = new RunManager(store, adapter, scanner);
const server = createRiderServer({ runManager, loadAppHtml });

const transport = new StdioServerTransport();
await server.connect(transport);

// Talks to `<exe> mcp` the way MCP clients do (pipes, no shell, hidden window) for "MCP: Yasin's
// Windows checks", then prints the setup commands DoIT's Settings would show for that exe.
//
//   node mcp-probe.mjs <path to doit-preview.exe, or the alias name doit-preview> [--stderr=pipe] [--hold]
//
// --stderr=pipe  hand the server a stderr pipe instead of this console (the SDK's default is to inherit)
// --hold         keep the server running until it exits by itself (updates) or Ctrl+C
import { spawn } from 'node:child_process';
import path from 'node:path';

const args = process.argv.slice(2);
const exe = args.find((arg) => !arg.startsWith('--'));
const stderrMode = args.includes('--stderr=pipe') ? 'pipe' : 'inherit';
const hold = args.includes('--hold');
if (!exe) {
  console.log('usage: node mcp-probe.mjs <path to doit-preview.exe, or doit-preview> [--stderr=pipe] [--hold]');
  process.exit(2);
}

const started = Date.now();
const seconds = () => `${((Date.now() - started) / 1000).toFixed(1)} s`;
const child = spawn(exe, ['mcp'], { stdio: ['pipe', 'pipe', stderrMode], windowsHide: true, shell: false });
child.on('error', (error) => {
  console.log(`FAIL could not start ${exe}: ${error.message}`);
  process.exit(1);
});
child.stdin.on('error', () => {}); // the server may exit before we finish writing
if (stderrMode === 'pipe') {
  child.stderr.on('data', (data) => process.stdout.write(`[stderr] ${data}`));
}
let buffer = '';
const waiting = new Map();
let exitedEarly = null;
const exited = new Promise((resolve) =>
  child.on('exit', (code, signal) => {
    exitedEarly = { code, signal };
    for (const done of waiting.values()) done(null);
    waiting.clear();
    resolve({ code, signal });
  }),
);
const noReply = () => (exitedEarly ? `the server exited first (code ${exitedEarly.code})` : 'no reply in 5 s');
child.stdout.on('data', (chunk) => {
  buffer += chunk;
  for (let end = buffer.indexOf('\n'); end >= 0; end = buffer.indexOf('\n')) {
    const line = buffer.slice(0, end).trim();
    buffer = buffer.slice(end + 1);
    if (!line) continue;
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      console.log(`FAIL stdout line is not JSON: ${line}`);
      continue;
    }
    waiting.get(message.id)?.(message);
    waiting.delete(message.id);
  }
});

let nextId = 1;
function request(method, params) {
  const id = nextId++;
  if (exitedEarly) return Promise.resolve(null);
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      waiting.delete(id);
      resolve(null);
    }, 5000);
    waiting.set(id, (message) => {
      clearTimeout(timer);
      resolve(message);
    });
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
  });
}

let failed = false;
function check(label, ok, detail) {
  if (!ok) failed = true;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${detail ? `: ${detail}` : ''}`);
}

const modernMeta = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {} };
const discover = await request('server/discover', { _meta: modernMeta });
check('server/discover (new handshake)', discover?.result?.supportedVersions, discover ? JSON.stringify(discover.result?.supportedVersions ?? discover.error) : noReply());

const init = await request('initialize', {
  protocolVersion: '2025-06-18',
  capabilities: {},
  clientInfo: { name: 'mcp-probe.mjs', version: '1' },
});
check('initialize (old handshake)', init?.result?.protocolVersion === '2025-06-18', init ? JSON.stringify(init.result ?? init.error) : noReply());
child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);

const list = await request('tools/list', {});
const tools = list?.result?.tools?.map((tool) => tool.name) ?? [];
check('tools/list', tools.includes('doit_probe'), tools.join(', ') || (list ? JSON.stringify(list.error) : noReply()));

const call = await request('tools/call', { name: 'doit_probe', arguments: {} });
const report = call?.result?.content?.[0]?.text;
check('tools/call doit_probe', Boolean(report), report ? '' : call ? JSON.stringify(call.error) : noReply());
if (report) console.log(report);

if (hold) {
  console.log(`\nHolding the server open (pid ${child.pid}). Update DoIT Preview now; Ctrl+C to stop.`);
  const { code, signal } = await exited;
  console.log(`exit: the server stopped after ${seconds()} (code ${code}, signal ${signal})`);
  process.exit(0);
}

child.stdin.end();
const timeout = new Promise((resolve) => setTimeout(() => resolve(null), 5000));
const exit = await Promise.race([exited, timeout]);
check('exits once stdin closes', exit !== null, exit ? `code ${exit.code}` : 'still running 5 s later');
if (exit === null) child.kill();

if (path.isAbsolute(exe)) {
  const name = path.basename(exe).replace(/\.exe$/i, '');
  const config = JSON.stringify({ command: exe, args: ['mcp'] });
  const link = `cursor://anysphere.cursor-deeplink/mcp/install?name=${name}&config=${encodeURIComponent(Buffer.from(config).toString('base64'))}`;
  console.log(`
Setup commands for this exe, as DoIT's Settings would show them:
  Claude Code:  claude mcp add --scope user ${name} -- "${exe}" mcp
  Codex:        codex mcp add ${name} -- "${exe}" mcp
  Antigravity:  agy mcp add ${name} "${exe}" mcp
  Cursor link:  ${link}
  Cursor JSON:  ${JSON.stringify({ mcpServers: { [name]: { command: exe, args: ['mcp'] } } })}`);
}
process.exit(failed ? 1 : 0);

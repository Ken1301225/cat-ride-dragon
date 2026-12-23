#!/usr/bin/env node
import process from 'node:process';

const args = process.argv.slice(2);
const isResume = args[0] === 'exec' && args[1] === 'resume';

let stdinText = '';
for await (const chunk of process.stdin) {
  stdinText += chunk.toString('utf8');
}
const prompt = stdinText.trim();

function emit(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

process.stderr.write('mock-codex: started\n');

const sessionId = isResume
  ? args.find((a) => a.startsWith('mock-session-')) || 'mock-session-resumed'
  : 'mock-session-001';

if (!isResume) {
  emit({ type: 'thread.started', thread_id: sessionId });
}
emit({ type: 'turn.started' });

if (prompt.includes('fail-task')) {
  emit({
    type: 'item.completed',
    item: { id: 'item_err', type: 'reasoning', text: 'Encountered a fatal error.' },
  });
  emit({ type: 'turn.failed', error: { message: 'Simulated failure' } });
  process.stderr.write('mock-codex: simulated failure\n');
  process.exit(1);
}

if (prompt.includes('slow-task')) {
  emit({
    type: 'item.started',
    item: { id: 'item_cmd_slow', type: 'command_execution', command: 'sleep 10', status: 'in_progress' },
  });
  await sleep(2500);
  emit({
    type: 'item.completed',
    item: {
      id: 'item_cmd_slow',
      type: 'command_execution',
      command: 'sleep 10',
      aggregated_output: 'done sleeping\n',
      exit_code: 0,
      status: 'completed',
    },
  });
  emit({
    type: 'item.completed',
    item: { id: 'item_msg_slow', type: 'agent_message', text: `Completed ${prompt}` },
  });
  emit({
    type: 'turn.completed',
    usage: { input_tokens: 500, output_tokens: 50, cached_input_tokens: 100 },
  });
  process.exit(0);
}

if (prompt.includes('medium-task')) {
  emit({
    type: 'item.completed',
    item: { id: 'item_r', type: 'reasoning', text: `Working on ${prompt}` },
  });
  await sleep(180);
  emit({
    type: 'item.completed',
    item: {
      id: 'item_f',
      type: 'file_change',
      changes: [{ path: 'src/demo.ts', kind: 'update' }],
      status: 'completed',
    },
  });
  emit({
    type: 'item.completed',
    item: { id: 'item_m', type: 'agent_message', text: `Completed ${prompt} on ${sessionId}` },
  });
  emit({
    type: 'turn.completed',
    usage: { input_tokens: 300, output_tokens: 30 },
  });
  process.exit(0);
}

// Default fast-task
emit({
  type: 'item.completed',
  item: { id: 'item_1', type: 'reasoning', text: `Analyzing: ${prompt}` },
});
emit({
  type: 'item.started',
  item: { id: 'item_2', type: 'command_execution', command: 'echo ok', status: 'in_progress' },
});
await sleep(30);
emit({
  type: 'item.completed',
  item: {
    id: 'item_2',
    type: 'command_execution',
    command: 'echo ok',
    aggregated_output: 'ok\n',
    exit_code: 0,
    status: 'completed',
  },
});
emit({
  type: 'item.completed',
  item: {
    id: 'item_3',
    type: 'file_change',
    changes: [{ path: 'src/example.ts', kind: 'update' }],
    status: 'completed',
  },
});
emit({
  type: 'item.completed',
  item: { id: 'item_4', type: 'agent_message', text: `Completed ${prompt} (${sessionId})` },
});
emit({
  type: 'turn.completed',
  usage: { input_tokens: 1200, cached_input_tokens: 600, output_tokens: 80 },
});
process.exit(0);

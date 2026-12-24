import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { QueueMode, SandboxMode } from '../shared/types.js';
import type { RunManager } from './run-manager.js';

export const UI_RESOURCE_URI = 'ui://cat-ride-dragon/app.html';
export const UI_MIME_TYPE = 'text/html;profile=mcp-app';

export interface RiderServerOptions {
  runManager: RunManager;
  loadAppHtml: () => string;
}

function formatError(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function errorResult(message: string) {
  return {
    isError: true,
    content: [{ type: 'text' as const, text: message }],
  };
}

export function createRiderServer({ runManager, loadAppHtml }: RiderServerOptions): McpServer {
  const server = new McpServer(
    { name: 'cat-ride-dragon-rider', version: '1.0.0' },
    { capabilities: { tools: {}, resources: {} } },
  );

  server.registerResource(
    'cat-ride-dragon-app',
    UI_RESOURCE_URI,
    {
      title: 'Cat Ride Dragon',
      description: 'Live side-pane orchestrator and executor monitor for Codex CLI runs.',
      mimeType: UI_MIME_TYPE,
      _meta: {
        ui: {
          prefersBorder: false,
        },
      },
    },
    async () => ({
      contents: [
        {
          uri: UI_RESOURCE_URI,
          mimeType: UI_MIME_TYPE,
          text: loadAppHtml(),
        },
      ],
    }),
  );

  server.registerTool(
    'dragon_ride',
    {
      title: 'Cat Ride Dragon',
      description:
        'Open the Cat Ride Dragon side pane or control a Codex executor run (dispatch, reply, stop). Call with {} to open the pane; call with action="dispatch" to launch a Codex task and stream it live in the side pane.',
      inputSchema: {
        action: z
          .enum(['open', 'dispatch', 'dispatch_parallel', 'reply', 'stop'])
          .optional()
          .describe('Action to perform. Defaults to "open". Use "dispatch_parallel" for Orca-style isolated parallel Codex pods.'),
        conversationId: z
          .string()
          .optional()
          .describe('Conversation ID from <user_information> for grouping runs.'),
        runId: z.string().optional().describe('Target run ID (optional for open, required for reply/stop).'),
        title: z.string().optional().describe('Short 3-8 word label for a dispatched run.'),
        prompt: z.string().optional().describe('Task brief (dispatch) or follow-up instruction (reply).'),
        tasks: z
          .array(
            z.object({
              title: z.string().min(1),
              prompt: z.string().min(1),
              model: z.string().optional(),
              sandbox: z.enum(['read-only', 'workspace-write', 'danger-full-access']).optional(),
            }),
          )
          .optional()
          .describe('Parallel task definitions for action="dispatch_parallel" (defaults to isolated git worktrees).'),
        cwd: z.string().optional().describe('Absolute working directory for dispatch / dispatch_parallel.'),
        sandbox: z
          .enum(['read-only', 'workspace-write', 'danger-full-access'])
          .optional()
          .describe('Codex sandbox policy for dispatch. Defaults to workspace-write.'),
        model: z.string().optional().describe('Optional Codex model override.'),
        worktree: z.boolean().optional().describe('Run Codex in a new managed Git worktree.'),
        mode: z
          .enum(['queue', 'interrupt'])
          .optional()
          .describe('When replying to a running Dragon: queue (default) or interrupt.'),
        clearQueue: z
          .boolean()
          .optional()
          .describe('When stopping, also cancel queued turns (default true).'),
      },
      _meta: {
        ui: {
          resourceUri: UI_RESOURCE_URI,
        },
        'com.google.antigravity/ui': {
          entrypoints: [
            {
              type: 'aux_pane',
              title: 'Cat Ride Dragon',
              hideFloatingComposer: true,
            },
          ],
        },
      },
    },
    async (args) => {
      try {
        const action = args.action ?? 'open';

        if (action === 'dispatch') {
          if (!args.prompt?.trim()) {
            return errorResult('dispatch requires a non-empty prompt.');
          }
          if (!args.cwd?.trim()) {
            return errorResult('dispatch requires an absolute cwd path.');
          }
          const run = runManager.dispatch({
            title: args.title?.trim() || 'Codex task',
            prompt: args.prompt.trim(),
            cwd: args.cwd.trim(),
            conversationId: args.conversationId,
            sandbox: args.sandbox as SandboxMode | undefined,
            model: args.model,
            worktree: args.worktree,
          });
          const state = runManager.getState(args.conversationId ?? run.conversationId, run.id, {
            compactForToolResult: true,
          });
          return {
            content: [
              {
                type: 'text' as const,
                text: `Dispatched "${run.title}" to Codex (${run.id}, sandbox=${run.sandbox}). Side pane opened for live streaming. Call dragon_wait(runId="${run.id}") to monitor progress.`,
              },
            ],
            structuredContent: state as unknown as Record<string, unknown>,
          };
        }

        if (action === 'dispatch_parallel') {
          if (!args.tasks || args.tasks.length === 0) {
            return errorResult('dispatch_parallel requires a non-empty tasks array.');
          }
          if (!args.cwd?.trim()) {
            return errorResult('dispatch_parallel requires an absolute cwd path.');
          }
          const created = runManager.dispatchParallel({
            tasks: args.tasks.map((t) => ({
              title: t.title.trim(),
              prompt: t.prompt.trim(),
              model: t.model,
              sandbox: t.sandbox as SandboxMode | undefined,
            })),
            cwd: args.cwd.trim(),
            conversationId: args.conversationId,
            sandbox: args.sandbox as SandboxMode | undefined,
            model: args.model,
            worktree: args.worktree,
          });
          const first = created[0]!;
          const state = runManager.getState(args.conversationId ?? first.conversationId, first.id, {
            compactForToolResult: true,
          });
          const summaryLines = created.map(
            (r) => `- ${r.id}: "${r.title}" (worktree=${Boolean(r.worktree)}, group=${r.podGroup})`,
          );
          return {
            content: [
              {
                type: 'text' as const,
                text: `Dispatched ${created.length} parallel Codex pods:\n${summaryLines.join('\n')}\nCall dragon_wait on each runId to monitor progress.`,
              },
            ],
            structuredContent: state as unknown as Record<string, unknown>,
          };
        }

        if (action === 'reply') {
          if (!args.runId) return errorResult('reply requires runId.');
          if (!args.prompt?.trim()) return errorResult('reply requires a non-empty prompt.');
          const { run, turn } = runManager.reply({
            runId: args.runId,
            sender: 'cat',
            prompt: args.prompt.trim(),
            mode: (args.mode ?? 'queue') as QueueMode,
          });
          const state = runManager.getState(args.conversationId ?? run.conversationId, run.id, {
            compactForToolResult: true,
          });
          return {
            content: [
              {
                type: 'text' as const,
                text: `Sent Cat turn #${turn.index} (${turn.status}) to "${run.title}" (${run.id}). Call dragon_wait(runId="${run.id}") to monitor completion.`,
              },
            ],
            structuredContent: state as unknown as Record<string, unknown>,
          };
        }

        if (action === 'stop') {
          if (!args.runId) return errorResult('stop requires runId.');
          const run = runManager.stop(args.runId, args.clearQueue ?? true);
          const state = runManager.getState(args.conversationId ?? run.conversationId, run.id, {
            compactForToolResult: true,
          });
          return {
            content: [
              {
                type: 'text' as const,
                text: `Stop requested for "${run.title}" (${run.id}). Status: ${run.status}.`,
              },
            ],
            structuredContent: state as unknown as Record<string, unknown>,
          };
        }

        const state = runManager.getState(args.conversationId, args.runId, {
          forceScan: true,
          compactForToolResult: true,
        });
        const text = state.activeRun
          ? `Cat Ride Dragon opened (${state.runs.length} runs; active: "${state.activeRun.title}" [${state.activeRun.status}]).`
          : 'Cat Ride Dragon opened (no runs yet).';
        return {
          content: [{ type: 'text' as const, text }],
          structuredContent: state as unknown as Record<string, unknown>,
        };
      } catch (err) {
        return errorResult(`dragon_ride error: ${formatError(err)}`);
      }
    },
  );

  server.registerTool(
    'dragon_wait',
    {
      title: 'Wait for Dragon Checkpoint',
      description:
        'Wait for the active Codex turn (and queued turns) to finish, or return a structured progress checkpoint after timeoutSeconds. Also returns any direct User -> Dragon interventions so Gemini stays in sync.',
      inputSchema: {
        runId: z.string().describe('Run ID returned by dragon_ride(action="dispatch").'),
        timeoutSeconds: z
          .number()
          .min(1)
          .max(120)
          .optional()
          .describe('Max seconds to wait before returning a live checkpoint (default 60, max 120).'),
      },
    },
    async (args) => {
      try {
        const digest = await runManager.wait(args.runId, args.timeoutSeconds ?? 60);
        const lines: string[] = [
          `Run "${digest.title}" (${digest.runId}) — status: ${digest.runStatus}${digest.timedOut ? ' (checkpoint timeout)' : ''}`,
        ];
        if (digest.sessionId) lines.push(`Session: ${digest.sessionId}`);
        if (digest.activeTurn) {
          lines.push(
            `Turn #${digest.activeTurn.index} (${digest.activeTurn.sender}): ${digest.activeTurn.status} — ${digest.activeTurn.currentPhase}`,
          );
          if (digest.activeTurn.filesTouched.length > 0) {
            lines.push(
              `Files touched: ${digest.activeTurn.filesTouched.map((f) => `${f.displayPath} (${f.action})`).join(', ')}`,
            );
          }
          if (digest.activeTurn.finalReply) {
            lines.push(`Dragon reply:\n${digest.activeTurn.finalReply}`);
          }
          if (digest.activeTurn.errorMessage) {
            lines.push(`Error: ${digest.activeTurn.errorMessage}`);
          }
        }
        if (digest.userInterventions.length > 0) {
          lines.push(
            `User direct-to-Dragon turns (${digest.userInterventions.length}):\n` +
              digest.userInterventions
                .map(
                  (u) =>
                    `- Turn #${u.index} [${u.status}]: "${u.prompt}"${u.finalReply ? ` => ${u.finalReply}` : ''}`,
                )
                .join('\n'),
          );
        }
        lines.push(`Next: ${digest.guidanceHint}`);

        return {
          content: [{ type: 'text' as const, text: lines.join('\n') }],
          structuredContent: digest as unknown as Record<string, unknown>,
        };
      } catch (err) {
        return errorResult(`dragon_wait error: ${formatError(err)}`);
      }
    },
  );

  server.registerTool(
    'dragon_list',
    {
      title: 'List Dragon Runs',
      description: 'List recent Codex runs with status, turn counts, and touched file counts.',
      inputSchema: {
        conversationId: z.string().optional().describe('Filter runs by conversationId.'),
        limit: z.number().int().min(1).max(100).optional().describe('Max runs to return.'),
      },
    },
    async (args) => {
      try {
        const runs = runManager.listRuns(args.conversationId, args.limit);
        const text =
          runs.length === 0
            ? 'No Dragon runs recorded.'
            : runs
                .map(
                  (r) =>
                    `- ${r.id} [${r.status}${r.source === 'external' ? ', background' : ''}] "${r.title}" (${r.turnCount} turns, ${r.filesTouchedCount} files, cwd=${r.cwd})`,
                )
                .join('\n');
        return {
          content: [{ type: 'text' as const, text }],
          structuredContent: { runs },
        };
      } catch (err) {
        return errorResult(`dragon_list error: ${formatError(err)}`);
      }
    },
  );

  server.registerTool(
    'dragon_inspect',
    {
      title: 'Inspect Dragon Turn',
      description:
        'Inspect detailed trace events (including command output) for a specific turn of a Codex run.',
      inputSchema: {
        runId: z.string().describe('Run ID to inspect.'),
        turnId: z.string().optional().describe('Turn ID (defaults to latest turn).'),
        includeCommandOutput: z
          .boolean()
          .optional()
          .describe('Whether to include command stdout/stderr details (default true).'),
      },
    },
    async (args) => {
      try {
        const result = runManager.inspectTurn(
          args.runId,
          args.turnId,
          args.includeCommandOutput ?? true,
        );
        const lines = [
          `Inspecting ${result.runId} / Turn #${result.turn.index} (${result.turn.sender}, ${result.turn.status})`,
          `Prompt: ${result.turn.prompt}`,
          ...result.events.map((e) => {
            const detail =
              e.detail && (e.kind === 'command' || e.kind === 'error')
                ? `\n  ${e.detail.slice(0, 4000)}`
                : '';
            return `[#${e.seq} ${e.kind}] ${e.summary}${detail}`;
          }),
        ];
        return {
          content: [{ type: 'text' as const, text: lines.join('\n') }],
          structuredContent: result as unknown as Record<string, unknown>,
        };
      } catch (err) {
        return errorResult(`dragon_inspect error: ${formatError(err)}`);
      }
    },
  );

  // --- App-only tools (hidden from model, callable only by the side-pane UI) ---

  server.registerTool(
    'app_get_state',
    {
      title: 'Get Side Pane State',
      description: 'App-only tool to fetch full state snapshot for the Cat Ride Dragon side pane.',
      inputSchema: {
        conversationId: z.string().optional(),
        activeRunId: z.string().optional(),
        forceScan: z.boolean().optional(),
      },
      _meta: {
        ui: {
          visibility: ['app'],
        },
      },
    },
    async (args) => {
      try {
        const state = runManager.getState(args.conversationId, args.activeRunId, {
          forceScan: args.forceScan ?? false,
        });
        return {
          content: [{ type: 'text' as const, text: 'ok' }],
          structuredContent: state as unknown as Record<string, unknown>,
        };
      } catch (err) {
        return errorResult(formatError(err));
      }
    },
  );

  server.registerTool(
    'app_poll_run',
    {
      title: 'Poll Run Events',
      description: 'App-only cursor-based incremental polling for live Codex streaming.',
      inputSchema: {
        runId: z.string(),
        afterSeq: z.number().int().min(0),
      },
      _meta: {
        ui: {
          visibility: ['app'],
        },
      },
    },
    async (args) => {
      try {
        const poll = runManager.pollRun(args.runId, args.afterSeq);
        return {
          content: [{ type: 'text' as const, text: 'ok' }],
          structuredContent: poll as unknown as Record<string, unknown>,
        };
      } catch (err) {
        return errorResult(formatError(err));
      }
    },
  );

  server.registerTool(
    'app_send_dragon',
    {
      title: 'Send Direct Order to Dragon',
      description: 'App-only tool for user direct-to-Dragon follow-ups (queue or interrupt).',
      inputSchema: {
        runId: z.string(),
        prompt: z.string().min(1),
        mode: z.enum(['queue', 'interrupt']).optional(),
      },
      _meta: {
        ui: {
          visibility: ['app'],
        },
      },
    },
    async (args) => {
      try {
        const { run } = runManager.reply({
          runId: args.runId,
          sender: 'user',
          prompt: args.prompt.trim(),
          mode: (args.mode ?? 'queue') as QueueMode,
        });
        const state = runManager.getState(run.conversationId, run.id);
        return {
          content: [{ type: 'text' as const, text: 'ok' }],
          structuredContent: state as unknown as Record<string, unknown>,
        };
      } catch (err) {
        return errorResult(formatError(err));
      }
    },
  );

  server.registerTool(
    'app_stop_run',
    {
      title: 'Stop Active Dragon Run',
      description: 'App-only tool to stop the running Codex turn and clear queued turns.',
      inputSchema: {
        runId: z.string(),
      },
      _meta: {
        ui: {
          visibility: ['app'],
        },
      },
    },
    async (args) => {
      try {
        const run = runManager.stop(args.runId, true);
        const state = runManager.getState(run.conversationId, run.id);
        return {
          content: [{ type: 'text' as const, text: 'ok' }],
          structuredContent: state as unknown as Record<string, unknown>,
        };
      } catch (err) {
        return errorResult(formatError(err));
      }
    },
  );

  server.registerTool(
    'app_get_diff',
    {
      title: 'Get Run Diff for Review',
      description: 'App-only tool to load live git or trace unified diffs for Orca-style inline code review.',
      inputSchema: {
        runId: z.string(),
      },
      _meta: {
        ui: {
          visibility: ['app'],
        },
      },
    },
    async (args) => {
      try {
        const diff = runManager.getDiff(args.runId);
        return {
          content: [{ type: 'text' as const, text: 'ok' }],
          structuredContent: diff as unknown as Record<string, unknown>,
        };
      } catch (err) {
        return errorResult(formatError(err));
      }
    },
  );

  server.registerTool(
    'app_create_run',
    {
      title: 'Create New Dragon Pod',
      description: 'App-only tool to spawn a new Codex pod directly from the side pane.',
      inputSchema: {
        title: z.string().min(1),
        prompt: z.string().min(1),
        cwd: z.string().min(1),
        conversationId: z.string().optional(),
        sandbox: z.enum(['read-only', 'workspace-write', 'danger-full-access']).optional(),
        worktree: z.boolean().optional(),
      },
      _meta: {
        ui: {
          visibility: ['app'],
        },
      },
    },
    async (args) => {
      try {
        const run = runManager.dispatch({
          title: args.title.trim(),
          prompt: args.prompt.trim(),
          cwd: args.cwd.trim(),
          conversationId: args.conversationId,
          sandbox: args.sandbox as SandboxMode | undefined,
          worktree: args.worktree,
        });
        const state = runManager.getState(args.conversationId ?? run.conversationId, run.id);
        return {
          content: [{ type: 'text' as const, text: 'ok' }],
          structuredContent: state as unknown as Record<string, unknown>,
        };
      } catch (err) {
        return errorResult(formatError(err));
      }
    },
  );

  return server;
}

import fs from 'node:fs';
import path from 'node:path';
import type { Run } from '../shared/types.js';

export class RunStore {
  private readonly runsDir: string;
  private readonly runs = new Map<string, Run>();

  constructor(dataDir: string) {
    this.runsDir = path.join(dataDir, 'runs');
    fs.mkdirSync(this.runsDir, { recursive: true });
  }

  loadAll(): Run[] {
    this.runs.clear();
    if (!fs.existsSync(this.runsDir)) return [];

    const files = fs.readdirSync(this.runsDir).filter((f) => f.endsWith('.json'));
    const now = new Date().toISOString();

    for (const file of files) {
      const fullPath = path.join(this.runsDir, file);
      try {
        const raw = fs.readFileSync(fullPath, 'utf8');
        const run = JSON.parse(raw) as Run;
        if (!run || typeof run.id !== 'string' || !Array.isArray(run.turns)) continue;

        let mutated = false;
        for (const turn of run.turns) {
          if (turn.status === 'running' || turn.status === 'queued') {
            turn.status = 'interrupted';
            turn.endedAt = turn.endedAt ?? now;
            run.lastSeq += 1;
            turn.events.push({
              seq: run.lastSeq,
              turnId: turn.id,
              ts: now,
              kind: 'status',
              status: 'failed',
              summary: 'Turn interrupted by server restart',
            });
            mutated = true;
          }
        }
        if (run.status === 'running' || mutated) {
          run.status = 'stopped';
          run.updatedAt = now;
          mutated = true;
        }

        this.runs.set(run.id, run);
        if (mutated) {
          this.saveRun(run);
        }
      } catch {
        // Ignore unreadable/corrupt run files so startup stays resilient.
      }
    }

    return this.listRuns();
  }

  saveRun(run: Run): void {
    this.runs.set(run.id, run);
    fs.mkdirSync(this.runsDir, { recursive: true });
    const target = path.join(this.runsDir, `${run.id}.json`);
    const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(run, null, 2), 'utf8');
    fs.renameSync(tmp, target);
  }

  getRun(runId: string): Run | undefined {
    return this.runs.get(runId);
  }

  listRuns(conversationId?: string, limit?: number): Run[] {
    let items = Array.from(this.runs.values());
    if (conversationId) {
      items = items.filter((r) => r.conversationId === conversationId);
    }
    items.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    if (typeof limit === 'number' && limit > 0) {
      return items.slice(0, limit);
    }
    return items;
  }
}

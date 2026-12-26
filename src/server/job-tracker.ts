import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { JobKind, JobStatus, ProgressSnapshot, TrackedJob } from '../shared/types.js';
import { estimateEtaSeconds, parseProgressFromText, type ProgressSample } from './progress-parser.js';

export interface StartJobParams {
  title: string;
  kind?: JobKind;
  runId?: string;
  conversationId?: string;
  logPath?: string;
  current?: number;
  total?: number;
  percent?: number;
  unit?: string;
  stage?: string;
  rateText?: string;
  metrics?: Record<string, string>;
}

export interface UpdateJobParams {
  jobId: string;
  current?: number;
  total?: number;
  percent?: number;
  unit?: string;
  stage?: string;
  label?: string;
  rateText?: string;
  etaSeconds?: number;
  metrics?: Record<string, string>;
  status?: JobStatus;
  errorMessage?: string;
}

interface StoredJobRecord {
  job: TrackedJob;
  samples: ProgressSample[];
  lastLogMtimeMs?: number;
  lastLogSize?: number;
}

const LOG_TAIL_BYTES = 16 * 1024;

function readTailText(filePath: string): { text: string; mtimeMs: number; size: number } | null {
  try {
    const stat = fs.statSync(filePath);
    const fd = fs.openSync(filePath, 'r');
    try {
      const len = Math.min(stat.size, LOG_TAIL_BYTES);
      const offset = Math.max(0, stat.size - len);
      const buf = Buffer.alloc(len);
      const read = fs.readSync(fd, buf, 0, len, offset);
      return {
        text: buf.subarray(0, read).toString('utf8'),
        mtimeMs: stat.mtimeMs,
        size: stat.size,
      };
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return null;
  }
}

function computePercent(current?: number, total?: number, explicitPercent?: number): number | undefined {
  if (typeof explicitPercent === 'number' && Number.isFinite(explicitPercent)) {
    return Math.max(0, Math.min(100, Math.round(explicitPercent * 10) / 10));
  }
  if (typeof current === 'number' && typeof total === 'number' && total > 0) {
    return Math.max(0, Math.min(100, Math.round((current / total) * 1000) / 10));
  }
  return undefined;
}

export class JobTracker {
  private readonly jobsFile: string;
  private readonly records = new Map<string, StoredJobRecord>();

  constructor(dataDir: string) {
    fs.mkdirSync(dataDir, { recursive: true });
    this.jobsFile = path.join(dataDir, 'jobs.json');
  }

  loadAll(): TrackedJob[] {
    this.records.clear();
    if (!fs.existsSync(this.jobsFile)) return [];
    try {
      const raw = JSON.parse(fs.readFileSync(this.jobsFile, 'utf8')) as StoredJobRecord[];
      if (Array.isArray(raw)) {
        for (const rec of raw) {
          if (rec?.job?.id) {
            this.records.set(rec.job.id, {
              job: rec.job,
              samples: Array.isArray(rec.samples) ? rec.samples : [],
              lastLogMtimeMs: rec.lastLogMtimeMs,
              lastLogSize: rec.lastLogSize,
            });
          }
        }
      }
    } catch {
      // Ignore corrupt jobs file.
    }
    return this.listJobs();
  }

  private save(): void {
    const tmp = `${this.jobsFile}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(Array.from(this.records.values()), null, 2), 'utf8');
    fs.renameSync(tmp, this.jobsFile);
  }

  private recordSample(rec: StoredJobRecord, percent?: number): void {
    if (percent === undefined) return;
    const now = Date.now();
    const last = rec.samples[rec.samples.length - 1];
    if (!last || Math.abs(last.percent - percent) >= 0.05 || now - last.ts >= 5000) {
      rec.samples.push({ ts: now, percent });
      if (rec.samples.length > 40) {
        rec.samples.splice(0, rec.samples.length - 40);
      }
    }
  }

  private refreshLogJob(rec: StoredJobRecord): boolean {
    const { job } = rec;
    if (!job.logPath || job.status !== 'running') return false;

    const tail = readTailText(job.logPath);
    if (!tail) return false;
    if (rec.lastLogMtimeMs === tail.mtimeMs && rec.lastLogSize === tail.size) {
      return false;
    }

    rec.lastLogMtimeMs = tail.mtimeMs;
    rec.lastLogSize = tail.size;

    const parsed = parseProgressFromText(tail.text);
    if (!parsed) return false;

    const merged: ProgressSnapshot = {
      ...job.progress,
      ...parsed,
      metrics: parsed.metrics
        ? { ...(job.progress.metrics ?? {}), ...parsed.metrics }
        : job.progress.metrics,
      updatedAt: new Date().toISOString(),
    };
    this.recordSample(rec, merged.percent);
    if (merged.etaSeconds === undefined) {
      merged.etaSeconds = estimateEtaSeconds(rec.samples);
    }
    merged.elapsedSeconds =
      merged.elapsedSeconds ??
      Math.max(0, Math.round((Date.now() - Date.parse(job.startedAt)) / 1000));

    job.progress = merged;
    job.updatedAt = merged.updatedAt;
    return true;
  }

  startJob(params: StartJobParams): TrackedJob {
    const now = new Date().toISOString();
    const id = `job-${crypto.randomBytes(3).toString('hex')}`;
    const percent = computePercent(params.current, params.total, params.percent);
    const job: TrackedJob = {
      id,
      runId: params.runId,
      conversationId: params.conversationId,
      title: params.title.trim() || 'Background job',
      kind: params.kind ?? 'training',
      status: 'running',
      logPath: params.logPath,
      startedAt: now,
      updatedAt: now,
      progress: {
        percent,
        current: params.current,
        total: params.total,
        unit: params.unit,
        stage: params.stage,
        rateText: params.rateText,
        metrics: params.metrics,
        elapsedSeconds: 0,
        updatedAt: now,
      },
    };

    const rec: StoredJobRecord = { job, samples: [] };
    this.recordSample(rec, percent);
    this.records.set(id, rec);

    if (params.logPath) {
      this.refreshLogJob(rec);
    }

    this.save();
    return job;
  }

  updateJob(params: UpdateJobParams): TrackedJob {
    const rec = this.records.get(params.jobId);
    if (!rec) throw new Error(`Tracked job not found: ${params.jobId}`);

    const now = new Date().toISOString();
    const { job } = rec;
    const current = params.current ?? job.progress.current;
    const total = params.total ?? job.progress.total;
    const percent = computePercent(current, total, params.percent) ?? job.progress.percent;

    this.recordSample(rec, percent);
    const etaSeconds =
      params.etaSeconds !== undefined ? params.etaSeconds : estimateEtaSeconds(rec.samples);

    job.progress = {
      ...job.progress,
      percent,
      current,
      total,
      unit: params.unit ?? job.progress.unit,
      stage: params.stage ?? job.progress.stage,
      label: params.label ?? job.progress.label,
      rateText: params.rateText ?? job.progress.rateText,
      etaSeconds,
      elapsedSeconds: Math.max(0, Math.round((Date.now() - Date.parse(job.startedAt)) / 1000)),
      metrics: params.metrics
        ? { ...(job.progress.metrics ?? {}), ...params.metrics }
        : job.progress.metrics,
      updatedAt: now,
    };

    if (params.status) {
      job.status = params.status;
      if (params.status === 'completed' || params.status === 'failed' || params.status === 'stopped') {
        job.endedAt = now;
        if (params.status === 'completed') {
          job.progress.percent = 100;
          job.progress.etaSeconds = 0;
        }
      }
    }
    if (params.errorMessage) {
      job.errorMessage = params.errorMessage;
    }

    job.updatedAt = now;
    this.save();
    return job;
  }

  finishJob(jobId: string, status: 'completed' | 'failed' | 'stopped', errorMessage?: string): TrackedJob {
    return this.updateJob({ jobId, status, errorMessage });
  }

  removeJob(jobId: string): boolean {
    const existed = this.records.delete(jobId);
    if (existed) this.save();
    return existed;
  }

  listJobs(conversationId?: string): TrackedJob[] {
    let mutated = false;
    for (const rec of this.records.values()) {
      if (this.refreshLogJob(rec)) mutated = true;
    }
    if (mutated) this.save();

    let jobs = Array.from(this.records.values()).map((r) => r.job);
    if (conversationId) {
      const scoped = jobs.filter((j) => !j.conversationId || j.conversationId === conversationId);
      if (scoped.length > 0) jobs = scoped;
    }
    jobs.sort((a, b) => {
      const aRun = a.status === 'running' ? 1 : 0;
      const bRun = b.status === 'running' ? 1 : 0;
      if (aRun !== bRun) return bRun - aRun;
      return b.updatedAt.localeCompare(a.updatedAt);
    });
    return jobs.slice(0, 12);
  }
}

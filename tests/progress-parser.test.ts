import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { estimateEtaSeconds, parseProgressFromText } from '../src/server/progress-parser.js';
import { JobTracker } from '../src/server/job-tracker.js';

describe('parseProgressFromText', () => {
  it('parses tqdm training progress with step count, elapsed, ETA, rate, and ML metrics', () => {
    const output = [
      'Starting training...',
      'Epoch 3/10:  45%|████▌     | 450/1000 [01:20<01:38,  5.61it/s, loss=0.234, reward=12.4]',
    ].join('\r');

    const snap = parseProgressFromText(output);
    expect(snap).not.toBeNull();
    expect(snap!.percent).toBe(45);
    expect(snap!.current).toBe(450);
    expect(snap!.total).toBe(1000);
    expect(snap!.elapsedSeconds).toBe(80);
    expect(snap!.etaSeconds).toBe(98);
    expect(snap!.rateText).toBe('5.61 it/s');
    expect(snap!.metrics).toMatchObject({ loss: '0.234', reward: '12.4' });
  });

  it('parses tqdm/huggingface download progress in GB/MB with speed and ETA', () => {
    const output =
      'model-00001.safetensors:  64%|██████▍   | 2.56G/4.00G [00:48<00:27, 53.2MB/s]';

    const snap = parseProgressFromText(output);
    expect(snap).not.toBeNull();
    expect(snap!.percent).toBe(64);
    expect(snap!.current).toBeCloseTo(2.56, 2);
    expect(snap!.total).toBeCloseTo(4.0, 2);
    expect(snap!.unit).toBe('GB');
    expect(snap!.rateText).toBe('53.2 MB/s');
    expect(snap!.etaSeconds).toBe(27);
  });

  it('parses Epoch/Step ML training logs and extracts loss & lr metrics', () => {
    const output = [
      'Epoch 1/10 | Step 100/2000 | loss: 0.912',
      'Epoch 3/10 | Step 600/2000 | loss=0.312 lr=3e-4 eval_reward=14.8 eta 12m30s',
    ].join('\n');

    const snap = parseProgressFromText(output);
    expect(snap).not.toBeNull();
    expect(snap!.percent).toBe(30);
    expect(snap!.current).toBe(600);
    expect(snap!.total).toBe(2000);
    expect(snap!.unit).toBe('step');
    expect(snap!.etaSeconds).toBe(750);
    expect(snap!.metrics).toMatchObject({ loss: '0.312', lr: '3e-4', eval_reward: '14.8' });
  });

  it('parses wget/curl style download percentages with MB/s and eta', () => {
    const output = 'dataset.tar.gz   42% [========>       ] 420.5M / 1.00G  18.4MB/s  eta 32s';
    const snap = parseProgressFromText(output);
    expect(snap).not.toBeNull();
    expect(snap!.percent).toBe(42);
    expect(snap!.rateText).toBe('18.4 MB/s');
    expect(snap!.etaSeconds).toBe(32);
  });

  it('returns null when output contains no progress indicators', () => {
    expect(parseProgressFromText('Tests: 12 passed, 12 total\nDone.')).toBeNull();
  });

  it('estimates ETA smoothly from elapsed samples when explicit ETA is absent', () => {
    const eta = estimateEtaSeconds([
      { ts: 0, percent: 10 },
      { ts: 20_000, percent: 30 },
    ]);
    // 20% in 20s => 1%/s => 70% remaining => 70s
    expect(eta).toBe(70);
  });
});

describe('JobTracker', () => {
  const dirs: string[] = [];

  function makeDir(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crd-jobs-'));
    dirs.push(dir);
    return dir;
  }

  afterEach(() => {
    for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  });

  it('tracks a training log file automatically and updates progress & ETA on listJobs()', () => {
    const dir = makeDir();
    const logPath = path.join(dir, 'train.log');
    fs.writeFileSync(
      logPath,
      'Epoch 2/10:  20%|██        | 200/1000 [00:40<02:40, 5.00it/s, loss=0.450]\n',
      'utf8',
    );

    const tracker = new JobTracker(dir);
    const job = tracker.startJob({
      title: 'PPO Policy Training',
      kind: 'training',
      logPath,
      conversationId: 'conv-train',
    });

    expect(job.progress.percent).toBe(20);
    expect(job.progress.etaSeconds).toBe(160);
    expect(job.progress.metrics?.loss).toBe('0.450');

    // Append newer progress line to log file
    fs.appendFileSync(
      logPath,
      'Epoch 6/10:  60%|██████    | 600/1000 [02:00<01:20, 5.00it/s, loss=0.180]\n',
      'utf8',
    );

    const listed = tracker.listJobs('conv-train');
    expect(listed).toHaveLength(1);
    expect(listed[0]!.progress.percent).toBe(60);
    expect(listed[0]!.progress.etaSeconds).toBe(80);
    expect(listed[0]!.progress.metrics?.loss).toBe('0.180');
  });

  it('supports manual progress updates and persists across restarts', () => {
    const dir = makeDir();
    const tracker1 = new JobTracker(dir);
    const job = tracker1.startJob({
      title: 'Download checkpoints',
      kind: 'download',
      total: 1000,
      unit: 'MB',
    });

    const updated = tracker1.updateJob({
      jobId: job.id,
      current: 250,
      total: 1000,
      unit: 'MB',
      rateText: '25.0 MB/s',
      stage: 'Downloading weights',
    });
    expect(updated.progress.percent).toBe(25);

    const completed = tracker1.finishJob(job.id, 'completed');
    expect(completed.status).toBe('completed');
    expect(completed.progress.percent).toBe(100);

    const tracker2 = new JobTracker(dir);
    tracker2.loadAll();
    expect(tracker2.listJobs()).toHaveLength(1);
    expect(tracker2.listJobs()[0]!.status).toBe('completed');
  });
});

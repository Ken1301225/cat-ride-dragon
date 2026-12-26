import type { ProgressSnapshot } from '../shared/types.js';

export interface ProgressSample {
  ts: number;
  percent: number;
}

function parseDurationToken(raw: string): number | undefined {
  const s = raw.trim().toLowerCase();
  if (!s || s === '?' || s === '--:--') return undefined;

  // HH:MM:SS or MM:SS
  const colon = s.match(/^(\d+):(\d{2})(?::(\d{2}))?$/);
  if (colon) {
    if (colon[3] !== undefined) {
      return Number(colon[1]) * 3600 + Number(colon[2]) * 60 + Number(colon[3]);
    }
    return Number(colon[1]) * 60 + Number(colon[2]);
  }

  // Compound human duration: 1h12m30s, 12m30s, 45s, 2.5m
  let total = 0;
  let matched = false;
  const partRegex = /(\d+(?:\.\d+)?)\s*(hrs|hr|h|mins|min|m|secs|sec|s|d)(?![a-z])/g;
  let m: RegExpExecArray | null;
  while ((m = partRegex.exec(s)) !== null) {
    matched = true;
    const val = Number(m[1]);
    const unit = m[2]!;
    if (unit === 'd') total += val * 86400;
    else if (unit.startsWith('h')) total += val * 3600;
    else if (unit.startsWith('m')) total += val * 60;
    else total += val;
  }
  return matched ? Math.round(total) : undefined;
}

function normalizeSizeUnit(rawUnit: string): string {
  const u = rawUnit.trim().toUpperCase();
  if (u === 'G' || u === 'GB' || u === 'GIB') return 'GB';
  if (u === 'M' || u === 'MB' || u === 'MIB') return 'MB';
  if (u === 'K' || u === 'KB' || u === 'KIB') return 'KB';
  if (u === 'B') return 'B';
  return rawUnit.trim();
}

function extractMetrics(line: string): Record<string, string> | undefined {
  const metrics: Record<string, string> = {};
  const metricNames =
    /(?:^|[\s,|[\]])(loss|train_loss|val_loss|eval_loss|acc|accuracy|lr|reward|eval_reward|mean_reward|ep_rew_mean|fps|sps|grad_norm|kl|entropy|ppl|perplexity)\s*[:=]\s*([-+]?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?%?)/gi;
  let m: RegExpExecArray | null;
  while ((m = metricNames.exec(line)) !== null) {
    metrics[m[1]!] = m[2]!;
  }
  return Object.keys(metrics).length > 0 ? metrics : undefined;
}

function extractRate(line: string): string | undefined {
  const m = line.match(
    /(\d+(?:\.\d+)?)\s*(it\/s|s\/it|steps?\/s|samples?\/s|epochs?\/s|fps|KB\/s|KiB\/s|MB\/s|MiB\/s|GB\/s|GiB\/s|B\/s)\b/i,
  );
  if (!m) return undefined;
  const num = m[1]!;
  const rawUnit = m[2]!;
  const unit = rawUnit
    .replace(/^kb\/s$/i, 'KB/s')
    .replace(/^mb\/s$/i, 'MB/s')
    .replace(/^gb\/s$/i, 'GB/s')
    .replace(/^kib\/s$/i, 'KiB/s')
    .replace(/^mib\/s$/i, 'MiB/s')
    .replace(/^gib\/s$/i, 'GiB/s')
    .replace(/^it\/s$/i, 'it/s')
    .replace(/^s\/it$/i, 's/it');
  return `${num} ${unit}`;
}

function extractExplicitEta(line: string): number | undefined {
  // tqdm bracket: [01:20<01:38, ...]
  const bracket = line.match(/\[[^\]]*<([0-9:?]+)\s*(?:,|\]|$)/);
  if (bracket?.[1]) {
    const secs = parseDurationToken(bracket[1]);
    if (secs !== undefined) return secs;
  }

  // Named ETA: eta 12m30s / ETA: 00:04:12 / remaining: 45s
  const named = line.match(
    /\b(?:eta|remaining|rem|left)\s*[:=]?\s*((?:\d+:\d{2}(?::\d{2})?)|(?:\d+(?:\.\d+)?\s*(?:hrs|hr|h|mins|min|m|secs|sec|s|d)(?![a-z])\s*)+)/i,
  );
  if (named?.[1]) {
    const secs = parseDurationToken(named[1]);
    if (secs !== undefined) return secs;
  }

  return undefined;
}

function extractBracketElapsed(line: string): number | undefined {
  const bracket = line.match(/\[([0-9:]+)<[^\]]+\]/);
  if (bracket?.[1]) {
    return parseDurationToken(bracket[1]);
  }
  return undefined;
}

function clampPercent(val: number): number {
  if (!Number.isFinite(val)) return 0;
  return Math.max(0, Math.min(100, Math.round(val * 10) / 10));
}

function parseSingleProgressLine(line: string, nowIso: string): ProgressSnapshot | null {
  const trimmed = line.trim();
  if (!trimmed) return null;

  const rateText = extractRate(trimmed);
  const etaSeconds = extractExplicitEta(trimmed);
  const elapsedSeconds = extractBracketElapsed(trimmed);
  const metrics = extractMetrics(trimmed);

  // 1. tqdm / HuggingFace bar: `label: 45%|████| 450/1000 [01:20<01:38, 5.61it/s]` or `2.56G/4.00G`
  const tqdmMatch = trimmed.match(
    /^(?:([^|:\n]{1,60}):\s*)?(\d{1,3}(?:\.\d+)?)%\s*\|[^|]*\|\s*(\d+(?:\.\d+)?)([KMGkmg]i?[Bb]?)?\s*\/\s*(\d+(?:\.\d+)?)([KMGkmg]i?[Bb]?)?/,
  );
  if (tqdmMatch) {
    const label = tqdmMatch[1]?.trim() || undefined;
    const percent = clampPercent(Number(tqdmMatch[2]));
    const current = Number(tqdmMatch[3]);
    const total = Number(tqdmMatch[5]);
    const rawUnit = tqdmMatch[6] || tqdmMatch[4];
    const unit = rawUnit ? normalizeSizeUnit(rawUnit) : undefined;
    return {
      percent,
      current,
      total,
      unit,
      label,
      rateText,
      elapsedSeconds,
      etaSeconds,
      metrics,
      sourceLine: trimmed.slice(0, 220),
      updatedAt: nowIso,
    };
  }

  // 2. Step / Iter / Batch / Epoch fraction: `Epoch 3/10 | Step 600/2000`
  const stepMatch = trimmed.match(
    /\b(step|steps|iter|iteration|batch|batches|episode|episodes|update|updates|rollout|rollouts)\s*[:=#]?\s*(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)/i,
  );
  const epochMatch = trimmed.match(/\b(epoch|epochs)\s*[:=#]?\s*(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)/i);

  if (stepMatch) {
    const unit = stepMatch[1]!.toLowerCase().replace(/s$/, '');
    const current = Number(stepMatch[2]);
    const total = Number(stepMatch[3]);
    if (total > 0 && current <= total * 1.01) {
      const pctMatch = trimmed.match(/\((\d{1,3}(?:\.\d+)?)%\)/);
      const percent = pctMatch ? clampPercent(Number(pctMatch[1])) : clampPercent((current / total) * 100);
      const stage = epochMatch ? `Epoch ${epochMatch[2]}/${epochMatch[3]}` : undefined;
      return {
        percent,
        current,
        total,
        unit,
        stage,
        rateText,
        elapsedSeconds,
        etaSeconds,
        metrics,
        sourceLine: trimmed.slice(0, 220),
        updatedAt: nowIso,
      };
    }
  }

  if (epochMatch) {
    const current = Number(epochMatch[2]);
    const total = Number(epochMatch[3]);
    if (total > 0 && current <= total * 1.01) {
      const percent = clampPercent((current / total) * 100);
      return {
        percent,
        current,
        total,
        unit: 'epoch',
        stage: `Epoch ${current}/${total}`,
        rateText,
        elapsedSeconds,
        etaSeconds,
        metrics,
        sourceLine: trimmed.slice(0, 220),
        updatedAt: nowIso,
      };
    }
  }

  // 3. Download size ratio or wget/curl percentage bar: `42% [===>  ] 420.5M / 1.00G 18.4MB/s eta 32s`
  const pctWithBarOrSpeed = trimmed.match(/(\d{1,3}(?:\.\d+)?)%/);
  const sizeRatio = trimmed.match(
    /(\d+(?:\.\d+)?)\s*([KMGkmg]i?[Bb]?)\s*\/\s*(\d+(?:\.\d+)?)\s*([KMGkmg]i?[Bb]?)/,
  );
  if (pctWithBarOrSpeed && (sizeRatio || rateText || etaSeconds !== undefined || /\[[=>#\-\s]{3,}\]/.test(trimmed))) {
    const percent = clampPercent(Number(pctWithBarOrSpeed[1]));
    const current = sizeRatio ? Number(sizeRatio[1]) : undefined;
    const total = sizeRatio ? Number(sizeRatio[3]) : undefined;
    const unit = sizeRatio ? normalizeSizeUnit(sizeRatio[4]!) : undefined;
    return {
      percent,
      current,
      total,
      unit,
      rateText,
      elapsedSeconds,
      etaSeconds,
      metrics,
      sourceLine: trimmed.slice(0, 220),
      updatedAt: nowIso,
    };
  }

  // 4. Standalone size ratio with speed (e.g., `125.4 MB / 500.0 MB 12.5 MB/s`)
  if (sizeRatio && (rateText || etaSeconds !== undefined)) {
    const current = Number(sizeRatio[1]);
    const curUnit = normalizeSizeUnit(sizeRatio[2]!);
    const total = Number(sizeRatio[3]);
    const totUnit = normalizeSizeUnit(sizeRatio[4]!);
    const toBytes = (v: number, u: string) =>
      u === 'GB' ? v * 1e9 : u === 'MB' ? v * 1e6 : u === 'KB' ? v * 1e3 : v;
    const totB = toBytes(total, totUnit);
    const percent = totB > 0 ? clampPercent((toBytes(current, curUnit) / totB) * 100) : undefined;
    return {
      percent,
      current: curUnit === totUnit ? current : undefined,
      total: curUnit === totUnit ? total : undefined,
      unit: totUnit,
      rateText,
      elapsedSeconds,
      etaSeconds,
      metrics,
      sourceLine: trimmed.slice(0, 220),
      updatedAt: nowIso,
    };
  }

  return null;
}

/**
 * Parses the most recent progress snapshot from stdout/stderr/log text (handles `\r` progress redraws).
 */
export function parseProgressFromText(text: string | undefined): ProgressSnapshot | null {
  if (!text) return null;
  const nowIso = new Date().toISOString();
  // Split on both newlines and carriage returns (tqdm/curl/wget overwrite lines using \r)
  const segments = text.split(/[\r\n]+/);
  for (let i = segments.length - 1; i >= Math.max(0, segments.length - 80); i--) {
    const seg = segments[i];
    if (!seg) continue;
    const parsed = parseSingleProgressLine(seg, nowIso);
    if (parsed) return parsed;
  }
  return null;
}

/**
 * Estimates remaining seconds from timestamped percent samples using recent linear slope.
 */
export function estimateEtaSeconds(samples: ProgressSample[]): number | undefined {
  if (samples.length < 2) return undefined;
  const latest = samples[samples.length - 1]!;
  if (latest.percent >= 100) return 0;

  // Use a window back up to 12 samples for smooth ETA without stale warmup skew
  const anchor = samples[Math.max(0, samples.length - 12)]!;
  const dtSec = (latest.ts - anchor.ts) / 1000;
  const dPct = latest.percent - anchor.percent;
  if (dtSec <= 0.5 || dPct <= 0.05) return undefined;

  const ratePctPerSec = dPct / dtSec;
  const remaining = 100 - latest.percent;
  return Math.max(0, Math.round(remaining / ratePctPerSec));
}

import { getSiteUrl } from "@/lib/site-url";

export const METRIC_NAMES = [
  'api.latency.p50',
  'api.latency.p95',
  'api.latency.p99',
  'llm.extraction.p95',
  'geo.query.p95',
  'match.candidate_count',
  'match.race_conflict_rate',
  'credit.update_count',
  'sos.trigger_count',
  'payment.volume',
  'evidence.log_count',
  'credit.decay_processed',
  'credit.decay_applied',
  'growth.page_view',
  'growth.preset_select',
  'growth.diagnose_click',
  'growth.diagnose_result',
  'growth.submit_click',
  'growth.sms_sent',
  'growth.verified',
  'growth.demand_created',
  'growth.ammo_attempts',
  'intent.assembled',
  'intent.confirmed',
  'intent.edit',
  'intent.stale',
  'panel.open',
  'panel.intervene',
  'haggle.sent',
  'haggle.conceded',
  'haggle.polished',
  'haggle.declined',
  'haggle.rework',
  'factory.generated',
  'factory.sandbox.pass',
  'copilot.used',
  'client_error_trace',
] as const;

export type MetricName = (typeof METRIC_NAMES)[number];

interface MetricPoint {
  name: MetricName;
  value: number;
  tags?: Record<string, string>;
  timestamp?: number;
}

const metricsBuffer: MetricPoint[] = [];
let flushTimer: ReturnType<typeof setInterval> | null = null;

const METRICS_BACKEND = (process.env.NEXT_PUBLIC_METRICS_BACKEND || 'console') as 'console' | 'api';

async function flushToApi(batch: MetricPoint[]): Promise<void> {
  try {
    const origin = typeof window !== 'undefined' ? '' : getSiteUrl();
    await fetch(`${origin}/api/metrics`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ metrics: batch }),
    });
  } catch {
    console.warn('[METRICS] API flush failed, falling back to console');
    console.log('[METRICS]', JSON.stringify(batch));
  }
}

function startFlushLoop(intervalMs = 60000) {
  if (flushTimer) return;
  flushTimer = setInterval(() => {
    if (metricsBuffer.length === 0) return;
    const batch = metricsBuffer.splice(0);
    if (METRICS_BACKEND === 'api') {
      flushToApi(batch);
    } else {
      console.log('[METRICS]', JSON.stringify(batch));
    }
  }, intervalMs);
}

export function trackMetric(
  name: MetricName,
  value: number,
  tags?: Record<string, string>,
): void {
  const point: MetricPoint = {
    name,
    value,
    tags,
    timestamp: Date.now(),
  };
  metricsBuffer.push(point);

  if (METRICS_BACKEND === 'console') {
    console.log(`[METRIC] ${name}=${value}`, tags ?? '');
  }
}

startFlushLoop();

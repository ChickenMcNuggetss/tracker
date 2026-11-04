import { Injectable, Logger } from '@nestjs/common';

/** Only fixed route labels, outcomes and numeric aggregates may enter logs. */
@Injectable()
export class SyncMetrics {
  private readonly logger = new Logger(SyncMetrics.name);
  async measure<T>(route: 'state' | 'pull' | 'push' | 'import_create' | 'import_get' | 'import_complete', work: () => Promise<T>): Promise<T> {
    const started = performance.now();
    try {
      const result = await work();
      const counts = { applied: 0, noop: 0, conflict: 0, rejected: 0 };
      if (route === 'push' && result && typeof result === 'object' && 'results' in result && Array.isArray(result.results)) {
        for (const item of result.results as unknown[]) {
          if (!item || typeof item !== 'object' || !('outcome' in item)) continue;
          const outcome = item.outcome;
          if (outcome === 'applied' || outcome === 'noop' || outcome === 'conflict' || outcome === 'rejected') counts[outcome]++;
        }
      }
      this.logger.log(JSON.stringify({ route, result: 'success', durationMs: Math.round(performance.now() - started), ...(route === 'push' ? { counts } : {}) }));
      return result;
    } catch (error) {
      this.logger.log(JSON.stringify({ route, result: 'failure', durationMs: Math.round(performance.now() - started) }));
      throw error;
    }
  }
}

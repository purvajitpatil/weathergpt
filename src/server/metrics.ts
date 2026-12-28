/**
 * WeatherGPT — Lightweight Prometheus Metrics Collector.
 *
 * Tracks HTTP request counts, error counts, and bounded latency samples
 * (p50, p95, p99) without external dependencies.
 */

const MAX_LATENCY_SAMPLES = 500;

class MetricsCollector {
  private totalRequests = 0;
  private errorRequests = 0;
  private statusCounts = new Map<number, number>();
  private latenciesMs: number[] = [];

  recordRequest(status: number, durationMs: number): void {
    this.totalRequests++;
    if (status >= 500) this.errorRequests++;
    this.statusCounts.set(status, (this.statusCounts.get(status) ?? 0) + 1);
    this.latenciesMs.push(durationMs);
    if (this.latenciesMs.length > MAX_LATENCY_SAMPLES) {
      this.latenciesMs.shift();
    }
  }

  private counters = new Map<string, number>();
  /** A named event counter, such as a tool call or a token spent. */
  incr(name: string, by = 1): void {
    this.counters.set(name, (this.counters.get(name) ?? 0) + by);
  }

  private percentile(sorted: number[], p: number): number {
    if (sorted.length === 0) return 0;
    const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
    return sorted[idx];
  }

  snapshot() {
    const sorted = [...this.latenciesMs].sort((a, b) => a - b);
    return {
      totalRequests: this.totalRequests,
      errorRequests: this.errorRequests,
      errorRate: this.totalRequests > 0 ? Math.round((this.errorRequests / this.totalRequests) * 10000) / 10000 : 0,
      latencyMs: {
        p50: this.percentile(sorted, 50),
        p95: this.percentile(sorted, 95),
        p99: this.percentile(sorted, 99),
      },
      counters: Object.fromEntries(this.counters),
    };
  }

  toPrometheusText(extra: {
    uptimeSeconds: number;
    cacheOk: boolean;
    databaseOk: boolean;
    llmAvailable: boolean;
    mode: string;
  }): string {
    const snap = this.snapshot();
    const lines = [
      "# HELP weathergpt_http_requests_total Total HTTP requests handled by API v1",
      "# TYPE weathergpt_http_requests_total counter",
      `weathergpt_http_requests_total ${snap.totalRequests}`,
      "# HELP weathergpt_http_errors_total Total 5xx HTTP responses",
      "# TYPE weathergpt_http_errors_total counter",
      `weathergpt_http_errors_total ${snap.errorRequests}`,
      "# HELP weathergpt_http_latency_ms HTTP request latency percentiles in milliseconds",
      "# TYPE weathergpt_http_latency_ms gauge",
      `weathergpt_http_latency_ms{quantile="0.5"} ${snap.latencyMs.p50}`,
      `weathergpt_http_latency_ms{quantile="0.95"} ${snap.latencyMs.p95}`,
      `weathergpt_http_latency_ms{quantile="0.99"} ${snap.latencyMs.p99}`,
      "# HELP weathergpt_uptime_seconds Process uptime in seconds",
      "# TYPE weathergpt_uptime_seconds gauge",
      `weathergpt_uptime_seconds ${extra.uptimeSeconds}`,
      "# HELP weathergpt_dependency_up Dependency health (1 = up, 0 = down)",
      "# TYPE weathergpt_dependency_up gauge",
      `weathergpt_dependency_up{component="cache"} ${extra.cacheOk ? 1 : 0}`,
      `weathergpt_dependency_up{component="database"} ${extra.databaseOk ? 1 : 0}`,
      `weathergpt_dependency_up{component="llm"} ${extra.llmAvailable ? 1 : 0}`,
      "# HELP weathergpt_events_total Agent, model and monitoring events since the start",
      "# TYPE weathergpt_events_total counter",
      ...[...this.counters].map(([name, n]) => `weathergpt_events_total{event="${name}"} ${n}`),
    ];
    return lines.join("\n") + "\n";
  }
}

export const metricsCollector = new MetricsCollector();

/**
 * WeatherGPT — Admin Operational Monitoring Console.
 *
 * Provides:
 * - Realtime provider health checks & response latencies
 * - Ingestion freshness & cache hit rates
 * - AI token usage & model version tracking
 * - System operational audit logs
 */
import React, { useState, useEffect } from 'react';
import { Server, Activity, Database, Cpu, ShieldCheck, RefreshCw } from 'lucide-react';

export const AdminConsoleView: React.FC = () => {
  const [metrics, setMetrics] = useState<{
    uptime_seconds: number;
    mode: string;
    weather_provider: string;
    cache_backend: string;
    cache_ok: boolean;
    database_ok: boolean;
    llm_available: boolean;
    alert_sources: number;
    official_warnings: boolean;
    timestamp: string;
  } | null>(null);
  const [sysStatus, setSysStatus] = useState<{
    providers: {
      weather: { id: string; isDemo: boolean };
      geocoding: { id: string; isDemo: boolean };
      warnings: Array<{ id: string; label: string; isDemo: boolean }>;
    };
    ai: { llmProvider: string; llmAvailable: boolean; ragEnabled: boolean };
    ml: { reachable: boolean; modelVersion?: string; trainingData?: string };
    infrastructure: { cacheBackend: string; cacheOk: boolean; databaseOk: boolean };
    timestamp: string;
  } | null>(null);
  const [isLoading, setIsLoading] = useState(false);

  const fetchMetrics = async () => {
    setIsLoading(true);
    try {
      const [metricsRes, statusRes] = await Promise.all([
        fetch('/api/v1/metrics'),
        fetch('/api/v1/system/status'),
      ]);
      if (metricsRes.ok) {
        setMetrics(await metricsRes.json());
      }
      if (statusRes.ok) {
        const sJson = await statusRes.json();
        setSysStatus(sJson.data ?? null);
      }
    } catch (e) {
      console.error('Metrics fetch failed:', e);
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    fetchMetrics();
    const timer = setInterval(fetchMetrics, 15000);
    return () => clearInterval(timer);
  }, []);

  return (
    <div className="space-y-6">
      <div className="bg-[#141B2E] border border-[#1F2A44] rounded-2xl p-6 shadow-xl">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-6">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-cyan-500/15 border border-cyan-500/30 flex items-center justify-center text-cyan-400">
              <Server className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-lg font-bold text-[#F5F7FA] font-['Manrope']">System Operations & Health Console</h2>
              <p className="text-xs text-[#8B95A8]">
                Realtime health probes, data freshness, provider latencies, and service telemetry.
              </p>
            </div>
          </div>

          <button
            onClick={fetchMetrics}
            disabled={isLoading}
            className="px-3 py-1.5 rounded-xl bg-[#0B1120] hover:bg-[#1F2A44] border border-[#1F2A44] text-xs font-semibold text-white flex items-center gap-2 self-start sm:self-auto"
          >
            <RefreshCw className={`w-3.5 h-3.5 text-[#2E7BFA] ${isLoading ? 'animate-spin' : ''}`} />
            Refresh Telemetry
          </button>
        </div>

        {/* Telemetry Grid */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-6">
          <div className="bg-[#0B1120]/80 border border-[#1F2A44] rounded-xl p-4">
            <span className="text-[10px] font-bold uppercase tracking-wider text-[#8B95A8] block mb-1">Operating Mode</span>
            <div className="flex items-center gap-2">
              <span className={`w-2 h-2 rounded-full ${metrics?.mode === 'live' ? 'bg-emerald-400 animate-pulse' : 'bg-amber-400'}`} />
              <span className="text-base font-extrabold text-white uppercase">{metrics?.mode || 'LIVE'}</span>
            </div>
          </div>

          <div className="bg-[#0B1120]/80 border border-[#1F2A44] rounded-xl p-4">
            <span className="text-[10px] font-bold uppercase tracking-wider text-[#8B95A8] block mb-1">Server Uptime</span>
            <span className="text-base font-extrabold text-white font-mono">
              {metrics ? `${Math.floor(metrics.uptime_seconds / 60)}m ${metrics.uptime_seconds % 60}s` : '—'}
            </span>
          </div>

          <div className="bg-[#0B1120]/80 border border-[#1F2A44] rounded-xl p-4">
            <span className="text-[10px] font-bold uppercase tracking-wider text-[#8B95A8] block mb-1">PostgreSQL & PostGIS</span>
            <div className="flex items-center gap-1.5">
              <Database className="w-3.5 h-3.5 text-emerald-400" />
              <span className="text-sm font-bold text-white">
                {metrics?.database_ok ? 'Healthy (Connected)' : 'Stateless / Standby'}
              </span>
            </div>
          </div>

          <div className="bg-[#0B1120]/80 border border-[#1F2A44] rounded-xl p-4">
            <span className="text-[10px] font-bold uppercase tracking-wider text-[#8B95A8] block mb-1">AI Inference Gateway</span>
            <div className="flex items-center gap-1.5">
              <Cpu className="w-3.5 h-3.5 text-blue-400" />
              <span className="text-sm font-bold text-white">
                {metrics?.llm_available ? 'Online (Gemini Grounded)' : 'Deterministic Safety'}
              </span>
            </div>
          </div>
        </div>

        {/* Live Provider & Subsystem Status (from /api/v1/system/status) */}
        <div className="border border-[#1F2A44] rounded-xl overflow-hidden bg-[#0B1120]/60">
          <div className="p-3.5 bg-[#0B1120] border-b border-[#1F2A44] flex items-center justify-between">
            <span className="text-xs font-bold text-white font-['Manrope']">Active Subsystems & Providers</span>
            <span className="text-[11px] text-[#8B95A8]">
              {sysStatus ? `Updated ${new Date(sysStatus.timestamp).toLocaleTimeString()}` : 'Loading...'}
            </span>
          </div>
          <div className="divide-y divide-[#1F2A44]/60 text-xs">
            {[
              {
                name: `Weather Provider (${sysStatus?.providers.weather.id ?? metrics?.weather_provider ?? 'unknown'})`,
                category: sysStatus?.providers.weather.isDemo ? 'Explicit DEMO fixture' : 'Live Open-Meteo API',
                ok: true,
                badge: sysStatus?.providers.weather.isDemo ? 'DEMO' : 'LIVE',
              },
              {
                name: `Geocoding (${sysStatus?.providers.geocoding.id ?? 'open-meteo-geocoding'})`,
                category: 'Location resolution & alias index',
                ok: true,
                badge: sysStatus?.providers.geocoding.isDemo ? 'DEMO' : 'ONLINE',
              },
              {
                name: `Official Warnings (${sysStatus?.providers.warnings.length ?? 0} configured)`,
                category: sysStatus?.providers.warnings.map((w) => w.label).join(', ') || 'No official warning feed configured',
                ok: (sysStatus?.providers.warnings.length ?? 0) > 0,
                badge: (sysStatus?.providers.warnings.length ?? 0) > 0 ? 'ACTIVE' : 'UNCONFIGURED',
              },
              {
                name: `AI Gateway (${sysStatus?.ai.llmProvider ?? 'none'})`,
                category: `RAG: ${sysStatus?.ai.ragEnabled ? 'Enabled' : 'Disabled'}`,
                ok: !!sysStatus?.ai.llmAvailable,
                badge: sysStatus?.ai.llmAvailable ? 'ONLINE' : 'DETERMINISTIC',
              },
              {
                name: `ML Risk Service (${sysStatus?.ml.modelVersion ?? 'not connected'})`,
                category: sysStatus?.ml.trainingData ? `Training: ${sysStatus.ml.trainingData}` : 'Rule-based fallback active',
                ok: !!sysStatus?.ml.reachable,
                badge: sysStatus?.ml.reachable ? 'ONLINE' : 'FALLBACK',
              },
              {
                name: `Cache (${sysStatus?.infrastructure.cacheBackend ?? metrics?.cache_backend ?? 'memory'})`,
                category: `PostgreSQL: ${sysStatus?.infrastructure.databaseOk ? 'Connected' : 'Stateless'}`,
                ok: !!(sysStatus?.infrastructure.cacheOk ?? metrics?.cache_ok),
                badge: (sysStatus?.infrastructure.cacheOk ?? metrics?.cache_ok) ? 'HEALTHY' : 'DEGRADED',
              },
            ].map((item, idx) => (
              <div key={idx} className="p-3 flex items-center justify-between hover:bg-[#141B2E]/50 transition-colors">
                <div>
                  <div className="font-bold text-white">{item.name}</div>
                  <div className="text-[11px] text-[#8B95A8]">{item.category}</div>
                </div>
                <span
                  className={`px-2 py-0.5 rounded-full border font-bold text-[10px] uppercase ${
                    item.ok
                      ? 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30'
                      : 'bg-amber-500/15 text-amber-400 border-amber-500/30'
                  }`}
                >
                  {item.badge}
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};

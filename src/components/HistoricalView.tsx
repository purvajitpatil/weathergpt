/**
 * WeatherGPT — Historical Climate & Reanalysis Analytics View.
 *
 * Provides:
 * - ERA5 reanalysis history over Yesterday, 7d, 30d, 90d, 1y.
 * - Temperature trends, accumulated rainfall, peak wind speeds.
 */
import React, { useState, useEffect } from 'react';
import { History, RefreshCw, Download, AlertTriangle } from 'lucide-react';
import type { LocationWeather } from '../types';

interface HistoricalViewProps {
  weather: LocationWeather;
}

export const HistoricalView: React.FC<HistoricalViewProps> = ({ weather }) => {
  const [range, setRange] = useState<'yesterday' | '7d' | '30d' | '90d' | '1y'>('7d');
  const [data, setData] = useState<{
    summary: { avgTempMaxC?: number; avgTempMinC?: number; totalPrecipitationMm?: number; maxWindSpeedKmh?: number };
    points: Array<{ date: string; tempMaxC?: number; tempMinC?: number; precipitationMm?: number; windSpeedMaxKmh?: number }>;
    startDate: string;
    endDate: string;
    source: string;
  } | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setIsLoading(true);
      setErrorMsg(null);
      try {
        const city = weather.city || 'Pune';
        const res = await fetch(`/api/v1/weather/history?location=${encodeURIComponent(city)}&range=${range}`);
        const json = await res.json();
        if (res.ok && json.data) {
          if (!cancelled) {
            setData({
              summary: json.data.summary,
              points: json.data.points,
              startDate: json.data.startDate,
              endDate: json.data.endDate,
              source: json.data.provenance?.sourceLabel || 'Open-Meteo ERA5 Reanalysis',
            });
          }
        } else if (!cancelled) {
          setData(null);
          setErrorMsg(json?.error?.message || 'Historical weather data is currently unavailable.');
        }
      } catch (e) {
        if (!cancelled) {
          setData(null);
          setErrorMsg('Failed to reach historical weather service.');
        }
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [range, weather.city]);

  const handleDownloadCsv = () => {
    if (!data) return;
    const header = 'date,tempMaxC,tempMinC,precipitationMm,windSpeedMaxKmh';
    const rows = data.points.map((p) =>
      [p.date, p.tempMaxC ?? '', p.tempMinC ?? '', p.precipitationMm ?? '', p.windSpeedMaxKmh ?? ''].join(',')
    );
    const blob = new Blob([[header, ...rows].join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `weathergpt-history-${(weather.city || 'location').toLowerCase()}-${range}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6">
      <div className="bg-[#141B2E] border border-[#1F2A44] rounded-2xl p-6 shadow-xl">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-6">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-purple-500/15 border border-purple-500/30 flex items-center justify-center text-purple-400">
              <History className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-lg font-bold text-[#F5F7FA] font-['Manrope']">Historical Weather & Climate Trends</h2>
              <p className="text-xs text-[#8B95A8]">
                ERA5 verified reanalysis data for {weather.city || 'Pune'}
              </p>
            </div>
          </div>

          {/* Range Selector */}
          <div className="flex rounded-xl bg-[#0B1120] border border-[#1F2A44] p-1 self-start">
            {[
              { id: 'yesterday', label: 'Yesterday' },
              { id: '7d', label: '7 Days' },
              { id: '30d', label: '30 Days' },
              { id: '90d', label: '90 Days' },
              { id: '1y', label: '1 Year' },
            ].map((r) => (
              <button
                key={r.id}
                onClick={() => setRange(r.id as typeof range)}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-all ${
                  range === r.id ? 'bg-[#2E7BFA] text-white shadow' : 'text-[#8B95A8] hover:text-white'
                }`}
              >
                {r.label}
              </button>
            ))}
          </div>
        </div>

        {/* Loading State */}
        {isLoading && (
          <div className="py-12 flex items-center justify-center gap-3 text-xs text-[#8B95A8]">
            <RefreshCw className="w-4 h-4 animate-spin text-[#2E7BFA]" />
            Loading historical data from ERA5 reanalysis...
          </div>
        )}

        {!isLoading && errorMsg && (
          <div className="p-4 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-200 text-xs flex items-center gap-2.5">
            <AlertTriangle className="w-4 h-4 shrink-0 text-amber-400" />
            <span>{errorMsg}</span>
          </div>
        )}

        {/* Content Display */}
        {!isLoading && data && (
          <div className="space-y-6">
            {/* Stat Cards Row */}
            <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
              <div className="bg-[#0B1120]/80 border border-[#1F2A44] rounded-xl p-4">
                <span className="text-[10px] font-bold uppercase tracking-wider text-[#8B95A8] block mb-1">Avg Max Temp</span>
                <span className="text-xl font-extrabold text-white font-['Manrope']">{data.summary.avgTempMaxC !== undefined ? `${data.summary.avgTempMaxC}°C` : 'unavailable'}</span>
              </div>
              <div className="bg-[#0B1120]/80 border border-[#1F2A44] rounded-xl p-4">
                <span className="text-[10px] font-bold uppercase tracking-wider text-[#8B95A8] block mb-1">Avg Min Temp</span>
                <span className="text-xl font-extrabold text-white font-['Manrope']">{data.summary.avgTempMinC !== undefined ? `${data.summary.avgTempMinC}°C` : 'unavailable'}</span>
              </div>
              <div className="bg-[#0B1120]/80 border border-[#1F2A44] rounded-xl p-4">
                <span className="text-[10px] font-bold uppercase tracking-wider text-[#8B95A8] block mb-1">Total Rainfall</span>
                <span className="text-xl font-extrabold text-[#2E7BFA] font-['Manrope']">{data.summary.totalPrecipitationMm !== undefined ? `${data.summary.totalPrecipitationMm} mm` : 'unavailable'}</span>
              </div>
              <div className="bg-[#0B1120]/80 border border-[#1F2A44] rounded-xl p-4">
                <span className="text-[10px] font-bold uppercase tracking-wider text-[#8B95A8] block mb-1">Peak Wind</span>
                <span className="text-xl font-extrabold text-white font-['Manrope']">{data.summary.maxWindSpeedKmh !== undefined ? `${data.summary.maxWindSpeedKmh} km/h` : 'unavailable'}</span>
              </div>
            </div>

            {/* Daily History Table */}
            <div className="border border-[#1F2A44] rounded-xl overflow-hidden bg-[#0B1120]/50">
              <div className="p-3 border-b border-[#1F2A44] bg-[#0B1120] text-xs font-bold text-white flex items-center justify-between gap-2">
                <span>Observed Days ({data.startDate} to {data.endDate})</span>
                <div className="flex items-center gap-3">
                  <span className="text-[#8B95A8] text-[11px] font-normal hidden sm:inline">{data.source}</span>
                  <button
                    onClick={handleDownloadCsv}
                    className="px-2.5 py-1 rounded-lg bg-[#141B2E] hover:bg-[#1F2A44] border border-[#1F2A44] text-[11px] font-semibold text-white flex items-center gap-1.5"
                  >
                    <Download className="w-3 h-3 text-[#2E7BFA]" />
                    CSV
                  </button>
                </div>
              </div>
              <div className="max-h-64 overflow-y-auto divide-y divide-[#1F2A44]/40 scrollbar-thin">
                {data.points.map((p, idx) => (
                  <div key={idx} className="px-4 py-2.5 flex items-center justify-between text-xs hover:bg-[#141B2E]/60 transition-colors">
                    <span className="text-[#8B95A8] font-mono">{p.date}</span>
                    <div className="flex items-center gap-6">
                      <span className="text-white">Max: <strong className="text-[#E67E22]">{p.tempMaxC !== undefined ? `${p.tempMaxC}°C` : 'unavailable'}</strong></span>
                      <span className="text-white">Min: <strong className="text-[#2E7BFA]">{p.tempMinC !== undefined ? `${p.tempMinC}°C` : 'unavailable'}</strong></span>
                      <span className="text-white">Rain: <strong>{p.precipitationMm !== undefined ? `${p.precipitationMm} mm` : 'unavailable'}</strong></span>
                      <span className="text-white">Wind: <strong>{p.windSpeedMaxKmh !== undefined ? `${p.windSpeedMaxKmh} km/h` : 'unavailable'}</strong></span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

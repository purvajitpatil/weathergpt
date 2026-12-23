/**
 * WeatherGPT — Agriculture Intelligence View.
 *
 * Provides:
 * - Farm profile configuration (crop, growth stage, irrigation availability)
 * - Grounded agronomic advisory backed by agricultureEngine
 * - Transparent separation between weather facts, model predictions, and advisories.
 */
import React, { useState } from 'react';
import { Sprout, Droplets, Sun, Calendar, ArrowRight, ShieldCheck, AlertCircle } from 'lucide-react';
import type { LocationWeather } from '../types';

interface AgricultureViewProps {
  weather: LocationWeather;
}

const CROPS = [
  { id: 'soybean', label: 'Soybean (सोयाबीन)' },
  { id: 'cotton', label: 'Cotton (कापूस)' },
  { id: 'wheat', label: 'Wheat (गहू)' },
  { id: 'rice', label: 'Rice / Paddy (भात)' },
  { id: 'sugarcane', label: 'Sugarcane (ऊस)' },
];

const STAGES = [
  { id: 'sowing', label: 'Sowing / Emergence' },
  { id: 'vegetative', label: 'Vegetative Growth' },
  { id: 'flowering', label: 'Flowering / Pod Formation' },
  { id: 'maturity', label: 'Maturity / Grain Filling' },
  { id: 'harvest', label: 'Harvest Ready' },
];

export const AgricultureView: React.FC<AgricultureViewProps> = ({ weather }) => {
  const [selectedCrop, setSelectedCrop] = useState('soybean');
  const [selectedStage, setSelectedStage] = useState('flowering');
  const [irrigationAvailable, setIrrigationAvailable] = useState(true);
  const [isLoading, setIsLoading] = useState(false);
  const [advisory, setAdvisory] = useState<{
    action: string;
    actionReason: string;
    riskLevel: string;
    disclaimer: string;
    weather: { tempC?: number; rainChance?: number };
  } | null>(null);

  const handleFetchAdvisory = async () => {
    setIsLoading(true);
    try {
      const res = await fetch('/api/v1/agriculture/advisory', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          crop: selectedCrop,
          stage: selectedStage,
          location: weather.city || 'Pune',
          irrigationAvailable,
        }),
      });
      if (res.ok) {
        const json = await res.json();
        const adv = json.data.advisory;
        setAdvisory({
          action: adv.action,
          actionReason: adv.actionReason,
          riskLevel: adv.riskLevel,
          disclaimer: adv.disclaimer,
          weather: {
            tempC: json.data.weather?.current?.temperatureC,
            rainChance: json.data.weather?.forecast?.hourly?.[0]?.precipitationProbability ?? 0,
          },
        });
      }
    } catch (err) {
      console.error('Failed to fetch agriculture advisory:', err);
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="bg-[#141B2E] border border-[#1F2A44] rounded-2xl p-6 shadow-xl">
        <div className="flex items-center gap-3 mb-6">
          <div className="w-10 h-10 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400">
            <Sprout className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-lg font-bold text-[#F5F7FA] font-['Manrope']">Agro-Meteorological Advisory</h2>
            <p className="text-xs text-[#8B95A8]">
              Crop-specific weather intelligence, heat/rain stress warnings, and irrigation guidance for {weather.city || 'Pune'}.
            </p>
          </div>
        </div>

        {/* Inputs Form */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 mb-6">
          <div>
            <label className="text-xs font-semibold text-[#8B95A8] uppercase tracking-wider block mb-1.5">Select Crop</label>
            <select
              value={selectedCrop}
              onChange={(e) => setSelectedCrop(e.target.value)}
              className="w-full bg-[#0B1120] border border-[#1F2A44] rounded-xl px-3 py-2.5 text-sm text-white focus:outline-none focus:border-[#2E7BFA]"
            >
              {CROPS.map((c) => (
                <option key={c.id} value={c.id}>{c.label}</option>
              ))}
            </select>
          </div>

          <div>
            <label className="text-xs font-semibold text-[#8B95A8] uppercase tracking-wider block mb-1.5">Growth Stage</label>
            <select
              value={selectedStage}
              onChange={(e) => setSelectedStage(e.target.value)}
              className="w-full bg-[#0B1120] border border-[#1F2A44] rounded-xl px-3 py-2.5 text-sm text-white focus:outline-none focus:border-[#2E7BFA]"
            >
              {STAGES.map((s) => (
                <option key={s.id} value={s.id}>{s.label}</option>
              ))}
            </select>
          </div>

          <div>
            <label className="text-xs font-semibold text-[#8B95A8] uppercase tracking-wider block mb-1.5">Irrigation Setup</label>
            <div className="flex rounded-xl bg-[#0B1120] border border-[#1F2A44] p-1">
              <button
                onClick={() => setIrrigationAvailable(true)}
                className={`flex-1 py-1.5 rounded-lg text-xs font-medium transition-all ${
                  irrigationAvailable ? 'bg-[#2E7BFA] text-white' : 'text-[#8B95A8]'
                }`}
              >
                Irrigated
              </button>
              <button
                onClick={() => setIrrigationAvailable(false)}
                className={`flex-1 py-1.5 rounded-lg text-xs font-medium transition-all ${
                  !irrigationAvailable ? 'bg-[#2E7BFA] text-white' : 'text-[#8B95A8]'
                }`}
              >
                Rainfed
              </button>
            </div>
          </div>
        </div>

        <button
          onClick={handleFetchAdvisory}
          disabled={isLoading}
          className="w-full sm:w-auto px-6 py-2.5 rounded-xl bg-[#2E7BFA] hover:bg-[#2563EB] disabled:opacity-50 text-white font-semibold text-sm shadow-lg shadow-[#2E7BFA]/25 transition-all flex items-center justify-center gap-2"
        >
          {isLoading ? 'Computing Agronomic Advisory...' : 'Generate Advisory'}
          <ArrowRight className="w-4 h-4" />
        </button>

        {/* Advisory Output */}
        {advisory && (
          <div className="mt-6 p-5 rounded-xl border border-[#1F2A44] bg-[#0B1120]/80 space-y-4 animate-fadeIn">
            <div className="flex items-center justify-between border-b border-[#1F2A44] pb-3">
              <div className="flex items-center gap-2">
                <ShieldCheck className="w-5 h-5 text-emerald-400" />
                <h3 className="text-sm font-bold text-white font-['Manrope']">Recommended Agricultural Action</h3>
              </div>
              <span className={`text-[10px] font-bold px-2.5 py-0.5 rounded-full uppercase border ${
                advisory.riskLevel === 'high' || advisory.riskLevel === 'extreme'
                  ? 'bg-rose-500/15 text-rose-400 border-rose-500/30'
                  : advisory.riskLevel === 'moderate'
                  ? 'bg-amber-500/15 text-amber-400 border-amber-500/30'
                  : 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30'
              }`}>
                {advisory.riskLevel} Crop Risk
              </span>
            </div>

            <div className="text-base font-bold text-[#F5F7FA]">
              {advisory.action}
            </div>

            <p className="text-xs text-[#8B95A8] leading-relaxed">
              {advisory.actionReason}
            </p>

            <div className="text-[11px] text-[#8B95A8] border-t border-[#1F2A44]/60 pt-3 italic">
              {advisory.disclaimer}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

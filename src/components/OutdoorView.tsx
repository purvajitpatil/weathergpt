/**
 * WeatherGPT — Outdoor Activity Intelligence View.
 *
 * Provides transparent suitability analysis for outdoor sports and leisure:
 * Running, Cycling, Cricket, Football, Hiking, Beach, Events.
 */
import React, { useState } from 'react';
import { Activity, Flame, Wind, Sun, CloudRain, ShieldCheck, AlertCircle } from 'lucide-react';
import type { LocationWeather } from '../types';
import type { OutdoorSport } from '../server/services/specializedModes';

interface OutdoorViewProps {
  weather: LocationWeather;
  onAskAI: (query: string) => void;
}

interface SportConfig {
  id: OutdoorSport;
  name: string;
  idealTemp: string;
  windLimit: string;
  icon: string;
}

const SPORTS: SportConfig[] = [
  { id: 'running', name: 'Running & Jogging', idealTemp: '12°C - 24°C', windLimit: '< 25 km/h', icon: '🏃' },
  { id: 'cycling', name: 'Road Cycling', idealTemp: '15°C - 28°C', windLimit: '< 30 km/h', icon: '🚴' },
  { id: 'cricket', name: 'Cricket', idealTemp: '18°C - 32°C', windLimit: '< 35 km/h', icon: '🏏' },
  { id: 'football', name: 'Football / Soccer', idealTemp: '15°C - 28°C', windLimit: '< 40 km/h', icon: '⚽' },
  { id: 'hiking', name: 'Trekking & Hiking', idealTemp: '10°C - 25°C', windLimit: '< 30 km/h', icon: '🥾' },
  { id: 'beach', name: 'Beach & Coastal', idealTemp: '22°C - 34°C', windLimit: '< 25 km/h', icon: '🏖️' },
];

export const OutdoorView: React.FC<OutdoorViewProps> = ({ weather, onAskAI }) => {
  const [selectedSport, setSelectedSport] = useState<OutdoorSport>('running');

  // Do not fabricate missing inputs — only score with fields that actually exist.
  const temp = Number.isFinite(weather.temp) ? Math.round(weather.temp as number) : undefined;
  const wind = Number.isFinite(weather.windSpeed) ? (weather.windSpeed as number) : undefined;
  const pop = weather.forecastHourly?.[0]?.pop;
  const aqi = weather.aqi;

  // Real calculation based on currently available location stats
  let score = 95;
  const reasons: string[] = [];
  let missingInputs = 0;

  if (temp === undefined) missingInputs++;
  else if (temp > 35) { score -= 30; reasons.push(`Elevated thermal stress (${temp}°C)`); }
  else if (temp < 10) { score -= 20; reasons.push(`Cold temperature (${temp}°C)`); }

  if (pop === undefined) missingInputs++;
  else if (pop > 50) { score -= 45; reasons.push(`High probability of rain (${pop}%)`); }
  else if (pop > 25) { score -= 20; reasons.push(`Risk of passing showers (${pop}%)`); }

  if (wind === undefined) missingInputs++;
  else if (wind > 35) { score -= 25; reasons.push(`Strong crosswinds (${wind} km/h)`); }

  if (aqi === undefined) missingInputs++;
  else if (aqi > 150) { score -= 30; reasons.push(`Poor air quality (AQI ${aqi})`); }

  score = Math.max(10, Math.min(100, score));
  const rating = score >= 80 ? 'Optimal' : score >= 60 ? 'Acceptable' : score >= 40 ? 'Marginal' : 'Unfavorable';

  return (
    <div className="space-y-6">
      <div className="bg-[#141B2E] border border-[#1F2A44] rounded-2xl p-6 shadow-xl">
        <div className="flex items-center gap-3 mb-6">
          <div className="w-10 h-10 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400">
            <Activity className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-lg font-bold text-[#F5F7FA] font-['Manrope']">Outdoor Suitability Matrix</h2>
            <p className="text-xs text-[#8B95A8]">
              Evidence-based condition scoring for sports and events in {weather.city || 'your area'}.
            </p>
          </div>
        </div>

        {/* Sport Selectors */}
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-6 gap-3 mb-6">
          {SPORTS.map((s) => {
            const isSelected = selectedSport === s.id;
            return (
              <button
                key={s.id}
                onClick={() => setSelectedSport(s.id)}
                className={`p-3 rounded-xl border text-left transition-all flex flex-col justify-between ${
                  isSelected
                    ? 'bg-[#2E7BFA]/20 border-[#2E7BFA] text-white shadow-lg shadow-[#2E7BFA]/20 scale-102'
                    : 'bg-[#0B1120] border-[#1F2A44] text-[#8B95A8] hover:text-white hover:border-[#2E7BFA]/40'
                }`}
              >
                <span className="text-2xl mb-1">{s.icon}</span>
                <span className="text-xs font-bold font-['Manrope'] truncate">{s.name}</span>
                <span className="text-[10px] text-[#8B95A8] mt-1">Ideal: {s.idealTemp}</span>
              </button>
            );
          })}
        </div>

        {/* Detailed Assessment Card */}
        <div className="bg-[#0B1120]/80 border border-[#1F2A44] rounded-xl p-5 flex flex-col md:flex-row items-center justify-between gap-6">
          <div className="flex items-center gap-5">
            <div className="relative flex items-center justify-center">
              <div className={`w-20 h-20 rounded-full flex items-center justify-center border-4 ${
                score >= 75 ? 'border-emerald-500 text-emerald-400' : score >= 50 ? 'border-amber-500 text-amber-400' : 'border-rose-500 text-rose-400'
              }`}>
                <span className="text-2xl font-black font-['Manrope']">{score}</span>
              </div>
            </div>
            <div>
              <div className="flex items-center gap-2 mb-1">
                <h3 className="text-base font-bold text-white font-['Manrope'] capitalize">{selectedSport} Suitability:</h3>
                <span className={`text-xs font-bold px-2 py-0.5 rounded-full uppercase border ${
                  score >= 75 ? 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30' : 'bg-amber-500/15 text-amber-400 border-amber-500/30'
                }`}>
                  {rating}
                </span>
              </div>
              <p className="text-xs text-[#8B95A8]">
                {reasons.length > 0 ? reasons.join(' • ') : 'Atmospheric conditions are ideal. No significant environmental limiters detected.'}
              </p>
            </div>
          </div>

          <button
            onClick={() => onAskAI(`Analyze full outdoor activity advisory for ${selectedSport} in ${weather.city} today`)}
            className="px-5 py-2.5 rounded-xl bg-[#2E7BFA] hover:bg-[#2563EB] text-white text-xs font-bold shadow-md shadow-[#2E7BFA]/25 transition-all shrink-0"
          >
            Ask AI Advisory
          </button>
        </div>
      </div>
    </div>
  );
};

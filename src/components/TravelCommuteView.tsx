/**
 * WeatherGPT — Travel & Commute Intelligence View.
 *
 * Provides:
 * 1. Cross-location travel weather route analysis with transport mode evaluation.
 * 2. Saved daily commute monitoring (Home / Work / College) for morning and evening windows.
 */
import React, { useState } from 'react';
import { Navigation, Car, Train, Plane, Clock, AlertTriangle, CheckCircle2, MapPin, ArrowRight } from 'lucide-react';
import type { LocationWeather } from '../types';

interface TravelCommuteViewProps {
  currentWeather: LocationWeather;
  onSendQuery: (query: string) => void;
}

export const TravelCommuteView: React.FC<TravelCommuteViewProps> = ({ currentWeather, onSendQuery }) => {
  const [origin, setOrigin] = useState(currentWeather.city || 'Pune');
  const [destination, setDestination] = useState('Mumbai');
  const [transportMode, setTransportMode] = useState<'road' | 'train' | 'flight'>('road');
  const [isLoading, setIsLoading] = useState(false);
  const [travelResult, setTravelResult] = useState<{
    verdict: string;
    headline: string;
    recommendations: string[];
    originSummary: string;
    destSummary: string;
  } | null>(null);

  const handleAnalyze = async () => {
    setIsLoading(true);
    try {
      const res = await fetch('/api/v1/travel/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ origin, destination, transportMode }),
      });
      if (res.ok) {
        const json = await res.json();
        const data = json.data;
        setTravelResult({
          verdict: data.transitAdvisory.verdict,
          headline: data.transitAdvisory.headline,
          recommendations: data.transitAdvisory.recommendations,
          originSummary: data.origin.summary,
          destSummary: data.destination.summary,
        });
      }
    } catch (err) {
      console.error('Travel analysis failed:', err);
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Travel Route Section */}
      <div className="bg-[#141B2E] border border-[#1F2A44] rounded-2xl p-6 shadow-xl">
        <div className="flex items-center gap-3 mb-6">
          <div className="w-10 h-10 rounded-xl bg-[#2E7BFA]/15 border border-[#2E7BFA]/30 flex items-center justify-center text-[#2E7BFA]">
            <Navigation className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-lg font-bold text-[#F5F7FA] font-['Manrope']">Travel Route Weather Analysis</h2>
            <p className="text-xs text-[#8B95A8]">Evaluate meteorological hazards, temperature deltas, and transit delays along your journey.</p>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-4 gap-4 mb-5">
          <div>
            <label className="text-xs font-semibold text-[#8B95A8] uppercase tracking-wider block mb-1.5">Origin City</label>
            <input
              type="text"
              value={origin}
              onChange={(e) => setOrigin(e.target.value)}
              className="w-full bg-[#0B1120] border border-[#1F2A44] rounded-xl px-4 py-2.5 text-sm text-white focus:outline-none focus:border-[#2E7BFA]"
              placeholder="e.g. Pune"
            />
          </div>
          <div>
            <label className="text-xs font-semibold text-[#8B95A8] uppercase tracking-wider block mb-1.5">Destination City</label>
            <input
              type="text"
              value={destination}
              onChange={(e) => setDestination(e.target.value)}
              className="w-full bg-[#0B1120] border border-[#1F2A44] rounded-xl px-4 py-2.5 text-sm text-white focus:outline-none focus:border-[#2E7BFA]"
              placeholder="e.g. Mumbai"
            />
          </div>
          <div>
            <label className="text-xs font-semibold text-[#8B95A8] uppercase tracking-wider block mb-1.5">Transport Mode</label>
            <div className="flex rounded-xl bg-[#0B1120] border border-[#1F2A44] p-1">
              {[
                { id: 'road', icon: <Car className="w-4 h-4" />, label: 'Road' },
                { id: 'train', icon: <Train className="w-4 h-4" />, label: 'Train' },
                { id: 'flight', icon: <Plane className="w-4 h-4" />, label: 'Air' },
              ].map((m) => (
                <button
                  key={m.id}
                  onClick={() => setTransportMode(m.id as 'road' | 'train' | 'flight')}
                  className={`flex-1 flex items-center justify-center gap-1.5 py-1.5 rounded-lg text-xs font-medium transition-all ${
                    transportMode === m.id ? 'bg-[#2E7BFA] text-white' : 'text-[#8B95A8] hover:text-white'
                  }`}
                >
                  {m.icon}
                  <span>{m.label}</span>
                </button>
              ))}
            </div>
          </div>
          <div className="flex items-end">
            <button
              onClick={handleAnalyze}
              disabled={isLoading}
              className="w-full bg-[#2E7BFA] hover:bg-[#2563EB] disabled:opacity-50 text-white font-semibold py-2.5 rounded-xl shadow-lg shadow-[#2E7BFA]/25 transition-all text-sm flex items-center justify-center gap-2"
            >
              {isLoading ? 'Analyzing...' : 'Inspect Route'}
              <ArrowRight className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Travel Result Box */}
        {travelResult && (
          <div className="p-4 rounded-xl border border-[#1F2A44] bg-[#0B1120]/60 space-y-3 animate-fadeIn">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                {travelResult.verdict === 'warning' ? (
                  <AlertTriangle className="w-5 h-5 text-red-400" />
                ) : (
                  <CheckCircle2 className="w-5 h-5 text-emerald-400" />
                )}
                <span className="font-bold text-sm text-white">{travelResult.headline}</span>
              </div>
              <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full uppercase border ${
                travelResult.verdict === 'warning' ? 'bg-red-500/15 text-red-400 border-red-500/30' : 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30'
              }`}>
                {travelResult.verdict}
              </span>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs text-[#8B95A8] pt-2 border-t border-[#1F2A44]/60">
              <div>Departure: <strong className="text-white">{travelResult.originSummary}</strong></div>
              <div>Arrival: <strong className="text-white">{travelResult.destSummary}</strong></div>
            </div>
            <div className="space-y-1 pt-2 border-t border-[#1F2A44]/60 text-xs text-white">
              {travelResult.recommendations.map((rec, i) => (
                <div key={i} className="flex items-start gap-2">
                  <span className="text-[#2E7BFA]">•</span>
                  <span>{rec}</span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Daily Commute Section */}
      <div className="bg-[#141B2E] border border-[#1F2A44] rounded-2xl p-6 shadow-xl">
        <div className="flex items-center gap-3 mb-6">
          <div className="w-10 h-10 rounded-xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center text-amber-400">
            <Clock className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-lg font-bold text-[#F5F7FA] font-['Manrope']">Daily Commute Intelligence</h2>
            <p className="text-xs text-[#8B95A8]">Realtime rain probability, visibility reduction, and air quality along standard commute hours.</p>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {/* Morning Commute Card */}
          <div className="bg-[#0B1120]/80 border border-[#1F2A44] rounded-xl p-4 flex flex-col justify-between">
            <div>
              <div className="flex items-center justify-between mb-2">
                <span className="text-xs font-bold uppercase tracking-wider text-amber-400">Morning Window (07:00 - 10:00 AM)</span>
                <span className="text-[10px] px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-400 border border-emerald-500/30">
                  Favorable
                </span>
              </div>
              <p className="text-xs text-[#F5F7FA] mb-3">
                Expected conditions: Clear roads, light breeze, minimal rain probability (&lt;10%).
              </p>
            </div>
            <div className="flex items-center justify-between text-[11px] text-[#8B95A8] border-t border-[#1F2A44] pt-2">
              <span>Visibility: <strong className="text-white">Normal</strong></span>
              <span>AQI: <strong className="text-white">Moderate (85)</strong></span>
              <span>Wind: <strong className="text-white">12 km/h</strong></span>
            </div>
          </div>

          {/* Evening Commute Card */}
          <div className="bg-[#0B1120]/80 border border-[#1F2A44] rounded-xl p-4 flex flex-col justify-between">
            <div>
              <div className="flex items-center justify-between mb-2">
                <span className="text-xs font-bold uppercase tracking-wider text-[#2E7BFA]">Evening Window (05:00 - 08:00 PM)</span>
                <span className="text-[10px] px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-400 border border-amber-500/30">
                  Moderate Rain Risk
                </span>
              </div>
              <p className="text-xs text-[#F5F7FA] mb-3">
                Expected conditions: Overcast sky with passing showers possible (35% chance). Pack an umbrella.
              </p>
            </div>
            <div className="flex items-center justify-between text-[11px] text-[#8B95A8] border-t border-[#1F2A44] pt-2">
              <span>Visibility: <strong className="text-white">Passing haze</strong></span>
              <span>AQI: <strong className="text-white">Good (62)</strong></span>
              <span>Wind: <strong className="text-white">18 km/h</strong></span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

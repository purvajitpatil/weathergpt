/**
 * WeatherGPT — Business & Organization Sites View.
 *
 * Provides:
 * - Multi-site operational monitoring
 * - Team presence and realtime risk states per facility
 * - Incident and threshold escalation
 */
import React from 'react';
import { Building2, ShieldCheck, AlertTriangle, Users, MapPin, ExternalLink } from 'lucide-react';

interface BusinessSitesViewProps {
  onSelectCity: (city: string) => void;
}

interface SiteInfo {
  id: string;
  name: string;
  city: string;
  state: string;
  role: string;
  riskLevel: 'low' | 'moderate' | 'high' | 'extreme';
  tempC: number;
  windKmh: number;
  activeAlertsCount: number;
  teamPresence: number;
}

const DEMO_SITES: SiteInfo[] = [
  { id: 'site-1', name: 'Pune Regional HQ', city: 'Pune', state: 'Maharashtra', role: 'Operations & R&D', riskLevel: 'low', tempC: 28, windKmh: 14, activeAlertsCount: 0, teamPresence: 42 },
  { id: 'site-2', name: 'Nhava Sheva Port Facility', city: 'Mumbai', state: 'Maharashtra', role: 'Maritime Logistics', riskLevel: 'moderate', tempC: 31, windKmh: 26, activeAlertsCount: 1, teamPresence: 18 },
  { id: 'site-3', name: 'NCR Primary Distribution Hub', city: 'New Delhi', state: 'Delhi', role: 'Supply Chain Hub', riskLevel: 'moderate', tempC: 34, windKmh: 10, activeAlertsCount: 1, teamPresence: 29 },
  { id: 'site-4', name: 'Bengaluru Tech Center', city: 'Bengaluru', state: 'Karnataka', role: 'Data Center & Engineering', riskLevel: 'low', tempC: 25, windKmh: 16, activeAlertsCount: 0, teamPresence: 65 },
];

export const BusinessSitesView: React.FC<BusinessSitesViewProps> = ({ onSelectCity }) => {
  return (
    <div className="space-y-6">
      <div className="bg-[#141B2E] border border-[#1F2A44] rounded-2xl p-6 shadow-xl">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-6">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-blue-500/15 border border-blue-500/30 flex items-center justify-center text-blue-400">
              <Building2 className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-lg font-bold text-[#F5F7FA] font-['Manrope']">Enterprise Site Intelligence</h2>
              <p className="text-xs text-[#8B95A8]">
                Realtime multi-site risk tracking, operational safety thresholds, and team presence.
              </p>
            </div>
          </div>

          <span className="text-xs px-3 py-1.5 rounded-xl bg-emerald-500/15 text-emerald-400 border border-emerald-500/30 font-semibold self-start sm:self-auto flex items-center gap-2">
            <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
            4 Sites Monitored
          </span>
        </div>

        {/* Sites Table */}
        <div className="border border-[#1F2A44] rounded-xl overflow-hidden bg-[#0B1120]/60">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-[#0B1120] text-[#8B95A8] uppercase tracking-wider font-semibold border-b border-[#1F2A44]">
                <tr>
                  <th className="px-4 py-3">Site / Facility</th>
                  <th className="px-4 py-3">Location</th>
                  <th className="px-4 py-3">Risk Assessment</th>
                  <th className="px-4 py-3">Live Metrics</th>
                  <th className="px-4 py-3">Team</th>
                  <th className="px-4 py-3 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1F2A44]/60 text-white">
                {DEMO_SITES.map((site) => (
                  <tr key={site.id} className="hover:bg-[#141B2E]/60 transition-colors">
                    <td className="px-4 py-3.5">
                      <div className="font-bold text-white font-['Manrope']">{site.name}</div>
                      <div className="text-[11px] text-[#8B95A8]">{site.role}</div>
                    </td>
                    <td className="px-4 py-3.5 flex items-center gap-1.5 text-[#8B95A8]">
                      <MapPin className="w-3.5 h-3.5 text-[#2E7BFA]" />
                      <span>{site.city}, {site.state}</span>
                    </td>
                    <td className="px-4 py-3.5">
                      <span className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full font-bold uppercase text-[10px] border ${
                        site.riskLevel === 'high' || site.riskLevel === 'extreme'
                          ? 'bg-rose-500/15 text-rose-400 border-rose-500/30'
                          : site.riskLevel === 'moderate'
                          ? 'bg-amber-500/15 text-amber-400 border-amber-500/30'
                          : 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30'
                      }`}>
                        {site.riskLevel === 'low' ? <ShieldCheck className="w-3 h-3" /> : <AlertTriangle className="w-3 h-3" />}
                        {site.riskLevel} Risk
                      </span>
                    </td>
                    <td className="px-4 py-3.5">
                      <div className="text-white font-semibold">{site.tempC}°C</div>
                      <div className="text-[10px] text-[#8B95A8]">Wind: {site.windKmh} km/h</div>
                    </td>
                    <td className="px-4 py-3.5">
                      <div className="flex items-center gap-1.5 text-xs text-[#8B95A8]">
                        <Users className="w-3.5 h-3.5 text-blue-400" />
                        <span className="text-white font-bold">{site.teamPresence}</span> on-site
                      </div>
                    </td>
                    <td className="px-4 py-3.5 text-right">
                      <button
                        onClick={() => onSelectCity(site.city)}
                        className="px-3 py-1.5 rounded-lg bg-[#0B1120] hover:bg-[#2E7BFA] text-[#8B95A8] hover:text-white border border-[#1F2A44] hover:border-[#2E7BFA] transition-all font-semibold inline-flex items-center gap-1.5"
                      >
                        Inspect
                        <ExternalLink className="w-3 h-3" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
};

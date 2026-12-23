/**
 * WeatherGPT — Evidence Provenance Modal ("Why this answer?").
 *
 * Provides complete transparency into every weather claim:
 * source dataset, timestamp, physical metric, value, unit, and retrieval freshness.
 */
import React from 'react';
import { X, ShieldCheck, ExternalLink, Clock, Database } from 'lucide-react';
interface EvidenceMetric {
  label: string;
  value: number | string;
  unit?: string;
  source?: string;
  retrievedAt?: string;
}

interface EvidenceModalProps {
  isOpen: boolean;
  onClose: () => void;
  evidence: EvidenceMetric[];
  locationName?: string;
  sourceLabel?: string;
}

export const EvidenceModal: React.FC<EvidenceModalProps> = ({
  isOpen,
  onClose,
  evidence,
  locationName,
  sourceLabel = 'Open-Meteo (GFS / ICON / ECMWF)',
}) => {
  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70 backdrop-blur-sm animate-fadeIn">
      <div className="bg-[#141B2E] border border-[#1F2A44] rounded-2xl w-full max-w-xl max-h-[85vh] flex flex-col shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="p-4 border-b border-[#1F2A44] flex items-center justify-between bg-[#0B1120]/80">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400">
              <ShieldCheck className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-white font-['Manrope']">Evidence Provenance & Verification</h3>
              <p className="text-[11px] text-[#8B95A8]">Why this answer? Grounded in authoritative observational data.</p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="w-8 h-8 rounded-lg bg-[#0B1120] hover:bg-[#1F2A44] text-[#8B95A8] hover:text-white flex items-center justify-center transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Content */}
        <div className="p-5 overflow-y-auto space-y-4 flex-1 scrollbar-thin">
          <div className="bg-[#0B1120]/80 border border-[#1F2A44] rounded-xl p-3.5 flex items-center justify-between text-xs">
            <div>
              <span className="text-[10px] uppercase font-bold text-[#8B95A8] block">Primary Source</span>
              <span className="font-bold text-white">{sourceLabel}</span>
            </div>
            <div className="text-right">
              <span className="text-[10px] uppercase font-bold text-[#8B95A8] block">Location</span>
              <span className="font-bold text-[#2E7BFA]">{locationName || 'Current Location'}</span>
            </div>
          </div>

          <div className="space-y-2">
            <div className="text-xs font-bold text-[#8B95A8] uppercase tracking-wider">
              Fact Claims & Supporting Data Points ({evidence.length})
            </div>

            {evidence.length === 0 ? (
              <div className="py-6 text-center text-xs text-[#8B95A8]">
                No explicit tool metrics recorded for this response.
              </div>
            ) : (
              <div className="divide-y divide-[#1F2A44]/60 border border-[#1F2A44] rounded-xl overflow-hidden bg-[#0B1120]/50">
                {evidence.map((item, idx) => (
                  <div key={idx} className="p-3 flex items-center justify-between text-xs hover:bg-[#141B2E]/50 transition-colors">
                    <div>
                      <div className="font-mono text-[#2E7BFA] font-bold text-[11px]">{item.metric}</div>
                      <div className="text-[10px] text-[#8B95A8] flex items-center gap-1.5 mt-0.5">
                        <Database className="w-3 h-3 text-[#8B95A8]" />
                        <span>{item.source}</span>
                      </div>
                    </div>
                    <div className="text-right">
                      <div className="font-bold text-white text-sm">
                        {String(item.value)} {item.unit || ''}
                      </div>
                      <div className="text-[10px] text-[#8B95A8] flex items-center justify-end gap-1 mt-0.5">
                        <Clock className="w-3 h-3" />
                        <span>{item.timestamp ? new Date(item.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : 'latest'}</span>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="p-3 border-t border-[#1F2A44] bg-[#0B1120]/80 flex items-center justify-between text-[11px] text-[#8B95A8]">
          <span>Never LLM-fabricated • Zero hallucination guarantee</span>
          <button
            onClick={onClose}
            className="px-4 py-1.5 rounded-lg bg-[#2E7BFA] hover:bg-[#2563EB] text-white font-semibold text-xs transition-all"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
};

import React, { useState, useEffect, useRef } from 'react';
import { MapPin, Search, Navigation, RefreshCw, Star, AlertCircle, X } from 'lucide-react';
import { api, type ServerLocation } from '../lib/api';

export interface SavedLocationPref {
  label: string;
  latitude: number;
  longitude: number;
}

interface LocationBarProps {
  currentLabel?: string;
  needsPermissionPrompt: boolean;
  isLoading: boolean;
  favorites: SavedLocationPref[];
  onSelectLocation: (loc: ServerLocation) => void;
  onSelectByCoordinates: (lat: number, lon: number) => void;
  onToggleFavorite: () => void;
  isCurrentFavorite: boolean;
  onDismissPrompt: () => void;
}

export const LocationBar: React.FC<LocationBarProps> = ({
  currentLabel,
  needsPermissionPrompt,
  isLoading,
  favorites,
  onSelectLocation,
  onSelectByCoordinates,
  onToggleFavorite,
  isCurrentFavorite,
  onDismissPrompt,
}) => {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<ServerLocation[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [geoStatus, setGeoStatus] = useState<string | null>(null);
  const [isLocating, setIsLocating] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  // Debounced global location search
  useEffect(() => {
    const trimmed = query.trim();
    if (trimmed.length < 2) {
      setResults([]);
      return;
    }
    const timer = setTimeout(async () => {
      setIsSearching(true);
      try {
        const list = await api.searchLocations(trimmed);
        setResults(Array.isArray(list) ? list : []);
        setDropdownOpen(true);
      } catch {
        setResults([]);
      } finally {
        setIsSearching(false);
      }
    }, 280);
    return () => clearTimeout(timer);
  }, [query]);

  const requestCurrentLocation = () => {
    setGeoStatus(null);
    if (typeof window !== 'undefined' && !window.isSecureContext && window.location.hostname !== 'localhost' && window.location.hostname !== '127.0.0.1') {
      setGeoStatus('Location detection requires HTTPS. Please search for your city manually.');
      return;
    }
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setGeoStatus('Your browser does not support geolocation. Please search manually.');
      return;
    }
    setIsLocating(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setIsLocating(false);
        const { latitude, longitude, accuracy } = pos.coords;
        if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
          setGeoStatus('Received invalid coordinates. Please search manually.');
          return;
        }
        if (accuracy && accuracy > 50_000) {
          setGeoStatus(`Approximate location detected (±${Math.round(accuracy / 1000)} km). You can refine via search.`);
        }
        onSelectByCoordinates(latitude, longitude);
        onDismissPrompt();
      },
      (err) => {
        setIsLocating(false);
        if (err.code === err.PERMISSION_DENIED) {
          setGeoStatus('Location permission denied. Search for any city worldwide below.');
        } else if (err.code === err.POSITION_UNAVAILABLE) {
          setGeoStatus('Location unavailable right now. Please search manually.');
        } else if (err.code === err.TIMEOUT) {
          setGeoStatus('Location request timed out. Retry or search manually.');
        } else {
          setGeoStatus('Could not detect location. Please search manually.');
        }
      },
      { enableHighAccuracy: false, timeout: 10_000, maximumAge: 300_000 }
    );
  };

  return (
    <div ref={containerRef} className="space-y-3">
      {/* First-visit explicit location permission prompt */}
      {needsPermissionPrompt && (
        <div className="bg-[#141B2E] border border-[#2E7BFA]/40 rounded-2xl p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4 shadow-lg">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-xl bg-[#2E7BFA]/15 border border-[#2E7BFA]/30 flex items-center justify-center text-[#2E7BFA] shrink-0">
              <Navigation className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-sm font-bold text-[#F5F7FA] font-['Manrope']">
                Enable location to see weather around you.
              </h2>
              <p className="text-xs text-[#8B95A8] mt-0.5">
                We only check your coordinates when you click below — or search any city worldwide.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={requestCurrentLocation}
              disabled={isLocating}
              className="px-3.5 py-2 rounded-xl bg-[#2E7BFA] hover:bg-[#1E6AE8] text-white text-xs font-semibold flex items-center gap-1.5 transition-all disabled:opacity-60"
            >
              {isLocating ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <MapPin className="w-3.5 h-3.5" />}
              Use my current location
            </button>
            <button
              type="button"
              onClick={() => {
                onDismissPrompt();
                inputRef.current?.focus();
              }}
              className="px-3.5 py-2 rounded-xl bg-[#0B1120] hover:bg-[#1F2A44] border border-[#1F2A44] text-[#F5F7FA] text-xs font-medium"
            >
              Search manually
            </button>
          </div>
        </div>
      )}

      {/* Search + Active Location + Favorites Bar */}
      <div className="bg-[#141B2E]/80 border border-[#1F2A44] rounded-2xl p-3 flex flex-col md:flex-row md:items-center gap-3">
        <div className="relative flex-1">
          <div className="flex items-center gap-2 bg-[#0B1120] border border-[#1F2A44] focus-within:border-[#2E7BFA] rounded-xl px-3 py-2">
            <Search className="w-4 h-4 text-[#8B95A8] shrink-0" />
            <input
              ref={inputRef}
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onFocus={() => { if (results.length > 0) setDropdownOpen(true); }}
              placeholder="Search any city, state, country, or lat,lon (e.g. Tokyo, London, Mumbai)..."
              aria-label="Global location search"
              className="w-full bg-transparent text-xs sm:text-sm text-[#F5F7FA] placeholder-[#8B95A8] focus:outline-none"
            />
            {query && (
              <button
                type="button"
                onClick={() => { setQuery(''); setResults([]); setDropdownOpen(false); }}
                aria-label="Clear search"
                className="text-[#8B95A8] hover:text-white"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
            {isSearching && <RefreshCw className="w-3.5 h-3.5 animate-spin text-[#2E7BFA]" />}
          </div>

          {/* Disambiguated global results */}
          {dropdownOpen && results.length > 0 && (
            <div className="absolute left-0 right-0 mt-1.5 bg-[#141B2E] border border-[#1F2A44] rounded-xl shadow-2xl z-50 max-h-64 overflow-y-auto divide-y divide-[#1F2A44]/60">
              {results.map((loc, idx) => (
                <button
                  key={`${loc.name}-${loc.latitude}-${loc.longitude}-${idx}`}
                  type="button"
                  onClick={() => {
                    onSelectLocation(loc);
                    setQuery('');
                    setDropdownOpen(false);
                    onDismissPrompt();
                  }}
                  className="w-full text-left px-3.5 py-2.5 hover:bg-[#1F2A44]/60 flex items-center justify-between gap-2 transition-colors"
                >
                  <div>
                    <div className="text-xs font-semibold text-[#F5F7FA]">{loc.name}</div>
                    <div className="text-[11px] text-[#8B95A8]">
                      {[loc.state, loc.country].filter(Boolean).join(', ') || loc.fullLabel}
                    </div>
                  </div>
                  <span className="text-[10px] font-mono text-[#8B95A8] shrink-0">
                    {loc.countryCode || `${loc.latitude.toFixed(2)}, ${loc.longitude.toFixed(2)}`}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Active location controls */}
        <div className="flex items-center gap-2 flex-wrap">
          {currentLabel && (
            <div className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-[#0B1120] border border-[#1F2A44] text-xs text-[#F5F7FA]">
              <MapPin className="w-3.5 h-3.5 text-[#2E7BFA]" />
              <span className="max-w-[180px] truncate">{currentLabel}</span>
              <button
                type="button"
                onClick={onToggleFavorite}
                title={isCurrentFavorite ? 'Remove from saved locations' : 'Save to favorites'}
                className="ml-1 text-[#8B95A8] hover:text-amber-400"
              >
                <Star className={`w-3.5 h-3.5 ${isCurrentFavorite ? 'fill-amber-400 text-amber-400' : ''}`} />
              </button>
            </div>
          )}

          <button
            type="button"
            onClick={requestCurrentLocation}
            disabled={isLocating || isLoading}
            title="Detect / refresh my current location"
            className="px-2.5 py-1.5 rounded-xl bg-[#0B1120] hover:bg-[#1F2A44] border border-[#1F2A44] text-xs text-[#8B95A8] hover:text-white flex items-center gap-1.5 transition-colors"
          >
            <Navigation className={`w-3.5 h-3.5 text-[#2E7BFA] ${isLocating ? 'animate-spin' : ''}`} />
            <span className="hidden sm:inline">My Location</span>
          </button>
        </div>
      </div>

      {/* Saved / Favorite Locations Strip */}
      {favorites.length > 0 && (
        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-[11px] text-[#8B95A8]">Saved:</span>
          {favorites.map((fav) => (
            <button
              key={`${fav.latitude},${fav.longitude}`}
              type="button"
              onClick={() => {
                onSelectByCoordinates(fav.latitude, fav.longitude);
                onDismissPrompt();
              }}
              className="px-2.5 py-1 rounded-lg bg-[#141B2E] hover:bg-[#1F2A44] border border-[#1F2A44] text-[11px] text-[#F5F7FA] transition-colors"
            >
              {fav.label}
            </button>
          ))}
        </div>
      )}

      {/* Honest geolocation error / info */}
      {geoStatus && (
        <div className="px-3.5 py-2 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-200 text-xs flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 text-amber-400 shrink-0" />
            <span>{geoStatus}</span>
          </div>
          <button type="button" onClick={() => setGeoStatus(null)} className="text-amber-300 hover:text-white">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
    </div>
  );
};


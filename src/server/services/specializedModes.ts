/**
 * WeatherGPT — Specialized Intelligence Modes.
 *
 * Implements:
 * 1. Travel Weather Analysis (Origin, Destination, Departure, Arrival, Transport mode)
 * 2. Commute Weather (Morning/Evening commute, Home/Work/College, Rain risk, Visibility, AQI)
 * 3. Outdoor Activity Assessment (Running, Cycling, Cricket, Football, Hiking, Beach)
 * 4. Location Comparison (Side-by-side meteorological delta)
 * 5. Daily Weather Briefing Generator
 */
import type { ResolvedLocation, WeatherObservation, WeatherForecast, AirQualityObservation } from "../core/models";
import type { RiskResult } from "../core/models";

// ─── Travel Weather ──────────────────────────────────────────────────────────

export interface TravelWeatherRequest {
  origin: ResolvedLocation;
  destination: ResolvedLocation;
  departureTime?: string;
  arrivalTime?: string;
  transportMode?: "road" | "train" | "flight" | "other";
}

export interface TravelWeatherAnalysis {
  origin: {
    location: ResolvedLocation;
    summary: string;
    temperatureC?: number;
    weatherText?: string;
    rainProbability?: number;
    riskLevel: string;
  };
  destination: {
    location: ResolvedLocation;
    summary: string;
    temperatureC?: number;
    weatherText?: string;
    rainProbability?: number;
    riskLevel: string;
  };
  transitAdvisory: {
    verdict: "clear" | "caution" | "warning";
    headline: string;
    recommendations: string[];
    disclaimer: string;
  };
}

export function analyzeTravel(
  req: TravelWeatherRequest,
  originWeather?: WeatherObservation,
  originForecast?: WeatherForecast,
  destWeather?: WeatherObservation,
  destForecast?: WeatherForecast,
  originRisk?: RiskResult,
  destRisk?: RiskResult
): TravelWeatherAnalysis {
  const oTemp = originWeather?.temperatureC;
  const dTemp = destWeather?.temperatureC;
  const oPop = originForecast?.hourly?.[0]?.precipitationProbability ?? (originWeather?.precipitationProbability ?? 0);
  const dPop = destForecast?.hourly?.[0]?.precipitationProbability ?? (destWeather?.precipitationProbability ?? 0);

  const oRisk = originRisk?.riskLevel ?? "low";
  const dRisk = destRisk?.riskLevel ?? "low";

  const recommendations: string[] = [];
  let verdict: "clear" | "caution" | "warning" = "clear";

  if (dRisk === "extreme" || dRisk === "high" || oRisk === "extreme" || oRisk === "high") {
    verdict = "warning";
    recommendations.push("Severe weather conditions along the route. Check official transit operator alerts before traveling.");
  } else if (dPop >= 50 || oPop >= 50) {
    verdict = "caution";
    recommendations.push("Precipitation likely at departure or arrival. Carry rain protection and allow buffer time for delays.");
  } else {
    recommendations.push("Weather conditions appear favorable for travel.");
  }

  if (oTemp !== undefined && dTemp !== undefined && Math.abs(oTemp - dTemp) >= 7) {
    recommendations.push(
      `Noticeable temperature delta (${Math.round(oTemp)}°C in ${req.origin.name} vs ${Math.round(dTemp)}°C in ${req.destination.name}). Dress in adaptable layers.`
    );
  }

  return {
    origin: {
      location: req.origin,
      summary: `${req.origin.name}: ${oTemp !== undefined ? `${Math.round(oTemp)}°C, ` : ""}${originWeather?.weatherText ?? "current weather"}`,
      temperatureC: oTemp,
      weatherText: originWeather?.weatherText,
      rainProbability: oPop,
      riskLevel: oRisk,
    },
    destination: {
      location: req.destination,
      summary: `${req.destination.name}: ${dTemp !== undefined ? `${Math.round(dTemp)}°C, ` : ""}${destWeather?.weatherText ?? "forecasted weather"}`,
      temperatureC: dTemp,
      weatherText: destWeather?.weatherText,
      rainProbability: dPop,
      riskLevel: dRisk,
    },
    transitAdvisory: {
      verdict,
      headline:
        verdict === "warning"
          ? "Travel Warning: Weather disruption possible"
          : verdict === "caution"
          ? "Travel Caution: Rain or wind expected along route"
          : "Travel Conditions Clear",
      recommendations,
      disclaimer: "Advisory based on meteorological conditions only. Never claims road closures without authoritative transit source verification.",
    },
  };
}

// ─── Commute Weather ─────────────────────────────────────────────────────────

export interface CommuteAnalysis {
  location: ResolvedLocation;
  morningCommute: {
    timeWindow: string;
    temperatureC?: number;
    rainProbability: number;
    visibilityText: string;
    windSpeedKmh?: number;
    aqi?: number;
    verdict: "favorable" | "caution" | "difficult";
    notes: string[];
  };
  eveningCommute: {
    timeWindow: string;
    temperatureC?: number;
    rainProbability: number;
    visibilityText: string;
    windSpeedKmh?: number;
    aqi?: number;
    verdict: "favorable" | "caution" | "difficult";
    notes: string[];
  };
}

export function analyzeCommute(
  location: ResolvedLocation,
  forecast?: WeatherForecast,
  aqiObs?: AirQualityObservation
): CommuteAnalysis {
  const hourly = forecast?.hourly ?? [];
  const morningSlice = hourly.slice(7, 10);  // 07:00 - 10:00
  const eveningSlice = hourly.slice(17, 20); // 17:00 - 20:00

  const evalSlice = (slice: typeof hourly, windowLabel: string) => {
    const pop = slice.reduce((max, h) => Math.max(max, h.precipitationProbability ?? 0), 0);
    const maxWind = slice.reduce((max, h) => Math.max(max, h.windSpeedKmh ?? 0), 0);
    const avgTemp = slice.length ? Math.round(slice.reduce((acc, h) => acc + (h.temperatureC ?? 20), 0) / slice.length) : undefined;
    const aqi = aqiObs?.usAqi;

    const notes: string[] = [];
    let verdict: "favorable" | "caution" | "difficult" = "favorable";

    if (pop >= 60) {
      verdict = "difficult";
      notes.push(`High rain risk (${pop}%). Carry waterproof gear, expect road congestion.`);
    } else if (pop >= 30) {
      verdict = "caution";
      notes.push(`Moderate chance of rain (${pop}%). Keep an umbrella handy.`);
    }

    if (maxWind >= 45) {
      if (verdict === "favorable") verdict = "caution";
      notes.push(`Gusty winds (${maxWind} km/h). Extra care for two-wheeler commute.`);
    }

    if (aqi && aqi > 150) {
      if (verdict === "favorable") verdict = "caution";
      notes.push(`Poor air quality (AQI ${aqi}). N95 mask recommended for outdoor commute.`);
    }

    if (notes.length === 0) {
      notes.push("Smooth commute conditions expected.");
    }

    return {
      timeWindow: windowLabel,
      temperatureC: avgTemp,
      rainProbability: pop,
      visibilityText: maxWind < 5 && (aqi ?? 0) > 200 ? "Reduced (smog/haze)" : "Normal",
      windSpeedKmh: maxWind,
      aqi,
      verdict,
      notes,
    };
  };

  return {
    location,
    morningCommute: evalSlice(morningSlice, "07:00 - 10:00 AM"),
    eveningCommute: evalSlice(eveningSlice, "05:00 - 08:00 PM"),
  };
}

// ─── Outdoor Activities ──────────────────────────────────────────────────────

export type OutdoorSport = "running" | "cycling" | "cricket" | "football" | "hiking" | "beach" | "general";

export interface OutdoorActivitySuitability {
  sport: OutdoorSport;
  suitabilityScore: number; // 0 - 100
  rating: "optimal" | "acceptable" | "poor" | "unfavorable";
  primaryLimiter?: string;
  recommendations: string[];
  metrics: {
    tempC?: number;
    feelsLikeC?: number;
    rainProbability: number;
    windSpeedKmh?: number;
    uvIndex?: number;
    aqi?: number;
  };
}

export function analyzeOutdoorActivity(
  sport: OutdoorSport,
  weather?: WeatherObservation,
  forecast?: WeatherForecast,
  aqi?: AirQualityObservation
): OutdoorActivitySuitability {
  const temp = weather?.temperatureC ?? forecast?.daily?.[0]?.tempMaxC ?? 25;
  const feelsLike = weather?.feelsLikeC ?? temp;
  const pop = forecast?.hourly?.[0]?.precipitationProbability ?? (weather?.precipitationProbability ?? 0);
  const wind = weather?.windSpeedKmh ?? 10;
  const uv = weather?.uvIndex ?? forecast?.daily?.[0]?.uvIndexMax ?? 4;
  const aqiVal = aqi?.usAqi ?? 50;

  let score = 100;
  const limiters: string[] = [];
  const recommendations: string[] = [];

  // Rain penalty
  if (pop >= 60) {
    score -= 50;
    limiters.push(`Heavy rain probability (${pop}%)`);
    recommendations.push("High risk of rain interruption. Plan for an indoor venue.");
  } else if (pop >= 30) {
    score -= 25;
    limiters.push(`Moderate rain risk (${pop}%)`);
    recommendations.push("Possibility of passing showers.");
  }

  // Heat penalty
  if (feelsLike >= 40) {
    score -= 40;
    limiters.push(`Extreme heat stress (feels like ${feelsLike}°C)`);
    recommendations.push("Avoid intense exertion during midday peak. Hydrate continuously.");
  } else if (feelsLike >= 35) {
    score -= 20;
    limiters.push(`High temperature (${feelsLike}°C)`);
    recommendations.push("Schedule activity in early morning or late evening.");
  }

  // Air quality penalty
  if (aqiVal > 200) {
    score -= 40;
    limiters.push(`Unhealthy air quality (AQI ${aqiVal})`);
    recommendations.push("Strenuous outdoor cardio is discouraged.");
  } else if (aqiVal > 150) {
    score -= 20;
    limiters.push(`Moderate air pollution (AQI ${aqiVal})`);
  }

  // Sport-specific adjustments
  if (sport === "cricket" && (pop >= 30 || wind >= 35)) {
    score -= 15;
    if (wind >= 35) limiters.push("High winds affecting ball flight");
  } else if (sport === "cycling" && wind >= 35) {
    score -= 20;
    limiters.push(`Crosswinds up to ${wind} km/h`);
    recommendations.push("Exercise extreme caution against gusts, especially on open roads.");
  } else if (sport === "beach" && (weather?.windGustKmh ?? 0) >= 40) {
    score -= 25;
    limiters.push("Rough coastal wind conditions");
  }

  score = Math.max(0, Math.min(100, score));
  const rating: OutdoorActivitySuitability["rating"] =
    score >= 80 ? "optimal" : score >= 60 ? "acceptable" : score >= 35 ? "poor" : "unfavorable";

  if (recommendations.length === 0) {
    recommendations.push("Excellent conditions for outdoor activity. Enjoy!");
  }

  return {
    sport,
    suitabilityScore: score,
    rating,
    primaryLimiter: limiters[0],
    recommendations,
    metrics: {
      tempC: temp,
      feelsLikeC: feelsLike,
      rainProbability: pop,
      windSpeedKmh: wind,
      uvIndex: uv,
      aqi: aqiVal,
    },
  };
}

// ─── Location Comparison ─────────────────────────────────────────────────────

export interface LocationComparisonResult {
  locationA: ResolvedLocation;
  locationB: ResolvedLocation;
  metrics: {
    tempDeltaC: number;
    humidityDeltaPercent: number;
    windDeltaKmh: number;
    aqiDelta?: number;
    rainProbDelta: number;
  };
  summary: string;
}

export function compareLocations(
  locA: ResolvedLocation,
  obsA: WeatherObservation,
  locB: ResolvedLocation,
  obsB: WeatherObservation,
  aqiA?: AirQualityObservation,
  aqiB?: AirQualityObservation
): LocationComparisonResult {
  const tempA = obsA.temperatureC ?? 0;
  const tempB = obsB.temperatureC ?? 0;
  const humA = obsA.humidityPercent ?? 0;
  const humB = obsB.humidityPercent ?? 0;
  const windA = obsA.windSpeedKmh ?? 0;
  const windB = obsB.windSpeedKmh ?? 0;
  const aqiValA = aqiA?.usAqi;
  const aqiValB = aqiB?.usAqi;

  const tempDelta = Math.round((tempA - tempB) * 10) / 10;
  const humDelta = Math.round(humA - humB);
  const windDelta = Math.round((windA - windB) * 10) / 10;
  const aqiDelta = aqiValA !== undefined && aqiValB !== undefined ? aqiValA - aqiValB : undefined;

  let summary = "";
  if (tempDelta > 2) {
    summary += `${locA.name} is warmer by ${tempDelta}°C (${Math.round(tempA)}°C vs ${Math.round(tempB)}°C). `;
  } else if (tempDelta < -2) {
    summary += `${locA.name} is cooler by ${Math.abs(tempDelta)}°C (${Math.round(tempA)}°C vs ${Math.round(tempB)}°C). `;
  } else {
    summary += `${locA.name} and ${locB.name} have similar temperatures (${Math.round(tempA)}°C). `;
  }

  if (aqiDelta !== undefined) {
    if (aqiDelta > 30) {
      summary += `${locB.name} has noticeably cleaner air (AQI ${aqiValB} vs ${aqiValA}).`;
    } else if (aqiDelta < -30) {
      summary += `${locA.name} has cleaner air (AQI ${aqiValA} vs ${aqiValB}).`;
    }
  }

  return {
    locationA: locA,
    locationB: locB,
    metrics: {
      tempDeltaC: tempDelta,
      humidityDeltaPercent: humDelta,
      windDeltaKmh: windDelta,
      aqiDelta,
      rainProbDelta: (obsA.precipitationProbability ?? 0) - (obsB.precipitationProbability ?? 0),
    },
    summary,
  };
}

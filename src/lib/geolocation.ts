/** The browser's position. Only called after the person asked for it. */
import { get } from "./api";
import { toPlace, type Place } from "./store";
import type { ResolvedLocation } from "./types";

export type LocationProblem = "insecure" | "unsupported" | "denied" | "unavailable" | "timeout";
export class LocationError extends Error {
  constructor(public problem: LocationProblem) {
    super(problem);
  }
}
/** Beyond this the device is guessing, for example from its internet address. */
export const ROUGH_METRES = 5_000;

const options: PositionOptions = { enableHighAccuracy: false, timeout: 12_000, maximumAge: 5 * 60_000 };
const problemOf = (e: GeolocationPositionError): LocationProblem => (e.code === 1 ? "denied" : e.code === 3 ? "timeout" : "unavailable");

function check(): void {
  if (!window.isSecureContext) throw new LocationError("insecure");
  if (!("geolocation" in navigator)) throw new LocationError("unsupported");
}

async function name(position: GeolocationPosition): Promise<Place> {
  const { latitude, longitude, accuracy } = position.coords;
  const { data } = await get<ResolvedLocation>(`/location/current?lat=${latitude.toFixed(3)}&lon=${longitude.toFixed(3)}`);
  return { ...toPlace(data), device: { accuracyM: Math.round(accuracy), at: new Date(position.timestamp).toISOString() } };
}

export async function currentPlace(fresh = false): Promise<Place> {
  check();
  const position = await new Promise<GeolocationPosition>((resolve, reject) =>
    navigator.geolocation.getCurrentPosition(resolve, (e) => reject(new LocationError(problemOf(e))), fresh ? { ...options, maximumAge: 0 } : options));
  return name(position);
}

/** Follows the device and reports a new place after about two kilometres. */
export function followPlace(onPlace: (p: Place) => void, onProblem: (p: LocationProblem) => void): () => void {
  try {
    check();
  } catch (err) {
    onProblem((err as LocationError).problem);
    return () => undefined;
  }
  let last: GeolocationCoordinates | null = null;
  const id = navigator.geolocation.watchPosition((p) => {
    const moved = !last || Math.hypot((p.coords.latitude - last.latitude) * 111, (p.coords.longitude - last.longitude) * 111 * Math.cos((p.coords.latitude * Math.PI) / 180)) > 2;
    if (!moved || p.coords.accuracy > ROUGH_METRES) return;
    last = p.coords;
    name(p).then(onPlace, () => { last = null; });
  }, (e) => onProblem(problemOf(e)), options);
  return () => navigator.geolocation.clearWatch(id);
}

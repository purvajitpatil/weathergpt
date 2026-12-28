import { useCallback, useEffect, useState } from "react";
import { currentPlace, followPlace, LocationError, ROUGH_METRES, type LocationProblem } from "./geolocation";
import { choosePlace, settings, useSettings, type Place } from "./store";

export type DeviceState = { step: "idle" } | { step: "asking" } | { step: "rough"; place: Place } | { step: "failed"; problem: LocationProblem | "lookup" };

/** The device position, from the first question to a confirmed place. */
export function useDevicePlace() {
  const { autoLocation, followLocation } = useSettings();
  const [state, setState] = useState<DeviceState>({ step: "idle" });

  const ask = useCallback(async (fresh = false) => {
    setState({ step: "asking" });
    try {
      const place = await currentPlace(fresh);
      if (place.device!.accuracyM > ROUGH_METRES) return setState({ step: "rough", place });
      choosePlace(place);
      setState({ step: "idle" });
    } catch (err) {
      setState({ step: "failed", problem: err instanceof LocationError ? err.problem : "lookup" });
    }
  }, []);

  useEffect(() => { if (settings().autoLocation) void ask(); }, [ask, autoLocation]);
  useEffect(() => (followLocation ? followPlace(choosePlace, (problem) => setState({ step: "failed", problem })) : undefined), [followLocation]);

  return {
    state, ask,
    accept: () => { if (state.step === "rough") choosePlace(state.place); setState({ step: "idle" }); },
    dismiss: () => setState({ step: "idle" }),
  };
}
export type DevicePlace = ReturnType<typeof useDevicePlace>;

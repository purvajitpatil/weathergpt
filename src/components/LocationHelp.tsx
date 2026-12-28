import { LocateFixed } from "lucide-react";
import type { DevicePlace } from "../lib/usePlace";
import { Button, Notice, useApp } from "./ui";
import { PlaceSearch } from "./PlaceSearch";
import { choosePlace } from "../lib/store";
import { useState } from "react";

/** Says what went wrong with the device position, or asks whether a rough one is good enough. */
export function DeviceNotice({ device }: { device: DevicePlace }) {
  const { t, f } = useApp();
  const { state } = device;
  if (state.step === "failed") return (
    <Notice kind="warning">
      <p>{t(`location_${state.problem}`)}</p>
      <div className="mt-2 flex flex-wrap gap-2">{!["insecure", "unsupported"].includes(state.problem) && <Button onClick={() => void device.ask(true)}>{t("tryAgain")}</Button>}<Button kind="quiet" onClick={device.dismiss}>{t("close")}</Button></div>
    </Notice>
  );
  if (state.step === "rough") return (
    <Notice kind="warning">
      <p>{t("roughLocation", { distance: f.distance(state.place.device!.accuracyM / 1000), place: state.place.fullLabel })}</p>
      <div className="mt-2 flex flex-wrap gap-2"><Button kind="primary" onClick={device.accept}>{t("useAnyway")}</Button><Button onClick={device.dismiss}>{t("searchManually")}</Button></div>
    </Notice>
  );
  return null;
}

/** First visit: nothing is assumed about where the person is. */
export function LocationPrompt({ device }: { device: DevicePlace }) {
  const { t } = useApp();
  const [search, setSearch] = useState(false);
  return (
    <section className="mx-auto flex w-full max-w-xl flex-col items-center gap-5 rounded-3xl border border-line bg-surface px-6 py-10 text-center">
      <span className="grid size-14 place-items-center rounded-full bg-accent-soft text-accent"><LocateFixed className="size-7" aria-hidden /></span>
      <div><h1 className="text-xl font-semibold">{t("enableLocation")}</h1><p className="mt-2 text-sm text-muted">{t("locationPrivacy")}</p></div>
      <div className="flex w-full flex-wrap justify-center gap-2">
        <Button kind="primary" disabled={device.state.step === "asking"} onClick={() => void device.ask()}>{t(device.state.step === "asking" ? "locating" : "useMyLocation")}</Button>
        <Button onClick={() => setSearch(true)}>{t("searchManually")}</Button>
      </div>
      {search && <div className="w-full text-left"><PlaceSearch autoFocus onPick={choosePlace} /></div>}
      <div className="w-full text-left"><DeviceNotice device={device} /></div>
    </section>
  );
}

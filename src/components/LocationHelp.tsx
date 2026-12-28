import { useSkyBar } from "../lib/hooks";
import { colours, phaseOf, sceneOf, Sky } from "./Sky";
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
  // The visitor's own time of day. Nothing is said about the weather yet.
  const scene = sceneOf(null, phaseOf(new Date().toLocaleString("sv-SE").replace(" ", "T")));
  useSkyBar(colours(scene)[0]);
  return (
    <section className="-mx-4 sm:-mx-6 lg:mx-0">
      <Sky scene={scene} wind={18} className="min-h-[34rem] rounded-b-[2rem] px-5 pt-8 sm:px-8 lg:min-h-[32rem] lg:rounded-[2rem] lg:px-12 lg:pt-14">
      <div><h1 className="max-w-xl text-4xl font-semibold leading-[1.08] tracking-tight sm:text-5xl">{t("enableLocation")}</h1><p className="mt-3 max-w-md text-[15px] text-muted">{t("locationPrivacy")}</p></div>
      <div className="mt-6 flex flex-wrap gap-2">
        <Button kind="primary" className="min-h-12 !bg-[#ffd23f] px-6 !text-[#14191d]" disabled={device.state.step === "asking"} onClick={() => void device.ask()}>{t(device.state.step === "asking" ? "locating" : "useMyLocation")}</Button>
        <Button className="min-h-12 px-6 on-page" onClick={() => setSearch(true)}>{t("searchManually")}</Button>
      </div>
      {search && <div className="on-page mt-4 max-w-lg"><PlaceSearch autoFocus onPick={choosePlace} /></div>}
      <div className="on-page mt-4 max-w-lg"><DeviceNotice device={device} /></div>
      </Sky>
    </section>
  );
}

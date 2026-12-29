/**
 * WeatherGPT — IMD district warnings.
 *
 * GET https://api.imd.gov.in/api/v1/districtwarning?id={Obj_id}
 * Reference: https://api.imd.gov.in/public/api_reference.html
 *
 * A row holds five days. Day_n lists hazard codes (1 to 17, several separated by commas) and Dayn_Color holds the
 * colour (1 red, 2 orange, 3 yellow, 4 green). The two numbers mean different things: hazard 4 is a thunderstorm,
 * colour 4 is "no warning". IMD answers only for registered addresses, so this has been tested with rows written from
 * the reference and never against the live service.
 */
import { getJson, resilientFetch } from "../../utils/http";
import { addDays } from "../../utils/localTime";
import { providerError, type AlertIngestionRecord, type FetchLike } from "../types";
import { imdColourToAlertSeverity } from "./severity";
import { getHazardType, getWarningText } from "./warningCodes";

export type ImdDistrictRow = { Obj_id?: number | string; Date?: string; UTC?: string; District?: string } & Record<string, unknown>;

export interface ImdWarningProviderOptions {
  /** IMD district ids to poll */
  districtIds?: number[];
  baseUrl?: string;
  apiKey?: string;
  fetchImpl?: FetchLike;
}

const INSTRUCTIONS: Record<number, string[]> = {
  2: ["Avoid low-lying areas", "Stay indoors during peak rain", "Keep emergency numbers reachable"],
  4: ["Seek shelter indoors", "Avoid open areas and tall trees", "Disconnect electrical appliances"],
  5: ["Protect vehicles and crops", "Stay away from windows", "Seek indoor shelter"],
  6: ["Close all windows and doors", "Cover face when outdoors", "Avoid driving"],
  8: ["Secure loose roofing and objects", "Avoid outdoor activities", "Stay away from trees"],
  9: ["Avoid sun exposure 12:00-15:30", "Stay hydrated", "Check on vulnerable people"],
  12: ["Dress warmly", "Avoid prolonged outdoor exposure", "Protect crops from frost"],
  15: ["Drive slowly with fog lights", "Maintain safe distance", "Avoid unnecessary travel"],
  16: ["Avoid low-lying areas", "Avoid all travel", "Follow local authority instructions"],
  17: ["Evacuate immediately if instructed", "Move to higher ground", "Follow local authority instructions"],
};
const DEFAULT_INSTRUCTIONS = ["Stay informed", "Follow local authority guidance"];

/** "2026-12-29" or "29-12-2026" to the first form. */
function issueDate(text: unknown): string {
  const s = String(text ?? "").trim();
  const local = s.match(/^(\d\d)[-/](\d\d)[-/](\d{4})$/);
  const date = local ? `${local[3]}-${local[2]}-${local[1]}` : s.slice(0, 10);
  if (!/^\d{4}-\d\d-\d\d$/.test(date) || Number.isNaN(Date.parse(date))) throw new Error(`Unreadable issue date "${s}"`);
  return date;
}

/** The warnings of one row that hold at this moment. Throws when the row cannot be read: silence would look like "no warnings". */
export function readDistrict(row: ImdDistrictRow, now = Date.now()): AlertIngestionRecord[] {
  const date = issueDate(row.Date);
  const district = String(row.District ?? "").trim();
  if (!district) throw new Error("The row names no district");
  const out: AlertIngestionRecord[] = [];
  for (let n = 1; n <= 5; n++) {
    // An IMD forecast day ends at 08:30 Indian time on the next morning. Later days are read when they begin.
    const start = Date.parse(`${addDays(date, n - 1)}T${n === 1 ? "00:00" : "08:30"}:00+05:30`);
    const end = Date.parse(`${addDays(date, n)}T08:30:00+05:30`);
    if (now < start || now >= end) continue;
    const codes = [...new Set(String(row[`Day_${n}`] ?? "").split(",").map((c) => c.trim()).filter(Boolean).map(Number))];
    const colour = Number(row[`Day${n}_Color`]);
    if (codes.length === 0) throw new Error(`Day ${n} has no warning code`);
    const severity = imdColourToAlertSeverity("districtwarning", colour);
    if (severity === "green") continue;
    // A coloured day counts as a warning, also when it names no hazard.
    const hazards = codes.filter((c) => c !== 1);
    for (const code of hazards.length > 0 ? hazards : [0]) {
      const title = getWarningText(code, "en");
      out.push({
        sourceAlertId: `imd-${row.Obj_id ?? district}-${date}-${n}-${code}`,
        hazardType: getHazardType(code), severity, title,
        description: `${title}: ${severity} warning for ${district} district.`,
        instructions: INSTRUCTIONS[code] ?? DEFAULT_INSTRUCTIONS,
        affectedAreas: [district], affectedDistricts: [district],
        issuedAt: new Date(start).toISOString(), expiresAt: new Date(end).toISOString(),
        language: "en", authority: "India Meteorological Department",
      });
    }
  }
  return out;
}

export class ImdWarningProvider {
  readonly id = "imd-warning";
  readonly label = "IMD District Warning";
  readonly isDemo = false;
  readonly countryCodes = ["IN"];
  private districtIds: number[];
  private fetchImpl: FetchLike;
  private baseUrl: string;
  private apiKey?: string;

  constructor(opts: ImdWarningProviderOptions = {}) {
    this.fetchImpl = opts.fetchImpl ?? resilientFetch;
    this.baseUrl = opts.baseUrl ?? "https://api.imd.gov.in/api/v1";
    this.apiKey = opts.apiKey;
    this.districtIds = opts.districtIds ?? [];
  }

  async getDistrictWarnings(id: number, opts: { timeoutMs?: number; now?: number } = {}): Promise<AlertIngestionRecord[]> {
    const data = await getJson<ImdDistrictRow | ImdDistrictRow[]>(this.id, `${this.baseUrl}/districtwarning?id=${id}`, {
      timeoutMs: opts.timeoutMs ?? 10_000, headers: this.apiKey ? { apikey: this.apiKey } : {}, fetchImpl: this.fetchImpl,
    });
    const rows = (Array.isArray(data) ? data : [data]).filter((r) => r && (r.Obj_id === undefined || Number(r.Obj_id) === id));
    if (rows.length === 0) throw providerError(this.id, `IMD has no row for district ${id}`, { retryable: false });
    try {
      return rows.flatMap((r) => readDistrict(r, opts.now));
    } catch (err) {
      throw providerError(this.id, `IMD's answer for district ${id} could not be read: ${(err as Error).message}`, { retryable: false, cause: err });
    }
  }

  /** Polls every configured district (IMD_DISTRICT_IDS); one failure fails the whole check. */
  async fetchAlerts(): Promise<AlertIngestionRecord[]> {
    if (this.districtIds.length === 0) {
      throw providerError(this.id, "IMD_DISTRICT_IDS is empty: IMD offers no nationwide feed", { retryable: false });
    }
    return (await Promise.all(this.districtIds.map((id) => this.getDistrictWarnings(id)))).flat();
  }

  async health(): Promise<boolean> {
    try {
      await this.getDistrictWarnings(this.districtIds[0] ?? 573, { timeoutMs: 5_000 });
      return true;
    } catch {
      return false;
    }
  }
}

/** The client uses the server's own types, so the two cannot drift apart. Types only: no server code is bundled. */
import type { Intelligence } from "../server/services/intelligence";
import type { EngineData } from "../server/engine";
import type { AskResult } from "../server/assistant/copilot";
import type { MapLayersResponse } from "../server/services/mapLayers";
import type { Alert, DataStatus, ResolvedLocation, WarningsInfo } from "../server/core/models";
import type { Notice, NotificationSettings, Rule } from "../server/services/notifications";

type Result<K extends keyof Intelligence> = Intelligence[K] extends (...a: never[]) => Promise<infer R> ? R : never;
export type { Alert, DataStatus, MapLayersResponse, Notice, NotificationSettings, ResolvedLocation, Rule, WarningsInfo };
export type { DailyForecastPoint, HourlyForecastPoint, Provenance } from "../server/core/models";
export type WeatherPayload = EngineData;
export type AirQuality = Result<"airQuality">;
export type History = Result<"history">;
export type ModelComparison = Result<"compareModels">;
export type Hazards = Result<"hazards">;
export type Marine = Result<"marine">;
export type Flood = Result<"flood">;
export type Risk = Result<"risk">;
export type Travel = Result<"travel">;
export type Outdoor = Result<"outdoor">;
export type PlaceComparison = Result<"compareLocations">;
export type GlobalWeather = Result<"global">;
export type MapGrid = Result<"mapGrid">;
export type Advisory = NonNullable<Result<"agriculture">["advisory"]>;
export interface Advice { advisory: Advisory; location: ResolvedLocation; dataStatus: DataStatus; sources: EngineData["sources"] }
export interface AlertList { alerts: Alert[]; totalActive: number; location?: ResolvedLocation; warningsInfo: WarningsInfo; sources: { id: string; label: string; isDemo: boolean }[] }
export interface ChatReply extends Omit<AskResult, "data"> { conversationId: string; messageId: string; alerts: Alert[]; sources: EngineData["sources"] }
export interface Stored<T> { id: string; createdAt: string; data: T }
export interface NotificationState {
  rules: Stored<Rule>[]; notices: Stored<Notice>[]; settings: NotificationSettings; pushSubscriptions: number; pushAvailable: boolean; vapidPublicKey?: string; persistent: boolean;
}
export type { AlertOutline } from "../server/services/alertsService";
export type { PointConditions } from "../server/providers/openMeteoGrid";
export type { TravelMode } from "../server/services/travel";
export type { Activity } from "../server/services/activity";

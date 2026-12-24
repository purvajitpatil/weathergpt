/**
 * WeatherGPT — Curated Verified Meteorological, Disaster, AQI, and Agronomic Corpus.
 *
 * Only authoritative public guidance (IMD, NDMA, ICAR/GKMS, CPCB) is included.
 * Random web pages must NEVER be ingested into the RAG knowledge base.
 */
import { createHash } from "node:crypto";
import type { RagDocument } from "./types";
import type { RagService } from "./ragService";

export interface VerifiedKnowledgeEntry {
  doc: Omit<RagDocument, "contentHash">;
  text: string;
}

export const VERIFIED_CORPUS: VerifiedKnowledgeEntry[] = [
  {
    doc: {
      url: "https://mausam.imd.gov.in/imd_latest/contents/warning_color_codes.php",
      title: "IMD Weather Warning Colour Codes and Public Action Guidance",
      publisher: "India Meteorological Department (IMD)",
      language: "en",
      hazard: "severe_weather",
      documentType: "guidance",
      license: "Government of India Public Guidance",
    },
    text: `IMD Color-Coded Weather Warnings:
Green (No Warning): No severe weather expected; no advisory action required.
Yellow (Be Updated): Severely bad weather may affect daily activities over the next few days. Monitor local forecasts and advisories.
Orange (Be Prepared): Extremely bad weather such as heavy rainfall (64.5 to 115.5 mm/day), very heavy rainfall (115.6 to 204.4 mm/day), or severe thunderstorms is expected. Prepare for travel disruption, power outages, and localized flooding.
Red (Take Action): Extremely severe weather (>204.4 mm/day rainfall, severe cyclone, or extreme heatwave) is imminent. Follow evacuation or shelter orders from district disaster authorities immediately.`,
  },
  {
    doc: {
      url: "https://ndma.gov.in/Natural-Hazards/Heat-Wave/Dos-Donts",
      title: "NDMA Heat Wave Action Plan and Outdoor Safety Guidelines",
      publisher: "National Disaster Management Authority (NDMA)",
      language: "en",
      hazard: "heatwave",
      documentType: "guidance",
      license: "Government of India Public Guidance",
    },
    text: `NDMA Heat Wave Safety Guidelines:
IMD declares a heat wave when maximum temperature reaches at least 40°C in plains or 30°C in hilly regions, with departure from normal >= 4.5°C.
Avoid outdoor physical exertion and construction work between 12:00 PM and 3:00 PM during heat wave alerts.
Drink water frequently even when not thirsty, use ORS or homemade salted drinks, wear lightweight light-colored cotton clothing, and never leave children or pets in parked vehicles.`,
  },
  {
    doc: {
      url: "https://ndma.gov.in/Natural-Hazards/Floods/Dos-Donts",
      title: "NDMA Floods and Urban Waterlogging Safety Advisory",
      publisher: "National Disaster Management Authority (NDMA)",
      language: "en",
      hazard: "flood",
      documentType: "guidance",
      license: "Government of India Public Guidance",
    },
    text: `NDMA Flood Safety Guidance:
Do not walk, swim, or drive through flooded roads or fast-flowing water; 15 cm of moving water can knock down a person and 30 cm can sweep away vehicles.
Disconnect electrical appliances and turn off main power if water enters buildings. Keep emergency kits with dry food, clean drinking water, torch, and charged power banks ready. Follow NDMA SACHET and state SDMA evacuation instructions.`,
  },
  {
    doc: {
      url: "https://icar.org.in/gkms-agromet-advisory-guidelines",
      title: "ICAR Gramin Krishi Mausam Sewa (GKMS) Weather-Based Crop Advisory",
      publisher: "Indian Council of Agricultural Research (ICAR)",
      language: "en",
      crop: "soybean",
      documentType: "advisory",
      license: "Government of India Public Guidance",
    },
    text: `ICAR Agromet Weather Advisory Principles:
1. Pesticide and foliar spraying: Avoid spraying when wind speed exceeds 15 km/h or when rainfall (>2.5 mm) is forecast within the next 6 to 12 hours, as drift and wash-off reduce efficacy.
2. Irrigation scheduling: Postpone irrigation if >= 10 mm rainfall is forecast within 48 hours to avoid waterlogging in soybean, cotton, and maize.
3. Sowing window: Ensure adequate topsoil moisture after onset of monsoon rains before sowing rainfed kharif soybean or cotton.
4. Harvesting: Complete harvesting and shift produce to covered storage before orange/red rainfall warnings. Do not apply chemical dosages without consulting local Krishi Vigyan Kendra (KVK) specialists.`,
  },
  {
    doc: {
      url: "https://cpcb.nic.in/National-Air-Quality-Index/",
      title: "CPCB National Air Quality Index (AQI) Health Breakpoints",
      publisher: "Central Pollution Control Board (CPCB)",
      language: "en",
      hazard: "air_quality",
      documentType: "guidance",
      license: "Government of India Public Guidance",
    },
    text: `Air Quality Index Health Guidance:
Good (0-50): Minimal impact; safe for outdoor exercise.
Moderate (51-100): Minor breathing discomfort to sensitive people.
Unhealthy for Sensitive Groups / Moderate-Poor (101-150): People with asthma, heart disease, children, and older adults should reduce prolonged outdoor exertion.
Unhealthy (151-200): Everyone should limit prolonged outdoor exercise; sensitive groups should stay indoors.
Very Unhealthy (201-300) and Hazardous (301+): Avoid all outdoor physical exertion and wear N95 masks if outdoor travel is unavoidable.`,
  },
];

export async function seedVerifiedCorpus(service: RagService): Promise<number> {
  let count = 0;
  for (const entry of VERIFIED_CORPUS) {
    const contentHash = createHash("sha256").update(entry.text).digest("hex");
    await service.ingestDocument({ ...entry.doc, contentHash }, entry.text);
    count++;
  }
  return count;
}

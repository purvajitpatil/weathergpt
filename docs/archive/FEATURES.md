# WeatherGPT Feature Tracker

## Stage 1: Fix Current Bugs

| # | Feature | Status | Notes |
|---|---------|--------|-------|
| 1.1 | Place extraction from query text | ✅ DONE | `extractPlace()` with alias map, coordinates, containment matching |
| 1.2 | Date/time resolution in Asia/Kolkata | ✅ DONE | `detectTime()` returns ISO strings with +05:30 offset |
| 1.3 | Manali question answers for New Delhi | ✅ DONE | Fixed: `locationHint` no longer = whole query string |
| 1.4 | Replace `?? 0` fabrications with `undefined` | ✅ DONE | `engine.ts` and `lib/api.ts` - show "unavailable" |
| 1.5 | Fix AQI scale to US EPA standard | ✅ DONE | 0-50 Good, 51-100 Moderate, 101-150 USG, 151-200 Unhealthy, 201-300 Very Unhealthy, 301+ Hazardous |
| 1.6 | Max/min show 0°C while current is 21°C | ✅ DONE | Uses actual forecast daily data via fmtTemp; no fallback to current |
| 1.7 | "No warnings" only after successful recent check | ✅ DONE | Returns `checked\|not_configured\|unavailable\|stale` with freshnessMinutes |
| 1.8 | Remove unproven UI claims | ✅ DONE | Removed "Voice交互", "AI Powered" badges, "Dynamic LLM translation" |
| 1.9 | Make recommendations data-driven | ✅ DONE | buildRecommendation uses current/forecast/aqi/risk data |

## Stage 2: Backend and Data
| # | Feature | Status | Notes |
|---|---------|--------|-------|
| 2.1 | Versioned REST API with validation | ✅ Done | Zod schemas in `api.ts` |
| 2.2 | PostgreSQL + pgvector + migrations | ⬜ Not started | Need to implement |
| 2.3 | Redis + BullMQ workers | ⬜ Not started | Need to implement |
| 2.4 | SSE/WebSocket updates | ✅ Done | `/alerts/stream` SSE + WebSocket |
| 2.5 | Multi-source ingestion (Open-Meteo, NDMA, OpenAQ, NASA) | ⬜ Partial | Some providers exist |
| 2.6 | Accounts, sessions, roles, rate limits | ⬜ Not started | Auth exists but not wired |

## Stage 3: AI and RAG
| # | Feature | Status | Notes |
|---|---------|--------|-------|
| 3.1 | Open-weight LLM via OpenAI-compatible interface | ⬜ Not started | Ollama locally, HF in prod |
| 3.2 | Compare 3 models on Indian-language queries | ⬜ Not started | Need eval framework |
| 3.3 | RAG with NDMA/IMD/agri docs + bge-m3 | ⬜ Not started | Need vector DB |
| 3.4 | Safety validator checks numbers and warnings | ✅ Partial | `safetyValidator.ts` exists |

## Stage 4: ML
| # | Feature | Status | Notes |
|---|---------|--------|-------|
| 4.1 | Targets: rain ≥2.5mm, heavy rain ≥64.5mm, heat stress | ⬜ Not started | Need labeled data |
| 4.2 | Features from data available at prediction time | ⬜ Not started | No leakage |
| 4.3 | Chronological splits; XGBoost/LightGBM; calibration | ⬜ Not started | Need training pipeline |
| 4.4 | Brier Skill Score, PR-AUC, recall by season/region | ⬜ Not started | Need eval |
| 4.5 | FastAPI serving, model versioning, drift monitoring | ⬜ Not started | Need ML infra |

## Stage 5: All User Features
| # | Feature | Status | Notes |
|---|---------|--------|-------|
| 5.1 | Dashboard: current, hourly, 7-day, AQI, risk, saved locations | ✅ Partial | UI exists |
| 5.2 | Forecast, Radar, History pages with charts | ⬜ Not started | Radar needs provider license check |
| 5.3 | Map with warning polygons | ⬜ Not started | |
| 5.4 | Chat: history, streaming, suggestions, citations | ⬜ Partial | Basic chat exists |
| 5.5 | Buttons: Show on Map, More Details, Set Alert | ⬜ Not started | |
| 5.6 | Alerts: thresholds, web push, quiet hours, history | ⬜ Not started | |
| 5.7 | Languages: EN, HI, MR, TA, TE, BN, GU, KN | ⬜ Not started | Enable after testing |
| 5.8 | Voice input/speech output | ⬜ Not started | Browser Web Speech API |
| 5.9 | Use cases: farmers, logistics, construction, events, daily | ⬜ Not started | |
| 5.10 | Crop advisory: crop, stage, irrigation, spraying, harvest | ✅ Partial | `agricultureEngine.ts` |
| 5.11 | Mobile responsive, installable PWA, offline cached warnings | ⬜ Not started | |
| 5.12 | Privacy, Terms, Disclaimer, API docs, Contact, System Status | ⬜ Not started | |
| 5.13 | Admin: source health, ingestion, model metrics, feedback | ⬜ Not started | |

## Stage 6: Quality and Deployment
| # | Feature | Status | Notes |
|---|---------|--------|-------|
| 6.1 | Unit, integration, Playwright, load tests | ⬜ Partial | 55 unit tests pass |
| 6.2 | Accessibility (WCAG 2.2 AA) and security checks | ⬜ Not started | |
| 6.3 | LLM/RAG evaluation set (faithfulness, retrieval, latency) | ⬜ Not started | |
| 6.4 | Docker Compose, GitHub Actions, logs, metrics, backups | ⬜ Not started | CI broken (wrong working-dir) |
| 6.5 | Public HTTPS deployment with cost review | ⬜ Not started | Need cost approval |

---

**Legend**: ✅ Done | ⬜ Not started | 🔄 In progress | ⚠️ Blocked
# Outside services

Called on 2026-12-28 from the development machine unless the table says otherwise.

| Service | Used for | Key | Terms that matter | Tested |
|---|---|---|---|---|
| [Open-Meteo](https://open-meteo.com/en/pricing) | Weather, air quality model, history, sea, rivers, elevation, place search | Only for commercial use | CC BY 4.0. Free tier: non-commercial, under 10,000 calls a day | Search, air, sea and rivers live. Forecast and history answered "too many requests" for the shared address we tested from; tested with recorded answers |
| [MET Norway](https://api.met.no/) | Weather when Open-Meteo fails | None | CC BY 4.0. Asks for contact details in the User-Agent | Live |
| [Nominatim](https://operations.osmfoundation.org/policies/nominatim/) | Name of a position, villages in search | None | ODbL. At most 1 call a second; calls are queued and cached | Live |
| [NASA POWER](https://power.larc.nasa.gov/) | History, model training | None | Open data | Live |
| [RainViewer](https://rainviewer.com/api/transition-faq.html) | Radar, past two hours | None | **Personal and educational use only.** Zoom up to 7, no forecast frames | Live |
| [NASA GIBS](https://nasa-gibs.github.io/gibs-api-docs/) | Satellite pictures | None | Open data, credit requested | Live |
| [OpenFreeMap](https://openfreemap.org/) | Base map | None | ODbL data. No guarantee | Live |
| [OSRM demo server](https://github.com/Project-OSRM/osrm-backend/wiki/Demo-server) | Driving routes | None | ODbL data. Not for heavy use; run your own | Live |
| [NDMA SACHET](https://sachet.ndma.gov.in/) | Official warnings for India | None | Government of India. No published terms for reuse were found | Live |
| [GDACS](https://www.gdacs.org/) | Disaster events | None | Credit required | Live |
| [OpenAQ](https://docs.openaq.org/) | Measuring stations | Free key | Terms differ per data owner | Recorded answers only |
| IMD | Warnings by district | Approval of the server's address | Government of India | Fixed examples only |
| Hugging Face, Gemini, Ollama | Wording of answers, search by meaning | Yes, except Ollama | Terms of the provider and the model | Stand-in only |

## When a service fails

Two retries for network errors and 5xx. After five failures in a row the host rests for a minute; after "too many
requests" it rests for as long as it asks. `GET /api/v1/providers/health` and the settings page show the state.
For another radar or route source, change `services/mapLayers.ts` or `providers/osrm.ts`; the interface needs no change.

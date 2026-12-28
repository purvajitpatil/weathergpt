# Open-source research

Checked on 2026-12-28 from package metadata, the npm registry and project pages. `npm audit` reported no known
vulnerability in any installed package. Engineering notes, not legal advice.

## Used

| Project | Version | Licence | Why | Risk or duty |
|---|---|---|---|---|
| [MapLibre GL JS](https://github.com/maplibre/maplibre-gl-js) | 5.24.2 | BSD-3-Clause | Map, globe, tiles and layers in one library | Version 6 is out (6.23.1). The app stays on 5 until the change is tested. 288 kB compressed, loaded only with a map |
| [@photostructure/tz-lookup](https://www.npmjs.com/package/@photostructure/tz-lookup) | 11.8.0 | CC0-1.0 | Time zone of a position without a network call | Simplified borders |
| [fast-xml-parser](https://github.com/NaturalIntelligence/fast-xml-parser) | 5.12.2 | MIT | Reads CAP warnings and feeds | Input is untrusted, so XML with entity definitions is rejected first |
| [web-push](https://github.com/web-push-libs/web-push) | 4.0.0 | MPL-2.0 | Encrypted browser push | Changes to its own files would have to be published; it is unchanged |
| [XGBoost](https://github.com/dmlc/xgboost) | 3.5.0 | Apache-2.0 | Hazard models | Exact version is pinned, because the calibration belongs to it |
| [Playwright](https://github.com/microsoft/playwright) | 1.66.1 | Apache-2.0 | Browser tests, not shipped | |
| React, Express, Zod, ws, ioredis, pg, Tailwind CSS, Vite, Vitest | see `package-lock.json` | MIT | Kept from version 2 | |
| lucide-react, dotenv | see `package-lock.json` | ISC, BSD-2-Clause | Icons, settings | |

Removed because nothing used them: `@google/genai`, `bullmq`, `pgvector`, `motion`, `autoprefixer`.

## Looked at

| Project | Licence | Decision |
|---|---|---|
| [open-meteo/open-meteo](https://github.com/open-meteo/open-meteo) | AGPL-3.0 (code), CC BY 4.0 (data) | The hosted service is used. Running a changed copy for others would oblige you to publish the changes. Worth it only above the free limits |
| [visgl/deck.gl](https://github.com/visgl/deck.gl) | MIT, version 10.0.0 | Not used. MapLibre draws the few hundred points and outlines here by itself. Useful for animated wind or dense grids |
| [rainviewer/rainviewer-api-example](https://github.com/rainviewer/rainviewer-api-example) | None stated on the page | Last change in 2019, and it still shows forecast frames that the service no longer has. The current service answers and the official FAQ were followed instead |
| Izzo047/weatherly-dashboard, gunjit-web/weather-now, emilly-ksalmeida/weather-dashboard | Not checked | GitHub refused our page reader, so these were not reviewed. Nothing was taken from them |
| [OSRM](https://github.com/Project-OSRM/osrm-backend) | BSD-2-Clause | Used as a service. Run your own for real traffic (`OSRM_URL`) |

No source code was copied from any of these projects.

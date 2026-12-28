# Feature gap analysis

Updated 2026-12-28. "Done" means implemented and exercised by a test or a live call. The remaining gap is stated even
where the main part is done.

| Requested | State | Remaining gap |
|---|---|---|
| Device location with every failure case | Done | |
| Reverse geocoding, worldwide search, coordinates, disambiguation | Done | Landmarks depend on OpenStreetMap coverage |
| Recent, saved and default places, units, UTC | Done | Kept in the browser only; there are no user accounts |
| Provider-independent weather with fallback | Done | MET Norway gives no rain probability outside Northern Europe and no UV everywhere |
| Marine, flood, elevation, history | Done | |
| Ensemble, climate and seasonal data | Not built | Open-Meteo offers them. Model agreement is shown instead of ensemble spread |
| Model comparison | Done for ECMWF, GFS and ICON, with run time, resolution and disagreement | UK Met Office, Météo-France and JMA are not included |
| World map, globe, temperature, rain, clouds, wind, humidity, pressure, air | Done | Values at grid points, not a continuous colour field |
| Rain radar, satellite pictures | Done | RainViewer allows personal and educational use only, and no radar forecast exists any more |
| Flood and cyclone map layers | Done through GDACS events | No river network layer |
| Air quality: model index | Done | |
| Air quality: measuring stations | Built and tested with recorded answers | Needs an OpenAQ key. Never run against the live service |
| Indian AQI | Not calculated | The app says which standard it shows (US AQI). India's needs 24-hour station averages |
| Official warnings | Done for India | Other countries need the address of their CAP feed in `CAP_FEEDS` |
| IMD direct feed | Built | IMD must approve the server's address first. Never run against the live service |
| Disaster events | Done (GDACS) | |
| Assistant with tools and sources | Done | Answers written by a language model were tested with a stand-in only, because no key was available |
| Reference library | Done: 18 entries, keyword and optional meaning search | A small library. NDMA documents are not in it |
| Hazard models | Done: rain, heavy rain, strong wind | Outdoor, farm, trip, flood and heat are rules, not trained models: no labelled outcomes exist to train on |
| Trip weather | Done | No road closures, by design. Trains and flights use a straight line |
| Farming | Done for 8 crops | Decision support. Thresholds have not been reviewed by an agronomist |
| 8 languages, voice | Done | Translations were not checked by native speakers. Some notes from the server stay in English |
| Notifications, push, quiet hours | Done | Push was tested up to the call to the push service |
| Offline use | Done | |
| Deployment files | Done | Online on Vercel and Render, on free plans with limits |

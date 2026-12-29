# Third-party licences and terms

Checked on 2026-12-28 at the linked pages. Engineering notes, not legal advice.

**In short: the site as hosted today may only be used non-commercially**, because of Open-Meteo's free tier,
RainViewer and Vercel Hobby.

## Software added in 4.0

| Package | Licence | Used for |
|---|---|---|
| openai (Python) | Apache-2.0 | Client for every model provider |
| langgraph, langgraph-checkpoint-postgres, langchain-core | MIT | Agent graph and its state |
| psycopg 3 | LGPL-3.0 | PostgreSQL driver of the AI service. Used unmodified as a library |
| fastapi, uvicorn, pydantic, httpx | MIT / BSD-3-Clause | Services |
| xgboost, eccodes, eccodeslib | Apache-2.0 | Models, reading GRIB |
| scikit-learn, pandas, numpy | BSD-3-Clause | Training and evaluation |
| jose (npm) | MIT | Checks the identity token of the schedule |
| @fontsource-variable/figtree (npm) | OFL-1.1 | The font Figtree, served from our own site |

The libraries of 3.0 are listed in [OPEN_SOURCE_RESEARCH.md](OPEN_SOURCE_RESEARCH.md).

## Language models and hosts

| Item | Terms | Consequence |
|---|---|---|
| gpt-oss-120b, gpt-oss-20b | Apache-2.0 weights | Any use |
| [Groq](https://console.groq.com/docs/legal/services-agreement) free plan | Usage limits per organisation. [Inputs and outputs are not kept by default](https://console.groq.com/docs/your-data.md), but may be logged for up to 30 days to investigate errors or abuse | Stated on the privacy page |
| Cloudflare Workers AI, OpenAI, Ollama | Optional, off until configured | Read their terms before switching them on |

## Data

| Source | Terms | Commercial use |
|---|---|---|
| [NOAA GFS](https://registry.opendata.aws/noaa-gfs-bdp-pds/) | US government work, open data | Yes |
| [NOAA Global Hourly (ISD)](https://registry.opendata.aws/noaa-isd/) | US government data set. Reports from some countries fall under WMO Resolution 40, which can restrict **redistribution of the reports** for commercial use | The models may be used. The raw reports are not in this repository |
| NOAA GSOD | As ISD | As ISD |
| Open-Meteo | CC BY 4.0, free tier non-commercial, under 10,000 calls a day | **Only with a paid plan or an own server** |
| MET Norway | CC BY 4.0 | Yes, with credit |
| RainViewer | Personal and educational use | **No** |
| NASA GIBS, NASA POWER | Open data | Yes |
| OpenStreetMap (Nominatim, OSRM, OpenFreeMap) | ODbL, and the usage rules of the public servers | Yes with credit, on own servers for heavy use |
| NDMA SACHET | Government of India, no published terms for reuse found | Ask first |
| GDACS | Credit required | Yes |
| Vercel Hobby | Non-commercial | **No** |

## Research models

| Model | Code | Weights | Note |
|---|---|---|---|
| [Aurora](https://github.com/microsoft/aurora) | MIT | MIT (repository licence) | Microsoft asks commercial users to get in touch and says it is not for operational decisions |
| [GraphCast, GenCast, WeatherNext 2](https://github.com/google-deepmind/graphcast) | Apache-2.0 | CC BY 4.0 today | Earlier copies of the GraphCast and GenCast weights were published under CC BY-NC-SA 4.0. Check the licence that came with the file you use |
| [WeatherBench 2 archive](https://weatherbench2.readthedocs.io/) | Apache-2.0 | Data per source, ECMWF data CC BY 4.0 | Used in `research/` only |

## Open point

The code of this repository is under the [MIT licence](../LICENSE). That does not cover the data and services above.

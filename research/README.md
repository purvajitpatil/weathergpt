# Global AI weather models: a study, not a product feature

Nothing in this folder is imported by the application. No model runs here or on the servers. The study answers one
question: would Aurora, GraphCast or GenCast improve WeatherGPT enough to be worth running?

**Answer (2026-12-28): not by running them ourselves.** At 1.5 degrees they beat the best physics model on most scores, but each
needs a graphics card with 32 GB of memory or more, which has no free host, and their open versions are research models.
Weather centres now run such models themselves and publish the output, so reading their forecasts is the cheaper way to profit.

## How it was measured

- Script: `compare_global_models.py`; numbers: `results.json`. It takes about 75 seconds and needs no key.
- Data: published forecasts from the [WeatherBench 2 archive](https://weatherbench2.readthedocs.io/en/latest/data-guide.html), all on the same 1.5 degree grid.
- 48 start times spread over the year, half at 00 and half at 12 UTC, for 2020 (GraphCast, GenCast, Pangu-Weather) and 2022 (Aurora).
- Two truths. **Analysis:** each model against the analysis it starts from, the rule of WeatherBench 2 (ERA5 for GraphCast, GenCast and Pangu; the HRES analysis for Aurora and HRES).
  **Airports:** all models against the same METAR observations (about 4,400 to 5,000 airports, 43 to 70 of them in the box for India). There, each model's own average error at a station is removed, because a grid cell of 150 km cannot know the height of an airport.
- Score: RMSE, lower is better. In brackets: change against HRES. **Bold** means better than HRES with 95% confidence (bootstrap over start times).

## World, against airports

### 2020
| Temperature (K) | 1 d | 3 d | 5 d | 7 d | 10 d |
|---|---|---|---|---|---|
| HRES (ECMWF, physics) | 2.09 | 2.31 | 2.76 | 3.34 | 4.27 |
| GraphCast | 1.84 (**-12%**) | 2.05 (**-11%**) | 2.41 (**-13%**) | 3.14 (-6%) | 4.13 (-3%) |
| GenCast (ensemble mean) | 1.85 (**-12%**) | 2.07 (**-10%**) | 2.42 (**-13%**) | 2.89 (**-13%**) | 3.60 (**-16%**) |
| Pangu-Weather | 1.88 (**-10%**) | 2.13 (**-8%**) | 2.58 (**-7%**) | 3.27 (-2%) | 4.38 (+3%) |
| Persistence | 3.64 (+74%) | 4.99 (+116%) | 5.46 (+98%) | 5.82 (+74%) | 5.74 (+34%) |
| Climatology 1990-2019 | 4.17 (+99%) | 4.23 (+84%) | 4.48 (+62%) | 4.38 (+31%) | 4.21 (-1%) |

| Wind (m/s) | 1 d | 3 d | 5 d | 7 d | 10 d |
|---|---|---|---|---|---|
| HRES (ECMWF, physics) | 1.61 | 1.72 | 1.92 | 2.17 | 2.40 |
| GraphCast | 1.62 (+0%) | 1.71 (-1%) | 1.88 (**-2%**) | 2.10 (**-3%**) | 2.34 (-2%) |
| GenCast (ensemble mean) | 1.61 (-0%) | 1.69 (**-2%**) | 1.81 (**-6%**) | 1.93 (**-11%**) | 2.05 (**-15%**) |
| Pangu-Weather | 1.63 (+1%) | 1.73 (+0%) | 1.91 (-0%) | 2.14 (-1%) | 2.40 (-0%) |
| Persistence | 2.32 (+44%) | 2.52 (+46%) | 2.58 (+35%) | 2.51 (+16%) | 2.54 (+6%) |
| Climatology 1990-2019 | 2.11 (+31%) | 2.13 (+24%) | 2.12 (+10%) | 2.09 (**-4%**) | 2.11 (**-12%**) |

### 2022
| Temperature (K) | 1 d | 3 d | 5 d | 7 d | 10 d |
|---|---|---|---|---|---|
| HRES (ECMWF, physics) | 2.12 | 2.32 | 2.76 | 3.38 | 4.57 |
| Aurora | 2.03 (**-4%**) | 2.20 (**-5%**) | 2.56 (**-7%**) | 3.23 (-4%) | 4.12 (**-10%**) |
| Persistence | 3.97 (+87%) | 5.41 (+134%) | 5.57 (+102%) | 5.92 (+76%) | 6.32 (+38%) |
| Climatology 1990-2019 | 4.45 (+110%) | 4.64 (+100%) | 4.62 (+67%) | 4.53 (+34%) | 4.74 (+4%) |

| Wind (m/s) | 1 d | 3 d | 5 d | 7 d | 10 d |
|---|---|---|---|---|---|
| HRES (ECMWF, physics) | 1.60 | 1.73 | 1.90 | 2.13 | 2.40 |
| Aurora | 1.59 (-0%) | 1.70 (**-1%**) | 1.86 (**-2%**) | 2.08 (**-3%**) | 2.22 (**-7%**) |
| Persistence | 2.31 (+45%) | 2.61 (+52%) | 2.57 (+36%) | 2.55 (+20%) | 2.56 (+7%) |
| Climatology 1990-2019 | 2.11 (+32%) | 2.23 (+29%) | 2.18 (+15%) | 2.13 (-0%) | 2.19 (**-8%**) |

## India and neighbours (6 to 38 N, 66 to 100 E), against airports

### 2020
| Temperature (K) | 1 d | 3 d | 5 d | 7 d | 10 d |
|---|---|---|---|---|---|
| HRES (ECMWF, physics) | 1.75 | 1.84 | 1.94 | 2.00 | 2.38 |
| GraphCast | 1.56 (**-11%**) | 1.64 (**-10%**) | 1.77 (**-9%**) | 1.78 (**-11%**) | 1.98 (**-17%**) |
| GenCast (ensemble mean) | 1.55 (**-11%**) | 1.65 (**-10%**) | 1.76 (**-9%**) | 1.76 (**-12%**) | 2.02 (**-15%**) |
| Pangu-Weather | 1.55 (**-11%**) | 1.70 (**-8%**) | 1.81 (**-7%**) | 1.95 (-2%) | 2.27 (-5%) |
| Persistence | 1.99 (+14%) | 2.45 (+34%) | 2.64 (+36%) | 2.75 (+38%) | 3.15 (+32%) |
| Climatology 1990-2019 | 2.34 (+34%) | 2.48 (+35%) | 2.35 (+22%) | 2.29 (+14%) | 2.44 (+2%) |

| Wind (m/s) | 1 d | 3 d | 5 d | 7 d | 10 d |
|---|---|---|---|---|---|
| HRES (ECMWF, physics) | 1.45 | 1.46 | 1.48 | 1.48 | 1.52 |
| GraphCast | 1.47 (+1%) | 1.47 (+1%) | 1.49 (+1%) | 1.47 (-0%) | 1.54 (+1%) |
| GenCast (ensemble mean) | 1.44 (-1%) | 1.42 (**-2%**) | 1.46 (-1%) | 1.44 (**-3%**) | 1.45 (**-5%**) |
| Pangu-Weather | 1.47 (+2%) | 1.47 (+1%) | 1.50 (+2%) | 1.50 (+1%) | 1.57 (+3%) |
| Persistence | 1.53 (+5%) | 1.62 (+11%) | 1.65 (+12%) | 1.67 (+13%) | 1.65 (+8%) |
| Climatology 1990-2019 | 1.49 (+3%) | 1.49 (+2%) | 1.50 (+2%) | 1.50 (+1%) | 1.48 (**-3%**) |

### 2022
| Temperature (K) | 1 d | 3 d | 5 d | 7 d | 10 d |
|---|---|---|---|---|---|
| HRES (ECMWF, physics) | 1.58 | 1.71 | 1.76 | 1.99 | 2.12 |
| Aurora | 1.51 (**-5%**) | 1.57 (**-8%**) | 1.58 (**-11%**) | 1.81 (**-9%**) | 2.02 (-5%) |
| Persistence | 1.81 (+15%) | 2.29 (+34%) | 2.42 (+37%) | 2.75 (+38%) | 2.83 (+34%) |
| Climatology 1990-2019 | 2.21 (+40%) | 2.30 (+35%) | 2.20 (+25%) | 2.30 (+15%) | 2.23 (+5%) |

| Wind (m/s) | 1 d | 3 d | 5 d | 7 d | 10 d |
|---|---|---|---|---|---|
| HRES (ECMWF, physics) | 1.55 | 1.92 | 1.59 | 1.99 | 1.55 |
| Aurora | 1.57 (+1%) | 1.81 (-6%) | 1.65 (+4%) | 2.05 (+3%) | 1.51 (-2%) |
| Persistence | 1.59 (+3%) | 2.18 (+14%) | 1.92 (+21%) | 2.20 (+11%) | 1.69 (+9%) |
| Climatology 1990-2019 | 1.67 (+8%) | 2.10 (+9%) | 1.77 (+11%) | 2.06 (+4%) | 1.46 (**-6%**) |

## World, against the analysis

### 2020
| Temperature (K) | 1 d | 3 d | 5 d | 7 d | 10 d |
|---|---|---|---|---|---|
| HRES (ECMWF, physics) | 0.51 | 0.88 | 1.32 | 1.85 | 2.55 |
| GraphCast | 0.51 (-0%) | 0.83 (**-5%**) | 1.26 (**-4%**) | 1.79 (-3%) | 2.55 (+0%) |
| GenCast (ensemble mean) | 0.49 (**-4%**) | 0.81 (**-7%**) | 1.19 (**-10%**) | 1.56 (**-16%**) | 2.03 (**-20%**) |
| Pangu-Weather | 0.57 (+11%) | 0.93 (+6%) | 1.41 (+7%) | 1.97 (+6%) | 2.71 (+6%) |
| Persistence | 1.89 (+268%) | 2.78 (+217%) | 3.10 (+136%) | 3.24 (+75%) | 3.33 (+31%) |
| Climatology 1990-2019 | 2.56 (+400%) | 2.55 (+192%) | 2.57 (+95%) | 2.55 (+38%) | 2.56 (+0%) |

| Wind (m/s) | 1 d | 3 d | 5 d | 7 d | 10 d |
|---|---|---|---|---|---|
| HRES (ECMWF, physics) | 0.70 | 1.29 | 1.92 | 2.48 | 2.98 |
| GraphCast | 0.61 (**-13%**) | 1.15 (**-11%**) | 1.75 (**-9%**) | 2.29 (**-8%**) | 2.84 (**-4%**) |
| GenCast (ensemble mean) | 0.57 (**-19%**) | 1.05 (**-18%**) | 1.52 (**-21%**) | 1.88 (**-24%**) | 2.20 (**-26%**) |
| Pangu-Weather | 0.65 (**-7%**) | 1.18 (**-8%**) | 1.81 (**-5%**) | 2.36 (**-5%**) | 2.92 (**-2%**) |
| Persistence | 2.75 (+291%) | 3.31 (+158%) | 3.39 (+77%) | 3.40 (+37%) | 3.41 (+14%) |
| Climatology 1990-2019 | 2.45 (+248%) | 2.46 (+91%) | 2.46 (+28%) | 2.44 (-2%) | 2.44 (**-18%**) |

### 2022
| Temperature (K) | 1 d | 3 d | 5 d | 7 d | 10 d |
|---|---|---|---|---|---|
| HRES (ECMWF, physics) | 0.55 | 0.91 | 1.34 | 1.91 | 2.54 |
| Aurora | 0.48 (**-12%**) | 0.78 (**-14%**) | 1.16 (**-13%**) | 1.63 (**-15%**) | 2.23 (**-12%**) |
| Persistence | 1.95 (+258%) | 2.82 (+210%) | 3.07 (+129%) | 3.27 (+71%) | 3.42 (+35%) |
| Climatology 1990-2019 | 2.54 (+366%) | 2.54 (+179%) | 2.54 (+89%) | 2.53 (+33%) | 2.53 (-0%) |

| Wind (m/s) | 1 d | 3 d | 5 d | 7 d | 10 d |
|---|---|---|---|---|---|
| HRES (ECMWF, physics) | 0.68 | 1.26 | 1.91 | 2.49 | 3.02 |
| Aurora | 0.62 (**-9%**) | 1.10 (**-12%**) | 1.76 (**-8%**) | 2.47 (-1%) | 3.16 (+5%) |
| Persistence | 2.76 (+307%) | 3.33 (+164%) | 3.39 (+78%) | 3.39 (+36%) | 3.43 (+13%) |
| Climatology 1990-2019 | 2.47 (+264%) | 2.47 (+96%) | 2.46 (+29%) | 2.45 (-1%) | 2.48 (**-18%**) |

## What the numbers say

- Temperature: GraphCast, GenCast and Aurora have smaller errors than HRES at airports for the first five days, in the world and in India.
- Wind at airports: almost no difference in the first days. The large gain against the analysis is partly smoothness. A smooth forecast scores a lower RMSE without being more useful, above all an ensemble mean such as GenCast's.
- At 10 days most models are no better than the average of past years. Only the ensemble mean stays clearly ahead for temperature.
- India against the analysis is mixed: at one day GraphCast, GenCast and Pangu are worse than HRES for temperature there, while they are better against airports. The two truths differ, so neither alone settles it.

## The models

| | GraphCast / GenCast (Google DeepMind) | Aurora (Microsoft) | WeatherBench-X (Google) |
|---|---|---|---|
| What | Graph network, one forecast / diffusion model, ensemble | Foundation model, 0.25 degree, 6 hour steps | Software to score forecasts, not a model |
| Code licence | Apache 2.0 | MIT | Apache 2.0 |
| Weights | CC BY 4.0 in the repository today. Older copies were CC BY-NC-SA 4.0: check the file you use | MIT. Microsoft asks commercial users to get in touch | none |
| Input | Two states of ERA5 or HRES six (GenCast twelve) hours apart: surface fields and 13 or 37 pressure levels | Two states six hours apart: 4 surface fields, 5 fields on 13 levels, 3 fixed fields | Forecast and truth |
| Hardware | The repository recommends TPUs. Its full-size models "require H100 for sufficient VRAM"; small versions run on one device | About 40 GB of GPU memory, about 32 GB for Aurora 1.5 | A normal computer |
| Limits | No warranty; ensemble or mean, no local storms at 25 km | "Should not be treated as an operational weather service" | |

Sources, read on 2026-12-28: [GraphCast repository](https://github.com/google-deepmind/graphcast), [Aurora repository](https://github.com/microsoft/aurora) and its [usage guide](https://github.com/microsoft/aurora/blob/main/docs/usage.md), [WeatherBench-X](https://github.com/google-research/weatherbenchX).

## Running one, if there is ever a graphics card

Not done here, because this environment and the free hosts have none. Speed and cost per forecast were therefore **not measured**.
Each model belongs in its own container without access to the application's keys or database, started by hand:

1. Get two analysis states (ERA5 from Copernicus, or HRES open data from ECMWF, CC BY 4.0).
2. Put them on the 0.25 degree grid with the levels, names and units that the model expects. Aurora wants latitude from north to south and an even number of rows (720).
3. Run the model, write the wanted fields to a file, and score it with this script or WeatherBench-X before anyone sees it.

It could go live only after it beats, on unseen stations, what WeatherGPT has now: GFS with the station corrections of `ml/`.

## Limits of this study

One grid of 150 km, 48 start times per year, two variables. Rain is left out because the archive has no Aurora rain and airport rain amounts are patchy.
2020 and 2022 are different years, so Aurora must not be ranked against GraphCast or GenCast from these tables. Newer versions of all models exist.

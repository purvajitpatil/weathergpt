# The trained models

Six models, version `2026.12.1`. All numbers below are for **stations and months that the model never saw** (January to
August 2025). Brackets hold 95% confidence intervals.

## Rain, heavy rain and strong wind

Each gives the chance of an event within 24 hours, for a window 6 to 60 hours ahead. XGBoost with Platt calibration.

| | Rain | Heavy rain | Strong wind |
|---|---|---|---|
| Event | 1 mm or more | 64.5 mm or more in the Indian region, 50 mm elsewhere | 10-minute mean wind of 39 km/h or more |
| Cases / events | 47,853 / 11,964 | 47,853 / 409 | 53,407 / 4,131 |
| **Skill against the corrected GFS forecast** | **+0.072** [0.051, 0.090] | **+0.022** [0.010, 0.035] | **+0.073** [0.057, 0.091] |
| Same, on 2022 | +0.112 [0.098, 0.126] | +0.027 [0.015, 0.039] | +0.104 [0.085, 0.125] |
| Skill against local climatology | +0.281 [0.260, 0.305] | +0.058 [0.027, 0.088] | +0.066 [0.035, 0.097] |
| Brier score | 0.1085 | 0.0080 | 0.0483 |
| ROC AUC | 0.901 | 0.926 | 0.892 |
| PR AUC | 0.743 | 0.151 | 0.569 |
| Precision / recall at the threshold | 0.63 / 0.77 | 0.16 / 0.28 | 0.54 / 0.53 |

Skill is the improvement of the Brier score: 0 is no better, 1 is perfect. "Corrected GFS" is the forecast itself, calibrated
on the same training data, which is a much harder rival than the raw forecast. Accuracy is not reported because an always-dry
forecast would score 99% for heavy rain.

**Read heavy rain with care.** The gain is real but small. Five of six alarms at the threshold are false and seven of ten
events are missed. For strong wind, climatology alone ranks places slightly better (AUC 0.898); the model wins on the
probabilities themselves.

## Temperature

| Mean absolute error | °C |
|---|---|
| **Corrected by the model** | **1.77** |
| GFS moved to the height of the place | 2.01 |
| GFS as published | 2.19 |
| Persistence | 2.39 |

12.1% lower than GFS at the right height [11.5, 12.7].

## Confidence

The size of the error to expect, and an interval meant to hold the measured temperature four times out of five. It held
80.6%. Its interval score is 8.80 against 9.17 for one fixed width. The error was 1.19 °C in the fifth it called most certain
and 2.55 °C in the least certain. This is the only thing the app calls model confidence.

## Anomaly

Flags a day whose mean temperature lies outside the range of 98% of days at the nearest station at that time of year. It
flagged 3.0% of unseen days and found a shift of 10 °C in 77 to 83% of cases. An isolation forest found 6 to 12% and was
rejected. With a forecast as input 4.7% are flagged.

## The gate

A model becomes active only if it beats the corrected forecast **and** climatology with a 95% interval above zero, at unseen
places in unseen months, and again on 2022. All six passed. A failed model answers "unavailable" with the reason.

## What to know

- **The 2025 test set was looked at several times** while the method was developed, so its numbers may be a little too good.
  2022 was kept aside: no choice was made on it.
- Trained on the 18 UTC run. A sample of 06 UTC runs was checked as well.
- Airports and towns dominate the stations. High mountains, small islands and the poles are the least certain.
- January to August does not cover October to December.
- A probability from a model is not an official warning, and the app labels it "model estimate".
- The heat, travel, outdoor and farm assessments are rules with stated limits. There are no outcomes to train them on.

Every number, by region, season and reliability bin, is in `ml/registry/<model>/<version>/card.json` and at
`GET /api/v1/ml/models`. The 3.0 models are described in [ML.md](ML.md).

## Train again

```bash
cd ml
python train40.py --data /data/set --other-runs /data/set06 --confirm /data/set2022 --version 2027.1.1
python train_anomaly.py --climatology /data/climate --data /data/set --version 2027.1.1
```

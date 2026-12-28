# Hazard models of version 3.0

Replaced in 4.0 by [forecast-based models](ML_MODEL_EVALUATION.md) and still served for comparison.

Three separate XGBoost classifiers with Platt calibration. The full record, with confusion matrices and calibration
tables, is `ml/hazards/model_card.json`; the service returns it at `GET /model-card`.

| | |
|---|---|
| Version | `hazard-global-20261228` |
| Inputs | Temperature, humidity, dew point and its distance to temperature, wind, sea-level pressure, cloud, latitude, time of day, season |
| Data | NASA POWER hourly (MERRA-2 reanalysis), 40 cities on six continents |
| Training / calibration / test | 2024-01 to 2025-06 / 2025-07 to 2025-08 / 2025-09 to 2025-12, with 24-hour gaps |
| Place check | Five folds by city, so every city is judged by a model that never saw it |
| Outside check (rain) | Open-Meteo archive for Indian cities that are not in the training set |

## Results

Skill is the Brier score compared with always giving the average rate. 0 means no better, 1 is perfect.

| Model | Test | How often it happens | ROC AUC | PR AUC | Brier | Skill | Precision | Recall |
|---|---|---|---|---|---|---|---|---|
| Rain of 1 mm or more in 6 h | Later months | 19.5% | 0.910 | 0.707 | 0.092 | 0.41 | 0.62 | 0.71 |
| | Unseen cities | 19.5% | 0.851 | 0.514 | 0.119 | 0.24 | 0.52 | 0.61 |
| | Outside data, India | 15.8% | 0.871 | 0.531 | 0.100 | 0.25 | 0.49 | 0.59 |
| Rain of 20 mm or more in 24 h | Later months | 4.0% | 0.886 | 0.269 | 0.033 | 0.14 | 0.29 | 0.37 |
| | Unseen cities | 4.0% | 0.801 | 0.139 | 0.038 | **0.02** | 0.17 | 0.21 |
| Hourly wind of 39 km/h or more in 24 h | Later months | 3.4% | 0.923 | 0.502 | 0.023 | 0.29 | 0.46 | 0.47 |
| | Unseen cities | 3.4% | 0.826 | 0.376 | 0.026 | 0.21 | 0.57 | 0.29 |

In a city it has not seen, the heavy rain model is no better than the average rate. Its number is therefore withheld and
the answer says why.

## Limits

- The models see only the weather now, not a forecast. The forecast's own rain probability is normally the better guide.
- Reanalysis smooths local extremes, so cloudbursts and gusts are under-represented.
- They were trained on reanalysis and are used with forecast model values, which is a small mismatch.
- Mountains, coasts and small islands far from the 40 cities are the least certain.
- A score is not an official warning and is never shown as a weather probability from a weather service.

Outdoor, farm, trip, flood and heat advice are rules with stated thresholds. No labelled outcomes were available to
train models for them.

## Use

```bash
pip install -r ml/requirements.txt && cd ml && python serve.py       # port 8001
pip install -r ml/requirements-train.txt
npm run fetch:training-data && npm run train && npm run test:ml     # downloads from NASA, then trains and checks
```

Set `ML_INFERENCE_URL` on the application. Without it, the risk view uses rules alone and says so.

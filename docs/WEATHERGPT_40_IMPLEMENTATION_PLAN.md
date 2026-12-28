# WeatherGPT 4.0: implementation plan

Every phase ends with passing tests. Results are in [IMPLEMENTATION_REPORT.md](IMPLEMENTATION_REPORT.md).

| Phase | Work | Done when |
|---|---|---|
| 1 Audit | Baseline, architecture, licences | These documents exist |
| 2 Interface | Design tokens, nine main pages, states | Browser tests on phone, tablet and desktop |
| 3 Language model | Provider layer on the OpenAI SDK, tool calls, streaming, limits, tokens | A real model answers with tool data |
| 4 Graph | LangGraph with PostgreSQL checkpoints | A stopped run continues |
| 5 Weather agent | 22 tools and the evidence check | Answers contain only retrieved numbers |
| 6 Monitoring | Tasks, approvals, worker, schedule, notices | A task fires without a browser and only once |
| 7 Data | GFS forecasts paired with station observations | Quality report, leakage tests |
| 8 Models | Rain, heavy rain, temperature, wind, uncertainty, anomaly | Compared with the forecast, climatology and 3.0 |
| 9 Inference | Registry, API, dashboard and assistant | Only models that beat their baselines are active |
| 10 Specialists | Travel plan, farming, air, reference library, research module | Each has a test |
| 11 Checks | Security review, regression, reliability | All suites pass |
| 12 Release | Deployment and report | The public address is checked |

## Rollback

Database changes only add tables. The website and the server go back by starting the previous deployment. `AI_SERVICE_URL`
and `ML_INFERENCE_URL` can be emptied to switch either part off. A model goes back with one command (MODEL_REGISTRY.md).

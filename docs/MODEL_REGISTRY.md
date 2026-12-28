# Model registry

`ml/registry/` holds every trained model, in the repository and in the image. It does not depend on a container's disk.

```
registry/registry.json                  the active version of each model, and every change with its reason
registry/<model>/<version>/card.json    data, periods, inputs, settings, metrics, baselines, gate, checksums
registry/<model>/<version>/model.ubj    the model
```

A version is never changed after it was written. The service checks the checksums when it loads a model and refuses a file
that does not match.

```bash
cd ml
python registry.py list
python registry.py verify
python registry.py activate rain 2027.1.1 --reason "Better on 2026 data"
python registry.py rollback rain --reason "Too many false alarms in May"
python registry.py withdraw rain --reason "Under review"
```

`activate` refuses a version that did not pass its gate. A withdrawn model answers "unavailable". Commit the changed
`registry.json` and deploy; going back is the same step.

## Service

| Endpoint of `ml/` | |
|---|---|
| `POST /v1/predict` | Predictions for one place from the newest GFS run |
| `GET /v1/models`, `/v1/models/{name}`, `/v1/models/{name@version}` | Cards |
| `GET /health` | Loaded versions, forecast run, share of inputs outside the training range |

The backend offers the same under `/api/v1/ml/`. Calls need `ML_API_KEY`. Training never runs inside a request.

| Setting | Default | |
|---|---|---|
| `MODEL_REGISTRY` | `ml/registry` | Another folder |
| `GFS_DIR` | Temporary folder | Where the forecast run is kept |
| `GFS_PRELOAD` | `true` | Load the run at start |
| `SERVE_V3` | `true` | Also serve the 3.0 models |

The newest run is fetched at start and shared by all requests; it took about 6 seconds here. Memory peaked at about 340 MB,
within the 512 MB of the free host.

# Model service. The registered models and the version 3.0 models are part of the image.
FROM python:3.13-slim
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY service.py inference.py registry.py forecast_store.py features40.py gfs.py train_shared.py serve.py features.py ./
COPY registry ./registry
COPY hazards ./hazards
RUN useradd --system app && mkdir /data && chown app /data
USER app
ENV GFS_DIR=/data
EXPOSE 8001
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD python -c "import os, urllib.request; urllib.request.urlopen('http://127.0.0.1:' + os.environ.get('PORT', '8001') + '/health', timeout=4)"
# Hosts such as Render choose the port themselves.
CMD ["sh", "-c", "exec uvicorn service:app --host 0.0.0.0 --port ${PORT:-8001}"]

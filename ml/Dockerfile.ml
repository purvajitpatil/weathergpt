# Hazard probabilities. The trained models in hazards/ are part of the image.
FROM python:3.13-slim
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY serve.py features.py ./
COPY hazards ./hazards
RUN useradd --system app
USER app
EXPOSE 8001
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD python -c "import urllib.request; urllib.request.urlopen('http://localhost:8001/health', timeout=4)"
CMD ["uvicorn", "serve:app", "--host", "0.0.0.0", "--port", "8001"]

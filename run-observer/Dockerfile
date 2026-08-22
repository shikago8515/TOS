FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1

RUN groupadd --system observer && useradd --system --gid observer --home /app observer
RUN mkdir -p /var/lib/run-observer && chown observer:observer /var/lib/run-observer
WORKDIR /app

COPY requirements.txt ./requirements.txt
RUN pip install --no-cache-dir --requirement requirements.txt

COPY app ./app
COPY agent_runtime ./agent_runtime
COPY migrations ./migrations
COPY contracts ./contracts

USER observer
EXPOSE 8090

HEALTHCHECK --interval=20s --timeout=3s --start-period=15s --retries=3 \
  CMD python -c "import json,urllib.request; data=json.load(urllib.request.urlopen('http://127.0.0.1:8090/healthz', timeout=2)); raise SystemExit(0 if data.get('ready') else 1)"

CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8090", "--workers", "1", "--proxy-headers", "--forwarded-allow-ips=*"]

# Build the React + Material UI dashboard; only the static bundle ships in the image.
FROM node:22-alpine AS ui
WORKDIR /ui
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY frontend/index.html frontend/vite.config.js ./
COPY frontend/src ./src
RUN npm run build

FROM python:3.12-slim

ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1 PIP_NO_CACHE_DIR=1 PIP_DISABLE_PIP_VERSION_CHECK=1
WORKDIR /app

COPY requirements.txt .
RUN pip install -r requirements.txt
# Microsoft Presidio finds personal data with a spaCy model baked into the image, so
# nothing is downloaded at run time. Use --build-arg SPACY_MODEL=en_core_web_lg for
# better name/place detection (~400 MB more image, ~500 MB more RAM).
ARG SPACY_MODEL=en_core_web_sm
ENV HQ_SPACY_MODEL=${SPACY_MODEL}
RUN python -m spacy download ${SPACY_MODEL}  && python -c "import spacy,sys; spacy.load(sys.argv[1])" ${SPACY_MODEL}

COPY app.py db.py engine.py alerts.py tools.py workflow.py mcp_client.py privacy.py pii.py providers.py catalog.py rag.py rag_bench.py ./
COPY --from=ui /ui/dist ./static

RUN useradd --system --uid 10001 hq && mkdir -p /data /workspace && chown hq /data /workspace
USER hq

ENV HQ_DB=/data/hq.db HQ_WORKDIR=/workspace
VOLUME ["/data"]
EXPOSE 8000

HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
  CMD python -c "import urllib.request;urllib.request.urlopen('http://127.0.0.1:8000/healthz',timeout=2)"

CMD ["uvicorn", "app:app", "--host", "0.0.0.0", "--port", "8000", "--no-access-log"]

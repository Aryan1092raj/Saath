# Saath: one image that builds the React client and serves it from FastAPI.
# Build:  docker build -t saath .
# Run:    docker run -p 8000:8000 --env-file .env saath
# Or:     docker compose up --build   (serves on http://localhost:8030)
# Hosting files (Azure, Cloudflare, Render, Fly, a VPS): deploy/

# ---------- stage 1: build the client ----------
FROM node:22-slim AS client
WORKDIR /app/client
COPY client/package.json client/package-lock.json client/.npmrc ./
RUN npm ci --no-audit --no-fund
COPY client/ ./
# Optional: the site's public https address, for link previews and sitemap.xml
# (docker build --build-arg VITE_SITE_URL=https://... ; see client/vite.config.ts).
ARG VITE_SITE_URL=
ENV VITE_SITE_URL=${VITE_SITE_URL}
RUN npm run build

# ---------- stage 2: API + static files ----------
FROM python:3.12-slim
# Shown by /api/health and /api/ready, e.g. docker build --build-arg SAATH_VERSION=$(git rev-parse --short HEAD)
ARG SAATH_VERSION=
ENV SAATH_VERSION=$SAATH_VERSION \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    SAATH_DB_PATH=/app/data/saath.db \
    SAATH_AUDIO_DIR=/app/data/audio

WORKDIR /app/backend
COPY backend/requirements.txt ./
# pytest is only for the test suite; leave it out of the runtime image.
RUN grep -viE '^pytest' requirements.txt > /tmp/requirements.txt \
    && pip install -r /tmp/requirements.txt \
    && rm /tmp/requirements.txt

COPY backend/ ./
# main.py serves ../../client/dist relative to backend/app, i.e. /app/client/dist
COPY --from=client /app/client/dist /app/client/dist
# Optional demo data at start (SAATH_SEED_DEMO=1), the env check, backup/restore, and the entrypoint.
COPY scripts/seed_demo.py scripts/check_env.py scripts/backup_db.py scripts/restore_db.py /app/scripts/
COPY deploy/entrypoint.sh /app/entrypoint.sh

# The app runs as an unprivileged user (uid 10001). The entrypoint starts as root only
# to take ownership of /app/data (hosted volumes mount it owned by root), then drops to
# that user before seeding or starting uvicorn. Code stays root-owned and read-only.
RUN useradd --create-home --uid 10001 --user-group saath \
    && chmod 0755 /app/entrypoint.sh \
    && mkdir -p /app/data/audio \
    && chown -R saath:saath /app/data

EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
    CMD python -c "import os,urllib.request; urllib.request.urlopen('http://127.0.0.1:%s/api/health' % os.environ.get('PORT','8000'), timeout=4)" || exit 1

ENTRYPOINT ["/app/entrypoint.sh"]
# Shell form so $PORT (set by Render, Railway, Fly) is expanded; exec keeps signals working.
# The app writes its own access log (no query strings), so uvicorn's is off.
CMD ["sh", "-c", "exec uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8000} --proxy-headers --forwarded-allow-ips='*' --no-access-log"]

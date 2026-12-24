FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    BECOMING_RELEASES_DIR=/data/releases

WORKDIR /app

COPY pyproject.toml ./
COPY becoming ./becoming
COPY server ./server

RUN pip install --no-cache-dir --upgrade pip \
    && pip install --no-cache-dir -e . \
    && useradd --create-home --shell /usr/sbin/nologin becoming \
    && mkdir -p /data/releases \
    && chown -R becoming:becoming /app /data

USER becoming
VOLUME ["/data/releases"]
EXPOSE 8000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/health', timeout=3)"

CMD ["uvicorn", "server.app:app", "--host", "0.0.0.0", "--port", "8000", "--proxy-headers", "--forwarded-allow-ips=*"]

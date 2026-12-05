FROM python:3.12-alpine@sha256:c5ba3deef00c7758561a0f03c26f44f10589263d40e732b8748e0d1f38f6dd89
WORKDIR /app
COPY app.py /app/app.py
STOPSIGNAL SIGTERM
HEALTHCHECK --interval=2s --timeout=2s CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8080/')"
CMD ["python", "/app/app.py"]

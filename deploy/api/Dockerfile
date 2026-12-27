# Build context: the repository root. The API, the job runner and (later) the mail sender.
FROM public.ecr.aws/docker/library/python:3.12-slim-bookworm@sha256:632b142d1919e68b62ff253ce73cec78dc0ea7ae7809f096f50e36311ac3d0b2
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
# The API finds the repository root from its own path, so the image keeps the same layout.
WORKDIR /app/apps/backend
COPY apps/backend/pyproject.toml apps/backend/requirements.lock ./
# Only what the app needs to run, at the versions CI tests (the lock also lists the test tools).
RUN python -c "import tomllib; print('\n'.join(tomllib.load(open('pyproject.toml', 'rb'))['project']['dependencies']))" > /tmp/dependencies \
 && pip install --no-cache-dir --disable-pip-version-check -r /tmp/dependencies -c requirements.lock \
 && rm /tmp/dependencies
COPY apps/backend/src src
RUN python -m compileall -q src \
 && groupadd --gid 10001 zentra \
 && useradd --uid 10001 --gid 10001 --no-create-home --home-dir /tmp zentra \
 && install -d -o 10001 -g 10001 -m 0700 /var/lib/zentra/jobs
ARG VERSION=""
ENV PYTHONPATH=/app/apps/backend/src POLICYDESK_APP_VERSION=$VERSION
USER 10001:10001
# Proxy headers are read by the app, and only from the web container. No access log: addresses can
# carry one-time tokens, and the app logs refused and failed requests itself.
CMD ["python", "-m", "uvicorn", "policydesk_api.main:app", "--host", "0.0.0.0", "--port", "8000", "--no-proxy-headers", "--no-access-log"]

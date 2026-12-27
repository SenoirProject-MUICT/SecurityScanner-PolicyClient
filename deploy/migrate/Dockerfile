# Build context: the repository root. Applies the migrations of this release, then exits.
FROM public.ecr.aws/docker/library/debian:bookworm-slim@sha256:8fc23199a66929a35c183c2592c022cd5a99f07fd512fc0e1b9cee4b7329fe2c
# The version the tests use (apps/backend/package.json), checked against the release's checksums.
ARG CLI_VERSION=3.5.0
ARG TARGETARCH
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl postgresql-client \
 && case "$TARGETARCH" in \
      amd64) sum=bde26c74b368a8f564e931fd2094c1549405ed62e047e42238eb8e38a9fa869c ;; \
      arm64) sum=d2f9dff3c7f26f90f886df4ea5d9c3db49a9695a4df9a43c3582542c8c5187b8 ;; \
      *) echo "Unsupported processor: $TARGETARCH" >&2; exit 1 ;; \
    esac \
 && curl -fsSL -o /tmp/cli.tar.gz "https://github.com/supabase/cli/releases/download/v${CLI_VERSION}/supabase_${CLI_VERSION}_linux_${TARGETARCH}.tar.gz" \
 && echo "$sum  /tmp/cli.tar.gz" | sha256sum -c - \
 && tar -xzf /tmp/cli.tar.gz -C /usr/local/bin \
 && rm /tmp/cli.tar.gz \
 && apt-get purge -y --auto-remove curl \
 && rm -rf /var/lib/apt/lists/*
COPY apps/backend/supabase/config.toml /srv/supabase/config.toml
COPY apps/backend/supabase/migrations /srv/supabase/migrations
COPY deploy/migrate/migrate.sh /usr/local/bin/zentra-migrate
COPY deploy/licenses/supabase-cli.txt /usr/share/licenses/supabase-cli/
USER 10001:10001
CMD ["bash", "/usr/local/bin/zentra-migrate"]

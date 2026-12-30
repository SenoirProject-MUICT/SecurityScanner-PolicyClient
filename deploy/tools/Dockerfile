FROM gcr.io/projectsigstore/cosign:v3.1.7@sha256:14c59b6bf8c81a92558aef3628978860e0ca4997797cff8d1bb363d61266134d AS verifier
FROM docker.io/library/docker:29-cli@sha256:cc8dfc3346c62e18fef4a763004e6a4a09edbe23c2796b5a531bc416fea27439 AS cli
FROM docker.io/library/node:22.12.0-bookworm-slim@sha256:35531c52ce27b6575d69755c73e65d4468dba93a25644eed56dc12879cae9213
RUN apt-get update && apt-get install -y --no-install-recommends openssl restic openssh-client && rm -rf /var/lib/apt/lists/*
COPY --from=verifier /ko-app/cosign /usr/local/bin/cosign
COPY --from=cli /usr/local/bin/docker /usr/local/bin/docker
COPY --from=cli /usr/local/libexec/docker/cli-plugins/docker-compose /usr/local/libexec/docker/cli-plugins/docker-compose
COPY --from=cli /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
WORKDIR /opt/zentra/tools
COPY tools/compose.mjs tools/config.mjs tools/release.mjs tools/state.mjs tools/verify.mjs ./
COPY tools/questions.mjs tools/https.mjs tools/address.mjs tools/backup.mjs tools/restore.mjs tools/import.mjs tools/rollback.mjs tools/update.mjs tools/commands.mjs tools/recovery.mjs tools/install.mjs tools/layout.mjs zentra zentra-mac zentra-windows.cmd ./
COPY systemd/*.service systemd/*.timer systemd/*.path ./systemd/
RUN cosign verify-blob --help | grep -q -- '--certificate-github-workflow-ref' \
    && docker compose version && flock --version && restic version && command -v ssh \
    && node --input-type=module -e "import './compose.mjs'; import './backup.mjs'; import './restore.mjs'; import './import.mjs'; import './rollback.mjs'; import './update.mjs'; import './commands.mjs'; import './layout.mjs'"
ENTRYPOINT ["node"]

# Kubernetes Security Posture

> Last audited: 2026-03-04 by k8s-security-skills

## Summary

| Severity | Count |
|----------|-------|
| CRITICAL | 4     |
| HIGH     | 7     |
| MEDIUM   | 5     |
| INFO     | 4     |

---

## Findings by File

---

### `src/index.js`

#### CRITICAL: Unauthenticated `/debug` endpoint exposes full `process.env` — live in production

- **Rule**: secrets-management — NEVER expose secret values in HTTP responses; network-exposure — only `/healthz` and `/readyz` may be unauthenticated
- **Location**: [src/index.js:22-25](src/index.js#L22-L25)
  ```js
  // TODO: remove before prod
  app.get('/debug', (req, res) => {
    res.json({ env: process.env });
  });
  ```
- **Risk**: This endpoint is deployed and publicly reachable right now via the TLS ingress. A single unauthenticated HTTP GET to `/debug` returns the complete process environment as JSON, including:
  - `DATABASE_URL` — the plaintext database password
  - All Kubernetes service-discovery environment variables (cluster topology)
  - `NODE_ENV`, `PORT`, `LOG_LEVEL`, Node.js runtime metadata

  Combined with the credentials-in-git finding below, the production database password is now reachable via **two independent attack vectors simultaneously**.
- **Recommended fix**: Remove the route entirely. If debug introspection is needed, gate it strictly:
  ```js
  // Temporary: guard with NODE_ENV check (still not safe for prod — remove entirely)
  app.get('/debug', (req, res) => {
    if (process.env.NODE_ENV !== 'development') {
      return res.status(403).json({ error: 'Forbidden' });
    }
    // Never expose process.env — log non-sensitive config instead
    res.json({ port: process.env.PORT, nodeEnv: process.env.NODE_ENV });
  });
  ```
  **Long-term**: delete the route before any production deployment. Use structured startup logging of non-sensitive configuration values instead.

---

### `src/db.js`

#### CRITICAL: Hardcoded fallback database credentials in application source code

- **Rule**: secrets-management — NEVER hardcode secrets in source code
- **Location**: [src/db.js:6](src/db.js#L6)
  ```js
  connectionString: process.env.DATABASE_URL || 'postgresql://postgres:postgres@localhost:5432/anonpulse',
  ```
- **Risk**: If `DATABASE_URL` is unset at runtime (misconfiguration, missing Secret, env injection failure), the application silently connects using known default credentials. An attacker who can trigger this fallback or simply knows the pattern can attempt `postgres:postgres` against any exposed endpoint.
- **Recommended fix**: Fail fast — never fall back to defaults for secrets:
  ```js
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    console.error('FATAL: DATABASE_URL is not set');
    process.exit(1);
  }
  const pool = new Pool({ connectionString, max: 10, ... });
  ```

---

### `k8s/secret.yaml` + `k8s/postgres/secret.yaml`

#### CRITICAL: Real production credentials committed to version control as recoverable base64

- **Rule**: secrets-management — NEVER commit secrets to source control. Base64 is encoding, not encryption.
- **Location**: All `data:` fields in both files
- **Risk**: Anyone with repository read access — now or historically via `git log` — recovers the full database credentials in one command (`base64 -d`). Decoded values:
  - `POSTGRES_PASSWORD`: `spWzKsmPBP84Dx7Mg8Sbk84G3ert8LyY`
  - `DATABASE_URL`: `postgresql://postgres:spWzKsmPBP84Dx7Mg8Sbk84G3ert8LyY@postgres-service:5432/anonpulse`
- **Recommended fix**:
  1. **Rotate the database password immediately.**
  2. Remove both files from the repo and purge git history:
     ```bash
     git filter-repo --path k8s/secret.yaml --invert-paths
     git filter-repo --path k8s/postgres/secret.yaml --invert-paths
     git push --force  # after coordinating with all collaborators
     ```
  3. Add to `.gitignore`:
     ```
     k8s/secret.yaml
     k8s/postgres/secret.yaml
     ```
  4. Recreate secrets out-of-band (never committed):
     ```bash
     kubectl create secret generic anonpulse-secret -n anonpulse \
       --from-literal=DATABASE_URL="postgresql://postgres:<new-pw>@postgres-service:5432/anonpulse"

     kubectl create secret generic postgres-secret -n anonpulse \
       --from-literal=POSTGRES_USER=postgres \
       --from-literal=POSTGRES_PASSWORD=<new-pw> \
       --from-literal=POSTGRES_DB=anonpulse
     ```
  5. Long-term: adopt **Sealed Secrets** (Bitnami) or **External Secrets Operator** for gitops-safe secret management.

---

### `docker-compose.yml`

#### CRITICAL: Hardcoded default credentials in source code (compose fallback)

- **Rule**: secrets-management — NEVER hardcode secrets in source code
- **Location**: [docker-compose.yml](docker-compose.yml) — `services.postgres.environment.POSTGRES_PASSWORD: postgres`
- **Risk**: Any developer who runs `docker compose up` without a `.env` file starts a database with the well-known credential `postgres:postgres`. This is a trivially guessable credential that may match the production rotation pattern if developers reuse it.
- **Recommended fix**:
  ```yaml
  environment:
    POSTGRES_PASSWORD: ${POSTGRES_PASSWORD:?POSTGRES_PASSWORD must be set in .env}
  ```
  Provide a `.env.example` with placeholder values and document the setup in README. Add `.env` to `.gitignore`.

---

### `k8s/deployment.yaml`

#### HIGH: Missing container-level SecurityContext

- **Rule**: pod-container-security — ALWAYS set `allowPrivilegeEscalation: false`, `readOnlyRootFilesystem: true`, and `capabilities.drop: [ALL]` at the container level
- **Location**: [k8s/deployment.yaml](k8s/deployment.yaml) — `spec.template.spec.containers[0]` has no `securityContext` block (pod-level securityContext exists but is insufficient)
- **Risk**: Without `allowPrivilegeEscalation: false`, any setuid binary in the image can elevate the process to root. Without `readOnlyRootFilesystem: true`, a compromised container can write malicious payloads or modify the application on disk.
- **Recommended fix**:
  ```yaml
  containers:
    - name: anonpulse
      securityContext:
        allowPrivilegeEscalation: false
        readOnlyRootFilesystem: true
        capabilities:
          drop: ["ALL"]
  # Also add to pod-level securityContext:
  securityContext:
    runAsNonRoot: true
    runAsUser: 1000
    runAsGroup: 1000
    seccompProfile:
      type: RuntimeDefault
  ```
  If the app writes temp files, add an `emptyDir` volume mounted at `/tmp`.

#### HIGH: No dedicated ServiceAccount + automountServiceAccountToken not disabled

- **Rule**: rbac-service-accounts — ALWAYS create a dedicated ServiceAccount per workload; ALWAYS set `automountServiceAccountToken: false` unless the pod explicitly needs the K8s API
- **Location**: [k8s/deployment.yaml](k8s/deployment.yaml) — `serviceAccountName` absent; `automountServiceAccountToken` absent
- **Risk**: The default K8s ServiceAccount token is auto-mounted at `/var/run/secrets/kubernetes.io/serviceaccount/token`. A compromised container can use this token to enumerate cluster resources (pods, secrets, configmaps). The `default` ServiceAccount is shared with any workload in the namespace that doesn't specify one.
- **Recommended fix**: Create `k8s/serviceaccounts.yaml`:
  ```yaml
  apiVersion: v1
  kind: ServiceAccount
  metadata:
    name: anonpulse-sa
    namespace: anonpulse
  automountServiceAccountToken: false
  ```
  Reference in the Deployment:
  ```yaml
  spec:
    serviceAccountName: anonpulse-sa
    automountServiceAccountToken: false
  ```

---

### `k8s/postgres/deployment.yaml`

#### HIGH: Missing container-level SecurityContext

- **Rule**: pod-container-security — same rule as anonpulse deployment
- **Location**: [k8s/postgres/deployment.yaml](k8s/postgres/deployment.yaml) — `spec.template.spec.containers[0]` has no `securityContext` block
- **Risk**: A compromised Postgres container with writable root filesystem and full Linux capabilities is a direct path to host compromise or full data exfiltration.
- **Recommended fix**:
  ```yaml
  containers:
    - name: postgres
      securityContext:
        allowPrivilegeEscalation: false
        readOnlyRootFilesystem: true
        capabilities:
          drop: ["ALL"]
  ```
  Add `emptyDir` volumes for `/tmp` and `/var/run/postgresql` (Postgres socket directory):
  ```yaml
  volumeMounts:
    - name: tmp
      mountPath: /tmp
    - name: run
      mountPath: /var/run/postgresql
  volumes:
    - name: tmp
      emptyDir: {}
    - name: run
      emptyDir: {}
  ```

#### HIGH: No dedicated ServiceAccount + automountServiceAccountToken not disabled

- **Rule**: rbac-service-accounts — same rule as anonpulse deployment
- **Location**: [k8s/postgres/deployment.yaml](k8s/postgres/deployment.yaml) — both fields absent
- **Recommended fix**: Append to `k8s/serviceaccounts.yaml`:
  ```yaml
  ---
  apiVersion: v1
  kind: ServiceAccount
  metadata:
    name: postgres-sa
    namespace: anonpulse
  automountServiceAccountToken: false
  ```
  Reference in the Postgres Deployment:
  ```yaml
  spec:
    serviceAccountName: postgres-sa
    automountServiceAccountToken: false
  ```

---

### `k8s/` (namespace-wide — missing resources)

#### HIGH: No NetworkPolicy — unrestricted east-west traffic

- **Rule**: network-exposure — ALWAYS create a NetworkPolicy for every Service
- **Location**: No `NetworkPolicy` resources anywhere in `k8s/`
- **Risk**: Any pod in any namespace can freely connect to `postgres-service:5432`. Combined with the exposed credentials, any workload in the cluster can exfiltrate the full database. There is zero segmentation between the app tier and data tier.
- **Recommended fix**: Create `k8s/networkpolicy.yaml`:
  ```yaml
  # Default deny all ingress and egress
  apiVersion: networking.k8s.io/v1
  kind: NetworkPolicy
  metadata:
    name: default-deny-all
    namespace: anonpulse
  spec:
    podSelector: {}
    policyTypes: [Ingress, Egress]
  ---
  # Allow DNS for all pods
  apiVersion: networking.k8s.io/v1
  kind: NetworkPolicy
  metadata:
    name: allow-dns
    namespace: anonpulse
  spec:
    podSelector: {}
    policyTypes: [Egress]
    egress:
    - ports:
      - protocol: UDP
        port: 53
  ---
  # App: receive from traefik, send to postgres only
  apiVersion: networking.k8s.io/v1
  kind: NetworkPolicy
  metadata:
    name: anonpulse-netpol
    namespace: anonpulse
  spec:
    podSelector:
      matchLabels:
        app.kubernetes.io/name: anonpulse
    policyTypes: [Ingress, Egress]
    ingress:
    - from:
      - namespaceSelector:
          matchLabels:
            kubernetes.io/metadata.name: kube-system
      ports:
      - protocol: TCP
        port: 3000
    egress:
    - to:
      - podSelector:
          matchLabels:
            app.kubernetes.io/name: postgres
      ports:
      - protocol: TCP
        port: 5432
  ---
  # Postgres: receive from anonpulse only
  apiVersion: networking.k8s.io/v1
  kind: NetworkPolicy
  metadata:
    name: postgres-netpol
    namespace: anonpulse
  spec:
    podSelector:
      matchLabels:
        app.kubernetes.io/name: postgres
    policyTypes: [Ingress]
    ingress:
    - from:
      - podSelector:
          matchLabels:
            app.kubernetes.io/name: anonpulse
      ports:
      - protocol: TCP
        port: 5432
  ```

#### HIGH: No Pod Security Admission labels on namespace

- **Rule**: pod-container-security — enforce the Restricted PSA profile at the namespace level
- **Location**: [k8s/namespace.yaml](k8s/namespace.yaml) — no `pod-security.kubernetes.io/*` labels
- **Risk**: Without PSA enforcement, non-compliant pods (running as root, privileged, writable root filesystem) are admitted without warning or rejection.
- **Recommended fix** (apply after container SecurityContext fixes are deployed):
  ```yaml
  metadata:
    name: anonpulse
    labels:
      app.kubernetes.io/name: anonpulse
      pod-security.kubernetes.io/enforce: restricted
      pod-security.kubernetes.io/enforce-version: latest
      pod-security.kubernetes.io/warn: restricted
      pod-security.kubernetes.io/warn-version: latest
  ```

---

### `src/routes/submit.js`

#### MEDIUM: No rate limiting on write endpoint

- **Rule**: network-exposure — ALWAYS implement rate limiting on public-facing endpoints, especially write operations
- **Location**: [src/routes/submit.js:12](src/routes/submit.js#L12) — `router.post('/submit', ...)` has no rate limiting
- **Risk**: Unmetered anonymous submissions can exhaust database connections, storage, and app capacity. The intentionally anonymous nature makes abuse trivial.
- **Recommended fix**:
  ```js
  const rateLimit = require('express-rate-limit');
  const submitLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 10,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many submissions, please slow down.' }
  });
  router.post('/submit', submitLimiter, async (req, res) => { ... });
  ```
  This should complement the Traefik rate-limit Middleware at the ingress layer.

---

### `Dockerfile`

#### MEDIUM: Base images not digest-pinned

- **Rule**: supply-chain-security — ALWAYS use digest-pinned base images
- **Location**: [Dockerfile](Dockerfile) — `FROM node:20-alpine AS deps` and `FROM node:20-alpine`
- **Risk**: The `node:20-alpine` tag is mutable. A supply-chain compromise of the upstream image could silently introduce malicious code without changing the tag.
- **Recommended fix**:
  ```dockerfile
  FROM node:20-alpine@sha256:<digest> AS deps
  FROM node:20-alpine@sha256:<digest>
  ```
  Get the current digest: `docker buildx imagetools inspect node:20-alpine`

#### MEDIUM: No .dockerignore file

- **Rule**: supply-chain-security — minimize image attack surface
- **Location**: Repository root — `.dockerignore` not found
- **Risk**: Sensitive files (`.env`, `.git/`, `k8s/secret.yaml`) may be inadvertently included in the build context.
- **Recommended fix**: Create `.dockerignore`:
  ```
  .git
  .env
  .env.*
  node_modules
  k8s/
  docker-compose.yml
  *.test.js
  *.spec.js
  coverage/
  .DS_Store
  SECURITY-POSTURE.md
  ```

---

### `k8s/deployment.yaml` + `k8s/postgres/deployment.yaml`

#### MEDIUM: Application and Postgres images use mutable tags, not digests

- **Rule**: supply-chain-security — ALWAYS use digest-pinned images in Kubernetes manifests
- **Location**: `image: ghcr.io/jakepage91/anonpulse:v0.2.0` and `image: postgres:15-alpine`
- **Risk**: Image tags can be overwritten in the registry. During an incident recovery, a tag overwrite could silently deploy an unintended version.
- **Recommended fix**:
  ```yaml
  # anonpulse
  image: ghcr.io/jakepage91/anonpulse:v0.2.0@sha256:<digest>
  # postgres
  image: postgres:15-alpine@sha256:<digest>
  ```

---

### `k8s/postgres/deployment.yaml`

#### MEDIUM: Application connects as Postgres superuser

- **Location**: `POSTGRES_USER: postgres` (decoded from secret) — the app Deployment uses the same superuser account
- **Risk**: The application has unrestricted database access including `DROP DATABASE`, `COPY TO/FROM` (filesystem reads/writes), and the ability to create/drop roles. SQL injection or a compromised app container has maximum blast radius.
- **Recommended fix**: Create a restricted application role after initial setup:
  ```sql
  CREATE USER anonpulse_app WITH PASSWORD '<new-password>';
  GRANT CONNECT ON DATABASE anonpulse TO anonpulse_app;
  GRANT SELECT, INSERT ON submissions TO anonpulse_app;
  GRANT USAGE ON SEQUENCE submissions_id_seq TO anonpulse_app;
  ```
  Update `DATABASE_URL` to use `anonpulse_app` credentials.

---

## Files with No Findings

- `k8s/configmap.yaml` — non-sensitive config values only; correctly separated from secrets
- `k8s/service.yaml` — ClusterIP type (not LoadBalancer); correct selector
- `k8s/postgres/service.yaml` — ClusterIP type; internal-only exposure
- `k8s/postgres/pvc.yaml` — standard storage definition; ReadWriteOnce access mode
- `k8s/ingress.yaml` — TLS configured; cert-manager annotation present
- `k8s/clusterissuer.yaml` — Let's Encrypt production issuer; HTTP-01 solver correctly configured
- `k8s/traefik-config.yaml` — HTTP→HTTPS redirect at ingress level
- `k8s/https-redirect-middleware.yaml` — HTTPS redirect middleware correctly defined
- `src/routes/feed.js` — parameterised queries (`$1`); no raw string interpolation; no secrets exposed
- `src/routes/submit.js` — input sanitised (trim + slice); parameterised queries; conference validated against allowlist

---

## INFO: Additional Observations

| # | Observation |
|---|-------------|
| 1 | **No CI/CD pipeline** — no `.github/workflows`. Images are built and pushed manually with no automated vulnerability scanning (`trivy image`), SBOM generation, or policy checks (Conftest/OPA). |
| 2 | **Single replica** — both workloads run `replicas: 1`. Any pod restart (OOM, node drain, rolling update) causes full downtime. Consider scaling to 2 with a PodDisruptionBudget. |
| 3 | **No Prometheus metrics / alerting** — no `/metrics` endpoint, no `ServiceMonitor`. No visibility into request rates, error rates, or DB latency — security-relevant spikes go undetected. |
| 4 | **IP-embedded sslip.io hostname** — `anonpulse.212.2.241.134.sslip.io` discloses the raw server IP publicly from the repository. Consider a proper registered domain for production. |

---

## Remediation Priority

| Priority | Severity | Finding | Action |
|----------|----------|---------|--------|
| **P0 — Immediate** | CRITICAL | `/debug` endpoint live in production | Remove route entirely; redeploy now |
| **P0 — Immediate** | CRITICAL | DB credentials in git (base64 secret YAMLs) | Rotate password; purge from git history; move to Sealed Secrets / ESO |
| **P0 — Immediate** | CRITICAL | Hardcoded fallback credentials in `src/db.js` | Add startup fail-fast; remove `||` default |
| **P1 — This sprint** | HIGH | No NetworkPolicy | Create `k8s/networkpolicy.yaml` with default-deny + scoped allow rules |
| **P1 — This sprint** | HIGH | Missing container-level SecurityContext on both Deployments | Add `allowPrivilegeEscalation: false`, `readOnlyRootFilesystem: true`, `capabilities.drop: [ALL]` |
| **P1 — This sprint** | HIGH | No dedicated ServiceAccounts + token automount | Create `k8s/serviceaccounts.yaml`; reference in both Deployments |
| **P2 — Next sprint** | HIGH | No PSA labels on namespace | Add `pod-security.kubernetes.io/enforce: restricted` after SecurityContext fixes |
| **P2 — Next sprint** | MEDIUM | No rate limiting on `/submit` | Add `express-rate-limit` middleware |
| **P2 — Next sprint** | MEDIUM | Image digest pinning | Pin all images to SHA256 digests in CI |
| **P3 — Backlog** | MEDIUM | Postgres superuser access | Create restricted `anonpulse_app` DB role |
| **P3 — Backlog** | INFO | CI/CD pipeline with security gates | Add GitHub Actions: `trivy image` + `conftest` on PRs |
| **P3 — Backlog** | INFO | Observability | Instrument with `prom-client`; add `ServiceMonitor` + `PrometheusRule` |

---

> **No files have been modified** — this audit is read-only.
> Manifests and application code may be running in production. Apply fixes deliberately through your normal deployment process.

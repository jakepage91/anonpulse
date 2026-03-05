# AnonPulse

Anonymous conference talk feedback — audience members scan a QR code, land on a mobile-friendly form, rate the talks, and share a highlight. A live speaker feed and a browsable forum show responses as they roll in. No login, no tracking, no names.

Currently configured for **SREday NYC** and **KubeCon NA**.

---

## How it works

```
Audience scans QR → submission form → /submit → Postgres
Speaker opens /feed → live auto-refresh every 3s
Organiser opens /forum → filterable browse view
```

**Two questions:**
1. How would you rate the talk quality overall? (Outstanding / Really good / Solid / Interesting / Could be better)
2. What was your highlight? Any talk you'd love to see expanded? (free text)

---

## Project structure

```
src/
  index.js           — Express app entry point, graceful shutdown
  db.js              — pg Pool, migration runner, health check
  conferences.js     — Conference list (slugs, names, emoji)
  routes/
    submit.js        — GET / (form)  POST /submit (save response)
    feed.js          — GET /feed (live speaker view)
                       GET /forum (filterable forum)
                       GET /api/submissions
                       GET /api/conferences
  views/
    submit.html      — Mobile submission form
    feed.html        — Live speaker feed (auto-refreshes every 3s)
    forum.html       — Browsable response archive

migrations/
  001_init.sql                    — submissions table
  002_add_conference.sql          — conference column + index
  003_seed.sql                    — (legacy seed, superseded)
  004_rebrand_conferences.sql     — SREday NYC + KubeCon NA seed data

k8s/
  namespace.yaml
  configmap.yaml
  deployment.yaml                 — app (v0.4.0)
  service.yaml
  ingress.yaml                    — Traefik + cert-manager TLS
  clusterissuer.yaml
  traefik-config.yaml
  https-redirect-middleware.yaml
  postgres/
    deployment.yaml
    service.yaml
    pvc.yaml

# k8s/secret.yaml and k8s/postgres/secret.yaml are gitignored.
# Apply secrets directly via kubectl — see Secrets section below.
```

---

## Local development

### Prerequisites
- Docker + Docker Compose v2

### 1. Create a `.env` file

```bash
cp .env.example .env   # or create manually:
```

```env
DATABASE_URL=postgresql://postgres:changeme@postgres:5432/anonpulse
POSTGRES_PASSWORD=changeme
NODE_ENV=development
LOG_LEVEL=info
PORT=3000
```

### 2. Start

```bash
docker compose up --build
```

Migrations run automatically on startup. The app waits for Postgres to be healthy before booting.

| URL | Purpose |
|-----|---------|
| http://localhost:3000 | Submission form |
| http://localhost:3000/feed | Live speaker feed |
| http://localhost:3000/forum | Browsable forum |
| http://localhost:3000/health | Health check |
| http://localhost:3000/api/submissions | Raw JSON |
| http://localhost:3000/api/conferences | Conference counts |

### 3. Local debugging with mirrord

A mirrord config is included at `.mirrord/mirrord.json`. It targets the live cluster pod and steals incoming traffic so your local process handles real requests:

```bash
mirrord exec node src/index.js
```

Update `.mirrord/mirrord.json` if the pod name changes after a rollout.

---

## Kubernetes deployment

### Prerequisites
- A cluster with `kubectl` configured
- Traefik ingress controller
- cert-manager with a `letsencrypt-prod` ClusterIssuer
- GHCR pull secret named `ghcr-pull-secret` in the `anonpulse` namespace

### Secrets (never committed to git)

Create the app and Postgres secrets directly:

```bash
kubectl create secret generic anonpulse-secret \
  --namespace anonpulse \
  --from-literal=DATABASE_URL="postgresql://postgres:<password>@postgres-service:5432/anonpulse"

kubectl create secret generic postgres-secret \
  --namespace anonpulse \
  --from-literal=POSTGRES_USER=postgres \
  --from-literal=POSTGRES_PASSWORD=<password> \
  --from-literal=POSTGRES_DB=anonpulse
```

For production use [Sealed Secrets](https://github.com/bitnami-labs/sealed-secrets) or [External Secrets Operator](https://external-secrets.io) instead.

### Deploy

```bash
kubectl apply -f k8s/namespace.yaml
kubectl apply -f k8s/clusterissuer.yaml
kubectl apply -f k8s/traefik-config.yaml
kubectl apply -f k8s/configmap.yaml
kubectl apply -f k8s/postgres/
kubectl apply -f k8s/deployment.yaml
kubectl apply -f k8s/service.yaml
kubectl apply -f k8s/ingress.yaml
kubectl apply -f k8s/https-redirect-middleware.yaml
```

### Verify

```bash
kubectl get all -n anonpulse
kubectl logs -n anonpulse deployment/anonpulse --tail=20
```

### QR code for the audience

```bash
# brew install qrencode
qrencode -o qr.png "https://<your-hostname>/?c=sreday-nyc"
open qr.png
```

Pass `?c=<slug>` to pre-select a conference. Without it, the form shows a picker.

---

## Environment variables

| Variable | Required | Description |
|----------|----------|-------------|
| `DATABASE_URL` | Yes | Postgres connection string — app exits at startup if missing |
| `PORT` | No (default `3000`) | HTTP port |
| `NODE_ENV` | No (default `development`) | `production` uses combined Morgan logging |
| `LOG_LEVEL` | No (default `info`) | Log verbosity |

---

## API

| Method | Path | Description |
|--------|------|-------------|
| `GET` | `/` | Submission form |
| `POST` | `/submit` | `{ question1, question2, conference }` — save a response |
| `GET` | `/feed` | Live speaker feed |
| `GET` | `/forum` | Browsable forum |
| `GET` | `/api/submissions?conference=<slug>` | All submissions for a conference, newest first |
| `GET` | `/api/conferences` | Conference slugs with submission counts |
| `GET` | `/health` | `{ status, db }` — DB connectivity check |

---

## Image

```
ghcr.io/jakepage91/anonpulse:v0.4.0
```

Built for `linux/amd64`. To build and push a new version:

```bash
docker build --platform linux/amd64 -t ghcr.io/jakepage91/anonpulse:<tag> .
docker push ghcr.io/jakepage91/anonpulse:<tag>
# Update image: in k8s/deployment.yaml, then kubectl apply -f k8s/deployment.yaml
```

---

## Conferences

Defined in [`src/conferences.js`](src/conferences.js). To add a conference, append to the `CONFERENCES` array and add a seed migration.

| Slug | Name | Emoji |
|------|------|-------|
| `sreday-nyc` | SREday NYC | 🏙️ |
| `kubecon-na` | KubeCon NA | ☸️ |

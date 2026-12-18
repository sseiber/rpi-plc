# rpi-plc service

Node.js/TypeScript PLC service for Raspberry Pi: GPIO control of a three-colour
indicator light, TF-Luna distance sensing over serial, and a Fastify REST API.

## Dependencies

- Node >= 24
- NPM
- Docker

## Install

- Clone this repository
- `npm i`
- Put environment variables in `./configs/development.env` (device settings have defaults; see [CLAUDE.md](CLAUDE.md))
- Run (F5)

## Development

- **lint:** `npm run lint`
- **build:** `npm run build`
- **build JSON schemas from types:** `npm run build:schemas`
- **clean:** `npm run clean` (build output only)
- **uninstall:** `npm run uninstall` (full reset: also removes `node_modules` and `package-lock.json`)

## API

`GET /health` and `GET /version` (both unprefixed). Everything else is under `/api/v1`:

- `POST /api/v1/control` — `{ "action": "INDICATORMODE", "data": { "mode": "AUTO" } }`
  - `INDICATORLIGHT` — `data: { ledRedState, ledYellowState, ledGreenState }`, each `0` or
    `1`. Switches the light mode to `MANUAL`.
  - `INDICATORMODE` — `data: { mode }`, one of `AUTO | GREEN | YELLOWFLASHING |
    REDFLASHING | MANUAL`. `AUTO` drives the lights from the TF-Luna distance against
    `TFLUNA_WARNING_DISTANCE` / `TFLUNA_DANGER_DISTANCE`.
  - `MEASUREMENT` — `data: { action }`, one of `START | STOP | SINGLE`. `SINGLE`
    returns the reading as `data.distance` in cm (`0` means the signal was too weak
    to trust).
- `POST /api/v1/observe` — toggle measurement/parser logging

The service logs its full route table at startup, which is the quickest way to confirm
what a running build actually exposes.

## Build and deploy

The image is built and published by GitHub Actions and deployed to the Pi through
Portainer from this repo.

```bash
./.scripts/incVersion.sh patch --commit --tag --push   # 1. build + publish the image
./.scripts/incVersion.sh --promote 4.0.3 --commit --push   # 2. point the stack at it
```

| | |
|---|---|
| Image | `ghcr.io/sseiber/rpi-plc` (linux/arm64) |
| Build | [`.github/workflows/release.yml`](.github/workflows/release.yml) |
| Dockerfile | [`deploy/docker/Dockerfile`](deploy/docker/Dockerfile) |
| Stack | [`deploy/compose/docker-compose.yml`](deploy/compose/docker-compose.yml) + [`.env`](deploy/compose/.env) |

Docs:

- [deploy/docs/deployment-guide.md](deploy/docs/deployment-guide.md) — Pi provisioning,
  release flow, verification
- [deploy/docs/portainer-stack-runbook.md](deploy/docs/portainer-stack-runbook.md) —
  Portainer edge stacks, env var handling, auto-deploy
- [deploy/docs/build-guide.md](deploy/docs/build-guide.md) — image internals, manual builds

Legacy Kubernetes manifests remain in [setup/deployment/](setup/deployment/); they
predate the Portainer setup and are unused.

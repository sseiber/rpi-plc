# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

# rpi-plc - Raspberry Pi PLC Service

## Project Overview

rpi-plc is a Node.js/TypeScript-based Programmable Logic Controller (PLC) service designed for Raspberry Pi. It provides GPIO control, serial device communication (TF-Luna distance sensor), and a Fastify-based REST API for industrial automation and IoT applications.

## Architecture Overview

### Core Components

1. **Fastify Server Composition** (`src/composeServer.ts`)
   - Uses Fastify's plugin system with autoloading
   - Registers services before routes to ensure dependency availability
   - Config plugin loads first to provide environment and device configuration
   - Routes are prefixed with `/api/v1`

2. **Hardware Abstraction Layer** (`src/services/plcController.ts`)
   - Singleton controller managing GPIO pins and serial device
   - Uses `node-libgpiod` for GPIO control (BCM2835 chip)
   - Manages TF-Luna sensor via SerialPort with custom parser
   - Implements deferred promise pattern for serial command/response handling
   - Supports multiple indicator light modes (AUTO, GREEN, YELLOWFLASHING, REDFLASHING, MANUAL)

3. **Service Layer** (`src/services/rpiPlc.ts`)
   - Decorated as a Fastify plugin using `fastify-plugin`
   - Provides high-level API for PLC operations
   - Manages observation targets for real-time data streaming

4. **Configuration System** (`src/plugins/config.ts`)
   - Environment-based configuration using `env-schema`
   - Loads `.env` files from `./configs/${NODE_ENV}.env`
   - Builds the device configuration from `LIGHT_*` and `TFLUNA_*` variables
   - Decorates Fastify instance with config object

## Development Commands

```bash
# Install dependencies
npm install

# Linting
npm run lint

# Build TypeScript
npm run build          # Standard build
npm run build:all      # Force rebuild all

# Build JSON schemas from TypeScript types
npm run build:schemas

# Clean build artifacts
npm run clean          # Remove build output (dist, tsbuildinfo) so the next build is a full rebuild
npm run uninstall      # Full reset: also removes node_modules and package-lock.json (prompts first)

# Release: bump + tag + push, which triggers the Release workflow to build and
# publish the image. Deploying it is a separate, later step (see Deployment).
./.scripts/incVersion.sh patch --commit --tag --push
./.scripts/incVersion.sh --promote <x.y.z> --commit --push

# Local/manual image build (CI is the normal path)
npm run dockerbuild    # build + push per configs/imageConfig.json
npm run dockerpush     # push only
```

Do not use `npm version` - the npm version hooks were removed so a version bump does
not build and push an image from a laptop as a side effect.

Requires Node >= 24. Lint is ESLint 10 with typescript-eslint, @stylistic, and
eslint-plugin-unicorn; `eslint.config.mjs` is shared with CarPort-PLC, so keep rule
changes in step with that repo.

`package-lock.json` is committed because CI and the Dockerfile both run `npm ci`.
`.gitignore` only ignores lockfiles in subdirectories.

## Key Architectural Patterns

### Plugin Registration Flow
1. Config plugin registers first (provides `server.config`)
2. Services register via autoload (provides `server.rpiPlcService`)
3. Routes register last and use decorated services

### Serial Communication Pattern
- Commands sent to TF-Luna create deferred promises
- Custom parser (`TFLunaResponseParser`) accumulates bytes until valid response
- Response matching based on command prefixes
- Timeout handling for unresponsive device

### GPIO State Management
- Direct pin control via `node-libgpiod` Line objects
- State persistence through indicator light modes
- Automatic mode switches based on TF-Luna measurements

## Configuration

### Environment Variables

Everything is an environment variable; there is no config file. Every variable has a
default in `src/plugins/config.ts`, validated and type-coerced by `env-schema`.

- `LOG_LEVEL`: Logging level (default: debug)
- `PORT`: Server port (default: 9092)

Device settings. Startup fails if a value has the wrong type or a GPIO pin is used
twice.

| Variable | Default | Meaning |
|---|---|---|
| `LIGHT_RED_PIN` | 17 | BCM pin of the red indicator light |
| `LIGHT_YELLOW_PIN` | 18 | BCM pin of the yellow indicator light |
| `LIGHT_GREEN_PIN` | 19 | BCM pin of the green indicator light |
| `TFLUNA_SERIAL` | `/dev/ttyAMA0` | TF-Luna UART |
| `TFLUNA_BAUD_RATE` | 115200 | TF-Luna serial speed |
| `TFLUNA_SAMPLE_RATE` | 2 | TF-Luna samples per second |
| `TFLUNA_WARNING_DISTANCE` | 80 | Reading in cm above which the light is green |
| `TFLUNA_DANGER_DISTANCE` | 60 | Reading in cm below which the light is red |
| `TFLUNA_AUTO_START` | true | Start continuous measurement at boot |

In deployment these come from `deploy/compose/.env`. The compose file marks every
device variable as required (`${VAR:?}`), so a deploy fails loudly if Portainer ignores
the `.env` instead of silently running on the built-in defaults. Local development
reads `configs/${NODE_ENV}.env`.

## API Endpoints

- `GET /health` - Health check. **Unprefixed** - `health.ts` is wrapped in `fp()`
  without the inner-`register` trick `rpiPlc.ts` uses, so fastify-plugin's
  `skip-override` discards the autoload prefix.
- `GET /version` - `{ name, version }` from `package.json`, to confirm which build is
  deployed. Unprefixed for the same reason as `/health`.
- `POST /api/v1/observe` - Toggle measurement/parser logging
  - Body: `{ observeTargets: { measurements: boolean, parserCommandResponse: boolean } }`
- `POST /api/v1/control` - Control GPIO outputs and TF-Luna measurements
  - Body: `{ action: ControlRequestAction, data }`, schema-validated. Actions are
    upper case:
    - `INDICATORLIGHT` - `data: { ledRedState, ledYellowState, ledGreenState }` (0 or 1);
      sets the mode to `MANUAL`
    - `INDICATORMODE` - `data: { mode }`: `AUTO`, `GREEN`, `YELLOWFLASHING`,
      `REDFLASHING`, `MANUAL`
    - `MEASUREMENT` - `data: { action }`: `START`, `STOP`, `SINGLE`. `SINGLE` waits
      for the reading and returns it as `data.distance` in cm; while continuous
      measurement is running it returns the latest reading.

The service logs its full route table at startup (the `showRoutes` plugin).

## Hardware Requirements

- Raspberry Pi with GPIO access (BCM2835 chip)
- TF-Luna distance sensor on serial port (typically /dev/ttyAMA0)
- LEDs on GPIO pins 17 (red), 18 (yellow), 19 (green), per `LIGHT_*_PIN`

## Docker Build System

- Built and published by `.github/workflows/release.yml`, triggered by pushing a
  `rpi-plc/v*` tag. The workflow fails if the tag version and `package.json`
  version disagree.
- `linux/arm64` only (the Pi 4 is the sole target), built on a **native arm64 runner**
  (`ubuntu-24.04-arm`, free for public repos) rather than under QEMU - `node-libgpiod`
  is compiled from source by node-gyp and emulating that is slow.
- Two-stage build from `deploy/docker/Dockerfile`: `node:24-bookworm` build stage
  (node-gyp + libgpiod-dev) → `node:24-bookworm-slim` runtime (libgpiod2 only),
  non-root `plcuser`. Manifest-list base images, so buildx picks the base per platform.
- `node-libgpiod` 0.5.3 targets libgpiod v1. Bookworm ships 1.6.3; Ubuntu 24.04 ships
  v2, which is why `ci.yml` runs in the `node:24-bookworm` container rather than on
  the bare runner.
- `allowScripts` in `package.json` lets npm 12 run the install scripts for
  `node-libgpiod` and `@serialport/bindings-cpp`. Without it npm 12 skips the node-gyp
  rebuild and the addon is missing at runtime.
- Linting is not run inside the image build; `ci.yml` lints every push.
- Release smoke test loads the `node-libgpiod` addon in the built image - a `/health`
  probe is impossible on a runner because the service needs `/dev/gpiochip0`.
- Image: `ghcr.io/sseiber/rpi-plc:{version}` plus `:latest`
- `.scripts/dockerBuild.cjs` is the manual path; it reads `configs/imageConfig.json`
  and switches `--load` to `--push` when `arch` names more than one platform.

## Important Implementation Details

- ES modules throughout (`"type": "module"`)
- Strict TypeScript with null checks
- JSON schemas auto-generated from TypeScript interfaces
- GPIO requires root or gpio group permissions
- Serial port locks prevent multiple access
- Fastify plugin timeout increased to 60 seconds for hardware initialization

## Deployment

Portainer Edge Stack, pulled from this repo. See `deploy/docs/deployment-guide.md` and
`deploy/docs/portainer-stack-runbook.md`.

- Stack: `deploy/compose/docker-compose.yml`, config in `deploy/compose/.env`
  (committed; Portainer reads it only when no stack variables are set in its UI)
- Releasing and deploying are two separate commits, in that order: promoting an
  `IMAGE_TAG` before the Release workflow publishes it makes the agent pull a
  nonexistent image.
- No volumes and no files on the Pi: the service keeps no runtime state, and the device
  settings are variables in `deploy/compose/.env`, so a settings change is a commit
  that redeploys the stack. Git is the backup.
- The Kubernetes manifests still in `./setup/deployment/` predate Portainer and are
  unused.

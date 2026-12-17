# Deploying rpi-plc

The service runs as a single container on a dedicated Raspberry Pi 4, deployed and
updated through **Portainer** from this repository. The image is built and published
by GitHub Actions — nothing is built on a laptop or on the Pi for a normal release.

| Piece | Where |
|---|---|
| Image build | [`.github/workflows/release.yml`](../../.github/workflows/release.yml) |
| Image | `ghcr.io/sseiber/rpi-plc` |
| Dockerfile | [`deploy/docker/Dockerfile`](../docker/Dockerfile) |
| Stack | [`deploy/compose/docker-compose.yml`](../compose/docker-compose.yml) |
| Stack config | [`deploy/compose/.env`](../compose/.env) |
| Portainer mechanics | [portainer-stack-runbook.md](./portainer-stack-runbook.md) |

---

## Part 1 — Provision the Pi (once)

### 1. Storage & OS

- **Boot from a USB SSD, not an SD card.** This is a 24/7 writer (logs); SD cards wear
  out and corrupt — the most common cause of a dead Pi appliance. A small USB3 SSD is
  cheap insurance. High-endurance SD is the fallback.
- **OS: Raspberry Pi OS Lite — 64-bit (arm64).** The Pi 4 is ARM hardware, so it needs
  the arm64 build, *not* amd64 (both are "64-bit", but the architectures are
  incompatible). Raspberry Pi OS is what the GPIO/UART device-tree overlays in step 3
  are documented against.
- **Use wired Ethernet.** Don't put a controller on Wi-Fi.

### 2. Flash it headless

Use **Raspberry Pi Imager** → Raspberry Pi OS Lite (64-bit) → gear (⚙️) to
pre-configure: hostname `rpi-plc`, SSH with your **public key** (not a password),
username, locale, timezone.

### 3. Enable the UART and GPIO

The TF-Luna sensor needs a UART, and the indicator light pins need
`/dev/gpiochip0`. Both come from firmware config, so get this right before starting
the container. The reference [`setup/rpiconfig/config.txt`](../../setup/rpiconfig/config.txt)
is the known-good file; the lines that matter:

```ini
enable_uart=1
dtoverlay=disable-bt      # frees UART0/ttyAMA0 on GPIO 14/15 from the Bluetooth modem
dtoverlay=uart0
```

The reference file also enables `uart4` and `uart5`. This service only opens the one
port named by `TFLUNA_SERIAL`, so those are spare.

Merge those into `/boot/firmware/config.txt` (older images: `/boot/config.txt`),
disable the modem service that would claim the primary UART, and reboot:

```bash
sudo systemctl disable hciuart
sudo reboot
```

**Then verify what you actually got.** Overlay names and the resulting `/dev/ttyAMA*`
numbering do not reliably line up one-to-one:

```bash
ls -l /dev/ttyAMA*        # which UARTs came up
ls -l /dev/gpiochip*      # expect gpiochip0 (BCM2835)
```

Whatever appears here must match `TFLUNA_SERIAL` in
[`deploy/compose/.env`](../compose/.env). If the stack names a device the host doesn't have,
the container fails to start with a device-not-found error.

**Release the serial port.** Only one process may hold the TF-Luna UART:

```bash
sudo systemctl disable --now serial-getty@ttyAMA0.service
sudo apt purge -y modemmanager                    # if present
```

### 4. Baseline + Docker

```bash
sudo apt update && sudo apt full-upgrade -y
sudo apt install -y unattended-upgrades
sudo dpkg-reconfigure --priority=low unattended-upgrades

# Give the Pi a DHCP reservation on your router, or set a static IP.

sudo apt install -y ufw
sudo ufw allow OpenSSH
sudo ufw allow 9092/tcp
sudo ufw enable

curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker $USER                     # log out/in afterward
sudo systemctl enable --now docker
```

### 5. Device settings

Nothing is copied onto the Pi. The device settings are variables in
[`deploy/compose/.env`](../compose/.env) and reach the service with the stack:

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

To change one, edit `.env`, commit and push: the stack redeploys with the new value.
**Git is the backup** — there is no volume or file on the Pi to snapshot.

The compose file requires every device variable, so if Portainer ignores the `.env`
(it does as soon as one stack variable is defined in its UI) the deploy fails with
"required variable ... is missing a value" instead of running on stale values.

### 6. Install the Portainer edge agent

Follow [portainer-stack-runbook.md](./portainer-stack-runbook.md) → *Environments*.
The device shows up in Portainer's Waiting Room; approve it and tag it so an Edge
Group can target it.

---

## Part 2 — Release an image

Releases are tag-driven. Bumping the version and deploying it are **two separate
steps, in this order** — otherwise Portainer tries to pull an image that the build
hasn't finished publishing yet.

### Step 1: build and publish

```bash
./.scripts/incVersion.sh patch --commit --tag --push
```

That bumps `package.json`, commits, creates the `rpi-plc/vX.Y.Z` tag, and pushes.
Pushing the tag triggers [`release.yml`](../../.github/workflows/release.yml), which:

1. Checks the tag version matches `package.json` (fails loudly if they drifted)
2. Builds `deploy/docker/Dockerfile` for `linux/arm64` on a **native arm64 runner**
3. Smoke-tests the image by loading the `node-libgpiod` native addon — this proves
   node-gyp produced an arm64 binary that links against the runtime stage's
   `libgpiod2`, which is the most likely way this image breaks
4. Pushes `:X.Y.Z` and `:latest` to GHCR

### Step 2: deploy it

Once the workflow is green:

```bash
./.scripts/incVersion.sh --promote 4.0.3 --commit --push
```

That sets `IMAGE_TAG` in [`deploy/compose/.env`](../compose/.env) and pushes. Portainer
picks it up on its next poll (or immediately, via the deploy webhook). Pinning the tag
rather than tracking `:latest` is what makes each deploy deliberate and auditable.

> `./.scripts/incVersion.sh` with no arguments prints the full usage.

### Building locally instead

For an image you want to run or test by hand — e.g. natively on the Pi, with no
network round-trip:

```bash
docker build -f deploy/docker/Dockerfile -t rpi-plc:local .
```

`npm run dockerbuild` does the same through
[`configs/imageConfig.json`](../../configs/imageConfig.json) and pushes the result. It
exists for one-off builds; CI is the normal path.

---

## Part 3 — Verify

```bash
curl http://<pi-host>:9092/health                   # -> Healthy
curl http://<pi-host>:9092/version                  # -> {"name":"rpi-plc","version":"x.y.z"}
docker logs -f rpi-plc                      # route table + GPIO init
```

The service logs its full route table at startup (the `showRoutes` plugin), so the
logs are the fastest way to confirm an endpoint actually registered.

```bash
# Drive the indicator lights directly (switches the light mode to MANUAL)
curl -X POST http://<pi-host>:9092/api/v1/control \
     -H 'content-type: application/json' \
     -d '{"action":"INDICATORLIGHT","data":{"ledRedState":1,"ledYellowState":0,"ledGreenState":0}}'

# Hand the lights back to the TF-Luna distance thresholds
curl -X POST http://<pi-host>:9092/api/v1/control \
     -H 'content-type: application/json' \
     -d '{"action":"INDICATORMODE","data":{"mode":"AUTO"}}'

# Start continuous TF-Luna measurement (STOP ends it, SINGLE returns one reading as data.distance)
curl -X POST http://<pi-host>:9092/api/v1/control \
     -H 'content-type: application/json' \
     -d '{"action":"MEASUREMENT","data":{"action":"START"}}'

# Log each measurement so the readings show up in `docker logs`
curl -X POST http://<pi-host>:9092/api/v1/observe \
     -H 'content-type: application/json' \
     -d '{"observeTargets":{"measurements":true,"parserCommandResponse":false}}'
```

Startup takes a while: the controller soft-resets the TF-Luna and waits 5 seconds for
it before configuring the sensor, which is why the compose healthcheck has a 40 second
`start_period`.

> **Distance thresholds:** `TFLUNA_WARNING_DISTANCE` / `TFLUNA_DANGER_DISTANCE` are TF-Luna readings in
> centimetres, not values you can guess. Watch the logged measurements with the target
> at each boundary, set the thresholds in
> `deploy/compose/.env` from those, commit and push.

---

## Operational notes

- **A firmware change is a reboot.** Any edit to `config.txt` only takes effect after
  one, and the container's device mappings fail until then.
- **Time sync** (`systemd-timesyncd`, on by default) matters for logs and TLS.
- **`privileged: true`** is what makes `/dev/gpiochip0` usable without matching host
  and container group IDs. To drop it, remove the line and align the host's `gpio`
  and `dialout` GIDs with the ones in [`deploy/docker/Dockerfile`](../docker/Dockerfile).
- **Legacy Kubernetes manifests** still sit in [`setup/deployment/`](../../setup/deployment/).
  They predate the Portainer setup and are not used by it.

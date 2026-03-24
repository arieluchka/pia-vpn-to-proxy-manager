# PIA VPN to Proxy Manager

Self-hosted web UI for managing multiple Private Internet Access VPN tunnels as HTTP proxy endpoints, powered by [Gluetun](https://github.com/qdm12/gluetun).

Each tunnel runs in its own container and exposes an HTTP proxy on a unique port. Point any application at `localhost:<port>` to route its traffic through a specific country.

## Quick Start

```bash
# 1. Clone
git clone https://github.com/arieluchka/pia-vpn-to-proxy-manager.git
cd pia-vpn-to-proxy-manager

# 2. Set your PIA credentials
echo -e "OPENVPN_USER=pXXXXXXX\nOPENVPN_PASSWORD=yourpassword" > .env.pia

# 3. Configure the host path (absolute path to this directory)
echo "HOST_PROJECT_ROOT=$(pwd)" > .env.manager

# 4. Create an empty config if it doesn't exist
[ -f vpn-manager/config.json ] || echo '{"tunnels":[],"basePort":8888,"webUiPort":3080,"controlBasePort":9100}' > vpn-manager/config.json

# 5. Start the manager
docker compose -f docker-compose.manager.yml up -d --build

# 6. Open http://localhost:8080
```

## Usage

1. Open the web UI at `http://localhost:8080`
2. Go to **Settings** and enter your PIA username/password
3. Go to **Add Regions** and select VPN endpoints
4. Click **Deploy** to start the tunnels
5. Use the proxies:

```bash
# Route through the first selected tunnel
curl --proxy http://localhost:8888 https://httpbin.org/ip

# Route through the second
curl --proxy http://localhost:8889 https://httpbin.org/ip
```

## Architecture

```
┌─────────────────────┐
│  VPN Proxy Manager  │ :8080  (web UI + API)
│  (Node.js/Express)  │
└────────┬────────────┘
         │ manages via Docker socket
         ▼
┌──────────────┐  ┌──────────────┐  ┌──────────────┐
│ gluetun-*    │  │ gluetun-*    │  │ gluetun-*    │  ...
│ HTTP :8888   │  │ HTTP :8889   │  │ HTTP :8890   │
│ Ctrl :9100   │  │ Ctrl :9101   │  │ Ctrl :9102   │
└──────────────┘  └──────────────┘  └──────────────┘
         │                 │                 │
      VPN Tunnel       VPN Tunnel       VPN Tunnel
     (Israel)          (US East)       (Germany)
```

- **vpn-manager** — generates `docker-compose.yml` and runs `docker compose up/down`
- **gluetun containers** — one per VPN tunnel, each with an HTTP proxy and control API
- **gluetun-webui** — optional dashboard at `:3080` showing tunnel status

## Port Mapping

Ports are assigned sequentially from the base port:

| Tunnel # | HTTP Proxy | Control API |
|----------|-----------|-------------|
| 1st      | 8888      | 9100        |
| 2nd      | 8889      | 9101        |
| 3rd      | 8890      | 9102        |
| ...      | ...       | ...         |

Base ports are configurable in the Settings tab.

## Files

| File | Purpose |
|------|---------|
| `docker-compose.manager.yml` | Runs the manager container |
| `docker-compose.yml` | Auto-generated — runs the VPN tunnels |
| `.env.pia` | PIA credentials (not committed) |
| `.env.manager` | Host path config (not committed) |
| `PIA_ovpn_configs/` | PIA OpenVPN config files |
| `vpn-manager/config.json` | Persisted tunnel selection |

## Requirements

- Docker with Compose v2
- PIA subscription
- The `PIA_ovpn_configs/` directory with `.ovpn` files from PIA

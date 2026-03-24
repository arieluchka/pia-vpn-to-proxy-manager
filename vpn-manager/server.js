const express = require('express');
const fs = require('fs');
const path = require('path');
const dns = require('dns');
const { execSync, exec } = require('child_process');
const yaml = require('js-yaml');

const app = express();
app.use(express.json());

// Paths — support both local dev and Docker container
const IS_DOCKER = fs.existsSync('/.dockerenv');
const PROJECT_ROOT = IS_DOCKER ? '/project' : path.resolve(__dirname, '..');
const HOST_PROJECT_ROOT = process.env.HOST_PROJECT_ROOT || path.resolve(__dirname, '..');
const OVPN_DIR = IS_DOCKER ? '/app/ovpn-configs' : path.join(PROJECT_ROOT, 'PIA_ovpn_configs');
const GENERATED_DIR = IS_DOCKER ? '/app/generated-ovpn' : path.join(PROJECT_ROOT, 'generated-ovpn');
const CONFIG_FILE = IS_DOCKER ? '/app/config.json' : path.join(__dirname, 'config.json');
const COMPOSE_FILE = path.join(PROJECT_ROOT, 'docker-compose.yml');
const COMPOSE_PROJECT = 'vpn-proxy';
const ENV_FILE = IS_DOCKER ? '/app/.env.pia' : path.join(PROJECT_ROOT, '.env.pia');

// --- Config persistence ---
function loadConfig() {
  if (fs.existsSync(CONFIG_FILE)) {
    return JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
  }
  return { tunnels: [], basePort: 8888, webUiPort: 3080, controlBasePort: 9000 };
}

function saveConfig(config) {
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2));
}

// --- Scan PIA .ovpn files ---
function scanOvpnConfigs() {
  const files = fs.readdirSync(OVPN_DIR).filter(f => f.endsWith('.ovpn'));
  return files.map(file => {
    const name = file.replace('.ovpn', '');
    const content = fs.readFileSync(path.join(OVPN_DIR, file), 'utf8');
    const remoteMatch = content.match(/^remote\s+(\S+)\s+(\d+)/m);
    const hostname = remoteMatch ? remoteMatch[1] : 'unknown';
    const port = remoteMatch ? remoteMatch[2] : '1198';

    const displayName = name
      .replace(/_/g, ' ')
      .replace(/\b\w/g, c => c.toUpperCase());

    let region = 'Other';
    if (name.startsWith('us_')) region = 'United States';
    else if (name.startsWith('uk_')) region = 'United Kingdom';
    else if (name.startsWith('au_')) region = 'Australia';
    else if (name.startsWith('ca_')) region = 'Canada';
    else if (name.startsWith('de_')) region = 'Germany';
    else if (name.startsWith('jp_')) region = 'Japan';
    else if (name.startsWith('nl_')) region = 'Netherlands';
    else if (name.startsWith('dk_')) region = 'Denmark';
    else if (name.startsWith('es_')) region = 'Spain';
    else if (name.startsWith('fi_')) region = 'Finland';
    else if (name.startsWith('it_')) region = 'Italy';
    else if (name.startsWith('se_')) region = 'Sweden';

    return { file, name, displayName, hostname, port, region };
  });
}

// --- PIA credentials ---
function readCredentials() {
  if (!fs.existsSync(ENV_FILE)) return { user: '', password: '' };
  const content = fs.readFileSync(ENV_FILE, 'utf8');
  const user = (content.match(/OPENVPN_USER=(.+)/)?.[1] || '').trim();
  const password = (content.match(/OPENVPN_PASSWORD=(.+)/)?.[1] || '').trim();
  return { user, password };
}

function writeCredentials(user, password) {
  // Sanitize: strip newlines/carriage returns to prevent env var injection
  const safeUser = user.replace(/[\r\n]/g, '');
  const safePassword = password.replace(/[\r\n]/g, '');
  const content = `OPENVPN_USER=${safeUser}\nOPENVPN_PASSWORD=${safePassword}\n`;
  fs.writeFileSync(ENV_FILE, content);
}

// --- DNS resolution ---
function resolveHostname(hostname) {
  return new Promise((resolve) => {
    dns.resolve4(hostname, (err, addresses) => {
      if (err || !addresses || addresses.length === 0) {
        resolve(null);
      } else {
        resolve(addresses[0]);
      }
    });
  });
}

// --- Generate per-tunnel .ovpn with resolved DNS ---
async function generateOvpnConfigs(tunnels) {
  if (!fs.existsSync(GENERATED_DIR)) fs.mkdirSync(GENERATED_DIR, { recursive: true });

  for (const tunnel of tunnels) {
    const srcPath = path.join(OVPN_DIR, `${tunnel.name}.ovpn`);
    if (!fs.existsSync(srcPath)) continue;

    let content = fs.readFileSync(srcPath, 'utf8');
    const remoteMatch = content.match(/^remote\s+(\S+)\s+(\d+)/m);
    if (remoteMatch) {
      const ip = await resolveHostname(remoteMatch[1]);
      if (ip) {
        content = content.replace(
          /^remote\s+\S+\s+(\d+)/m,
          `remote ${ip} $1`
        );
      }
    }

    fs.writeFileSync(path.join(GENERATED_DIR, `${tunnel.name}.ovpn`), content);
  }
}

// --- Generate docker-compose.yml ---
// NOTE: The vpn-manager is NOT included in the compose — it runs
// separately (either locally or in its own docker run) so it can
// safely rebuild the compose without killing itself.
function generateCompose(config) {
  const services = {};

  config.tunnels.forEach((tunnel, i) => {
    const serviceName = `gluetun-${tunnel.name}`;
    const httpPort = config.basePort + i;
    const controlPort = config.controlBasePort + i;

    services[serviceName] = {
      image: 'qmcgaw/gluetun',
      container_name: serviceName,
      cap_add: ['NET_ADMIN'],
      devices: ['/dev/net/tun:/dev/net/tun'],
      environment: {
        VPN_SERVICE_PROVIDER: 'custom',
        VPN_TYPE: 'openvpn',
        OPENVPN_CUSTOM_CONFIG: `/vpn/generated/${tunnel.name}.ovpn`,
        HTTPPROXY: 'on',
        HTTPPROXY_LISTENING_ADDRESS: ':8888',
        HTTP_CONTROL_SERVER_ADDRESS: ':8000',
        HTTP_CONTROL_SERVER_LOG: 'on',
        HTTP_CONTROL_SERVER_AUTH_DEFAULT_ROLE: '{"name":"default","auth":"none"}',
        FIREWALL_INPUT_PORTS: '8000,8888',
        LOG_LEVEL: 'info',
        TZ: 'Asia/Jerusalem',
      },
      env_file: ['.env.pia'],
      volumes: [
        `${HOST_PROJECT_ROOT}/PIA_ovpn_configs:/vpn/configs:ro`,
        `${HOST_PROJECT_ROOT}/generated-ovpn:/vpn/generated:ro`,
        `${HOST_PROJECT_ROOT}/gluetun-data/${tunnel.name}:/gluetun`,
      ],
      ports: [
        `${httpPort}:8888/tcp`,
        `${controlPort}:8000/tcp`,
      ],
      restart: 'unless-stopped',
    };
  });

  // Add gluetun-webui for monitoring
  if (config.tunnels.length > 0) {
    const webuiEnv = {};
    config.tunnels.forEach((tunnel, i) => {
      webuiEnv[`GLUETUN_${i + 1}_URL`] = `http://gluetun-${tunnel.name}:8000`;
      webuiEnv[`GLUETUN_${i + 1}_NAME`] = tunnel.displayName || tunnel.name;
    });

    services['gluetun-webui'] = {
      image: 'scuzza/gluetun-webui:latest',
      container_name: 'gluetun-webui',
      environment: webuiEnv,
      ports: [`${config.webUiPort}:3000/tcp`],
      restart: 'unless-stopped',
    };
  }

  return { services };
}

// --- API Routes ---

app.get('/api/regions', (req, res) => {
  res.json(scanOvpnConfigs());
});

app.get('/api/config', (req, res) => {
  res.json(loadConfig());
});

app.post('/api/config', async (req, res) => {
  const config = req.body;
  saveConfig(config);

  await generateOvpnConfigs(config.tunnels);

  const compose = generateCompose(config);
  const yamlStr = yaml.dump(compose, { lineWidth: -1, noRefs: true });
  fs.writeFileSync(COMPOSE_FILE, yamlStr);

  res.json({ ok: true, compose: yamlStr });
});

app.get('/api/credentials', (req, res) => {
  const creds = readCredentials();
  res.json({ user: creds.user, hasPassword: !!creds.password });
});

app.post('/api/credentials', (req, res) => {
  const { user, password } = req.body;
  writeCredentials(user, password);
  res.json({ ok: true });
});

app.get('/api/status', (req, res) => {
  try {
    const result = execSync(
      'docker ps --format "{{.Names}}|{{.Status}}|{{.Ports}}" --filter "name=gluetun"',
      { timeout: 10000 }
    ).toString().trim();
    const containers = result ? result.split('\n').map(line => {
      const parts = line.split('|');
      return { name: parts[0], status: parts[1], ports: parts[2] || '' };
    }) : [];
    res.json(containers);
  } catch {
    res.json([]);
  }
});

app.get('/api/tunnel/:name/ip', async (req, res) => {
  const config = loadConfig();
  const idx = config.tunnels.findIndex(t => t.name === req.params.name);
  if (idx === -1) return res.status(404).json({ error: 'Tunnel not found' });

  const controlPort = config.controlBasePort + idx;
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    const controlHost = IS_DOCKER ? 'host.docker.internal' : 'localhost';
    const response = await fetch(`http://${controlHost}:${controlPort}/v1/publicip/ip`, {
      signal: controller.signal,
    });
    clearTimeout(timeout);
    const data = await response.json();
    res.json(data);
  } catch (e) {
    res.json({ error: 'Tunnel not reachable' });
  }
});

let lastDeployLog = '';

app.post('/api/apply', (req, res) => {
  lastDeployLog = 'Starting deploy...\n';
  try {
    const downOutput = execSync(`docker compose -p ${COMPOSE_PROJECT} down --remove-orphans 2>&1`, {
      cwd: PROJECT_ROOT, timeout: 60000, encoding: 'utf8'
    });
    lastDeployLog += 'Down: ' + downOutput + '\n';
  } catch (e) {
    lastDeployLog += 'Down (ignored): ' + (e.stderr || e.message) + '\n';
  }

  // Remove any stale containers with matching names to prevent conflicts
  const config = loadConfig();
  const containerNames = config.tunnels.map(t => `gluetun-${t.name}`).concat(['gluetun-webui']);
  for (const name of containerNames) {
    try {
      execSync(`docker rm -f ${name} 2>&1`, { timeout: 10000, encoding: 'utf8' });
    } catch {}
  }

  const child = exec(`docker compose -p ${COMPOSE_PROJECT} up -d --pull always 2>&1`, { cwd: PROJECT_ROOT });
  child.stdout?.on('data', (data) => { lastDeployLog += data; console.log(data); });
  child.stderr?.on('data', (data) => { lastDeployLog += data; console.error(data); });
  child.on('close', (code) => {
    lastDeployLog += `\nDocker compose exited with code ${code}\n`;
  });
  res.json({ ok: true, message: 'Docker compose up started' });
});

app.get('/api/deploy-log', (req, res) => {
  res.json({ log: lastDeployLog });
});

app.post('/api/stop', (req, res) => {
  try {
    execSync(`docker compose -p ${COMPOSE_PROJECT} down --remove-orphans`, { cwd: PROJECT_ROOT, timeout: 60000 });
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Serve static frontend
app.use(express.static(path.join(__dirname, 'public')));
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

const PORT = process.env.PORT || 8080;
const server = app.listen(PORT, '0.0.0.0', () => {
  console.log(`VPN Proxy Manager running on http://localhost:${PORT}`);
});

// Graceful shutdown
function shutdown(signal) {
  console.log(`${signal} received, shutting down...`);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 5000);
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

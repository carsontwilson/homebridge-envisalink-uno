import { HomebridgePluginUiServer, RequestError } from '@homebridge/plugin-ui-utils';
import http from 'node:http';

type SensorType = 'contact' | 'motion' | 'smoke' | 'co';

interface DiscoveredZone {
  zoneNumber: number;
  name: string;
  state: 'OPEN' | 'CLOSED';
  sensorType: SensorType;
}

interface DiscoveredSystem {
  partitionName: string;
  zones: DiscoveredZone[];
}

function decodeEntities(text: string): string {
  return text
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, '\'')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

/** A starting guess from the zone name; the user can change it before saving. */
function guessSensorType(name: string): SensorType {
  const lower = name.toLowerCase();
  if (/motio|pir/.test(lower)) {
    return 'motion';
  }
  if (/smok|fire/.test(lower)) {
    return 'smoke';
  }
  if (/\bco\b|carbon/.test(lower)) {
    return 'co';
  }
  return 'contact';
}

/**
 * Zones appear as `<SPAN TITLE="CLOSED: 67 Minutes Ago Back Door">2</SPAN>`:
 * state, an optional time since the last change, then the zone name.
 */
function parseStatusPage(html: string): DiscoveredSystem {
  const zones: DiscoveredZone[] = [];
  const zonePattern = /TITLE="(OPEN|CLOSED):([^"]*)">(\d+)</gi;
  for (const match of html.matchAll(zonePattern)) {
    const state = match[1].toUpperCase() as 'OPEN' | 'CLOSED';
    const zoneNumber = parseInt(match[3], 10);
    const name = decodeEntities(match[2])
      .replace(/^\s*\d+\s+(Seconds?|Minutes?|Hours?|Days?)\s+Ago/i, '')
      .trim() || `Zone ${zoneNumber}`;
    zones.push({ zoneNumber, name, state, sensorType: guessSensorType(name) });
  }
  return { partitionName: 'Home', zones };
}

/** Reads the UNO's status page (HTTP basic auth, user "user") and lists its zones. */
function discoverSystem(host: string, password: string): Promise<DiscoveredSystem> {
  return new Promise((resolve, reject) => {
    const credentials = Buffer.from(`user:${password}`).toString('base64');
    const req = http.request({
      hostname: host,
      port: 80,
      path: '/',
      method: 'GET',
      headers: { Authorization: `Basic ${credentials}` },
      timeout: 10_000,
    }, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        reject(new RequestError(res.statusCode === 401
          ? 'Authentication failed: check the password'
          : `The UNO at ${host} answered HTTP ${res.statusCode}`, {}));
        return;
      }
      res.setEncoding('utf8');
      let body = '';
      res.on('data', (chunk: string) => {
        body += chunk;
      });
      res.on('end', () => resolve(parseStatusPage(body)));
    });
    req.on('error', (err: NodeJS.ErrnoException) => {
      switch (err.code) {
        case 'ENOTFOUND':
        case 'ECONNREFUSED':
        case 'EHOSTUNREACH':
          reject(new RequestError(`Could not reach an EnvisaLink UNO at ${host}: check the IP address`, {}));
          break;
        default:
          reject(new RequestError(`Could not connect to ${host}: ${err.message}`, {}));
      }
    });
    req.on('timeout', () => {
      req.destroy();
      reject(new RequestError(`Timed out connecting to ${host}: check the IP address and network`, {}));
    });
    req.end();
  });
}

class UnoUiServer extends HomebridgePluginUiServer {
  constructor() {
    super();
    this.onRequest('/discover', async (payload: { host?: string; password?: string }) => {
      const host = payload.host?.trim();
      const password = payload.password;
      if (!host || !password) {
        throw new RequestError('Enter the IP address and password first', {});
      }
      return discoverSystem(host, password);
    });
    this.ready();
  }
}

new UnoUiServer();

const dotenv = require('dotenv');
const path = require('path');
const readline = require('readline');

dotenv.config({ path: path.resolve(process.cwd(), '.env') });

const BASE_URL = (process.env.SIM_API_URL || `http://127.0.0.1:${process.env.PORT || 3001}`).replace(/\/$/, '');
const DEVICE_ID = process.env.SIM_DEVICE_ID || 'DEV-BAND-001';
const DEVICE_TOKEN = process.env.SIM_DEVICE_TOKEN || process.env.SEED_DEVICE_TOKEN_1 || '';

if (!DEVICE_TOKEN) {
  console.error(
    'Missing device token. Set SIM_DEVICE_TOKEN or SEED_DEVICE_TOKEN_1 in .env or your environment.'
  );
  process.exit(1);
}

let state = {
  batteryLevel: 88,
  csq: 24,
  gpsFix: true,
  firmwareVersion: 'fw-1.4.2',
  latitude: 37.7793,
  longitude: -122.4193,
  lastAlertId: null,
};

async function postDevice(endpoint, body) {
  const res = await fetch(`${BASE_URL}/api/v1/devices/${encodeURIComponent(DEVICE_ID)}${endpoint}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${DEVICE_TOKEN}`,
    },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = text;
  }
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}: ${JSON.stringify(json)}`);
  }
  return json;
}

async function sendHeartbeat() {
  state.batteryLevel = Math.max(5, state.batteryLevel - (Math.random() > 0.7 ? 1 : 0));
  state.csq = Math.min(31, Math.max(8, state.csq + Math.floor(Math.random() * 3 - 1)));
  state.latitude += (Math.random() - 0.5) * 0.00025;
  state.longitude += (Math.random() - 0.5) * 0.00025;

  const payload = {
    batteryLevel: state.batteryLevel,
    signalStrengthCsq: state.csq,
    gpsFix: state.gpsFix,
    firmwareVersion: state.firmwareVersion,
    latitude: Number(state.latitude.toFixed(6)),
    longitude: Number(state.longitude.toFixed(6)),
    recordedAt: new Date().toISOString(),
  };

  const res = await postDevice('/heartbeat', payload);
  console.log(`[SIM ${DEVICE_ID}] Heartbeat sent -> battery=${payload.batteryLevel}% csq=${payload.signalStrengthCsq} at ${res.recordedAt}`);
}

async function triggerAlert() {
  const payload = {
    clientAlertId: `sim-${Date.now()}`,
    triggerTime: new Date().toISOString(),
    latitude: Number(state.latitude.toFixed(6)),
    longitude: Number(state.longitude.toFixed(6)),
    gpsFix: state.gpsFix,
    deliveryResults: [
      { contactName: 'Primary Guardian', phoneMasked: '***4821', status: 'sent', retryCount: 0 },
      { contactName: 'Secondary Contact', phoneMasked: '***9314', status: 'retrying', retryCount: 2 },
    ],
  };

  const res = await postDevice('/alerts', payload);
  state.lastAlertId = res.alertId;
  console.log(`[SIM ${DEVICE_ID}] PANIC ALERT triggered! alertId=${res.alertId}`);
  return res.alertId;
}

async function cancelLastAlert() {
  if (!state.lastAlertId) {
    console.log(`[SIM ${DEVICE_ID}] No active simulated alertId to cancel.`);
    return;
  }
  const res = await postDevice(`/alerts/${state.lastAlertId}/cancel`, {
    cancelledAt: new Date().toISOString(),
    reason: 'Simulated long-press cancellation from wearable',
  });
  console.log(`[SIM ${DEVICE_ID}] Alert ${res.alertId} cancelled.`);
  state.lastAlertId = null;
}

async function runDemoSequence() {
  console.log(`[SIM] Running automated demo sequence against ${BASE_URL} for ${DEVICE_ID}`);
  await sendHeartbeat();
  await new Promise((r) => setTimeout(r, 1500));
  await triggerAlert();
  console.log('[SIM] Alert is active on console. Waiting 12s before simulating long-press cancel...');
  await new Promise((r) => setTimeout(r, 12000));
  try {
    await cancelLastAlert();
  } catch (err) {
    console.log(`[SIM] Cancel skipped/already handled on dashboard: ${err.message}`);
  }
  console.log('[SIM] Demo sequence finished.');
}

async function runInteractive() {
  console.log(`Student Safety Device Simulator (${DEVICE_ID} -> ${BASE_URL})`);
  console.log('Commands: [h] heartbeat | [a] trigger panic alert | [c] cancel last alert | [d] demo sequence | [q] quit');

  await sendHeartbeat().catch((e) => console.error('Initial heartbeat failed:', e.message));
  const hbTimer = setInterval(() => {
    sendHeartbeat().catch((e) => console.error('Heartbeat error:', e.message));
  }, 15000);

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  rl.on('line', async (line) => {
    const cmd = line.trim().toLowerCase();
    try {
      if (cmd === 'h' || cmd === 'heartbeat') {
        await sendHeartbeat();
      } else if (cmd === 'a' || cmd === 'alert') {
        await triggerAlert();
      } else if (cmd === 'c' || cmd === 'cancel') {
        await cancelLastAlert();
      } else if (cmd === 'd' || cmd === 'demo') {
        await runDemoSequence();
      } else if (cmd === 'q' || cmd === 'quit') {
        clearInterval(hbTimer);
        rl.close();
        process.exit(0);
      } else {
        console.log('Unknown command. Use h, a, c, d, or q.');
      }
    } catch (err) {
      console.error('[SIM ERROR]', err.message);
    }
  });
}

const args = process.argv.slice(2);
if (args.includes('--demo')) {
  runDemoSequence().catch((err) => {
    console.error('[SIM ERROR]', err.message);
    process.exit(1);
  });
} else {
  runInteractive();
}

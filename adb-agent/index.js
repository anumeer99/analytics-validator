const deviceManager = require('./device-manager');
const logcatParser = require('./logcat-parser');
const firebaseDebug = require('./firebase-debug');
const AgentWebSocketClient = require('./websocket-client');

const SERVER_URL = process.env.SERVER_URL || 'ws://localhost:3000/agent';
const PACKAGE_NAME = process.env.PACKAGE_NAME || 'com.example.firebaseanalyticsdemo';
const POLL_INTERVAL = parseInt(process.env.POLL_INTERVAL || '5000', 10);

let capturing = false;
let eventCount = 0;

console.log('\n  Analytics Validator — ADB Bridge Agent');
console.log(`  Server: ${SERVER_URL}`);
console.log(`  Package: ${PACKAGE_NAME}`);
console.log('  -----------------------------------------\n');

firebaseDebug.setPackage(PACKAGE_NAME);

const wsClient = new AgentWebSocketClient(SERVER_URL);

wsClient.on('connected', () => {
  const devices = deviceManager.getDevices();
  if (devices.length > 0) {
    wsClient.setDeviceInfo(devices[0]);
  }
});

wsClient.on('start-capture', async (msg) => {
  await startCapture();
});

wsClient.on('stop-capture', async (msg) => {
  await stopCapture();
});

deviceManager.on('device:connected', async (device) => {
  console.log(`\n[Agent] Device connected: ${device.model || device.serial}`);
  console.log(`[Agent] Connection: ${device.connectionType}`);

  wsClient.setDeviceInfo(device);

  if (!capturing) {
    console.log('[Agent] Auto-starting capture...');
    await startCapture();
  }
});

deviceManager.on('device:disconnected', async (device) => {
  console.log(`\n[Agent] Device disconnected: ${device.model || device.serial}`);

  if (capturing) {
    await stopCapture();
  }
});

async function startCapture() {
  if (capturing) return;

  const device = deviceManager.getFirstDevice();
  if (!device) {
    console.log('[Agent] No device connected. Waiting...');
    return;
  }

  console.log(`\n[Agent] Starting capture on ${device.model || device.serial}...`);

  const debugEnabled = await firebaseDebug.enableDebug(device.serial);
  if (!debugEnabled) {
    console.error('[Agent] Failed to enable Firebase debug mode');
    return;
  }

  firebaseDebug.clearLogcat(device.serial);
  await new Promise(r => setTimeout(r, 500));

  firebaseDebug.startLogcat(device.serial, (line) => {
    const parsed = logcatParser.parseAndFilter(line);
    if (!parsed) return;

    eventCount++;

    const eventData = {
      eventName: parsed.eventName,
      parameters: parsed.parameters,
      device: {
        serial: device.serial,
        model: device.model,
        packageName: PACKAGE_NAME
      }
    };

    console.log(`[Agent] Event #${eventCount}: ${parsed.eventName} ${JSON.stringify(parsed.parameters)}`);

    wsClient.sendEvent(eventData);
  });

  capturing = true;
  console.log('[Agent] Capture started');
}

async function stopCapture() {
  if (!capturing) return;

  const device = deviceManager.getFirstDevice();
  if (device) {
    await firebaseDebug.disableDebug(device.serial);
  }

  firebaseDebug.stopLogcat();
  capturing = false;
  console.log(`[Agent] Capture stopped (${eventCount} events captured)`);
}

process.on('SIGINT', async () => {
  console.log('\n[Agent] Shutting down...');
  await stopCapture();
  wsClient.disconnect();
  deviceManager.stopPolling();
  process.exit(0);
});

process.on('SIGTERM', async () => {
  await stopCapture();
  wsClient.disconnect();
  deviceManager.stopPolling();
  process.exit(0);
});

wsClient.connect();
deviceManager.startPolling(POLL_INTERVAL);

console.log('[Agent] Waiting for device connection...\n');

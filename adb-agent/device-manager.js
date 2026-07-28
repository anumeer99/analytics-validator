const { execSync, exec } = require('child_process');
const EventEmitter = require('events');

class DeviceManager extends EventEmitter {
  constructor() {
    super();
    this.knownDevices = new Map();
    this.polling = false;
    this.pollInterval = null;
    this._adbPath = 'adb';
  }

  detectAll() {
    try {
      const output = execSync('adb devices -l', { encoding: 'utf-8', timeout: 5000 });
      const lines = output.trim().split('\n').slice(1);

      const currentDevices = new Map();

      for (const line of lines) {
        if (!line.trim() || line.includes('List of devices')) continue;

        const parts = line.trim().split(/\s+/);
        const serial = parts[0];
        if (!serial || serial === '*') continue;

        const info = {
          serial,
          status: parts[1] || 'unknown',
          model: this._extractField(line, 'model'),
          product: this._extractField(line, 'product'),
          transportId: this._extractField(line, 'transport_id'),
          connectionType: this._detectConnectionType(serial)
        };

        currentDevices.set(serial, info);
      }

      for (const [serial, info] of currentDevices) {
        if (!this.knownDevices.has(serial)) {
          console.log(`[DeviceManager] Device connected: ${info.model || info.serial} (${info.connectionType})`);
          this.emit('device:connected', info);
        }
      }

      for (const [serial, info] of this.knownDevices) {
        if (!currentDevices.has(serial)) {
          console.log(`[DeviceManager] Device disconnected: ${info.model || info.serial}`);
          this.emit('device:disconnected', info);
        }
      }

      this.knownDevices = currentDevices;
      return Array.from(currentDevices.values());
    } catch (e) {
      console.error(`[DeviceManager] Detection failed: ${e.message}`);
      return [];
    }
  }

  _extractField(line, fieldName) {
    const regex = new RegExp(`${fieldName}:(\\S+)`);
    const match = line.match(regex);
    return match ? match[1] : null;
  }

  _detectConnectionType(serial) {
    if (/^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}(:\d+)?$/.test(serial)) {
      return 'wireless';
    }
    return 'usb';
  }

  startPolling(intervalMs = 5000) {
    if (this.polling) return;
    this.polling = true;

    this.detectAll();

    this.pollInterval = setInterval(() => {
      this.detectAll();
    }, intervalMs);

    console.log(`[DeviceManager] Polling every ${intervalMs / 1000}s`);
  }

  stopPolling() {
    if (this.pollInterval) {
      clearInterval(this.pollInterval);
      this.pollInterval = null;
    }
    this.polling = false;
  }

  getDevices() {
    return Array.from(this.knownDevices.values());
  }

  getFirstDevice() {
    const devices = this.getDevices();
    return devices.length > 0 ? devices[0] : null;
  }

  connectWireless(ipPort) {
    return new Promise((resolve, reject) => {
      exec(`adb connect ${ipPort}`, { timeout: 10000 }, (err, stdout, stderr) => {
        if (err) {
          reject(new Error(`Failed to connect: ${stderr || err.message}`));
          return;
        }

        if (stdout.includes('connected')) {
          console.log(`[DeviceManager] Connected to ${ipPort}`);
          this.detectAll();
          resolve(true);
        } else {
          reject(new Error(`Connection failed: ${stdout}`));
        }
      });
    });
  }
}

module.exports = new DeviceManager();

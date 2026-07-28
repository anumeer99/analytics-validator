const { exec, execSync } = require('child_process');

const DEFAULT_PACKAGE = 'com.example.firebaseanalyticsdemo';

class FirebaseDebugController {
  constructor() {
    this.logcatProcess = null;
    this.packageName = DEFAULT_PACKAGE;
    this.isDebugEnabled = false;
  }

  setPackage(packageName) {
    this.packageName = packageName;
  }

  _run(command, timeout = 10000) {
    return new Promise((resolve, reject) => {
      exec(command, { timeout, encoding: 'utf-8' }, (err, stdout, stderr) => {
        if (err) {
          reject(new Error(stderr || err.message));
        } else {
          resolve(stdout.trim());
        }
      });
    });
  }

  _runSync(command) {
    try {
      return execSync(command, { encoding: 'utf-8', timeout: 10000 }).trim();
    } catch (e) {
      return null;
    }
  }

  async enableDebug(serial = null) {
    const deviceFlag = serial ? `-s ${serial}` : '';

    try {
      await this._run(`adb ${deviceFlag} shell setprop debug.firebase.analytics.app ${this.packageName}`);
      await this._run(`adb ${deviceFlag} shell setprop log.tag.FA VERBOSE`);
      await this._run(`adb ${deviceFlag} shell setprop log.tag.FA-SVC VERBOSE`);

      this.isDebugEnabled = true;
      console.log(`[FirebaseDebug] Debug mode enabled for ${this.packageName}`);
      return true;
    } catch (e) {
      console.error(`[FirebaseDebug] Failed to enable debug: ${e.message}`);
      return false;
    }
  }

  async disableDebug(serial = null) {
    const deviceFlag = serial ? `-s ${serial}` : '';

    try {
      await this._run(`adb ${deviceFlag} shell setprop debug.firebase.analytics.app .none.`);

      this.isDebugEnabled = false;
      console.log(`[FirebaseDebug] Debug mode disabled`);
      return true;
    } catch (e) {
      console.error(`[FirebaseDebug] Failed to disable debug: ${e.message}`);
      return false;
    }
  }

  startLogcat(serial = null, onLine) {
    if (this.logcatProcess) {
      this.stopLogcat();
    }

    const deviceFlag = serial ? `-s ${serial}` : '';
    const cmd = `adb ${deviceFlag} logcat -s FA:V FA-SVC:V`;

    console.log(`[FirebaseDebug] Starting logcat: ${cmd}`);

    this.logcatProcess = exec(cmd, {
      encoding: 'utf-8',
      env: { ...process.env, FORCE_COLOR: '0' },
      maxBuffer: 1024 * 1024
    });

    let buffer = '';

    this.logcatProcess.stdout.on('data', (chunk) => {
      buffer += chunk;
      const lines = buffer.split('\n');
      buffer = lines.pop();

      for (const line of lines) {
        if (line.trim()) {
          onLine(line);
        }
      }
    });

    this.logcatProcess.stderr.on('data', (data) => {
      const msg = data.toString().trim();
      if (msg && !msg.includes('waiting for')) {
        console.error(`[FirebaseDebug] stderr: ${msg}`);
      }
    });

    this.logcatProcess.on('exit', (code) => {
      console.log(`[FirebaseDebug] Logcat exited with code ${code}`);
      this.logcatProcess = null;
    });

    this.logcatProcess.on('error', (err) => {
      console.error(`[FirebaseDebug] Logcat error: ${err.message}`);
      this.logcatProcess = null;
    });

    return true;
  }

  stopLogcat() {
    if (this.logcatProcess) {
      this.logcatProcess.kill();
      this.logcatProcess = null;
      console.log(`[FirebaseDebug] Logcat stopped`);
    }
  }

  clearLogcat(serial = null) {
    const deviceFlag = serial ? `-s ${serial}` : '';
    try {
      this._runSync(`adb ${deviceFlag} logcat -c`);
      console.log(`[FirebaseDebug] Logcat cleared`);
    } catch (e) {
      console.error(`[FirebaseDebug] Failed to clear logcat: ${e.message}`);
    }
  }
}

module.exports = new FirebaseDebugController();

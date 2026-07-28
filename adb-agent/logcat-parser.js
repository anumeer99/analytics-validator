const FIREBASE_INTERNAL_PARAMS = [
  '_o', '_r', '_dbg', '_sc', '_si', '_et', '_st',
  '_npa', '_nd', '_nmid', '_nmc', '_ndt'
];

class LogcatParser {
  constructor() {
    this.eventRegex = /Logging event \(FE\):\s*(\w+),\s*Bundle\[\{(.*)\}\]/;
    this.screenRegex = /Logging screen view with name.*?:\s*(.+?),\s*(.+)/;
    this.ecommerceRegex = /Logging event \(FE\):\s*(\w+),\s*Bundle\[\{([\s\S]*)\}\]/;
  }

  parseLine(line) {
    const match = line.match(this.eventRegex);
    if (!match) return null;

    const eventName = match[1];
    const bundleContent = match[2];

    const parameters = this._parseBundle(bundleContent);

    return { eventName, parameters };
  }

  _parseBundle(bundleContent) {
    const params = {};

    if (!bundleContent || bundleContent.trim() === '') return params;

    const pairs = this._splitBundlePairs(bundleContent);

    for (const pair of pairs) {
      const eqIndex = pair.indexOf('=');
      if (eqIndex === -1) continue;

      const key = pair.substring(0, eqIndex).trim();
      let value = pair.substring(eqIndex + 1).trim();

      if (!key) continue;

      value = this._coerceValue(value);

      params[key] = value;
    }

    return params;
  }

  _splitBundlePairs(content) {
    const pairs = [];
    let current = '';
    let depth = 0;

    for (let i = 0; i < content.length; i++) {
      const ch = content[i];

      if (ch === '{') depth++;
      else if (ch === '}') depth--;
      else if (ch === ',' && depth === 0) {
        pairs.push(current.trim());
        current = '';
        continue;
      }

      current += ch;
    }

    if (current.trim()) {
      pairs.push(current.trim());
    }

    return pairs;
  }

  _coerceValue(value) {
    if (value === 'true') return true;
    if (value === 'false') return false;
    if (value === 'null' || value === '(null)') return null;

    if (/^-?\d+$/.test(value)) {
      const n = parseInt(value, 10);
      if (n >= Number.MIN_SAFE_INTEGER && n <= Number.MAX_SAFE_INTEGER) return n;
    }

    if (/^-?\d+\.\d+$/.test(value)) {
      return parseFloat(value);
    }

    return value;
  }

  filterInternalParams(params) {
    const filtered = {};
    for (const [key, value] of Object.entries(params)) {
      if (!FIREBASE_INTERNAL_PARAMS.includes(key)) {
        filtered[key] = value;
      }
    }
    return filtered;
  }

  parseAndFilter(line) {
    const parsed = this.parseLine(line);
    if (!parsed) return null;

    return {
      eventName: parsed.eventName,
      parameters: this.filterInternalParams(parsed.parameters)
    };
  }
}

module.exports = new LogcatParser();

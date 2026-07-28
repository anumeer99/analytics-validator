const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const { WebSocketServer } = require('ws');
const multer = require('multer');
const XLSX = require('xlsx');
const ExcelJS = require('exceljs');
const fs = require('fs');
const path = require('path');

const app = express();
const server = http.createServer(app);

const io = new Server(server, {
  cors: { origin: '*' }
});

const agentWss = new WebSocketServer({ noServer: true });

// Log all TCP connections
server.on('connection', (conn, info) => {
  console.log(`[DIAG] TCP connection from ${conn.remoteAddress}`);
});

const PORT = process.env.PORT || 3000;
const DATA_DIR = path.join(__dirname, 'data');
const SESSIONS_FILE = path.join(DATA_DIR, 'sessions.json');
const upload = multer({ dest: path.join(DATA_DIR, 'uploads') });

if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}
if (!fs.existsSync(path.join(DATA_DIR, 'uploads'))) {
  fs.mkdirSync(path.join(DATA_DIR, 'uploads'), { recursive: true });
}

// --- Session & Event Storage ---

let sessions = {};
let activeSessionId = null;
let expectedEvents = null;
let rawUploadedRows = null;
let uploadedFileName = null;

function loadSessions() {
  try {
    if (fs.existsSync(SESSIONS_FILE)) {
      const raw = fs.readFileSync(SESSIONS_FILE, 'utf-8');
      const data = JSON.parse(raw);
      sessions = data.sessions || data;
      activeSessionId = data.activeSessionId || null;
    }
  } catch (e) {
    console.error('Failed to load sessions:', e.message);
    sessions = {};
  }
}

function saveSessions() {
  try {
    fs.writeFileSync(SESSIONS_FILE, JSON.stringify({
      sessions,
      activeSessionId
    }, null, 2));
  } catch (e) {
    console.error('Failed to save sessions:', e.message);
  }
}

function createSession(name) {
  const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  sessions[id] = {
    id,
    name: name || `Session ${Object.keys(sessions).length + 1}`,
    createdAt: new Date().toISOString(),
    events: [],
    status: 'active'
  };
  activeSessionId = id;
  saveSessions();
  return sessions[id];
}

function endSession(id) {
  if (sessions[id]) {
    sessions[id].status = 'ended';
    sessions[id].endedAt = new Date().toISOString();
    if (activeSessionId === id) activeSessionId = null;
    saveSessions();
  }
  return sessions[id];
}

function addEvent(sessionId, event) {
  if (!sessions[sessionId]) return null;
  const entry = {
    eventName: event.eventName,
    parameters: event.parameters,
    device: event.device || null,
    source: event.source || 'websocket',
    receivedAt: new Date().toISOString(),
    serverTimestamp: Date.now()
  };
  sessions[sessionId].events.push(entry);
  saveSessions();
  return entry;
}

function resetSessions() {
  sessions = {};
  activeSessionId = null;
  expectedEvents = null;
  rawUploadedRows = null;
  uploadedFileName = null;
  saveSessions();
}

loadSessions();

// --- CSV/Excel Parsing ---

function parseUploadedFile(filePath, originalName) {
  const ext = path.extname(originalName).toLowerCase();
  let rows;

  if (ext === '.csv') {
    const wb = XLSX.readFile(filePath);
    rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]]);
  } else if (ext === '.xlsx' || ext === '.xls') {
    const wb = XLSX.readFile(filePath);
    rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]]);
  } else {
    throw new Error('Unsupported file type. Use CSV or Excel (.xlsx/.xls)');
  }

  const raw = rows.map(row => {
    const normalized = {};
    for (const [key, value] of Object.entries(row)) {
      normalized[key.trim().toLowerCase()] = typeof value === 'string' ? value.trim() : value;
    }
    return {
      _raw: row,
      screen: normalized['screen'] || '',
      eventName: normalized['event name'] || normalized['eventname'] || normalized['event_name'] || '',
      trigger: normalized['trigger'] || '',
      parameters: normalized['parameters'] || ''
    };
  }).filter(e => e.eventName);

  return raw;
}

function validateEvents(actualEvents, expected) {
  if (!expected || expected.length === 0) return null;

  const expectedMap = {};
  for (const exp of expected) {
    expectedMap[exp.eventName] = exp;
  }

  const actualMap = {};
  for (const act of actualEvents) {
    if (!actualMap[act.eventName]) {
      actualMap[act.eventName] = [];
    }
    actualMap[act.eventName].push(act);
  }

  // Missing events (in spec but not fired)
  const missing = expected.filter(exp => !actualMap[exp.eventName]);

  // Unexpected events (fired but not in spec)
  const unexpected = actualEvents.filter(act => !expectedMap[act.eventName]);

  // Parameter mismatches
  const paramMismatches = [];
  for (const exp of expected) {
    if (!actualMap[exp.eventName]) continue;

    const expectedParams = exp.parameters
      ? exp.parameters.split(',').map(p => p.trim()).filter(Boolean)
      : [];

    const actualEntry = actualMap[exp.eventName][0];
    const actualParams = actualEntry.parameters
      ? Object.keys(actualEntry.parameters).filter(k => k !== 'receivedAt' && k !== 'serverTimestamp')
      : [];

    const missingParams = expectedParams.filter(p => !actualParams.includes(p));
    const extraParams = actualParams.filter(p => !expectedParams.includes(p));

    if (missingParams.length > 0 || extraParams.length > 0) {
      paramMismatches.push({
        eventName: exp.eventName,
        expectedParams,
        actualParams,
        missingParams,
        extraParams
      });
    }
  }

  // Per-screen coverage
  const screenStats = {};
  for (const exp of expected) {
    if (!screenStats[exp.screen]) {
      screenStats[exp.screen] = { total: 0, fired: 0, missing: 0 };
    }
    screenStats[exp.screen].total++;
    if (actualMap[exp.eventName]) {
      screenStats[exp.screen].fired++;
    } else {
      screenStats[exp.screen].missing++;
    }
  }

  return {
    totalExpected: expected.length,
    totalFired: Object.keys(actualMap).filter(k => expectedMap[k]).length,
    totalUnexpected: unexpected.length,
    missing,
    unexpected,
    paramMismatches,
    screenStats
  };
}

// --- Express Routes ---

app.use(express.static(path.join(__dirname, 'public')));
app.use(express.json());

app.get('/api/sessions', (req, res) => {
  const list = Object.values(sessions).map(s => ({
    id: s.id,
    name: s.name,
    createdAt: s.createdAt,
    endedAt: s.endedAt,
    status: s.status,
    eventCount: s.events.length
  }));
  res.json(list);
});

app.get('/api/sessions/:id', (req, res) => {
  const session = sessions[req.params.id];
  if (!session) return res.status(404).json({ error: 'Session not found' });
  res.json(session);
});

app.post('/api/sessions', (req, res) => {
  const session = createSession(req.body.name);
  io.emit('session:created', { id: session.id, name: session.name });
  res.json(session);
});

app.post('/api/sessions/:id/end', (req, res) => {
  const session = endSession(req.params.id);
  if (!session) return res.status(404).json({ error: 'Session not found' });
  io.emit('session:ended', { id: session.id });
  res.json(session);
});

app.post('/api/sessions/reset', (req, res) => {
  resetSessions();
  io.emit('session:reset');
  res.json({ ok: true });
});

app.get('/api/active-session', (req, res) => {
  if (activeSessionId && sessions[activeSessionId]) {
    res.json(sessions[activeSessionId]);
  } else {
    res.json(null);
  }
});

app.get('/api/agent-status', (req, res) => {
  res.json({ connected: agentConnected, device: agentDeviceInfo });
});

// --- Upload Expected Events File ---

app.post('/api/upload', upload.single('file'), (req, res) => {
  if (!req.file) {
    return res.status(400).json({ error: 'No file uploaded' });
  }

  try {
    const parsed = parseUploadedFile(req.file.path, req.file.originalname);
    expectedEvents = parsed.map(({ _raw, ...rest }) => rest);
    rawUploadedRows = parsed;
    uploadedFileName = req.file.originalname;
    fs.unlinkSync(req.file.path);
    res.json({
      ok: true,
      fileName: req.file.originalname,
      eventCount: expectedEvents.length,
      events: expectedEvents
    });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

app.get('/api/expected-events', (req, res) => {
  if (!expectedEvents) {
    return res.json(null);
  }
  res.json(expectedEvents);
});

// --- Validation Endpoint ---

app.get('/api/validate', (req, res) => {
  if (!expectedEvents) {
    return res.status(400).json({ error: 'No expected events loaded. Upload a CSV/Excel file first.' });
  }

  const session = activeSessionId ? sessions[activeSessionId] : null;
  const actualEvents = session ? session.events : [];

  const results = validateEvents(actualEvents, expectedEvents);
  res.json(results);
});

// --- Report Generation Endpoint ---

app.get('/api/report', async (req, res) => {
  if (!rawUploadedRows || rawUploadedRows.length === 0) {
    return res.status(400).json({ error: 'No expected events loaded. Upload a CSV/Excel file first.' });
  }

  const sessionId = req.query.session;
  const targetSession = sessionId ? sessions[sessionId] : (activeSessionId ? sessions[activeSessionId] : null);

  const actualEvents = targetSession ? targetSession.events : [];

  const actualByName = {};
  for (const evt of actualEvents) {
    if (!actualByName[evt.eventName]) {
      actualByName[evt.eventName] = [];
    }
    actualByName[evt.eventName].push(evt);
  }

  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Analytics Report');

  const origColumns = Object.keys(rawUploadedRows[0]._raw);
  const originalHeaders = origColumns.filter(c => c.trim().toLowerCase() !== 'event name' && c.trim().toLowerCase() !== 'eventname');
  const eventColName = origColumns.find(c => c.trim().toLowerCase() === 'event name' || c.trim().toLowerCase() === 'eventname') || 'Event Name';

  const allHeaders = [...originalHeaders, eventColName, 'Status', 'Trigger Timestamp', 'Device', 'Validation Notes'];

  sheet.columns = allHeaders.map((h, i) => ({
    header: h,
    key: h,
    width: i === allHeaders.length - 1 ? 40 : (i === allHeaders.length - 2 ? 18 : (i === allHeaders.length - 3 ? 18 : (i === allHeaders.length - 4 ? 15 : 18)))
  }));

  const headerRow = sheet.getRow(1);
  headerRow.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  headerRow.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF455A64' } };
  headerRow.alignment = { vertical: 'middle', horizontal: 'center' };
  headerRow.height = 24;

  for (let i = 1; i <= allHeaders.length; i++) {
    headerRow.getCell(i).border = {
      top: { style: 'thin', color: { argb: 'FFB0BEC5' } },
      left: { style: 'thin', color: { argb: 'FFB0BEC5' } },
      bottom: { style: 'thin', color: { argb: 'FFB0BEC5' } },
      right: { style: 'thin', color: { argb: 'FFB0BEC5' } }
    };
  }

  const triggeredStyle = {
    fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF4CAF50' } },
    font: { bold: true, color: { argb: 'FFFFFFFF' } },
    alignment: { vertical: 'middle', horizontal: 'center' }
  };

  const notTriggeredStyle = {
    fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFF5252' } },
    font: { bold: true, color: { argb: 'FFFFFFFF' } },
    alignment: { vertical: 'middle', horizontal: 'center' }
  };

  for (const row of rawUploadedRows) {
    const matches = actualByName[row.eventName] || [];
    const isTriggered = matches.length > 0;

    const rowData = {};
    for (const col of originalHeaders) {
      rowData[col] = row._raw[col] || '';
    }
    rowData[eventColName] = row._raw[eventColName] || row.eventName;

    if (isTriggered) {
      rowData['Status'] = 'Triggered';
      rowData['Trigger Timestamp'] = matches[0].receivedAt ? new Date(matches[0].receivedAt).toLocaleTimeString() : '';
      const device = matches[0].device;
      rowData['Device'] = device ? (device.model || device.serial || '') : '';
      const paramKeys = row.parameters ? row.parameters.split(',').map(p => p.trim()).filter(Boolean) : [];
      const actualParams = matches[0].parameters ? Object.keys(matches[0].parameters).filter(k => k !== 'receivedAt' && k !== 'serverTimestamp') : [];
      const missing = paramKeys.filter(p => !actualParams.includes(p));
      if (missing.length > 0) {
        rowData['Validation Notes'] = `Missing params: ${missing.join(', ')}`;
      } else {
        rowData['Validation Notes'] = 'Event matched successfully';
      }
    } else {
      rowData['Status'] = 'Not Triggered';
      rowData['Trigger Timestamp'] = '';
      rowData['Device'] = '';
      rowData['Validation Notes'] = 'Event was never received';
    }

    const dataRow = sheet.addRow(rowData);
    const statusCell = dataRow.getCell('Status');
    const statusStyle = isTriggered ? triggeredStyle : notTriggeredStyle;
    statusCell.fill = statusStyle.fill;
    statusCell.font = statusStyle.font;
    statusCell.alignment = statusStyle.alignment;

    for (let c = 1; c <= allHeaders.length; c++) {
      dataRow.getCell(c).border = {
        top: { style: 'thin', color: { argb: 'FFE0E0E0' } },
        left: { style: 'thin', color: { argb: 'FFE0E0E0' } },
        bottom: { style: 'thin', color: { argb: 'FFE0E0E0' } },
        right: { style: 'thin', color: { argb: 'FFE0E0E0' } }
      };
    }
  }

  sheet.autoFilter = {
    from: { row: 1, column: 1 },
    to: { row: 1, column: allHeaders.length }
  };

  const now = new Date();
  const timestamp = now.toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const fileName = `Analytics_Report_${timestamp}.xlsx`;

  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);

  await workbook.xlsx.write(res);
  res.end();
});

// --- Handle event from either source ---

function handleAnalyticsEvent(data) {
  if (!activeSessionId) {
    console.log('[Server] No active session. Creating auto-session.');
    createSession('Auto Session');
    io.emit('session:created', { id: activeSessionId, name: 'Auto Session' });
  }

  const entry = addEvent(activeSessionId, data);
  if (entry) {
    console.log(`[Event] ${data.eventName} (screen: ${data.parameters?.screen_name || 'N/A'})`);
    io.emit('analytics:event', entry);
  }
}

server.on('upgrade', (req, socket, head) => {
  console.log(`[DIAG] Upgrade request: path=${req.url} from=${req.socket.remoteAddress}`);
  if (req.url === '/agent') {
    console.log('[DIAG] → Routing to Agent WebSocket server');
    agentWss.handleUpgrade(req, socket, head, (ws) => {
      agentWss.emit('connection', ws, req);
    });
  }
  // Non-/agent paths are left alone for Socket.IO to handle
});

// --- Agent WebSocket Server (ADB Bridge) ---

let agentConnected = false;
let agentDeviceInfo = null;

agentWss.on('connection', (ws, req) => {
  const clientAddr = req.socket.remoteAddress;
  console.log(`[Agent WS] Agent connected: ${clientAddr}`);
  agentConnected = true;

  ws.on('message', (raw) => {
    try {
      const msg = JSON.parse(raw.toString());

      switch (msg.type) {
        case 'agent:hello':
          agentDeviceInfo = msg.deviceInfo || null;
          console.log(`[Agent WS] Agent hello — device: ${agentDeviceInfo?.model || 'unknown'}`);
          ws.send(JSON.stringify({ type: 'agent:welcome' }));
          io.emit('agent:status', { connected: true, device: agentDeviceInfo });
          break;

        case 'agent:device-info':
          agentDeviceInfo = msg.deviceInfo || null;
          io.emit('agent:status', { connected: true, device: agentDeviceInfo });
          break;

        case 'agent:event':
          handleAnalyticsEvent({
            eventName: msg.eventName,
            parameters: msg.parameters,
            device: msg.device,
            source: 'adb'
          });
          break;

        case 'agent:ping':
          ws.send(JSON.stringify({ type: 'agent:pong' }));
          break;

        default:
          console.log(`[Agent WS] Unknown message type: ${msg.type}`);
      }
    } catch (e) {
      console.error(`[Agent WS] Invalid message: ${e.message}`);
    }
  });

  ws.on('close', () => {
    console.log(`[Agent WS] Agent disconnected: ${clientAddr}`);
    agentConnected = false;
    agentDeviceInfo = null;
    io.emit('agent:status', { connected: false, device: null });
  });

  ws.on('error', (err) => {
    console.error(`[Agent WS] Error: ${err.message}`);
  });
});

// --- Socket.IO (Dashboard) ---

io.on('connection', (socket) => {
  console.log(`[Dashboard] Client connected: ${socket.id}`);

  socket.on('analytics:event', (data) => {
    handleAnalyticsEvent(data);
  });

  socket.on('session:start', (data) => {
    const session = createSession(data?.name);
    io.emit('session:created', { id: session.id, name: session.name });
    console.log(`[Session] Started: ${session.name} (${session.id})`);
  });

  socket.on('session:end', () => {
    if (activeSessionId) {
      const ended = endSession(activeSessionId);
      io.emit('session:ended', { id: ended.id });
      console.log(`[Session] Ended: ${ended.id}`);
    }
  });

  socket.on('session:reset', () => {
    resetSessions();
    io.emit('session:reset');
    console.log('[Session] All sessions reset');
  });

  socket.on('disconnect', () => {
    console.log(`[Dashboard] Client disconnected: ${socket.id}`);
  });
});

// --- Start Server ---

server.listen(PORT, () => {
  console.log(`\n  Analytics Validator`);
  console.log(`  Dashboard:  http://localhost:${PORT}`);
  console.log(`  Agent WS:   ws://localhost:${PORT}/agent`);
  console.log(`  API:        http://localhost:${PORT}/api/sessions\n`);
});

const WebSocket = require('ws');
const EventEmitter = require('events');

class AgentWebSocketClient extends EventEmitter {
  constructor(serverUrl = 'ws://localhost:3000/agent') {
    super();
    this.url = serverUrl;
    this.ws = null;
    this.connected = false;
    this.reconnectAttempts = 0;
    this.maxReconnectDelay = 30000;
    this.baseReconnectDelay = 1000;
    this.heartbeatInterval = null;
    this.reconnectTimer = null;
    this.deviceInfo = null;
  }

  connect() {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) return;

    console.log(`[AgentWS] Connecting to ${this.url}...`);

    this.ws = new WebSocket(this.url);

    this.ws.on('open', () => {
      this.connected = true;
      this.reconnectAttempts = 0;
      console.log(`[AgentWS] Connected to server`);

      this._startHeartbeat();

      this.ws.send(JSON.stringify({
        type: 'agent:hello',
        deviceInfo: this.deviceInfo
      }));

      this.emit('connected');
    });

    this.ws.on('message', (data) => {
      try {
        const msg = JSON.parse(data.toString());
        this._handleMessage(msg);
      } catch (e) {
        console.error(`[AgentWS] Invalid message: ${e.message}`);
      }
    });

    this.ws.on('close', () => {
      this.connected = false;
      this._stopHeartbeat();
      console.log(`[AgentWS] Disconnected from server`);
      this.emit('disconnected');
      this._scheduleReconnect();
    });

    this.ws.on('error', (err) => {
      console.error(`[AgentWS] Error: ${err.message}`);
    });
  }

  _handleMessage(msg) {
    switch (msg.type) {
      case 'agent:welcome':
        console.log(`[AgentWS] Server acknowledged connection`);
        break;

      case 'agent:start-capture':
        console.log(`[AgentWS] Server requested capture start`);
        this.emit('start-capture', msg);
        break;

      case 'agent:stop-capture':
        console.log(`[AgentWS] Server requested capture stop`);
        this.emit('stop-capture', msg);
        break;

      case 'agent:pong':
        break;

      default:
        console.log(`[AgentWS] Unknown message type: ${msg.type}`);
    }
  }

  sendEvent(eventData) {
    if (!this.connected || !this.ws || this.ws.readyState !== WebSocket.OPEN) {
      console.warn(`[AgentWS] Cannot send event — not connected`);
      return false;
    }

    this.ws.send(JSON.stringify({
      type: 'agent:event',
      ...eventData
    }));

    return true;
  }

  setDeviceInfo(deviceInfo) {
    this.deviceInfo = deviceInfo;
    if (this.connected && this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({
        type: 'agent:device-info',
        deviceInfo
      }));
    }
  }

  _startHeartbeat() {
    this._stopHeartbeat();
    this.heartbeatInterval = setInterval(() => {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        this.ws.send(JSON.stringify({ type: 'agent:ping' }));
      }
    }, 30000);
  }

  _stopHeartbeat() {
    if (this.heartbeatInterval) {
      clearInterval(this.heartbeatInterval);
      this.heartbeatInterval = null;
    }
  }

  _scheduleReconnect() {
    if (this.reconnectTimer) return;

    const delay = Math.min(
      this.baseReconnectDelay * Math.pow(2, this.reconnectAttempts),
      this.maxReconnectDelay
    );

    this.reconnectAttempts++;
    console.log(`[AgentWS] Reconnecting in ${delay}ms (attempt ${this.reconnectAttempts})`);

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
  }

  disconnect() {
    this._stopHeartbeat();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
    this.connected = false;
  }
}

module.exports = AgentWebSocketClient;

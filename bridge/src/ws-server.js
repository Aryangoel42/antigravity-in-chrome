import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

export const OPCODE = {
  CONTINUATION: 0x0,
  TEXT: 0x1,
  BINARY: 0x2,
  CLOSE: 0x8,
  PING: 0x9,
  PONG: 0xa,
};

const MAX_MESSAGE_BYTES = 32 * 1024 * 1024;

export class WsConnection extends EventEmitter {
  constructor(socket, req) {
    super();
    this.socket = socket;
    this.req = req;
    this.readyState = 1; // OPEN
    this.buffer = Buffer.alloc(0);
    this.fragments = [];
    this.fragmentOpcode = null;
    this.fragmentBytes = 0;

    socket.on('data', (chunk) => this._onData(chunk));
    socket.on('error', (err) => {
      if (this.listenerCount('error') > 0) {
        this.emit('error', err);
      }
      this._cleanup(1006, err.message);
    });
    socket.on('close', () => this._cleanup(1006, 'Socket closed'));
  }

  send(data) {
    if (this.readyState !== 1) return false;
    const isString = typeof data === 'string';
    const payload = isString ? Buffer.from(data, 'utf8') : Buffer.from(data);
    const frame = encodeFrame(isString ? OPCODE.TEXT : OPCODE.BINARY, payload);
    this.socket.write(frame);
    return true;
  }

  sendJson(obj) {
    return this.send(JSON.stringify(obj));
  }

  ping(payload = Buffer.alloc(0)) {
    if (this.readyState !== 1) return;
    this.socket.write(encodeFrame(OPCODE.PING, Buffer.from(payload)));
  }

  close(code = 1000, reason = '') {
    if (this.readyState >= 2) return;
    this.readyState = 2; // CLOSING
    const reasonBuf = Buffer.from(reason, 'utf8');
    const payload = Buffer.alloc(2 + reasonBuf.length);
    payload.writeUInt16BE(code, 0);
    reasonBuf.copy(payload, 2);
    try {
      this.socket.write(encodeFrame(OPCODE.CLOSE, payload));
      this.socket.end();
    } catch {
      // ignore socket already closed
    }
    this._cleanup(code, reason);
  }

  _cleanup(code, reason) {
    if (this.readyState === 3) return;
    this.readyState = 3; // CLOSED
    this.buffer = Buffer.alloc(0);
    this.fragments = [];
    this.emit('close', code, reason);
  }

  _onData(chunk) {
    this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);

    while (this.buffer.length >= 2) {
      const b0 = this.buffer[0];
      const b1 = this.buffer[1];
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let payloadLen = b1 & 0x7f;
      let offset = 2;

      if (payloadLen === 126) {
        if (this.buffer.length < 4) return;
        payloadLen = this.buffer.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (this.buffer.length < 10) return;
        const hi = this.buffer.readUInt32BE(2);
        const lo = this.buffer.readUInt32BE(6);
        payloadLen = hi * 0x100000000 + lo;
        offset = 10;
      }

      if (payloadLen > MAX_MESSAGE_BYTES) {
        this.close(1009, 'Message too large');
        return;
      }

      const maskLen = masked ? 4 : 0;
      const totalLen = offset + maskLen + payloadLen;
      if (this.buffer.length < totalLen) return;

      let maskKey = null;
      if (masked) {
        maskKey = this.buffer.subarray(offset, offset + 4);
        offset += 4;
      }

      const rawPayload = this.buffer.subarray(offset, offset + payloadLen);
      this.buffer = this.buffer.subarray(totalLen);

      let payload;
      if (masked) {
        payload = Buffer.allocUnsafe(payloadLen);
        for (let i = 0; i < payloadLen; i++) {
          payload[i] = rawPayload[i] ^ maskKey[i & 3];
        }
      } else {
        payload = Buffer.from(rawPayload);
      }

      if (opcode === OPCODE.CLOSE) {
        const code = payload.length >= 2 ? payload.readUInt16BE(0) : 1000;
        const reason = payload.length > 2 ? payload.subarray(2).toString('utf8') : '';
        this.close(code, reason);
        return;
      }

      if (opcode === OPCODE.PING) {
        if (this.readyState === 1) {
          this.socket.write(encodeFrame(OPCODE.PONG, payload));
        }
        continue;
      }

      if (opcode === OPCODE.PONG) {
        this.emit('pong', payload);
        continue;
      }

      if (opcode === OPCODE.TEXT || opcode === OPCODE.BINARY) {
        if (fin) {
          this.emit('message', opcode === OPCODE.TEXT ? payload.toString('utf8') : payload, opcode === OPCODE.BINARY);
        } else {
          this.fragmentOpcode = opcode;
          this.fragments = [payload];
          this.fragmentBytes = payload.length;
        }
      } else if (opcode === OPCODE.CONTINUATION) {
        if (this.fragmentOpcode === null) {
          this.close(1002, 'Unexpected continuation frame');
          return;
        }
        this.fragmentBytes += payload.length;
        if (this.fragmentBytes > MAX_MESSAGE_BYTES) {
          this.close(1009, 'Fragmented message too large');
          return;
        }
        this.fragments.push(payload);
        if (fin) {
          const full = Buffer.concat(this.fragments);
          const isBin = this.fragmentOpcode === OPCODE.BINARY;
          this.fragments = [];
          this.fragmentOpcode = null;
          this.fragmentBytes = 0;
          this.emit('message', isBin ? full : full.toString('utf8'), isBin);
        }
      } else {
        this.close(1002, 'Unsupported opcode');
        return;
      }
    }
  }
}

function encodeFrame(opcode, payload) {
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x80 | opcode;
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeUInt32BE(Math.floor(len / 0x100000000), 2);
    header.writeUInt32BE(len >>> 0, 6);
  }
  return Buffer.concat([header, payload]);
}

export function attachWebSocketServer(httpServer, { verifyClient, onConnection }) {
  httpServer.on('upgrade', (req, socket) => {
    const upgradeHeader = (req.headers.upgrade || '').toLowerCase();
    const key = req.headers['sec-websocket-key'];
    if (upgradeHeader !== 'websocket' || !key) {
      socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    if (verifyClient) {
      const check = verifyClient(req);
      if (!check.ok) {
        const status = check.status || 403;
        const msg = check.message || 'Forbidden';
        socket.write(`HTTP/1.1 ${status} ${msg}\r\nConnection: close\r\n\r\n`);
        socket.destroy();
        return;
      }
    }

    const accept = crypto.createHash('sha1').update(key + WS_GUID).digest('base64');
    const responseHeaders = [
      'HTTP/1.1 101 Switching Protocols',
      'Upgrade: websocket',
      'Connection: Upgrade',
      `Sec-WebSocket-Accept: ${accept}`,
      '\r\n',
    ].join('\r\n');

    socket.setNoDelay(true);
    socket.write(responseHeaders);
    const conn = new WsConnection(socket, req);
    onConnection(conn, req);
  });
}

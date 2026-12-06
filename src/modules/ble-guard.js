/* ============================================================================
   Loop · Proteções de transporte BLE (funções puras)
   Versão: loop-ble-guard@1

   Este módulo NÃO altera o protocolo da pulseira. Ele oferece peças testáveis
   para enquadramento/CRC, fila de comandos e máquina de estados, que podem ser
   conectadas ao transporte existente sem inventar comandos ou pacotes.
   ============================================================================ */
(function (global) {
  'use strict';

  var VERSION = 'loop-ble-guard@1';
  var MAX_FRAME = 8192;
  var STATES = Object.freeze(['disconnected', 'connecting', 'discovering', 'subscribing', 'ready', 'syncing', 'reconnecting', 'error']);
  var TRANSITIONS = Object.freeze({
    disconnected: ['connecting'],
    connecting: ['discovering', 'error', 'disconnected'],
    discovering: ['subscribing', 'error', 'disconnected'],
    subscribing: ['ready', 'error', 'disconnected'],
    ready: ['syncing', 'reconnecting', 'disconnected', 'error'],
    syncing: ['ready', 'error', 'reconnecting', 'disconnected'],
    reconnecting: ['connecting', 'disconnected', 'error'],
    error: ['connecting', 'disconnected']
  });

  function asBytes(value) {
    if (value instanceof Uint8Array) return Array.from(value);
    if (Array.isArray(value)) return value.slice();
    if (value && value.buffer instanceof ArrayBuffer) return Array.from(new Uint8Array(value.buffer, value.byteOffset || 0, value.byteLength || value.buffer.byteLength));
    return null;
  }

  /* CRC-16/CCITT-FALSE: poly 0x1021, init 0xFFFF, sem reflexão, xorout 0.
     Mesmo algoritmo já usado no transporte e nas atividades. */
  function crc16(bytes, start, end) {
    var data = asBytes(bytes) || [];
    var from = start === undefined ? 0 : start;
    var to = end === undefined ? data.length : end;
    if (from < 0 || to > data.length || from > to) return null;
    var crc = 0xFFFF;
    for (var i = from; i < to; i++) {
      crc ^= data[i] << 8;
      for (var bit = 0; bit < 8; bit++) crc = ((crc << 1) ^ ((crc & 0x8000) ? 0x1021 : 0)) & 0xFFFF;
    }
    return crc;
  }

  function validateFrame(frame) {
    var bytes = asBytes(frame);
    if (!bytes) return { ok: false, code: 'not_bytes', reason: 'entrada não é uma sequência de bytes' };
    if (bytes.length < 6) return { ok: false, code: 'too_short', reason: 'quadro menor que o cabeçalho + CRC' };
    var declared = bytes[2] | (bytes[3] << 8);
    if (declared < 6) return { ok: false, code: 'invalid_length', declared: declared, reason: 'tamanho declarado menor que 6' };
    if (declared > MAX_FRAME) return { ok: false, code: 'too_large', declared: declared, reason: 'quadro acima do limite' };
    if (declared !== bytes.length) return { ok: false, code: 'length_mismatch', declared: declared, actual: bytes.length, reason: 'tamanho declarado difere do recebido' };
    var expected = bytes[bytes.length - 2] | (bytes[bytes.length - 1] << 8);
    var actual = crc16(bytes, 0, bytes.length - 2);
    if (actual !== expected) return { ok: false, code: 'crc_mismatch', expected: expected, actual: actual, reason: 'CRC inválido' };
    return { ok: true, bytes: bytes, length: bytes.length, command: bytes[0], subcommand: bytes[1], payload: bytes.slice(4, -2) };
  }

  /* Acumulador para notificações fragmentadas e pacotes concatenados.
     Emite apenas quadros com comprimento e CRC válidos; preserva o restante
     incompleto para a próxima notificação; descarta lixo byte a byte e conta. */
  function FrameBuffer(options) {
    var opts = options || {};
    this.maxBytes = opts.maxBytes || 65536;
    this.maxFrame = opts.maxFrame || MAX_FRAME;
    this.buffer = [];
    this.received = 0;
    this.accepted = 0;
    this.incomplete = 0;
    this.invalid = 0;
    this.droppedBytes = 0;
    this.droppedFrames = 0;
  }
  FrameBuffer.prototype.push = function (chunk) {
    var bytes = asBytes(chunk);
    if (!bytes) return { accepted: [], error: 'not_bytes' };
    this.received += bytes.length;
    for (var i = 0; i < bytes.length; i++) this.buffer.push(bytes[i]);
    if (this.buffer.length > this.maxBytes) {
      var excess = this.buffer.length - this.maxBytes;
      this.buffer.splice(0, excess);
      this.droppedBytes += excess;
    }
    var accepted = [];
    var guard = 0;
    while (this.buffer.length >= 6 && guard++ < 10000) {
      var declared = this.buffer[2] | (this.buffer[3] << 8);
      if (declared < 6 || declared > this.maxFrame) {
        this.buffer.shift(); this.invalid += 1; this.droppedBytes += 1; this.droppedFrames += 1;
        continue;
      }
      if (this.buffer.length < declared) { this.incomplete = this.buffer.length; break; }
      var candidate = this.buffer.slice(0, declared);
      var check = validateFrame(candidate);
      if (!check.ok) {
        // Reenquadramento conservador: descarta um byte e procura o próximo
        // cabeçalho válido. Nunca "conserta" bytes de payload.
        this.buffer.shift(); this.invalid += 1; this.droppedBytes += 1; this.droppedFrames += 1;
        continue;
      }
      this.buffer.splice(0, declared);
      accepted.push(check);
      this.accepted += 1;
    }
    this.incomplete = this.buffer.length;
    return { accepted: accepted, pending: this.buffer.length, invalid: this.invalid };
  };
  FrameBuffer.prototype.stats = function () {
    return { received: this.received, accepted: this.accepted, incomplete: this.incomplete, invalid: this.invalid, droppedBytes: this.droppedBytes, droppedFrames: this.droppedFrames, pending: this.buffer.length };
  };
  FrameBuffer.prototype.reset = function () { this.buffer = []; this.incomplete = 0; return this; };

  /* Fila serial de comandos. Um comando por vez; ACK esperado precisa bater com
     o comando pendente (token), evitando que ACK antigo confirme comando novo.
     A função de envio é injetada: este módulo não conhece UUIDs nem comandos. */
  function CommandQueue(options) {
    var opts = options || {};
    this.timeoutMs = opts.timeoutMs || 6000;
    this.maxPending = opts.maxPending || 8;
    this.send = typeof opts.send === 'function' ? opts.send : null;
    this.onError = typeof opts.onError === 'function' ? opts.onError : function () {};
    this.pending = [];
    this.active = null;
    this.nextToken = 1;
    this.cancelled = false;
    this.timer = null;
  }
  CommandQueue.prototype.enqueue = function (command) {
    if (this.cancelled) throw new Error('Fila cancelada.');
    if (!command || !command.bytes) throw new Error('Comando sem bytes.');
    if (this.pending.length >= this.maxPending) throw new Error('Fila de comandos cheia.');
    var item = {
      bytes: asBytes(command.bytes), expectedAck: command.expectedAck ? asBytes(command.expectedAck) : null,
      label: command.label || '', token: this.nextToken++, resolve: command.resolve || null, reject: command.reject || null
    };
    this.pending.push(item);
    this._drain();
    return item.token;
  };
  CommandQueue.prototype._drain = function () {
    var self = this;
    if (this.active || !this.pending.length) return;
    var item = this.pending.shift();
    this.active = item;
    if (!this.send) { this._fail(item, 'transporte indisponível'); return; }
    try {
      var result = this.send(item.bytes, item);
      if (result && typeof result.then === 'function') result.catch(function (error) { self._fail(item, error); });
    } catch (error) { this._fail(item, error); return; }
    if (typeof clearTimeout === 'function') clearTimeout(this.timer);
    this.timer = typeof setTimeout === 'function' ? setTimeout(function () { self._fail(item, 'timeout de ' + self.timeoutMs + ' ms'); }, this.timeoutMs) : null;
  };
  CommandQueue.prototype._fail = function (item, error) {
    if (!item || this.active !== item) return;
    if (typeof clearTimeout === 'function') clearTimeout(this.timer);
    this.active = null;
    var message = error && error.message ? error.message : String(error || 'falha');
    try { this.onError({ token: item.token, label: item.label, reason: message }); } catch (e) {}
    if (typeof item.reject === 'function') item.reject(new Error(message));
    this._drain();
  };
  CommandQueue.prototype.ack = function (bytes) {
    var data = asBytes(bytes);
    if (!this.active || !data) return false;
    if (this.active.expectedAck && this.active.expectedAck.join(',') !== data.join(',')) return false;
    var item = this.active;
    if (typeof clearTimeout === 'function') clearTimeout(this.timer);
    this.active = null;
    try { if (typeof item.resolve === 'function') item.resolve({ token: item.token, ack: data }); } catch (e) {}
    this._drain();
    return true;
  };
  CommandQueue.prototype.failActive = function (error) { this._fail(this.active, error); };
  CommandQueue.prototype.cancel = function (error) {
    this.cancelled = true;
    if (typeof clearTimeout === 'function') clearTimeout(this.timer);
    var message = error && error.message ? error.message : 'operação cancelada';
    var all = (this.active ? [this.active] : []).concat(this.pending);
    this.active = null; this.pending = [];
    all.forEach(function (item) { if (typeof item.reject === 'function') item.reject(new Error(message)); });
    return all.length;
  };
  CommandQueue.prototype.state = function () {
    return { active: this.active ? { token: this.active.token, label: this.active.label } : null, pending: this.pending.length, cancelled: this.cancelled };
  };

  function ConnectionState(initial) {
    this.value = STATES.indexOf(initial) >= 0 ? initial : 'disconnected';
    this.history = [{ state: this.value, at: Date.now() }];
    this.listeners = [];
  }
  ConnectionState.prototype.can = function (next) { return (TRANSITIONS[this.value] || []).indexOf(next) >= 0; };
  ConnectionState.prototype.transition = function (next) {
    if (next === this.value) return true;
    if (!this.can(next)) return false;
    var previous = this.value;
    this.value = next;
    this.history.push({ state: next, at: Date.now(), from: previous });
    var self = this;
    this.listeners.slice().forEach(function (fn) { try { fn(next, previous); } catch (e) {} });
    return true;
  };
  ConnectionState.prototype.subscribe = function (fn) {
    var self = this;
    this.listeners.push(fn);
    return function () { self.listeners = self.listeners.filter(function (item) { return item !== fn; }); };
  };

  var api = Object.freeze({
    VERSION: VERSION, STATES: STATES, TRANSITIONS: TRANSITIONS, MAX_FRAME: MAX_FRAME,
    crc16: crc16, validateFrame: validateFrame,
    createFrameBuffer: function (options) { return new FrameBuffer(options); },
    createCommandQueue: function (options) { return new CommandQueue(options); },
    createConnectionState: function (initial) { return new ConnectionState(initial); },
    selfTest: function () {
      function frame(cmd, sub, payload) {
        var body = [cmd, sub, 0, 0].concat(payload);
        body[2] = (body.length + 2) & 0xFF; body[3] = (body.length + 2) >> 8;
        var crc = crc16(body, 0, body.length);
        return body.concat([crc & 0xFF, crc >> 8]);
      }
      var valid = frame(0x05, 0x18, [1, 2, 3]);
      var check = validateFrame(valid);
      var corrupt = valid.slice(); corrupt[4] ^= 0xFF;
      var fb = new FrameBuffer();
      var first = fb.push(valid.slice(0, 4));
      var second = fb.push(valid.slice(4).concat(valid));
      var state = new ConnectionState();
      return [
        { test: 'CRC do quadro válido', passed: check.ok === true },
        { test: 'CRC inválido é rejeitado', passed: validateFrame(corrupt).code === 'crc_mismatch' },
        { test: 'Fragmentação mantém pendência', passed: first.accepted.length === 0 && first.pending === 4 },
        { test: 'Pacotes concatenados são separados', passed: second.accepted.length === 2 },
        { test: 'Comprimento acima do limite é rejeitado', passed: validateFrame([1, 2, 0xFF, 0xFF, 0, 0]).code === 'too_large' },
        { test: 'Máquina de estados recusa salto inválido', passed: state.transition('ready') === false && state.transition('connecting') === true },
        { test: 'Cancelamento limpa a fila', passed: new CommandQueue().cancel() === 0 }
      ];
    }
  });

  global.LoopBleGuard = api;
})(typeof window !== 'undefined' ? window : globalThis);

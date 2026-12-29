import net from 'node:net';
import { EventEmitter } from 'node:events';
import type { Logger } from 'homebridge';
import { CMD, COMMAND_RESULT, PARTITION_STATUS, TROUBLE_BITS } from './unoProtocol.js';
import { TPI_PORT } from './settings.js';

export interface ZoneUpdate {
  zoneNumber: number;
  faulted: boolean;
}

export interface PartitionUpdate {
  partition: number;
  status: string;
  statusCode: number;
}

export interface UnconfirmedCommand {
  command: string;
  partition: number;
}

interface UnoClientEvents {
  zoneUpdate: [ZoneUpdate];
  partitionUpdate: [PartitionUpdate];
  commandUnconfirmed: [UnconfirmedCommand];
}

const MAX_ZONES = 128;
const MAX_PARTITIONS = 8;
const HEARTBEAT_INTERVAL_MS = 60_000;
const HEARTBEAT_TIMEOUT_MS = 180_000;
const RECONNECT_DELAY_MS = 10_000;
const DISARM_CONFIRM_MS = 5_000;

/**
 * A single persistent TPI connection to an EnvisaLink UNO.
 *
 * The UNO pushes zone (`%01`) and partition (`%02`) state; commands are sent as
 * `^CC,<data>$` and answered with `^CC,<result>$`. See doc/UNO-PROTOCOL.md.
 */
export class UnoClient extends EventEmitter<UnoClientEvents> {
  private socket: net.Socket | null = null;
  private buffer = '';
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private disarmConfirmTimer: NodeJS.Timeout | null = null;
  private lastMessageAt = 0;
  private lastPartitionUpdateAt = 0;
  private loggedIn = false;
  private announced = false;
  private destroyed = false;

  /** Last known state of each zone; `%01` reports are diffed against this. */
  private readonly zoneFaulted: boolean[] = new Array<boolean>(MAX_ZONES).fill(false);
  /** Last reported troubles per partition, so each change is logged once. */
  private readonly partitionTroubles: string[] = new Array<string>(MAX_PARTITIONS).fill('');

  constructor(
    private readonly host: string,
    private readonly password: string,
    private readonly log: Logger,
  ) {
    super();
    this.setMaxListeners(MAX_ZONES + 10); // one listener per zone accessory, plus the partition
  }

  connect(): void {
    if (this.destroyed) {
      return;
    }
    this.log.debug(`Connecting to ${this.host}:${TPI_PORT}`);
    this.loggedIn = false;
    this.announced = false;
    this.buffer = '';

    const socket = new net.Socket();
    this.socket = socket;
    socket.setEncoding('utf8');

    socket.on('data', (data: string) => {
      this.lastMessageAt = Date.now();
      this.buffer += data;
      this.processBuffer();
    });

    socket.on('close', () => {
      this.stopHeartbeat();
      if (this.destroyed) {
        return; // Homebridge is shutting down
      }
      this.log.warn('TPI connection closed');
      this.scheduleReconnect();
    });

    socket.on('error', (err) => {
      this.log.error(`TPI socket error: ${err.message}`);
    });

    socket.connect(TPI_PORT, this.host);
  }

  destroy(): void {
    this.destroyed = true;
    this.stopHeartbeat();
    this.clearTimer(this.reconnectTimer);
    this.clearTimer(this.disarmConfirmTimer);
    this.socket?.destroy();
  }

  isZoneFaulted(zoneNumber: number): boolean {
    return this.zoneFaulted[zoneNumber - 1] ?? false;
  }

  /** Returns false if the command could not be sent. */
  sendStayArm(partition = 1): boolean {
    return this.send(`${CMD.STAY_ARM},${partition}`);
  }

  /** Returns false if the command could not be sent. */
  sendAwayArm(partition = 1): boolean {
    return this.send(`${CMD.AWAY_ARM},${partition}`);
  }

  /**
   * The UNO TPI has no documented command for arming with zero entry delay
   * (`^0A` is acknowledged but has no effect), so Night arms in Stay mode.
   * Returns false if the command could not be sent.
   */
  sendNightArm(partition = 1): boolean {
    return this.send(`${CMD.STAY_ARM},${partition}`);
  }

  /** Returns false if the command could not be sent. */
  sendDisarm(pin: string, partition = 1): boolean {
    const sent = this.send(`${CMD.DISARM},${partition},${pin}`, `${CMD.DISARM},${partition},****`);
    if (sent) {
      this.awaitDisarmConfirmation(partition);
    }
    return sent;
  }

  /**
   * Writing to a half-open socket succeeds silently, so a send is not proof the
   * panel got the command. Expect a `%02` partition update to follow; if none
   * arrives, report it and rebuild the connection.
   */
  private awaitDisarmConfirmation(partition: number): void {
    this.clearTimer(this.disarmConfirmTimer);
    const sentAt = Date.now();
    this.disarmConfirmTimer = setTimeout(() => {
      this.disarmConfirmTimer = null;
      if (this.lastPartitionUpdateAt > sentAt) {
        return;
      }
      this.log.error(
        `Disarm sent to partition ${partition} but the panel did not confirm. ` +
        'The command may not have reached it: check the keypad.',
      );
      this.emit('commandUnconfirmed', { command: 'disarm', partition });
      this.socket?.destroy();
    }, DISARM_CONFIRM_MS);
  }

  private send(command: string, logAs?: string): boolean {
    if (!this.socket || this.socket.destroyed || !this.loggedIn) {
      this.log.warn(`Cannot send ${logAs ?? command}: not connected to the UNO`);
      return false;
    }
    // A frame is ^CC,<data>$. The comma is required even when there is no data;
    // without it the UNO answers ^00,03 (syntax error).
    const frame = command.includes(',') ? command : `${command},`;
    this.log.debug(`TPI send: ${logAs ?? frame}`);
    this.socket.write(`${frame}$\n`);
    return true;
  }

  private processBuffer(): void {
    const lines = this.buffer.split('\n');
    this.buffer = lines.pop() ?? '';
    for (const line of lines) {
      this.handleLine(line.trim());
    }
  }

  private handleLine(line: string): void {
    if (!line) {
      return;
    }
    this.log.debug(`TPI recv: ${line}`);

    if (line.startsWith('Login:')) {
      // Written directly so the password never reaches the log.
      this.socket?.write(`${this.password}\n`);
      return;
    }

    // The UNO bundles several messages on one line, separated by ",,",
    // e.g. "OK,,%01,<data>$,,%02,<data>$,,".
    for (const segment of line.split(',,')) {
      this.handleSegment(segment.trim());
    }
  }

  private handleSegment(segment: string): void {
    if (!segment) {
      return;
    }
    const message = segment.endsWith('$') ? segment.slice(0, -1) : segment;
    const code = message.slice(0, 3);
    const data = message.slice(4);

    switch (code) {
      case '%01':
        this.parseZoneState(data);
        return;
      case '%02':
        this.parsePartitionState(data);
        return;
      case '%05':
        this.parseHostInfo(data);
        return;
      case '%06':
        this.parseTroubleState(data);
        return;
    }

    if (message.startsWith('^')) {
      this.handleCommandResult(code, data);
    } else if (message.startsWith('FAILED')) {
      this.log.error('TPI login failed: check the password in the plugin settings');
    } else if (message.startsWith('OK')) {
      this.loggedIn = true;
      this.startHeartbeat();
    }
    // Other messages (e.g. %00 keypad updates, %04 bypass state) carry nothing we use.
  }

  /** `^CC,RR` — the result of a command we sent. Anything but 00 is a failure. */
  private handleCommandResult(command: string, result: string): void {
    if (result === '00') {
      return;
    }
    const meaning = COMMAND_RESULT[result] ?? 'unknown result';
    this.log.warn(`The UNO rejected command ${command}: ${meaning} (${result})`);
  }

  /** `%01`: a bitfield of up to 128 zones, 16 bytes as hex; bit set = zone faulted. */
  private parseZoneState(data: string): void {
    const bytes = Math.min(data.length / 2, MAX_ZONES / 8);
    for (let byteIndex = 0; byteIndex < bytes; byteIndex++) {
      const byte = parseInt(data.slice(byteIndex * 2, byteIndex * 2 + 2), 16);
      if (Number.isNaN(byte)) {
        continue;
      }
      for (let bit = 0; bit < 8; bit++) {
        const zoneNumber = byteIndex * 8 + bit + 1;
        const faulted = (byte & (1 << bit)) !== 0;
        if (faulted !== this.zoneFaulted[zoneNumber - 1]) {
          this.zoneFaulted[zoneNumber - 1] = faulted;
          this.emit('zoneUpdate', { zoneNumber, faulted });
        }
      }
    }
  }

  /** `%02`: one status byte (hex) per partition slot, 8 slots. */
  private parsePartitionState(data: string): void {
    this.lastPartitionUpdateAt = Date.now();
    for (let i = 0; i < MAX_PARTITIONS; i++) {
      const hex = data.slice(i * 2, i * 2 + 2);
      const statusCode = parseInt(hex, 16);
      if (Number.isNaN(statusCode) || statusCode === 0x00) {
        continue;
      }
      const status = PARTITION_STATUS[statusCode] ?? `UNKNOWN_${hex}`;
      this.emit('partitionUpdate', { partition: i + 1, status, statusCode });
    }
  }

  /**
   * `%05`: `<MAC>,UNO,<firmware>,<unknown>,<timestamp>`. Sent at login and in
   * reply to each heartbeat `^0D`; announced once per connection.
   */
  private parseHostInfo(data: string): void {
    if (this.announced) {
      return;
    }
    this.announced = true;
    // The firmware field is padded, e.g. "01.01.198 -  ": keep the version number.
    const firmware = data.split(',')[2]?.trim().split(/\s/)[0] || 'unknown';
    this.log.info(`Connected to EnvisaLink UNO at ${this.host} (firmware ${firmware})`);
  }

  /** `%06`: one trouble bitmask per partition, 8 slots. Logged when it changes. */
  private parseTroubleState(data: string): void {
    for (let i = 0; i < MAX_PARTITIONS; i++) {
      const byte = parseInt(data.slice(i * 2, i * 2 + 2), 16);
      if (Number.isNaN(byte)) {
        continue;
      }
      const troubles = TROUBLE_BITS.filter((_, bit) => (byte & (1 << bit)) !== 0).join(', ');
      if (troubles === this.partitionTroubles[i]) {
        continue;
      }
      this.partitionTroubles[i] = troubles;
      if (troubles) {
        this.log.warn(`Partition ${i + 1} reports trouble: ${troubles}`);
      } else {
        this.log.info(`Partition ${i + 1} trouble cleared`);
      }
    }
  }

  /**
   * The UNO is push-only and can stay silent for hours, long enough for a
   * stateful firewall to drop the connection without either end noticing.
   * Poll `^0D` (read-only host info) so the link always carries traffic, and
   * reconnect if nothing at all has arrived for a while.
   *
   * Do not use TCP keepalive (socket.setKeepAlive) instead: the UNO drops the
   * connection with ETIMEDOUT about 40 seconds after it is enabled.
   */
  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.lastMessageAt = Date.now();
    this.heartbeatTimer = setInterval(() => {
      if (Date.now() - this.lastMessageAt > HEARTBEAT_TIMEOUT_MS) {
        this.log.warn('No data from the UNO for 3 minutes: reconnecting');
        this.socket?.destroy();
        return;
      }
      this.send(CMD.HOST_INFO);
    }, HEARTBEAT_INTERVAL_MS);
  }

  private stopHeartbeat(): void {
    this.clearTimer(this.heartbeatTimer);
    this.heartbeatTimer = null;
  }

  private scheduleReconnect(): void {
    if (this.destroyed) {
      return;
    }
    this.clearTimer(this.reconnectTimer);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.log.info('Reconnecting to the UNO…');
      this.connect();
    }, RECONNECT_DELAY_MS);
  }

  private clearTimer(timer: NodeJS.Timeout | null): void {
    if (timer) {
      clearTimeout(timer);
    }
  }
}

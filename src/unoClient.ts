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

export type PartitionCommand = 'arm Stay' | 'arm Away' | 'arm Night' | 'disarm';

export interface CommandOutcome {
  command: PartitionCommand;
  partition: number;
}

interface UnoClientEvents {
  zoneUpdate: [ZoneUpdate];
  partitionUpdate: [PartitionUpdate];
  /** The UNO answered the command with an error, e.g. the partition is not ready. */
  commandFailed: [CommandOutcome];
  /** No partition update followed the command: it may not have reached the panel. */
  commandUnconfirmed: [CommandOutcome];
}

/** The arm or disarm command waiting for the panel to react. */
interface PendingCommand extends CommandOutcome {
  /** The TPI code whose `^CC,RR` result belongs to this command. */
  code: string;
  /** True once the UNO answered `^CC,00`: proof that the link is alive. */
  acknowledged: boolean;
  /** True once the whole command is sent and a `%02` would be its result. */
  confirming: boolean;
  timers: NodeJS.Timeout[];
}

const MAX_ZONES = 128;
const MAX_PARTITIONS = 8;
const HEARTBEAT_INTERVAL_MS = 60_000;
const HEARTBEAT_TIMEOUT_MS = 180_000;
/** First reconnect delay; it doubles after each failed attempt, up to the maximum. */
const RECONNECT_DELAY_MS = 10_000;
const RECONNECT_MAX_DELAY_MS = 300_000;
/** A connection that has not logged in by then is given up and retried. */
const LOGIN_TIMEOUT_MS = 20_000;
/** How long the last known state stays valid after the connection drops. */
const OFFLINE_GRACE_MS = 30_000;
/** Drop buffered data that never ends in a line break, past this size. */
const MAX_BUFFER = 65_536;
/** How long the panel has to report a partition change after a command. */
const CONFIRM_MS = 5_000;
/** Gap between keypresses; sent faster, the UNO can answer "buffer overrun". */
const KEYPRESS_INTERVAL_MS = 400;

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
  private loginTimer: NodeJS.Timeout | null = null;
  private pending: PendingCommand | null = null;
  private lastMessageAt = 0;
  private loggedIn = false;
  /** True once this connection has received the partition state. */
  private stateReceived = false;
  /** When a connection with live state last closed; 0 = never online. */
  private lastOnlineAt = 0;
  /** Connection attempts in a row that did not log in. */
  private failedAttempts = 0;
  private lastError = '';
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
    this.stateReceived = false;
    this.announced = false;
    this.buffer = '';
    this.lastError = '';

    const socket = new net.Socket();
    this.socket = socket;
    socket.setEncoding('utf8');

    // Covers both an address that never answers and a UNO that never logs in.
    this.loginTimer = setTimeout(() => {
      this.lastError = `no login within ${LOGIN_TIMEOUT_MS / 1000} seconds`;
      socket.destroy();
    }, LOGIN_TIMEOUT_MS);

    socket.on('data', (data: string) => {
      this.lastMessageAt = Date.now();
      this.buffer += data;
      if (this.buffer.length > MAX_BUFFER) {
        this.log.debug('Discarding unterminated data from the UNO');
        this.buffer = '';
      }
      this.processBuffer();
    });

    socket.on('close', () => this.handleClose(socket));

    socket.on('error', (err) => {
      this.lastError = err.message;
      this.log.debug(`TPI socket error: ${err.message}`);
    });

    socket.connect(TPI_PORT, this.host);
  }

  /**
   * True while the plugin knows the panel's state: logged in with a state
   * dump, or disconnected for less than OFFLINE_GRACE_MS. Otherwise the
   * accessories answer HomeKit with "No Response" instead of a stale or
   * made-up state.
   */
  isOnline(): boolean {
    return (this.loggedIn && this.stateReceived) || Date.now() - this.lastOnlineAt < OFFLINE_GRACE_MS;
  }

  private handleClose(socket: net.Socket): void {
    if (socket !== this.socket) {
      return;
    }
    this.stopHeartbeat();
    this.clearTimer(this.loginTimer);
    if (this.destroyed) {
      return; // Homebridge is shutting down
    }
    this.settlePending('commandUnconfirmed');

    if (this.loggedIn) {
      if (this.stateReceived) {
        this.lastOnlineAt = Date.now();
      }
      this.log.warn('Lost the connection to the UNO: reconnecting');
    } else {
      // Log the first failure; repeats go to the debug log until it recovers.
      this.failedAttempts++;
      const reason = this.lastError ? `: ${this.lastError}` : '';
      if (this.failedAttempts === 1) {
        this.log.warn(
          `Cannot connect to the UNO at ${this.host}${reason}. ` +
          'Retrying, less often each time (at most every 5 minutes).',
        );
      } else {
        this.log.debug(`Connection attempt ${this.failedAttempts} failed${reason}`);
      }
    }
    this.loggedIn = false;
    this.scheduleReconnect();
  }

  destroy(): void {
    this.destroyed = true;
    this.stopHeartbeat();
    this.clearTimer(this.reconnectTimer);
    this.clearTimer(this.loginTimer);
    this.settlePending();
    this.socket?.destroy();
  }

  isZoneFaulted(zoneNumber: number): boolean {
    return this.zoneFaulted[zoneNumber - 1] ?? false;
  }

  /** Returns false if the command could not be sent. */
  sendStayArm(partition = 1): boolean {
    return this.sendPartitionCommand('arm Stay', CMD.STAY_ARM, partition, `${CMD.STAY_ARM},${partition}`) !== null;
  }

  /** Returns false if the command could not be sent. */
  sendAwayArm(partition = 1): boolean {
    return this.sendPartitionCommand('arm Away', CMD.AWAY_ARM, partition, `${CMD.AWAY_ARM},${partition}`) !== null;
  }

  /** Returns false if the command could not be sent. */
  sendDisarm(pin: string, partition = 1): boolean {
    return this.sendPartitionCommand(
      'disarm', CMD.DISARM, partition, `${CMD.DISARM},${partition},${pin}`, `${CMD.DISARM},${partition},****`,
    ) !== null;
  }

  /**
   * Arms with no entry delay. The TPI has no command for this, so type it on
   * the virtual keypad as a person would: *, 9, then the user code, one key
   * per `^03` command. Needs UNO firmware 1.1.195 or later; on older firmware
   * the keys are accepted but the panel does not arm, and the missing
   * confirmation reverts HomeKit. Returns false if it could not be sent.
   */
  sendNightArm(pin: string, partition = 1): boolean {
    const keys = ['*', '9', ...pin];
    const keyCommand = (i: number) => `${CMD.KEYPRESS},${partition},${keys[i]}`;
    const keyLog = (i: number) => (i < 2 ? keyCommand(i) : `${CMD.KEYPRESS},${partition},(PIN digit)`);

    const pending = this.sendPartitionCommand('arm Night', CMD.KEYPRESS, partition, keyCommand(0), keyLog(0), false);
    if (!pending) {
      return false;
    }
    for (let i = 1; i < keys.length; i++) {
      pending.timers.push(setTimeout(() => {
        if (this.pending !== pending) {
          return; // superseded or settled
        }
        if (!this.send(keyCommand(i), keyLog(i))) {
          this.settlePending('commandUnconfirmed');
          return;
        }
        if (i === keys.length - 1) {
          this.awaitConfirmation(pending);
        }
      }, i * KEYPRESS_INTERVAL_MS));
    }
    return true;
  }

  /**
   * Sends an arm or disarm command and tracks it until the panel reacts.
   * A newer command replaces one still in progress (e.g. disarm during the
   * Night key sequence stops the remaining keys). Returns null if the
   * command could not be sent.
   */
  private sendPartitionCommand(
    command: PartitionCommand,
    code: string,
    partition: number,
    frame: string,
    logAs?: string,
    confirmNow = true,
  ): PendingCommand | null {
    this.settlePending();
    if (!this.send(frame, logAs)) {
      return null;
    }
    const pending: PendingCommand = { command, partition, code, acknowledged: false, confirming: false, timers: [] };
    this.pending = pending;
    if (confirmNow) {
      this.awaitConfirmation(pending);
    }
    return pending;
  }

  /**
   * Writing to a half-open socket succeeds silently, so a send is not proof the
   * panel got the command. Expect a `%02` partition update to follow. If none
   * arrives, report it; and if the UNO never even acknowledged the command,
   * the link is suspect, so rebuild it.
   */
  private awaitConfirmation(pending: PendingCommand): void {
    pending.confirming = true;
    pending.timers.push(setTimeout(() => {
      if (this.pending !== pending) {
        return;
      }
      this.log.error(
        `Sent "${pending.command}" to partition ${pending.partition} but the panel did not react. ` +
        (pending.acknowledged ? 'Check the keypad.' : 'The command may not have reached it: check the keypad.'),
      );
      this.settlePending('commandUnconfirmed');
      if (!pending.acknowledged) {
        this.socket?.destroy();
      }
    }, CONFIRM_MS));
  }

  /** Stops tracking the pending command, optionally reporting how it ended. */
  private settlePending(outcome?: 'commandFailed' | 'commandUnconfirmed'): void {
    const pending = this.pending;
    if (!pending) {
      return;
    }
    this.pending = null;
    pending.timers.forEach((timer) => clearTimeout(timer));
    if (outcome) {
      this.emit(outcome, { command: pending.command, partition: pending.partition });
    }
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
      this.lastError = 'login failed';
      if (this.failedAttempts === 0) {
        this.log.error('TPI login failed: check the password in the plugin settings');
      }
    } else if (message.startsWith('OK')) {
      this.loggedIn = true;
      this.failedAttempts = 0;
      this.clearTimer(this.loginTimer);
      this.startHeartbeat();
    }
    // Other messages (e.g. %00 keypad updates, %04 bypass state) carry nothing we use.
  }

  /** `^CC,RR`: the result of a command we sent. Anything but 0 is a failure. */
  private handleCommandResult(code: string, result: string): void {
    const resultCode = parseInt(result, 10);
    const pending = this.pending?.code === code ? this.pending : null;
    if (resultCode === 0) {
      if (pending) {
        pending.acknowledged = true;
      }
      return;
    }
    const meaning = COMMAND_RESULT[resultCode] ?? 'unknown result';
    const what = pending ? `"${pending.command}" (${code})` : code;
    this.log.warn(`The UNO rejected ${what}: ${meaning} (${result})`);
    if (pending) {
      this.settlePending('commandFailed');
    }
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
    this.stateReceived = true;
    for (let i = 0; i < MAX_PARTITIONS; i++) {
      const hex = data.slice(i * 2, i * 2 + 2);
      const statusCode = parseInt(hex, 16);
      if (Number.isNaN(statusCode) || statusCode === 0x00) {
        continue;
      }
      const status = PARTITION_STATUS[statusCode] ?? `UNKNOWN_${hex}`;
      if (this.pending?.confirming && this.pending.partition === i + 1) {
        this.settlePending(); // the panel reacted to the command
      }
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
    // 10 s, then 10 s, 20 s, 40 s … after each failed attempt in a row, up to 5 minutes.
    const doublings = Math.max(this.failedAttempts - 1, 0);
    const delay = Math.min(RECONNECT_DELAY_MS * 2 ** doublings, RECONNECT_MAX_DELAY_MS);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.log.debug('Reconnecting to the UNO');
      this.connect();
    }, delay);
  }

  private clearTimer(timer: NodeJS.Timeout | null): void {
    if (timer) {
      clearTimeout(timer);
    }
  }
}

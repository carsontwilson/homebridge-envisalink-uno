// EnvisaLink UNO TPI protocol constants (UNO firmware 1.0.124 and later).
// See doc/UNO-PROTOCOL.md for the full reference.

/** `%02` partition status codes. These differ from the EVL-3/4 table. */
export const PARTITION_STATUS: Record<number, string> = {
  0x00: 'NOT_USED',
  0x01: 'READY',
  0x02: 'READY_BYPASS',
  0x03: 'NOT_READY',
  0x04: 'ARMED_STAY',
  0x05: 'ARMED_AWAY',
  0x06: 'ARMED_MAX',
  0x08: 'EXIT_DELAY',
  0x09: 'ARMED_ZERO_ENTRY_DELAY',
  0x0C: 'ENTRY_DELAY',
  0x11: 'IN_ALARM',
};

/** Commands, sent framed as `^CC,<data>$` (the comma is required even with no data). */
export const CMD = {
  STAY_ARM: '^08',
  AWAY_ARM: '^09',
  DISARM: '^12',
  HOST_INFO: '^0D',
} as const;

/** Result codes in a command response `^CC,RR$`. */
export const COMMAND_RESULT: Record<string, string> = {
  '00': 'command accepted',
  '01': 'receive buffer overrun (another command was still being processed)',
  '02': 'unknown command',
  '03': 'syntax error',
  '04': 'receive buffer overflow',
  '05': 'receive state machine timeout',
  '06': 'command could not be completed (e.g. the partition is already armed)',
};

/** `%06` partition trouble byte, bit by bit (bit 0 first). */
export const TROUBLE_BITS: readonly string[] = [
  'service required',
  'AC power failure',
  'wireless device low battery',
  'server offline',
  'zone trouble',
  'system battery overcurrent',
  'system bell fault',
  'wireless device faulted',
];

export type SensorType = 'contact' | 'motion' | 'smoke' | 'co';

export interface ZoneConfig {
  zoneNumber: number;
  name: string;
  sensorType: SensorType;
}

export interface PluginConfig {
  platform: string;
  name: string;
  host?: string;
  password?: string;
  pin?: string;
  partitionName?: string;
  zones?: ZoneConfig[];
}

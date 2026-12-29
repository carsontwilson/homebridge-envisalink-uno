// EnvisaLink UNO TPI protocol constants, from Envisacor's "EnvisaLink UNO TPI
// Programmer's Document" v1.08 plus what the panel was seen to send.
// See doc/UNO-PROTOCOL.md for the full reference.

/** `%02` partition status codes. These differ from the EVL-3/4 table. */
export const PARTITION_STATUS: Record<number, string> = {
  0x00: 'NOT_USED',
  0x01: 'READY',
  0x02: 'READY_BYPASS',
  0x03: 'NOT_READY',
  0x04: 'ARMED_STAY',
  0x05: 'ARMED_AWAY',
  0x08: 'EXIT_DELAY',
  0x09: 'ARMED_AWAY_ZERO_ENTRY_DELAY',
  0x0C: 'ENTRY_DELAY',
  0x11: 'IN_ALARM',
  // Not in v1.08 of the document: seen after keypad *9 (arm with no entry
  // delay) on firmware 01.01.198. The EyezOn app shows it as
  // "STAY ARMED - ZERO ENTRY DELAY".
  0x16: 'ARMED_STAY_ZERO_ENTRY_DELAY',
};

/** Commands, sent framed as `^CC,<data>$` (the comma is required even with no data). */
export const CMD = {
  KEYPRESS: '^03',
  STAY_ARM: '^08',
  AWAY_ARM: '^09',
  HOST_INFO: '^0D',
  DISARM: '^12',
} as const;

/**
 * Result codes in a command response `^CC,RR$`. The document shows one digit
 * (`0`); the panel sends two (`00`), so compare them as numbers.
 */
export const COMMAND_RESULT: Record<number, string> = {
  0: 'command accepted',
  1: 'receive buffer overrun (another command was still being processed)',
  2: 'unknown command',
  3: 'syntax error',
  6: 'command could not be completed (e.g. the partition is already armed or not ready)',
  7: 'invalid user code',
  8: 'partition, zone or output out of range',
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
  'wireless device supervisory fault',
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

# Architecture

## Files

```
src/
  index.ts               registers the platform with Homebridge
  settings.ts            plugin name, platform name, TPI port
  platform.ts            dynamic platform: creates, restores and removes accessories
  partitionAccessory.ts  the partition as a HomeKit Security System
  zoneAccessory.ts       each zone as a contact, motion, smoke or CO sensor
  unoClient.ts           the TPI connection: login, parsing, commands, heartbeat
  unoProtocol.ts         TPI codes, status tables, config types
homebridge-ui/
  public/index.html      settings screen: IP, password, PIN, Discover System
  server.ts              settings screen backend: reads zones from the UNO web page
doc/
  ARCHITECTURE.md        this file
  UNO-PROTOCOL.md        TPI protocol reference
```

## Setup flow

1. The user enters the UNO's IP address, password and alarm PIN in the settings screen.
2. **Discover System** calls `/discover` on the settings screen backend, which reads `http://<host>/` (HTTP basic auth) and parses zone numbers, names and states from the page.
3. The user checks each zone's sensor type and saves. The config holds `host`, `password`, `pin`, `partitionName` and `zones`.
4. On restart, the platform creates one Security System accessory for partition 1 and one sensor accessory per configured zone.

The plugin never reads the web page at runtime: zones come from the saved config, and live state comes from the TPI.

## Accessories

- Accessories are restored from Homebridge's cache by UUID: `homebridge-envisalink-uno:partition:1` and `homebridge-envisalink-uno:zone:<n>`.
- Cached accessories for zones no longer in the config are removed.
- Each zone accessory answers HomeKit reads from the client's last known zone state, and pushes changes as they arrive.

## TPI client (`unoClient.ts`)

One persistent TCP connection to `<host>:4025`.

- **Login:** the UNO sends `Login:`, the client writes the password (never logged), and the UNO answers `OK` followed by a full state dump (`%01`, `%02`, `%04`, `%05`, `%06`). The first `%05` after each login is logged as `Connected to EnvisaLink UNO … (firmware …)`.
- **Messages:** `%01` zone bitfield and `%02` partition status become `zoneUpdate` and `partitionUpdate` events. `%06` trouble bits are logged when they change. Command results (`^CC,RR`) other than 0 are logged as warnings with their meaning.
- **Arm and disarm:** Stay `^08`, Away `^09`, disarm `^12` with the PIN. Night has no TPI command, so it is typed as keypad keys, one `^03` each, 400 ms apart: `*`, `9`, then the PIN. The Security System only does this when the panel is `READY` or `READY_BYPASS`: a user code typed on an armed or arming panel could disarm it. (The panel itself refuses `^08` and `^09` when armed.) Only one arm or disarm is tracked at a time; a new one replaces it (disarming during the Night key sequence stops the remaining keys). PIN digits are never logged.
- **Commands:** framed `^CC,<data>$`, with the comma even when there is no data. A command can only be sent while logged in; otherwise `send` returns false, and the Security System answers HomeKit with "No Response" instead of pretending the command worked.
- **Reconnect:** 10 seconds after a connection drops. Attempts that fail in a row wait longer each time (10 s, 20 s, 40 s …, at most 5 minutes). The first failure is logged as a warning (a wrong password as an error), repeats only in the debug log. A connection that has not logged in after 20 seconds is given up.
- **Online:** `isOnline()` is true while logged in with a state dump, and for 30 seconds after the connection drops. Otherwise every accessory answers HomeKit reads with "No Response" (`SERVICE_COMMUNICATION_FAILURE`), rather than a stale state or the startup default.

### Keeping the connection alive

The UNO is push-only: with nothing happening it can stay silent for hours. A stateful firewall between Homebridge and the UNO can drop such an idle connection without either end noticing. Writes then succeed locally but never reach the panel, so a disarm from HomeKit silently does nothing.

- **Heartbeat:** every 60 seconds the client sends `^0D` (host info, read-only), so the connection always carries traffic. If nothing at all arrives for 3 minutes, it closes the socket and reconnects.
- **Arm and disarm confirmation:** once a command is fully sent (for Night, after the last key) the client expects a `%02` partition update within 5 seconds. If none arrives, it logs an error and emits `commandUnconfirmed`: the Security System shows a fault and puts its target state back. If the UNO never acknowledged the command either, the link is suspect, so the client also rebuilds the connection.
- **Refused commands:** a non-zero result for the tracked command (e.g. `6` when arming with a door open, `7` for a wrong code) emits `commandFailed`, and the Security System puts its target state back without a fault.
- **No TCP keepalive:** do not call `socket.setKeepAlive()` on this socket. With it enabled, the UNO drops the connection with `ETIMEDOUT` about 40 seconds after login.

## HomeKit state mapping

| UNO status | HomeKit current state | HomeKit target state |
|---|---|---|
| `01` READY, `02` READY_BYPASS, `03` NOT_READY | Disarmed | Disarm |
| `04` ARMED_STAY | Stay (Home) | Stay |
| `05` ARMED_AWAY, `09` ARMED_AWAY_ZERO_ENTRY_DELAY | Away | Away |
| `16` ARMED_STAY_ZERO_ENTRY_DELAY | Night | Night |
| `08` EXIT_DELAY, `0C` ENTRY_DELAY | unchanged | unchanged |
| `11` IN_ALARM | Alarm triggered | unchanged |
| anything else | unchanged (logged once as a warning) | unchanged |

HomeKit has no state for exit or entry delay, so both keep the last state. Arming from HomeKit keeps the target the user picked while the exit delay runs. An entry delay while armed keeps showing armed.

An unrecognised status never maps to Disarmed: the panel may be armed in a mode this plugin does not know (status `16` was such a case before 1.0.14).

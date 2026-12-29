# Changelog

## 1.0.15 (2026-12-29)

### Bug Fixes
- **The Home app showed "Off" and "closed" when the plugin did not know the
  state**: before the first update from the UNO, and for as long as the UNO
  was unreachable. The Security System and sensors now show "No Response"
  until the state is known again (after a 30-second grace period, so a quick
  reconnect goes unnoticed).
- **Night is only armed from Off, with the panel ready.** Night types your PIN
  on the virtual keypad, and a user code typed on an armed or arming panel
  could disarm it. Switching from Home or Away to Night is now refused with a
  log message ("disarm first"), and the Home app goes back to the real state.
- When the UNO is unreachable or the password is wrong, the log no longer gets
  three lines every 10 seconds. The first failure is logged once; retries wait
  longer each time, up to 5 minutes. A connection that does not log in within
  20 seconds is retried.

### Improvements
- Zones with an invalid number (not 1 to 128) or configured twice are skipped
  with a warning.

## 1.0.14 (2026-12-29)

### Night mode
- **Night now arms with no entry delay.** It types the keypad sequence `*` `9`
  and your PIN (one key at a time), the same as "Arm No Entry (*9)" in the
  EyezOn app. Before, Night armed in Stay mode. Needs UNO firmware 1.1.195 or
  later, and the alarm PIN.
- The panel's "Stay armed, zero entry delay" status (`16`) now shows as Night.

### Bug Fixes
- **A status the plugin did not recognise showed as Disarmed** in HomeKit,
  even though the panel could be armed. This happened with status `16` (armed
  with `*9`). Unrecognised statuses now keep the last known state and are
  logged once, with a request to report them.
- Arming is now checked the same way disarming was: if the panel does not
  react within five seconds, the Home app shows a fault and goes back to the
  real state.
- If the panel refuses a command (for example arming with a door open, or a
  wrong PIN), the Home app goes back to the real state instead of staying on
  "Arming…". Disarming an already-disarmed panel no longer shows a false
  fault.
- Results from the UNO are compared as numbers, so `0` and `00` both mean
  accepted.

### Protocol
- Status codes, command results and trouble names now follow Envisacor's UNO
  TPI Programmer's Document (v1.08). Status `09` is "Armed Away, zero entry
  delay" and shows as Away; the unused `06` is gone. New result meanings:
  `7` invalid user code, `8` out of range. Trouble bit 7 is "wireless device
  supervisory fault".
- `doc/UNO-PROTOCOL.md` rewritten from the official document. It corrects an
  earlier note: `^0A` controls a programmable output (PGM), it is not an arm
  command.

## 1.0.13 (2026-12-29)

### Bug Fixes
- Zone sensors now report their real state when HomeKit reads them. Before,
  a read always answered "closed" / "no motion" / "not detected", so a door
  already open when the Home app opened could show as closed until it changed.
  Live changes were not affected.
- During the entry delay (a door opened while armed) HomeKit briefly showed the
  alarm as Disarmed. The current state now stays as it was through exit and
  entry delays.
- Arming or disarming while not connected to the UNO now shows "No Response"
  in the Home app instead of appearing to succeed. Disarming with no PIN
  configured is refused with a clear log message.
- Command results from the UNO are checked: anything other than "accepted" is
  logged as a warning with its meaning (for example "syntax error").
- Settings screen: saving no longer resets the bridge name, and zone names from
  the panel are shown as plain text (never interpreted as HTML).
- The plugin is disabled with a clear message if the password is missing, not
  only the IP address; a missing PIN is warned about at startup.

### Improvements
- The log now says `Connected to EnvisaLink UNO at <ip> (firmware <version>)`
  after each login, and reports panel troubles (AC failure, low battery, …)
  when they appear and clear.
- Settings screen errors (wrong password, unreachable IP) are reported cleanly
  instead of as stack traces in the Homebridge log.

### Housekeeping
- Package size down from 3.6 MB to about 25 kB: the 1.7 MB icon is no longer
  shipped (twice), and stray compiled files are gone.
- Removed unused code (an old discovery module) and the unused `node-fetch`
  dependency.
- `displayName` moved to where the Homebridge UI reads it; removed package.json
  fields Homebridge does not use.
- Added ESLint (Homebridge's plugin template rules), a LICENSE file, and
  rewritten docs: `doc/ARCHITECTURE.md` and `doc/UNO-PROTOCOL.md`.

## 1.0.12 (2026-12-29)

### Bug Fixes
- Fix the 60-second heartbeat: `^0D` (HostInfo) was sent without the trailing
  comma the TPI frame format requires (`^0D,$`), so the UNO answered every poll
  with `^00,03` (syntax error) instead of a `%05` host report. The connection
  stayed up because any reply counts as traffic, but the poll never worked.
  Any command sent without data now gets the comma.

### Homebridge certification
- Add the `supports-hap` keyword (declares the HomeKit transport).
- `config.schema.json`: list required settings once at the object level
  (`"required": ["name", "host", "password", "pin"]`) instead of
  `"required": true` on each field.

## 1.0.11 (2026-12-21)

### Compatibility
- Support Node.js 26. Supported versions are now Node 22 (v22.10.0+), 24 and 26,
  matching the current Node LTS lines. Node 20 reached end of life in April 2026
  and is no longer listed.

## 1.0.10 (2026-07-22)

### Bug Fixes
- Fix the active heartbeat (from 1.0.8) never actually starting. `handleSegment()`
  bailed early on `segment === 'OK'`, which matched the login response and prevented
  it from ever reaching the `startHeartbeat()` call. Confirmed via logs: no `TPI
  login OK` or heartbeat line ever appeared in 1.0.8 or 1.0.9, despite both looking
  stable in short testing windows. Also made `startHeartbeat()` idempotent
  (`stopHeartbeat()` first) as a guard against duplicate timers.

## 1.0.9 (2026-07-22)

### Bug Fixes
- Remove `socket.setKeepAlive()`, added in 1.0.8. Deployed and immediately caused
  a connection to drop with `ETIMEDOUT` every ~40 seconds, before the active
  heartbeat even got a chance to run. The UNO's TCP stack does not appear to
  handle OS-level keepalive probes gracefully. The active `^0D` heartbeat poll
  (also from 1.0.8) is unaffected and remains the actual fix for the original
  idle-connection issue — see `doc/ARCHITECTURE.md`.

## 1.0.8 (2026-07-22)

### Bug Fixes
- Prevent silent disarm failure on a half-open TPI socket. The UNO is push-only
  and can go idle long enough for a stateful firewall to drop the connection
  without either side noticing — writes were accepted and logged but never
  reached the panel. Now: an active `^0D` heartbeat every 60s, TCP keepalive,
  and disarm confirmation (expects a `%02` partition update within 5s or
  rebuilds the connection). See `doc/ARCHITECTURE.md`.
- Surface unconfirmed commands as a `StatusFault` on the SecuritySystem
  accessory instead of only logging them — a failed disarm is now visible in
  the Home app, not just the Homebridge log.

## 1.0.7 (2026-05-14)

### Bug Fixes
- Revert Night arm to Stay arm — ^0A is acknowledged by UNO firmware but has no effect on the panel

## 1.0.0 (2026-05-13)

### First stable release 🎉
- Auto-discovery of zones via UNO HTTP interface
- Arm, Away, Stay, Disarm all working via TPI
- Night arm mapped to Stay (see README for limitation and EyezOn feature request)
- Custom Homebridge UI with Discover System button
- Zone sensors: Contact, Motion, Smoke, CO
- mDNS advertising fixed for Docker/macvlan setups
- Note EyezOn feature request for Night arm TPI command

## 0.1.25 (2026-05-13)

### Documentation
- Document HomeKit arm mode mapping and Night arm limitation in README
- Note EyezOn feature request for Night arm TPI command in README
- Night arm maps to Stay arm until EyezOn exposes a native TPI command

## 0.1.24 (2026-05-13)

### Bug Fixes
- Fix arm commands not working — TPI commands require `$` frame terminator (e.g. `^09,1$` not `^09,1`)
- Fix Night Arm — UNO has no `^0A` command; map Night to Stay Arm (`^08`) instead
- Fix mDNS discovery — Homebridge requires explicit network interface binding on macvlan (documented in README)

## 0.1.23 (2026-05-12)

### Bug Fixes
- Verify config actually persisted after save by reading it back — surfaces real errors instead of silently assuming success

## 0.1.22 (2026-05-12)

### Bug Fixes
- Fix Save Configuration hanging forever — savePluginConfig() response never returns on child bridge, so we no longer await it

## 0.1.21 (2026-05-12)

### Bug Fixes
- Save Configuration button shows "Saving..." during operation
- SAVE only enabled on successful save, not on error
- Errors during save are clearly surfaced to the user

## 0.1.20 (2026-05-12)

### Bug Fixes
- Always enable SAVE button after Save Configuration, even if an error occurs

## 0.1.19 (2026-05-12)

### Bug Fixes
- Fix SAVE button gating — use correct `disableSaveButton()`/`enableSaveButton()` API
- SAVE disabled on load until existing config found, disabled again after discovery, enabled only after Save Configuration clicked

## 0.1.18 (2026-05-12)

### Bug Fixes
- Layout fix: fields now in two-column grid to prevent wrapping
- Type dropdown changes now correctly save when clicking Save Configuration
- PIN validation now properly blocks saving (no silent failures)
- SAVE interception prevents saving without completing Save Configuration first
- currentZones updated after save so subsequent saves remain consistent

## 0.1.17 (2026-05-12)

### Features
- README now explains how to reset the TPI password via the Eyezon Portal

## 0.1.16 (2026-05-12)

### Bug Fixes
- Remove unverified default password claim from README and UI — direct users to check their UNO settings instead

## 0.1.15 (2026-05-12)

### Features
- Alarm PIN field now shows help text explaining it must be a valid user code programmed on the panel

## 0.1.14 (2026-05-12)

### Features
- Re-opening plugin config now loads existing zones without requiring re-discovery
- PIN field added to config UI
- SAVE enabled on load if config already exists; disabled after fresh discovery until Save Configuration is clicked
- Validation warns if IP, password, or PIN are missing before saving

## 0.1.12 (2026-05-12)

### Bug Fixes
- Move Save Configuration button to right (primary action position)
- Homebridge SAVE button disabled until Save Configuration is clicked
- Motion and smoke sensor type inference handles truncated zone names (e.g. "Motio" → motion, "Smoke D" → smoke)

## 0.1.11 (2026-05-12)

### Bug Fixes
- Friendly error messages when discovery fails (bad IP, unreachable host, timeout)

## 0.1.10 (2026-05-12)

### Bug Fixes
- Add `repository` field to package.json so Homebridge can fetch release notes from GitHub

## 0.1.9 (2026-05-12)

### Bug Fixes
- Password and PIN no longer appear in debug logs
- MaxListenersExceededWarning resolved — supports systems with more than 10 zones
- Discovery correctly strips "Seconds Ago" time prefix from zone names

## 0.1.8 (2026-05-12)

### Bug Fixes
- UI server compiled as native ESM — fixes `require is not defined` error under Node with `"type":"module"`

## 0.1.7 (2026-05-12)

### Bug Fixes
- Include `CHANGELOG.md` in published npm package so Homebridge can display it

## 0.1.6 (2026-05-12)

### Bug Fixes
- UI server now uses `HomebridgePluginUiServer` and calls `this.ready()` — without this the settings modal spun indefinitely

## 0.1.5 (2026-05-12)

### Bug Fixes
- UI server loads correctly — added `homebridge-ui/package.json` to resolve ESM/CJS conflict

## 0.1.0 (2026-05-12)

### Features
- Initial release
- TPI client with correct UNO hex parsing and status code table (fixes all upstream bugs)
- Auto-discovery via HTTP scrape of UNO web interface — no manual zone configuration
- SecuritySystem accessory: stay, away, night, disarm via direct TPI commands
- Zone accessories: ContactSensor, MotionSensor, SmokeSensor, CarbonMonoxideSensor
- Custom Homebridge UI with Discover System button

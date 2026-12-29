# EnvisaLink UNO TPI protocol

The UNO's TPI (Third Party Interface) is a plain TCP connection on port 4025. It resembles the EnvisaLink TPI for Honeywell panels, but the commands, status codes and several messages differ.

Sources:
- Envisacor's **EnvisaLink UNO TPI Programmer's Document**, version 1.08 (September 2025), the official reference.
- Testing against a UNO on firmware 01.01.183 to 01.01.198. Where the panel differs from the document, this page says so.
- EyezOn's [UNO firmware changelog](https://www.eyezon.com/uno_ip_alarm_panel_updates_log.html).

## Connection

- The UNO is the server; it sends `Login:` when a client connects. The client must send the password (the same as for the UNO's local web page) and a carriage return within 10 seconds.
- The UNO answers `OK` and a full state dump, or `FAILED` and closes the socket. With no password in time it sends `Timed Out` and closes.
- The document says both that the UNO accepts only one client on port 4025 (section 2.1) and that it handles up to 8 concurrent TPI sessions (section 2.3).
- **Every command must fit in a single IP packet.** The UNO cannot reassemble a command split across packets; it reports an error and ignores it. Write each command with one `write()`.
- There is no encrypted variant: the TPI and the web page are plain text on the local network.

```
← Login:
→ <password>
← OK,,%01,…$,,%02,…$,,%04,…$,,%05,…$,,%06,…$,,
```

## Framing

- Messages from the UNO: `%CC,<data>$`. A CR and/or LF may follow the `$`.
- Seen on the panel: several messages on one line, separated by `,,`, e.g. `OK,,%01,<data>$,,%02,<data>$,,`.
- Commands to the UNO: `^CC,<data>$`. **The comma is required even with no data** (`^0D,$`); without it the UNO answers `^00,03` (syntax error).
- Each command is answered with `^CC,EE$`, where `CC` echoes the command and `EE` is a response code (below).
- Characters sent outside `^…$`, if they are `0`-`9`, `*` or `#`, are keystrokes on the default partition (1 unless changed with `^01`). Other characters are ignored. The UNO does not answer keystrokes.

## Commands to the UNO

| Code | Action | Data |
|---|---|---|
| `^00` | Poll; also triggers a `%05` | none |
| `^01` | Change the default partition for keystrokes | `<1-8>` |
| `^02` | Dump zone timers (answered with `FF`) | none |
| `^03` | Keypress on a given partition | `<partition>,<0-9, * or #>` |
| `^04` | Bypass a zone | 3-digit zone |
| `^05` | Unbypass a zone | 3-digit zone |
| `^06` | Bypass all open zones in a partition | `<partition>` |
| `^07` | Unbypass all zones in a partition | `<partition>` |
| `^08` | Stay arm (starts the exit delay; no code needed) | `<partition>` |
| `^09` | Away arm (starts the exit delay; no code needed) | `<partition>` |
| `^0A` | **Toggle or pulse a programmable output (PGM).** Not an arm command. | 2-digit PGM, `01`-`14` |
| `^0C` | Send the state dump again (`%01`, `%02`, `%04`) | none |
| `^0D` | Host information (answered with `%05`) | none |
| `^10` | Door chime on or off | `<partition>,<0 or 1>` |
| `^11` | **Panic alarm.** On a monitored panel this calls emergency services. | `<partition>,<0 fire, 1 medical, 2 silent police>` |
| `^12` | Disarm | `<partition>,<4-6 digit user code>` |

This plugin sends `^03`, `^08`, `^09`, `^0D` and `^12`. It never sends `^0A` or `^11`.

### Arming with no entry delay (HomeKit Night)

There is no `^` command for it. The plugin types the keypad sequence instead: `*`, `9`, then the user code, one key per `^03` command, 400 ms apart:

```
→ ^03,1,*$         ← ^03,00$
→ ^03,1,9$         ← ^03,00$
→ ^03,1,<digit>$   ← ^03,00$   (once per digit of the code)
← %02,0800000000000000$        exit delay
← %02,1600000000000000$        armed, about 30 s later
```

Tested on firmware 01.01.198, which reports the result as status `16` (not in the document; see below). The firmware changelog for 1.1.195 says "TPI now supports Zero-Entry Delay arming". On older firmware the keys may be accepted without the panel arming.

## Response codes

The document shows one digit (`0`); the panel sends two (`00`). Compare them as numbers. If several apply, the UNO sends the highest.

| Code | Meaning |
|---|---|
| 0 | Accepted |
| 1 | Receive buffer overrun: a command arrived while another was still being processed |
| 2 | Unknown command |
| 3 | Syntax error in the data |
| 4 | Receive buffer overflow (not used) |
| 5 | Receive state machine timeout (not used) |
| 6 | Cannot be completed, e.g. arming a partition that is already armed or not ready |
| 7 | Invalid user code |
| 8 | Partition, zone or PGM out of range |

## Messages from the UNO

| Code | Meaning | Data |
|---|---|---|
| `%01` | Zone state | 32 hex characters: a bitfield of 128 zones. Bytes in order; within a byte, the least significant bit is the lowest zone. Zone 1 = `01……`, zone 5 = `10……`, zone 64 = `80` in byte 8. 1 = open or faulted. |
| `%02` | Partition state | 16 hex characters: one status byte per partition, partition 1 first. See the table below. |
| `%03` | Contact ID event | `QXXXPPZZZ0`, decimal: qualifier (1 event, 3 restore), CID code, partition, zone or user, padding. Sent when the panel reports to EyezOn or the monitoring station. |
| `%04` | Zone bypass state | Bitfield, same layout as `%01`; 1 = bypassed |
| `%05` | Host information | `<MAC>,<type>,<firmware>,<default partition>,<YYYYMMDDhhmmss>`. Sent after login and after `^00` / `^0D`. The firmware field is padded, e.g. `01.01.198 -  `. |
| `%06` | Partition trouble | 16 hex characters: one trouble byte per partition (below) |
| `%07` | Zone temperatures | 256 hex characters, one byte per zone; temperature = byte / 2 − 40 °C; `00` = unknown |
| `%08` | Partition temperatures | Inside, then outside, temperature per partition, same encoding |
| `%09` | Keypad one-time sound | `<partition>,<B beeps or Z tone>,<count or seconds>`, e.g. `%09,1,B,06` (six beeps, the usual acknowledgement) |
| `%0A` | Keypad persistent sound | `<partition>,<buzzer on between beeps>,<beeps>,<interval>`; all zeros = stop |
| `%10` | Partition chime | 8 characters, one per partition: `0` none, `1`-`7` chime type |
| `FF` | Zone timer dump | 128 little-endian 16-bit timers, counting down from `FFFF` (open now) in 5-second ticks |

Seen on firmware 01.01.198 when arming Stay with `^08`: `%09,1,B,06` as the exit delay started, no keypad sound during it, and `%0A,1,0,0,0` once armed.

### `%02` partition status

The UNO's codes differ from the EVL-3/4 table. Parse each byte as **hex**.

| Hex | Status | Note |
|---|---|---|
| `00` | Not used / does not exist | |
| `01` | Ready | |
| `02` | Ready to arm, zones bypassed | |
| `03` | Not ready | |
| `04` | Armed Stay | |
| `05` | Armed Away | |
| `06`, `07` | Not used | |
| `08` | Exit delay | |
| `09` | Armed Away, zero entry delay | |
| `0C` | Entry delay | |
| `11` | In alarm | |
| `16` | Armed Stay, zero entry delay | Not in the document. Seen on 01.01.198 after `*9` + code; the EyezOn app shows "STAY ARMED - ZERO ENTRY DELAY". |

The document says other, transitory states may appear and should be treated as busy. This plugin keeps the last known HomeKit state for any status it does not recognise, and logs it.

### `%06` trouble bits

| Bit | Trouble |
|---|---|
| 0 (LSB) | Service required (see the panel's logs) |
| 1 | AC power failure |
| 2 | Wireless device low battery |
| 3 | Server offline |
| 4 | Zone trouble (fault, tamper) |
| 5 | System battery overcurrent |
| 6 | Bell or siren absent or faulted |
| 7 | Wireless device supervisory fault |

The document numbers these bits 1 to 8.

## Web page (used for discovery)

`http://<host>/` with HTTP basic auth, user `user` and the TPI password. Each zone appears as:

```html
<SPAN TITLE="CLOSED:  Front Door">1</SPAN>
<SPAN TITLE="CLOSED: 67 Minutes Ago Back Door">2</SPAN>
<SPAN TITLE="OPEN:  Garage Door">3</SPAN>
```

That is: `OPEN` or `CLOSED`, an optional time since the last change, then the zone name as set on the panel (about 16 characters at most). The text inside the tag is the zone number.

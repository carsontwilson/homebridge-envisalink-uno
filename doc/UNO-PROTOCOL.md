# EnvisaLink UNO TPI protocol

The UNO's TPI (Third Party Interface) is a plain TCP connection on port 4025. It resembles the EnvisaLink TPI for Honeywell panels, but the commands, status codes and several messages differ.

Sources: the UNO client in [ufodone/pyenvisalink](https://github.com/ufodone/pyenvisalink) (`uno_client.py`, `uno_envisalinkdefs.py`), EyezOn's [UNO firmware changelog](https://www.eyezon.com/uno_ip_alarm_panel_updates_log.html), and testing against a UNO on firmware 01.01.183 to 01.01.198.

## Framing

- Lines end with `\n`. The UNO often puts several messages on one line, separated by `,,`:
  `OK,,%01,<data>$,,%02,<data>$,,`
- Messages from the UNO: `%CC,<data>$`
- Commands to the UNO: `^CC,<data>$`. **The comma is required even with no data** (`^0D,$`); without it the UNO answers `^00,03` (syntax error).
- Command results: `^CC,RR$`, where `CC` echoes the command.

## Login

```
← Login:
→ <password>
← OK,,%01,…$,,%02,…$,,%04,…$,,%05,…$,,%06,…$,,
```

A wrong password is answered with `FAILED`. After `OK` the UNO sends a full state dump.

## Messages from the UNO

| Code | Meaning | Data |
|---|---|---|
| `%01` | Zone state | 32 hex characters: a bitfield of 128 zones. Bit *n* (LSB first within each byte) set = zone *n*+1 faulted (open, motion). Read bytes in order; no byte swapping. |
| `%02` | Partition state | 16 hex characters: one status byte per partition, 8 partitions. See the table below. |
| `%04` | Zone bypass state | Bitfield, same layout as `%01` |
| `%05` | Host information | `<MAC>,UNO,<firmware>,<unknown>,<YYYYMMDDHHmmss>` |
| `%06` | Partition trouble | 16 hex characters: one bitmask per partition (see below) |
| `%00` | Keypad update | Arrives on the UNO but carries no usable state |
| `%09`, `%10` | Unknown | Seen on firmware 01.01.198 alongside zone changes (e.g. `%09,1,B,06`, `%10,10000000`); not documented |

### `%02` partition status (UNO firmware 1.0.124 and later)

The UNO's codes differ from the EVL-3/4 table. Parse each byte as **hex**.

| Hex | UNO status | EVL-3/4 meaning of the same code |
|---|---|---|
| `00` | NOT_USED | NOT_USED |
| `01` | READY | READY |
| `02` | READY_BYPASS | READY_BYPASS |
| `03` | NOT_READY | NOT_READY |
| `04` | ARMED_STAY | ARMED_STAY |
| `05` | ARMED_AWAY | ARMED_AWAY |
| `06` | ARMED_MAX | ARMED_MAX |
| `08` | EXIT_DELAY | IN_ALARM |
| `09` | ARMED_ZERO_ENTRY_DELAY | ALARM_IN_MEMORY |
| `0C` | ENTRY_DELAY | — |
| `11` | IN_ALARM | — |

### `%06` trouble bits

| Bit | Trouble |
|---|---|
| 0 | Service required |
| 1 | AC power failure |
| 2 | Wireless device low battery |
| 3 | Server offline |
| 4 | Zone trouble |
| 5 | System battery overcurrent |
| 6 | System bell fault |
| 7 | Wireless device faulted |

## Commands

The UNO takes direct commands, not virtual keypad key presses.

| Command | Action | Data |
|---|---|---|
| `^08` | Stay arm | `<partition>` |
| `^09` | Away arm | `<partition>` |
| `^12` | Disarm | `<partition>,<user code>` |
| `^04` | Bypass zone | `<zone>` |
| `^05` | Unbypass zone | `<zone>` |
| `^0C` | Send the full state dump again | none |
| `^0D` | Host information (answered with `%05`) | none |
| `^11` | Panic alarm | `<partition>,<type>`: 0 fire, 1 ambulance, 2 police |

This plugin uses `^08`, `^09`, `^12` and `^0D`.

**Zero-entry-delay arming:** firmware 1.1.195 added it to the TPI, but the command is not documented. `^0A,<partition>` is not it: on firmware 01.01.183 and again on 01.01.198 the UNO answered `^0A,00` (accepted), but the panel did not arm and sent no `%02` change. The EyezOn app labels the mode "Arm No Entry (*9)", a keypad sequence, so the TPI route may be keypress-style rather than a `^` command.

### Command results

| `RR` | Meaning |
|---|---|
| `00` | Command accepted |
| `01` | Receive buffer overrun (another command was still being processed) |
| `02` | Unknown command |
| `03` | Syntax error |
| `04` | Receive buffer overflow |
| `05` | Receive state machine timeout |
| `06` | Command could not be completed (e.g. already armed) |

## Web page (used for discovery)

`http://<host>/` with HTTP basic auth, user `user` and the TPI password. Each zone appears as:

```html
<SPAN TITLE="CLOSED:  Front Door">1</SPAN>
<SPAN TITLE="CLOSED: 67 Minutes Ago Back Door">2</SPAN>
<SPAN TITLE="OPEN:  Garage Door">3</SPAN>
```

That is: `OPEN` or `CLOSED`, an optional time since the last change, then the zone name as set on the panel (about 16 characters at most). The text inside the tag is the zone number.

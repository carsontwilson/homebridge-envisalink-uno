# homebridge-envisalink-uno

[![certified-by-homebridge](https://img.shields.io/endpoint?url=https://raw.githubusercontent.com/homebridge/plugins/latest/assets/badges/homebridge-envisalink-uno.json&style=flat&logo=homebridge&logoColor=white&label=)](https://github.com/homebridge/plugins/wiki/Certified-by-Homebridge)
[![npm version](https://img.shields.io/npm/v/homebridge-envisalink-uno.svg)](https://www.npmjs.com/package/homebridge-envisalink-uno)
[![npm downloads](https://img.shields.io/npm/dt/homebridge-envisalink-uno.svg)](https://www.npmjs.com/package/homebridge-envisalink-uno)

A Homebridge plugin for the **EnvisaLink UNO** alarm panel. It finds your zones automatically and puts your alarm in HomeKit: arm Home or Away and disarm from the Home app, Siri and automations, with every zone as a sensor.

It talks to the UNO directly on your local network (the UNO's TPI on port 4025). It needs no cloud account and sends nothing anywhere else.

---

## Requirements

- An EnvisaLink UNO. EVL-2DS, EVL-3 and EVL-4 modules are not supported: use [homebridge-envisalink-ademco](https://github.com/haywirecoder/homebridge-envisalink-ademco) or [homebridge-envisalink](https://github.com/dustindclark/homebridge-envisalink) for those.
- Homebridge 1.8 or 2.x
- Node.js 22 (v22.10.0 or later), 24 or 26

---

## Installation

Search for **`homebridge-envisalink-uno`** in the Homebridge plugin search and install it, then open the plugin's settings.

---

## Setup

### 1. Find your UNO's IP address and password

Your UNO has a web page on your local network. Sign in at `http://<uno-ip>/` with:
- **Username:** `user`
- **Password:** your TPI password. On newer UNOs the default is the **last 6 characters of the device's MAC address** (printed on the label). On older ones it may be `user`.

> **Forgot the password?** Sign in to the [EyezOn portal](https://www.eyezon.com), select your device, and choose **Manage Device → Reset Device Password**. This resets it to the MAC address default.

### 2. Configure the plugin

In the plugin settings, enter:

| Field | Description |
|-------|-------------|
| **IP Address** | The UNO's address on your local network |
| **Password** | The TPI password from step 1 |
| **Alarm PIN** | A 4 to 6 digit user code programmed on your panel, used to disarm and to arm Night from HomeKit. Do not use the installer code. |

Click **Discover System** to read your zones from the UNO. Check the sensor type of each zone (contact, motion, smoke or CO), then click **Save Configuration**, then **Save**.

### 3. Make sure HomeKit can reach the plugin

The plugin runs as a Homebridge child bridge on its own port, which your iPhone and home hub must be able to reach on your local network.

- Find the port in Homebridge under the plugin's child bridge settings (the QR code screen), and set it to a **fixed value**. If it changes on every restart, HomeKit loses the accessories.
- If Homebridge runs in **Docker with bridge networking**, publish that port in your container configuration. With host or macvlan networking, or a native install, nothing more is needed.

### 4. HomeKit

After Homebridge restarts you will have:
- A **Security System** accessory to arm and disarm
- A **sensor** for each zone

---

## HomeKit arm modes

| HomeKit mode | Sent to the UNO | What the panel does |
|---|---|---|
| **Home** | `^08` Stay arm | Perimeter armed, interior motion off, entry delay on |
| **Away** | `^09` Away arm | Everything armed, entry delay on |
| **Night** | Keypad `*` `9` + PIN | Stay armed with **no entry delay**; needs the alarm PIN |
| **Off** | `^12` Disarm | Disarmed; needs the alarm PIN |

### Night mode

In HomeKit, Night means arming with **no entry delay**: the alarm sounds as soon as a door opens. The UNO's TPI has no command for this, so the plugin types the keypad sequence, `*` `9` and then your PIN, the same as "Arm No Entry (*9)" in the EyezOn app. The panel runs its normal exit delay, then shows as Night in HomeKit (the EyezOn app shows "STAY ARMED - ZERO ENTRY DELAY").

Night can only be armed from **Off**, with the panel ready. To go from Home or Away to Night, turn the alarm off first. Typing a user code on an armed panel could disarm it, so the plugin refuses and the log says why.

This needs UNO firmware 1.1.195 or later. If the panel does not arm, the Home app shows a fault for that attempt and goes back to the real state. Arming with `*9` at the keypad or in the EyezOn app also shows as Night in HomeKit.

### If arming does not happen

If the panel refuses to arm (for example a door is open), the Home app goes back to the real state and the log says why. If a status the plugin does not recognise arrives, HomeKit keeps the last known state and the log asks you to [report it](https://github.com/carsontwilson/homebridge-envisalink-uno/issues). Always trust the panel's own keypad or the EyezOn app over HomeKit, and keep a way to disarm without HomeKit.

## Zone types

| Type | HomeKit accessory |
|------|-------------------|
| `contact` | Contact Sensor (default) |
| `motion` | Motion Sensor |
| `smoke` | Smoke Sensor |
| `co` | Carbon Monoxide Sensor |

Discovery guesses each zone's type from its name; you can change it before saving. Zone names come from the panel and are limited to about 16 characters there. To rename a zone, rename it on the panel and run Discover System again.

---

## What a healthy log looks like

```
[EnvisaLink UNO] Connected to EnvisaLink UNO at 192.168.1.50 (firmware 01.01.198)
```

After that, the plugin checks the connection every minute. If the UNO goes quiet for three minutes, the plugin reconnects. If it cannot reach the UNO, it logs one warning and keeps retrying, less often each time (at most every 5 minutes), and logs `Connected to EnvisaLink UNO …` again when it is back. While the plugin does not know the panel's state, for example when the UNO has been unreachable for more than 30 seconds, the Security System and sensors show **No Response** in the Home app rather than a state that may be wrong. After every arm or disarm the plugin expects the panel to report a change within five seconds. If it doesn't, the Security System shows a fault in the Home app, so a command that didn't reach the panel can't go unnoticed. Problems the panel reports (for example AC power failure or a low wireless battery) appear in the log as warnings.

Turn on Homebridge debug mode to see every message exchanged with the UNO.

---

## Background

This is a new plugin written for the UNO. It is not a copy of the EVL-3/4 plugins. The UNO uses different TPI commands and status codes, and has a web page the plugin can read zones from, so it needs its own implementation. The protocol notes in [doc/UNO-PROTOCOL.md](doc/UNO-PROTOCOL.md) are based on Envisacor's UNO TPI Programmer's Document (v1.08), the [pyenvisalink](https://github.com/ufodone/pyenvisalink) UNO client, and testing with a real UNO. Thanks to [@haywirecoder](https://github.com/haywirecoder), whose [homebridge-envisalink-ademco](https://github.com/haywirecoder/homebridge-envisalink-ademco) was the starting point for that research.

---

## Development

```bash
npm install
npm run lint
npm run build
```

See [doc/ARCHITECTURE.md](doc/ARCHITECTURE.md) for how the plugin is put together.

---

## License

[MIT](LICENSE)

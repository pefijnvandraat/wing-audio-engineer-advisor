# WING Audio Engineer Advisor Live

A local-first, read-only engineering advisor for Behringer WING audio and console state. Hardware data is never represented as live until it has been obtained from a connected device. The dashboard's demonstration data is labeled as simulated.

## Status

This repository contains an initial local dashboard, read-only WING OSC discovery/channel queries, input-only ASIO capture, per-input peak/RMS and spectrum analysis, and deterministic protocol/DSP tests. A prioritized advice feed examines all captured inputs, regardless of which channel is selected. No WING console or WING USB ASIO capture has been used for validation, so actual hardware queries, capture, mapping, performance, and extended stability remain unverified. The requested snapshot-analysis `.docx` and real snapshot examples were not supplied.

The only selected console interface is documented WING OSC read/query traffic over UDP. The bridge discovers only a manually entered private IPv4 address. It blocks channel queries when the reported firmware is outside the inspected documentation range, and it does not send OSC messages with parameter values or expose a general-purpose console command endpoint.

Copilot Chat is optional and disabled by default. When enabled and explicitly consented to, it sends the question and cached console settings to online model inference. A separate opt-in can include fresh derived ASIO measurements; no raw audio is sent. Each question starts a new conversation. See [the architecture](docs/ARCHITECTURE.md) and [the WING protocol reference](docs/WING_PROTOCOL_REFERENCE.md).

## Run locally

Install the .NET 10 SDK, then from the repository root run:

```powershell
dotnet run --project bridge\WingAudioEngineerBridge.csproj
```

Open `http://127.0.0.1:8765`. The dashboard starts with clearly labeled simulated values and simultaneous advice from synthetic inputs using the same analysis rules as capture. **Settings** contains the ASIO, console and mapping controls. On Windows, select a driver and explicitly start input-only capture to show actual ASIO measurements and FFT. Assign mappings only after independently checking them; their role, WING channel, and tap point are user-declared, not verified by the application. Console monitoring is opt-in and reads name, fader and mute for the selected channels, with paced requests and individual field timestamps. Its actual refresh time depends on the network and mixer and has not been hardware-tested. There is no automatic console connection or capture.

After restoring dependencies, an alternative Windows launcher is `.\Start-WingAdvisor.ps1`. Use `-Port 8766` to choose another localhost port. The bridge also accepts `WING_ADVISOR_PORT` (1024–65535). Do not run two instances on the same port.

Console observations and changes are stored locally under `%LOCALAPPDATA%\WingAudioEngineerAdvisor`, separately by port, with up to 1,000 observations and 1,000 changes. Mappings last only until the bridge stops. Download the JSON report to preserve the current session's observations. The FOH/stream comparison uses manually mapped ASIO stereo inputs and short-window RMS/correlation, **not LUFS** or calibrated loudness. All-input advice covers near-full-scale peaks and a cautious low-frequency-energy observation; feedback, masking, EQ/dynamics and loudness advice are not implemented.

Run the deterministic protocol tests with:

```powershell
dotnet run --project tests\ProtocolTests\ProtocolTests.csproj
```

To opt into Copilot Chat, set `WING_ADVISOR_ENABLE_COPILOT_CHAT=true` before starting the bridge. You also need valid Copilot SDK authentication or your own configured model provider. A chat request is sent only after checking the consent box; see [the trade-offs and boundary](docs/ARCHITECTURE.md#optional-copilot-chat).

## Project documents

- [Protocol reference and compatibility matrix](docs/WING_PROTOCOL_REFERENCE.md)
- [Architecture and Copilot Chat trade-offs](docs/ARCHITECTURE.md)
- [Hardware setup and verification status](docs/HARDWARE_SETUP.md)
- [Testing and validation status](docs/TESTING.md)

## Safety and verification

- Mixer interaction is read-only and advisory.
- Never treat demonstration values, an unresponsive device, or stale data as live measurements.
- Audio and console state are independent inputs; a failure in one must not be reported as a failure in the other.
- Copilot Chat must be explicitly enabled and must not receive raw audio by default.
- Automated tests and protocol-document review do not count as hardware verification.

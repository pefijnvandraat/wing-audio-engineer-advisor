# WING Audio Engineer Advisor Live

A local-first, read-only engineering advisor for Behringer WING audio and console state. Hardware data is never represented as live until it has been obtained from a connected device. The dashboard's demonstration data is labeled as simulated.

## Status

This repository contains a local dashboard, read-only WING OSC queries, input-only ASIO capture, audio analysis, and an initial offline `snapshot.8` importer. A prioritized advice feed examines all captured inputs, regardless of which channel is selected. No WING console or WING USB ASIO capture has been used for validation, so actual hardware queries, capture, mapping, performance, and extended stability remain unverified. The requested snapshot-analysis `.docx` was not supplied; its methodology has not been reconstructed.

The only selected console interface is documented WING OSC read/query traffic over UDP. The bridge discovers only a manually entered private IPv4 address. It blocks channel queries when the reported firmware is outside the inspected documentation range. It sends only allowlisted parameter reads and a fixed `*` channel-data query, and exposes no general-purpose console command endpoint.

Copilot Chat is available by default but sends nothing until you give consent and press Send. Your question and eligible settings from the active console-monitoring session then go to online model inference. Console addresses and imported snapshots are excluded. A separate opt-in can include fresh derived ASIO measurements; no raw audio is sent. Each question starts a new conversation. See [the architecture](docs/ARCHITECTURE.md) and [the WING protocol reference](docs/WING_PROTOCOL_REFERENCE.md).

## Run locally

Install the .NET 10 SDK, then from the repository root run:

```powershell
dotnet run --project bridge\WingAudioEngineerBridge.csproj
```

Open `http://127.0.0.1:8765`. The dashboard starts with clearly labeled simulated values and simultaneous advice from synthetic inputs using the same analysis rules as capture. **Settings** contains the ASIO, console and mapping controls. On Windows, select a driver and explicitly start input-only capture to show actual ASIO measurements and FFT. Assign mappings only after independently checking them; their role, WING channel, and tap point are user-declared, not verified by the application. Opt-in console monitoring reads name, fader, mute, the configured main input connection, low-cut switch/frequency, and EQ/dynamics on/off and model for selected channels. The main connection may not be selected; EQ bands, compressor settings, and actual routing are not inferred. Each field has a timestamp, and actual refresh time depends on the network and mixer. These reads have not been tested on hardware. There is no automatic console connection or capture.

While capture is running, the bridge saves a derived snapshot of the latest audio buffer every 10 seconds, retaining up to 360 snapshots locally per app port. These snapshots are not continuous peaks or loudness measurements. No raw audio, driver names, or simulated demo data are saved.

The dashboard can import a `.snap` file up to 1 MiB in supported `snapshot.8` JSON format, without connecting to a mixer. The parsed document and summary remain in bridge memory until removed or restarted; they appear in explicitly requested reports but are never sent to Copilot. Browse saved sections and inputs independently of the audio selection, and choose saved Main or Bus sends for a shared-input switch count. Raw processing values are shown without assumed units or interpretation. The app compares low-cut switch and EQ/dynamics switch and model against fresh same-field readings from the active monitoring session. It compares saved name and mute only with matching fresh node-control readings, not effective readings. Saved fader comparison is unsupported. EQ bands, dynamics settings and actual routing are not analyzed or compared. Snapshot firmware describes the saved file, not live protocol compatibility. USB mode, saved sample rate and routing are historical declarations, not evidence of present-day routing.

After restoring dependencies, an alternative Windows launcher is `.\Start-WingAdvisor.ps1`. Use `-Port 8766` to choose another localhost port. The bridge also accepts `WING_ADVISOR_PORT` (1024–65535). Do not run two instances on the same port.

Console observations, changes, and user-declared mappings are stored locally under `%LOCALAPPDATA%\WingAudioEngineerAdvisor`, separately by port. Up to 1,000 observations and 1,000 changes are retained. The saved mapping includes the driver name, input roles, channel numbers and tap points, and remains unverified. JSON and CSV reports include observations, selected snapshot fields and comparisons; printing produces a separate session report. The FOH/stream comparison uses manually mapped ASIO stereo inputs and short-window RMS/correlation. At 48 kHz, the advisor also shows K-weighted three-second and gated integrated livestream loudness and loudness-range estimates for the mapped stereo inputs. Integration and range reset after a mapping change or capture gap and are limited to six uninterrupted hours. A four-times-interpolated peak estimate uses the latest approximately one second; it can under-read inter-sample peaks and is not certified true peak. Optional user-entered limits apply only to the short-term value and last for the browser session. **These estimates are not compliance-verified.** Other sample rates are not implemented. All-input advice includes near-full-scale peaks and cautious observations of low-frequency energy, low crest factor, sustained tones and cross-input frequency overlap. These observations do not prove compression, feedback or masking; detailed EQ/dynamics-setting advice is not implemented.

Run the deterministic protocol tests with:

```powershell
dotnet run --project tests\ProtocolTests\ProtocolTests.csproj
node --test tests\dashboard-chat.test.js
```

Copilot Chat requires valid Copilot SDK authentication or your own configured model provider. The **Chat** button opens a separate window. Both sharing choices start off and are remembered separately in this browser profile for the local app address; you can uncheck either at any time, but this does not cancel a request already sent. Only these choices are stored as browser preferences. To disable the feature, set `WING_ADVISOR_ENABLE_COPILOT_CHAT=false` before starting the bridge or Windows launcher. A chat request is sent only after consent and pressing Send; see [the trade-offs and boundary](docs/ARCHITECTURE.md#optional-copilot-chat).

## Project documents

- [Protocol reference and compatibility matrix](docs/WING_PROTOCOL_REFERENCE.md)
- [Architecture and Copilot Chat trade-offs](docs/ARCHITECTURE.md)
- [Hardware setup and verification status](docs/HARDWARE_SETUP.md)
- [Testing and validation status](docs/TESTING.md)
- [Acceptance status and remaining work](docs/ACCEPTANCE.md)

## Safety and verification

- Mixer interaction is read-only and advisory.
- Never treat demonstration values, an unresponsive device, or stale data as live measurements.
- Audio and console state are independent inputs; a failure in one must not be reported as a failure in the other.
- Copilot Chat requires consent for each submission and never receives raw audio.
- Automated tests and protocol-document review do not count as hardware verification.

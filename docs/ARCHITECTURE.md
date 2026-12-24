# Architecture

## Operating boundary

The application is intended to run locally on Windows. The audio capture, console connection, measurements, history, and reports are independent of any model service. Console access is read-only; recommendations never apply mixer changes.

The console protocol is OSC over UDP, selected because the supplied WING references document read queries and channel state paths. OSC itself also supports writes, so the adapter must expose only purpose-built read operations and must never accept an arbitrary path/value pair. See [WING_PROTOCOL_REFERENCE.md](WING_PROTOCOL_REFERENCE.md).

USB audio capture uses NAudio.Asio on Windows, in capture-only mode with no output channels. The bridge validates the selected driver's enumerated name, input count, and sample-rate support; it copies callback buffers to a bounded queue and computes per-input peak/RMS and near-full-scale counts away from the native callback. One-second accumulation evaluates every input independently of dashboard selection. An independent worker analyzes every input's 4096-frame FFT for relative low-frequency energy; the FFT does not block the capture callback or buffer-consumer task. A bounded 4096-frame window also supports selected-input FFT and explicit stereo-pair correlation/RMS; gaps reset the window. Values older than two seconds are unavailable, not live. Capture and CPU performance are not hardware-verified. User-declared, driver-specific mappings and tap points are not proof of actual signal routing.

## Data trust and correlation

Every displayed observation should carry its source, timestamp, freshness, and verification state. The dashboard must distinguish:

- measured audio from the ASIO driver;
- settings retrieved from a compatible console;
- imported snapshot values;
- simulated demonstration data;
- engineering inference and recommendation.

Missing mappings, unknown tap points, stale console values, and demo-mode data must not be presented as confirmed live evidence. Loss of one input must not stop or falsify the other.

## Optional Copilot Chat

Copilot Chat is an optional assistant layered on top of the local advisor, not a control plane for the mixer.

1. Keep the local advisor usable with Copilot disabled and without sign-in or internet access.
2. When explicitly enabled, use the official [Microsoft Copilot SDK](https://github.com/microsoft/copilot-sdk) with a spawned stdio runtime. The SDK client runs in the bridge and the native Copilot runtime runs as its child process; requests are handled by the HTTP service, never from an ASIO callback.
3. Use SDK `CopilotClientMode.Empty`, disable configuration discovery, and provide no shell, filesystem, MCP, or mixer tools. The assistant receives a bounded text summary of cached console settings and, only with separate consent, fresh derived ASIO measurements. No raw audio or automatic transcript is sent.
4. Treat console labels, snapshot strings, and measurements as untrusted context. The assistant may explain observations and suggest checks, but cannot issue OSC commands. No tool or endpoint for mixer writes is to exist.
5. Make the external data boundary explicit before the first prompt. Users should be able to disable the feature and continue offline. In this implementation, it is disabled unless `WING_ADVISOR_ENABLE_COPILOT_CHAT=true` is set and a consent checkbox is checked for submission.

### Local-only and account/network trade-offs

The SDK can host its native Copilot runtime in the local process, but that is not local inference or an offline model. A chat prompt and the attached state summary are sent to the authenticated model service. The normal Copilot path requires GitHub Copilot authentication/entitlement; BYOK can use another provider but still requires that provider's credentials and network access. The SDK may persist conversation state in its local Copilot session-state directory. Local-only mode must not initialize a Copilot session or send prompts/context. The bridge sets `COPILOT_TELEMETRY_DISABLED=true` before SDK startup; this does not disable the model request itself.

The bridge is bound to `127.0.0.1`. Chat POST requests require a same-origin browser request and explicit consent. SDK v2's default in-process runtime is not a sandbox and has no crash isolation; this implementation explicitly uses the spawned stdio runtime. That isolates the native runtime process, but the SDK client itself is still hosted by the bridge.

The implemented chat is **context-in, answer-out with no model tools**. It receives cached, queried channel name, fader, mute, IP, timestamps, and freshness markers. A second checkbox separately permits sending fresh per-input peak, RMS, crest factor, near-full-scale counts, silence, buffer size, sample rate, overrun count, and timestamp. Stopped, failed, stale, future-dated, or incomplete capture yields no measurements; demo data and raw audio are never included. Measurements are for the latest buffer, not integrated loudness or verified WING channels. Each question uses a new model session, so declining audio consent on a later question cannot carry earlier audio context forward. The model cannot query or change the console itself. A later read-only query tool would need a typed allowlist, freshness checks, strict output limits, and dedicated tests. Never provide an arbitrary OSC or wapi command tool.

## Current implementation state

Implemented: single-file dashboard with separate Settings and clearly labeled synthetic demo advice using the same analysis rules as capture; localhost bridge; optional read-only WING polling for channel name/fader/mute with a firmware gate; input-only ASIO capture; all-input peak and low-frequency advice; on-demand FFT and stereo correlation; user-declared mappings; bounded locally persisted console change history and JSON report; and optional Copilot, disabled by default. Polling checks identity each cycle, spaces requests by at least 50 ms, tracks field timestamps, and backs off on errors; it is not a simultaneous or one-second console scan. The advisor does not displace another OSC subscription. Channel detail selection does not control analysis. Console history is kept in `%LOCALAPPDATA%\WingAudioEngineerAdvisor\history-<port>.json` and may include console IPs, names, fader and mute settings. Up to 1,000 latest observations and 1,000 changes are retained; changes are observed differences, not a complete audit trail.

Not implemented: exhaustive EQ/dynamics/routing monitoring, verified channel mapping, snapshot parsing, persistent audio measurement history, standards-based loudness, feedback/masking advice, or full FOH/livestream analysis. RMS comparison is not LUFS. No hardware functionality has been verified.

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
2. When a consented request is sent, use the official [Microsoft Copilot SDK](https://github.com/microsoft/copilot-sdk) with a spawned stdio runtime. The SDK client runs in the bridge and the native Copilot runtime runs as its child process; requests are handled by the HTTP service, never from an ASIO callback.
3. Use SDK `CopilotClientMode.Empty`, disable configuration discovery, and provide no shell, filesystem, MCP, or mixer tools. The assistant receives a bounded text summary of cached console settings and, only with separate consent, fresh derived ASIO measurements. No raw audio or automatic transcript is sent.
4. Treat console labels, snapshot strings, and measurements as untrusted context. The assistant may explain observations and suggest checks, but cannot issue OSC commands. No tool or endpoint for mixer writes is to exist.
5. Make the external data boundary explicit before the first prompt. Users should be able to disable the feature and continue offline. The form is available by default; `WING_ADVISOR_ENABLE_COPILOT_CHAT=false` disables it, and unrecognized values also disable it. Both sharing choices start unchecked and are saved independently in local browser storage for that browser profile and app address; changing either choice updates other open views. Submission requires the saved consent choice and an explicit Send action. The app does not store questions or measurement data as preferences. Browser storage errors prevent sending and are displayed.

### Local-only and account/network trade-offs

The SDK can host its native Copilot runtime in the local process, but that is not local inference or an offline model. A chat prompt and the attached state summary are sent to the authenticated model service. The normal Copilot path requires GitHub Copilot authentication/entitlement; BYOK can use another provider but still requires that provider's credentials and network access. The SDK may persist conversation state in its local Copilot session-state directory. Local-only mode must not initialize a Copilot session or send prompts/context. The bridge sets `COPILOT_TELEMETRY_DISABLED=true` before SDK startup; this does not disable the model request itself.

The bridge is bound to `127.0.0.1`. Chat POST requests require a same-origin browser request and explicit consent. SDK v2's default in-process runtime is not a sandbox and has no crash isolation; this implementation explicitly uses the spawned stdio runtime. That isolates the native runtime process, but the SDK client itself is still hosted by the bridge.

The implemented chat is **context-in, answer-out with no model tools**. It receives queried channel name, fader, mute, main input connection and EQ/dynamics switch and model only for the active, error-free monitoring session. Readings from earlier sessions or other consoles, console addresses, and imported snapshots are excluded; individual fields have age-based freshness markers. A second checkbox separately permits sending fresh per-input peak, RMS, crest factor, near-full-scale counts, silence, buffer size, sample rate, overrun count, and timestamp. Stopped, failed, stale, future-dated, discontinuous, or incomplete capture yields no measurements; demo data and raw audio are never included. Measurements are for the latest buffer, not integrated loudness or verified WING channels. Each question uses a new model session. The model cannot query or change the console itself. The spawned SDK runtime uses `%LOCALAPPDATA%\WingAudioEngineerAdvisor\Copilot` for its own data and may store chat content there. The user reported that an interactive test worked; this does not establish reliability for other accounts or networks.

## Current implementation state

Implemented: single-file dashboard with separate Settings and clearly labeled synthetic demo advice using the same analysis rules as capture; localhost bridge; optional read-only WING polling for channel name/fader/mute, configured main input connection, low-cut switch/frequency and EQ/dynamics on/off and model, with a firmware gate; input-only ASIO capture; all-input peak, low-frequency, and conservative crest-factor observations; on-demand FFT and stereo correlation; user-declared mappings; bounded locally persisted console change and audio measurement history and JSON report; and optional Copilot, available by default with consent required. Polling checks identity each cycle, spaces requests by at least 50 ms, tracks field timestamps, and backs off on errors; it is not a simultaneous or one-second console scan. Main connection may not be the selected input; processing parameters are model-dependent and are not inferred from model names. The advisor does not displace another OSC subscription. Channel detail selection does not control analysis. Console history is kept in `%LOCALAPPDATA%\WingAudioEngineerAdvisor\history-<port>.json` and may include console IPs and queried settings. Up to 1,000 latest observations for each field group and 1,000 changes are retained; changes are observed differences, not a complete audit trail.

The crest-factor observation uses frame-weighted RMS and the highest sample peak over an approximately one-second interval. It is informational, not proof of compression or an instruction to adjust dynamics; naturally sustained signals can also have low crest factor.

An informational sustained-tone observation checks whether a dominant narrow frequency persists across three recent FFT windows. It is a heuristic, not a feedback detector: normal instruments and test tones can trigger it. Gaps, changed frequencies, capture restarts and dropped-buffer discontinuities reset the observation.

The frequency-overlap observation compares prominent FFT bins across simultaneously captured inputs with similar short-window RMS levels. It reports at most eight pairs, prioritizing stronger signals. Overlap is not a psychoacoustic masking measurement and may be normal for stereo pairs, doubling or unison sources. The observation does not recommend an automatic EQ adjustment.

Audio history is stored in `%LOCALAPPDATA%\WingAudioEngineerAdvisor\audio-history-<port>.json`. A background service independently samples the latest fresh ASIO buffer every 10 seconds while capture is active, retaining up to 360 snapshots. It does not retain demo values, raw samples, or driver names. Each entry is one buffer, not a continuous peak or loudness measurement; gaps and stopped capture are not interpolated. The dashboard reports storage errors. JSON reports include historical snapshots.

Mappings saved through Settings are stored in `%LOCALAPPDATA%\WingAudioEngineerAdvisor\audio-mappings-<port>.json`, including the driver name, input roles, channel numbers and user-declared tap points. They survive a bridge restart but remain unverified and apply only to that driver. A failed save is reported instead of replacing the current mapping.

At 48 kHz, captured samples also pass through the two K-weighting filters specified in [ITU-R BS.1770-4, Annex 1](https://www.itu.int/rec/R-REC-BS.1770-4-201510-S/en), with 100 ms power segments used to compute 400 ms and three-second stereo readings. Three-second short-term measurement uses an ungated rectangular window, as described in [EBU Tech 3341](https://tech.ebu.ch/publications/tech3341). Gated integrated estimates use 400 ms blocks with 75% overlap, a -70 LUFS absolute gate and a relative gate 10 LU below the absolute-gated mean. Integration starts only for explicitly mapped stream inputs and resets after any mapping change or dropped capture block. It is unavailable after six uninterrupted hours until capture is restarted; its in-memory power blocks are not persisted. The cited ITU edition is superseded; no standards conformance testing has been performed. Measurements require fresh capture, distinct inputs and a full window. The user can set an optional browser-session range for the three-second reading, not for programme compliance. Raw samples are not saved to history or reports.

The mapped pair's estimated loudness range uses three-second powers every 100 ms, -70 LUFS absolute gating, a relative gate 20 LU below the absolute-gated mean, and the 95th minus 10th percentile, based on [EBU Tech 3342 v4](https://tech.ebu.ch/docs/tech/tech3342v4_0.pdf). It resets with mappings or gaps, shares the six-hour limit, and has not passed EBU conformance tests.

Offline snapshot import accepts only JSON marked `snapshot.8`, at most 1 MiB, and rejects duplicate object keys. The original parsed document and derived summary are held in memory; explicit null, zero, and missing fields remain distinct. Raw sections and processing fields are shown without assumed units or model compatibility. JSON, CSV and printable reports include private imported data. The independently selected snapshot input compares a small group of identical processing switch/model fields and, when available, saved name and mute controls from a fresh node read. Effective name, mute and fader readings are not equivalent to saved controls and are not compared; saved fader comparison remains unsupported. The user can select saved Main or Bus send switches for a shared-input count, which does not establish a complete signal path. The app never uses saved firmware as live compatibility evidence, infers active routing, or shares imported snapshots with Copilot. No imported data is persisted by the bridge.

For the mapped livestream pair, an additional four-times interpolated inter-sample peak estimate uses a 48-tap windowed-sinc filter and approximately one second of peak history. This estimation is informed by the oversampling discussion in BS.1770-4 Annex 2, but the filter is not a certified implementation and can under-read true peak. It is labeled dBFS, not certified dBTP. It resets on mapping changes and capture gaps.

Not implemented: exhaustive snapshot analysis, EQ/dynamics/routing monitoring, verified channel mapping, certified true-peak metering, reliable feedback or masking diagnosis, or full FOH/livestream analysis. The separate RMS comparison is not LUFS. Loudness and interpolated peaks are unavailable at sample rates other than 48 kHz, and neither hardware nor conformance is verified.

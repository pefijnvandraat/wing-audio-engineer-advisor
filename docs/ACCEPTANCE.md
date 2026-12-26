# Acceptance status

This is a work-in-progress record, not a declaration that the v3 specification is complete.
One identity query and a short two-input ASIO capture were performed against hardware. No channel-setting queries, playback, or mixer writes were performed.

| Area | Current status | Remaining evidence or work |
|---|---|---|
| Read-only console monitoring | Documented firmware-gated OSC reads and paced polling; channel reads tested with synthetic responses. A single physical identity response was observed. | Channel responses, compatibility and long-running behavior are unverified. Polling does not meet the requested near-real-time rates. Model-specific EQ, dynamics, routing and meter coverage is incomplete. |
| ASIO input capture | Input-only capture, bounded queue, per-input analysis and gap handling are implemented. A brief physical two-input capture succeeded. | Other configurations, 48-channel capture, reconnect, ordering, timing and long-session stability are unverified. |
| All-input advisor | Independent peak, crest, low-frequency, sustained-tone and spectral-overlap observations with cautious language and tracked live statuses. | These are heuristics, not confirmed diagnoses. Full instrument-specific engineering rules and robust field-aware EQ/dynamics correlation remain incomplete. |
| Snapshot | Local `snapshot.8` import, raw section browsing independent of audio, saved USB slots, selectable Main/Bus send-flag counts, removal and limited fresh processing and node-control comparisons. One supplied file was checked locally. | Node reads and live comparisons have synthetic tests only; saved fader comparison, model-specific validation and engineering interpretation, complete signal paths, and broader cross-source comparisons remain incomplete. Raw values are retained without assuming units. Creator firmware is historical, not live protocol eligibility. |
| USB routing | Saved mode, listed output slots and saved assignments are displayed without inferring a live route. | Verify actual mode, connections, USB feeds, tap points and mapping on hardware. |
| FOH and livestream | Dashboard comparison for user-mapped stereo RMS/correlation and 48 kHz loudness, range and inter-sample-peak estimates. | These are not complete mix engineering. Production target compliance, true-peak certification and hardware/conformance tests remain open. |
| History and reporting | Bounded local derived history, sampled RMS/change graph, live advice lifecycle, selected comparisons, JSON, CSV and printable session report. | Historical buffers are sampled, not continuous maxima or complete loudness history. Report and lifecycle requirements are not exhaustive. |
| Copilot Chat | Available by default and sends only on explicit question submission. Eligible active-console settings and fresh derived audio measurements are included when available; raw audio and imported snapshots are excluded. The user reported a successful interactive test. | Other accounts and networks remain unverified. |
| Demonstration | Synthetic data is explicitly labeled and available without capture or monitoring. | It is not evidence of hardware or acoustic performance. |
| Stress | A deterministic 48-input, 48 kHz bounded-queue exercise covers synthetic overload, gaps and reconnect. | It is accelerated and short; it does not demonstrate real-time performance or multi-hour hardware stability. |
| Reference methodology | Both supplied protocol references were consulted. | The original snapshot-advisor Word guide is unavailable; its contents were not invented. |

# Testing and validation

## Current evidence

- **Documentation review:** both supplied protocol PDFs were retrieved and extracted. The author-maintained source states V3.1.3-b for firmware 3.1.3 and above; the manufacturer-hosted source states V3.0.6-27 for firmware 3.0.6-27 and above.
- **Automated tests:** deterministic tests pass for read-query address allowlisting, OSC response encoding/decoding, malformed packet handling, firmware gating, private IPv4 validation, peak/RMS/clipping metrics, silence detection, FFT frequency/amplitude, and Copilot-context source/freshness boundaries.
- **ASIO analysis:** synthetic interleaved buffers verify per-channel peak/RMS and clipping counts, independent silence, and malformed-frame rejection. ASIO device enumeration and capture still require Windows hardware validation.
- **All-input feed:** synthetic transient samples on two unselected inputs in the same one-second interval generate two independently prioritized observations; the following quiet interval clears them. This is not a hardware or performance test.
- **Demo advice:** deterministic synthetic signals on multiple inputs exercise the same peak and spectral advice rules as live capture, with explicit simulated labels.
- **Console cycle:** a 40-channel synthetic cycle with immediate mock responses and 50 ms request spacing took 7.39 seconds on the development PC; this is not hardware performance. Tests check one discovery, 120 allowlisted reads and individual field freshness, including legacy records without field timestamps.
- **Low-frequency observation:** synthetic bass-frequency, mid-frequency, and silent windows verify energy fraction and the conservative informational threshold; real sources may naturally have high low-frequency energy.
- **Rolling FFT/stereo:** deterministic split buffers, a known sine frequency, inverted stereo, silence, invalid inputs, and stale windows are tested without starting ASIO.
- **Navigation:** the isolated browser preview was checked for Settings/dashboard navigation, preservation of a selected demo channel, and continued audio-state polling while Settings was open.
- **Settings/history:** synthetic tests verify mapping validation, attribution of changes to the same IP/channel, and local history persistence across store instances. Monitoring is opt-in and limited to name/fader/mute; JSON report export was smoke-tested.
- **Protocol fixtures:** unit tests use locally generated synthetic OSC packets with documented shapes; they are not captured WING traffic.
- **Build:** bridge and Copilot SDK integration compile in the installed .NET 10 preview SDK. Copilot model sign-in and a live model turn were not tested.
- **Copilot audio context:** synthetic tests verify opt-in defaults, bounded fresh measurements, exclusion of simulated data and driver names, and omission of measurements from stopped, failed, stale, future-dated, or incomplete capture. No model request was made.
- **Dashboard:** embedded JavaScript syntax check passes. The dashboard's generated demonstration values are explicitly labeled; browser interaction has not been hardware-tested.
- **Hardware test required:** WING OSC discovery and read queries, WING USB ASIO capture, meter calibration, reconnect behavior, channel mapping, performance, and extended sessions. The repository exposes capture controls and measures ASIO inputs, but no physical ASIO device was available for validation.
- **Hardware verified:** none.

## Minimum validation plan

1. Unit-test OSC packet encoding/decoding and reject malformed packets.
2. Test that the console client can only emit enumerated read-query addresses with no value arguments.
3. Use deterministic synthetic input for peak, RMS, dBFS, FFT bins, band energy, silence, clipping, and stereo correlation tests. Current coverage includes peak/RMS/dBFS, FFT bins, silence, and near-full-scale sample counts; band energy and stereo tests remain.
4. Verify staleness and data-source labels during disconnects.
5. Verify Copilot-disabled operation without credentials or network. If enabled, test that the SDK receives only the explicitly supplied summary and has no tools capable of filesystem, shell, or mixer access.
6. Perform hardware tests with a WING and driver before claiming any hardware-dependent criterion complete.

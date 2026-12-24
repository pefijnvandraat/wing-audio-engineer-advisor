# WING protocol reference

## Sources inspected

| Priority | Source | Version and compatibility stated by the document | Retrieval and comparison |
|---|---|---|---|
| 1 | [Author-maintained WING Remote Protocols](https://drive.google.com/file/d/1-iptgd2Uxw4qPEbmegG2Sqccf8AbRRfk/view?usp=drive_link) | V3.1.3-b; WING firmware 3.1.3 and above. Copyright line says 2020-26; no separate revision date is stated on the cover. | Retrieved from the supplied Google Drive link and extracted for review. Covers OSC, native/binary interfaces, wapi, metering, and MIDI SysEx. |
| 2 | [WING Remote Protocols FW 3.0.6](https://cdn-media.empowertribe.com/f255e02a7d164692b3ac2aff862cfcad/WING%20Remote%20Protocols%20FW%203.0.6.pdf) | V3.0.6-27; WING firmware 3.0.6-27 and above. | Retrieved from the supplied PDF URL and extracted for review. Covers the same major interfaces. |

The author-maintained document is the newer reference by its version and stated firmware compatibility. This does **not** establish which firmware is installed on a particular console. The protocol is not enabled against a device until its reported firmware and model have been checked.

Review scope for this implementation: both documents were retrieved and extracted; their covers, compatibility statements, contents, OSC transport/GET/subscription sections, relevant channel read-only fields, and meter-interface descriptions were examined. The full native/binary, wapi, and MIDI SysEx command inventories were not exhaustively audited because none is selected for implementation.

## Compatibility matrix

| Protocol | Document version | Documented firmware scope | Read capability | Subscription/streaming capability | Implementation status | Hardware verification |
|---|---|---|---|---|---|---|
| OSC over UDP | V3.1.3-b; V3.0.6-27 | Respectively FW 3.1.3+; FW 3.0.6-27+ | Documented `/?` console identification and address/node GETs. OSC also supports writes, so this application must restrict its sender to approved no-argument queries. | One active OSC subscription at a time; it expires unless renewed within 10 seconds. | Narrow read-only discovery and channel polling implemented; no subscription. | Not tested; no console available. |
| Native/binary interface | V3.1.3-b; V3.0.6-27 | Same as each source above | The documents describe native parameter access, including reads and writes. | Binary event/meter interfaces are documented; details and lifecycle differ from OSC. | Not selected for the initial adapter; broader surface increases the read-only enforcement burden. | Not tested. |
| wapi | V3.1.3-b; V3.0.6-27 | Library version should match the console firmware family; a specific installed library is not available here. | C API provides data retrieval functions, but also has state-changing operations. | Documents event and meter APIs, including meter request renewal. | Not implemented; the native library and its ABI are not bundled or validated here. | Not tested. |
| MIDI SysEx | V3.1.3-b; V3.0.6-27 | Console MIDI configuration and firmware apply. | Documented in the control/remote protocol material; not selected as a read-only monitoring path. | No suitable continuous read-only subscription path established for this application. | Not implemented. | Not tested. |

## Verified OSC facts and pages

Page references below are the printed page numbers in the two PDFs.

- **Discovery:** send the five-byte `WING?` UDP datagram to the manually configured console IP on port `2222`; the response carries `WING,<ip>,<name>,<model>,<serial>,<firmware>` (both sources, p. 16). Do not scan the local network.
- **Discovery response format:** the `WING?` probe returns an ASCII comma-delimited identity datagram. The implementation checks the response prefix, field count, and reported IP against the configured target.
- **OSC transport:** standard OSC traffic uses UDP port `2223`. The documented `/?` query returns an OSC message with a string identity argument (both sources, pp. 19-20).
- **Read/query form:** a parameter GET is sent as the address with no value arguments; a node GET can retrieve multiple values. The documents explicitly distinguish reads from OSC writes (both sources, pp. 20-23). A path that is writable in the protocol must only be sent with the no-argument query form.
- **Read-only fields:** the channel table explicitly labels `/ch/1/$name`, `/ch/1/$fdr`, and `/ch/1/$mute` as read-only reflected values (FW 3.0.6 PDF, pp. 47-48). These are preferable for initial display. Example replies use OSC strings for the name and string/float/integer values for the reflected fader/mute paths; the implementation validates the returned address and decodes documented OSC types. The manual's channel examples are templates; parameter availability and channel count must still be checked for the reported console model.
- **EQ and dynamics:** channel parameter layouts are documented in the FW 3.0.6 PDF, pp. 48-50 and later channel pages. Queries may retrieve only fields documented for the matching firmware/model; undocumented plugin parameters stay unknown.
- **Subscriptions:** one OSC subscription is active at a time, and it must be renewed within 10 seconds (both sources, pp. 16 and 29-30 in FW 3.0.6). The adapter should not subscribe without accounting for the possibility of displacing another console client's subscription.
- **Metering:** the binary interface documents a dedicated meter communication channel and meter data structures (FW 3.0.6 PDF, pp. 96-97); wapi documents meter request/renew operations later in the reference. This is not an OSC channel meter. No binary meter implementation is selected or validated.
- **Current implementation:** the bridge sends only the `WING?` discovery probe and no-argument OSC GETs for `/ch/<1..40>/$name`, `/ch/<1..40>/$fdr`, and `/ch/<1..40>/$mute`. Discovery and channel reads require a manually entered RFC1918/link-local IPv4 address. The bridge rejects parsed firmware below 3.0.6-27 or an unparseable version. Response payloads are runtime-validated; no hardware response fixture is claimed.
- **Polling limits:** continuous monitoring is opt-in. Each cycle discovers and checks firmware once, then sends three individual GETs per selected channel, spaced at least 50 ms apart. On a timeout or protocol error, the cycle stops and retries with a 2–30 second exponential backoff. Fields retain separate retrieval timestamps; old stored values without field timestamps are stale. A synthetic 40-channel cycle with immediate mock responses took 7.39 seconds on the development PC; this is not a hardware performance result. Actual network and mixer response times are unknown. There are no group dumps or subscriptions, and EQ/dynamics/routing are not monitored. History records observed differences, not every intermediate change.

## Version differences and limitations

- The FW 3.0.6 document states a maximum of 16 simultaneous connected clients; V3.1.3-b states 24 (p. 16 in each). UDP is described as connectionless, but OSC's single-subscription limit still applies. Do not rely on the older client limit for newer firmware.
- V3.1.3-b describes the WING family and firmware branches more recently than the older reference. The sources do not provide an exhaustive per-model/per-firmware compatibility table for every parameter.
- OSC, native/binary, and wapi can access state-changing operations. Their presence is not permission to call them. No setters, generic OSC send endpoint, snapshot recall, or mixer-write UI may be added to the read-only advisor.
- The exact firmware/model returned by an actual console is not known in this environment. A device outside the source's stated firmware scope must show unsupported/unverified status rather than silently using these paths.

## Snapshot analysis source

The requested `Prompt - Analyse Snap file Behringer Wing.docx` was not present in the inspected workspace. Its methodology, criteria, and report format are therefore unknown and have not been reconstructed. Snapshot parsing is not implemented until a real sample and its format are available.

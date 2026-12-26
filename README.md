# WING Audio Engineer Advisor Live

A local-first, read-only engineering advisor for Behringer WING audio and console state. Hardware data is never represented as live until it has been obtained from a connected device. The dashboard's demonstration data is labeled as simulated.

## A quick look

Select a picture to open it at full size.

<table>
  <tr>
    <td width="50%" valign="top">
      <a href="https://github.com/user-attachments/assets/24f8b69d-8dd2-40cc-9001-94cedc849264"><img src="https://github.com/user-attachments/assets/24f8b69d-8dd2-40cc-9001-94cedc849264" width="100%" alt="Wing Routing Viewer showing a synthetic kick-drum channel linked to its sources, buses and main outputs, with two saved-setting checks listed below the graph"></a>
      <br><b>Wing Routing Viewer</b><br>
      Open a saved WING snapshot without a mixer connection and follow where a channel's signal is sent. Up to three settings worth checking appear below the graph.
    </td>
    <td width="50%" valign="top">
      <a href="https://github.com/user-attachments/assets/beb281db-c73c-430f-9872-f20b33a290d6"><img src="https://github.com/user-attachments/assets/beb281db-c73c-430f-9872-f20b33a290d6" width="100%" alt="3D Mix Universe view with simulated inputs drawn as instruments around the mix, and the kick input marked for possible feedback"></a>
      <br><b>3D Mix: Universe</b><br>
      See all inputs together in one scene, with their levels and any alerts, such as possible feedback, shown on the input concerned.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <a href="https://github.com/user-attachments/assets/25198681-daed-487d-8919-8d8a6472e8dc"><img src="https://github.com/user-attachments/assets/25198681-daed-487d-8919-8d8a6472e8dc" width="100%" alt="3D Mix Soundstage view with simulated inputs stacked by frequency from 20 Hz to 20 kHz across a left-to-right stage, with FOH and livestream balance markers"></a>
      <br><b>3D Mix: Soundstage</b><br>
      Check the left/right balance of the front-of-house and livestream mixes, with each input's sound laid out from low to high frequencies.
    </td>
    <td width="50%" valign="top">
      <a href="https://github.com/user-attachments/assets/a5e3aeec-4597-4f70-bb8b-a0bb156991ad"><img src="https://github.com/user-attachments/assets/a5e3aeec-4597-4f70-bb8b-a0bb156991ad" width="100%" alt="3D Mix Spectrum view showing five seconds of simulated frequency history from 20 Hz to 20 kHz"></a>
      <br><b>3D Mix: Spectrum</b><br>
      Follow how the selected input's sound changes from low to high frequencies over the last few seconds.
    </td>
  </tr>
</table>

_All four pictures show the app's built-in simulated demo data and a synthetic snapshot file. No real console, live audio or personal settings appear in them._

## Status

This repository contains a local dashboard, read-only WING OSC queries, input-only ASIO capture, audio analysis, and an initial offline `snapshot.8` importer. A prioritized advice feed examines all captured inputs, regardless of which channel is selected. A single console identity probe and a short two-input WING USB ASIO capture have been observed on one setup. Channel queries, mapping, broader capture configurations, performance, and extended stability remain unverified. The requested snapshot-analysis `.docx` was not supplied; its methodology has not been reconstructed.

The only selected console interface is documented WING OSC read/query traffic over UDP. The address field starts empty; enter the console's private IPv4 address to connect. The bridge discovers only a manually entered address. It blocks channel queries when the reported firmware is outside the inspected documentation range. It sends only allowlisted parameter reads and a fixed `*` channel-data query, and exposes no general-purpose console command endpoint.

Copilot Chat is available by default but sends nothing until you press Enter in the question box. Your question, eligible settings from the active console-monitoring session, and fresh derived ASIO measurements when available then go to online model inference. Console addresses, imported snapshots and raw audio are excluded. Each question starts a new conversation. See [the architecture](docs/ARCHITECTURE.md) and [the WING protocol reference](docs/WING_PROTOCOL_REFERENCE.md).

## Run locally

Install the .NET 10 SDK and Node.js, then from the repository root run:

```powershell
npm --prefix mix-visuals ci
dotnet run --project bridge\WingAudioEngineerBridge.csproj
```

The bridge build also builds the offline 3D files. Run the `npm ci` command again after a dependency update; publishing includes the built files and upstream license.

Open `http://127.0.0.1:8765`; do not open `index.html` directly. The dashboard starts with clearly labeled simulated values and simultaneous advice from synthetic inputs using the same analysis rules as capture. **Settings** contains the ASIO, console and mapping controls. On Windows, refresh the driver list, select a driver and its current sample rate and input count, then explicitly start input-only capture to show actual ASIO measurements and FFT. A listed driver does not prove a USB device is present. The advisor does not change the driver's sample rate. Assign mappings only after independently checking them; their role, WING channel, and tap point are user-declared, not verified by the application. Opt-in console monitoring reads name, fader, mute, the configured main input connection, low-cut switch/frequency, and EQ/dynamics on/off and model for selected channels. The main connection may not be selected; EQ bands, compressor settings, and actual routing are not inferred. Each field has a timestamp, and actual refresh time depends on the network and mixer. These reads have not been tested on hardware. There is no automatic console connection or capture.

While capture is running, the bridge saves a derived snapshot of the latest audio buffer every 10 seconds, retaining up to 360 snapshots locally per app port. These snapshots are not continuous peaks or loudness measurements. No raw audio, driver names, or simulated demo data are saved.

The **Wing Routing Viewer** button opens a separate window to import a `.snap` file up to 1 MiB in supported `snapshot.8` JSON format, without connecting to a mixer. Closing the window keeps the current snapshot and selection until removed or restarted. The parsed document and summary remain in bridge memory until removed or restarted; they appear in explicitly requested reports but are never sent to Copilot. Select a saved channel for a draggable routing graph; **Wider** adds supported downstream sends and raw output patches without claiming a strip-to-patch connection. The compact analysis reviews supported saved settings across channels and shows at most three potential checks, with incomplete data identified separately. It requires explicit evidence of channel, source-selection and route states, and does not establish a live fault or audible path. Choose saved FOH and Stream report outputs in the toolbar; on narrow windows they move under **Outputs**, and the toolbar scrolls horizontally. Snapshot firmware, routing and other settings are historical, not evidence of present-day configuration.

The channel overview can show fresh WING names. **Connect & read names** verifies the specified console and reads its 40 channels once, unless healthy monitoring already supplies them. The read is paced, stops if the address changes or a read fails, and does not start monitoring; start monitoring separately for ongoing updates. Names expire when old. An explicit mapping for the current driver takes priority; otherwise WING USB inputs 1–40 are labeled by channel number only, **not as verified routing**. Names that are unavailable, old, or from another connection fall back to generic labels. When capture is off, available console names are shown without simulated audio or advice.

All-input advice checks every captured input, independently of the selected channel. Urgent peak and possible-feedback alerts appear immediately, even when normal advice is paused, and remain while three clean observations are checked. Stale data is not treated as a clear. Other observations appear after they persist and can be paged three at a time; Calm is the default display pace, which is remembered in this browser without storing audio or mixer data. A qualified warning remains available for at least 30 seconds from its first display, even if it has stopped. **Pin** keeps an item available in the current page; **Show pinned** returns to the pinned items. **Monitor** saves the status to local history and pins a successfully reviewed live item for follow-up. Unpinning does not remove its saved history status. History pages cover all retained observations in a stable order while open. Older bridges show history read-only and do not save feedback-growth alerts; reviews are page-only with a notice until the bridge is updated. Pause and pins last for the open page; historical pins are marked not current. Acknowledged observations are brought back to attention if severity increases or the measured pattern worsens by at least 1 dB (or one percentage point). Names in advice require an explicit current mapping and a fresh console name.

Select a channel name or number to open its levels and spectrum; select it again to close its details. Colored counts beside the meter show distinct current issues at each urgency; select a count to open the advice window for only that input and urgency. The **All-input advice** button opens the same window with all advice. The window also has all-input urgency filters and **Back to all**. The speaker icon identifies a growing tone that may be feedback; the flat-topped icon identifies samples near digital full scale. Select either for its evidence and a safe check. Neither proves the cause or the location of clipping. Symbols disappear when capture data is unavailable or the issue clears; they are not historical indicators. The bridge retains approximately one second of peak advice, so a briefly delayed or suspended browser can miss a short event.

With capture and console monitoring confirmed off, Demo shows simulated examples: input 1 has possible feedback, input 2 has near-full-scale samples, and inputs 3–5 demonstrate High, Medium and Low counts. If a retained capture error prevents the demo provider from responding, clearly labelled local examples remain available while the errors remain visible. Demo reviews and pins last only on the page and are never saved to live history. Examples disappear when live, stale, unavailable, or console-only data takes over.

In Demo, **History** shows a rolling hour of simulated levels and changes. Choose a time range or input, or pause the display; use **Show saved history** to see actual retained records instead. The examples stay in the page and never appear in downloads or printed reports.

Right-click a channel, or focus its name and press Shift+F10, to open separate read-only **Properties**, **Routing**, **Effects** or **Sends on Fader** windows. Each remains on its original channel. The Routing graph supports dragging, panning, zoom and fit; its route list provides the same details without relying on the graph. The graph uses the locally embedded Cytoscape 3.35.1 library and its CoSE force layout, with its MIT notice in the HTML. Live audio is associated with a WING input only when an explicit current channel mapping exists; mix-output inputs are not treated as WING channels. Send levels and insert assignments use fresh cached monitor data with the updated bridge and do not verify actual routing or effect status. Older bridges show an availability notice. Snapshot send values are labelled historical, not live and can be viewed separately.

Select a routing graph object to focus on its available incoming and outgoing saved or cached connections; **Return to saved channel** or **Return to initial channel** restores the starting view. The legend explains the node and arrow styles. Hover over an object or arrow to see its available settings; missing or stale values are not guessed. The offline graph can follow saved paths across channels, buses and matrices. Live views show only available fresh cached details, and raw output patch identifiers are never equated with mix strips. A highlighted path describes stored settings or candidates, not proof of an active or audible route.

**3D Mix** opens a separate read-only window with Universe, Soundstage and Spectrum views, using the locally bundled renderer from [3D Musical Universe](https://github.com/pefijnvandraat/3D-Musical-Universe) (MIT; notice in `mix-visuals/UPSTREAM-LICENSE`). Universe uses saved instrument roles, current levels and available advice; its positions are illustrative, not mixer routing or instrument pan. Select an input to open its details in a separate window, or right-click it for the existing channel inspectors. Live Soundstage shows relative RMS balance only for explicitly mapped, fresh FOH and livestream pairs; it does not infer a mono source's stereo position. Spectrum shows recent frequency energy for the selected input, not proof of masking, and leaves gaps between measured readings. Unavailable or stale data is not replaced with demo data. Demo uses clearly marked synthetic data calculated locally in memory. No playback, additional capture or cloud service is used. Graphics-unavailable systems retain the input selector and text measurements.

Drag a panel or Chat box's bottom-right grip sideways, vertically or diagonally to resize it. The column divider adjusts the main layout; **Reset panel sizes** restores the panel and Chat box sizes, including an open separate Chat window.

Drag the dividers to change dashboard widths, or focus a divider and use the arrow keys (Shift for larger steps). Use Height +/− or the bottom-right resize handle for panel height, and **Reset panel sizes** to restore the defaults. **Pop out** opens the channel overview or selected channel in a separate resizable window; **Return to dashboard** or closing that window brings it back. Advice stays in its own window when opened and does not return to the dashboard when closed. Allow pop-ups if the browser blocks them. Keep the original dashboard open: it owns the connection and updates for all panel windows. Small screens stack the panels.

After restoring dependencies, an alternative Windows launcher is `.\Start-WingAdvisor.ps1`. Use `-Port 8766` to choose another localhost port. The bridge also accepts `WING_ADVISOR_PORT` (1024–65535). Do not run two instances on the same port.

An optional Windows app host is in `desktop`. It opens the dashboard and its pop-outs in separate resizable windows without browser address bars; the regular browser remains available. This local build is deliberately pinned to the verified companion in the sibling `wing-inspector-companion-ready` folder on port 8803. It does not start the bridge and refuses to open if that service or its executable files do not match. It requires the .NET 10 Windows Desktop Runtime and Microsoft Edge WebView2 Runtime. Rebuilding or relocating the companion requires updating and verifying the host's pinned identity; this is not a general-purpose launcher for other ports.

Console observations, changes, and user-declared mappings are stored locally under `%LOCALAPPDATA%\WingAudioEngineerAdvisor`, separately by port. Up to 1,000 observations and 1,000 changes are retained. The saved mapping includes the driver name, input roles, channel numbers and tap points, and remains unverified. JSON and CSV reports include observations, selected snapshot fields and comparisons; printing produces a separate session report. The FOH/stream comparison uses manually mapped ASIO stereo inputs and short-window RMS/correlation. At 48 kHz, the advisor also shows K-weighted three-second and gated integrated livestream loudness and loudness-range estimates for the mapped stereo inputs. Integration and range reset after a mapping change or capture gap and are limited to six uninterrupted hours. A four-times-interpolated peak estimate uses the latest approximately one second; it can under-read inter-sample peaks and is not certified true peak. Optional user-entered limits apply only to the short-term value and last for the browser session. **These estimates are not compliance-verified.** Other sample rates are not implemented. All-input advice includes near-full-scale peaks and cautious observations of low-frequency energy, low crest factor, sustained tones and cross-input frequency overlap. These observations do not prove compression, feedback or masking; detailed EQ/dynamics-setting advice is not implemented.

Run the deterministic protocol tests with:

```powershell
dotnet run --project tests\ProtocolTests\ProtocolTests.csproj
node --test tests\dashboard-chat.test.js
```

Copilot Chat appears below the selected-channel area; the **Chat** button also opens a separate window. Press Enter to send a question, or Shift+Enter for a new line. It requires valid Copilot SDK authentication or your own configured model provider. Sending a question authorizes the limited context described above. To disable the feature, set `WING_ADVISOR_ENABLE_COPILOT_CHAT=false` before starting the bridge or Windows launcher. See [the trade-offs and boundary](docs/ARCHITECTURE.md#optional-copilot-chat).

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
- Copilot Chat sends only on an explicit submission and never receives raw audio.
- Automated tests and protocol-document review do not count as hardware verification.

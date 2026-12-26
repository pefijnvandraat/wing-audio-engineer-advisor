# Hardware setup and verification

## Required hardware

- Windows 11 (Windows 10 may work, but is not verified).
- Behringer WING console on a local Ethernet network.
- Behringer WING USB ASIO driver, installed and visible in the dashboard's ASIO device list.
- A known console model and firmware version within a documented protocol range.

## Safe connection checklist

1. Start the bridge with `dotnet run --project bridge\WingAudioEngineerBridge.csproj` and open `http://127.0.0.1:8765`.
2. Enter the console's private IPv4 address manually. Do not use network scanning.
3. Use **Test connection** to request the documented identity response, then check model and firmware against the [protocol reference](WING_PROTOCOL_REFERENCE.md).
4. Only after a documented firmware is reported, manually query one channel. The initial adapter retrieves channel name, fader, and mute state only.
5. Open **Settings**. In **ASIO audio capture · input only**, refresh the device list, choose the WING driver, select the driver's current sample rate and a supported input count, then start capture. An installed driver does not establish that the USB device is connected. The advisor checks the chosen rate and channel count and does not change the driver sample rate.
6. Confirm the live banner, all-input advice, per-input peak/RMS values, and the selected input's FFT. These are measurements from ASIO input samples; USB-to-console mapping/tap point remain UNKNOWN until independently verified. Mappings entered in Settings are user declarations, not verification.
7. Test a deliberate stop and restart. Confirm dropped-buffer count and any driver errors, and verify that no audio is sent to the console and no mixer state is changed.
8. Configure USB-to-console channel mapping and verify the tap point before interpreting EQ/dynamics or comparing FOH and livestream signals.

## Not verified here

One WING identity probe and a brief, two-input 48 kHz ASIO capture were observed on one setup. No channel settings were read during that test. Hardware validation is still required for channel queries, other capture configurations, USB channel order, driver sample formats, latency, reconnection, and long-duration stability.

An imported snapshot's saved USB configuration is historical and does not establish the current console routing or driver settings. Independently verify the live feed count, source, and tap points before treating any ASIO input as a particular channel.

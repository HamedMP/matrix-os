# Matrix Node distribution

[ENG-781](https://linear.app/matrix-os/issue/ENG-781) brings Matrix Node to macOS through Desktop and to unattended Linux computers through the installer. Suggested reviewers are the Studio, Desktop, platform and Matrix Node owners.

A signed-in Desktop user chooses **Set up Matrix Node** for **This computer**. Desktop requests a short-lived single-use pairing code, enrolls with its bundled binary, and starts the foreground node. Studio uses the runtime binding to report Chat readiness. A Linux user can use a reviewed `get.matrix-os.com` installer and the same enrollment protocol. Other surfaces keep their existing remote enrollment flow.

| Boundary | Authority |
| --- | --- |
| Desktop IPC | Trusted main frame and current Desktop account. The renderer supplies no path, command, credential or URL. |
| Platform pairing code and owner readback | Active owner session, rate limits and published enrollment schemas. |
| Node enrollment and heartbeat | Owner-bound code for enrollment, device-code polling, and signed node identity for heartbeat. |
| Package and update | Same-source CI artifacts for packaging, signed Desktop app on Mac, and pinned or signed artifact checksums for standalone Linux. |

The Desktop process supervises the foreground node and uses the node’s state lock to protect its pairing and heartbeat loop. Desktop owns the existing local Herdr socket and skips standalone node Herdr startup. App replacement stages a versioned executable outside the app bundle. Active work stays with the current runtime until handover can preserve the owner lock and live sessions. Retryable failures preserve node identity and the last usable executable. IPC returns fixed state codes, process commands have deadlines and bounded output, and staging uses private temporary files with cleanup.

Verify the published target, hashes and architecture before executing. An installer with neither a trusted checksum nor a configured signing key refuses new downloads. Rust standalone signed updates require the operator-provisioned release public key. Verify correct and corrupt packaging inputs, duplicate setup, process shutdown, pairing retry and checkout-to-package provenance. Qualify an actual signed macOS artifact and the live Studio journey before release. The related ENG-771 platform routes and Studio carry are prerequisites for that receipt.

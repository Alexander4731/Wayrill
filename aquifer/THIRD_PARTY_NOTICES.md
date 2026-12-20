# Wayrill Aquifer third-party components

Wayrill Aquifer and the shared frontend packages are MIT licensed. Dependencies retain their own licenses.

- The shared routing compiler uses RE2JS under the MIT license. The license is bundled in `third-party/re2js-MIT.txt`.
- libavoid-js 0.5.0 and libavoid use LGPL-2.1-or-later. The package, matching wrapper source and Adaptagrams source are bundled in `third-party/`, with hashes and licenses. Follow the adjacent libavoid notice to rebuild or replace the dependency, then rebuild Aquifer with `tools/Build-Aquifer.ps1`.
- WinSCP is an external prerequisite, supplied and installed by the user. Aquifer uses that installation's `WinSCP.exe` and `WinSCP.com`; no WinSCP binaries or source archives are bundled.
- React, React DOM and React Flow: MIT; Lucide: ISC. Tauri and Rust dependencies retain the licenses in their pinned npm/Cargo distributions. The root package-lock.json and aquifer/src-tauri/Cargo.lock identify their resolved versions.

Aquifer does not bundle Xray, the Windows networking service or a VPN adapter driver. The main Wayrill bundle documents those separate components in its root notices. Shared-source extraction does not change these boundaries.

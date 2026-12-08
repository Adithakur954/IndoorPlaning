# Activation and workspace licensing

[Repository overview](../README.md) · [Operational licensing guide](../docs/LICENSING.md) · [Desktop packaging](../src-tauri/README.md)

Indoor Planner uses signed, machine-bound offline grants. A grant determines its activation duration and allowed workspaces. This guide describes the implementation and configuration without including signing material, real machine identifiers or issued activation tokens.

## Responsibilities

| Implementation                                           | Responsibility                                                                  |
| -------------------------------------------------------- | ------------------------------------------------------------------------------- |
| [protocol.js](protocol.js)                               | Envelope signing/verification helpers, grant validation and feature identifiers |
| [Node licensing](../server/licensing/index.js)           | Activation/status endpoints and API licence/feature guards                      |
| [licensing client](../server/licensing/client.js)        | Local activation state and validation                                           |
| [Rust licensing](../service/src/licensing.rs)            | Independent signature, expiry and feature checks for service operations         |
| [ActivationGate](../src/components/ActivationGate.jsx)   | UI activation boundary                                                          |
| [workspace selection](../src/workspace.js)               | Show/select licensed Wi-Fi and Cellular workspaces                              |
| [publisher administration](../scripts/license-admin.mjs) | Key creation and grant issuance tooling                                         |

The protocol uses Ed25519 verification and recognised feature names `wifi` and `cellular`. Older grants without a feature list retain Wi-Fi entitlement. The UI is not the only enforcement point: protected Node and Rust operations also check the licence and relevant workspace.

## Development versus distribution

The supported `npm run dev` launcher sets explicit local development switches for the API and builds the Rust service in debug mode. The Rust development shortcut is restricted to debug builds. Do not carry development switches into a distributed release or describe the shortcut as customer activation.

Production-like Node runs require `LICENSE_PUBLIC_KEY_FILE`. The release Rust service pins its verification key at build time using `INDOOR_LICENSE_PUBLIC_KEY`; the standalone service/build scripts supply it from the public-key file. The desktop build selects its public-key file through `DESKTOP_LICENSE_PUBLIC_KEY_FILE` or its configured default. Both backends must trust the same publisher identity.

The public key is intended for distribution. The private signing key is publisher-only material and must remain outside customer bundles and documentation. Keep actual key contents, issued tokens and local activation databases out of commits, screenshots and examples. See the [operational guide](../docs/LICENSING.md) for publisher procedures, using locally supplied values.

## Activation state and limits

The first successful activation records the start of the signed duration in `licenses.sqlite`. Reusing the same grant does not restart that period. Expiry or invalid activation blocks protected operations without deleting project designs. Renewal requires a valid new grant.

The offline scheme uses the local computer clock and local activation history; it has no trusted online clock. Its resistance to clock/database changes is limited accordingly. Licence entitlement is not a multi-user login system or encryption for project data. The [operational guide](../docs/LICENSING.md) documents these limits in more detail.

## Checks

Run from the repository root:

```powershell
node --test test/licensing.test.js test/licenseGateApi.test.js test/workspaceEntitlements.test.js
cargo test --manifest-path service/Cargo.toml
```

`npm.cmd run license:check` is the integration workflow. Read [its prerequisites](../scripts/check-license-integration.mjs) first: it uses temporary test keys/data and a service executable. Never replace a publisher's existing identity merely to make a test or build pass. Desktop activation-screen startup is checked separately by `npm.cmd run desktop:smoke` after packaging.

# Security Policy

## Supported versions

LaunchDeck is a personal, local-only tool. Only the latest version receives
fixes.

| Version | Supported |
| ------- | --------- |
| 0.1.x   | Yes       |

## Threat model

LaunchDeck runs entirely on your local machine. It does not expose a network
service and does not phone home. The main security concerns are:

- **Malformed configuration**: a tampered `projects.json` must not crash the UI
  or execute arbitrary commands. Configuration is structurally validated on
  both load and restore.
- **Dangerous URL schemes**: external links are restricted to `http:` and
  `https:`. Schemes such as `file:`, `cmd:`, and `javascript:` are rejected.
- **Process mismanagement**: process adoption and stopping are guarded so an
  unrelated process with the same name is not accidentally controlled.

## Reporting a vulnerability

If you find a security issue, please open a GitHub issue describing the problem
and how to reproduce it. Because this is a local tool, please do not include
sensitive data from your own machine in the report.

You can also contact the maintainer directly via GitHub at
https://github.com/NF000.

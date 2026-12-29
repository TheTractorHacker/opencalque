# Security Policy

HomeOS Planner is a fork of [OpenCalque](https://github.com/laurent512/opencalque). It is a separate project with its own releases.

## Supported versions

| Version                  | Supported |
| ------------------------ | --------- |
| The latest 3.2.x release | Yes       |
| Anything older           | No        |

A fix comes in a new release. HomeOS Planner neither updates itself nor checks for a new version, so download it from the [releases page](https://github.com/TheTractorHacker/opencalque/releases), or rebuild from source if that is how you run it.

## Reporting a vulnerability

Please report privately, with GitHub's **[Report a vulnerability](https://github.com/TheTractorHacker/opencalque/security/advisories/new)** button (under the repository's Security tab). Do not open a public issue or pull request for a vulnerability.

Please include:

- the version, or the commit if you built from source, and the operating system or browser;
- which part it is in: desktop app, web app, CLI or MCP server, or self-hosted server;
- what an attacker needs (a file the person opens, an account on the server, access to the network, and so on) and what they gain;
- steps to reproduce it, with the smallest file or request that shows it. Use made-up data, not your own floor plans, tokens or passwords.

This is a hobby project looked after by one person. Replies and fixes are on a best-effort basis, with no promised response or fix times.

## Scope

In scope, as found in this repository:

- the desktop app;
- the web app;
- the command line and the MCP server;
- the [self-hosted server](deploy/homeos/README.md).

## About the installers

The installers on the releases page are **not code-signed**, so your system may warn you the first time you run one. Download them only from this repository's releases page. If you would rather not run an unsigned build, [build from source](README.md#run-from-source).

# DOMstack

**Auto-skip Substack's subscribe-flow interruptions.**

[![CI](https://github.com/AlexCaswen/domstack/actions/workflows/ci.yml/badge.svg)](https://github.com/AlexCaswen/domstack/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

On Substack, after you subscribe to a newsletter, the website chains together a series of
interstitial prompts that cannot be turned off in settings. This Chrome extension automatically
dismisses and skips those annoying intrusions, allowing you to get back to reading your favourite
authors.

## What it skips

- **Pledge prompts** — "Pledge your support" modals with pre-filled dollar amounts
- **Share/tweet nags** — "Share on X", "Tell your friends", "Spread the word"
- **App download prompts** — "Get the Substack app"
- **Post-subscribe surveys** — "Why did you subscribe?"
- **Recommendation walls** — "You might also like" interstitials after subscribing

## What it doesn't touch

- Normal Substack UI (reading, writing, commenting, Notes)
- Paywall prompts on paid posts (those are legitimate access controls)
- Your actual subscription — DOMstack only skips the nagging, not the subscribe action itself

## How it works

DOMstack uses a `MutationObserver` to watch for dynamically injected modals and matches dismiss
buttons by their visible text content (e.g. "No thanks", "Skip", "Maybe later") rather than CSS
class names. This makes it resilient to Substack's frequent frontend updates.

The script only acts after both a modal-like container and recognized prompt text are present. This
avoids hiding unrelated Substack dialogs and keeps the on/off switch reliable.

## Installation

### From source (developer mode)

1. Clone or download this repository
2. Install Node.js 24 and run `npm ci --ignore-scripts`
3. Run `npm run build`
4. Open `chrome://extensions/`
5. Enable **Developer mode** (top right)
6. Click **Load unpacked** and select `.output/chrome-mv3`
7. Done — the extension is active on all `*.substack.com` pages

### From Chrome Web Store

[Install DOMstack from the Chrome Web Store](https://chromewebstore.google.com/detail/domstack/mlplebikjaagepjioojfdmcoiamjffhc).

## Permissions

- **`storage`** — saves your enabled/disabled preference
- **Host: `*.substack.com`** — content script runs only on Substack domains

DOMstack stores only your enabled/disabled preference using Chrome synchronized storage. DOMstack
does not receive this setting, although Chrome may synchronize it between browsers according to your
Google account settings.

## Testing

Run the browser integration tests locally with:

```bash
npm ci --ignore-scripts
npx puppeteer browsers install chrome
npm run verify
```

The project follows the Node.js 24 LTS major channel. WXT builds the Manifest V3 package in
`.output/chrome-mv3`, Svelte renders the popup, and TypeScript covers the popup and content script.
Puppeteer drives Chrome while Node's built-in test runner executes the integration suite. Dependency
lifecycle scripts are disabled during CI installation; Chrome is downloaded explicitly afterward.

Use `npm run dev` for WXT's development mode and `npm run format` to format the project. GitHub
Actions and tagged Cloud Builds both run `npm run verify`, which checks formatting and types, builds
the extension, and runs the browser tests.

The tagged Google Cloud Build runs the same Puppeteer tests against Chrome. The extension ZIP is
created and uploaded to the Chrome Web Store only after all tests pass. The build waits for
asynchronous package validation, then submits the revision for review. After Chrome Web Store
approval, the revision is published automatically. Store validation warnings are treated as release
failures.

The service account used by the build must be added under **Account** in the Chrome Web Store
Developer Dashboard. The Chrome Web Store API must also be enabled in the build's Google Cloud
project.

The public publisher UUID is stored as two Cloud Build substitution fragments because a complete
UUID is incorrectly classified as an OpenVSX access token by GitHub secret scanning.

## Automatic Chrome Web Store releases

Routine extension and npm changes are batched into a weekly Chrome Web Store release. Scheduled CI
runs on Mondays at 16:23 UTC. If it passes and release inputs changed since the last versioned tag,
the workflow increments the patch component. An explicit version in `package.json` above the latest
`vMAJOR.MINOR.PATCH` tag can release immediately after push CI passes on `main`.

The workflow keeps the manifest and lockfile version in sync on a release commit attached to the
tag. The protected `main` branch keeps its reviewed history. To choose a minor or major release,
update the package and lockfile version through a normal PR.

Before merging the release workflow:

1. Confirm the newest version in the Chrome Web Store Developer Dashboard matches a versioned tag or
   set the next version in `package.json` and `package-lock.json` above it.
2. In [Cloud Build Triggers](https://console.cloud.google.com/cloud-build/triggers), confirm the
   DOMstack trigger is enabled, uses `cloudbuild.yaml`, and matches version tags such as `v1.0.3`.
   Use a tag regex such as `^v[0-9]+\.[0-9]+\.[0-9]+$` and check that the trigger has no manual
   approval requirement. Use one publishing trigger for this tag pattern.
3. Configure a
   [Cloud Build notifier](https://docs.cloud.google.com/build/docs/subscribe-build-notifications)
   for the publishing trigger's failed, cancelled, timed-out, and expired builds. The Store emails
   the publisher about review rejections. Enable publication emails in the Developer Dashboard
   Account settings if you also want success notifications.
4. After the workflow merges, confirm that the first eligible passing `main` CI run creates a tag
   and that the tag appears in Cloud Build History.

A failed main CI run or tag workflow opens an issue assigned to the maintainer. If a tagged build
fails after the tag has been pushed, fix the deployment problem and retry that trigger for the same
tag when the source is still valid. If the source itself needs a fix, merge it through CI to produce
a new versioned tag.

## Dependency updates

Renovate opens an individual PR for each dependency and can merge major, minor, and patch updates
after PR checks pass. Routine npm releases wait seven days. Node.js 24 updates stay grouped across
runtime pins. Moving to a new Node major requires updating the supported version in `package.json`
alongside the runtime pins.

For npm dependency updates, Renovate opens a PR only after the update branch passes
`npm ci --ignore-scripts`. A peer dependency conflict leaves the update waiting in the Dependency
Dashboard. Renovate rebases waiting updates as `main` changes, so the npm check can pass after a
compatible dependency update lands. The full `verify` suite runs on the PR.

Renovate assigns @AlexCaswen when a check fails. The daily Renovate escalation workflow also assigns
Renovate PRs that remain open after two days, including PRs blocked by a merge rule.

For unattended merges, configure two GitHub rulesets for `main`:

1. Require the `verify` and applicable CodeQL checks in a ruleset that applies to Renovate.
2. Keep the human approval requirement in a separate ruleset and give the installed Renovate app a
   pull-request-only bypass on that ruleset.

Cloud Build validates and publishes tagged Chrome Web Store releases. Dependency PRs use GitHub
checks for their merge gate.

## Privacy

DOMstack performs all page analysis locally and does not communicate with developer-operated or
third-party servers. Chrome may synchronize the enabled/disabled preference through
`chrome.storage.sync`. DOMstack does not:

- Collect or transmit any data
- Track your browsing or subscriptions
- Communicate with any external server
- Require an account or sign-in

See the full [Privacy Policy](PRIVACY.md).

## Development disclosure

This repository was built with assistance from Claude Opus 4.6 and ChatGPT 5.6 Sol.

## License

[MIT License](LICENSE)

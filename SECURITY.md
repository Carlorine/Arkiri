# Security Policy

## Supported versions

Arkiri is maintained on the default branch and on active pull-request branches that have not been frozen. There is no long-term support channel for older snapshots.

| Surface | Supported |
| :--- | :--- |
| Current default branch | Yes |
| Open, unfrozen pull requests | Best effort |
| Frozen or superseded branches | No |

## Reporting a vulnerability

Please report security issues privately. Do not open a public GitHub issue for a vulnerability.

1. Use [GitHub private vulnerability reporting](https://github.com/Carlorine/Arkiri/security/advisories/new) if it is enabled for this repository.
2. If that form is unavailable, contact the repository owner through GitHub and include a short summary, affected paths, and reproduction notes that do not contain secrets.

Include:

- A description of the issue and its impact
- Steps to reproduce, or a minimal proof of concept
- The commit or branch you tested

You should receive an acknowledgement when the report is read. Please give maintainers a reasonable window to investigate before any public disclosure.

## Scope notes

- The public site is a static build. `@arkiri/studio` and `/_studio/api/*` run only in local `pnpm dev` and are omitted from production `dist/`.
- Optional comment providers (Giscus, Waline) are third-party services. Report issues in those services to their maintainers; report Arkiri integration bugs here.
- Sample content, fonts, and upstream Fuwari code keep their own licenses. See `LICENSE`, `README.md`, and `public/fonts/harmonyos-sc/LICENSE.txt`.

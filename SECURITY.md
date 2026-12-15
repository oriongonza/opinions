# Security

Please report vulnerabilities privately through GitHub Security Advisories on
[oriongonza/opinions](https://github.com/oriongonza/opinions). Do not open a
public issue for a vulnerability.

The main trust boundaries are:

- **Comment submission.** Input is untrusted text. Comments are escaped and
  never rendered as Markdown or HTML.
- **Take bodies.** Take authors have repository write access, but Markdown is
  still sanitized before rendering.
- **The service credentials.** A deployment that can append commits must be
  protected. Use a deploy key scoped to this repository, keep it out of the
  repository, and run a single writer process.
- **The rate limiter.** It is in-memory and process-local. It is a speed bump,
  not an authentication mechanism.

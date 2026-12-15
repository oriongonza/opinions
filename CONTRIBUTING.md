# Contributing

Bug reports and pull requests are welcome.

Before opening a pull request:

```sh
bun install
bun test
bunx tsc --noEmit
bun run verify
```

`bun run verify` checks that any takes in the repository follow the commit
protocol. Content fixtures should be created with the CLI rather than edited in
place, because a published version is immutable.

For changes to the commit protocol or the file format, update
[docs/design.md](docs/design.md) and the verifier together.

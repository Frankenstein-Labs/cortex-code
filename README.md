# Cortex

**Cortex** is an open-source AI code editor by [Frankenstein-Labs](https://github.com/Frankenstein-Labs), built on the Code-OSS (VS Code) engine. It combines a familiar editor, a first-class AI coding agent, and first-party integrations with **Cortex.0** and **Hugging Face Inference**.

## Highlights

- Familiar Code-OSS workbench: editor, terminal, debugger, source control, extensions.
- Built-in AI agent for code generation, editing, repository understanding and terminal workflows.
- Cortex.0 and Hugging Face Inference integration.
- Open VSX extension gallery.
- Available for Windows (x64) and Linux (x64); macOS support is investigated separately.

## Repository layout

```
cortex-code/
  src/            editor core and workbench
  extensions/     built-in extensions (incl. AI agent)
  build/          build and packaging scripts
  product.json    product identity and configuration
  resources/      icons, logos and platform assets
```

## Development

Requirements: Node.js 20.18.0 or later, Python 3, a C++ toolchain and npm.

```bash
npm ci            # install dependencies
npm run compile   # build the sources
npm run watch     # for iterative development
./scripts/code.sh # launch the editor
```

## Build and release

Desktop releases are produced by GitHub Actions
(`.github/workflows/build-release.yml`) for Windows and Linux and published as
GitHub Releases. The Cortex website resolves download links from the latest
release of this repository.

## Branding

Product identity lives in `product.json`. Upstream VS Code attribution and
license notices are preserved in `LICENSE.txt` and `ThirdPartyNotices.txt`.

## License

MIT. See [LICENSE.txt](LICENSE.txt).

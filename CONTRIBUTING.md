# Contributing to Voxkera

Use [GitHub Issues](https://github.com/YAKKUZA13/Voxkera/issues) to report a reproducible bug or discuss a feature. Include the package version, Babylon version when applicable, expected behavior and a small reproduction.

## Local setup

Use Node.js 24+ and npm 11.6.2. From the repository root:

```sh
npm ci
npm run build
npm --workspace @voxkera/example-character run dev
```

## Package boundaries

- Keep `engine-recipe`, `engine-terrain`, `engine-scene` and `voxel-core` independent of Babylon, browser globals and application code.
- Put Babylon integration in `voxel-babylon` or `scene-babylon`; keep Babylon as a peer dependency at the supported version.
- Import package roots across workspaces. Export deliberate public APIs and ship their declarations.
- Keep game rules, catalogs, authored game models and networking in applications. Use small, deterministic fixtures for engine examples and tests.
- Update the public API snapshot with `npm run api:update` only for an intentional API change.

## Verification

Run the checks relevant to the change. Package or runtime changes should pass:

```sh
npm run ci
npx playwright install chromium
npm run smoke:browser
```

`ci` covers builds, types, boundaries, API snapshots, tests and packed-package consumers. The browser smoke checks the production character example with visible canvas, picking, attachments, resize and resource lifecycle checks. It uses Chromium / WebGL; it does not certify every device or graphics backend.

For documentation changes, check links, example code and the rendered layout. Do not update API snapshots or change runtime behavior just to match prose.

## Pull requests and releases

Explain the problem, resulting behavior and validation. Add focused runtime coverage for behavior changes, and update the relevant guide when a public contract changes.

The root and examples stay private. Published versions are immutable: package content, metadata and README changes reach npm through a new version. Preserve existing release archives; never replace an already published version's tarball. Local builds and CI do not publish. See [publishing](docs/publishing.md) for the release process.

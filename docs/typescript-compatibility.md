# TypeScript compatibility

The four pure packages emit NodeNext ESM with explicit `.js` relative specifiers. The isolated tarball consumer typechecks them with TypeScript 6.0.3, NodeNext, strict mode and `skipLibCheck: false`.

The two Babylon adapters retain ESNext/Bundler compilation, as in the original renderer. Their JavaScript is still ESM and runs in ordinary Node and browser bundlers. Babylon stays an exact `7.54.3` peer, with the same version used during development.

Babylon 7.54.3's declarations contain extensionless relative imports, which TypeScript rejects under NodeNext. Its bundled WebGPU declarations also conflict with TypeScript 6's DOM WebGPU declarations. These are upstream declaration constraints, reproduced in an isolated npm installation, not missing Voxkera sources.

Supported adapter consumer configurations, both exercised against packed artifacts:

- TypeScript 6.0.3: `module: ESNext`, `moduleResolution: Bundler`, `strict: true`, `skipLibCheck: true`.
- TypeScript 5.7.3: the same Bundler configuration with `skipLibCheck: false`.

Adapter support under strict NodeNext is not claimed. Fixing it requires an independently tested Babylon upgrade or upstream declaration correction; this migration changes neither Babylon nor its renderer/shaders. No node_modules or global ShaderStore patch is applied.

The pack gate compiles an application fixture using every public package, including actual scene handles and character instances. Public API names and emitted declaration signatures are recorded in `public-api.json`. This complements library typechecking and real JavaScript/runtime/browser tests.

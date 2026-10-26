# @voxkera/engine-recipe

Renderer-independent procedural recipe compilation and character asset validation. Author JSON assets, validate characters, and compile recipe placement into a flat intermediate representation.

[npm](https://www.npmjs.com/package/@voxkera/engine-recipe) · [Source](https://github.com/YAKKUZA13/Voxkera/tree/main/packages/engine-recipe) · [Public API](https://github.com/YAKKUZA13/Voxkera/blob/main/docs/public-api.md#voxkeraengine-recipe) · [MIT](https://github.com/YAKKUZA13/Voxkera/blob/main/LICENSE)

## Install

```sh
npm install @voxkera/engine-recipe
```

## Validate an authored character

```js
import { readFile } from 'node:fs/promises';
import { loadCharacterRecipe } from '@voxkera/engine-recipe';

const result = loadCharacterRecipe(await readFile('character.json', 'utf8'));
if (!result.ok) console.error(result.errors);
```

Use the [character contract](https://github.com/YAKKUZA13/Voxkera/blob/main/docs/character-contract.md) and [example recipe](https://github.com/YAKKUZA13/Voxkera/blob/main/tests/fixtures/warden.json) to author the file. The package also exports `compile`, `loadRecipe` and placement types for procedural recipes; applications provide the primitive registry.

ESM JavaScript and TypeScript declarations are included. Strict NodeNext is supported. This package does not require Babylon or browser globals. Import the package root; source subpaths are not exported.

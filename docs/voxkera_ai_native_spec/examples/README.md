# Examples and verification notes

`character-v1-starter.json` — self-authored small example matching publicly visible Character v1 shape and field syntax. **Not compiled or validated with actual runtime in authoring environment.** Coding agent MUST run:

```bash
npm run validate:character -- docs/ai-native/examples/character-v1-starter.json
```

Then inspect `compileCharacterAsset` actual source/public API and execute. Do not assume that syntax alignment guarantees semantic/voxel correctness. Replace starter with real tested golden example after PR-1, keeping a regression copy.

Official known fixture already in Voxkera repo: https://github.com/YAKKUZA13/Voxkera/blob/main/tests/fixtures/warden.json . Prefer running it first. Avoid copying third-party copyrighted images as test references.

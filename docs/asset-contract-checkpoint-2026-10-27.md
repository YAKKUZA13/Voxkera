# Asset contract checkpoint · 2026-10-27

The originating plan is `D:\projeckt\Tower\docs\sciens\asset-contract-roadmap.md`;
the engine is now maintained in this standalone repository. The current slice
addresses the A4 authoring host and verifies the existing Tower consumer. ARPG
development is deferred by the owner. Two working games remain a release gate.

## Hypotheses and evidence

| Hypothesis | Current result | Evidence / limit |
| --- | --- | --- |
| New nonhumanoid anatomy needs recipe data only | Verified for a blockout | Copper owl: seven parts, scan/flap/alert clips, two sockets; no per-asset TypeScript renderer |
| A normal chat can receive a complete portable contract | Host verified | Public `createCharacterAuthoringPrompt`, generated schema, downloadable kit; no repo/model API key needed by author |
| Invalid chat output can be corrected without losing the good preview | Verified | Exact path/code feedback; strict semantic/compile rejection, input limits, preserved resource counts and late-fixture/edit regression |
| Recipe data survives host import/export | Verified | Raw/single-fenced JSON, canonical validated export, deterministic compile round trip |
| Runtime anatomy/animations/attachments are reusable | Verified | 100 owl instances share seven geometries; independent wing poses, alert marker/completion and attached grip during scanning; cleanup to baseline |
| This reduces end-user authoring time | Not measured | Independent ordinary-chat first response/revisions and a code-authoring time comparison remain open |
| Engine extraction preserves Tower | Verified for the installed 0.1.0 baseline | Artifact guard, nine RTS headless regressions, real canvas browser input, full build/typecheck; this is not Tower running the new unpublished API |
| Two working games validate the engine | Open | Tower verified; editor is a tool; ARPG not started |
| Physical mobile / WebGPU release readiness | Open | This run uses desktop WebGL/SwiftShader; no new phone or WebGPU evidence |

## Changes

- Add one renderer-independent public API: `createCharacterAuthoringPrompt(brief?)`.
  It embeds the schema generated from the existing Zod contract, plus semantic,
  coordinate, animation and resource rules. Character v1 semantics stay unchanged.
- Add `npm run author:character` to write a prompt/schema/starter kit for use in
  ordinary chat. It does not contact a model or send a message.
- Extend the editor with prompt/feedback downloads, bounded file import, strict
  whole-response fence handling, validated recipe export and visible validation
  status. New edits/builds invalidate older asynchronous fixture/file loads.
- Hide nonpickable socket markers by default, with an explicit inspection toggle.
- Add the owl fixture, host/runtime and browser regressions. Update packaged
  skill references to standalone Voxkera and distinguish unpublished APIs.

## Reproduction and artifacts

```sh
npm run ci
npm run smoke:browser
npm run author:character -- --brief "Copper owl with scanning and hinged wings"
```

`artifacts/browser/report.json` records the tested workspace, backend, image pixel
checks and chat-flow results. That directory retains prompt/feedback/export files,
four owl review views, flap and attachment captures. Runtime tests are in
`tests/smoke-character-authoring.ts`; `artifacts/pack-smoke.json` records clean
installed-consumer runtime/types/bundle verification. These are reproducible local
artifacts rather than a remote CI run.

Tower checks, run from its own checkout:

```sh
npm run smoke:rts
npm run smoke:rts:browser
npm run build
npm run typecheck
```

The installed consumer remains `@voxkera/*@0.1.0`, one Babylon 7.54.3, without
engine source/workspace/deep-import access. Its Babylon bundle is 2.66 MB under
the existing 3 MB limit. No Tower gameplay changes were needed.

## Next acceptance gates

1. Give an independent author only a portable kit and new brief. Retain the first
   response and every host rejection/revision; review four views and motion. Record
   attempts and authoring/review time. Internal fixture success does not close A4.
2. Run the physical device protocol; preserve actual backend/error/visual evidence.
3. Prepare and review the next version, remote CI and exact candidate consumer
   regression. New working-tree API/skill changes are not on npm 0.1.0.
4. Start the separate ARPG only when the owner resumes game work; later close the
   two-game release gate with actual gameplay and lifecycle regressions.

No package publication, deployment, commit or new game is part of this checkpoint.

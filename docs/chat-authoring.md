# Characters from an ordinary chat

Describe the character in a normal chat, receive JSON, and preview it locally.
The model needs the contract; it does not need your repositories, a work mode,
an API key, engine source, an executable script or a downloaded 3D model.

This workflow is an **unreleased working-tree addition**. The published `0.1.0`
packages remain unchanged; use a local build until a subsequent version ships.

## Use the editor

```sh
npm run build
npm --workspace @voxkera/example-character run dev
```

Open the URL printed by Vite. Under **Create with a chat**:

1. Write the silhouette, distinguishing features and desired motions in **Asset
   description / revision notes**. For example: “A copper owl sentinel with hinged
   wings, two amber eyes, idle scanning and an alert marker.”
2. **Download chat prompt**. Attach the Markdown file to an ordinary chat, or
   paste its text. Ask for one complete JSON object. The file contains the actual
   generated schema and coordinate, animation, socket and budget rules.
3. Paste the answer into **Recipe**, or save it as `.json` and use **Import recipe
   JSON**. Click **Validate and build** for pasted input. Import validates and
   builds automatically. One whole-response JSON fence is accepted; prose or
   multiple fenced blocks must be removed by the author. The engine's own loader
   continues to require strict JSON.
4. On rejection, **Export feedback for chat** includes exact JSON paths/error codes
   and the rejected response. Send it back and ask for a complete replacement.
   The previous valid model remains visible; it is not the rejected response.
5. Inspect front, side, back and three-quarter views, separate parts, sockets,
   clip endpoints, transitions and attached equipment during motion. Use the
   description field for concrete visual corrections and export feedback again.
6. **Download validated recipe** validates the current editor text and exports
   plain canonical JSON. Import that file into a game through the public APIs.

The included **Copper owl** is a new renderer-independent blockout: seven parts,
three clips and two sockets, authored entirely as JSON. It exercises a different
anatomy without new renderer logic. It is an internal regression fixture, not an
independent authoring trial or an art-approved ARPG character.

## Generate a portable kit without opening the editor

```sh
npm run build:pkgs
npm run author:character -- --brief "Copper owl sentinel with scanning and hinged wings"
```

The default output is `artifacts/character-authoring/`: `chat-prompt.md`,
`character.schema.json`, and `starter.json`. Use `--brief-file description.txt`
for a long brief and `--output path/to/kit` to select a directory. The files are
local; no model is called or message sent. The starter is a valid example rather
than mandatory anatomy. This kit can be attached to a chat on another computer.

Applications can generate the same prompt with one public, renderer-independent API:

```js
import { createCharacterAuthoringPrompt } from '@voxkera/engine-recipe';
const prompt = createCharacterAuthoringPrompt('A small animated creature');
```

The [packaged authoring skill](../packages/engine-recipe/skills/tower-assets/SKILL.md)
also documents the host's validation/rendering procedure. To validate a saved
response in this checkout:

```sh
npm run validate:character -- path/to/character.json
```

## What the evidence establishes

The regression suite checks raw/fenced input, rejection with semantic and compiler
diagnostics, export round trips, stale fixture requests, new anatomy, four rendered
views, wing motion, a timed marker, moving socket attachments, 100 independent
actors sharing seven geometries, and resource cleanup. `smoke:pack` verifies the
new API in a clean consumer with no workspace links, including strict NodeNext types.

These checks establish the host workflow, geometry/animation reuse and isolation.
They do not measure an independent model's first-pass success rate or time saved.
For that, give a fresh author only the exported kit and a new brief; save the first
response, every host diagnostic/revision, four views and motion review. Record
attempt count, elapsed authoring/review time and a comparison against a bespoke
code-authored asset before claiming a productivity improvement.

Visual review, physical Android/iPhone evidence and two working game consumers
remain release gates. Tower is the current game consumer. The character editor
is an asset tool; ARPG development remains deferred.

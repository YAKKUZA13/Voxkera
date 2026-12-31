# Studio workspace redesign — 2026-11-05

This is the historical character-editor checkpoint. For the current landing
page and selection controls, see [Map review](studio.md#map-review).
The character editor is now at `/?workspace=character`.

The user's review identified two product failures: finding tools required scrolling
through unrelated forms, and a mechanical animation/socket test was presented as a
finished model. This change reorganizes the existing source-backed editor and its
preview defaults; it does not change Character v1, Building v3 or engine exports.

## Working path

1. **Import JSON** in the fixed header, or choose a shipped example in the library.
2. Inspect the centered **rest pose**. Select a part in the outline or on the model.
3. Choose **Model / Animate / Reference / Review / Source** in the fixed tool rail.
   The right panel shows only that task, with pinned contextual tabs.
4. **Export JSON** from the same header. Undo/redo stays beside import/export.

Camera, Frame and Reset preview stay above the model. Clip/play/time stay below
it. Model tools separate joints, shapes, palette, attachment points and equipment;
animation tools separate clips, tracks, keys and events. Review notes, features,
issues, captures and decisions have their own tabs. JSON, diffs, agent edits and
chat prompts no longer occupy the default modeling surface. Long data lists may
scroll inside their panel; navigation does not scroll away with them.

Keys 1–5 select a tool, F frames the model, and the existing Ctrl/Cmd+Z history
remains. Input editing does not trigger these tool shortcuts. On narrow screens,
tools open in a closable panel; the asset library is a separate drawer. Picking an
asset/part closes that drawer. The viewport and playback controls remain fixed.
Preview resolution is available through the view-settings menu at every size.

## Visual direction

The user's colors are the foundation: deep burgundy **#800020**, midnight black
**#1C1C1C**. Supporting tokens are panel #242222, warm text #EEE9E1, muted text
#B4AAA8 and borders #4E4447; pale burgundy #FFB5C5 provides visible focus/selection
contrast. Burgundy buttons use light text. The brand uses a condensed Impact
face, controls use Segoe UI, and data uses Consolas, all with local fallbacks.
Square controls, hard dividers, a solid active rail and corner brackets around the
actual viewport give the requested cyber-brutalist direction without animated
decoration or remote fonts.

## The head and sword screenshot

The reported asset was `copper-owl`, not a goblin. The prior automated animation
demo deliberately translated its head by two grid units and mounted a rune sword
on `head-top` to test attachment alignment. That was a test pose, not a repaired
or visually accepted asset. There was no evidence of an engine hierarchy error.

Imports now start paused in rest with no preview equipment. **Reset preview**
stops animation, resets time/exploded view/markers, removes equipment and reframes
the model without rewriting source. A pending equipment request cannot recreate
a sword after reset. Source edits preserve a deliberately chosen preview pose.

The UI has curated hand-mount hints for shipped warden/knight examples. Other
points show their owner and require explicit placement-test opt-in before adding
a sword. These are UI hints, not invented socket-role fields or a claim that every
unknown recipe's equipment placement can be inferred. The attachment remains a
separate preview object and can be removed directly. The committed edited owl
example now uses zero head translation; displacement is still covered in tests.

The outline also selects the actual root on import. A native multirow select does
not automatically select its first option like a dropdown; leaving it unselected
had allowed the inspector to show values from a previous asset. The inspector and
outline now agree after import.

## Evidence

`scripts/smoke-studio-workspace.mjs` exercises the real production bundle without
the functional-test navigation helper. It checks fixed primary actions on desktop
and mobile, frequent tool access without scrolling at 1280×720, clean rest/reset,
source-preserving pose restoration, equipment opt-in, cancellation of a pending
mount, shortcuts and mobile drawers. Existing functional suites navigate through
real tool/tab buttons via `scripts/studio-test-navigation.mjs`; they retain their
source/history/import/event/reference/project assertions.

Final verification: `npm run ci` passed (including isolated public tarballs),
and all eight `npm run smoke:browser` suites passed. The updated direct workspace
test also passed with explicit root-selection and point/equipment access checks.
Logs: `artifacts/ai-native/studio-workspace/{ci-final,browser-final}.log`.
[The committed report](evidence/studio-workspace-browser.json) binds screenshots
and implementation files by SHA-256. These are automated usability/layout
regressions, not an independent user study. No new Tower/hardware run is claimed.

![Studio with the knight in rest pose](../media/ai-native/workspace-knight.png)

![Centered owl without preview equipment](../media/ai-native/workspace-owl.png)

![Mobile preview with fixed controls](../media/ai-native/workspace-mobile.png)

# Stage II-D. Experimental native graphics

The renderer contracts in `@voxkera/engine-scene` describe instance tables, geometry, material lookup, frame commands and capabilities. The H25 adapter consumes the same contract with native WebGPU or Babylon WebGL2. The native path uploads the base world once. Each frame submits GPU motion, sphere-frustum visibility, distance LOD selection, compaction and indirect draws. Its realtime path submits no CPU readbacks. The adapter limits queued submissions to two fences, reports device loss and restores rendering through Babylon with CPU motion and full-detail meshes.

The H32 greedy experiment uses the existing halo and AO classifier. Each kernel invocation merges one oriented plane into compact quads. Each quad occupies eight bytes and is consumed by vertex pulling in an indirect draw. The same allocation serves successive terrain edits. A capacity overflow suppresses the draw. Test readbacks compare exact surface coverage and compare WebGPU raster output with `meshChunk` plus normal indexed drawing. Geometry is currently rebuilt per affected chunk. The reserved storage uses a worst-case bound.

```powershell
npm run build:pkgs
node research/h25/check-scene-renderer.mjs
node research/h32/check-greedy.mjs
```

The checks write `artifacts/stage-ii-native/renderer.json` and `artifacts/stage-ii-native/geometry.json`. The latter reports preparation plus draw completion, CPU submission time, uploaded bytes, allocated buffer bytes and quad counts. The camera and tiny per-chunk uniform are outside the timed interval. Audit generations include additional diagnostic copies and should be excluded from timing comparisons.

To see the resident renderer, start Vite at the repository root and open `/research/h25/scene-renderer.html`. This fixture uses Owl geometry, analytic root motion and a distant proxy. Production Babylon terrain and PathOfBydlo use their own rendering paths. Articulated clip evaluation on the GPU, shared geometry arenas and integration of the greedy kernel into the native scene adapter remain separate work.

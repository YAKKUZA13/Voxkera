# Experimental WebGPU renderer

The terrain example can initialize Babylon's WebGPU engine with `?renderer=webgpu`. The usual URL runs WebGL. WebGPU requires a secure origin and a compatible browser/GPU. Initialization failure uses WebGL and exposes the reason in the canvas's `data-renderer-fallback` attribute. A device-loss notification reloads the demonstration in WebGL.

Run the terrain example through its Vite workspace, then open the URL with `?renderer=webgpu`:

```powershell
npm.cmd run build:pkgs
npm.cmd --workspace @voxkera/example-terrain run dev
```

The experiment changes the render backend. The existing mesher and input path run the same workload. WebGL-specific upload/readback diagnostics remain available on WebGL. The Stage I browser check compared an eight-region mixed scene and ten edits on WebGL, WebGPU and WebGL selected after removing WebGPU capability.

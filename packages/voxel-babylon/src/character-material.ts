import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial.js';
import type { Scene } from '@babylonjs/core/scene.js';

/** Babylon 7.54.3 WGSL uses scalar bounds for this vec3 clamp. Keep the
 * correction local to our material, not ShaderStore or the dependency files.
 * Remove after upgrading Babylon and passing the native WebGPU visual gate. */
export function createCharacterMaterial(name: string, scene: Scene): StandardMaterial {
  const material = new StandardMaterial(name, scene);
  if (scene.getEngine().isWebGPU) {
    material.customShaderNameResolve = (shader, _uniforms, _buffers, _samplers, _defines, _attributes, options) => {
      if (options) options.processFinalCode = (stage, source) => stage !== 'fragment' ? source : source.replace(
        'clamp(finalDiffuse*baseAmbientColor+finalSpecular+reflectionColor.rgb+emissiveColor+refractionColor.rgb,0.0,1.0)',
        'clamp(finalDiffuse*baseAmbientColor+finalSpecular+reflectionColor.rgb+emissiveColor+refractionColor.rgb,vec3f(0.0),vec3f(1.0))',
      );
      return shader;
    };
  }
  return material;
}

import { CHARACTER_LIMITS, loadCharacterRecipe } from '@voxkera/engine-recipe';
import { compileCharacterAsset } from '@voxkera/voxel-core';

/** Accept only raw JSON or a single whole-response JSON fence. Never guess at prose. */
export function readChatRecipe(text: string) {
  // Bound the original response too, before trying to strip any wrapper.
  let json = text;
  if (text.length <= CHARACTER_LIMITS.jsonChars) {
    const trimmed = text.trim();
    json = /^```(?:json)?\s*\n([\s\S]*?)\n```$/i.exec(trimmed)?.[1] ?? trimmed;
  }
  const loaded = loadCharacterRecipe(json);
  return loaded.ok ? compileCharacterAsset(loaded.recipe) : loaded;
}

export function downloadText(name: string, text: string, type = 'text/plain') {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = document.createElement('a');
  link.href = url; link.download = name; link.click();
  // Keep the object URL alive until the browser has started the download.
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

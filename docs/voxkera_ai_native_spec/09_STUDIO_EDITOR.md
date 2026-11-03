# Voxkera Studio: редактируемый результат AI и Round-trip

## Предпосылка

Начинаем от существующего `examples/character`, который уже импортирует/edit character recipes и показывает parts/poses/equipment. Не создаём с нуля Blender clone; расширяем workflow для AI-generated JSON.

## MVP интерфейс

```text
┌─ Toolbar: Import JSON | Validate | Save | Undo/Redo | Review ────────┐
│ Asset Outline │                 Viewport                 │ Inspector  │
│ - root        │ cameras: front / side / back / 3Q       │ ID/Parent  │
│   - body      │ colored parts / pivots / sockets        │ Pivot XYZ  │
│   - head      │ reference overlay optional              │ Shapes     │
│   - armL      │                                         │ Palette    │
│   - armR      │                                         │ Socket     │
│               │                                         │ Diagnostics│
├───────────────┴─────────────────────────────────────────┴────────────┤
│ Animation timeline / JSON diff / quality checklist / issues         │
└──────────────────────────────────────────────────────────────────────┘
```

## Source-of-truth принцип

`RecipeStore` хранит immutable документ. Каждое UI действие проходит `EditCommand {id, targetPath, before, after}` и обновляет recipe. Затем validate→compile→preview. Rendered Babylon mesh НИКОГДА не является единственным носителем изменений. Сохранение и повторный импорт должны восстанавливать всю исходную структуру.

## Объектная модель редактора

```ts
// ПРЕДЛОЖЕНИЕ (не существующий API)
interface EditCommand {
  type: 'set-part-pivot' | 'set-socket-position' | 'add-shape' | 'remove-shape' | 'set-palette-color';
  recipeHashBefore: string;
  target: { partId?: string; socketId?: string; shapeIndex?: number };
  before: unknown;
  after: unknown;
}
interface StudioState {
  recipeText: string;
  activePartId?: string;
  activeSocketId?: string;
  selectedClipId?: string;
  validation: 'pending' | 'invalid' | 'valid';
  preview: 'pending' | 'failed' | 'ready';
}
```

## UI operations / constraints

| Operation | Implementation rule | Test |
|---|---|---|
| Import JSON | strict parse + diagnostics, preview only when valid | invalid JSON shows pointer and does not destroy previous good preview |
| Select part | pickable mesh ↔ `part.id` | selection stable after simple color edit |
| Translate pivot | update `parts[i].pivot` model-absolute, show world transform effect | signed axes correct and bounds unchanged when only pivot moves at rest |
| Move socket | update `sockets[i].position` model-absolute | attached child follows through clip |
| Resize box | inclusive integer min/max; enforce min≤max | malformed edit rejected atomically |
| Resize ellipsoid | positive radius, bounded | no NaN or empty raster |
| Change palette | preserve IDs/links, color linear 0..1 | no unrelated part recoloring |
| Timeline seek | apply clip sample without firing gameplay event | no spurious emitted events |
| Undo/redo | deterministic inverse; no stale source map | round trip returns identical canonical recipe |
| Export | valid JSON only; unknown new fields never written | `loadCharacterRecipe` and reimport pass |
| Diff | before/after semantic patch | no unrelated shape reorder |

## Tooling-specific geometry editing

Voxel brush в P0 нет: v1 shape model = boxes/ellipsoids, direct single-voxel paints не представлен. В P2 возможен *patch layer* как отдельный versioned data structure, после RFC. Не записывать тысячи box-of-one-cell, чтобы скрыть проблему. Split/Merge Part: отдельное P2 feature, требует переноса shapes, pivot/socket owners, clips/track references и гарантии preserved transforms.

## Ref overlay / camera alignment

Reference plane только UI-level; не сохранять в strict v1 JSON. Aspect-safe overlay, opacity slider, user-defined camera match; обязательно помечать, если projection не согласована, иначе ложное впечатление точного совпадения.

## Error handling

Каждый invalid edit должен либо отвергаться без изменения last valid recipe, либо храниться как draft с красным issue и непубличным preview state. Не отдавать invalid JSON на export как «готовую модель» без явного warning. Должны быть breadcrumbs для `parts[].shapes[]` и clickable JSON Pointer.

## Конкурентная правка человеком и агентом

В P2 агент формирует JSON Patch against `baseHash`; если текущий рецепт изменился, reject conflict и показать diff, а не молча перезаписать ручные правки. Для v1 `shapeIndex` может быть нестабилен после reorder: использовать stable part IDs + temporary editor shape UUID в sidecar, не добавлять editor UUID в strict recipe.

## Persistence

Хранить локально File System Access API только если доступно; fallback file upload/download, никаких обязательных accounts. Autosave drafts в IndexedDB может быть feature later; untrusted files are never executed.

## Studio DoD

- [ ] import/edit/export/reimport x10 cycles stable;
- [ ] transform selection and socket attachments verified;
- [ ] undo/redo replay and deterministic tests;
- [ ] `warden.json` no regression;
- [ ] no private cross-package import;
- [ ] initial load/edit responsiveness measured.

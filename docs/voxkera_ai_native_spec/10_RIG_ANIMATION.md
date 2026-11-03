# Rig, animation и игровой runtime — семантический контракт

## Реальные инварианты текущего Character v1

- +X вправо, +Y вверх, +Z вперёд (character-local).
- Пивоты и координаты формы и сокетов в **абсолютной сетке модели**; не автоматически локальные к родителю.
- Rotation `[X,Y,Z]` в радианах, порядок YXZ, относительно rest; clip time в секундах.
- Линейный Euler interpolation — покомпонентный, не quaternion shortest-path slerp.
- Иерархия частей не зависит от порядка объявления.
- Clip `events` — нотификации: damage/cooldown/targeting остаются в игре; seek не воспроизводит action events.
- Один template допускает instances; template cleanup и instance disposal по текущему контракту, не редактировать shared materials для отдельной сущности.

## Avatar decomposition

Humanoid: `hips→torso→head`, от torso `upperArmL/R→lowerArmL/R`, от hips `upperLegL/R→lowerLegL/R`; это шаблон, а не обязательная анатомия. Creature без рук не должен получать руки. Object with hinged door: root frame + pivot at hinge + door child. В случае неочевидного root choose part closest to physical stable mass, со стабильным world placement.

## Pivot design

Pivot должен лежать на оси сочленения; большие целочисленные координаты не нужны. В текущем v1 pivot хранится в absolutes. Animation changes rest-relative transform. При изменении pivot editor обязан проверить мировые coordinates sockets/attached meshes, чтобы ненамеренно не сдвинуть оружие/лицо в анимации. Если частью должна быть flexible bend animation — это **не реализуется** rigid-part hierarchy без нового деформационного механизма.

## Clip taxonomy и дефолты

- `idle`: небольшой повторяемый motion, может отсутствовать у static object.
- `walk`: осмысленный leg/contact cycle, feet not flying at every frame.
- `attack`: action with swing and recovery; `events` may mark visual/action cue, **not damage execution**.
- `interact`: single clip, no gameplay effect.
- `open`/`close`: meaningful only for articulated prop;
- `death`: stateful end-pose, should not be looped by default.

При генерации не создавать фиктивные анимации для здания или неодушевлённого предмета. Предпочесть отсутствие clips вместо фальшивой поддержки.

## Rig review

Check rest pose, t=0, .25duration, .5, .75, duration; pivot rotates expected joint; socket follows owner; all part transforms finite; no part detaches; no z-fighting/gaps beyond stylistic tolerance; loop starts/ends consistent. Need capture animation evidence. Distinguish **rig structurally valid** vs **animation visually plausible**.

## Game API wishlist (не в текущей release)

```ts
// НЕ существующий API. Сначала адаптировать к existing template/instance handles.
const handle = await assets.instantiate('guardian', { position: [1, 0, 2] });
handle.play('idle');
handle.onClipEvent('attack', 'impact', () => gameLogic.tryHit());
handle.attach('weapon', sword);
handle.dispose();
```

Система не должна импортировать `enemyAI`, `health`, `economy`, `damage` или RPG-specific mechanics. Инстансы не должны share animation time, если не включён explicit mode. Respects lifecycle.

## Дальнейшие RFC

- Quaternion sampling + interpolation policy (breaking changes? must not alter legacy clip appearance);
- frame-independent motion, blend trees; animation graph;
- IK per constraint with targets and solver budget;
- foot contact constraints and root motion contract;
- rigid-part to smooth skin transition only when compelling use-case;
- asset-space collision primitive optional; no full physics engine.

Это **не** входит в P0 без профилирования/снижения scope.

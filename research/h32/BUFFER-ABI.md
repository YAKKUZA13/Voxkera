# H32 — ABI буферов и границы результата

`h32-voxel-unit-faces/le-v1` использует little-endian uint32. Источник `h32-voxel-batch/v1` — `Uint8Array` из `(side+2)³` материалов, X меняется первым; 0 означает воздух. Допустимая палитра terrain v1 состоит из 1, 2 и 3. Целочисленный origin берётся из штатного мира; визуальный проход использует Float32 и проверен на координатах этих сцен. Проверка H23 для огромных абсолютных координат не переносится на этот shader.

| Буфер | Размер и значение |
|---|---|
| Parameters | 32 байта: side, interior voxels, число workgroups, capacity, generation, 3 резервных слова. |
| Halo | Порядок штатного terrain, дополнен нулями до кратности 4 байтам. |
| Fixed mask | Два слова на interior voxel. В каждом три повторяющихся поля по 10 бит. Младшие 2 бита — материал, следующие 8 — четыре уровня AO в порядке low/low, high/low, high/high, low/high. Ноль — отсутствующая грань. Старшие биты слов равны нулю. Направления −X,+X,−Y,+Y,−Z,+Z. |
| Voxel prefixes | Одно слово на interior voxel. Exclusive count внутри workgroup из 128 lanes. |
| Block offsets | Одно слово на workgroup. Сначала число граней группы, затем exclusive offset, вычисленный одной группой максимум на 2048 значениях. |
| Compact output | Одно слово на грань. Биты 0–17: interior voxel index, 18–20: направление, 21–22: материал, 23–30: AO, 31: ноль. Порядок детерминирован по voxel/direction. Байтам за полезным префиксом смысл не присвоен. |
| Status и indirect draw | 32 байта: vertex count 6, instance count, first vertex 0, first instance 0, требуемые записи, overflow 0/1, generation и capacity. |

Каждую ось можно разложить на side² линий, у линии с halo максимум side+1 границ между двумя клетками. Верхняя оценка `3 × side² × (side+1)` покрывает все видимые unit faces внутри чанка. До команды проверяются размер dispatch, лимиты buffer/binding и 128 МиБ общего логического GPU бюджета стенда. Для conservative capacity обычная шейдерная ветка overflow недостижима на валидном входе. Принудительный cap-smoke проверяет, что overflow оставляет буфер нетронутым и обнуляет indirect instance count.

Генерация в status доступна при correctness/readback. В resident timing для current static cohort проверяется CPU metadata непосредственно перед submit и используется один encoder compute→render. Завершение команд старого мира само по себе публикацию не разрешает. В двухфазной correctness проверке actual dependency update через halo отменяет уже запущенную работу и guard исключает её из следующего render submit. Device loss запрещает эту же публикацию. Валидационный отказ выделения ресурса, отсутствие адаптера, превышение бюджета, loss и известный overflow проверены с CPU geometry oracle и WebGL2 fallback. Реальный GPU OOM/driver reset остаётся отдельной проверкой.

Рендер разворачивает каждое packed слово в два треугольника, шейдер GPU по-прежнему читает компактный storage buffer. Идентичность Raster GPU resident и CPU compact direct проверяется по RGBA. Greedy может уменьшить число прямоугольников, а H23 раскладывает их до общей поверхности. Два контура поддерживают одинаковую видимую поверхность, материал и AO; бюджет shader/raster и число generated vertices различаются.

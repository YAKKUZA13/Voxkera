"""Compare object graphs, isolate counters and process memory in the H20 archives."""

import argparse
import hashlib
import json
from pathlib import Path


TAGS = (
    'numeric-stock', 'repeat-stock', 'unique-stock', 'local-stock', 'wire-stock',
    'wire-interned-stock', 'wire-inline-stock', 'native-wire-stock', 'unique-bounded',
    'unique-addr-off', 'unique-str-off', 'unique-both-off', 'anchor-both-off',
    'minimal-stock', 'minimal-bounded', 'anchor-both-off-10m', 'anchor-untouched-10m',
    'linux-chromium-stock', 'linux-chromium-both-off', 'firefox-stock', 'firefox-both-off',
    'allocator-both-off', 'allocator-stock', 'hour-a', 'hour-b',
)


def read(path):
    return json.loads(path.read_text(encoding='utf-8'))


def dump(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')


def digest(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def memory(row):
    workers = row['workers']
    processes = row['rendererBytes']
    stats = row['shared']['stats'] or {}

    def sum_if_any(items, key):
        return sum(item[key] for item in items) if items and all(key in item for item in items) else None

    return {
        'phase': row['phase'], 'round': row['round'], 'entries': row['entries'], 'elapsedMs': row['elapsedMs'],
        'workerCount': len(workers), 'workerUsedBytes': sum_if_any(workers, 'usedSize'),
        'workerTotalBytes': sum_if_any(workers, 'totalSize'),
        'workerBackingStorageBytes': sum_if_any(workers, 'backingStorageSize'),
        'rendererPrivateBytes': sum_if_any(processes, 'privateBytes'),
        'rendererPrivateResidentBytes': sum_if_any(processes, 'privateResidentBytes'),
        'rendererRssBytes': sum_if_any(processes, 'residentBytes'),
        'sharedLiveBlocks': stats.get('liveBlocks'), 'sharedFrontierBytes': stats.get('frontierBytes'),
        'sharedPending': stats.get('pending'), 'freeBytes': row['freeBytes'], 'late': row['late'],
    }


def firefox_summary(item, folder):
    path = folder / item['file']
    assert digest(path) == item['sha256']
    report = read(path)
    scopes = {}
    for row in report['worker']:
        label, branch = row['path'].split('/worker(', 1)[1].split(')/', 1)
        scope = scopes.setdefault(label, {'stringsBytes': 0, 'mapBytes': 0, 'arrayBytes': 0, 'unusedGcBytes': 0})
        if row['units'] != 0:
            continue
        if '/strings/' in branch:
            scope['stringsBytes'] += row['amount']
        if '/classes/class(Map)/' in branch:
            scope['mapBytes'] += row['amount']
        if '/classes/class(Array)/' in branch:
            scope['arrayBytes'] += row['amount']
        if 'unused-gc-things' in branch:
            scope['unusedGcBytes'] += row['amount']
    return {'capture': item, 'workers': scopes, 'process': report['process']}


def allocator_summary(folder):
    path = folder / 'allocator.json'
    payload = read(path)
    groups = {}
    for event in payload['events']:
        key = event['id']
        group = groups.setdefault(key, {'timestamp': event['ts'], 'processes': {}})
        group['timestamp'] = min(group['timestamp'], event['ts'])
        process = group['processes'].setdefault(event['pid'], {})
        dump_fields = event['args']['dumps']
        for field in ('level_of_detail', 'process_totals'):
            if field in dump_fields:
                process[field] = dump_fields[field]
        process.setdefault('allocators', {}).update(dump_fields.get('allocators', {}))
    ordered = sorted(groups, key=lambda key: groups[key]['timestamp'])
    assert len(ordered) == len(payload['checkpoints'])
    metrics = ('malloc', 'malloc/allocated_objects', 'partition_alloc', 'partition_alloc/allocated_objects',
               'v8', 'v8/main/heap', 'v8/workers/heap', 'blink_gc', 'tracing')
    checkpoints = []
    for checkpoint, key in zip(payload['checkpoints'], ordered):
        processes = []
        for pid in checkpoint['pids']:
            data = groups[key]['processes'][pid]
            assert data['level_of_detail'] == 'detailed' and 'malloc' in data['allocators'], (pid, key)
            allocators = data['allocators']
            counters = {}
            for name in metrics:
                if name in allocators:
                    counters[name] = {field: int(value['value'], 16) for field, value in allocators[name]['attrs'].items()
                                      if value.get('units') == 'bytes'}
            totals = data.get('process_totals', {})
            processes.append({'pid': pid, 'metrics': counters, 'privateFootprintBytes': int(totals['private_footprint_bytes'], 16)
                              if 'private_footprint_bytes' in totals else None})
        checkpoints.append(dict(checkpoint, traceId=key, processes=processes))
    return {'traceSha256': digest(path), 'checkpoints': checkpoints}


def run_report(folder):
    environment = read(folder / 'environment.json')
    rows = [json.loads(line) for line in (folder / 'samples.ndjson').read_text(encoding='utf-8').splitlines()]
    errors = [row for row in rows if row['phase'] == 'error']
    done = [row for row in rows if row['phase'] == 'done']
    final_active = [row for row in rows if row['phase'] == 'active' and row['round'] == environment['rounds']]
    assert len(final_active) == 1, folder
    final_active = final_active[0]
    rounds = environment['rounds']
    expected = environment['count'] * rounds
    if environment['mode'] in {'anchor', 'numeric', 'repeat', 'unique', 'local'}:
        cycle = [2 * (size + sum(i < 2 or i % 16 == 0 for i in range(size))) for size in (64, 128, 256)]
        bulk, tail = divmod(rounds, len(cycle))
        expected = bulk * sum(cycle) + sum(cycle[:tail])
    assert final_active['entries'] == expected and final_active['elapsedMs'] >= environment['seconds'] * 1000 - 20
    completed = done[0] if done else None
    if completed:
        assert len(done) == 1 and not errors and completed['rounds'] == rounds and completed['entries'] == expected
        active_ms = completed['elapsedMs'] - completed['measurementPausesMs']
        assert active_ms >= environment['seconds'] * 1000 - 20
    else:
        assert len(errors) <= 1 and environment['seconds'] == 3600, folder
        assert any(row['phase'] == 'after-forced-gc' and row['entries'] == expected for row in rows), folder
    counts = []
    snapshots = []
    rejected = []
    if environment['snapshotProtocol']:
        analysis = read(folder / 'analysis.json')
        assert analysis['environment'] == environment and analysis['completion'] == completed, folder
        assert len(analysis['snapshots']) == sum(row['phase'] == 'snapshot' for row in rows)
        rejected = analysis.get('rejected', [])
        for item in analysis['snapshots']:
            capture = item['capture']
            details = item['summary']
            assert capture['targetType'] == 'worker'
            assert (folder / capture['file']).stat().st_size == capture['bytes']
            snapshots.append({
                'capture': capture, 'reachableNodes': details['reachableNodes'],
                'reachableShallowBytes': details['reachableShallowBytes'], 'sabBackingBytes': details['sabBackingBytes'],
                'markerStrings': details['markerStrings']['count'],
                'maps': {key: [{item_key: value for item_key, value in item.items() if item_key != 'retainingPath'}
                               for item in values] for key, values in details['maps'].items()},
            })
            counts.append({
                'checkpoint': capture['checkpoint'], 'reachableTypes': details['byType'], 'allTypes': details['allByType'],
                'constructors': details['byConstructor'],
            })
    if not completed:
        assert rejected and {item['file'] for item in rejected} == {'worker-gc.heapsnapshot'}, folder
        assert errors or all(item.get('observation') for item in rejected), folder
    return ({
        'environment': environment, 'completion': completed,
        'workload': {'rounds': rounds, 'entries': expected, 'late': final_active['late']},
        'terminalSnapshotFailures': rejected,
        'memory': [memory(row) for row in rows if 'workers' in row], 'snapshots': snapshots,
        'firefox': [firefox_summary(row, folder) for row in rows if row['phase'] == 'firefox-memory'],
        'allocator': allocator_summary(folder) if environment.get('allocatorDumps') else None,
    }, counts)


def main():
    h20 = Path(__file__).parent
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--input', type=Path, default=h20 / 'artifacts')
    parser.add_argument('--output', type=Path, default=h20 / 'results')
    parser.add_argument('--tags', nargs='+', default=TAGS)
    options = parser.parse_args()
    runs = {}
    types = {}
    paths = {}
    for tag in options.tags:
        folder = options.input / tag
        runs[tag], run_types = run_report(folder)
        if run_types:
            types[tag] = run_types
            data = read(folder / 'analysis.json')
            first, final = data['snapshots'][0], data['snapshots'][-1]

            def compact_path(steps):
                return [{'edge': step['type'], 'label': step['name'], 'id': step['target']['id'],
                         'type': step['target']['type'], 'name': step['target']['name']} for step in steps]

            def dominators_at_end(snapshot):
                return [dict(item, path=compact_path(item['path']))
                        for item in snapshot['summary']['largestDominators'][:8]]

            paths[tag] = {
                'firstCheckpoint': first['capture']['checkpoint'], 'lastCheckpoint': final['capture']['checkpoint'],
                'firstLargestDominators': dominators_at_end(first),
                'lastLargestDominators': dominators_at_end(final),
                'lastMapPaths': {key: [compact_path(item['retainingPath']) for item in values]
                                 for key, values in final['summary']['maps'].items()},
            }
    options.output.mkdir(parents=True, exist_ok=True)
    dump(options.output / 'summary.json', {'runs': runs})
    dump(options.output / 'types.json', types)
    dump(options.output / 'paths.json', paths)
    complete = sum(run['completion'] is not None for run in runs.values())
    graphs = sum(len(run['snapshots']) for run in runs.values())
    print(f'H20 verified {len(runs)} workloads, {complete} complete lifecycles and {graphs} V8 worker graphs')


if __name__ == '__main__':
    main()

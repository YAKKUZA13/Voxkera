"""Draw active-window resource histories and cache dominator checkpoints."""

import argparse
import json
from pathlib import Path

import matplotlib

matplotlib.use('Agg')
import matplotlib.pyplot as plt


MIB = 2 ** 20
SERIES = (
    ('hour-a', 'H15 stock A', '#155e75', '-'),
    ('hour-b', 'H15 stock B', '#3b82f6', '--'),
    ('anchor-both-off-10m', 'Both caches off', '#dc5d2c', '-'),
    ('anchor-untouched-10m', 'Stock, without snapshots', '#737373', ':'),
)


def active_samples(run, key):
    period = run['environment']['period']
    return [(row['round'] * period / 60_000, row[key] / MIB) for row in run['memory']
            if row['phase'] in {'baseline', 'active'} and row[key] is not None]


def cache_retained_mib(snapshot):
    maps = snapshot['maps'].get('strAddr', [])
    return sum(item['retainedBytes'] for item in maps) / MIB


def main():
    home = Path(__file__).parent
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--input', type=Path, default=home / 'results' / 'summary.json')
    parser.add_argument('--output', type=Path, default=home / 'results' / 'memory.png')
    options = parser.parse_args()
    runs = json.loads(options.input.read_text(encoding='utf-8'))['runs']

    figure, axes = plt.subplots(1, 3, figsize=(13.2, 4.6), layout='constrained')
    for tag, label, color, style in SERIES:
        run = runs[tag]
        end_minutes = run['environment']['seconds'] / 60
        for axis, key in zip(axes[:2], ('workerUsedBytes', 'rendererPrivateBytes')):
            x, y = zip(*active_samples(run, key))
            axis.plot(x, y, label=label, color=color, linestyle=style, linewidth=1.6)
            end = next((row[key] for row in run['memory'] if row['phase'] == 'after-forced-gc'), None)
            if end is not None:
                axis.scatter(end_minutes, end / MIB, s=35, marker='o', facecolor='white', edgecolor=color, zorder=5)
        points = [(end_minutes if snap['capture']['checkpoint'] == 'gc' else int(snap['capture']['checkpoint']) / 60,
                   cache_retained_mib(snap)) for snap in run['snapshots']]
        if points:
            x, y = zip(*points)
            axes[2].plot(x, y, label=label, color=color, linestyle=style, linewidth=1.6, marker='o', markersize=3)

    for axis, title in zip(axes, ('JS heap used across workers', 'Renderer private bytes', 'strAddr retained in one worker')):
        axis.set(title=title, xlabel='Active workload (min)', ylabel='MiB', xlim=(-2, 63), ylim=(0, None))
        axis.grid(axis='y', color='#dadee3', linewidth=0.6)
        axis.spines[['top', 'right']].set_visible(False)
    axes[2].set_xlim(-0.3, 10.6)

    handles, labels = axes[0].get_legend_handles_labels()
    axes[0].legend(handles, labels, frameon=False, loc='upper left', fontsize=8)
    axes[1].plot([], [], 'o', markerfacecolor='white', markeredgecolor='#404040', label='After forced GC')
    axes[1].legend(frameon=False, loc='upper left', fontsize=8)
    figure.savefig(options.output, dpi=165)


if __name__ == '__main__':
    main()

import json, pathlib, sys
import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt
root=pathlib.Path(__file__).resolve().parents[2]
tag=sys.argv[1] if len(sys.argv)>1 else 'e6-01-measured'
if not tag.replace('-','').isalnum(): raise ValueError('Unsafe tag')
folder=root/'artifacts'/'ai-native'/tag
report=json.loads((folder/'summary.json').read_text(encoding='utf-8'))
fig,axes=plt.subplots(2,3,figsize=(15,8.5))
colors={'eager':'#b57955','lazy':'#377c91','predictive':'#6c956a'}
for row,pattern in enumerate(['shared','unique']):
    latency=60 if pattern=='shared' else 0
    for col,(field,label,factor) in enumerate([('initialReadyMs','Initial asset-ready phase (ms)',1),('transitionP95Ms','Trace transition p95 (ms)',1),('observedHeapBytes','Observed Chrome JS heap (MiB)',1/(1024**2))]):
        ax=axes[row,col]
        for mode in colors:
            values=sorted([item for item in report['summary'] if item['pattern']==pattern and item['route']=='walk' and item['latency']==latency and not item['warm'] and item['mode']==mode],key=lambda item:item['size'])
            x=[v['size'] for v in values]; y=[v[field]['median']*factor for v in values]
            lo=[(v[field]['median']-v[field]['medianBootstrap95'][0])*factor for v in values]; hi=[(v[field]['medianBootstrap95'][1]-v[field]['median'])*factor for v in values]
            ax.errorbar(x,y,yerr=[lo,hi],label=mode,color=colors[mode],marker='o',capsize=3)
        ax.set_xscale('log');ax.set_yscale('log');ax.set_xticks([50,500,5000],['50','500','5000']);ax.set_xlabel('Instances');ax.set_ylabel(label);ax.grid(alpha=.2)
        ax.set_title('Real shared characters / 60 ms latency' if row==0 else 'Unique marker controls / localhost')
        if row==0 and col==0: ax.legend()
fig.suptitle('Voxkera streaming experiment - ten trials per configuration, median + bootstrap 95% interval',fontsize=14)
fig.text(.5,.015,'Desktop WebGL / SwiftShader. Timed asset phase excludes page/manifest delivery. GPU upload-only and physical-device gates remain unmeasured.',ha='center',fontsize=9)
fig.tight_layout(rect=[0,.04,1,.94]);fig.savefig(folder/'streaming-comparison.png',dpi=180);fig.savefig(folder/'streaming-comparison.svg')
print('PASS standalone streaming plots')

import subprocess as sp,json,statistics,math
from pathlib import Path
rows=[]
for r in range(10):
    for i in range(4):
        mode=['rust','scriptc','wasi','node'][(i+r)%4]
        for j in range(2):
            version=['trig','table'][(j+r)%2]
            base='dist/'+version
            cmd={'rust':[base+'-rust.exe'],'scriptc':[base+'.exe'],'wasi':['node','--no-warnings','wasi-run.mjs',base+'.wasm'],'node':['node',base+'.ts']}[mode]
            values=list(map(float,sp.check_output(cmd).split()))
            assert len(values)==11 and all(t>0 for t in values[:-1])
            if not rows:reference=values[-1]
            assert math.isclose(reference,values[-1],rel_tol=1e-10),(reference,values[-1])
            rows.append(dict(mode=mode,version=version,rep=r,checksum=values[-1],times=values[:-1]))
    print('round',r,flush=True)
Path('twiddle.json').write_text(json.dumps(rows))
for mode in ['rust','scriptc','wasi','node']:
    a,b=[statistics.median(statistics.mean(row['times']) for row in rows if row['mode']==mode and row['version']==v) for v in ['trig','table']]
    print(mode,a,b,a/b)

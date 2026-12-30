import ctypes as c, subprocess as sp, json, statistics, time
from pathlib import Path
win=c.WinDLL('kernel32',use_last_error=True)
handle=c.c_void_p
win.QueryProcessCycleTime.argtypes=[handle,c.POINTER(c.c_ulonglong)]
def cycles(p):
    count=c.c_ulonglong()
    if not win.QueryProcessCycleTime(handle(int(p._handle)),c.byref(count)):
        raise c.WinError(c.get_last_error())
    return count.value

profile=handle()
status=win.EnableThreadProfiling(handle(-2),0,c.c_ulonglong(1),c.byref(profile))
if not status:
    win.DisableThreadProfiling(profile)
results={'EnableThreadProfilingMask1':status,'ipc':{},'processCycles':{}}
for name,cmd in [('node',['node','pipe.ts']),('scriptc',['dist/pipe.exe'])]:
    with sp.Popen(cmd,stdin=sp.PIPE,stdout=sp.PIPE) as p:
        for size in (8,131072,524288):
            times=[]
            data=bytearray(bytes(range(256))*(size//256+1))[:size]
            for i in range(240):
                data[0]=i
                t=time.perf_counter_ns()
                p.stdin.write(data)
                p.stdin.flush()
                reply=p.stdout.read(size)
                dt=(time.perf_counter_ns()-t)/1000
                assert reply==data,(name,size,i,len(reply))
                if i>=40: times.append(dt)
            print(name,size,statistics.median(times),sorted(times)[189],flush=True)
            results['ipc'][name+str(size)]=times
        assert p.wait()==0
Path('ipc.json').write_text(json.dumps(results['ipc']))
for mode in ('m1','m2'):
    ref=None
    for r in range(3):
        cmds=[('node',['node',f'dist/{mode}.ts']),('bun',['node_modules/@oven/bun-windows-x64/bin/bun.exe',f'dist/{mode}.ts']),('scriptc',[f'dist/{mode}.exe'])]
        for name,cmd in cmds[r:]+cmds[:r]:
            with sp.Popen(cmd,stdout=sp.PIPE) as p:
                assert p.stdout.readline().strip()==b'start'
                before=cycles(p)
                value=float(p.stdout.readline())
                after=cycles(p)
                assert p.wait()==0
                if ref is None: ref=value
                assert abs(value-ref)<1e-5,(value,ref)
                cost=(after-before)/(1500*16384)
                results['processCycles'].setdefault(name+mode,[]).append(cost)
                print(name,mode,cost,flush=True)
del results['ipc']
Path('cycles.json').write_text(json.dumps(results,indent=2))

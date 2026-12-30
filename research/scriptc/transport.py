"""Cross-process transport and ABI factorial, with the same DLL in all three modes."""
import ctypes as c
import json, mmap, multiprocessing as mp, os, statistics, subprocess as sp, sys, time, uuid
from pathlib import Path
from native import N,M,library,child
from cores import cores,k

def pipe_child():
    local=bytearray(N+M)
    run=library(local)
    while True:
        data=sys.stdin.buffer.read(N)
        if not data:break
        assert len(data)==N
        local[:N]=data
        run()
        sys.stdout.buffer.write(memoryview(local)[N:])
        sys.stdout.buffer.flush()

def sample():
    data=Path('dist/iq.bin').read_bytes()
    target=Path('dist/power.bin').read_bytes()
    addr='Local\\rf'+uuid.uuid4().hex
    memory=mmap.mmap(-1,N+M,addr)
    go,ready,stop=mp.Event(),mp.Event(),mp.Event()
    p=mp.Process(target=child,args=(addr,go,ready,stop))
    p.start()
    assert ready.wait(10)
    ready.clear()
    local=bytearray(N+M)
    run=library(local)
    rows=[]
    with sp.Popen([sys.executable,__file__,'worker'],stdin=sp.PIPE,stdout=sp.PIPE) as pipe, sp.Popen(['dist/spectrum.exe'],stdin=sp.PIPE,stdout=sp.PIPE) as exe:
        masks={'auto':sum(1<<i for a in cores.values() for i in a),
               'P':sum(1<<i for i in cores[max(cores)]),
               'E':sum(1<<i for i in cores[min(cores)])}
        proc=k.OpenProcess(0x0200,0,p.pid)
        if not proc:raise c.WinError(c.get_last_error())
        try:
            for r in range(10):
                for z in range(3):
                    affinity=list(masks)[(r+z)%3]
                    for h in [-1,proc,int(pipe._handle),int(exe._handle)]:
                        if not k.SetProcessAffinityMask(c.c_void_p(h),c.c_size_t(masks[affinity])):
                            raise c.WinError(c.get_last_error())
                    for i in range(4):
                        mode=['dll','shared','pipe','exe'][(r+i+z)%4]
                        times=[]
                        for j in range(15):
                            t=time.perf_counter_ns()
                            if mode=='dll':
                                local[:N]=data
                                run()
                                result=bytes(memoryview(local)[N:])
                            elif mode=='shared':
                                memory[:N]=data
                                go.set()
                                if not ready.wait(5):raise TimeoutError()
                                ready.clear()
                                result=memory[N:]
                            else:
                                h=pipe if mode=='pipe' else exe
                                if mode=='exe':h.stdin.write((16384).to_bytes(4,'little'))
                                h.stdin.write(data)
                                h.stdin.flush()
                                result=h.stdout.read(M)
                            elapsed=(time.perf_counter_ns()-t)*1e-6
                            assert result==target
                            if j>=3:times.append(elapsed)
                        rows.append(dict(mode=mode,affinity=affinity,rep=r,times=times))
        finally:
            k.CloseHandle(proc)
            stop.set()
            go.set()
            p.join(5)
            memory.close()
    Path('transport.json').write_text(json.dumps(rows))
    for group in masks:
        for mode in ['dll','shared','pipe','exe']:
            a=sorted(t for row in rows if row['mode']==mode and row['affinity']==group for t in row['times'])
            print(group,mode,round(statistics.median(a),3),round(a[113],3))
if __name__=='__main__':
    if len(sys.argv)>1:pipe_child()
    else:sample()

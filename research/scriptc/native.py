import ctypes as c, mmap, multiprocessing as mp, time, subprocess as sp, json, statistics, uuid
from pathlib import Path
N=524288
M=N//4
def library(buf):
    lib=c.CDLL(str(Path('dist/rf.dll').resolve()))
    lib.init()
    lib.spectrum.argtypes=[c.c_void_p,c.c_size_t,c.c_void_p]
    lib.spectrum.restype=c.c_size_t
    def run():
        ptr=c.addressof(c.c_ubyte.from_buffer(buf))
        if lib.spectrum(ptr,N,ptr+N)!=M:raise ValueError('bad length')
    return run

def child(name,go,ready,stop):
    with mmap.mmap(-1,N+M,name) as memory:
        call=library(memory)
        ready.set()
        while go.wait(15):
            go.clear()
            if stop.is_set():break
            call()
            ready.set()

def test():
    addr='Local\\rf'+uuid.uuid4().hex
    memory=mmap.mmap(-1,N+M,addr)
    data=Path('dist/iq.bin').read_bytes()
    target=Path('dist/power.bin').read_bytes()
    assert len(data)==N and len(target)==M
    go,ready,stop=mp.Event(),mp.Event(),mp.Event()
    p=mp.Process(target=child,args=(addr,go,ready,stop))
    p.start()
    assert ready.wait(10)
    ready.clear()
    local=bytearray(N+M)
    run=library(local)
    rows=[]
    with sp.Popen(['dist/spectrum.exe'],stdin=sp.PIPE,stdout=sp.PIPE) as exe:
        try:
            for rep in range(-1,10):
                for i in range(3):
                    mode=['dll','shared','pipe'][(i+rep)%3]
                    times=[]
                    for j in range(12):
                        begin=time.perf_counter_ns()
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
                            exe.stdin.write((16384).to_bytes(4,'little'))
                            exe.stdin.write(data)
                            exe.stdin.flush()
                            result=exe.stdout.read(M)
                        times.append((time.perf_counter_ns()-begin)*1e-6)
                        assert result==target,(mode,len(result))
                    if rep>=0:rows.append(dict(mode=mode,rep=rep,times=times))
        finally:
            stop.set()
            go.set()
            p.join(5)
            memory.close()
    Path('native.json').write_text(json.dumps(rows))
    for mode in ('dll','shared','pipe'):
        a=sorted(t for row in rows if row['mode']==mode for t in row['times'])
        print(mode,statistics.median(a),a[113],statistics.mean(a))
if __name__=='__main__':test()

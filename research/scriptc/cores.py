import ctypes as c, struct, subprocess as sp, json, statistics, time
from pathlib import Path
k=c.WinDLL('kernel32',use_last_error=True)
n=c.c_ulong()
k.GetSystemCpuSetInformation(None,0,c.byref(n),None,0)
buf=c.create_string_buffer(n.value)
if not k.GetSystemCpuSetInformation(buf,n,c.byref(n),None,0):raise c.WinError(c.get_last_error())
idx=0
cores={}
while idx<n.value:
    size,kind,ident,group,cpu,core,cache,numa,eff,flags=struct.unpack_from('<IIIHBBBBBB',buf,idx)
    if kind==0 and group==0:cores.setdefault(eff,[]).append(cpu)
    idx+=size
if __name__=='__main__':print(cores)
if __name__=='__main__' and len(cores)>1:
    groups={'auto':sum(cores.values(),[]),'P':cores[max(cores)],'E':cores[min(cores)]}
    data=Path('dist/iq.bin').read_bytes()
    target=Path('dist/power.bin').read_bytes()
    rows=[]
    for rep in range(10):
        for j in range(3):
            group=list(groups)[(rep+j)%3]
            mask=sum(1<<i for i in groups[group])
            with sp.Popen(['dist/spectrum.exe'],stdin=sp.PIPE,stdout=sp.PIPE) as p:
                if group!='auto' and not k.SetProcessAffinityMask(c.c_void_p(int(p._handle)),c.c_size_t(mask)):
                    raise c.WinError(c.get_last_error())
                times=[]
                for i in range(35):
                    begin=time.perf_counter_ns()
                    p.stdin.write((16384).to_bytes(4,'little'))
                    p.stdin.write(data)
                    p.stdin.flush()
                    out=p.stdout.read(len(target))
                    dt=(time.perf_counter_ns()-begin)*1e-6
                    assert out==target
                    if i>=5: times.append(dt)
                rows.append(dict(group=group,rep=rep,times=times))
    for group in groups:
        a=sorted(t for row in rows if row['group']==group for t in row['times'])
        print(group,statistics.median(a),a[284],statistics.mean(a))
    Path('cores.json').write_text(json.dumps(dict(cores=cores,rows=rows)))

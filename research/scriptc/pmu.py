import ctypes as c,json,struct
k=c.windll.kernel32
h=c.c_void_p()
s=k.EnableThreadProfiling(c.c_void_p(-2),0,c.c_ulonglong(65535),c.byref(h))
data={'enable':s}
if not s:
    try:
        for i in range(2):
            b=c.create_string_buffer(288)
            struct.pack_into('HBB',b,0,288,1,0)
            code=k.ReadThreadProfilingData(h,2,b)
            data[str(i)]={'read':code,'count':b[3][0],'counters':[struct.unpack_from('Q',b,40+16*j)[0] for j in range(16)]}
            sum(range(5000000))
    finally: k.DisableThreadProfiling(h)
print(data)
open('pmu.json','w').write(json.dumps(data))

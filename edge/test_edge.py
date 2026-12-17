"""Windows smoke test: python edge/test_edge.py app/edge (no global input)."""
import ctypes as c
import ctypes.wintypes as wt
import os, subprocess as sp, sys, tempfile, time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

exe = Path(sys.argv[1]).resolve() / 'CatWhaleEdge.exe'
u = c.windll.user32
u.SetThreadDpiAwarenessContext(c.c_void_p(-4))

def window(pid):
    result=[]
    @c.WINFUNCTYPE(wt.BOOL, wt.HWND, wt.LPARAM)
    def visit(h, _):
        p=wt.DWORD()
        u.GetWindowThreadProcessId(h,c.byref(p))
        if p.value==pid and u.IsWindowVisible(h): result.append(h)
        return True
    u.EnumWindows(visit,0)
    assert len(result)==1, result
    return result[0]

def run(style,root,lose_host):
    host=sp.Popen([sys.executable,'-B','-c','import time; time.sleep(20)'])
    child=None
    try:
        child=sp.Popen([exe,str(host.pid),style,root],stdout=sp.PIPE,stderr=sp.PIPE)
        assert child.stdout is not None
        with ThreadPoolExecutor(1) as pool:
            try: assert pool.submit(child.stdout.readline).result(timeout=5).strip()==b'ready'
            except BaseException: child.kill(); raise
        h=window(child.pid)
        title=c.create_unicode_buffer(100);u.GetWindowTextW(h,title,len(title))
        assert ('领结' if style=='bow' else '纯探头') in title.value, title.value
        positions=[]
        for i in range(9):
            r=wt.RECT();assert u.GetWindowRect(h,c.byref(r));positions.append((r.left,r.top));time.sleep(.1)
        assert len(set(positions))>4,positions
        if lose_host: host.terminate()
        else: assert u.PostMessageW(h,0x10,0,0)
        out,err=child.communicate(timeout=3)
        assert child.returncode==0 and not out and not err,(child.returncode,out,err)
        print(title.value,positions,'parent-exit' if lose_host else 'WM_CLOSE','PASS')
    finally:
        for p in (child,host):
            if p and p.poll() is None: p.terminate();p.wait(3)

if __name__=='__main__':
    with tempfile.TemporaryDirectory(prefix='edge-',dir=Path.cwd()) as td:
        root=Path(td)/'独立 档案';root.mkdir()
        for args in [(str(os.getpid()),'invalid',root),('0','bow',root),()]:
            q=sp.run([exe,*args],capture_output=True,timeout=4)
            assert q.returncode!=0 and not q.stdout
        (root/'edge.ini').write_text('2 105 88')
        run('head',root,False)
        (root/'edge.ini').write_text('bad data')
        run('bow',root,True)

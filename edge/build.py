"""Build the Windows companion from source; no SDK download or global install."""
from pathlib import Path
import hashlib
import os
import shutil
import struct
import subprocess
import sys
import tempfile

SOURCE = Path(__file__).resolve().parent

def build(output):
    compiler = Path(os.environ['WINDIR']) / 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
    if not compiler.is_file():
        raise SystemExit('需要 Windows .NET Framework 4.x 的 64 位 C# 编译器')
    output = Path(output).resolve()
    if output == SOURCE:
        raise SystemExit('编译输出不能覆盖源码目录')
    output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=output.parent, prefix='edge-build-') as temp:
        stage = Path(temp)
        for name, height in [('head.png', 1024), ('bow.png', 1024)]:
            atlas = SOURCE / name
            with atlas.open('rb') as f:
                header = f.read(26)
            if (header[:8] != b'\x89PNG\r\n\x1a\n' or header[16:24] != struct.pack('>II',1536,height)
                    or header[25] != 6):
                raise ValueError('不匹配的贴边图集：' + name)
            shutil.copyfile(atlas,stage/name)
        exe = stage/'CatWhaleEdge.exe'
        subprocess.run([compiler, '/nologo', '/target:winexe', '/platform:x64', '/optimize+',
                        '/warnaserror+', '/codepage:65001', '/r:System.Drawing.dll',
                        '/r:System.Windows.Forms.dll', '/r:System.Core.dll', '/out:'+str(exe),
                        SOURCE/'Edge.cs'], check=True, env=dict(os.environ, TMP=temp, TEMP=temp))
        if not exe.is_file() or exe.stat().st_size < 4096:
            raise RuntimeError('生成贴边组件失败')
        output.mkdir(exist_ok=True)
        for f in stage.iterdir():
            if f.name in ('head.png','bow.png',exe.name):
                os.replace(f,output/f.name)
        print('CatWhaleEdge sha256', hashlib.sha256((output/exe.name).read_bytes()).hexdigest())

if __name__ == '__main__':
    if len(sys.argv) != 2:
        raise SystemExit('Usage: python edge/build.py <output-directory>')
    build(sys.argv[1])

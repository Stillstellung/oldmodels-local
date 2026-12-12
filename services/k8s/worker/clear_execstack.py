"""Clear PF_X from PT_GNU_STACK in ELF64 shared objects.
Linux >= 6.14 refuses to load a .so that requests an executable stack.
PyTorch 1.11 wheels ship such libraries; this makes them loadable again.
"""
import struct, sys, pathlib
PT_GNU_STACK, PF_X = 0x6474E551, 0x1
def patch(path):
    data = bytearray(pathlib.Path(path).read_bytes())
    if data[:4] != b'\x7fELF' or data[4] != 2:
        return False
    phoff = struct.unpack_from('<Q', data, 0x20)[0]
    phentsize, phnum = struct.unpack_from('<HH', data, 0x36)
    changed = False
    for i in range(phnum):
        off = phoff + i * phentsize
        p_type, p_flags = struct.unpack_from('<II', data, off)
        if p_type == PT_GNU_STACK and (p_flags & PF_X):
            struct.pack_into('<I', data, off + 4, p_flags & ~PF_X)
            changed = True
    if changed:
        pathlib.Path(path).write_bytes(bytes(data))
    return changed
if __name__ == '__main__':
    n = 0
    for arg in sys.argv[1:]:
        for f in pathlib.Path(arg).rglob('*.so*'):
            if f.is_file() and not f.is_symlink():
                try:
                    if patch(f): print('patched', f.name); n += 1
                except Exception as e: print('skip', f.name, type(e).__name__)
    print('total_patched', n)

#!/usr/bin/env python3
"""Turn clang's single wasm object file into a loadable module, so no wasm-ld is needed.

The engine has no libc, no statics and no imports except memory, so "linking" is only:
drop the custom sections, define the memory instead of importing it, and export the
functions the object file marks as visible.
usage: link.py in.o out.wasm pages"""
import sys

def leb(d, p):
    r = s = 0
    while True:
        b = d[p]; p += 1
        r |= (b & 127) << s; s += 7
        if b < 128: return r, p

def enc(n):
    out = bytearray()
    while True:
        b = n & 127; n >>= 7
        out.append(b | (128 if n else 0))
        if not n: return bytes(out)

def name(d, p):
    n, p = leb(d, p)
    return d[p:p + n].decode(), p + n

src, dst, pages = sys.argv[1], sys.argv[2], int(sys.argv[3])
d = open(src, 'rb').read()
sections, symbols, p = {}, [], 8
while p < len(d):
    kind = d[p]; size, q = leb(d, p + 1); body = d[q:q + size]; p = q + size
    if kind: sections[kind] = body; continue
    label, z = name(body, 0)
    if label != 'linking': continue
    _, z = leb(body, z)                                   # version
    while z < len(body):
        sub = body[z]; n, z = leb(body, z + 1); end = z + n
        if sub == 8:                                      # symbol table
            count, z = leb(body, z)
            for _ in range(count):
                t = body[z]; flags, z = leb(body, z + 1)
                if t != 0: sys.exit('unexpected symbol: the engine must not use statics or globals')
                index, z = leb(body, z); label, z = name(body, z)
                if not flags & 0x16: symbols.append((label, index))   # not local, hidden or undefined
        z = end

count, z = leb(sections[2], 0); imports = []
for _ in range(count):
    _, z = name(sections[2], z); field, z = name(sections[2], z); t = sections[2][z]; z += 1
    if t == 2:
        f = sections[2][z]; _, z = leb(sections[2], z + 1)
        if f & 1: _, z = leb(sections[2], z)
    imports.append(field)
if imports != ['__linear_memory']: sys.exit('unexpected imports: %s' % imports)

string = lambda s: enc(len(s)) + s.encode()
exports = [string('memory') + b'\2\0'] + [string(n) + b'\0' + enc(i) for n, i in symbols]
sections[5] = b'\1\0' + enc(pages)
sections[7] = enc(len(exports)) + b''.join(exports)
out = d[:8] + b''.join(bytes([k]) + enc(len(sections[k])) + sections[k] for k in (1, 3, 5, 7, 10))
open(dst, 'wb').write(out)
print('%s: %d bytes, exports %s' % (dst, len(out), ' '.join(n for n, _ in symbols)))

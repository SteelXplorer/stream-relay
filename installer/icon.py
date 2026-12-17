# Erzeugt app.ico ohne Zusatzpakete: dunkle Kachel, Wiedergabe-Dreieck, zwei Funkbögen
import math, struct, zlib, pathlib
def pixel(x, y):
    r = .22; dx = max(r - x, x - (1 - r), 0); dy = max(r - y, y - (1 - r), 0)
    if math.hypot(dx, dy) > r: return (0, 0, 0, 0)
    if .24 <= x <= .60 and abs(y - .5) <= .25 * (1 - (x - .24) / .36): return (169, 139, 250, 255)
    d, a = math.hypot(x - .40, y - .5), abs(math.atan2(y - .5, x - .40))
    if a < .75 and (abs(d - .33) < .032 or abs(d - .46) < .032): return (246, 173, 60, 255)
    return (24, 26, 33, 255)
def png(n, s=4):
    rows = b''
    for j in range(n):
        rows += b'\0'
        for i in range(n):
            p = [pixel((i + (u + .5) / s) / n, (j + (v + .5) / s) / n) for u in range(s) for v in range(s)]
            a = sum(q[3] for q in p)
            rows += bytes([*(round(sum(q[c] * q[3] for q in p) / a) if a else 0 for c in range(3)), round(a / len(p))])
    part = lambda t, d: struct.pack('>I', len(d)) + t + d + struct.pack('>I', zlib.crc32(t + d))
    return b'\x89PNG\r\n\x1a\n' + part(b'IHDR', struct.pack('>IIBBBBB', n, n, 8, 6, 0, 0, 0)) + part(b'IDAT', zlib.compress(rows, 9)) + part(b'IEND', b'')
sizes = [16, 24, 32, 48, 64, 256]; imgs = [png(n) for n in sizes]
out, pos = struct.pack('<HHH', 0, 1, len(sizes)), 6 + 16 * len(sizes)
for n, d in zip(sizes, imgs): out += struct.pack('<BBBBHHII', n % 256, n % 256, 0, 0, 1, 32, len(d), pos); pos += len(d)
pathlib.Path(__file__).with_name('app.ico').write_bytes(out + b''.join(imgs))

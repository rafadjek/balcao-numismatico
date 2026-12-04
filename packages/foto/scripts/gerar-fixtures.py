"""Gera as fixtures PEQUENAS dos testes de packages/foto (sem dados pessoais; sintéticas).
Uso: python -I packages/foto/scripts/gerar-fixtures.py packages/foto/tests/fixtures
O corpus pesado (40 MP) fica em infra/provas/r1-corpus.py e roda fora do `verificar`.
Cada arquivo vem com o resultado esperado em esperado.json ("ok", "ok:LxA" ou o motivo da recusa).
"""
import io
import json
import os
import struct
import sys
import zlib

import numpy as np
from PIL import Image

DEST = sys.argv[1]
os.makedirs(DEST, exist_ok=True)
rng = np.random.default_rng(7)
esperado = {}


def foto(l, a, alfa=False, semente=0, grao=True):
    """Parece foto de moeda: disco com relevo sobre fundo em degradê. `semente` muda o desenho do relevo."""
    y, x = np.mgrid[0:a, 0:l].astype(np.float32)
    cx, cy, r = l / 2, a / 2, min(l, a) * 0.42
    d = np.sqrt((x - cx) ** 2 + (y - cy) ** 2)
    fundo = 200 - 60 * (y / a)
    relevo = 140 + 40 * np.sin(x / (7.0 + semente)) * np.cos(y / (11.0 + semente)) + 25 * np.sin(d / 5.0)
    base = np.where(d < r, relevo, fundo)
    # seta para cima no canto superior esquerdo: confere a orientação final
    base[int(a * 0.05):int(a * 0.25), int(l * 0.05):int(l * 0.08)] = 10
    img = np.stack([base * 1.0, base * 0.85, base * 0.55], axis=-1)
    if grao:
        img += rng.normal(0, 3, img.shape[:2])[..., None]
    img = np.clip(img, 0, 255).astype(np.uint8)
    if alfa:
        return Image.fromarray(np.dstack([img, np.where(d < r, 255, 0).astype(np.uint8)]), 'RGBA')
    return Image.fromarray(img, 'RGB')


def salvar(nome, img, fmt, esp, **kw):
    img.save(os.path.join(DEST, nome), fmt, **kw)
    esperado[nome] = esp


def gravar(nome, dados, esp):
    open(os.path.join(DEST, nome), 'wb').write(dados)
    esperado[nome] = esp


def png_so_cabecalho(l, a):
    """PNG válido no cabeçalho (IHDR, um IDAT mínimo, IEND) que declara l x a: testa a recusa ANTES de decodificar."""
    def chunk(t, d):
        return struct.pack('>I', len(d)) + t + d + struct.pack('>I', zlib.crc32(t + d) & 0xffffffff)
    ihdr = struct.pack('>IIBBBBB', l, a, 8, 2, 0, 0, 0)
    return b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', ihdr) + chunk(b'IDAT', zlib.compress(b'\0')) + chunk(b'IEND', b'')


# Foto grande o bastante para reduzir (2400 px de lado) e uma menor que 1600 (não pode ampliar)
salvar('jpeg-2400.jpg', foto(2400, 1600, grao=False), 'JPEG', 'ok:1600x1067', quality=60)
salvar('jpeg-pequena.jpg', foto(900, 600, grao=False), 'JPEG', 'ok:900x600', quality=70)
salvar('png-1800.png', foto(1800, 1200, grao=False).quantize(16, dither=Image.Dither.NONE).convert('RGB'), 'PNG', 'ok:1600x1067', compress_level=9)

# GPS e outros metadados
ex = Image.Exif()
ex[0x010F] = 'Fabricante Teste'
ex[0x0110] = 'Camera Teste'
ex[0x8825] = {1: 'S', 2: (23.0, 33.0, 1.0), 3: 'W', 4: (46.0, 38.0, 2.0)}
salvar('jpeg-gps.jpg', foto(600, 400), 'JPEG', 'ok:600x400', quality=75, exif=ex.tobytes())

# CMYK e transparência
salvar('jpeg-cmyk.jpg', foto(600, 400).convert('CMYK'), 'JPEG', 'ok:600x400', quality=75)
salvar('png-transparente.png', foto(400, 400, alfa=True, grao=False), 'PNG', 'ok:400x400', compress_level=9)

# As oito orientações EXIF: pixels gravados "como a câmera"; aplicada a orientação, a imagem final é 600x400
base = foto(600, 400, grao=False)
for o in range(1, 9):
    e = Image.Exif()
    e[0x0112] = o
    inv = {1: None, 2: Image.Transpose.FLIP_LEFT_RIGHT, 3: Image.Transpose.ROTATE_180, 4: Image.Transpose.FLIP_TOP_BOTTOM,
           5: Image.Transpose.TRANSPOSE, 6: Image.Transpose.ROTATE_90, 7: Image.Transpose.TRANSVERSE, 8: Image.Transpose.ROTATE_270}[o]
    cru = base if inv is None else base.transpose(inv)
    salvar(f'orientacao-{o}.jpg', cru, 'JPEG', 'ok:600x400', quality=75, exif=e.tobytes())

# Recusas
salvar('webp.webp', foto(600, 400), 'WEBP', 'formato', quality=80)
q1, q2 = foto(200, 150), foto(200, 150, semente=3)
q1.save(os.path.join(DEST, 'png-animado.png'), 'PNG', save_all=True, append_images=[q2], duration=100)
esperado['png-animado.png'] = 'animacao'
j = open(os.path.join(DEST, 'jpeg-gps.jpg'), 'rb').read()
gravar('jpeg-truncado.jpg', j[: len(j) // 2], 'truncado')
gravar('jpeg-conteudo-extra.jpg', j + b'<script>alert(1)</script>' * 20, 'ok:600x400')
p = open(os.path.join(DEST, 'png-transparente.png'), 'rb').read()
gravar('png-truncado.png', p[: len(p) // 2], 'truncado')
gravar('png-40mp-mais-1-linha.png', png_so_cabecalho(8000, 5001), 'pixels')
gravar('png-bomba.png', png_so_cabecalho(30000, 30000), 'dimensoes')
gravar('html-falso.jpg', b'<!DOCTYPE html><html><body><img src=x onerror=alert(1)></body></html>' + b' ' * 64, 'assinatura')
gravar('svg-falso.jpg', b'<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"><script>alert(1)</script></svg>', 'assinatura')
gravar('exe-falso.jpg', b'MZ\x90\x00\x03\x00\x00\x00\x04\x00\x00\x00\xff\xff\x00\x00' + b'\0' * 200, 'assinatura')
gravar('heic-falso.jpg', b'\x00\x00\x00\x18ftypheic\x00\x00\x00\x00mif1heic' + b'\0' * 200, 'assinatura')

json.dump(esperado, open(os.path.join(DEST, 'esperado.json'), 'w'), indent=1)
total = sum(os.path.getsize(os.path.join(DEST, n)) for n in esperado)
print(len(esperado), 'arquivos,', total // 1024, 'KB')

"""Prova R1: gera o corpus sintético de fotos (sem dados pessoais) na pasta indicada.
Uso: python -I infra/provas/r1-corpus.py D:/Temp/balcao-provas/r1/corpus
Cada arquivo vem com o resultado esperado em esperado.json ("ok" ou o motivo da recusa).
"""
import io
import json
import os
import sys

import numpy as np
from PIL import Image

DEST = sys.argv[1]
os.makedirs(DEST, exist_ok=True)
L40, A40 = 8000, 5000  # exatamente 40.000.000 px (o teto); +1 linha passa do teto
MAX = 8 * 1024 * 1024
rng = np.random.default_rng(42)
esperado = {}


def foto(l, a, alfa=False, grao=True):
    """Parece foto de moeda: disco com relevo suave sobre fundo em degradê, com grão fino."""
    y, x = np.mgrid[0:a, 0:l].astype(np.float32)
    cx, cy, r = l / 2, a / 2, min(l, a) * 0.42
    d = np.sqrt((x - cx) ** 2 + (y - cy) ** 2)
    fundo = 200 - 60 * (y / a)
    relevo = 140 + 40 * np.sin(x / 37.0) * np.cos(y / 53.0) + 25 * np.sin(d / 11.0)
    base = np.where(d < r, relevo, fundo)
    img = np.stack([base * 1.0, base * 0.85, base * 0.55], axis=-1)
    if grao:
        img += rng.normal(0, 4, img.shape[:2])[..., None]
    img = np.clip(img, 0, 255).astype(np.uint8)
    if alfa:
        a_ = np.where(d < r, 255, 0).astype(np.uint8)
        return Image.fromarray(np.dstack([img, a_]), 'RGBA')
    return Image.fromarray(img, 'RGB')


def salvar(nome, img, fmt, esp, **kw):
    caminho = os.path.join(DEST, nome)
    img.save(caminho, fmt, **kw)
    esperado[nome] = esp
    print(nome, os.path.getsize(caminho))
    return caminho


def jpeg_no_teto(nome, img, esp='ok', **kw):
    for q in (85, 80, 75, 70, 60, 50, 40):
        b = io.BytesIO()
        img.save(b, 'JPEG', quality=q, **kw)
        if b.tell() <= MAX:
            with open(os.path.join(DEST, nome), 'wb') as f:
                f.write(b.getvalue())
            esperado[nome] = esp
            print(nome, b.tell(), 'q', q)
            return
    raise SystemExit(f'{nome}: não coube em 8 MiB')


grande = foto(L40, A40)
jpeg_no_teto('jpeg-40mp.jpg', grande)
# PNG de 40 MP só cabe em 8 MiB com conteúdo bem compressível: tons chapados (pior caso de memória: decodifica tudo)
chapado = foto(L40, A40, grao=False).quantize(16, dither=Image.Dither.NONE).convert('RGB')
salvar('png-40mp.png', chapado, 'PNG', 'ok', optimize=False, compress_level=9)
assert os.path.getsize(os.path.join(DEST, 'png-40mp.png')) <= MAX
for q in (80, 70, 60, 50):
    b = io.BytesIO()
    grande.save(b, 'WEBP', quality=q, method=0)
    if b.tell() <= MAX:
        open(os.path.join(DEST, 'webp-40mp.webp'), 'wb').write(b.getvalue())
        esperado['webp-40mp.webp'] = 'ok'
        print('webp-40mp.webp', b.tell())
        break

# 40 MP + 1 linha (recusa sem decodificar)
salvar('png-40mp-mais-1-linha.png', chapado.resize((L40, A40 + 1)), 'PNG', 'pixels', compress_level=9)

# 12 MP com GPS e outros metadados
doze = foto(4000, 3000)
exif = Image.Exif()
exif[0x010F] = 'Fabricante Teste'
exif[0x0110] = 'Camera Teste'
exif[0x0131] = 'Programa Teste'
exif[0x8825] = {1: 'S', 2: (23.0, 33.0, 1.0), 3: 'W', 4: (46.0, 38.0, 2.0)}
jpeg_no_teto('jpeg-12mp-gps.jpg', doze, exif=exif.tobytes())

# CMYK
salvar('jpeg-cmyk.jpg', foto(3000, 2000).convert('CMYK'), 'JPEG', 'ok', quality=85)

# Transparência
alfa = foto(3000, 3000, alfa=True, grao=False)
salvar('png-transparente.png', alfa, 'PNG', 'ok')
salvar('webp-transparente.webp', alfa, 'WEBP', 'ok', quality=80)

# As oito orientações EXIF: a saída tem de ficar "em pé" (seta para cima, mais larga que alta depois de orientar)
base = foto(1200, 800)
for o in range(1, 9):
    ex = Image.Exif()
    ex[0x0112] = o
    # grava os pixels "como a câmera" para que, aplicada a orientação, a imagem final seja 1200x800
    inversa = {1: None, 2: Image.Transpose.FLIP_LEFT_RIGHT, 3: Image.Transpose.ROTATE_180, 4: Image.Transpose.FLIP_TOP_BOTTOM,
               5: Image.Transpose.TRANSPOSE, 6: Image.Transpose.ROTATE_90, 7: Image.Transpose.TRANSVERSE, 8: Image.Transpose.ROTATE_270}[o]
    cru = base if inversa is None else base.transpose(inversa)
    salvar(f'orientacao-{o}.jpg', cru, 'JPEG', 'ok:1200x800', quality=85, exif=ex.tobytes())

# Animações
q1, q2 = foto(400, 300), foto(400, 300).transpose(Image.Transpose.ROTATE_180)
q1.save(os.path.join(DEST, 'png-animado.png'), 'PNG', save_all=True, append_images=[q2], duration=100)
esperado['png-animado.png'] = 'animacao'
try:
    q1.save(os.path.join(DEST, 'webp-animado.webp'), 'WEBP', save_all=True, append_images=[q2], duration=100)
    esperado['webp-animado.webp'] = 'animacao'
except Exception as e:  # Pillow sem WebP animado
    print('sem webp animado:', e)

# Truncado, conteúdo extra, 8 MiB + 1 byte
j = open(os.path.join(DEST, 'jpeg-12mp-gps.jpg'), 'rb').read()
open(os.path.join(DEST, 'jpeg-truncado.jpg'), 'wb').write(j[: len(j) // 2])
esperado['jpeg-truncado.jpg'] = 'truncado'
open(os.path.join(DEST, 'jpeg-conteudo-extra.jpg'), 'wb').write(j + b'<script>alert(1)</script>' * 40)
esperado['jpeg-conteudo-extra.jpg'] = 'ok'
open(os.path.join(DEST, 'jpeg-8mib-mais-1.jpg'), 'wb').write(j + b'\0' * (MAX + 1 - len(j)))
esperado['jpeg-8mib-mais-1.jpg'] = 'tamanho'
w = open(os.path.join(DEST, 'webp-transparente.webp'), 'rb').read()
open(os.path.join(DEST, 'webp-truncado.webp'), 'wb').write(w[: len(w) // 2])
esperado['webp-truncado.webp'] = 'truncado'
p = open(os.path.join(DEST, 'png-transparente.png'), 'rb').read()
open(os.path.join(DEST, 'png-truncado.png'), 'wb').write(p[: len(p) // 2])
esperado['png-truncado.png'] = 'truncado'

# Formatos falsos com nome .jpg
falsos = {
    'html-falso.jpg': b'<!DOCTYPE html><html><body><img src=x onerror=alert(1)></body></html>' + b' ' * 64,
    'svg-falso.jpg': b'<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"><script>alert(1)</script></svg>',
    'exe-falso.jpg': b'MZ\x90\x00\x03\x00\x00\x00\x04\x00\x00\x00\xff\xff\x00\x00' + b'\0' * 200,
    'heic-falso.jpg': b'\x00\x00\x00\x18ftypheic\x00\x00\x00\x00mif1heic' + b'\0' * 200,
}
for nome, conteudo in falsos.items():
    open(os.path.join(DEST, nome), 'wb').write(conteudo)
    esperado[nome] = 'assinatura'

# Imagem-bomba: PNG que declara 30000 x 30000 (900 MP) e quase não ocupa espaço
Image.new('L', (30000, 30000)).save(os.path.join(DEST, 'png-bomba.png'), 'PNG', compress_level=9)
esperado['png-bomba.png'] = 'dimensoes'

json.dump(esperado, open(os.path.join(DEST, 'esperado.json'), 'w'), indent=1)
print(len(esperado), 'arquivos')

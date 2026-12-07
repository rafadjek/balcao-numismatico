"""Converte o vídeo gravado (WebM) em MP4 H.264 que o WhatsApp, o Facebook e qualquer celular abrem.

    "D:/Arquivos de Programas/venvs/video/Scripts/python.exe" infra/video/converter.py <entrada.webm> <saida.mp4> [corte_inicio_s]

corte_inicio_s: segundos a tirar do começo (a gravação escreve em corte-inicio.txt).

O ffmpeg vem do pacote imageio-ffmpeg (venv em D:/Arquivos de Programas/venvs/video).
"""
import subprocess
import sys

import imageio_ffmpeg

if len(sys.argv) not in (3, 4):
    sys.exit("uso: converter.py <entrada.webm> <saida.mp4> [corte_inicio_s]")
entrada, saida = sys.argv[1], sys.argv[2]
corte = f"{float(sys.argv[3]):.2f}" if len(sys.argv) == 4 else "0"
ffmpeg = imageio_ffmpeg.get_ffmpeg_exe()
subprocess.run(
    [
        ffmpeg, "-y", "-loglevel", "error", "-ss", corte, "-i", entrada,
        # largura e altura pares (H.264), 30 quadros, sem som, qualidade boa para tela de celular
        "-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2,fps=30",
        "-c:v", "libx264", "-preset", "slow", "-crf", "20", "-pix_fmt", "yuv420p", "-movflags", "+faststart", "-an",
        saida,
    ],
    check=True,
)
print(saida)

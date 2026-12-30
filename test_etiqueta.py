# -*- coding: utf-8 -*-
"""
Pruebas de la etiqueta de la caja (etiqueta.py). Imprime PDF de verdad con el
Chromium de Playwright, sin red ni credenciales. Personas inventadas.

    python test_etiqueta.py            solo prueba
    python test_etiqueta.py carpeta    además deja ahí los PDF para mirarlos
"""
import os
import re
import sys

import etiqueta

fallos = []


def check(nombre, obtenido, esperado):
    if obtenido == esperado:
        print(f"OK    {nombre}")
        return
    print(f"FALLO {nombre}\n      esperado: {esperado!r}\n      obtenido: {obtenido!r}")
    fallos.append(nombre)


def envio(**cambios):
    e = {"id": "a1b2c3d4e5f6", "cliente": "Cliente Prueba", "clave": "4821", "agencia": "AV. HORACIO ZEVALLOS",
         "destino": "AV. HORACIO ZEVALLOS · SOCABAYA, AREQUIPA",
         "recibe": {"nombre": "María Fernanda Ejemplo Pérez", "dni": "00000000", "cel": "900000000"}}
    e.update(cambios)
    return e


# ── los datos ────────────────────────────────────────────────────────
for agencia, destino, lugar in (
        ("AV LIMA", "AV LIMA · SOCABAYA, AREQUIPA", "SOCABAYA, AREQUIPA"),
        ("PARCONA", "PARCONA · ICA", "ICA"),
        ("MALL LAMBRAMANI", "MALL LAMBRAMANI (Arequipa)", "Arequipa"),
        ("AV LOS PRECURSORES / LAS AMERICAS", "AV LOS PRECURSORES / LAS AMERICAS · SAN JUAN DE MIRAFLORES, LIMA", "SAN JUAN DE MIRAFLORES, LIMA"),
        ("LUYA", "LUYA", ""), ("LUYA", "", "")):
    check(f"lugar de {destino!r}", etiqueta.lugar_de(agencia, destino), lugar)
d = etiqueta.datos_de(envio())
check("solo se usan los cinco datos de la etiqueta", sorted(d), ["agencia", "celular", "doc", "lugar", "nombre"])
check("el celular va de tres en tres", d["celular"], "900 000 000")
h = etiqueta.armar_html(etiqueta.datos_de(envio(recibe={"nombre": "<b>Ana</b> __DOC__", "dni": "00000000", "cel": ""})))
check("un nombre con símbolos no rompe la hoja", ["&lt;b&gt;Ana&lt;/b&gt; __DOC__" in h, "<b>Ana" in h], [True, False])
check("no queda ningún hueco sin llenar", re.findall(r"__[A-Z_]+__", h.replace("__DOC__", "")), [])
check("ni la clave ni el cliente llegan a la hoja", ["4821" in h, "Cliente Prueba" in h], [False, False])
check("11 números es RUC", ">RUC<" in etiqueta.armar_html(etiqueta.datos_de(envio(recibe={"nombre": "X", "dni": "0" * 11, "cel": ""}))), True)

# ── el PDF ───────────────────────────────────────────────────────────
CASOS = {
    "normal": envio(),
    "largo": envio(agencia="AV CIRCUNVALACIÓN CRUCE CON MARIATEGUI",
                   destino="AV CIRCUNVALACIÓN CRUCE CON MARIATEGUI · CORONEL GREGORIO ALBARRACIN LANCHIPA, TACNA",
                   recibe={"nombre": "María de los Ángeles Ejemplo de la Cruz Villavicencio Ñáñez de Ejemplo", "dni": "0" * 11, "cel": "900000000"}),
    "sin-lugar": envio(agencia="LUYA", destino="LUYA"),
    "sin-nombre": envio(recibe={"nombre": "", "dni": "00000000", "cel": "900000000"}),
}
antes = set(os.listdir(etiqueta.CARPETA)) | set(os.listdir("."))
for nombre, e in CASOS.items():
    pdf = etiqueta.pdf(e)
    check(f"{nombre}: PDF de una sola hoja A4",
          (pdf[:4], len(re.findall(rb"/Type\s*/Page\b", pdf)),
           [(round(float(x) / 72 * 25.4), round(float(y) / 72 * 25.4))
            for x, y in re.findall(rb"/MediaBox\s*\[0 0 ([.\d]+) ([.\d]+)", pdf)]),
          (b"%PDF", 1, [(210, 297)]))
    if len(sys.argv) > 1:
        with open(os.path.join(sys.argv[1], f"{nombre}.pdf"), "wb") as f:
            f.write(pdf)
check("no deja archivos en la carpeta del bot",
      (set(os.listdir(etiqueta.CARPETA)) | set(os.listdir("."))) - antes - {"__pycache__"}, set())

try:
    etiqueta.pdf(envio(recibe={"nombre": "Inventada " * 60, "dni": "00000000", "cel": "900000000"}))
    motivo = "salió"
except etiqueta.ErrorEtiqueta as err:
    motivo = str(err)
check("un nombre que no entra ni achicado: avisa, sin repetirlo", ("no entra" in motivo, "Inventada" in motivo), (True, False))

print()
if fallos:
    print(f"{len(fallos)} prueba(s) fallaron.")
    sys.exit(1)
print("Todas las pruebas pasan.")

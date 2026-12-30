# -*- coding: utf-8 -*-
"""
La etiqueta que se pega en la caja: una hoja A4 que se dobla sobre el borde
(tapa y costado), sin cortes. Diseño aprobado por Aldahir el 2026-12-30.

    pdf(e)  ->  los bytes del PDF, a partir de un envío del registro

Se imprime con el Chromium de Playwright en un proceso APARTE: el bot tiene su
navegador abierto con ventana (por el reCAPTCHA) y así Chrome no sabe hacer
PDF. De paso, si esto se cuelga o falla, la sesión de Shalom ni se entera.

PRIVACIDAD: el repo y sus logs son públicos. El nombre, el DNI y el celular
entran al otro proceso por stdin y el PDF vuelve por stdout: nada toca el
disco, y los errores salen sin detalle. La clave de recojo no llega hasta aquí.
"""
import base64
import html
import json
import os
import re
import subprocess
import sys

CARPETA = os.path.join(os.path.dirname(os.path.abspath(__file__)), "etiqueta_caja")
FUENTES = {"__FUENTE_ANTON__": "anton-v1.woff2", "__FUENTE_ARCHIVO__": "archivo-v1.woff2",
           "__FUENTE_MONO__": "spacemono-700-v1.woff2"}
SEGUNDOS = 90


class ErrorEtiqueta(RuntimeError):
    """No se pudo armar la etiqueta. El mensaje nunca lleva datos de la persona."""


def lugar_de(agencia, destino):
    """'AV LIMA · SOCABAYA, AREQUIPA' con agencia 'AV LIMA' -> 'SOCABAYA, AREQUIPA'."""
    resto = (destino or "").strip()
    if agencia and resto.upper().startswith(agencia.upper()):
        resto = resto[len(agencia):]
    return resto.strip(" ·,-()")


def datos_de(e):
    """Lo único del envío que se imprime. Ni la clave, ni la orden, ni montos."""
    r = e.get("recibe") or {}
    agencia = (e.get("agencia") or e.get("destino") or "").strip()
    cel = re.sub(r"\D", "", r.get("cel") or "")
    return {"agencia": agencia, "lugar": lugar_de(agencia, e.get("destino")),
            "nombre": (r.get("nombre") or "").strip(), "doc": re.sub(r"\D", "", r.get("dni") or ""),
            "celular": " ".join(cel[i:i + 3] for i in range(0, len(cel), 3))}


def armar_html(d):
    def leer(nombre, modo="rb"):
        with open(os.path.join(CARPETA, nombre), modo, **({} if "b" in modo else {"encoding": "utf-8"})) as f:
            return f.read()

    huecos = {k: "data:font/woff2;base64," + base64.b64encode(leer(v)).decode() for k, v in FUENTES.items()}
    huecos["__MARCA__"] = leer("marca.svg", "r").replace("<svg ", '<svg style="display:none" aria-hidden="true" ', 1)
    huecos["__SOLO_AGENCIA__"] = "" if d["lugar"] else "solo"
    huecos["__TIPO_DOC__"] = "RUC" if len(d["doc"]) == 11 else "DNI"
    for hueco, campo in (("__AGENCIA__", "agencia"), ("__LUGAR__", "lugar"), ("__NOMBRE__", "nombre"),
                         ("__DOC__", "doc"), ("__CELULAR__", "celular")):
        huecos[hueco] = html.escape(d[campo])
    # De una sola pasada: un dato que se pareciera a un hueco no se rellena.
    return re.sub(r"__[A-Z_]+__", lambda m: huecos[m.group()], leer("plantilla.html", "r"))


def pdf(e):
    """El PDF de un envío, en memoria. Lanza ErrorEtiqueta si no salió bien."""
    try:
        p = subprocess.run([sys.executable, os.path.abspath(__file__)], capture_output=True,
                           input=json.dumps(datos_de(e)).encode("utf-8"), timeout=SEGUNDOS)
    except Exception as err:
        # `from None`: el error original puede llevar dentro lo que se le mandó.
        raise ErrorEtiqueta(f"no se pudo imprimir ({type(err).__name__})") from None
    if p.returncode or not p.stdout.startswith(b"%PDF"):
        # Lo que el otro proceso diga de más se descarta: solo su última línea,
        # que escribe _main() y es una de las de aquí abajo.
        motivo = p.stderr.decode("utf-8", "replace").strip().splitlines()[-1:]
        motivo = motivo[0] if motivo and motivo[0].startswith("etiqueta: ") else "etiqueta: falló al imprimir"
        raise ErrorEtiqueta(motivo[len("etiqueta: "):])
    return p.stdout


def _imprimir(d):
    from playwright.sync_api import sync_playwright
    with sync_playwright() as p:
        nav = p.chromium.launch(headless=True)
        try:
            pagina = nav.new_context(offline=True).new_page()
            pagina.set_content(armar_html(d))
            informe = pagina.evaluate("window.listo")
            if not informe["fuentes"]:
                raise ErrorEtiqueta("no cargaron las letras")
            if informe["desborde"]:
                raise ErrorEtiqueta("un texto no entra: " + ", ".join(informe["desborde"]))
            return pagina.pdf(prefer_css_page_size=True, print_background=True)
        finally:
            nav.close()


def _main():
    try:
        salida = _imprimir(json.loads(sys.stdin.buffer.read().decode("utf-8")))
    except Exception as err:
        print("etiqueta:", err if isinstance(err, ErrorEtiqueta) else type(err).__name__, file=sys.stderr)
        return 1
    sys.stdout.buffer.write(salida)
    return 0


if __name__ == "__main__":
    sys.exit(_main())

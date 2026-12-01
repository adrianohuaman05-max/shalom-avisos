# Disparador externo (Cloudflare Workers)

## Para qué es

GitHub Actions **se salta la mayoría de los disparos programados** en repos
gratuitos: de ~237 esperados en un periodo, solo se ejecutaron 58. Los disparos
manuales, en cambio, no se descartan nunca.

Este Worker llama a GitHub cada 30 minutos, y GitHub ejecuta la revisión sí o sí.

De paso compensa el otro problema: el portal rechaza el login automatizado unas
2 de cada 3 veces, y como el rechazo depende de la IP que le toque al runner,
más intentos significan más entradas buenas.

| | Antes | Después |
|---|---|---|
| Intentos al día | ~12 | ~48 |
| Entradas buenas | ~4 | ~17 |
| Retraso del aviso | ~6 h | ~1,5 h |

### Y además: `/revisar` y los botones al instante

El resto de minutos (no los :00 ni los :30) el Worker echa un vistazo a
Telegram. Si ve un `/revisar` tuyo, o un toque en un botón de envío (✅, ⏰,
caja), lanza la revisión en ese momento y te contesta enseguida ("Voy" o
"Recibido"). Antes, un ✅ tocado entre corridas se quedaba cargando hasta media
hora.

El vistazo **no se queda con los mensajes** (getUpdates sin offset): quien los
lee de verdad sigue siendo la corrida de GitHub.

## Coste

Cero. El plan gratuito de Cloudflare Workers incluye 5 cron triggers y 100.000
peticiones al día. Esto usa 1 trigger y ~1.500 invocaciones diarias, casi todas
de una sola petición a Telegram.

## Montaje

### 1. Crear el token de GitHub

Foto de perfil → **Settings** → **Developer settings** → **Personal access
tokens** → **Fine-grained tokens** → **Generate new token**

| Campo | Valor |
|---|---|
| Token name | `cron-shalom` |
| Expiration | lo más largo que permita |
| Repository access | **Only select repositories** → `shalom-avisos` |
| Permissions → Repository → **Actions** | **Read and write** |

Nada más. Copia el token: solo se muestra una vez.

### 2. Crear el Worker

1. Entra en [dash.cloudflare.com](https://dash.cloudflare.com) (cuenta gratis)
2. **Compute (Workers)** → **Create** → **Start with Hello World** → **Deploy**
3. Ponle de nombre `shalom-cron`
4. **Edit code**, borra todo y pega el contenido de `worker.js`
5. **Deploy**

### 3. Guardar los secrets en el Worker

En el Worker → **Settings** → **Variables and Secrets** → **Add**, tres veces,
todos de Type **Secret**:

| Name | Value |
|---|---|
| `GH_TOKEN` | el token del paso 1 |
| `TELEGRAM_BOT_TOKEN` | el token del bot (en @BotFather → `/mybots` → el bot → **API Token**) |
| `TELEGRAM_CHAT_ID` | tu id de Telegram (el de @userinfobot) |

Los dos de Telegram son los mismos que ya están en GitHub. Sin ellos el Worker
solo hace el disparo de cada media hora.

**Deploy** otra vez para que los tome.

### 4. Programar el disparo

En el Worker → **Settings** → **Trigger Events** → **Add** → **Cron Trigger**

```
* * * * *
```

(cada minuto: el Worker decide solo cuándo toca la revisión de siempre y
cuándo mirar Telegram). Si ya tenías `*/30 * * * *`, **cámbialo** por este; no
dejes los dos, o a los :00 y :30 se dispararía dos veces.

### 5. Comprobar

En el Worker, pestaña **Logs** → **Begin log stream**. A los :00 o :30 debe
aparecer `Revision disparada.`

Luego escribe `/revisar` al bot: en menos de un minuto contesta "Voy", sale
`Revision disparada por Telegram #...` en los logs, y en GitHub → **Actions**
aparece una corrida llamada **Pedido por Telegram #...**.

> **Orden al actualizar:** primero sube el repo (el workflow tiene que aceptar
> el campo `telegram`) y después pega el Worker nuevo. Si va al revés, el Worker
> lo detecta y no dispara nada por Telegram hasta que el repo esté al día
> (sale `sube primero el repo` en los logs).

Y en GitHub → **Actions**, las corridas nuevas saldrán como
**workflow_dispatch** en vez de **schedule**.

## Si algo falla

Los logs del Worker dicen el código de error:

| Código | Qué pasa |
|---|---|
| `401` | El token no vale o caducó |
| `403` | Al token le falta el permiso **Actions: write** |
| `404` | El nombre del repo o del workflow no coincide |
| `422` | La rama `main` no existe |

## Seguridad

El token solo puede lanzar workflows en **este repo**. No puede leer tus
secrets (GitHub no permite leerlos a nadie), ni tocar tu código, ni acceder a
otros repos.

Se revoca en la misma pantalla donde se creó, y el bot seguiría funcionando
igual — solo volvería a depender del cron de GitHub, como antes.

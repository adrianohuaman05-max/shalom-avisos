/**
 * Disparador externo para el bot de avisos Shalom.
 *
 * Hace dos cosas, con un solo cron de cada minuto ("* * * * *"):
 *
 * 1. A los :00 y :30 lanza la revision de siempre.
 *    GitHub Actions se salta la mayoria de los disparos programados en repos
 *    gratuitos — de ~237 esperados solo llegaron 58. Los disparos manuales
 *    (workflow_dispatch), en cambio, no se descartan nunca.
 *
 * 2. El resto de minutos mira si en Telegram hay algo esperando al bot:
 *    un /revisar, o un toque en los botones de un envio (✅, ⏰, caja...).
 *    Si lo hay, lanza la revision en ese momento. Sin esto, un ✅ tocado
 *    entre corridas se quedaba "cargando" hasta media hora.
 *
 * El Worker NO se queda con los mensajes: llama a getUpdates SIN offset, que
 * solo mira. El unico que los lee de verdad sigue siendo revisar.py; si este
 * Worker los consumiera, la corrida no veria el ✅ y no registraria nada.
 *
 * Para no lanzar la misma revision dos veces, cada disparo lleva el numero
 * del ultimo mensaje que lo motivo, y GitHub lo pone en el nombre de la
 * corrida ("Pedido por Telegram #841229860"). Antes de disparar se mira si
 * ya hay una corrida con ese numero o mas alto, o una en marcha.
 *
 * Secrets del Worker:
 *   GH_TOKEN             token de GitHub de alcance fino, solo este repo,
 *                        permiso "Actions: Read and write"
 *   TELEGRAM_BOT_TOKEN   el token del bot (el mismo que en GitHub)
 *   TELEGRAM_CHAT_ID     tu id de Telegram: solo tus mensajes disparan
 * Sin los dos de Telegram, el Worker solo hace el punto 1, como antes.
 *
 * Plan gratuito de Cloudflare: 5 cron triggers y 100.000 peticiones al dia.
 * Esto usa 1 trigger y ~1.500 invocaciones diarias, casi todas de una sola
 * llamada (el vistazo a Telegram).
 */

const REPO = "adrianohuaman05-max/shalom-avisos";
const WORKFLOW = "revisar.yml";
const MARCA = /Telegram #(\d+)/;

async function github(env, ruta, opciones = {}) {
  return fetch(`https://api.github.com/repos/${REPO}${ruta}`, {
    ...opciones,
    headers: {
      Authorization: `Bearer ${env.GH_TOKEN}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      // GitHub rechaza las peticiones sin User-Agent.
      "User-Agent": "shalom-avisos-cron",
    },
  });
}

async function telegram(env, metodo, cuerpo = {}) {
  try {
    const r = await fetch(
      `https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/${metodo}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(cuerpo),
      },
    );
    return await r.json();
  } catch (e) {
    return { ok: false, description: String(e) };
  }
}

async function dispararRevision(env, porTelegram = "") {
  const ruta = `/actions/workflows/${WORKFLOW}/dispatches`;
  const cuerpo = { ref: "main" };
  if (porTelegram) cuerpo.inputs = { telegram: porTelegram };

  const respuesta = await github(env, ruta, {
    method: "POST",
    body: JSON.stringify(cuerpo),
  });
  // 422 con inputs = el workflow de GitHub todavia no conoce "telegram" (se
  // actualizo el Worker antes que el repo). NO se dispara sin marca: sin ella
  // el Worker no sabria que ya lo hizo y repetiria cada pocos minutos.
  if (respuesta.status === 422 && porTelegram) {
    console.log("El workflow no acepta 'telegram': sube primero el repo. No disparo.");
    return respuesta.status;
  }

  // 204 = aceptado. Cualquier otra cosa se registra para mirarla en los logs.
  if (respuesta.status !== 204) {
    console.log(`Fallo al disparar (${respuesta.status}): ${await respuesta.text()}`);
  } else {
    console.log(porTelegram ? `Revision disparada por Telegram #${porTelegram}.`
                            : "Revision disparada.");
  }
  return respuesta.status;
}

/** Lo que el bot tiene que atender ya: /revisar o un boton de envio, tuyo. */
function pendientesDeTelegram(updates, chatId) {
  const mios = [];
  for (const u of updates) {
    const msg = u.message || u.edited_message;
    if (msg && String(msg.chat?.id) === chatId) {
      const texto = (msg.text || "").trim().toLowerCase();
      if (texto.startsWith("/revisar") || texto === "revisar") {
        mios.push({ id: u.update_id, tipo: "revisar" });
      }
      continue;
    }
    const cb = u.callback_query;
    if (cb && String(cb.message?.chat?.id) === chatId &&
        (cb.data || "").startsWith("env:")) {
      mios.push({ id: u.update_id, tipo: "boton", callback: cb.id });
    }
  }
  return mios;
}

async function vigilarTelegram(env) {
  if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_CHAT_ID) return;

  // SIN offset: mira lo pendiente sin darlo por leido. Ver cabecera.
  const res = await telegram(env, "getUpdates", { timeout: 0 });
  if (!res.ok) {
    // 409 = una corrida de GitHub esta escuchando ahora mismo. Ella lo atiende.
    if (res.error_code !== 409) console.log(`getUpdates: ${res.description}`);
    return;
  }
  const pendientes = pendientesDeTelegram(res.result || [], String(env.TELEGRAM_CHAT_ID));
  if (!pendientes.length) return;

  const r = await github(env, `/actions/workflows/${WORKFLOW}/runs?per_page=10`);
  if (!r.ok) {
    console.log(`No pude ver las corridas (${r.status}).`);
    return;
  }
  const corridas = (await r.json()).workflow_runs || [];
  if (corridas.some((c) => c.status !== "completed")) {
    // La que esta en marcha o en cola lo vera; si no llega a verlo, en cuanto
    // termine este mismo vigilante dispara otra.
    return;
  }
  const yaDisparado = Math.max(0, ...corridas.map((c) => {
    const m = MARCA.exec(c.display_title || "");
    return m ? Number(m[1]) : 0;
  }));
  const nuevos = pendientes.filter((p) => p.id > yaDisparado);
  if (!nuevos.length) return;

  const marca = String(Math.max(...nuevos.map((p) => p.id)));
  if (await dispararRevision(env, marca) !== 204) return;

  // Respuesta inmediata, para que se sepa que se recibio. La corrida tarda
  // 1-2 min en arrancar y para entonces Telegram ya no deja contestar el
  // toque: sin esto el boton se quedaria "cargando".
  for (const p of nuevos) {
    if (p.tipo === "boton") {
      await telegram(env, "answerCallbackQuery", {
        callback_query_id: p.callback,
        text: "⏳ Recibido. En 1-2 minutos lo aplico.",
      });
    }
  }
  if (nuevos.some((p) => p.tipo === "revisar")) {
    await telegram(env, "sendMessage", {
      chat_id: env.TELEGRAM_CHAT_ID,
      text: "🔄 Voy. En 2-3 minutos reviso pedidos y botones pendientes.",
    });
  }
}

export default {
  async scheduled(event, env, ctx) {
    const minuto = new Date(event.scheduledTime).getUTCMinutes();
    ctx.waitUntil(minuto % 30 === 0 ? dispararRevision(env) : vigilarTelegram(env));
  },
};

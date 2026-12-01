// Pruebas del Worker sin Cloudflare ni red: `node cron-externo/test_worker.mjs`
// Se cambia fetch por uno falso que hace de Telegram y de GitHub.
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";

const codigo = readFileSync(new URL("./worker.js", import.meta.url), "utf8");
const worker = (await import(
  "data:text/javascript," + encodeURIComponent(codigo))).default;

const CHAT = "111";
const env = { GH_TOKEN: "gh", TELEGRAM_BOT_TOKEN: "tg", TELEGRAM_CHAT_ID: CHAT };

function mundo({ updates = [], corridas = [], conflicto = false, sinTelegram = false, dispatchStatus = 204 } = {}) {
  const llamadas = [];
  globalThis.fetch = async (url, op = {}) => {
    const cuerpo = op.body ? JSON.parse(op.body) : null;
    llamadas.push({ url: String(url), cuerpo });
    const json = (o, status = 200) => ({
      ok: status < 300, status, json: async () => o, text: async () => JSON.stringify(o),
    });
    if (url.includes("/getUpdates")) {
      if (conflicto) return json({ ok: false, error_code: 409, description: "Conflict" });
      return json({ ok: true, result: updates });
    }
    if (url.includes("api.telegram.org")) return json({ ok: true, result: {} });
    if (url.endsWith("/runs?per_page=10")) return json({ workflow_runs: corridas });
    if (url.endsWith("/dispatches")) return json({}, dispatchStatus);
    throw new Error("fetch inesperado: " + url);
  };
  return llamadas;
}

async function correr(minuto, envUsado = env) {
  const t = Date.UTC(2026, 11, 1, 15, minuto);
  const promesas = [];
  await worker.scheduled({ scheduledTime: t }, envUsado, { waitUntil: (p) => promesas.push(p) });
  await Promise.all(promesas);
}

const revisar = (id, chat = CHAT, texto = "/revisar") =>
  ({ update_id: id, message: { chat: { id: Number(chat) }, text: texto } });
const boton = (id, data = "env:ok:abc", chat = CHAT) =>
  ({ update_id: id, callback_query: { id: "cb" + id, data, message: { chat: { id: Number(chat) } } } });
const corrida = (titulo, status = "completed") => ({ display_title: titulo, status });

let fallos = 0;
async function caso(nombre, fn) {
  try { await fn(); console.log("  OK  ", nombre); }
  catch (e) { fallos++; console.log("  FALLO", nombre, "\n      ", e.message); }
}

const despachos = (ll) => ll.filter((l) => l.url.endsWith("/dispatches"));
const metodo = (ll, m) => ll.filter((l) => l.url.endsWith("/" + m));

await caso("a los :00 y :30 dispara la revision de siempre, sin mirar Telegram", async () => {
  const ll = mundo({ updates: [revisar(5)] });
  await correr(30);
  assert.equal(despachos(ll).length, 1);
  assert.equal(despachos(ll)[0].cuerpo.inputs, undefined);
  assert.equal(metodo(ll, "getUpdates").length, 0);
});

await caso("sin nada pendiente en Telegram no toca GitHub", async () => {
  const ll = mundo({ updates: [] });
  await correr(7);
  assert.equal(ll.length, 1);
});

await caso("mira Telegram SIN offset (no se queda con los mensajes)", async () => {
  const ll = mundo({ updates: [] });
  await correr(7);
  assert.equal(metodo(ll, "getUpdates")[0].cuerpo.offset, undefined);
});

await caso("/revisar dispara con la marca y contesta 'Voy'", async () => {
  const ll = mundo({ updates: [revisar(900)], corridas: [corrida("Revisar pedidos Shalom")] });
  await correr(7);
  assert.deepEqual(despachos(ll)[0].cuerpo.inputs, { telegram: "900" });
  assert.match(metodo(ll, "sendMessage")[0].cuerpo.text, /Voy/);
});

await caso("un ✅ dispara y responde el toque al momento", async () => {
  const ll = mundo({ updates: [boton(901)] });
  await correr(7);
  assert.equal(despachos(ll).length, 1);
  assert.equal(metodo(ll, "answerCallbackQuery")[0].cuerpo.callback_query_id, "cb901");
  assert.equal(metodo(ll, "sendMessage").length, 0);
});

await caso("ya disparado para ese mensaje: no repite", async () => {
  const ll = mundo({ updates: [boton(901)], corridas: [corrida("Pedido por Telegram #901")] });
  await correr(8);
  assert.equal(despachos(ll).length, 0);
});

await caso("llega otro toque despues del ya disparado: dispara solo por el nuevo", async () => {
  const ll = mundo({ updates: [boton(901), boton(902)], corridas: [corrida("Pedido por Telegram #901")] });
  await correr(8);
  assert.deepEqual(despachos(ll)[0].cuerpo.inputs, { telegram: "902" });
  assert.deepEqual(metodo(ll, "answerCallbackQuery").map((l) => l.cuerpo.callback_query_id), ["cb902"]);
});

await caso("con una corrida en marcha no dispara (ella lo atiende)", async () => {
  const ll = mundo({ updates: [revisar(903)], corridas: [corrida("Revisar pedidos Shalom", "in_progress")] });
  await correr(9);
  assert.equal(despachos(ll).length, 0);
  assert.equal(metodo(ll, "sendMessage").length, 0);
});

await caso("409 de Telegram (una corrida escuchando): no hace nada", async () => {
  const ll = mundo({ conflicto: true });
  await correr(9);
  assert.equal(ll.length, 1);
});

await caso("mensajes de otro chat no disparan nada", async () => {
  const ll = mundo({ updates: [revisar(904, "999"), boton(905, "env:ok:x", "999")] });
  await correr(9);
  assert.equal(despachos(ll).length, 0);
});

await caso("texto cualquiera o botones que no son de envios no disparan", async () => {
  const ll = mundo({ updates: [revisar(906, CHAT, "hola"), boton(907, "otra:cosa")] });
  await correr(9);
  assert.equal(despachos(ll).length, 0);
});

await caso("sin los secrets de Telegram el Worker solo hace el disparo de siempre", async () => {
  const ll = mundo({ updates: [revisar(908)] });
  await correr(9, { GH_TOKEN: "gh" });
  assert.equal(ll.length, 0);
});

await caso("si el workflow aun no acepta 'telegram' (422), no dispara sin marca ni dice 'Voy'", async () => {
  const ll = mundo({ updates: [revisar(909)], dispatchStatus: 422 });
  await correr(9);
  assert.equal(despachos(ll).length, 1);
  assert.equal(metodo(ll, "sendMessage").length, 0);
});

await caso("si GitHub no acepta el disparo, no dice 'Voy' (seria mentira)", async () => {
  const ll = mundo({ updates: [revisar(910)], dispatchStatus: 401 });
  await correr(9);
  assert.equal(metodo(ll, "sendMessage").length, 0);
});

console.log(fallos ? `\nFALLOS: ${fallos}` : "\nTodo OK");
process.exit(fallos ? 1 : 0);

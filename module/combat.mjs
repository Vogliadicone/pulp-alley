import { ID, L, BASE_TURNS } from "./config.mjs";
import { gmAction } from "./socket.mjs";
import { drawCards, stack } from "./cards.mjs";
import { recover } from "./chat.mjs";

const flag = (doc, key) => doc.getFlag(ID, key);
export const isReady = (combat, c) => !c.defeated && c.actor && !c.actor.isDown && flag(c, "acted") !== combat.round;
const players = combat => [...new Set(combat.combatants.filter(c => c.actor).map(c => c.actor.playerId))];
const name = id => game.users.get(id)?.name ?? L("noDirector");

export class PulpCombat extends Combat {
  _sortCombatants(a, b) { return a.name.localeCompare(b.name); }
}

async function rollDirector(combat) {
  let tied = players(combat);
  if (!tied.length) return;
  const lines = [], rolls = [];
  while (true) {
    const results = [];
    for (const id of tied) {
      const roll = await new Roll("1d6").evaluate();
      rolls.push(roll); results.push([id, roll.total]); lines.push(`${foundry.utils.escapeHTML(name(id))}: ${roll.total}`);
    }
    const best = Math.max(...results.map(r => r[1]));
    tied = results.filter(r => r[1] === best).map(r => r[0]);
    if (tied.length === 1) break;
  }
  await combat.setFlag(ID, "director", tied[0]);
  await ChatMessage.create({ rolls, content: `<h4>${L("directorRoll")}</h4><p>${lines.join("<br>")}</p><p><b>${L("director")}: ${foundry.utils.escapeHTML(name(tied[0]))}</b></p>` });
}

async function deal(combat, n) {
  if (!stack("fortune")) return ui.notifications.warn(L("noCards"));
  const director = flag(combat, "director");
  const order = players(combat).sort((a, b) => (b === director) - (a === director));
  for (const userId of order) await drawCards({ userId, n });
}

export const setDirector = gmAction("director", async ({ userId }) => {
  await game.combat?.setFlag(ID, "director", userId);
});

export const countFight = gmAction("fight", async ({ tokenId }) => {
  const combat = game.combat, c = combat?.combatants.find(c => c.tokenId === tokenId);
  if (!c) return 0;
  const prior = flag(c, "fights")?.round === combat.round ? flag(c, "fights").n : 0;
  await c.setFlag(ID, "fights", { round: combat.round, n: prior + 1 });
  return prior;
});

const turnAction = gmAction("turn", async ({ type, combatId, value, userId }) => {
  const combat = game.combats.get(combatId);
  if (!combat) return;
  const gm = game.users.get(userId)?.isGM;
  if (type === "direct" && (gm || userId === flag(combat, "director"))) return combat.setFlag(ID, "picked", value);
  const picked = flag(combat, "picked");
  if (!gm && userId !== picked) return;
  if (type === "activate") {
    const c = combat.combatants.get(value);
    if (!c || !isReady(combat, c) || c.actor.playerId !== picked) return;
    await c.setFlag(ID, "acted", combat.round);
    return combat.update({ turn: combat.turns.findIndex(t => t.id === c.id) });
  }
  if (type === "end") return combat.update({ turn: null, [`flags.${ID}.picked`]: "" });
});

async function gmButton(combat, type) {
  if (type === "rollDirector") return rollDirector(combat);
  if (type === "start") {
    if (!flag(combat, "director")) await rollDirector(combat);
    await combat.startCombat();
    await combat.update({ turn: null });
    return deal(combat, 3);
  }
  if (type === "endTurn") {
    for (const c of combat.combatants) {
      if (!c.actor) continue;
      await recover(c.actor);
      if (c.actor.system.knockedOut) await c.update({ defeated: true });
    }
    if (combat.round >= (flag(combat, "maxTurns") ?? BASE_TURNS)) return ChatMessage.create({ content: `<p>${L("gameOver")}</p>` });
    await combat.update({ round: combat.round + 1, turn: null, [`flags.${ID}.picked`]: "" });
    return deal(combat, 1);
  }
}

function button(label, onClick) {
  const b = document.createElement("button");
  b.type = "button"; b.textContent = label;
  b.addEventListener("click", event => { event.stopPropagation(); onClick(); });
  return b;
}

export function renderTracker(app, html) {
  const combat = app.viewed, list = html.querySelector(".combat-tracker");
  html.querySelector(".pa-banner")?.remove();
  if (!combat || !list) return;
  const director = flag(combat, "director"), picked = flag(combat, "picked"), max = flag(combat, "maxTurns") ?? BASE_TURNS;
  const send = (type, value) => turnAction({ type, value, combatId: combat.id, userId: game.user.id });
  const banner = document.createElement("div");
  banner.className = "pa-banner";
  const info = document.createElement("p");
  info.textContent = `${L("director")}: ${name(director)}` + (combat.round ? ` | ${L("turnOf", { n: combat.round, max })}` : "");
  banner.append(info);

  if (combat.round && !picked && (game.user.isGM || game.user.id === director)) {
    const open = players(combat).filter(id => combat.combatants.some(c => c.actor?.playerId === id && isReady(combat, c)));
    if (open.length) banner.append(L("direct"), ...open.map(id => button(name(id), () => send("direct", id))));
  }
  if (picked) {
    const p = document.createElement("p"); p.textContent = L("picked", { name: name(picked) }); banner.append(p);
    if (game.user.isGM || game.user.id === picked) banner.append(button(L("endActivation"), () => send("end")));
  }
  if (game.user.isGM) {
    if (!combat.round) {
      const turns = document.createElement("input");
      turns.type = "number"; turns.min = 1; turns.value = max; turns.title = L("turns");
      turns.addEventListener("change", () => combat.setFlag(ID, "maxTurns", Number(turns.value)));
      banner.append(turns, button(L("rollDirector"), () => gmButton(combat, "rollDirector")), button(L("startGame"), () => gmButton(combat, "start")));
    } else banner.append(button(L("endTurn"), () => gmButton(combat, "endTurn")));
    for (const id of players(combat)) if (id !== director) banner.append(button(`${L("makeDirector")}: ${name(id)}`, () => setDirector({ userId: id })));
  }
  list.before(banner);

  for (const li of list.querySelectorAll("[data-combatant-id]")) {
    const c = combat.combatants.get(li.dataset.combatantId);
    if (!c?.actor || !combat.round) continue;
    const target = li.querySelector(".token-name") ?? li;
    if (picked && c.actor.playerId === picked && isReady(combat, c) && (game.user.isGM || game.user.id === picked))
      target.append(button(L("activate"), () => send("activate", c.id)));
    else {
      const s = document.createElement("small");
      s.textContent = c.actor.system.hidden ? L("hidden") : c.actor.isDown ? L("down") : isReady(combat, c) ? L("ready") : L("acted");
      target.append(s);
    }
  }
}

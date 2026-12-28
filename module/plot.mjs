import { ID, L } from "./config.mjs";
import { gmAction } from "./socket.mjs";
import { drawChallenge, drawReward } from "./cards.mjs";
import { setDirector } from "./combat.mjs";
import { allowed } from "./conditions.mjs";

const esc = s => foundry.utils.escapeHTML(String(s ?? ""));
const say = (text, extra = {}) => ChatMessage.create({ content: `<p>${text}</p>`, ...extra });
export const points = () => game.actors.filter(a => a.type === "plotpoint");
export const heldBy = actor => points().filter(p => p.system.holder === actor.uuid);
const tokenOf = actor => actor.token?.object ?? actor.getActiveTokens()[0];

export function gap(a, b) {
  const centre = canvas.grid.measurePath([a.center, b.center]).distance;
  const radius = t => t.document.width * canvas.grid.distance / 2;
  return Math.max(0, Math.round((centre - radius(a) - radius(b)) * 10) / 10);
}

/** Show or hide the marker, optionally placing it where a figure stands (plus a random scatter). */
async function marker(point, hidden, near = null, inches = 0) {
  const angle = Math.random() * 2 * Math.PI;
  for (const scene of game.scenes) {
    const tokens = scene.tokens.filter(t => t.actorId === point.id);
    if (!tokens.length) continue;
    const origin = near && scene.tokens.find(t => t.actor?.uuid === near.uuid);
    const px = inches * scene.grid.size / scene.grid.distance;
    await scene.updateEmbeddedDocuments("Token", tokens.map(t => ({ _id: t.id, hidden,
      ...(origin ? { x: Math.round(origin.x + Math.cos(angle) * px), y: Math.round(origin.y + Math.sin(angle) * px) } : {}) })));
  }
}

async function drop(point, holder, inches = 0) {
  await point.update({ "system.holder": "", "system.challenge.name": "" });
  await marker(point, false, holder, inches);
  const r = point.system.reward;
  await say(`<b>${L("dropped", { name: esc(holder.name), point: esc(point.name) })}</b><br>${L("scenarioReward")}: ${esc(r.scenario)}`,
    { flags: { [ID]: { card: { type: "drop", plot: point.id, from: holder.uuid } } } });
}

/** Everything a figure holds is dropped, except no-drop points. */
export async function dropAll(actor) {
  for (const p of heldBy(actor)) if (!p.system.noDrop) await drop(p, actor);
}

export const dropPoint = gmAction("drop", async ({ plotId }) => {
  const point = game.actors.get(plotId), holder = point && await fromUuid(point.system.holder);
  if (holder && !point.system.noDrop) await drop(point, holder);
});

export const givePoint = gmAction("give", async ({ plotId, actorUuid }) => {
  const point = game.actors.get(plotId), actor = await fromUuid(actorUuid);
  if (!point || !actor) return;
  await point.update({ "system.holder": actor.uuid, "system.moved": game.combat?.round ?? 0 });
  await marker(point, true);
  await say(L("nowHolds", { name: esc(actor.name), point: esc(point.name) }));
});

const scatter = gmAction("scatter", async ({ plotId, inches }) => {
  const point = game.actors.get(plotId), holder = point && await fromUuid(point.system.holder);
  if (holder) await drop(point, holder, inches);
});

const storeChallenge = gmAction("storeChallenge", async ({ plotId, challenge }) => {
  await game.actors.get(plotId)?.update({ "system.challenge": challenge });
});

/** Resolve a plot point challenge: claim it, or keep the successes for the next attempt. */
export const resolvePoint = gmAction("resolve", async ({ plotId, actorUuid, passed, total }) => {
  const point = game.actors.get(plotId), actor = await fromUuid(actorUuid);
  if (!point || !actor || point.system.holder) return;
  if (!passed) {
    await point.update({ "system.carried": { player: actor.playerId, n: total } });
    return say(L("keptSuccesses", { n: total, point: esc(point.name) }));
  }
  let reward = point.system.reward.toObject();
  if (!reward.name) {
    const drawn = await drawReward();
    if (!drawn) return;
    reward = { name: drawn.name, scenario: drawn.scenario, league: drawn.league, spoiler: drawn.spoiler };
    await point.update({ "system.reward": reward });
  }
  if (reward.spoiler) {
    await point.update({ "system.challenge.name": "" });
    return say(`<b>${L("spoiler")}: ${esc(reward.name)}</b><br>${esc(reward.scenario)}`);
  }
  await point.update({ "system.holder": actor.uuid, "system.carried": { player: "", n: 0 } });
  await marker(point, true);
  await setDirector({ userId: actor.playerId });
  await say(`<b>${L("nowHolds", { name: esc(actor.name), point: esc(point.name) })}</b><br>${esc(reward.name)}<br>${L("scenarioReward")}: ${esc(reward.scenario)}<br>${L("leagueReward")}: ${esc(reward.league)}`);
});

const targeted = type => [...game.user.targets].find(t => t.actor?.type === type);

/** Step 1 of an attempt: a peril. Step 2 follows from the chat card. */
export async function attempt(actor, post) {
  const target = targeted("plotpoint"), mine = tokenOf(actor);
  if (!target || !mine) return ui.notifications.warn(L("targetPoint"));
  if (target.actor.system.holder || gap(mine, target) > 1) return ui.notifications.warn(L("notInContact"));
  if (!await allowed(actor, "action")) return;
  const c = await drawChallenge();
  if (c) return post({ type: "challenge", kind: "peril", ...c, targets: [actor.uuid], plot: target.actor.id });
}

export async function plotChallenge(plotId, actor, post) {
  const point = game.actors.get(plotId);
  if (!point || point.system.holder) return;
  let c = point.system.challenge.toObject();
  if (!c.name) {
    const drawn = await drawChallenge();
    if (!drawn) return;
    c = { name: drawn.name, number: drawn.number, skills: drawn.skills };
    await storeChallenge({ plotId, challenge: c });
  }
  return post({ type: "challenge", kind: "plot", ...c, targets: [actor.uuid], plot: plotId });
}

/** Hand a held point to a friend. Out of base contact this needs a random challenge. */
export async function transfer(actor, plotId, post) {
  const point = game.actors.get(plotId), target = targeted("character"), mine = tokenOf(actor);
  if (!point || !target || !mine || target.actor.uuid === actor.uuid) return ui.notifications.warn(L("targetFriend"));
  const distance = gap(mine, target);
  if (distance > 6 || point.system.noDrop) return ui.notifications.warn(L("noTransfer"));
  if (game.combat?.round && point.system.moved === game.combat.round) return ui.notifications.warn(L("used"));
  if (!await allowed(actor, "action")) return;
  if (distance <= 0.1) return givePoint({ plotId, actorUuid: target.actor.uuid });
  const c = await drawChallenge();
  if (c) return post({ type: "challenge", kind: "transfer", ...c, targets: [actor.uuid], plot: plotId, to: target.actor.uuid });
}

export const failTransfer = async plotId => {
  const c = await drawChallenge();
  return scatter({ plotId, inches: c?.number ?? 1 });
};

/** GM: one major and four minor markers on the current scene. */
export async function setupPoints() {
  if (!canvas.scene) return;
  for (const old of points()) {
    for (const scene of game.scenes) await scene.deleteEmbeddedDocuments("Token", scene.tokens.filter(t => t.actorId === old.id).map(t => t.id));
    await old.delete();
  }
  const rect = canvas.dimensions.sceneRect;
  const spots = [[0.5, 0.5], [0.3, 0.3], [0.7, 0.3], [0.3, 0.7], [0.7, 0.7]];
  for (const [i, [fx, fy]] of spots.entries()) {
    const actor = await Actor.create({ name: i ? `${L("minor")} ${i}` : L("major"), type: "plotpoint",
      img: i ? "icons/svg/item-bag.svg" : "icons/svg/chest.svg", ownership: { default: 2 }, system: { major: !i },
      prototypeToken: { actorLink: true, width: 0.75, height: 0.75, displayName: 50 } });
    const token = await actor.getTokenDocument({ x: Math.round(rect.x + rect.width * fx), y: Math.round(rect.y + rect.height * fy) });
    await canvas.scene.createEmbeddedDocuments("Token", [token.toObject()]);
  }
}

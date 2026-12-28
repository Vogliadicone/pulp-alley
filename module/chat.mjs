import { ID, L, DICE, RANKS } from "./config.mjs";
import { gmAction } from "./socket.mjs";
import { shiftDie, maxBlock, successes } from "./rules.mjs";
import { drawChallenge, drawReward, discardCard, stack } from "./cards.mjs";
import { setDirector, countFight } from "./combat.mjs";
import { sources, isUsed, markUsed, boostFields, applyBoosts, rerollers, say } from "./abilities.mjs";
import { allowed, impaired, payCard } from "./conditions.mjs";
import { gap as distance, attempt, plotChallenge, resolvePoint, givePoint, transfer, failTransfer } from "./plot.mjs";

const esc = s => foundry.utils.escapeHTML(String(s ?? ""));
const get = uuid => fromUuidSync(uuid);
const owns = uuid => !!get(uuid)?.isOwner;

async function rollDice(n, die) {
  const roll = await new Roll(`${n}d${die}`).evaluate();
  return { roll, values: roll.dice[0].results.map(r => r.result) };
}
const post = (card, rolls = [], actor = null) =>
  ChatMessage.create({ speaker: ChatMessage.getSpeaker({ actor }), content: "<p>Pulp Alley</p>", rolls, flags: { [ID]: { card } } });

const patchGM = gmAction("patch", async ({ id, card }) => { await game.messages.get(id)?.setFlag(ID, "card", card); });
const patch = (message, card) => message.isOwner ? message.setFlag(ID, "card", card) : patchGM({ id: message.id, card });

async function ask(title, content) {
  return foundry.applications.api.DialogV2.prompt({
    window: { title }, content, rejectClose: false,
    ok: { label: L("roll"), callback: (e, b) => new foundry.applications.ux.FormDataExtended(b.form).object }
  });
}
const num = (name, label, value = 0) => `<div class="form-group"><label>${label}</label><input type="number" name="${name}" value="${value}"></div>`;

/** Build a pool for one roll: ability modifiers, hindrance, fight modifiers and dialog input. */
const unhinder = (actor, skills) => skills.some(s => actor.system.skills[s]?.hindered)
  ? `<div class="form-group"><label>${L("unhinder")}</label><input type="checkbox" name="unhinder"></div>` : "";

function finalPool(actor, skill, { bonus = 0, shift = 0, extra = 0, unhinder: free = false } = {}) {
  const base = actor.skillPool(skill);
  const hindered = !free && actor.system.skills[skill]?.hindered ? 1 : 0;
  const die = base.die ? shiftDie(base.die, shift) : 0;
  return { dice: Math.max(0, base.dice + bonus + extra - hindered), die };
}

export async function rollSkill(actor, skill, { challenge = null } = {}) {
  const boosts = boostFields(actor, skill, { type: challenge?.kind });
  const input = await ask(`${actor.name}: ${L(skill)}`,
    num("bonus", L("bonus")) + num("shift", L("shift")) + (challenge?.kind === "plot" ? num("carried", L("carried"), challenge.carried ?? 0) : "") + unhinder(actor, [skill]) + boosts.html);
  if (!input) return;
  if (!await allowed(actor, skill)) return;
  if (input.unhinder && !await payCard(L("unhinder"))) return;
  const boost = await applyBoosts(input, boosts.list);
  if (!boost) return;
  const p = finalPool(actor, skill, { bonus: input.bonus + boost.bonus, shift: input.shift + boost.shift, unhinder: input.unhinder });
  if (!p.dice || !p.die) return ui.notifications.warn(L("noDice"));
  const { roll, values } = await rollDice(p.dice, p.die);
  return post({ type: "roll", actor: actor.uuid, skill, die: p.die, values, rerolled: [], carried: input.carried ?? 0, challenge }, [roll], actor);
}

const lowest = (values, rerolled) => values.map((v, i) => [v, i])
  .filter(([v, i]) => v < 4 && !rerolled.includes(i)).sort((a, b) => a[0] - b[0])[0]?.[1];

/** Penalties an opponent's abilities put on this fighter. */
function foePenalty(actor, foe, skill, dist) {
  return (foe?.automation ?? []).reduce((n, a) => {
    if (!a.foe || (a.foeRange && dist > a.foeRange) || (a.foeLower && RANKS[actor.system.rank].level >= RANKS[foe.system.rank].level)) return n;
    return n + (a.foe[skill] ?? a.foe.all ?? 0);
  }, 0);
}

async function fightRoll(actor, tokenId, skills, dist, attacker, foe = null, { split = false } = {}) {
  const options = skills.map(s => `<option value="${s}">${L(s)}</option>`).join("");
  const input = await ask(`${actor.name}: ${L(attacker ? "fight" : "defend")}`,
    `<p>${L("range", { n: dist })}</p><div class="form-group"><label>${L("fight")}</label><select name="skill">${options}</select></div>`
    + num("bonus", L("bonus")) + num("shift", L("shift"))
    + `<div class="form-group"><label>${L("cover")}</label><input type="checkbox" name="cover" ${actor.automation.some(a => a.cover) ? "checked" : ""}></div>`
    + unhinder(actor, skills) + boostFields(actor, skills, { type: "fight", dist }).html
    + (attacker ? `<div class="form-group"><label>${L("moved")}</label><input type="checkbox" name="moved"></div>` : ""));
  if (!input) return;
  const skill = input.skill;
  let extra = 0;
  if (!await allowed(actor, skill)) return;
  if (input.moved && !await allowed(actor, "movement")) return;
  if (input.unhinder && !await payCard(L("unhinder"))) return;
  const previous = await countFight({ tokenId }) ?? 0;
  const ignores = skill === "brawl" ? actor.has("moxie", "dangerous") : actor.has("veteran", "armed");
  if (skill !== "dodge" && !ignores) extra -= previous;
  if (skill === "shoot") {
    const eagle = actor.has("eagleeyed"), longRange = actor.league?.items.some(i => i.system.key === "longrange");
    if (dist <= (eagle ? 12 : 6) && !split) extra += 1;
    if (dist > (eagle ? 48 : 24) && !longRange) extra -= 1;
    if (input.moved) extra -= 1;
  }
  extra += foePenalty(actor, foe, skill, dist);
  const boost = await applyBoosts(input, boostFields(actor, skill, { type: "fight", dist }).list);
  if (!boost) return;
  const p = finalPool(actor, skill, { bonus: input.bonus + boost.bonus, shift: input.shift + boost.shift, extra, unhinder: input.unhinder });
  if (split) return { pool: p, skill, shift: input.shift + boost.shift, cover: !!input.cover };
  const result = p.dice && p.die ? await rollDice(p.dice, p.die) : null;
  return { roll: result?.roll, side: { actor: actor.uuid, token: tokenId, skill, die: p.die, values: result?.values ?? [], rerolled: [], cover: !!input.cover } };
}

/** Opposed spotting check. The hidden figure needs more successes. Returns true if spotted. */
async function spotting(spotter, hidden) {
  const bonus = a => a.automation.reduce((n, m) => n + (m.spot ?? 0), 0);
  const one = async (actor, skill) => {
    const p = finalPool(actor, skill, { bonus: bonus(actor) });
    return p.dice && p.die ? rollDice(p.dice, p.die) : { values: [] };
  };
  const s = await one(spotter, "cunning"), h = await one(hidden, "finesse");
  const spotted = successes(h.values) <= successes(s.values);
  await say(spotter, `${L("cunning")} ${successes(s.values)} : ${successes(h.values)} ${L("finesse")}<br>${L(spotted ? "spotted" : "unseen", { name: esc(hidden.name) })}`,
    [s.roll, h.roll].filter(Boolean));
  return spotted;
}

const reveal = gmAction("reveal", async ({ uuid }) => { await (await fromUuid(uuid))?.update({ "system.hidden": false }); });
export async function spot(actor) {
  const target = [...game.user.targets][0]?.actor;
  if (!target?.system.hidden) return ui.notifications.warn(L("noTarget"));
  if (await spotting(actor, target)) await reveal({ uuid: target.uuid });
}

export async function burst(actors) {
  const c = await drawChallenge();
  if (c) return post({ type: "challenge", kind: "peril", ...c, targets: actors.map(a => a.uuid) });
}

export async function revive(actor) {
  const { start, current } = actor.system.health;
  await actor.update({ "system.health.current": current ? Math.min(start, current + 2) : 6 });
}

async function splitAttack(actor, source, targets) {
  const list = targets.map(t => ({ t, dist: distance(source, t) })).sort((a, b) => a.dist - b.dist);
  const contact = list.every(e => e.dist <= 1), close = actor.has("eagleeyed") ? 12 : 6;
  if (!contact && !list.every(e => e.dist <= close)) return ui.notifications.warn(L("splitRange"));
  const res = await fightRoll(actor, source.id, contact ? ["brawl", "dodge"] : ["shoot"], list[0].dist, true, list[0].t.actor, { split: true });
  if (!res) return;
  const total = res.pool.die ? res.pool.dice : 0, base = Math.floor(total / list.length), rest = total % list.length;
  const input = await ask(`${actor.name}: ${L("splitDice", { n: total })}`,
    list.map((e, i) => num(`n${i}`, esc(e.t.name), base + (i < rest ? 1 : 0))).join(""));
  if (!input) return;
  const counts = list.map((e, i) => Math.max(0, Math.trunc(input[`n${i}`] ?? 0)));
  if (counts.reduce((a, b) => a + b, 0) > total || (total >= list.length && counts.includes(0))) return ui.notifications.warn(L("splitWrong"));
  if (res.skill === "shoot") counts[0] += 1;   // close range bonus on the first target only
  for (const [i, { t, dist }] of list.entries()) {
    await post({ type: "fight", a: { actor: actor.uuid, token: source.id, skill: res.skill, n: counts[i], shift: res.shift, die: res.pool.die, values: null, rerolled: [], cover: res.cover },
      d: { actor: t.actor.uuid, token: t.id, values: null }, dist, block: null, injured: {} }, [], actor);
  }
}

/** Shooting into a brawl: unopposed, each success hits a random figure in it. */
export async function shootBrawl(actor) {
  const targets = [...game.user.targets].filter(t => t.actor?.type === "character");
  const source = actor.token?.object ?? actor.getActiveTokens()[0];
  if (!source || !targets.length) return ui.notifications.warn(L("noTarget"));
  const mine = actor.league?.system.members ?? [];
  if (targets.some(t => mine.includes(t.actor.uuid)) && !actor.has("ruthless") && !actor.league?.items.some(i => i.system.key === "nefarious"))
    return ui.notifications.warn(L("friendInBrawl"));
  const res = await fightRoll(actor, source.id, ["shoot"], distance(source, targets[0]), true);
  if (!res?.roll) return;
  const hits = new Map();
  for (let i = 0; i < successes(res.side.values); i++) {
    const t = targets[Math.floor(Math.random() * targets.length)];
    hits.set(t, (hits.get(t) ?? 0) + 1);
  }
  await say(actor, `${L("shootBrawl")}: ${res.side.values.join(", ")}`, [res.roll]);
  for (const [t, n] of hits) { await countFight({ tokenId: t.id }); await healthCheck(t.actor, n, null, null, { cover: false }); }
}

export async function attack(actor) {
  const all = [...game.user.targets].filter(t => t.actor?.type === "character" && !t.actor.system.hidden);
  const source = actor.token?.object ?? actor.getActiveTokens()[0];
  if (source && all.length > 1) return splitAttack(actor, source, all);
  const [target] = game.user.targets;
  if (game.user.targets.size !== 1 || !source || target?.actor?.type !== "character") return ui.notifications.warn(L("noTarget"));
  const dist = distance(source, target);
  if (target.actor.system.hidden) return ui.notifications.warn(L("targetHidden"));
  if (actor.system.hidden) {
    const won = !(await spotting(target.actor, actor));
    await actor.update({ "system.hidden": false });
    if (won) {
      const ranged = dist > 1 ? ["shoot", "brawl"] : ["brawl", "shoot"];
      const res = await fightRoll(actor, source.id, ranged, dist, true, target.actor);
      if (!res) return;
      return post({ type: "fight", a: res.side, d: { actor: target.actor.uuid, token: target.id, skill: "dodge", values: [], rerolled: [], die: 6 },
        dist, block: 0, hits: { a: 0, d: successes(res.side.values) }, injured: {} }, res.roll ? [res.roll] : [], actor);
    }
  }
  const res = await fightRoll(actor, source.id, ["brawl", "shoot", "dodge"], dist, true, target.actor);
  if (!res) return;
  return post({ type: "fight", a: res.side, d: { actor: target.actor.uuid, token: target.id, values: null }, dist, block: null, injured: {} },
    res.roll ? [res.roll] : [], actor);
}

export const attemptPoint = actor => attempt(actor, post);
export const transferPoint = (actor, plotId) => transfer(actor, plotId, post);
export const postCard = (player, data) => post({ type: "card", player, ...data });

export async function challenge(kind) {
  const c = await drawChallenge();
  if (c) return post({ type: "challenge", kind, ...c });
}

export function healthCheck(actor, hits, fight = null, side = null, { cover = false, brawl = false } = {}) {
  const reduced = Math.max(0, hits - actor.automation.reduce((n, a) => n + (a.reduceHits ?? 0), 0));
  return post({ type: "health", actor: actor.uuid, hits: reduced, values: reduced ? null : [], auto: !reduced, die: 6,
    rerolled: [], applied: null, fight, side, cover, brawl }, [], actor);
}

export async function recover(actor, { paid = false } = {}) {
  const sys = actor.system, { start, current } = sys.health;
  const fouled = actor.getFlag(ID, "noRecovery");
  if (fouled && fouled.combat === game.combat?.id && fouled.round === game.combat?.round) return;
  if (sys.rank === "gang" || sys.knockedOut || current >= start) return;
  if (!paid && impaired(actor, "recovery")) return post({ type: "payRecover", actor: actor.uuid }, [], actor);
  const die = actor.automation.find(a => a.recoveryDie)?.recoveryDie ?? 6;
  const { roll, values } = await rollDice(1, die);
  const passed = values[0] >= 4;
  if (passed) await actor.update({ "system.health.current": current ? Math.min(start, current + 2 * (actor.automation.find(a => a.recoverySteps)?.recoverySteps ?? 1)) : 6 });
  else if (!current) await actor.update({ "system.knockedOut": true });
  const text = passed ? L("passed") : current ? L("failed") : L("knockedOut");
  await ChatMessage.create({ speaker: ChatMessage.getSpeaker({ actor }), rolls: [roll], content: `<p>${L("recovery")} (${esc(actor.name)}): ${values[0]}, ${text}</p>` });
}

async function injure(actor, hits, passed) {
  const sys = actor.system;
  if (sys.rank === "gang") {
    const models = Math.max(0, sys.models - hits);
    await actor.update({ "system.models": models, "system.knockedOut": models <= (actor.has("loyal") ? 1 : 2) });
    return hits > 0;
  }
  if (passed) return false;
  if (sys.rank === "follower") await actor.update({ "system.knockedOut": true });
  else await actor.update({ "system.health.current": sys.health.current <= 6 ? 0 : sys.health.current - 2 });
  return true;
}

/** Record a fight side's outcome; a clear winner becomes Director. */
const settle = gmAction("settle", async ({ id, side, injured }) => {
  const message = game.messages.get(id);
  if (!message) return;
  const card = foundry.utils.deepClone(message.getFlag(ID, "card"));
  card.injured[side] = injured;
  await message.setFlag(ID, "card", card);
  const open = ["a", "d"].filter(s => card.hits[s] > 0 && card.injured[s] === undefined);
  if (open.length || (card.injured.a === true) === (card.injured.d === true)) return;
  const [winner, loser] = card.injured.d ? [card.a, card.d] : [card.d, card.a];
  const victim = await fromUuid(loser.actor), victor = await fromUuid(winner.actor);
  const protectedJunior = ["ally", "follower", "gang"].includes(victim.system.rank)
    && victim.league?.items.some(i => i.system.key === "greaterpurpose");
  if (!protectedJunior) await setDirector({ userId: victor.playerId });
  if (victor.automation.some(a => a.foul) && game.combat) await victim.setFlag(ID, "noRecovery", { combat: game.combat.id, round: game.combat.round });
  if (card[winner === card.a ? "a" : "d"].skill === "brawl" && victor.automation.some(a => a.drain)) await recover(victor);
});

const chips = (values, die, rerolled, path, enabled) => `<div class="pa-dice" title="d${die}">` + values.map((v, i) =>
  `<button type="button" class="${v >= 4 ? "hit" : ""} ${rerolled.includes(i) ? "used" : ""}" data-act="reroll" data-path="${path}" data-i="${i}" ${enabled && !rerolled.includes(i) ? `title="${L("reroll")}"` : "disabled"}>${v}</button>`).join("") + "</div>";
const act = (name, label, extra = "") => `<button type="button" data-act="${name}" ${extra}>${label}</button>`;

function rerollButtons(side, path) {
  const actor = get(side.actor);
  if (!actor?.isOwner) return "";
  return rerollers(actor, side.skill).map(s => act("boostReroll", L("rerollWith", { name: esc(s.item.name) }), `data-key="${s.key}" data-path="${path}"`)).join("");
}

function html(card) {
  const who = uuid => esc(get(uuid)?.name);
  if (card.type === "drop") return `<h4>${esc(game.actors.get(card.plot)?.name)}</h4><p>${L("droppedBy", { name: who(card.from) })}</p>` + act("scoundrel", L("scoundrelTake"));
  if (card.type === "payRecover") return `<p>${who(card.actor)}: ${L("impaired")} (${L("recovery")})</p>` + (!card.done && owns(card.actor) ? act("payRecover", L("discard")) : "");
  if (card.type === "card") return `<h4>${L("played", { name: esc(card.player) })}: ${esc(card.name)}</h4><p><i>${esc(card.timing)}</i></p><p>${esc(card.effect)}</p>`;
  if (card.type === "challenge") {
    const skills = card.kind === "peril" ? [...new Set([...card.skills, "dodge"])] : card.skills;
    return `<h4>${L("challenge", { type: L(card.kind === "peril" ? "peril" : "plotPoint"), n: card.number })}</h4><p>${esc(card.name)}</p>`
      + (card.targets && card.kind === "peril" && !card.plot ? `<p>${L("burst")}: ${card.targets.map(who).join(", ")}</p>` : "")
      + skills.map(s => act("challenge", L(s), `data-skill="${s}"`)).join("") + act("replace", L("replace"));
  }
  if (card.type === "reward") return `<h4>${esc(card.name)}${card.spoiler ? ` (${L("spoiler")})` : ""}</h4>
    <p>${L("scenarioReward")}: ${esc(card.scenario)}</p><p>${L("leagueReward")}: ${esc(card.league)}</p>` + (card.spoiler ? "" : act("take", L("takeReward")));
  if (card.type === "roll") {
    let out = `<h4>${who(card.actor)}: ${L(card.skill)}</h4>` + chips(card.values, card.die, card.rerolled, "", owns(card.actor));
    out += rerollButtons(card, "");
    const total = successes(card.values) + (card.carried ?? 0);
    out += `<p>${L("successes", { n: total })}</p>`;
    const c = card.challenge;
    if (c) {
      const passed = total >= c.number;
      out += `<p><b>${passed ? L("passed") : L("failed")}</b></p>`;
      if (c.kind === "peril" && !passed && owns(card.actor)) out += act("perilHits", `${L("healthCheck")} (${c.number})`);
      if (c.kind === "plot" && passed && !c.plot && owns(card.actor)) out += act("reward", L("drawReward"));
      if (owns(card.actor) && !card.resolved) {
        if (c.plot && c.kind === "peril" && passed && card.skill !== "dodge") out += act("continue", L("continuePoint"));
        if (c.plot && c.kind === "plot") out += act("resolve", L(passed ? "claim" : "keep"));
        if (c.kind === "transfer") out += act("handover", L(passed ? "claim" : "fumble"));
      }
      if (c.plot && c.kind === "peril" && passed && card.skill === "dodge") out += `<p>${L("activationEnds")}</p>`;
    }
    return out;
  }
  if (card.type === "health") {
    const actor = get(card.actor);
    let out = `<h4>${L("healthCheck")}: ${L("hits", { name: who(card.actor), n: card.hits })}</h4>`;
    if (card.values) out += chips(card.values, card.die, card.rerolled, "", owns(card.actor) && !card.applied);
    if (card.applied) return out + `<p><b>${esc(card.applied)}</b></p>`;
    if (owns(card.actor) && card.cover && (card.values || actor.system.rank === "gang")) out += act("cover", L("coverSave"));
    if (owns(card.actor) && card.values && card.brawl && actor.automation.some(a => a.rugged)) out += act("rugged", L("rugged"));
    if (owns(card.actor)) out += card.values || actor.system.rank === "gang" ? act("apply", L("apply")) : act("healthRoll", L("roll"));
    return out;
  }
  if (card.type === "fight") {
    const { a, d } = card;
    let out = `<h4>${L("attack", { a: who(a.actor), d: who(d.actor) })}</h4><p>${L(a.skill)}${a.values === null ? ` (${a.n}d)` : ""}</p>`;
    if (a.values !== null) out += chips(a.values, a.die, a.rerolled, "a", owns(a.actor) && card.block === null);
    if (card.block === null && a.values !== null) out += rerollButtons(a, "a");
    if (d.values === null) return out + (owns(d.actor) ? act("defend", L("defend")) : "");
    out += `<p>${who(d.actor)}: ${L(d.skill)}</p>` + chips(d.values, d.die, d.rerolled, "d", owns(d.actor) && card.block === null);
    if (card.block === null) {
      out += rerollButtons(d, "d");
      const [b, other] = d.skill === "dodge" ? [d, a] : [a, d];
      out += `<p>${L("blocker", { name: who(b.actor) })}</p>`;
      if (owns(b.actor)) out += Array.from({ length: maxBlock(b.values, other.values) + 1 }, (_, n) => act("block", `${L("block")} ${n}`, `data-n="${n}"`)).join("");
      return out;
    }
    for (const [key, side] of [["a", a], ["d", d]]) {
      if (!card.hits[key]) continue;
      out += `<p>${L("hits", { name: who(side.actor), n: card.hits[key] })}</p>`;
      if (card.injured[key] === undefined && owns(side.actor) && !card.checked?.includes(key)) out += act("check", L("healthCheck"), `data-side="${key}"`);
    }
    return out;
  }
  return "";
}

async function onClick(message, button) {
  const card = foundry.utils.deepClone(message.getFlag(ID, "card"));
  const { act: action, path, i, n, side, skill } = button.dataset;
  const actor = card.actor ? await fromUuid(card.actor) : null;
  switch (action) {
    case "reroll": {
      const target = path ? card[path] : card;
      const { values } = await rollDice(1, target.die);
      target.values[i] = values[0]; target.rerolled.push(Number(i));
      return patch(message, card);
    }
    case "defend": {
      const attacker = get(card.a.actor), defender = await fromUuid(card.d.actor);
      const skills = defender.isDown ? [] : attacker ? ["dodge", "brawl", "shoot"] : ["dodge"];
      if (!skills.length) return;
      const res = await fightRoll(defender, card.d.token, skills, card.dist, false, attacker);
      if (!res) return;
      if (card.a.values === null) {
        // Split attacks roll per enemy, so that injuries taken in between count.
        const now = attacker.skillPool(card.a.skill).die, die = Math.min(card.a.die, shiftDie(now, card.a.shift));
        const own = card.a.n && die ? await rollDice(card.a.n, die) : { values: [] };
        card.a = { ...card.a, die: die || 6, values: own.values };
      }
      card.d = res.side;
      return patch(message, card);
    }
    case "block": {
      card.block = Number(n);
      const dodging = card.d.skill === "dodge";
      const hits = s => s.skill === "dodge" ? 0 : successes(s.values);
      // Blocking uses up one of the blocker's own successes.
      card.hits = { a: hits(card.d), d: hits(card.a) };
      if (dodging) card.hits.a = 0, card.hits.d = Math.max(0, card.hits.d - card.block);
      else {
        card.hits.a = Math.max(0, card.hits.a - card.block);
        card.hits.d = Math.max(0, card.hits.d - card.block);
      }
      return patch(message, card);
    }
    case "check": {
      const target = await fromUuid(card[side].actor);
      card.checked = [...(card.checked ?? []), side];
      await patch(message, card);
      const me = card[side], foe = card[side === "a" ? "d" : "a"];
      const attacker = get(foe.actor);
      return healthCheck(target, card.hits[side], message.id, side, {
        cover: foe.skill === "shoot" && me.cover && !attacker?.automation.some(a => a.noCover),
        brawl: me.skill === "brawl" || foe.skill === "brawl" });
    }
    case "cover": {
      card.cover = false;
      if (actor.system.rank === "gang") {
        const { values } = await rollDice(1, 6);
        if (values[0] >= 4) card.hits = Math.max(0, card.hits - 1);
      } else {
        const index = lowest(card.values, card.rerolled);
        if (index !== undefined) card.values[index] = (await rollDice(1, card.die)).values[0], card.rerolled.push(index);
      }
      return patch(message, card);
    }
    case "rugged": {
      card.brawl = false;
      const index = lowest(card.values, card.rerolled);
      if (index !== undefined) card.values[index] = (await rollDice(1, card.die)).values[0], card.rerolled.push(index);
      return patch(message, card);
    }
    case "boostReroll": {
      const target = path ? card[path] : card;
      const owner = await fromUuid(target.actor);
      const source = rerollers(owner, target.skill).find(s => s.key === button.dataset.key);
      const index = lowest(target.values, target.rerolled);
      if (!source || index === undefined) return;
      await markUsed(source);
      target.values[index] = (await rollDice(1, target.die)).values[0];
      target.rerolled.push(index);
      return patch(message, card);
    }
    case "continue":
      card.resolved = true; await patch(message, card);
      return plotChallenge(card.challenge.plot, actor, post);
    case "resolve": {
      const total = successes(card.values) + (card.carried ?? 0);
      card.resolved = true; await patch(message, card);
      return resolvePoint({ plotId: card.challenge.plot, actorUuid: card.actor, passed: total >= card.challenge.number, total });
    }
    case "handover": {
      card.resolved = true; await patch(message, card);
      return successes(card.values) >= card.challenge.number
        ? givePoint({ plotId: card.challenge.plot, actorUuid: card.challenge.to }) : failTransfer(card.challenge.plot);
    }
    case "scoundrel": {
      const taker = canvas.tokens.controlled[0]?.actor ?? game.user.character;
      if (!taker?.isOwner || !taker.has("scoundrel") || game.actors.get(card.plot)?.system.holder) return ui.notifications.warn(L("noCharacter"));
      return givePoint({ plotId: card.plot, actorUuid: taker.uuid });
    }
    case "payRecover":
      if (!actor.isOwner || !await payCard(L("recovery"))) return;
      card.done = true; await patch(message, card);
      return recover(actor, { paid: true });
    case "replace": {
      const roller = canvas.tokens.controlled[0]?.actor ?? game.user.character;
      const source = roller && sources(roller).find(s => s.def.use?.kind === "replace" && !isUsed(s));
      if (!source) return ui.notifications.warn(L("noReplace"));
      let next;
      if (source.def.use.hand) {
        const hand = stack("hand", game.user.id)?.cards.contents ?? [];
        const options = hand.map(c => `<option value="${c.id}">${esc(c.name)} (${c.system.number})</option>`).join("");
        const input = await ask(L("replace"), `<select name="id">${options}</select>`);
        const picked = hand.find(c => c.id === input?.id);
        if (!picked) return;
        next = { name: picked.name, number: picked.system.number, skills: [...picked.system.skills] };
        await discardCard({ userId: game.user.id, cardId: picked.id });
      } else next = await drawChallenge();
      if (!next) return;
      await markUsed(source);
      return patch(message, { ...card, ...next });
    }
    case "healthRoll": {
      const die = actor.healthDice.current;
      if (!die) return;
      if (card.hits === 1 && actor.has("reanimated")) card.values = [], card.auto = true;
      else {
        const bonus = actor.automation.reduce((t, a) => t + (a.healthDice ?? 0), 0);
        card.values = (await rollDice(card.hits + bonus, die)).values;
      }
      card.die = die;
      return patch(message, card);
    }
    case "apply": {
      const passed = !!card.auto || successes(card.values ?? []) >= card.hits;
      const injured = await injure(actor, card.hits, passed);
      card.applied = actor.system.rank === "gang" ? L("modelsLost", { n: card.hits }) : card.auto ? L("autopass") : passed ? L("passed") : L("failed");
      await patch(message, card);
      if (card.fight) await settle({ id: card.fight, side: card.side, injured });
      return;
    }
    case "perilHits": return healthCheck(actor, card.challenge.number);
    case "reward": {
      const reward = await drawReward();
      if (!reward) return;
      if (!reward.spoiler) await setDirector({ userId: game.user.id });
      return post({ type: "reward", ...reward });
    }
    case "take": {
      const target = canvas.tokens.controlled[0]?.actor ?? game.user.character;
      if (!target?.isOwner || target.type !== "character") return ui.notifications.warn(L("noCharacter"));
      return addReward(target, card);
    }
    case "challenge": {
      const roller = canvas.tokens.controlled[0]?.actor ?? game.user.character;
      if (!roller?.isOwner || roller.type !== "character") return ui.notifications.warn(L("noCharacter"));
      if (card.targets && !card.targets.includes(roller.uuid)) return ui.notifications.warn(L("noCharacter"));
      if (card.kind === "peril") {
        const passed = async () => {
          await say(roller, L("autopass"));
          if (card.plot) await plotChallenge(card.plot, roller, post);
        };
        if (roller.automation.some(a => a.autoPeril)) return passed();
        const sense = sources(roller).find(s => s.def.firstPeril && !isUsed(s));
        if (sense) { await markUsed(sense); return passed(); }
      }
      const point = card.plot ? game.actors.get(card.plot) : null;
      const carried = point?.system.carried.player === roller.playerId ? point.system.carried.n : 0;
      return rollSkill(roller, skill, { challenge: { kind: card.kind, number: card.number, plot: card.plot ?? null, to: card.to ?? null, carried } });
    }
  }
}

export const addReward = (actor, r) => actor.createEmbeddedDocuments("Item",
  [{ type: "reward", name: r.name, system: { scenario: r.scenario, league: r.league, spoiler: r.spoiler } }]);

export function renderMessage(message, element) {
  const card = message.getFlag(ID, "card");
  const content = element.querySelector(".message-content");
  if (!card || !content) return;
  const box = document.createElement("div");
  box.className = "pa-card";
  box.innerHTML = html(card);
  content.querySelector(":scope > p")?.remove();
  content.prepend(box);
  if (card.type === "reward") {
    box.draggable = true;
    box.addEventListener("dragstart", e => e.dataTransfer.setData("text/plain", JSON.stringify({ type: "Card", uuid: card.uuid })));
  }
  for (const b of box.querySelectorAll("button[data-act]")) b.addEventListener("click", async () => {
    b.disabled = true;
    try { await onClick(message, b); } finally { b.disabled = false; }
  });
}

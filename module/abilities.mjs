import { ID, L, SKILLS } from "./config.mjs";
import { CATALOG } from "./catalog.mjs";
import { gmAction } from "./socket.mjs";
import { stack, drawCards, discardCard, drawChallenge } from "./cards.mjs";
import { allowed } from "./conditions.mjs";

const defOf = item => CATALOG[item.type]?.[item.system.key];
const esc = s => foundry.utils.escapeHTML(String(s ?? ""));
export const say = (actor, text, rolls = []) =>
  ChatMessage.create({ speaker: ChatMessage.getSpeaker({ actor }), rolls, content: `<p>${text}</p>` });

/** Everything that can affect a character: own items, granted talents and league perks and associates. */
export function sources(actor) {
  const own = actor.items.filter(i => defOf(i)).map(i => ({ item: i, key: i.system.key, def: defOf(i) }));
  const granted = actor.items.filter(i => i.type === "asset").flatMap(i =>
    [...(defOf(i)?.grants ?? []), i.system.grant].filter(k => CATALOG.ability[k]).map(k => ({ item: i, key: k, def: CATALOG.ability[k] })));
  const league = actor.system.temporary ? [] : (actor.league?.items.filter(i => defOf(i)) ?? [])
    .map(i => ({ item: i, key: i.system.key, def: defOf(i),
      track: defOf(i).reroll || i.system.key === "wellarmed" ? `${i.system.key}-${actor.id}` : i.system.key }));
  return [...own, ...granted, ...league];
}

const stamp = () => ({ combat: game.combat?.id ?? null, round: game.combat?.round ?? 0 });
export function isUsed({ item, key, track }, per = "turn") {
  const last = item.getFlag(ID, `used.${track ?? key}`), now = stamp();
  if (!last || !now.round || last.combat !== now.combat) return false;
  return per === "scenario" || last.round === now.round;
}
export const markUsed = ({ item, key, track }) => item.isOwner ? item.setFlag(ID, `used.${track ?? key}`, stamp()) : null;

const handCards = () => stack("hand", game.user.id)?.cards.contents ?? [];
const discardSelect = () => `<div class="form-group"><label>${L("discardCard")}</label><select name="discard"><option value=""></option>${
  handCards().map(c => `<option value="${c.id}">${esc(c.name)}</option>`).join("")}</select></div>`;

/** Optional boosts that apply to this roll, as dialog fields. */
export function boostFields(actor, skills, { type = "roll", dist = null } = {}) {
  const list = sources(actor).filter(s => {
    const b = s.def.boost;
    if (!b?.skills.some(k => [skills].flat().includes(k)) || isUsed(s)) return false;
    if (b.when === "peril") return type === "peril";
    if (b.when === "challenge") return type === "peril" || type === "plot";
    return !b.close || (dist !== null && dist <= 6);
  });
  const boxes = list.map(s => `<div class="form-group"><label>${esc(s.item.name)}${s.def.boost.discard ? ` (${L("discard")})` : ""}</label><input type="checkbox" name="boost.${s.key}"></div>`);
  return { list, html: boxes.join("") + (list.some(s => s.def.boost.discard) ? discardSelect() : "") };
}

export async function applyBoosts(input, list) {
  const chosen = list.filter(s => input[`boost.${s.key}`]);
  const costly = chosen.filter(s => s.def.boost.discard);
  // One dialog offers one card, so only one card-fuelled boost per roll.
  if (costly.length > 1 || (costly.length && !input.discard)) return void ui.notifications.warn(L("needDiscard"));
  if (costly.length) await discardCard({ userId: game.user.id, cardId: input.discard });
  for (const s of chosen) await markUsed(s);
  return chosen.reduce((t, s) => ({ bonus: t.bonus + (s.def.boost.dice ?? 0), shift: t.shift + (s.def.boost.shift ?? 0) }), { bonus: 0, shift: 0 });
}

export const rerollers = (actor, skill) => sources(actor).filter(s => s.def.reroll?.includes(skill) && !isUsed(s));

async function prompt(title, content) {
  return foundry.applications.api.DialogV2.prompt({ window: { title }, content, rejectClose: false,
    ok: { callback: (e, b) => new foundry.applications.ux.FormDataExtended(b.form).object } });
}

async function roll(actor, skill) {
  const p = actor.skillPool(skill);
  if (!p.dice || !p.die) return { n: 0 };
  const r = await new Roll(`${p.dice}d${p.die}cs>=4`).evaluate();
  return { n: r.total, roll: r };
}

const phantom = gmAction("phantom", async ({ userId }) => {
  for (const user of game.users) {
    const cards = stack("hand", user.id)?.cards.contents;
    if (user.id === userId || !cards?.length) continue;
    await discardCard({ userId: user.id, cardId: cards[Math.floor(Math.random() * cards.length)].id });
  }
});

const gain = gmAction("gain", async ({ leagueId, resource, n }) => {
  const league = game.actors.get(leagueId);
  await league?.update({ [`system.resources.${resource}`]: league.system.resources[resource] + n });
});

const targets = () => [...game.user.targets].map(t => t.actor).filter(Boolean);

/** Use an activated ability, perk, associate or asset. `source` is {item, key, def}. */
export async function useSource(actor, source, hooks) {
  const { use } = source.def, name = source.item.type === "asset" && source.key !== source.item.system.key
    ? L(`Catalog.${source.key}.name`) : source.item.name;
  if (isUsed(source, use.per === "scenario" ? "scenario" : "turn")) return ui.notifications.warn(L("used"));
  const userId = game.user.id;
  let card = null;
  if (use.discard || use.hand) {
    const input = await prompt(name, discardSelect());
    if (!input) return;
    if (!input.discard) return ui.notifications.warn(L("needDiscard"));
    card = input.discard;
  }
  if (["shock", "opposed", "burst"].includes(use.kind) && !targets().length)
    return ui.notifications.warn(L(use.kind === "burst" ? "burstTargets" : "noTarget"));
  if (["action", "fullAction"].includes(use.per) && !await allowed(actor, "action")) return;
  if (card) await discardCard({ userId, cardId: card });
  await markUsed(source);
  await say(actor, `<b>${L("uses", { name: esc(actor.name), item: esc(name) })}</b><br>${L(`Catalog.${source.key}.text`)}`);

  switch (use.kind) {
    case "draw": case "cycle": return drawCards({ userId, n: 1 });
    case "recover": return hooks.recover(actor);
    case "revive": return hooks.revive(actor);
    case "roll": return hooks.rollSkill(actor, use.skill);
    case "shock": for (const t of targets()) await hooks.healthCheck(t, 1); return;
    case "burst": return hooks.burst(targets());
    case "phantom": return phantom({ userId });
    case "autopass": return say(actor, L("autopass"));
    case "concentrate": {
      const options = SKILLS.map(s => `<option value="${s}">${L(s)}</option>`).join("");
      const input = await prompt(name, `<select name="skill">${options}</select>`);
      if (input) await actor.setFlag(ID, "concentrate", { ...stamp(), skill: input.skill });
      return;
    }
    case "opposed": {
      const mine = await roll(actor, use.skill);
      for (const t of targets()) {
        const theirs = await roll(t, use.skill);
        await say(actor, `${esc(actor.name)} ${mine.n} : ${theirs.n} ${esc(t.name)}<br>${mine.n > theirs.n ? L("winner", { name: esc(actor.name) }) : L("tie")}`,
          [mine.roll, theirs.roll].filter(Boolean));
      }
      return;
    }
    case "gadget": {
      const c = await drawChallenge();
      if (!c) return;
      return say(actor, `${L("xvalue", { n: c.number })} (${esc(c.name)})${c.icon === "alarm" ? `<br><b>${L("mishap")}</b>` : ""}`);
    }
    case "setup": {
      const league = actor.type === "league" ? actor : actor.league;
      let n = use.amount ?? 1, rolled = null;
      if (use.die) { rolled = await new Roll("1d6cs>=4").evaluate(); n = rolled.total; }
      if (use.skill) {
        const leader = league?.system.members.map(u => fromUuidSync(u)).find(m => m?.system.rank === "leader" || m?.system.rank === "epic");
        if (!leader) return ui.notifications.warn(L("warnLeader"));
        const r = await roll(leader, use.skill); n = r.n; rolled = r.roll;
      }
      if (league && n) await gain({ leagueId: league.id, resource: use.gain, n });
      return say(actor, L("gain", { n, what: L(use.gain) }), rolled ? [rolled] : []);
    }
  }
}

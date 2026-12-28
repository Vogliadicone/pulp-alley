import { ID, L, SKILLS, DICE, RANKS, RESOURCES } from "./config.mjs";
import { CATALOG } from "./catalog.mjs";
import { stack, setupDecks, drawCards, discardCard } from "./cards.mjs";
import { rollSkill, attack, challenge, postCard, addReward, spot, burst, revive, recover, healthCheck, attemptPoint, transferPoint, shootBrawl } from "./chat.mjs";
import { sources, useSource } from "./abilities.mjs";
import { heldBy, dropPoint } from "./plot.mjs";
import { newScenario, wrapUp } from "./scenario.mjs";
import { setDirector } from "./combat.mjs";
import { recruit } from "./recruit.mjs";

const { HandlebarsApplicationMixin, ApplicationV2 } = foundry.applications.api;
const { ActorSheetV2, ItemSheetV2 } = foundry.applications.sheets;
const template = name => ({ body: { template: `systems/${ID}/templates/${name}.hbs`, scrollable: [""] } });
const choices = keys => Object.fromEntries(keys.map(k => [k, L(k)]));
const catalogName = k => L(`Catalog.${k}.name`);
const itemView = i => ({ id: i.id, name: i.name, type: L(i.type), level: i.system.level,
  text: i.type === "reward" ? `${i.system.scenario} / ${i.system.league}`
    : i.system.key ? L(`Catalog.${i.system.key}.text`) : i.system.description });
const grouped = (type, groups) => groups.map(group => ({ label: L(`${group}_g`), entries: Object.keys(CATALOG[type])
  .filter(k => CATALOG[type][k].group === group)
  .map(k => ({ value: `${type}:${k}`, label: `${catalogName(k)} (${CATALOG[type][k].cost})` })) }));
const hooks = { rollSkill, healthCheck, burst, revive, recover };
const usable = actor => (actor.type === "league"
  ? actor.items.filter(i => CATALOG[i.type]?.[i.system.key]).map(i => ({ item: i, key: i.system.key, def: CATALOG[i.type][i.system.key] }))
  : sources(actor)).filter(s => s.def.use);

const options = types => types.map(type => ({ label: L(type), entries: Object.keys(CATALOG[type])
  .map(key => ({ value: `${type}:${key}`, label: `${catalogName(key)} (${CATALOG[type][key].epic ? L("epic") : CATALOG[type][key].level})` }))
  .sort((a, b) => a.label.localeCompare(b.label)) }));

async function addItem(actor, value) {
  const [type, key] = value.split(":");
  if (!key) return actor.createEmbeddedDocuments("Item", [{ type, name: L(type) }]);
  if (actor.items.some(i => i.system.key === key)) return;
  const def = CATALOG[type][key];
  let grant = "";
  if (def.choose) {
    const list = def.choose.map(k => `<option value="${k}">${catalogName(k)}</option>`).join("");
    grant = await foundry.applications.api.DialogV2.prompt({ window: { title: L("chooseGrant") }, content: `<select name="g">${list}</select>`,
      rejectClose: false, ok: { callback: (e, b) => b.form.elements.g.value } });
    if (!grant) return;
  }
  return actor.createEmbeddedDocuments("Item", [{ type, name: catalogName(key), system: { key, grant, level: def.level ?? 1 } }]);
}

class BaseSheet extends HandlebarsApplicationMixin(ActorSheetV2) {
  static DEFAULT_OPTIONS = {
    classes: ["pulp-alley"], position: { width: 560, height: 700 }, window: { resizable: true }, form: { submitOnChange: true },
    actions: {
      useItem(e, t) {
        const source = usable(this.actor).find(s => s.item.id === t.closest("[data-id]").dataset.id && s.key === t.dataset.key);
        if (source) return useSource(this.actor, source, hooks);
      },
      editItem(e, t) { this.actor.items.get(t.closest("[data-id]").dataset.id)?.sheet.render(true); },
      deleteItem(e, t) { return this.actor.items.get(t.closest("[data-id]").dataset.id)?.delete(); }
    }
  };
  _onRender(context, opts) {
    super._onRender(context, opts);
    this.element.querySelector("select.pa-add")?.addEventListener("change", e => {
      e.stopPropagation();
      if (e.target.value) addItem(this.actor, e.target.value);
    });
  }
}

/** Leave the table (the GM's client then drops plot points; a retreating Director hands over to a random opponent. */
async function retreat(actor) {
  if (!await foundry.applications.api.DialogV2.confirm({ content: `<p>${L("confirmRetreat")}</p>` })) return;
  const combat = game.combat, mine = actor.playerId;
  const others = [...new Set(combat?.combatants.filter(c => c.actor && c.actor.playerId !== mine).map(c => c.actor.playerId) ?? [])];
  if (combat?.getFlag(ID, "director") === mine && others.length) await setDirector({ userId: others[Math.floor(Math.random() * others.length)] });
  await actor.update({ "system.knockedOut": true });
}

export class CharacterSheet extends BaseSheet {
  static PARTS = template("character");
  static DEFAULT_OPTIONS = { actions: {
    roll(e, t) { return rollSkill(this.actor, t.dataset.skill); },
    attack() { return attack(this.actor); },
    peril() { return challenge("peril"); },
    plot() { return challenge("plot"); },
    attempt() { return attemptPoint(this.actor); },
    shootBrawl() { return shootBrawl(this.actor); },
    transfer(e, t) { return transferPoint(this.actor, t.dataset.plot); },
    dropPoint(e, t) { return dropPoint({ plotId: t.dataset.plot }); },
    retreat() { return retreat(this.actor); },
    applyRank() { return this.actor.applyRank(); },
    spot() { return spot(this.actor); },
    hide() { return this.actor.update({ "system.hidden": !this.actor.system.hidden }); }
  } };

  async _prepareContext() {
    const actor = this.actor, sys = actor.system;
    return { actor, system: sys, editable: this.isEditable, gang: sys.rank === "gang",
      ranks: choices(Object.keys(RANKS)),
      conditions: [...SKILLS, "action", "movement", "recovery"].map(key => ({ key, label: L(key), on: sys.impaired[key] })),
      held: heldBy(actor).map(p => ({ id: p.id, name: p.name, text: p.system.reward.scenario })),
      healthDice: { 0: L("down"), ...Object.fromEntries(DICE.map(d => [d, `d${d}`])) },
      dieTypes: { 0: "–", ...Object.fromEntries(DICE.map(d => [d, `d${d}`])) },
      skills: SKILLS.map(key => {
        const p = actor.skillPool(key);
        return { key, label: L(key), ...sys.skills[key], effective: p.die && p.dice ? `${p.dice}d${p.die}` : "–" };
      }),
      items: actor.items.map(itemView), uses: usable(actor).map(s => ({ id: s.item.id, key: s.key, name: catalogName(s.key) })),
      catalog: [...options(["ability"]), ...grouped("asset", ["gear", "gadget", "gift"]), { label: L("custom"), entries: ["ability", "asset", "reward"].map(t => ({ value: t, label: L(t) })) }] };
  }

  async _onDropDocument(event, document) {
    if (document.documentName === "Card") {
      if (document.type === "reward" && this.actor.isOwner) return addReward(this.actor, { name: document.name, ...document.system.toObject() });
      return null;
    }
    return super._onDropDocument(event, document);
  }
}

export class LeagueSheet extends BaseSheet {
  _onRender(context, opts) {
    super._onRender(context, opts);
    this.element.querySelector("select.pa-recruit")?.addEventListener("change", e => {
      e.stopPropagation();
      const key = e.target.value.split(":")[1];
      if (key) recruit({ leagueId: this.actor.id, key, userId: game.user.id });
    });
  }
  static PARTS = template("league");
  static DEFAULT_OPTIONS = { actions: {
    openMember(e, t) { fromUuidSync(t.closest("[data-uuid]").dataset.uuid)?.sheet.render(true); },
    removeMember(e, t) {
      const uuid = t.closest("[data-uuid]").dataset.uuid;
      return this.actor.update({ "system.members": this.actor.system.members.filter(u => u !== uuid) });
    }
  } };

  async _prepareContext() {
    const actor = this.actor, sys = actor.system;
    const members = sys.members.map(uuid => fromUuidSync(uuid)).filter(Boolean);
    const perk = key => actor.items.some(i => i.system.key === key);
    const roster = members.filter(m => !m.system.temporary);
    const ranks = roster.map(m => m.system.rank === "epic" ? "leader" : m.system.rank);
    let used = roster.reduce((n, m) => n + (m.has("mob") ? 1 : RANKS[m.system.rank].slots), 0);
    used += actor.items.filter(i => i.type === "perk").reduce((n, i) => n + (CATALOG.perk[i.system.key]?.level ?? 0), 0);
    used += actor.items.filter(i => i.type === "associate").length;
    used += roster.filter(m => m.system.rank === "epic").reduce((n, m) => n + Math.max(0, m.items.filter(i => i.type === "ability").length - 3), 0);
    const commander = members.some(m => m.has("commander"));
    const max = 10 + (commander ? 4 : 0) + (perk("mastermind") ? 6 : 0) + (sys.resources.reputation >= 25 ? 1 : 0) + (sys.resources.reputation >= 100 ? 1 : 0);
    const warnings = [];
    if (!perk("mastermind") && !perk("leagueoflegends") && ranks.filter(r => r === "leader").length !== 1) warnings.push(L("warnLeader"));
    if (used > max) warnings.push(L("warnSlots"));
    if (ranks.filter(r => r === "sidekick").length > 1 && !perk("companyofheroes") && !perk("leagueoflegends")) warnings.push(L("warnSidekick"));
    for (const m of roster) {
      const r = RANKS[m.system.rank], abilities = m.items.filter(i => i.type === "ability");
      if (abilities.length > r.abilities + (perk("companions") && m.system.rank === "ally" ? 1 : 0)
        + (perk("duo") && m.system.rank === "sidekick" ? 1 : 0)
        + (m.system.rank === "epic" ? 5 : 0)
        + abilities.filter(i => actor.items.some(p => CATALOG.perk[p.system.key]?.allows === i.system.key)).length || abilities.some(i => i.system.level > r.level))
        warnings.push(L("warnAbility", { name: m.name }));
    }
    for (const m of roster) {
      const epics = m.items.filter(i => i.type === "ability" && CATALOG.ability[i.system.key]?.epic).length;
      if (m.system.rank === "epic" ? (epics !== 1 && !m.has("creeper")) || roster.length > 1 : epics > 0) warnings.push(L("warnEpic", { name: m.name }));
    }
    return { actor, system: sys, editable: this.isEditable, used, max, warnings,
      members: members.map(m => ({ uuid: m.uuid, name: m.name, rank: L(m.system.rank) })),
      resources: RESOURCES.map(key => ({ key, label: L(key), value: sys.resources[key] })),
      items: actor.items.map(itemView), uses: usable(actor).map(s => ({ id: s.item.id, key: s.key, name: catalogName(s.key) })),
      reputation: [10,15,20,25,30,35,40,45,50,55,60,65,70,75,80,85,90,95,100,125,150,175]
        .filter(n => sys.resources.reputation >= n).map(n => ({ n, text: L(`rep${n}`) })),
      recruits: grouped("backup", ["backup", "minion"]),
      catalog: [...options(["perk", "associate"]), ...grouped("asset", ["contacts", "cult"])] };
  }

  async _onDropDocument(event, document) {
    if (document.documentName === "Actor") {
      if (document.type !== "character" || !this.actor.isOwner) return null;
      return this.actor.update({ "system.members": [...new Set([...this.actor.system.members, document.uuid])] });
    }
    return super._onDropDocument(event, document);
  }
}

export class PlotSheet extends HandlebarsApplicationMixin(ActorSheetV2) {
  static PARTS = template("plotpoint");
  static DEFAULT_OPTIONS = { classes: ["pulp-alley"], position: { width: 380, height: "auto" }, form: { submitOnChange: true } };
  async _prepareContext() {
    const sys = this.actor.system;
    return { actor: this.actor, system: sys, editable: this.isEditable, holder: fromUuidSync(sys.holder)?.name ?? "–" };
  }
}

export class ItemSheet extends HandlebarsApplicationMixin(ItemSheetV2) {
  static PARTS = template("item");
  static DEFAULT_OPTIONS = { classes: ["pulp-alley"], position: { width: 420, height: "auto" }, form: { submitOnChange: true } };
  async _prepareContext() {
    return { item: this.item, system: this.item.system, editable: this.isEditable, reward: this.item.type === "reward",
      text: this.item.system.key ? L(`Catalog.${this.item.system.key}.text`) : null };
  }
}

export class CardTable extends HandlebarsApplicationMixin(ApplicationV2) {
  static DEFAULT_OPTIONS = {
    id: "pa-card-table", classes: ["pulp-alley"], position: { width: 420, height: 560 },
    window: { title: "PA.cards", resizable: true },
    actions: {
      async play(e, t) {
        const data = await discardCard({ userId: game.user.id, cardId: t.closest("[data-id]").dataset.id });
        if (data) await postCard(game.user.name, data);
      },
      discard(e, t) { return discardCard({ userId: game.user.id, cardId: t.closest("[data-id]").dataset.id }); },
      scenario() { return newScenario(); },
      wrapUp() { return wrapUp(); },
      draw() { return drawCards({ userId: game.user.id, n: 1 }); },
      peril() { return challenge("peril"); },
      async sample() {
        if (!await CardTable.confirm()) return;
        const data = await foundry.utils.fetchJsonWithTimeout(`systems/${ID}/data/sample-cards.json`);
        await setupDecks(data); this.render();
      },
      import() {
        const input = document.createElement("input");
        input.type = "file"; input.accept = ".json";
        input.addEventListener("change", async () => {
          try {
            const data = JSON.parse(await input.files[0].text());
            if (await CardTable.confirm()) await setupDecks(data);
          } catch (err) { ui.notifications.error(err.message); }
          this.render();
        });
        input.click();
      }
    }
  };
  static PARTS = template("table");
  static instance;
  static open() { return (this.instance ??= new this()).render({ force: true }); }
  static refresh() { if (this.instance?.rendered) this.instance.render(); }
  static confirm() {
    return stack("fortune") ? foundry.applications.api.DialogV2.confirm({ content: `<p>${L("resetCards")}</p>` }) : true;
  }
  async _prepareContext() {
    const hand = stack("hand", game.user.id), deck = stack("fortune");
    return { gm: game.user.isGM, ready: !!deck, left: L("deckLeft", { n: deck?.availableCards.length ?? 0 }),
      cards: hand?.cards.map(c => ({ id: c.id, name: c.name, ...c.system.toObject() })) ?? [] };
  }
}

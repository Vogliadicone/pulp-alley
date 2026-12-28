import { ID, SKILLS, RANKS } from "./config.mjs";
import { CATALOG } from "./catalog.mjs";
import { pool, shiftDie } from "./rules.mjs";

export class PulpActor extends Actor {
  async _preCreate(data, options, user) {
    // League perks and plot points need tokens that stay linked to their actor.
    if (this.type === "character") this.updateSource({ "prototypeToken.actorLink": true });
    return super._preCreate(data, options, user);
  }

  get abilityKeys() {
    return [...new Set([...this.items.filter(i => i.type === "ability").map(i => i.system.key),
      ...this.items.filter(i => i.type === "asset").flatMap(i => [...(CATALOG.asset[i.system.key]?.grants ?? []), i.system.grant])
    ].filter(Boolean))];
  }
  has(...keys) { return this.abilityKeys.some(k => keys.includes(k)); }
  get automation() {
    return [...this.abilityKeys.map(k => CATALOG.ability[k]),
      ...this.items.filter(i => i.type === "asset").map(i => CATALOG.asset[i.system.key])].filter(Boolean);
  }

  /** Health dice types after abilities such as Big. */
  get healthDice() {
    const step = this.automation.reduce((n, a) => n + (a.healthShift ?? 0), 0);
    const { start, current } = this.system.health;
    return { start: shiftDie(start, step), current: shiftDie(current, step) };
  }

  skillPool(skill) {
    const sys = this.system, mods = this.automation;
    if (sys.rank === "gang") {
      const scales = ["brawl", "shoot", "might"].includes(skill) && !this.has("mob");
      return { dice: scales ? Math.ceil(sys.models / 2) : 1, die: mods.some(m => m.skills?.[skill]?.noDice) ? 0 : 6 };
    }
    const noCap = mods.some(m => m.noCap?.includes(skill));
    const extra = mods.map(m => m.skills?.[skill]).filter(Boolean);
    const focus = this.getFlag?.("pulp-alley", "concentrate");
    if (focus?.skill === skill && focus.combat === game.combat?.id && focus.round === game.combat?.round) extra.push({ dice: 2 });
    return pool(sys.skills[skill], extra, noCap ? null : this.healthDice);
  }

  get isDown() { return this.system.knockedOut || (this.system.rank !== "gang" && this.system.health?.current === 0); }

  applyRank() {
    const r = RANKS[this.system.rank];
    const skills = Object.fromEntries(SKILLS.map((s, i) => [s, { dice: r.dice[i], die: r.types[i], hindered: false }]));
    return this.update({ system: { skills, health: { start: r.health, current: r.health }, knockedOut: false, models: this.has("sixthman") ? 6 : 5 } });
  }

  get league() { return game.actors.find(a => a.type === "league" && a.system.members.includes(this.uuid)); }
  get playerId() {
    return (game.users.find(u => !u.isGM && this.testUserPermission(u, "OWNER")) ?? game.users.activeGM ?? game.user).id;
  }
}

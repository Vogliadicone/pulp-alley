import { ID, L, SKILLS } from "./config.mjs";
import { CATALOG } from "./catalog.mjs";
import { gmAction } from "./socket.mjs";

/** Create a temporary backup or minion and add it to a league. */
export const recruit = gmAction("recruit", async ({ leagueId, key, userId }) => {
  const unit = CATALOG.backup[key], league = game.actors.get(leagueId);
  if (!unit || !league) return;
  const skills = Object.fromEntries(SKILLS.map(s => {
    const [dice, die] = unit.skills[s] ?? [1, 6];
    return [s, { dice, die }];
  }));
  const actor = await Actor.create({
    name: L(`Catalog.${key}.name`), type: "character", ownership: { default: 0, [userId]: 3 },
    system: { rank: unit.rank, temporary: true, skills, health: { start: unit.health, current: unit.health } },
    items: unit.abilities.map(k => ({ type: "ability", name: L(`Catalog.${k}.name`), system: { key: k, level: CATALOG.ability[k].level } }))
  });
  await league.update({ "system.members": [...league.system.members, actor.uuid] });
});

export const ID = "pulp-alley";
export const SKILLS = ["brawl", "shoot", "dodge", "might", "finesse", "cunning"];
export const DICE = [6, 8, 10, 12];
export const RANKS = {
  epic:     { level: 4, slots: 5, health: 10, dice: [3,3,3,3,2,2], types: [10,10,10,10,8,8], abilities: 3 },
  leader:   { level: 4, slots: 0, health: 10, dice: [3,3,3,3,2,2], types: [10,10,10,10,8,8], abilities: 3 },
  sidekick: { level: 3, slots: 3, health: 8,  dice: [3,3,3,2,2,2], types: [8,8,8,6,6,6], abilities: 2 },
  ally:     { level: 2, slots: 2, health: 6,  dice: [2,2,1,1,1,1], types: [6,6,6,6,6,6], abilities: 1 },
  follower: { level: 1, slots: 1, health: 6,  dice: [1,1,1,1,1,1], types: [6,6,6,6,6,6], abilities: 1 },
  gang:     { level: 2, slots: 2, health: 6,  dice: [1,1,1,1,1,1], types: [6,6,6,6,6,6], abilities: 1 }
};
export const RESOURCES = ["tips", "contacts", "backup", "gear", "reputation", "xp"];
export const BASE_TURNS = 6;
export const L = (key, data) => data ? game.i18n.format(`PA.${key}`, data) : game.i18n.localize(`PA.${key}`);

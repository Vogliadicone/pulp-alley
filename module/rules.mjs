// Pure rules logic without Foundry dependencies (testable with node).
export const shiftDie = (die, steps) => {
  if (!die) return 0;
  const value = Math.min(12, die + steps * 2);
  return value < 6 ? 0 : value;
};

/** Effective dice pool for one skill. mods: [{dice, shift, noDice}] */
export function pool(base, mods = [], health = null) {
  let dice = base.dice, shift = 0, noDice = !base.die;
  for (const m of mods) { dice += m.dice ?? 0; shift += m.shift ?? 0; noDice ||= !!m.noDice; }
  let die = noDice ? 0 : shiftDie(base.die, shift);
  if (health) die = health.current < health.start ? Math.min(die, health.current) : die;
  return { dice: Math.max(0, dice), die: dice > 0 ? die : 0 };
}

/** Largest number of enemy successes that can be cancelled (equal or higher value, one for one). */
export function maxBlock(mine, theirs) {
  const own = [...mine].filter(v => v >= 4).sort((a, b) => a - b);
  const enemy = [...theirs].filter(v => v >= 4).sort((a, b) => a - b);
  let i = 0;
  for (const value of own) if (i < enemy.length && value >= enemy[i]) i++;
  return i;
}

export const successes = results => results.filter(v => v >= 4).length;

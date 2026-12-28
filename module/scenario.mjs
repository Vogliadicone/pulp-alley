import { L, RESOURCES } from "./config.mjs";
import { points, setupPoints } from "./plot.mjs";
import { stack, discardCard } from "./cards.mjs";

const esc = s => foundry.utils.escapeHTML(String(s ?? ""));
const confirm = key => foundry.applications.api.DialogV2.confirm({ content: `<p>${L(key)}</p>` });

export async function newScenario() {
  if (!stack("fortune")) return ui.notifications.warn(L("noCards"));
  if (!await confirm("confirmScenario")) return;
  for (const user of game.users) for (const c of [...(stack("hand", user.id)?.cards ?? [])]) await discardCard({ userId: user.id, cardId: c.id });
  await stack("rewardPile").recall({ chatNotification: false });
  await stack("reward").shuffle({ chatNotification: false });
  await setupPoints();
  const rolls = [], lines = [];
  for (const league of game.actors.filter(a => a.type === "league")) {
    const roll = await new Roll("1d10").evaluate();
    rolls.push(roll);
    lines.push(`<b>${esc(league.name)}</b> (${roll.total}): ${L(`event${roll.total}`)}`);
  }
  await ChatMessage.create({ rolls, content: `<h4>${L("randomEvents")}</h4><p>${lines.join("<br>")}</p>` });
}

/** Scoring, reputation, league rewards and recovery after the last turn. */
export async function wrapUp() {
  if (!await confirm("confirmWrapUp")) return;
  const leagues = game.actors.filter(a => a.type === "league"), lines = [];
  for (const league of leagues) {
    const members = league.system.members.map(u => fromUuidSync(u)).filter(Boolean);
    const held = points().filter(p => members.some(m => m.uuid === p.system.holder));
    const score = held.reduce((n, p) => n + (p.system.major ? 3 : 1), 0);
    const update = Object.fromEntries(RESOURCES.map(k => [k, league.system.resources[k]]));
    update.reputation += score;
    const rewards = [];
    for (const p of held) {
      const text = p.system.reward.league;
      rewards.push(text);
      for (const [, n, what] of text.matchAll(/\+(\d+)\s*(xp|tips|gear|contacts|backup)/gi)) update[what.toLowerCase()] += Number(n);
    }
    const temporary = members.filter(m => m.system.temporary);
    await league.update({ "system.resources": update, "system.members": league.system.members.filter(u => !temporary.some(t => t.uuid === u)) });
    for (const m of members) {
      if (m.system.temporary) { await m.delete(); continue; }
      await m.update({ system: { health: { current: m.system.health.start }, knockedOut: false, hidden: false, exhausted: false, models: m.has("sixthman") ? 6 : 5 } });
    }
    lines.push({ score, text: `<b>${esc(league.name)}</b>: ${L("victory", { n: score })}${rewards.length ? `<br>${esc(rewards.join(", "))}` : ""}` });
  }
  const best = Math.max(0, ...lines.map(l => l.score));
  lines.sort((a, b) => b.score - a.score);
  for (const user of game.users) for (const c of [...(stack("hand", user.id)?.cards ?? [])]) await discardCard({ userId: user.id, cardId: c.id });
  for (const p of points()) await p.update({ "system.holder": "" });
  await ChatMessage.create({ content: `<h4>${L("wrapUp")}</h4><p>${lines.map(l => l.text + (l.score === best ? ` (${L("first")})` : "")).join("<br>")}</p>` });
}

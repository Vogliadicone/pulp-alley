import { ID, L } from "./config.mjs";
import { stack, discardCard } from "./cards.mjs";

/** Conditions from the sheet plus those caused by abilities. */
export const impaired = (actor, what) =>
  !!actor.system.impaired?.[what] || actor.automation.some(a => a.impair === what);

/** Ask for a card to discard. Resolves true once one has been discarded. */
export async function payCard(reason) {
  const cards = stack("hand", game.user.id)?.cards.contents ?? [];
  if (!cards.length) { ui.notifications.warn(L("needDiscard")); return false; }
  const options = cards.map(c => `<option value="${c.id}">${foundry.utils.escapeHTML(c.name)}</option>`).join("");
  const id = await foundry.applications.api.DialogV2.prompt({
    window: { title: reason }, content: `<p>${reason}</p><select name="id">${options}</select>`, rejectClose: false,
    ok: { label: L("discard"), callback: (e, b) => b.form.elements.id.value }
  });
  if (!id) return false;
  await discardCard({ userId: game.user.id, cardId: id });
  return true;
}

/** True if the character may go ahead, paying a card when impaired. */
export const allowed = async (actor, what) =>
  !impaired(actor, what) || payCard(`${actor.name}: ${L("impaired")} (${L(what)})`);

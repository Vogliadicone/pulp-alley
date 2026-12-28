import { ID, L } from "./config.mjs";
import { gmAction } from "./socket.mjs";

export const stack = (role, user = null) =>
  game.cards.find(c => c.getFlag(ID, "role") === role && (!user || c.getFlag(ID, "user") === user));

const createStack = (type, name, role, extra = {}) =>
  Cards.create({ type, name, flags: { [ID]: { role, ...extra.flags } }, ownership: extra.ownership ?? { default: 0 }, cards: extra.cards ?? [] });

async function hand(userId) {
  return stack("hand", userId) ?? createStack("hand", `${L("hand")}: ${game.users.get(userId).name}`, "hand",
    { flags: { user: userId }, ownership: { default: 0, [userId]: 3 } });
}

const fortune = c => ({ type: "fortune", name: c.name, face: 0, faces: [{ name: c.name, text: c.effect }],
  system: { timing: c.timing ?? "", effect: c.effect ?? "", skills: c.skills ?? [], number: c.number ?? 1,
    limit: c.limit ?? 1, cardId: c.cardId ?? "", icon: c.icon ?? "" } });
const reward = c => ({ type: "reward", name: c.name, face: 0, faces: [{ name: c.name, text: c.scenario }],
  system: { scenario: c.scenario ?? "", league: c.league ?? "", spoiler: !!c.spoiler } });
const expand = (list, fn) => list.flatMap(c => Array.from({ length: c.count ?? 1 }, () => fn(c)));

export async function setupDecks(data) {
  if (!data?.fortune?.length || !data?.rewards?.length) throw new Error("Card file needs 'fortune' and 'rewards' lists.");
  for (const c of game.cards.filter(c => c.getFlag(ID, "role"))) await c.delete();
  const deck = await createStack("deck", "Fortune", "fortune", { cards: expand(data.fortune, fortune) });
  await deck.shuffle({ chatNotification: false });
  const rewards = await createStack("deck", "Rewards", "reward", { cards: expand(data.rewards, reward) });
  await rewards.shuffle({ chatNotification: false });
  await createStack("pile", "Fortune discard", "discard", { ownership: { default: 2 } });
  await createStack("pile", "Claimed rewards", "rewardPile", { ownership: { default: 2 } });
  for (const u of game.users) await hand(u.id);
}

async function takeTop(deckRole, target) {
  const deck = stack(deckRole);
  if (!deck) return void ui.notifications.warn(L("noCards"));
  if (!deck.availableCards.length && deckRole === "fortune") {
    await stack("discard").recall({ chatNotification: false });
    await deck.shuffle({ chatNotification: false });
  }
  if (!deck.availableCards.length) return;
  const [card] = await target.draw(deck, 1, { how: CONST.CARD_DRAW_MODES.FIRST, chatNotification: false });
  return card;
}

// Draws are serialised so that two requests never take the same card.
let queue = Promise.resolve();
const serial = fn => (queue = queue.then(fn, fn));

export const drawCards = gmAction("draw", ({ userId, n = 1 }) => serial(async () => {
  const target = await hand(userId);
  for (let i = 0; i < n; i++) await takeTop("fortune", target);
  return true;
}));

export const discardCard = gmAction("discard", ({ userId, cardId }) => serial(async () => {
  const from = stack("hand", userId), card = from?.cards.get(cardId);
  if (!card) return null;
  const data = { name: card.name, timing: card.system.timing, effect: card.system.effect };
  await from.pass(stack("discard"), [cardId], { chatNotification: false });
  return data;
}));

export const drawChallenge = gmAction("challenge", () => serial(async () => {
  const card = await takeTop("fortune", stack("discard"));
  return card ? { name: card.name, number: card.system.number, skills: [...card.system.skills], icon: card.system.icon } : null;
}));

export const drawReward = gmAction("reward", () => serial(async () => {
  const card = await takeTop("reward", stack("rewardPile"));
  return card ? { name: card.name, uuid: card.uuid, ...card.system.toObject() } : null;
}));

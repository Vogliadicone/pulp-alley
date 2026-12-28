import { ID, L } from "./config.mjs";
import * as data from "./data.mjs";
import { PulpActor } from "./actor.mjs";
import { PulpCombat, renderTracker } from "./combat.mjs";
import { renderMessage, rollSkill, attack, challenge } from "./chat.mjs";
import { CharacterSheet, LeagueSheet, ItemSheet, PlotSheet, CardTable } from "./apps.mjs";
import { dropAll } from "./plot.mjs";

Hooks.once("init", () => {
  foundry.applications.handlebars.loadTemplates([`systems/${ID}/templates/items.hbs`]);
  CONFIG.Actor.documentClass = PulpActor;
  CONFIG.Combat.documentClass = PulpCombat;
  Object.assign(CONFIG.Actor.dataModels, { character: data.CharacterData, league: data.LeagueData, plotpoint: data.PlotData });
  Object.assign(CONFIG.Item.dataModels, { ability: data.ItemData, perk: data.ItemData, associate: data.ItemData, asset: data.ItemData, reward: data.RewardData });
  Object.assign(CONFIG.Card.dataModels, { fortune: data.FortuneCardData, reward: data.RewardCardData });

  const { DocumentSheetConfig } = foundry.applications.apps;
  DocumentSheetConfig.registerSheet(Actor, ID, CharacterSheet, { types: ["character"], makeDefault: true });
  DocumentSheetConfig.registerSheet(Actor, ID, LeagueSheet, { types: ["league"], makeDefault: true });
  DocumentSheetConfig.registerSheet(Actor, ID, PlotSheet, { types: ["plotpoint"], makeDefault: true });
  DocumentSheetConfig.registerSheet(Item, ID, ItemSheet, { makeDefault: true });
  game.pulpAlley = { CardTable, rollSkill, attack, challenge };
});

Hooks.on("renderCombatTracker", renderTracker);
Hooks.on("renderChatMessageHTML", renderMessage);
for (const hook of ["createCard", "updateCard", "deleteCard", "createCards", "deleteCards"]) Hooks.on(hook, () => CardTable.refresh());

Hooks.on("getSceneControlButtons", controls => {
  const tools = controls.tokens?.tools;
  if (tools) tools.paCards = { name: "paCards", title: "PA.cards", icon: "fa-solid fa-cards", button: true,
    order: Object.keys(tools).length, onChange: () => CardTable.open() };
});

// Down figures drop their plot points; exhausted ones are knocked out.
let dropping = Promise.resolve();
Hooks.on("updateActor", actor => {
  if (!game.users.activeGM?.isSelf || actor.type !== "character" || !actor.isDown) return;
  dropping = dropping.then(async () => {
    await dropAll(actor);
    if (actor.system.exhausted && !actor.system.knockedOut) await actor.update({ "system.knockedOut": true });
  }).catch(err => console.error(err));
});

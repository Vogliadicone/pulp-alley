import { ID, L } from "./config.mjs";

/** Register an action that runs on the active GM's client. */
export function gmAction(name, handler) {
  CONFIG.queries[`${ID}.${name}`] = handler;
  return async (data = {}) => {
    const gm = game.users.activeGM;
    if (!gm) return void ui.notifications.warn(L("needGM"));
    return gm.isSelf ? handler(data) : gm.query(`${ID}.${name}`, data, { timeout: 15000 });
  };
}

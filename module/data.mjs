import { SKILLS } from "./config.mjs";
const f = foundry.data.fields;
const int = (initial = 0, extra = {}) => new f.NumberField({ required: true, integer: true, initial, ...extra });
const str = (initial = "") => new f.StringField({ required: true, blank: true, initial });
const bool = () => new f.BooleanField({ initial: false });
const Model = schema => class extends foundry.abstract.TypeDataModel { static defineSchema() { return schema(); } };

export const CharacterData = Model(() => ({
  rank: str("follower"),
  skills: new f.SchemaField(Object.fromEntries(SKILLS.map(s =>
    [s, new f.SchemaField({ dice: int(1, { min: 0 }), die: int(6), hindered: bool() })]))),
  health: new f.SchemaField({ start: int(6), current: int(6) }),   // current 0 = down
  knockedOut: bool(),
  hidden: bool(), temporary: bool(), exhausted: bool(),
  impaired: new f.SchemaField(Object.fromEntries([...SKILLS, "action", "movement", "recovery"].map(k => [k, bool()]))),
  models: int(5, { min: 0 }),                                      // gangs only
  notes: new f.HTMLField()
}));

export const LeagueData = Model(() => ({
  members: new f.ArrayField(new f.StringField()),
  resources: new f.SchemaField(Object.fromEntries(
    ["tips", "contacts", "backup", "gear", "reputation", "xp"].map(k => [k, int()]))),
  notes: new f.HTMLField()
}));

// "key" links an item to the catalogue; automation data is read from there.
export const ItemData = Model(() => ({ key: str(), level: int(1), description: str(), grant: str() }));
export const RewardData = Model(() => ({ scenario: str(), league: str(), spoiler: bool() }));

export const FortuneCardData = Model(() => ({
  timing: str(), effect: str(), number: int(1), limit: int(1), cardId: str(), icon: str(),
  skills: new f.ArrayField(new f.StringField())
}));
export const RewardCardData = Model(() => ({ scenario: str(), league: str(), spoiler: bool() }));

export const PlotData = Model(() => ({
  major: bool(), noDrop: bool(), holder: str(), moved: int(),
  carried: new f.SchemaField({ player: str(), n: int() }),
  challenge: new f.SchemaField({ name: str(), number: int(1), skills: new f.ArrayField(new f.StringField()) }),
  reward: new f.SchemaField({ name: str(), scenario: str(), league: str(), spoiler: bool() })
}));

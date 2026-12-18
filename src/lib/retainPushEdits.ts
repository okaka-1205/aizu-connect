import type { defaultPushPreferences } from "./webPushDevice";

type Preferences = typeof defaultPushPreferences;

export function retainPushEdits(base: Preferences, edited: Preferences, saved: Preferences) {
  const draft = {...saved};
  for (const key of Object.keys(base) as (keyof Preferences)[]) {
    if (edited[key] !== base[key]) draft[key] = edited[key];
  }
  return draft;
}

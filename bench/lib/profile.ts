import type z from "zod";

import { MODE_PROFILES } from "../../src/lib/mode_profiles";
import type { ModeId } from "../../src/lib/mode_rules";
import { profileSchema } from "../../src/routes/api/path-find/query";

/** MODE_PROFILES から profileSchema の対象だけを取り出して parse する */
export function parsedProfile(mode: ModeId): z.infer<typeof profileSchema> {
  const { name: _name, defaultParameters: _defaultParameters, ...input } = MODE_PROFILES[mode];
  return profileSchema.parse(input);
}

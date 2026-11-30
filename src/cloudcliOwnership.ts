import type { Project } from "./types";
import { CLOUDCLI_ENABLED } from "./featureFlags";

/** A saved scope is the cutover marker, not reachability or a path guess.
 * Fail closed while offline or when credentials need reassociation. */
export function isCloudCliManagedProject(project: Project | undefined): boolean {
  return CLOUDCLI_ENABLED && !!project?.cloudCliAssociation;
}

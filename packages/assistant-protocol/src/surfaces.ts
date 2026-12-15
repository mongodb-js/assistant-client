export const SURFACES = [
  "compass",
  "data-explorer",
  "docs",
  "dotcom",
  "university",
  "community",
  "cluster-builder",
  "atlas-home",
  "assistant-fullscreen",
] as const;

/** The backend maps these exactly to the origins for storage and tracing defaults. */
export type KnownSurface = (typeof SURFACES)[number];

/** Any other string is sent as is, so a new surface doesn't need an SDK release. */
export type Surface = KnownSurface | (string & NonNullable<unknown>);

/** Surfaces the backend recognizes by a fixed origin. */
export const SURFACE_ORIGINS: Readonly<Partial<Record<Surface, string>>> = {
  compass: "mongodb-compass",
  "data-explorer": "atlas-data-explorer",
  "cluster-builder": "atlas-cluster-builder",
};

/**
  Atlas paths carry project and org IDs, and the backend keys Atlas
  defaults on the bare origin, so these surfaces send only the origin.
 */
export const ORIGIN_ONLY_SURFACES: ReadonlySet<Surface> = new Set([
  "atlas-home",
]);

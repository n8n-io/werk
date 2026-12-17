/** Limits for an opt-in, read-only CLI review, shared by the thread and its children. */
export const REVIEW_PROFILE = {
  searchMatches: 30,
  readLines: 200,
  spill: {maxChars: 8_000, previewChars: 6_000},
};

export type ReviewProfile = typeof REVIEW_PROFILE;

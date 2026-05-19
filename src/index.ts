// Library entry — lets callers programmatically use the same surface the
// CLI uses. Not the agent-protocol SDK (that's `@grupr/sdk`); this is the
// user-side Code Review surface.
export { Client } from './client.js';
export { runReview } from './review.js';
export type {
  ClientOptions,
  CodeReviewCreateInput,
  CodeReviewRecord,
  PatchRecord,
} from './client.js';
export type { ReviewOptions } from './review.js';

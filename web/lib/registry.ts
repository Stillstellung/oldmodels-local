import models from '../../config/models.json';
import type { Model } from '../../packages/contracts/generated/model.js';

// Validated by npm run contracts:check. This is real catalog metadata, never fixture availability.
export const catalog = models as unknown as Model[];

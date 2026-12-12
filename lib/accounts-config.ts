import { localOwnerEnabled } from '../services/providers/self-hosted.mjs';

export const localSingleUser = localOwnerEnabled();

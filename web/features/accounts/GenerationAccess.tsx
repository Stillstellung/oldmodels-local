'use client';

import { createContext, useContext, type ReactNode } from 'react';

const GenerationAccess = createContext(true);
export const useGenerationAccess = () => useContext(GenerationAccess);
export function GenerationAccessProvider({ required, children }: { required: boolean; children: ReactNode }) {
  return <GenerationAccess.Provider value={!required}>{children}</GenerationAccess.Provider>;
}

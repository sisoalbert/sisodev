import { create } from 'zustand';

export type AISystem = {
  id: string;
  name: string;
};

type SystemsState = {
  systems: AISystem[];
  createSystem: (name: string) => AISystem;
};

export const useSystemsStore = create<SystemsState>((set) => ({
  systems: [],
  createSystem: (name) => {
    const system: AISystem = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      name,
    };

    set((state) => ({
      systems: [system, ...state.systems],
    }));

    return system;
  },
}));

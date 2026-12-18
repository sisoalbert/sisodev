import { useSyncExternalStore } from "react";

/** Tiny hash router: #/overview, #/users, #/users/<id>, #/activity, … */
function current(): string {
  return window.location.hash.replace(/^#/, "") || "/overview";
}

function subscribe(onChange: () => void) {
  window.addEventListener("hashchange", onChange);
  return () => window.removeEventListener("hashchange", onChange);
}

export function useRoute(): string {
  return useSyncExternalStore(subscribe, current);
}

export function navigate(path: string): void {
  window.location.hash = path;
  window.scrollTo(0, 0);
}

import type { Navigation, RouteId } from "../contracts";

const routes = new Set<RouteId>(["setup", "practice", "review", "library", "sharing"]);
const routeFromLocation = (): RouteId => {
  const candidate = window.location.hash.slice(1);
  return routes.has(candidate as RouteId) ? candidate as RouteId : "setup";
};

export function createNavigation(): Navigation {
  let route = routeFromLocation();
  const listeners = new Set<(route: RouteId) => void>();

  const notify = (): void => {
    route = routeFromLocation();
    listeners.forEach((listener) => listener(route));
  };

  window.addEventListener("popstate", notify);

  return {
    current: () => route,
    go(next, options) {
      const url = `${window.location.pathname}${window.location.search}#${next}`;
      if (options?.replace) window.history.replaceState({ route: next }, "", url);
      else {
        const active = document.activeElement;
        const focusKey = active instanceof HTMLElement
          ? (active.getAttribute("data-focus-key") ?? (active.setAttribute("data-focus-key", `focus-${route}`), `focus-${route}`))
          : null;
        window.history.replaceState({ route, returnFocusKey: focusKey }, "", `${window.location.pathname}${window.location.search}#${route}`);
        window.history.pushState({ route: next }, "", url);
      }
      route = next;
      listeners.forEach((listener) => listener(route));
    },
    back() {
      if (window.history.state?.route) window.history.back();
      else this.go("setup", { replace: true });
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

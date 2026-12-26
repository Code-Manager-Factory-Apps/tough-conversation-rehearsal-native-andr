import type { AppServices, RouteId, ViewCleanup, ViewMount, ViewRegistry } from "../contracts";
import { createNavigation } from "./router";

const routeLabels: Record<RouteId, string> = {
  setup: "Set up",
  practice: "Practice",
  review: "Review",
  library: "Library",
  sharing: "Share",
};

const disclosure = "You’re practising with a built-in simulation. It uses your scenario and persona settings. It isn’t a real person or live AI and can’t predict how someone will react.";

function makeElement<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  if (className) element.className = className;
  return element;
}

function fallbackView(route: RouteId): ViewMount {
  return ({ root, navigation }) => {
    const page = makeElement("section", "page-card");
    page.setAttribute("aria-labelledby", "page-title");
    const heading = makeElement("h1");
    heading.id = "page-title";
    const intro = makeElement("p", "page-intro");
    const content = makeElement("div", "page-content");
    heading.textContent = route === "setup" ? "What do you want to say?" : routeLabels[route];

    if (route === "setup") {
      intro.textContent = "Take a moment to shape the conversation before you step into it.";
      const note = makeElement("p", "simulation-note");
      note.textContent = disclosure;
      note.setAttribute("role", "note");
      const start = makeElement("button", "button button-primary");
      start.type = "button";
      start.setAttribute("data-focus-key", "setup-start");
      start.textContent = "Start a practice conversation";
      start.addEventListener("click", () => navigation.go("practice"));
      const templates = makeElement("div", "starter-grid");
      templates.setAttribute("aria-label", "Scenario starters");
      const starters = [
        ["Ask for a raise", "Talk with your manager about pay and growth."],
        ["Repair a friendship", "Find a thoughtful way to apologise."],
        ["Discuss the rent", "Talk with your landlord about a change."],
        ["Ask for feedback", "Make a clear request of a colleague."],
      ];
      for (const [title, detail] of starters) {
        const card = makeElement("button", "starter-card");
        card.type = "button";
        card.setAttribute("data-focus-key", `starter-${title?.toLowerCase().replaceAll(" ", "-") ?? "idea"}`);
        const strong = makeElement("strong");
        strong.textContent = title ?? "Scenario idea";
        const small = makeElement("span");
        small.textContent = detail ?? "A place to begin";
        card.append(strong, small);
        card.addEventListener("click", () => navigation.go("practice"));
        templates.append(card);
      }
      content.append(note, templates, start);
    } else {
      intro.textContent = route === "practice"
        ? "Your practice space is ready when you are. Add a scenario to make this conversation yours."
        : "Your saved conversations and tools will appear here.";
      const goSetup = makeElement("button", "button button-primary");
      goSetup.type = "button";
      goSetup.textContent = "Back to scenario setup";
      goSetup.addEventListener("click", () => navigation.go("setup"));
      content.append(goSetup);
    }
    const top = makeElement("div", "page-topline");
    if (route !== "setup") {
      const back = makeElement("button", "back-button");
      back.type = "button";
      back.setAttribute("data-focus-key", `back-${route}`);
      back.textContent = "← Back";
      back.addEventListener("click", () => navigation.back());
      top.append(back);
    }
    page.append(top, heading, intro, content);
    root.replaceChildren(page);
    return () => undefined;
  };
}

function navButton(route: RouteId, active: RouteId, navigate: (route: RouteId) => void): HTMLButtonElement {
  const button = makeElement("button", "nav-link");
  button.type = "button";
  button.textContent = routeLabels[route];
  button.setAttribute("aria-current", active === route ? "page" : "false");
  button.addEventListener("click", () => navigate(route));
  return button;
}

export function mountApp(container: HTMLElement, services: AppServices = {}, registry: ViewRegistry = {}): ViewCleanup {
  const navigation = createNavigation();
  const app = makeElement("div", "app-frame");
  const skip = makeElement("a", "skip-link");
  skip.href = "#main-content";
  skip.textContent = "Skip to main content";
  const shell = makeElement("div", "shell-layout");
  const aside = makeElement("aside", "sidebar");
  const brand = makeElement("a", "brand");
  brand.href = "#setup";
  brand.setAttribute("aria-label", "Talk it through home");
  const mark = makeElement("span", "brand-mark");
  mark.setAttribute("aria-hidden", "true");
  const brandText = makeElement("span", "brand-name");
  brandText.textContent = "Talk it through";
  brand.append(mark, brandText);
  const nav = makeElement("nav", "primary-nav");
  nav.setAttribute("aria-label", "Main navigation");
  const main = makeElement("main", "main-content");
  main.id = "main-content";
  main.tabIndex = -1;
  const status = makeElement("div", "sr-only");
  status.setAttribute("aria-live", "polite");
  status.setAttribute("aria-atomic", "true");
  aside.append(brand, nav);
  shell.append(aside, main);
  app.append(skip, shell, status);
  container.replaceChildren(app);

  let cleanupView: ViewCleanup = () => undefined;
  let renderToken = 0;
  let focusKey: string | null = null;
  const render = (route: RouteId): void => {
    const previous = main.querySelector<HTMLElement>("[data-focus-key]");
    focusKey = previous && previous === document.activeElement ? previous.getAttribute("data-focus-key") : null;
    cleanupView();
    nav.replaceChildren(...(["setup", "practice", "review", "library", "sharing"] as RouteId[])
      .map((item) => navButton(item, route, (next) => navigation.go(next))));
    const view = registry[route] ?? fallbackView(route);
    cleanupView = view({ root: main, services, navigation, route });
    status.textContent = `${routeLabels[route]} screen`;
    const token = ++renderToken;
    requestAnimationFrame(() => {
      if (token !== renderToken) return;
      const historyFocus = window.history.state?.returnFocusKey as string | undefined;
      const restoreKey = historyFocus ?? focusKey;
      const target = restoreKey ? main.querySelector<HTMLElement>(`[data-focus-key="${CSS.escape(restoreKey)}"]`) : null;
      (target ?? main.querySelector<HTMLElement>("h1") ?? main).focus({ preventScroll: true });
    });
  };
  const unsubscribe = navigation.subscribe(render);
  render(navigation.current());

  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === "Escape" && navigation.current() !== "setup") {
      navigation.back();
    }
  };
  app.addEventListener("keydown", onKeyDown);
  const onClick = (event: MouseEvent): void => {
    const anchor = (event.target as Element | null)?.closest<HTMLAnchorElement>("a[href^='#']");
    if (!anchor) return;
    const destination = anchor.hash.slice(1);
    if (["setup", "practice", "review", "library", "sharing"].includes(destination)) {
      event.preventDefault();
      navigation.go(destination as RouteId);
    }
  };
  app.addEventListener("click", onClick);

  return () => {
    unsubscribe();
    cleanupView();
    app.removeEventListener("keydown", onKeyDown);
    app.removeEventListener("click", onClick);
    container.replaceChildren();
  };
}

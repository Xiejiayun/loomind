import { describe, expect, it } from "vitest";
import { resolveInitialLeftPanel } from "../src/chrome/left-panel.js";

describe("resolveInitialLeftPanel", () => {
  it("always starts collapsed in read-only mode", () => {
    expect(resolveInitialLeftPanel({ readOnly: true, viewportWidth: 1440 })).toBe("none");
    expect(resolveInitialLeftPanel({ readOnly: true, initialAiPrompt: "Draw a map", viewportWidth: 1440 })).toBe("none");
    expect(resolveInitialLeftPanel({ readOnly: true, initialLeftPanel: "ai", viewportWidth: 1440 })).toBe("none");
  });

  it("opens AI Chat when an initial prompt is queued", () => {
    expect(resolveInitialLeftPanel({ readOnly: false, initialAiPrompt: "Draw a map", viewportWidth: 390 })).toBe("ai");
    expect(resolveInitialLeftPanel({ readOnly: false, initialAiPrompt: "Draw a map", initialLeftPanel: "none", viewportWidth: 1440 })).toBe("ai");
  });

  it("respects explicit initialLeftPanel regardless of viewport width", () => {
    expect(resolveInitialLeftPanel({ readOnly: false, initialLeftPanel: "none", viewportWidth: 1440 })).toBe("none");
    expect(resolveInitialLeftPanel({ readOnly: false, initialLeftPanel: "ai", viewportWidth: 390 })).toBe("ai");
    expect(resolveInitialLeftPanel({ readOnly: false, initialLeftPanel: "outline", viewportWidth: 1440 })).toBe("outline");
  });

  it("honors legacy initialRightPanel values when initialLeftPanel is omitted", () => {
    expect(resolveInitialLeftPanel({ readOnly: false, initialRightPanel: "none", viewportWidth: 1440 })).toBe("none");
    expect(resolveInitialLeftPanel({ readOnly: false, initialRightPanel: "ai", viewportWidth: 390 })).toBe("ai");
  });

  it("defaults to AI Chat on desktop and SSR, and collapsed on narrow viewports", () => {
    expect(resolveInitialLeftPanel({ readOnly: false, viewportWidth: 1280 })).toBe("ai");
    expect(resolveInitialLeftPanel({ readOnly: false, viewportWidth: 900 })).toBe("ai");
    expect(resolveInitialLeftPanel({ readOnly: false, viewportWidth: 899 })).toBe("none");
    expect(resolveInitialLeftPanel({ readOnly: false })).toBe("ai");
  });
});

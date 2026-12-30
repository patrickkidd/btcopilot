import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.stubGlobal("window", { BOOTSTRAP: { user: { username: "ann", pro: true } } });

const { signOut } = await import("../src/settings");

let steps: string[] = [];
const page = {
  onSigningOut: async () => void steps.push("the recordings all on the server"),
  onSignedOut: () => void steps.push("the device's copy deleted"),
};
const covered = { hidden: true };

function answering(answer: () => Response): void {
  vi.stubGlobal("fetch", async (url: string) => {
    steps.push(url);
    return answer();
  });
}

beforeEach(() => {
  steps = [];
  covered.hidden = true;
  const others = { textContent: "", addEventListener: () => {} };
  vi.stubGlobal("document", {
    querySelector: () => ({ content: "served" }),
    getElementById: (id: string) => (id === "signedout" ? covered : others),
  });
});
afterEach(() => vi.unstubAllGlobals());

// R-1022, R-1055
it("takes the recordings to the server before the request that signs out, and the device's copy away after", async () => {
  answering(() => new Response());
  await signOut("ann@example.com", page);
  expect(steps).toEqual(["the recordings all on the server", "/app/logout", "the device's copy deleted"]);
  expect(covered.hidden).toBe(false);
});

// R-1022, R-1012
it("keeps the recording on the device when there is no connection to sign out over", async () => {
  answering(() => {
    throw new TypeError("Load failed");
  });
  await expect(signOut("ann@example.com", page)).rejects.toThrow("Load failed");
  expect(steps).toEqual(["the recordings all on the server", "/app/logout"]);
  expect(covered.hidden).toBe(true);
});

// R-1055
it("does not sign out when a recording could not all go to the server", async () => {
  answering(() => new Response());
  const stuck = { ...page, onSigningOut: () => Promise.reject(new TypeError("Load failed")) };
  await expect(signOut("ann@example.com", stuck)).rejects.toThrow("Load failed");
  expect([steps, covered.hidden]).toEqual([[], true]);
});

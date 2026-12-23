import { expect, it, vi } from "vitest";

vi.mock("../src/api", async (real) => ({
  ...(await real<typeof import("../src/api")>()),
  recording: vi.fn(),
  diagramCuts: vi.fn(),
}));

const api = await import("../src/api");
const { CutSelect, recordingLines } = await import("../src/cut");
const { SpeakerType } = await import("../src/spoken");

const talk = [
  { id: 301, speaker_name: "Dr. Ines Halvorsen", speaker_type: SpeakerType.Expert, text: "When did the move happen?" },
  { id: 302, speaker_name: "Tobias Wren", speaker_type: SpeakerType.Subject, text: "The spring after Dad left." },
];

// R-1018
it("draws a recording's lines for placing a cut, each under its speaker and carrying its statement id", () => {
  const html = recordingLines(talk);
  expect(html).toBe(
    '<div class="spk coach" data-rec data-statement="301">Dr. Ines Halvorsen</div>' +
      '<div class="bub coach" data-rec data-statement="301">When did the move happen?</div>' +
      '<div class="spk user" data-rec data-statement="302">Tobias Wren</div>' +
      '<div class="bub user" data-rec data-statement="302">The spring after Dad left.</div>',
  );
});

// R-1018
it("opens each sent recording directly under the message that carried it, once, when placing a cut starts", async () => {
  vi.mocked(api.recording).mockResolvedValue({ statements: talk } as never);
  vi.mocked(api.diagramCuts).mockResolvedValue([]);
  const put: [string, string][] = [];
  const message = { dataset: { recording: "41" } as Record<string, string>, insertAdjacentHTML: (at: string, html: string) => put.push([at, html]) };
  const listens = { addEventListener() {} };
  const list = {
    ...listens,
    querySelector: () => null,
    querySelectorAll: (selector: string) =>
      selector.includes("data-recording") && !("expanded" in message.dataset) ? [message] : [],
  };
  const strip = { ...listens, hidden: true, querySelector: () => listens };
  const selector = new CutSelect(list as never, strip as never, { textContent: "" } as never, { ...listens, hidden: true, innerHTML: "" } as never, {
    onSelecting() {},
    onPlaced() {},
  });
  await selector.start(9, null);
  await selector.repaint();
  expect(api.recording).toHaveBeenCalledTimes(1);
  expect(api.recording).toHaveBeenCalledWith(41);
  expect(put).toEqual([["afterend", recordingLines(talk)]]);
});

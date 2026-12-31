import { expect, it } from "vitest";
import { BarDrag, DragKind, Dragged } from "../src/bardrag";

const at = (button: boolean) => ({ closest: () => (button ? {} : null) }) as unknown as Element;

/** The page as the drag hears it: every release and cancel anywhere on it. */
function page() {
  const heard: Record<string, ((e: object) => void)[]> = {};
  return {
    addEventListener: (kind: string, hear: (e: object) => void) => void (heard[kind] ??= []).push(hear),
    fire: (kind: string, e: object = {}) => heard[kind]?.forEach((hear) => hear(e)),
  };
}

const drag = () => {
  const ends: [DragKind, Dragged][] = [];
  const one = new BarDrag(() => {}, (kind, outcome) => void ends.push([kind, outcome]));
  const root = page();
  one.listen(root);
  return { one, root, ends };
};

// R-0347
it("starts the sessions drawer's drag on the message bar's own surface, never on a button in it", () => {
  const { one, root, ends } = drag();
  one.press(DragKind.Open, at(true), 700);
  expect(one.on).toBe(false);
  root.fire("pointermove", { clientY: 300 });
  root.fire("pointerup");
  expect(ends).toEqual([]);
  one.press(DragKind.Open, at(false), 700);
  root.fire("pointermove", { clientY: 640 });
  root.fire("pointerup");
  expect(ends).toEqual([[DragKind.Open, Dragged.Opens]]);
});

// R-0347
it("ends a drag on a release or a cancel anywhere on the page, so a later click opens nothing", () => {
  const { one, root, ends } = drag();
  one.press(DragKind.Open, at(false), 700);
  root.fire("pointerup");
  expect(one.on).toBe(false);
  expect(ends).toEqual([[DragKind.Open, Dragged.Stays]]);
  root.fire("pointermove", { clientY: 200 });
  root.fire("pointerup");
  expect(ends).toHaveLength(1);
  one.press(DragKind.Close, at(true), 100);
  root.fire("pointermove", { clientY: 220 });
  root.fire("pointercancel");
  expect(one.on).toBe(false);
  expect(ends[1]).toEqual([DragKind.Close, Dragged.Closes]);
});

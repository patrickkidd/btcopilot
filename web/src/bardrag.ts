/** Drag up from the message bar this far to open; drag the grabber down this
 * far to close. */
const OPEN_DRAG = 40;
const CLOSE_DRAG = 90;

export enum DragKind {
  Open = "open",
  Close = "close",
}

/** What a drag does once the finger lifts. */
export enum Dragged {
  Opens = "opens",
  Closes = "closes",
  Stays = "stays",
}

/** The sessions drawer's drag: up from the message bar's own surface to
 * open, down from its grabber to close. A press on a button in the bar starts
 * nothing, and a drag ends on a release or a cancel anywhere on the page, so
 * none is left waiting for a later click. */
export class BarDrag {
  private drag: { kind: DragKind; y0: number; dy: number } | null = null;

  constructor(
    private readonly moved: (kind: DragKind, dy: number) => void,
    private readonly ended: (kind: DragKind, outcome: Dragged) => void,
  ) {}

  get on(): boolean {
    return this.drag !== null;
  }

  /** Ends every drag on a release or a cancel anywhere under `root`. */
  listen(root: Pick<Document, "addEventListener">): void {
    root.addEventListener("pointermove", (e) => this.move((e as PointerEvent).clientY));
    for (const kind of ["pointerup", "pointercancel"]) root.addEventListener(kind, () => this.release());
  }

  /** A press on the bar: on a button in it, nothing starts. */
  press(kind: DragKind, target: Element, y: number): void {
    if (kind === DragKind.Open && target.closest("button, [role='button']")) return;
    this.drag = { kind, y0: y, dy: 0 };
  }

  private move(y: number): void {
    if (!this.drag) return;
    this.drag.dy = y - this.drag.y0;
    this.moved(this.drag.kind, this.drag.dy);
  }

  private release(): void {
    const drag = this.drag;
    this.drag = null;
    if (!drag) return;
    if (drag.kind === DragKind.Open) this.ended(drag.kind, drag.dy <= -OPEN_DRAG ? Dragged.Opens : Dragged.Stays);
    else this.ended(drag.kind, drag.dy >= CLOSE_DRAG ? Dragged.Closes : Dragged.Stays);
  }

  drop(): void {
    this.drag = null;
  }
}

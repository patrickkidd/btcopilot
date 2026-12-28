import { describe, expect, it } from "vitest";
import { group, onBallot, telling } from "../src/ballot";
import {
  drawVersion,
  fragmentOf,
  structureName,
  versionWords,
} from "../src/structure";
import {
  ItemKind,
  ItemStatus,
  type BallotItem,
  type CodingRecord,
} from "../src/types";

const record: CodingRecord = {
  coding_id: 1,
  people: [
    { id: 1, name: "Marcus", gender: "male", parents: null },
    { id: 2, name: "Delphine", gender: "female", parents: null },
    { id: 3, name: "Corinne", gender: "female", parents: 10 },
  ],
  pair_bonds: [{ id: 10, person_a: 1, person_b: 2, married: true }],
  events: [
    { id: 20, kind: "married", person: 1, spouse: 2, dateTime: "1970-06-01" },
  ],
} as unknown as CodingRecord;

const records = new Map([[1, record], [2, { ...record, coding_id: 2 }]]);

const item = (
  id: number,
  kind: ItemKind,
  opinions: Record<string, unknown>[],
): BallotItem =>
  ({
    id,
    item_kind: kind,
    status: ItemStatus.Disputed,
    coders: 2,
    not_coded: 0,
    people: record.people.map((one) => ({ id: one.id, name: one.name })),
    opinions: opinions.map((one, index) => ({
      coding_id: index + 1,
      item_id: one.id as number,
      box: "AB"[index],
      same: String(index),
      item: one,
    })),
  }) as unknown as BallotItem;

describe("what is on the ballot", () => {
  // R-0326
  it("takes people and bonds as well as events", () => {
    expect(onBallot(item(1, ItemKind.Person, [{ id: 3, name: "Corinne" }]))).toBe(
      true,
    );
    expect(
      onBallot(item(2, ItemKind.PairBond, [{ id: 10, person_a: 1, person_b: 2 }])),
    ).toBe(true);
  });

});

describe("two versions of a person", () => {
  const disputed = item(1, ItemKind.Person, [
    { id: 3, name: "Corinne", gender: "female", parents: 10 },
    { id: 3, name: "Corinne", gender: "female", parents: null },
  ]);

  // R-0326
  it("differ by who they were born to, said as the couple", () => {
    expect(telling(disputed.opinions, ItemKind.Person)).toEqual(["parents"]);
    const sides = group(disputed, records).map((one) => one.label);
    expect(sides).toEqual([
      "born to Delphine & Marcus",
      "no parents recorded",
    ]);
  });

  // R-1020, R-0968
  it("never differ by the name each coder gave the person", () => {
    const named = item(1, ItemKind.Person, [
      { id: 3, name: "Corinne", gender: "female", parents: 10 },
      { id: 3, name: "Marcus's girl", gender: "female", parents: null },
    ]);
    expect(group(named, records).map((one) => one.label)).toEqual([
      "born to Delphine & Marcus",
      "no parents recorded",
    ]);
  });

  // R-0326, R-0324
  it("are each drawn as a family with that person in the middle", () => {
    const drawn = drawVersion(records, ItemKind.Person, disputed.opinions[0]);
    expect(drawn).toContain("<svg");
    expect(drawn).toContain("Marcus");
  });

  // R-0325
  it("draws a person with no parents standing on their own", () => {
    const fragment = fragmentOf(record, ItemKind.Person, {
      id: 3,
      name: "Corinne",
      gender: "female",
      parents: null,
    });
    expect(fragment?.center).toBe(3);
    expect(fragment?.people.find((one) => one.id === 3)?.parents).toBe(null);
  });
});

describe("a bond", () => {
  // R-0318
  it("is named by both people, the same whichever the copy names first", () => {
    const people = record.people.map((one) => ({ id: one.id, name: one.name }));
    expect(structureName(ItemKind.PairBond, { person_a: 1, person_b: 2 }, people)).toBe(
      "Delphine & Marcus",
    );
    expect(structureName(ItemKind.PairBond, { person_a: 2, person_b: 1 }, people)).toBe(
      "Delphine & Marcus",
    );
  });

  // R-0318
  it("says whether they married rather than showing a true or a false", () => {
    expect(
      versionWords(record, { person_a: 1, person_b: 2, married: false }, [
        "married",
      ]),
    ).toBe("together, not married");
  });
});

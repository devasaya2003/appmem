import { describe, expect, it } from "bun:test";
import { skillsFor } from "../src/skills";

const row = (name: string, extra = {}) => ({ name, description: `Use for ${name}`, content: `Steps for ${name}`, deferred: false, ...extra });

describe("skillsFor", () => {
  it("returns null when the tenant has no skills", () => {
    expect(skillsFor([])).toBeNull();
  });
  it("maps each skill to a definition keyed by its name", () => {
    const skills = skillsFor([row("quote-review"), row("renewals", { deferred: true })])!;
    expect(Object.keys(skills)).toEqual(["quote-review", "renewals"]);
    expect(skills["quote-review"]).toMatchObject({ description: "Use for quote-review", content: "Steps for quote-review" });
    expect(skills["quote-review"]!.deferred ?? false).toBe(false);
    expect(skills.renewals!.deferred).toBe(true);
  });
});

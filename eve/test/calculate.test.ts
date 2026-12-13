import { describe, expect, it } from "bun:test";
import { calculate } from "../src/calculate";

const ok = (input: Parameters<typeof calculate>[0]) => {
  const r = calculate(input);
  if ("error" in r) throw new Error(`${r.error} ${r.hint ?? ""}`);
  return r.result;
};
const near = (got: number, want: number) => expect(Math.abs(got - want) / Math.abs(want)).toBeLessThan(1e-12);

// 12 ERP-sized figures (7-8 digits), e.g. monthly revenue per cost centre
const BIG = [12345678, 8765432, 9999999, 10234567, 7654321, 11111111, 5432109, 87654321, 23456789, 34567890, 4567890, 76543210];

describe("calculate: named ops with ERP-scale numbers", () => {
  it("add: 12 eight-digit numbers is exact (checked with BigInt)", () => {
    expect(ok({ op: "add", args: { values: BIG } })).toBe(Number(BIG.reduce((s, n) => s + BigInt(n), 0n)));
  });
  it("multiply: 8-digit x 8-digit stays an exact integer", () => {
    expect(ok({ op: "multiply", args: { values: [12345678, 98765432] } })).toBe(Number(12345678n * 98765432n));
  });
  it("average of 12 big numbers", () => {
    near(ok({ op: "average", args: { values: BIG } }), Number(BIG.reduce((s, n) => s + BigInt(n), 0n)) / 12);
  });
  it("subtract / divide / percent_change on revenue", () => {
    expect(ok({ op: "subtract", args: { a: 87654321, b: 12345678 } })).toBe(75308643);
    near(ok({ op: "divide", args: { a: 87654321, b: 12345678 } }), 87654321 / 12345678);
    near(ok({ op: "percent_change", args: { from: 41230000, to: 52987500 } }), (11757500 / 41230000) * 100);
  });
  it("growth: 45,678,900 revenue at 7.5% for 5 years (loop check)", () => {
    let v = 45678900;
    for (let y = 0; y < 5; y++) v *= 1.075;
    near(ok({ op: "growth", args: { start: 45678900, rate_percent: 7.5, periods: 5 } }), v);
  });
  it("decay: 12,500,000 asset depreciating 15% for 8 periods (loop check)", () => {
    let v = 12500000;
    for (let y = 0; y < 8; y++) v *= 0.85;
    near(ok({ op: "decay", args: { start: 12500000, rate_percent: 15, periods: 8 } }), v);
  });
  it("compound_interest: 25,000,000 at 8.25% monthly for 10 years (loop check)", () => {
    let v = 25000000;
    for (let m = 0; m < 120; m++) v *= 1 + 0.0825 / 12;
    near(ok({ op: "compound_interest", args: { principal: 25000000, annual_rate_percent: 8.25, years: 10, times_per_year: 12 } }), v);
  });
  it("sum_of_n_terms: arithmetic 1,000,000 step 250,000 over 120 months, geometric 5,000,000 x1.05 over 24 (loop check)", () => {
    let a = 0;
    for (let k = 0; k < 120; k++) a += 1000000 + 250000 * k;
    expect(ok({ op: "sum_of_n_terms", args: { kind: "arithmetic", first: 1000000, step: 250000, n: 120 } })).toBe(a);
    let g = 0, t = 5000000;
    for (let k = 0; k < 24; k++) { g += t; t *= 1.05; }
    near(ok({ op: "sum_of_n_terms", args: { kind: "geometric", first: 5000000, step: 1.05, n: 24 } }), g);
    expect(ok({ op: "sum_of_n_terms", args: { kind: "geometric", first: 5000000, step: 1, n: 24 } })).toBe(120000000);
  });
  it("removes float noise", () => {
    expect(ok({ op: "add", args: { values: [0.1, 0.2] } })).toBe(0.3);
  });
});

describe("calculate: expression mode", () => {
  it("the nested formula ((a*b)/(x+y))/20", () => {
    expect(ok({ expression: "((a*b)/(x+y))/20", vars: { a: 6, b: 4, x: 1, y: 2 } })).toBe(0.4);
    const r = calculate({ expression: "((a*b)/(x+y))/20", vars: { a: 6, b: 4, x: 1, y: 2 } });
    expect("formula" in r && r.formula).toBe("(((a*b)/(x+y))/20)");
  });
  it("ERP margin and per-head cost with 7-8 digit inputs", () => {
    const v = { rev: 87654321, cogs: 43210987, opex: 12345678, heads: 1234, units: 8765432, price: 49.95 };
    near(ok({ expression: "(rev-cogs-opex)/rev*100", vars: v }), ((87654321 - 43210987 - 12345678) / 87654321) * 100);
    near(ok({ expression: "(units*price)/heads", vars: v }), (8765432 * 49.95) / 1234);
    near(ok({ expression: "start*(1+g/100)^n", vars: { start: 45678900, g: 7.5, n: 5 } }), 45678900 * 1.075 ** 5);
  });
  it("precedence: -2^2 = -4, 2^3^2 = 512", () => {
    expect(ok({ expression: "-2^2" })).toBe(-4);
    expect(ok({ expression: "2^3^2" })).toBe(512);
  });
});

describe("calculate: errors the model can recover from", () => {
  const err = (i: Parameters<typeof calculate>[0]) => {
    const r = calculate(i);
    expect("error" in r).toBe(true);
    return r as { error: string; hint?: string };
  };
  it("rejects bad input", () => {
    err({ op: "divide", args: { a: 5, b: 0 } });
    err({ op: "sqrt", args: { value: -1 } });
    err({ op: "nope", args: {} });
    err({ op: "divide", args: { a: 1, b: 2, c: 3 } });
    err({ op: "add", args: { values: ["12,345,678", 1] } });
    err({ op: "add", args: { values: Array(1001).fill(1) } });
    err({ op: "add", args: { values: [] } });
    err({ op: "add", args: { values: [1e308, 1e308] } });
    err({ op: "add", args: { values: [1] }, expression: "1+1" });
    err({});
  });
  it("rejects code and bad expressions", () => {
    for (const e of ["process.exit()", "constructor", "1 +", "(1+2", "1 2", "a;b", "2**3", "1/0", "toString"]) err({ expression: e, vars: { a: 1, b: 2 } });
    err({ expression: "a+b", vars: { a: 1 } });
    err({ expression: "(".repeat(100) + "1" + ")".repeat(100) });
  });
});

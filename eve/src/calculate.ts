// Closed-vocabulary calculator. No eval, no deps: named ops + a tiny +,-,*,/,^ expression parser.
export type CalcResult = { result: number; formula: string } | { error: string; hint?: string };
export type CalcInput = { op?: string; args?: Record<string, unknown>; expression?: string; vars?: Record<string, unknown> };

const MAX_LIST = 1000;
const MAX_EXPR = 500;
const MAX_DEPTH = 50;

class CalcError extends Error {
  constructor(msg: string, readonly hint?: string) {
    super(msg);
  }
}

// Kills float noise (0.1+0.2) without touching whole numbers, so 8-digit x 8-digit products stay exact.
const clean = (n: number) => (Number.isInteger(n) ? n : Number(n.toPrecision(15)));
const fin = (n: number) => {
  if (!Number.isFinite(n)) throw new CalcError("result is not a finite number", "check for overflow or invalid inputs");
  return clean(n);
};

type Args = Record<string, unknown>;
const num = (a: Args, k: string): number => {
  const v = a[k];
  if (typeof v !== "number" || !Number.isFinite(v)) throw new CalcError(`${k} must be a finite number`, "pass plain numbers, not strings (no commas or currency symbols)");
  return v;
};
const int = (a: Args, k: string, min: number, max: number): number => {
  const v = num(a, k);
  if (!Number.isInteger(v) || v < min || v > max) throw new CalcError(`${k} must be an integer between ${min} and ${max}`);
  return v;
};
const list = (a: Args, k: string): number[] => {
  const v = a[k];
  if (!Array.isArray(v) || v.length === 0 || v.length > MAX_LIST) throw new CalcError(`${k} must be a non-empty array of at most ${MAX_LIST} numbers`);
  if (v.some((x) => typeof x !== "number" || !Number.isFinite(x))) throw new CalcError(`${k} must contain only finite numbers`);
  return v as number[];
};
const nonZero = (n: number, k: string) => {
  if (n === 0) throw new CalcError(`${k} must not be 0`);
  return n;
};

type Op = { keys: string[]; run: (a: Args) => [number, string] };
// Rates are percents: rate_percent 5 means 5%, never 0.05.
const OPS: Record<string, Op> = {
  add: { keys: ["values"], run: (a) => { const v = list(a, "values"); return [v.reduce((x, y) => x + y, 0), v.join(" + ")]; } },
  subtract: { keys: ["a", "b"], run: (a) => [num(a, "a") - num(a, "b"), `${a.a} - ${a.b}`] },
  multiply: { keys: ["values"], run: (a) => { const v = list(a, "values"); return [v.reduce((x, y) => x * y, 1), v.join(" x ")]; } },
  divide: { keys: ["a", "b"], run: (a) => [num(a, "a") / nonZero(num(a, "b"), "b"), `${a.a} / ${a.b}`] },
  power: { keys: ["base", "exponent"], run: (a) => [num(a, "base") ** num(a, "exponent"), `${a.base} ^ ${a.exponent}`] },
  sqrt: { keys: ["value"], run: (a) => { const v = num(a, "value"); if (v < 0) throw new CalcError("value must be >= 0"); return [Math.sqrt(v), `sqrt(${v})`]; } },
  percent_of: { keys: ["percent", "of"], run: (a) => [(num(a, "percent") / 100) * num(a, "of"), `${a.percent}/100 x ${a.of}`] },
  percent_change: { keys: ["from", "to"], run: (a) => { const f = nonZero(num(a, "from"), "from"); return [((num(a, "to") - f) / Math.abs(f)) * 100, `(${a.to} - ${f}) / |${f}| x 100`]; } },
  average: { keys: ["values"], run: (a) => { const v = list(a, "values"); return [v.reduce((x, y) => x + y, 0) / v.length, `(${v.join(" + ")}) / ${v.length}`]; } },
  // step = common difference (arithmetic) or common ratio (geometric)
  sum_of_n_terms: {
    keys: ["kind", "first", "step", "n"],
    run: (a) => {
      const first = num(a, "first"), step = num(a, "step"), n = int(a, "n", 1, 1_000_000);
      if (a.kind === "arithmetic") return [(n / 2) * (2 * first + (n - 1) * step), `${n}/2 x (2x${first} + (${n}-1)x${step})`];
      if (a.kind === "geometric")
        return [step === 1 ? first * n : (first * (1 - step ** n)) / (1 - step), `${first} x (1 - ${step}^${n}) / (1 - ${step})`];
      throw new CalcError('kind must be "arithmetic" or "geometric"');
    },
  },
  growth: { keys: ["start", "rate_percent", "periods"], run: (a) => [num(a, "start") * (1 + num(a, "rate_percent") / 100) ** num(a, "periods"), `${a.start} x (1 + ${a.rate_percent}/100)^${a.periods}`] },
  decay: { keys: ["start", "rate_percent", "periods"], run: (a) => [num(a, "start") * (1 - num(a, "rate_percent") / 100) ** num(a, "periods"), `${a.start} x (1 - ${a.rate_percent}/100)^${a.periods}`] },
  compound_interest: {
    keys: ["principal", "annual_rate_percent", "years", "times_per_year"],
    run: (a) => {
      const m = int(a, "times_per_year", 1, 366);
      return [num(a, "principal") * (1 + num(a, "annual_rate_percent") / 100 / m) ** (m * num(a, "years")), `${a.principal} x (1 + ${a.annual_rate_percent}/100/${m})^(${m} x ${a.years})`];
    },
  },
  round: { keys: ["value", "decimals"], run: (a) => { const d = int(a, "decimals", 0, 12); return [Math.round(num(a, "value") * 10 ** d) / 10 ** d, `round(${a.value}, ${d})`]; } },
};
export const OP_NAMES = Object.keys(OPS);

// Grammar: add < mul < unary minus < ^ (right-assoc), so -2^2 = -4 and 2^3^2 = 512.
function evalExpr(src: string, vars: Record<string, unknown>): [number, string] {
  if (src.length > MAX_EXPR) throw new CalcError(`expression longer than ${MAX_EXPR} characters`);
  const tok = src.match(/\d+\.?\d*(?:e[+-]?\d+)?|\.\d+|[A-Za-z_]\w*|\S/gi) ?? [];
  let i = 0;
  const eat = (t?: string) => {
    if (t !== undefined && tok[i] !== t) throw new CalcError(`expected '${t}' but found '${tok[i] ?? "end of expression"}'`, "check parentheses");
    return tok[i++];
  };
  type N = [number, string];
  const add = (d: number): N => {
    let [v, s] = mul(d);
    while (tok[i] === "+" || tok[i] === "-") {
      const o = eat(), [r, rs] = mul(d);
      [v, s] = [o === "+" ? v + r : v - r, `(${s}${o}${rs})`];
    }
    return [v, s];
  };
  const mul = (d: number): N => {
    let [v, s] = unary(d);
    while (tok[i] === "*" || tok[i] === "/") {
      const o = eat(), [r, rs] = unary(d);
      if (o === "/" && r === 0) throw new CalcError("division by zero in expression");
      [v, s] = [o === "*" ? v * r : v / r, `(${s}${o}${rs})`];
    }
    return [v, s];
  };
  const unary = (d: number): N => {
    if (tok[i] === "-") { eat(); const [v, s] = unary(d); return [-v, `(-${s})`]; }
    if (tok[i] === "+") { eat(); return unary(d); }
    const [b, bs] = atom(d);
    if (tok[i] === "^") { eat(); const [e, es] = unary(d); return [b ** e, `(${bs}^${es})`]; }
    return [b, bs];
  };
  const atom = (d: number): N => {
    if (d > MAX_DEPTH) throw new CalcError("expression nested too deeply");
    const t = eat();
    if (t === undefined) throw new CalcError("expression ended unexpectedly");
    if (t === "(") { const [v, s] = add(d + 1); eat(")"); return [v, s]; }
    if (/^[\d.]/.test(t)) return [Number(t), t];
    if (/^[A-Za-z_]/.test(t)) {
      const v = Object.hasOwn(vars, t) ? vars[t] : undefined;
      if (typeof v !== "number" || !Number.isFinite(v)) throw new CalcError(`variable '${t}' has no numeric value`, "pass it in vars as a plain number");
      return [v, t];
    }
    throw new CalcError(`unsupported token '${t}'`, "only numbers, variables, + - * / ^ and parentheses are allowed");
  };
  const [v, s] = add(0);
  if (i < tok.length) throw new CalcError(`unexpected '${tok[i]}'`, "check parentheses and operators");
  return [v, s];
}

export function calculate(input: CalcInput): CalcResult {
  try {
    const { op, args, expression, vars } = input;
    if ((op === undefined) === (expression === undefined)) throw new CalcError("pass exactly one of op or expression");
    let out: [number, string];
    if (expression !== undefined) {
      out = evalExpr(String(expression), vars ?? {});
    } else {
      const spec = Object.hasOwn(OPS, op!) ? OPS[op!] : undefined;
      if (!spec) throw new CalcError(`unknown op '${op}'`, `use one of: ${OP_NAMES.join(", ")}`);
      const a = args ?? {};
      const extra = Object.keys(a).filter((k) => !spec.keys.includes(k));
      if (extra.length) throw new CalcError(`unknown argument(s) for ${op}: ${extra.join(", ")}`, `${op} takes: ${spec.keys.join(", ")}`);
      out = spec.run(a);
    }
    return { result: fin(out[0]), formula: out[1] };
  } catch (e) {
    if (e instanceof CalcError) return { error: e.message, ...(e.hint && { hint: e.hint }) };
    throw e;
  }
}

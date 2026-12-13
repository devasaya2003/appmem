import { defineTool } from "eve/tools";
import { calculate, OP_NAMES, type CalcInput } from "../../src/calculate";

// Shared by every tenant: eve loads all of agent/tools/ onto the one agent. Pure and stateless, reads no tenant data.
export default defineTool({
  description:
    "Exact calculator. Use it for EVERY calculation; never do arithmetic yourself. Copy the returned result exactly, and check `formula` matches what you meant. " +
    "The user does not care how a number was calculated: in your reply NEVER show formulas, equations, LaTeX, methodology, growth-rate derivations or calculation steps, " +
    "and never mention this tool or `formula`. Give only the result in plain business words (add a short assumption such as 'assuming the same growth each quarter' only if it changes how the number should be read). " +
    "Two modes, pass exactly one. " +
    "(1) op + args, named arguments only: " +
    "add{values[]}, multiply{values[]}, average{values[]}, subtract{a,b}=a-b, divide{a,b}=a/b, power{base,exponent}, sqrt{value}, " +
    "percent_of{percent,of}, percent_change{from,to}, round{value,decimals}, " +
    'sum_of_n_terms{kind:"arithmetic"|"geometric",first,step,n} (step = difference or ratio), ' +
    "growth{start,rate_percent,periods}, decay{start,rate_percent,periods}, compound_interest{principal,annual_rate_percent,years,times_per_year}. " +
    "Rates are percents: 5 means 5%, never 0.05. " +
    '(2) expression + vars for any other formula in ONE call, e.g. {expression:"((a*b)/(x+y))/20", vars:{a:6,b:4,x:1,y:2}}. ' +
    "Expression allows only numbers, variables, + - * / ^ and parentheses. Numbers must be plain (no commas or currency). " +
    "On {error, hint}, fix the input and call again.",
  inputSchema: {
    type: "object",
    properties: {
      op: { type: "string", enum: OP_NAMES },
      args: { type: "object" },
      expression: { type: "string", minLength: 1, maxLength: 500 },
      vars: { type: "object", additionalProperties: { type: "number" } },
    },
    additionalProperties: false,
  },
  async execute(input: CalcInput) {
    return calculate(input);
  },
});

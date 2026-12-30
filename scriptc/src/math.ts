type BinaryOp = "+" | "-" | "*" | "/" | "%" | "^";
type MathOp = BinaryOp | "u-";
type StackOp = MathOp | "(";

interface MathState {
  values: number[];
  ops: StackOp[];
  expectOperand: boolean;
  binaryOps: number;
}

function isDigit(c: string): boolean {
  return c >= "0" && c <= "9";
}

function asBinaryOp(c: string): BinaryOp | null {
  if (c === "+" || c === "-" || c === "*" || c === "/" || c === "%" || c === "^") return c;
  return null;
}

function precedence(op: MathOp): number {
  if (op === "+" || op === "-") return 1;
  if (op === "*" || op === "/" || op === "%") return 2;
  return 3;
}

function shouldPop(top: StackOp, op: BinaryOp): boolean {
  if (top === "(") return false;
  if (op === "^") return precedence(top) > precedence(op);
  return precedence(top) >= precedence(op);
}

function binary(op: BinaryOp, a: number, b: number): number | null {
  if (op === "+") return a + b;
  if (op === "-") return a - b;
  if (op === "*") return a * b;
  if (op === "/") return b === 0 ? null : a / b;
  if (op === "%") return b === 0 ? null : a - b * Math.floor(a / b);
  return Math.pow(a, b);
}

function applyOperator(values: number[], op: MathOp): boolean {
  if (op === "u-") {
    const a = values.pop();
    if (a === undefined || !Number.isFinite(-a)) return false;
    values.push(-a);
    return true;
  }
  const b = values.pop();
  const a = values.pop();
  if (a === undefined || b === undefined) return false;
  const result = binary(op, a, b);
  if (result === null || !Number.isFinite(result)) return false;
  values.push(result);
  return true;
}

function startsNumber(c: string, next: string, expectOperand: boolean): boolean {
  if (!expectOperand) return false;
  if (isDigit(c)) return true;
  if (c === ".") return isDigit(next);
  return c === "-" && (isDigit(next) || next === ".");
}

function numberEnd(expr: string, start: number): number {
  let i = expr.charAt(start) === "-" ? start + 1 : start;
  let hasDot = false;
  for (; i < expr.length; i++) {
    const ch = expr.charAt(i);
    if (ch === "." && !hasDot) hasDot = true;
    else if (!isDigit(ch)) break;
  }
  return i;
}

function pushNumber(expr: string, start: number, state: MathState): number {
  const end = numberEnd(expr, start);
  const num = Number(expr.slice(start, end));
  if (!Number.isFinite(num)) return -1;
  state.values.push(num);
  state.expectOperand = false;
  return end;
}

function closeParen(state: MathState): boolean {
  if (state.expectOperand) return false;
  for (let top = state.ops.pop(); top !== "("; top = state.ops.pop()) {
    if (top === undefined || !applyOperator(state.values, top)) return false;
  }
  return true;
}

function pushOperator(state: MathState, op: BinaryOp): boolean {
  state.expectOperand = true;
  state.binaryOps++;
  let top = state.ops[state.ops.length - 1];
  while (top !== undefined && shouldPop(top, op)) {
    state.ops.pop();
    if (top === "(" || !applyOperator(state.values, top)) return false;
    top = state.ops[state.ops.length - 1];
  }
  state.ops.push(op);
  return true;
}

function stepPunctuation(c: string, state: MathState): boolean {
  if (c === "(") {
    if (!state.expectOperand) return false;
    state.ops.push("(");
    return true;
  }
  if (c === ")") return closeParen(state);
  const op = asBinaryOp(c);
  return op !== null && !state.expectOperand && pushOperator(state, op);
}

function step(expr: string, i: number, state: MathState): number {
  const c = expr.charAt(i);
  if (c === " " || c === "\t") return i + 1;
  if (startsNumber(c, expr.charAt(i + 1), state.expectOperand)) return pushNumber(expr, i, state);
  if (c === "-" && state.expectOperand) {
    state.ops.push("u-");
    return i + 1;
  }
  return stepPunctuation(c, state) ? i + 1 : -1;
}

function drainOperators(state: MathState): boolean {
  for (let op = state.ops.pop(); op !== undefined; op = state.ops.pop()) {
    if (op === "(" || !applyOperator(state.values, op)) return false;
  }
  return true;
}

function canStartExpression(first: string): boolean {
  return isDigit(first) || first === "." || first === "-" || first === "(";
}

function finishExpression(state: MathState): number | null {
  if (state.binaryOps === 0 || state.expectOperand || !drainOperators(state)) return null;
  if (state.values.length !== 1) return null;
  const result = state.values[0];
  return result !== undefined && Number.isFinite(result) ? result : null;
}

export function evaluateMathExpression(text: string): number | null {
  const trimmed = text.trim();
  if (trimmed.length === 0 || !canStartExpression(trimmed.charAt(0))) return null;
  const state: MathState = { values: [], ops: [], expectOperand: true, binaryOps: 0 };
  for (let i = 0; i < trimmed.length; ) {
    i = step(trimmed, i, state);
    if (i < 0) return null;
  }
  return finishExpression(state);
}

export function formatMathValue(result: number): string {
  return Math.round(result) === result ? `= ${result}` : `= ${result.toFixed(4)}`;
}

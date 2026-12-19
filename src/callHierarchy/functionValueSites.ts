import type { Node } from "web-tree-sitter";
import type { SourceRange } from "../builtin/model";

export interface FunctionValueSite { name: string; range: SourceRange }

/** Syntax only selects positions to probe. Only a provider can confirm a function. */
export function functionValueSites(root: Node, offset: number): FunctionValueSite[] | undefined {
  let fn = root.descendantForIndex(offset);
  while (fn && fn.type !== "function_definition") fn = fn.parent;
  const body = fn?.childForFieldName("body");
  if (!body) return;
  const result: FunctionValueSite[] = [];
  const pending = [body];
  while (pending.length) {
    const node = pending.pop()!;
    if (node.type === "function_definition" || node.type === "lambda_expression") continue;
    if (node.type === "identifier" || node.type === "field_identifier") {
      let expression = node;
      while (expression.parent && ["qualified_identifier", "field_expression", "parenthesized_expression", "cast_expression"].includes(expression.parent.type)
        && expression.parent.lastNamedChild?.id === expression.id) expression = expression.parent;
      const parent = expression.parent;
      if (!parent) continue;
      if (parent.type === "pointer_expression" && parent.firstChild?.type === "&" ||
          parent.type === "assignment_expression" && parent.childForFieldName("right")?.id === expression.id ||
          parent.type === "init_declarator" && parent.childForFieldName("value")?.id === expression.id ||
          ["argument_list", "initializer_list", "initializer_pair", "return_statement", "conditional_expression"].includes(parent.type)) {
        result.push({ name: node.text, range: {
          start: { line: node.startPosition.row, character: node.startPosition.column },
          end: { line: node.endPosition.row, character: node.endPosition.column },
        } });
      }
      continue;
    }
    const children = node.namedChildren;
    for (let i = children.length - 1; i >= 0; i--) pending.push(children[i]);
  }
  return result;
}

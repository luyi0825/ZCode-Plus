import type { PullRequestAnchorableLines } from "@zcode/shared";

/**
 * 从 PR file 的 unified diff patch 解析可锚定行集合（docs/git/code-review-menu-design.md §6.1）。
 * 纯计算，不涉及行号重算：GitHub `line` / GitLab `new_line` 就是文件新侧行号，
 * 这里只是算出「哪些行落在 hunk 内」，供行级评论发布前的落位校验使用（§6.6）。
 */

const HUNK_HEADER_PATTERN = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

/**
 * 按新侧 / 旧侧分别收集可锚定行号：
 * - `+` 行进 right（新侧），`-` 行进 left（旧侧），上下文行两侧都进。
 * - `\ No newline at end of file` 不占行数，跳过。
 * - hunk 行数按头部的 count 精确耗尽，畸形 patch 不会把后续内容误算进行号。
 */
export function parseAnchorableLines(patch: string): PullRequestAnchorableLines {
  const right: number[] = [];
  const left: number[] = [];
  const lines = patch.split("\n");
  let index = 0;

  while (index < lines.length) {
    const match = HUNK_HEADER_PATTERN.exec(lines[index] ?? "");
    if (!match) {
      index += 1;
      continue;
    }

    // count 缺省时为 1（`@@ -1 +1 @@` 形态）。
    const oldStart = Number.parseInt(match[1] ?? "0", 10);
    const oldCount = match[2] ? Number.parseInt(match[2], 10) : 1;
    const newStart = Number.parseInt(match[3] ?? "0", 10);
    const newCount = match[4] ? Number.parseInt(match[4], 10) : 1;
    index += 1;

    let oldLine = oldStart;
    let newLine = newStart;
    let oldRemaining = oldCount;
    let newRemaining = newCount;

    while (index < lines.length && (oldRemaining > 0 || newRemaining > 0)) {
      const line = lines[index] ?? "";
      // hunk 计数耗尽前撞上下一个 hunk 头（畸形 patch）：跳出，交给外层重新解析。
      if (HUNK_HEADER_PATTERN.test(line)) {
        break;
      }
      if (line.startsWith("\\")) {
        index += 1;
        continue;
      }
      // 每一侧都按头部声明的 count 截断：一侧耗尽后，多余正文行不再采集、不推进行号。
      if (line.startsWith("+") && newRemaining > 0) {
        right.push(newLine);
        newLine += 1;
        newRemaining -= 1;
      } else if (line.startsWith("-") && oldRemaining > 0) {
        left.push(oldLine);
        oldLine += 1;
        oldRemaining -= 1;
      } else if (line.startsWith(" ") && oldRemaining > 0 && newRemaining > 0) {
        right.push(newLine);
        left.push(oldLine);
        newLine += 1;
        oldLine += 1;
        newRemaining -= 1;
        oldRemaining -= 1;
      }
      // 其余（patch 末尾空串等）不推进行号，避免把虚假行号算进可锚定集合。
      index += 1;
    }
  }

  return { right, left };
}

/** 目标行是否可按指定侧锚定（§6.6 校验二）。 */
export function isLineAnchorable(
  lines: PullRequestAnchorableLines,
  line: number,
  side: "left" | "right",
): boolean {
  return (side === "left" ? lines.left : lines.right).includes(line);
}

const COMPLETED_STATUSES = new Set(["success", "skipped"]);

export function summarizeTicketExecutionRows(executionRows) {
  const groups = new Map();
  for (const row of Array.isArray(executionRows) ? executionRows : []) {
    const caseNumber = String(row?.caseNumber || "").trim() || `Excel 行 ${row?.rowIndex || ""}`;
    const key = caseNumber.toLocaleUpperCase("en-US");
    if (!groups.has(key)) {
      groups.set(key, { caseNumber, rows: [] });
    }
    groups.get(key).rows.push(row);
  }

  const tickets = Array.from(groups.values()).map((group) => {
    const completed = group.rows.length > 0 && group.rows.every((row) => {
      return COMPLETED_STATUSES.has(String(row?.status || ""));
    });
    const uniqueValues = (selector) => Array.from(new Set(
      group.rows.map(selector).map((value) => String(value || "").trim()).filter(Boolean)
    ));
    const reasons = uniqueValues((row) => {
      return COMPLETED_STATUSES.has(String(row?.status || "")) ? "" : row?.reason;
    });
    return {
      caseNumber: group.caseNumber,
      taskType: uniqueValues((row) => row?.taskType).join(" / "),
      po: uniqueValues((row) => row?.po).join(", "),
      status: completed ? "completed" : "incomplete",
      statusLabel: completed ? "已完成" : "未完成",
      attemptCount: Math.max(0, ...group.rows.map((row) => Number(row?.attemptCount || 0))),
      reason: completed ? "" : (reasons.join("；") || "未完成，未返回具体原因。"),
      rowCount: group.rows.length,
    };
  });
  const completedTickets = tickets.filter((ticket) => ticket.status === "completed");
  const incompleteTickets = tickets.filter((ticket) => ticket.status === "incomplete");
  const totalTicketCount = tickets.length;
  const completedTicketCount = completedTickets.length;
  const incompleteTicketCount = incompleteTickets.length;
  const completionRate = totalTicketCount > 0
    ? completedTicketCount / totalTicketCount
    : 0;
  const batchStatus = incompleteTicketCount === 0
    ? "success"
    : completedTicketCount > 0
      ? "partial"
      : "failed";

  return {
    batchStatus,
    batchStatusLabel: batchStatus === "success"
      ? "全部完成"
      : batchStatus === "partial"
        ? "部分完成"
        : "全部未完成",
    totalTicketCount,
    completedTicketCount,
    incompleteTicketCount,
    completionRate,
    tickets,
    completedTickets,
    incompleteTickets,
  };
}
